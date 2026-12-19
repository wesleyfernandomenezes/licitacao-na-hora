/** Checkout (modo de teste, provedor fake) e "Minha assinatura" no painel. */
import http from 'node:http';
import { destroySession, isEmail, normalizeEmail, parseCookies, COOKIE, requestSession, subscriberForCheckout } from './auth.ts';
import {
  APP_URL, accessUntil, activePaidFor, changePaymentMethod, createSubscription, reactivateSubscription, currentSubscription, getCheckout, getProvider,
  getSubscription, listPayments, refundPayment, type Metodo, type Plano, type SubRow,
} from './billing/index.ts';
import { refundDecision, refundPolicyFromEnv } from './billing/domain.ts';
import { fakeProvider } from './billing/fake.ts';
import { formatBrDate } from './bizdays.ts';
import { lookupCnpj } from './filter.ts';
import { openDb } from './db.ts';
import { esc, layout } from './pages.ts';
import { companyCase } from './textpt.ts';
import { baseVars, dataBr, enviar, nomeCliente } from './billing/emails.ts';
import { CancelError, cancelar } from './billing/cancel.ts';

export type Ctx = {
  html(status: number, body: string): void;
  json(status: number, body: unknown): void;
  redirect(location: string, status?: number): void;
  body(): Promise<URLSearchParams>;
  csrfOk(): boolean;
};

const PLANOS: Record<Plano, { nome: string; preco: string; nota: string }> = {
  // Preços aprovados pelo Wesley: R$ 29,90/mês e R$ 249/ano.
  mensal: { nome: 'Mensal', preco: 'R$ 29,90<span>/mês</span>', nota: '' },
  anual: { nome: 'Anual', preco: 'R$ 249<span>/ano</span>', nota: 'equivale a R$ 20,75/mês' },
};
/** Notas de renovação do copy-cobranca.md (seção 1). */
const NOTA_RENOVACAO: Record<Plano, string> = {
  mensal: 'Você paga R$ 29,90 hoje e o plano renova automaticamente todo mês, no mesmo valor e na mesma forma de pagamento, até você cancelar. Dá pra cancelar quando quiser pelo painel ou pelo WhatsApp, sem multa. O cancelamento vale para as próximas cobranças, e o acesso continua até o fim do mês já pago.',
  anual: 'Você paga R$ 249 hoje (equivale a R$ 20,75/mês), cobrado uma vez por ano. O plano renova automaticamente a cada 12 meses, no mesmo valor e na mesma forma de pagamento, até você cancelar. A gente avisa por e-mail 3 dias antes de cada renovação. Dá pra cancelar quando quiser pelo painel ou pelo WhatsApp, e o acesso continua até o fim do período já pago.',
};
const METODOS: Record<Metodo, string> = { pix: 'Pix', pix_automatico: 'Pix Automático', cartao: 'Cartão de crédito' };
const STATUS: Record<string, string> = { pendente: 'Aguardando pagamento', ativa: 'Ativa', em_atraso: 'Pagamento em atraso', cancelada: 'Cancelada', reembolsada: 'Reembolsada' };
const FAIXA = '<div class="faixa-teste" role="note">Modo de teste: nenhum pagamento real</div>';
const onlyDigits = (s: string) => s.replace(/\D/g, '');
const dia = (iso: string | null) => (iso ? formatBrDate(iso.slice(0, 10)) : '—');
const isPlano = (p: string | null): p is Plano => p === 'mensal' || p === 'anual';
const isMetodo = (m: string | null): m is Metodo => m === 'pix' || m === 'pix_automatico' || m === 'cartao';

function page(title: string, inner: string): string {
  return layout({ title: `${title} · Licitação na Hora`, body: `${FAIXA}<section class="hero checkout"><div class="wrap narrow">${inner}</div></section>` });
}

function isValidCnpj(input: string): boolean {
  const d = onlyDigits(input);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const check = (len: number, w: number[]) => {
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(d[i]) * w[i];
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return check(12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[12])
    && check(13, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[13]);
}

async function empresaNome(cnpj: string): Promise<string | null> {
  try {
    const c = await lookupCnpj(cnpj);
    return companyCase(c.nome_fantasia || c.razao_social, { shortAcronyms: true });
  } catch {
    return null;
  }
}

function assinarPage(v: { plano: Plano; cnpj: string; email: string; metodo: Metodo; erro?: string; empresa?: string | null }): string {
  const planos = (Object.keys(PLANOS) as Plano[]).map((p) => `
      <label class="opcao-plano">
        <input type="radio" name="plano" value="${p}"${p === v.plano ? ' checked' : ''}>
        <span><strong>${PLANOS[p].nome}</strong> <span class="preco-mini">${PLANOS[p].preco}</span>${PLANOS[p].nota ? `<br><span class="equivale">${PLANOS[p].nota}</span>` : ''}
        ${p === 'anual' ? '<br><span class="bonus">Bônus: PDF “Guia prático: como participar da sua primeira licitação”</span>' : ''}</span>
      </label>`).join('');
  const metodos = (Object.keys(METODOS) as Metodo[]).map((m) => `
      <label class="opcao"><input type="radio" name="metodo" value="${m}"${m === v.metodo ? ' checked' : ''}> ${METODOS[m]}</label>`).join('');
  return page('Assinar', `
    <h1>Assinar a Licitação na Hora</h1>
    ${v.erro ? `<p class="aviso-form erro" role="alert">${esc(v.erro)}</p>` : ''}
    <form class="consulta form-assinar" method="post" action="/assinar" novalidate>
      <fieldset><legend>Plano</legend>${planos}</fieldset>
      <label for="cnpj">CNPJ da empresa</label>
      <input id="cnpj" name="cnpj" inputmode="numeric" autocomplete="off" maxlength="18" required value="${esc(v.cnpj)}" placeholder="00.000.000/0000-00" aria-describedby="empresa-nome">
      <p id="empresa-nome" class="hint" aria-live="polite">${v.empresa ? esc(v.empresa) : ''}</p>
      <label for="email">E-mail (é para onde vai o link de acesso ao painel)</label>
      <input id="email" name="email" type="email" autocomplete="email" required value="${esc(v.email)}" placeholder="voce@empresa.com.br">
      <fieldset><legend>Forma de pagamento</legend>${metodos}
        <p class="hint">No cartão, os dados são digitados só na página segura do provedor de pagamento, nunca aqui.</p>
      </fieldset>
      <div class="garantia-box">
        <h2>7 dias pra testar sem risco</h2>
        <p>Assine, receba as licitações e veja se elas fazem sentido pro seu negócio. Se em até 7 dias você achar que não vale, é só pedir pelo WhatsApp e a gente devolve 100% do valor pago. Sem pergunta e sem burocracia.</p>
      </div>
      ${(Object.keys(NOTA_RENOVACAO) as Plano[]).map((p) => `<p class="nota-renovacao" data-nota="${p}"${p === v.plano ? '' : ' hidden'}>${NOTA_RENOVACAO[p]}</p>`).join('')}
      <label class="opcao aceite"><input type="checkbox" name="aceite" value="1" required> <span>Li e concordo com a renovação automática e com os <a href="/termos">Termos de Uso</a> e a <a href="/privacidade">Política de Privacidade</a>.</span></label>
      <button type="submit">Continuar para o pagamento</button>
      <p class="hint">Renovação automática. Cancele quando quiser pelo painel ou WhatsApp. Garantia de 7 dias.</p>
    </form>
    <script>
      (function () {
        document.querySelectorAll('input[name=plano]').forEach(function (r) {
          r.addEventListener('change', function () {
            document.querySelectorAll('[data-nota]').forEach(function (n) { n.hidden = n.getAttribute('data-nota') !== r.value; });
          });
        });
        var i = document.getElementById('cnpj'), o = document.getElementById('empresa-nome');
        i.addEventListener('change', function () {
          var d = i.value.replace(/\\D/g, '');
          if (d.length !== 14) { o.textContent = ''; return; }
          o.textContent = 'Buscando a empresa…';
          fetch('/api/empresa?cnpj=' + d).then(function (r) { return r.json(); })
            .then(function (j) { o.textContent = j.nome ? 'Empresa: ' + j.nome : (j.erro || ''); })
            .catch(function () { o.textContent = ''; });
        });
      })();
    </script>`);
}

function reativavel(sub: SubRow): boolean {
  return (sub.status === 'ativa' || sub.status === 'em_atraso') && sub.cancel_at_period_end === 1
    && sub.current_period_end != null && accessUntil(sub.current_period_end) > new Date().toISOString();
}

function trocarPagamentoPage(sub: SubRow, erro?: string): string {
  const atraso = sub.status === 'em_atraso';
  const metodos = (Object.keys(METODOS) as Metodo[]).map((m) => `
      <label class="opcao"><input type="radio" name="metodo" value="${m}"${m === sub.metodo ? ' checked' : ''}> ${METODOS[m]}${m === sub.metodo ? ' (atual)' : ''}</label>`).join('');
  return page('Trocar forma de pagamento', `
    <h1>Trocar forma de pagamento</h1>
    ${erro ? `<p class="aviso-form erro" role="alert">${esc(erro)}</p>` : ''}
    <p>Plano ${PLANOS[sub.plano].nome} · hoje: ${METODOS[sub.metodo]}.</p>
    <p>${atraso
      ? 'Sua assinatura está com pagamento em atraso. Ao trocar, geramos agora a cobrança no novo método; paga, a assinatura volta a ficar ativa.'
      : `A nova forma vale para a próxima cobrança, em ${dia(sub.current_period_end)}. Nada é cobrado agora.`}</p>
    <form class="consulta form-assinar" method="post" action="/painel/assinatura/pagamento">
      <fieldset><legend>Nova forma de pagamento</legend>${metodos}
        <p class="hint">No cartão, os dados são digitados só na página segura do provedor de pagamento, nunca aqui.</p>
      </fieldset>
      <label class="opcao"><input type="checkbox" name="confirmar" value="1" required> <span>Confirmo a troca da forma de pagamento.</span></label>
      <button type="submit">${atraso ? 'Trocar e pagar agora' : 'Trocar forma de pagamento'}</button>
    </form>
    <p><a href="/painel#minha-assinatura">Voltar ao painel</a></p>`);
}

function reativarPage(sub: SubRow, erro?: string): string {
  return page('Reativar assinatura', `
    <h1>Reativar assinatura</h1>
    ${erro ? `<p class="aviso-form erro" role="alert">${esc(erro)}</p>` : ''}
    <p>Sua assinatura ${PLANOS[sub.plano].nome} está cancelada e o acesso vai até ${dia(sub.current_period_end)}.</p>
    <p>Ao reativar, nada é cobrado agora. A renovação volta a acontecer em ${dia(sub.current_period_end)}, no mesmo valor e pela mesma forma de pagamento (${METODOS[sub.metodo]}).</p>
    <form class="consulta form-assinar" method="post" action="/painel/assinatura/reativar">
      <label class="opcao"><input type="checkbox" name="confirmar" value="1" required> <span>Confirmo: quero reativar a renovação automática.</span></label>
      <button type="submit">Reativar assinatura</button>
    </form>
    <p><a href="/painel#minha-assinatura">Voltar ao painel</a></p>`);
}

function resumo(sub: SubRow, empresa: string | null): string {
  return `<p class="nota">${esc(empresa ?? '')} · Plano ${PLANOS[sub.plano].nome} (${PLANOS[sub.plano].preco.replace(/<[^>]+>/g, '')}) · ${METODOS[sub.metodo]}</p>`;
}

const POLL = (id: string) => `
    <p class="hint" id="status" aria-live="polite">Aguardando a confirmação do pagamento…</p>
    <script>
      (function poll() {
        fetch('/api/assinatura/${id}').then(function (r) { return r.json(); }).then(function (j) {
          if (j.status === 'ativa') location.href = '/assinar/sucesso/${id}';
          else setTimeout(poll, 2000);
        }).catch(function () { setTimeout(poll, 4000); });
      })();
    </script>`;

async function pixPage(sub: SubRow, empresa: string | null): Promise<string> {
  const co = await getCheckout(sub.id);
  if (co.kind !== 'pix') throw new Error('checkout não é Pix');
  const fake = getProvider(sub.provider).name === 'fake';
  return page('Pagar com Pix', `
    <h1>Pague com Pix${co.recorrente ? ' (Pix Automático)' : ''}</h1>
    ${resumo(sub, empresa)}
    <figure class="qr"><img src="${co.qrDataUrl}" width="240" height="240" alt="QR Code Pix de teste"><figcaption>${co.teste ? 'QR de TESTE: não pague.' : 'Abra o app do banco e leia o QR.'}</figcaption></figure>
    <label for="copia">Pix copia e cola</label>
    <div class="copia"><input id="copia" readonly value="${esc(co.copiaECola)}"><button type="button" class="btn" onclick="navigator.clipboard.writeText(document.getElementById('copia').value); this.textContent='Copiado'">Copiar</button></div>
    ${co.recorrente ? '<p class="hint">Este primeiro pagamento também confirma a autorização das próximas cobranças.</p>' : ''}
    ${fake ? `<form method="post" action="/assinar/simular/${sub.id}"><button type="submit" class="btn-sair btn">Simular pagamento</button></form>` : ''}
    ${POLL(sub.id)}`);
}

function autorizarPage(sub: SubRow, empresa: string | null): string {
  return page('Autorizar Pix Automático', `
    <h1>Autorize o Pix Automático</h1>
    ${resumo(sub, empresa)}
    <p>No Pix Automático, você autoriza uma vez no app do seu banco e as próximas cobranças saem sozinhas, no valor do plano. Você pode cancelar a autorização no banco ou no painel.</p>
    <div class="garantia-box"><p><strong>Simulação:</strong> no modo de teste, o “app do banco” é o botão abaixo.</p></div>
    <form method="post" action="/assinar/autorizar/${sub.id}"><button type="submit" class="btn">Autorizar (simulado)</button></form>`);
}

function cartaoTestePage(sub: SubRow, payId: string): string {
  return page('Pagamento de teste', `
    <h1>Página de pagamento de teste</h1>
    <p>Esta página faz o papel da página segura do provedor. Aqui não há campos de cartão: escolha o resultado.</p>
    <p class="nota">Plano ${PLANOS[sub.plano].nome} · ${PLANOS[sub.plano].preco.replace(/<[^>]+>/g, '')}</p>
    <form method="post" action="/teste/pagamento/${esc(payId)}" class="acoes">
      <button type="submit" name="resultado" value="aprovar" class="btn">Aprovar pagamento</button>
      <button type="submit" name="resultado" value="recusar" class="btn btn-sair">Recusar pagamento</button>
    </form>`);
}

function recusadoPage(sub: SubRow, email: string, cnpj: string): string {
  const q = new URLSearchParams({ plano: sub.plano, cnpj, email, metodo: 'cartao' });
  return page('Pagamento recusado', `
    <h1>O pagamento não foi aprovado</h1>
    <p role="alert">O cartão foi recusado e nada foi cobrado. Confira os dados com o banco ou tente outra forma de pagamento.</p>
    <p class="acoes"><a class="btn" href="/assinar?${esc(q.toString())}">Tentar de novo</a> <a href="/assinar?${esc(new URLSearchParams({ plano: sub.plano, cnpj, email, metodo: 'pix' }).toString())}">Pagar com Pix</a></p>`);
}

function sucessoPage(sub: SubRow, email: string): string {
  return page('Assinatura ativa', `
    <h1>Assinatura ativa</h1>
    <p class="aviso-form ok" role="status">Pagamento confirmado. Enviamos o link de acesso para seu e-mail.</p>
    <p>Abra o e-mail enviado para <strong>${esc(email)}</strong> e use o link para entrar no painel. Ele vale por 15 minutos.</p>
    <p class="nota">Plano ${PLANOS[sub.plano].nome} · acesso até ${dia(sub.current_period_end)}, com renovação automática.</p>
    <p><a href="/entrar">Não recebeu? Pedir outro link</a></p>`);
}

function jaAssinantePage(): string {
  return page('Você já assina', `
    <h1>Você já tem uma assinatura ativa</h1>
    <p>Este e-mail ou CNPJ já tem uma assinatura em dia. Não criamos outra cobrança.</p>
    <p><a class="btn" href="/entrar">Entrar no painel</a></p>`);
}

function emailCnpj(sub: SubRow): { email: string; cnpj: string } {
  return openDb().prepare(`SELECT email, cnpj FROM subscribers WHERE id = ?`).get(sub.subscriber_id) as { email: string; cnpj: string };
}

async function simulate(paymentProviderId: string, resultado: 'aprovar' | 'recusar'): Promise<void> {
  const w = fakeProvider.simulate(paymentProviderId, resultado);
  // Chama o webhook de verdade, por HTTP local, com o segredo.
  const r = await fetch(`${APP_URL}/webhooks/billing/fake`, { method: 'POST', headers: { ...w.headers, 'content-type': 'application/json' }, body: w.body });
  if (!r.ok) throw new Error(`webhook local respondeu ${r.status}`);
}

function pendingPayment(sub: SubRow) {
  return listPayments(sub.id).reverse().find((x) => x.status === 'pendente');
}

/** Rotas do checkout. Devolve true se tratou a requisição. */
export async function handleCheckout(req: http.IncomingMessage, url: URL, ctx: Ctx): Promise<boolean> {
  const m = req.method;
  const p = url.pathname;
  let r: RegExpMatchArray | null;

  if (m === 'GET' && p === '/api/empresa') {
    const c = onlyDigits(url.searchParams.get('cnpj') ?? '');
    if (!isValidCnpj(c)) return ctx.json(400, { erro: 'CNPJ inválido' }), true;
    const nome = await empresaNome(c);
    ctx.json(nome ? 200 : 404, nome ? { nome } : { erro: 'CNPJ não encontrado' });
    return true;
  }

  if (m === 'GET' && p === '/assinar') {
    const q = url.searchParams;
    const cnpj = onlyDigits(q.get('cnpj') ?? '');
    ctx.html(200, assinarPage({
      plano: isPlano(q.get('plano')) ? (q.get('plano') as Plano) : 'mensal',
      cnpj, email: q.get('email') ?? '', metodo: isMetodo(q.get('metodo')) ? (q.get('metodo') as Metodo) : 'pix',
      empresa: isValidCnpj(cnpj) ? await empresaNome(cnpj) : null,
    }));
    return true;
  }

  if (m === 'POST' && p === '/assinar') {
    const f = await ctx.body();
    if (!ctx.csrfOk()) return ctx.html(403, page('Pedido recusado', '<h1>Pedido recusado</h1>')), true;
    const plano = f.get('plano'), metodo = f.get('metodo');
    const cnpj = onlyDigits(f.get('cnpj') ?? ''), email = normalizeEmail(f.get('email') ?? '');
    const back = (erro: string, empresa: string | null = null) => ctx.html(400, assinarPage({
      plano: isPlano(plano) ? plano : 'mensal', metodo: isMetodo(metodo) ? metodo : 'pix', cnpj, email, erro, empresa,
    }));
    if (!isPlano(plano) || !isMetodo(metodo)) return back('Escolha o plano e a forma de pagamento.'), true;
    if (!isValidCnpj(cnpj)) return back('CNPJ inválido. Confira os 14 números.'), true;
    if (!isEmail(email)) return back('Informe um e-mail válido.'), true;
    if (f.get('aceite') !== '1') return back('Para continuar, marque a caixa de concordância com a renovação automática.'), true;
    const empresa = await empresaNome(cnpj);
    if (!empresa) return back('Não encontramos este CNPJ na Receita Federal (BrasilAPI). Confira o número.'), true;
    if (activePaidFor(email, cnpj)) return ctx.html(200, jaAssinantePage()), true;
    let subscriber;
    try {
      subscriber = subscriberForCheckout(cnpj, email);
    } catch (e) {
      return back(e instanceof Error ? e.message : 'Erro', empresa), true;
    }
    const c = await createSubscription(subscriber.id, plano, metodo);
    if (metodo === 'cartao') {
      const co = await getCheckout(c.subscriptionId);
      return ctx.redirect(co.kind === 'url' ? co.url : `/assinar/pix/${c.subscriptionId}`, 303), true;
    }
    ctx.redirect(metodo === 'pix_automatico' ? `/assinar/autorizar/${c.subscriptionId}` : `/assinar/pix/${c.subscriptionId}`, 303);
    return true;
  }

  if ((r = p.match(/^\/assinar\/(pix|autorizar|sucesso|recusado)\/(sub_[a-f0-9]+)$/))) {
    let sub: SubRow;
    try {
      sub = getSubscription(r[2]);
    } catch {
      return ctx.html(404, page('Não encontrado', '<h1>Assinatura não encontrada</h1>')), true;
    }
    const who = emailCnpj(sub);
    if (m === 'POST' && r[1] === 'autorizar') {
      await ctx.body();
      if (!ctx.csrfOk()) return ctx.html(403, page('Pedido recusado', '<h1>Pedido recusado</h1>')), true;
      return ctx.redirect(`/assinar/pix/${sub.id}`, 303), true;
    }
    if (m !== 'GET') return false;
    if (r[1] === 'sucesso') return ctx.html(sub.status === 'ativa' ? 200 : 409, sub.status === 'ativa' ? sucessoPage(sub, who.email) : page('Aguardando', `<h1>Pagamento ainda não confirmado</h1>${POLL(sub.id)}`)), true;
    if (r[1] === 'recusado') return ctx.html(200, recusadoPage(sub, who.email, who.cnpj)), true;
    if (sub.status === 'ativa') return ctx.redirect(`/assinar/sucesso/${sub.id}`), true;
    const empresa = await empresaNome(who.cnpj);
    ctx.html(200, r[1] === 'autorizar' ? autorizarPage(sub, empresa) : await pixPage(sub, empresa));
    return true;
  }

  if (m === 'POST' && (r = p.match(/^\/assinar\/simular\/(sub_[a-f0-9]+)$/))) {
    await ctx.body();
    if (!ctx.csrfOk()) return ctx.html(403, page('Pedido recusado', '<h1>Pedido recusado</h1>')), true;
    if (getProvider().name !== 'fake') return ctx.html(404, page('Não encontrado', '<h1>Não disponível</h1>')), true;
    const sub = getSubscription(r[1]);
    const pay = pendingPayment(sub);
    if (pay?.provider_id) await simulate(pay.provider_id, 'aprovar');
    ctx.redirect(`/assinar/pix/${sub.id}`, 303);
    return true;
  }

  if (m === 'GET' && /^\/api\/assinatura\/sub_[a-f0-9]+$/.test(p)) {
    try {
      ctx.json(200, { status: getSubscription(p.split('/')[3]).status });
    } catch {
      ctx.json(404, { erro: 'não encontrada' });
    }
    return true;
  }

  // Página de pagamento de teste do fake (faz o papel da página segura do provedor).
  if ((r = p.match(/^\/teste\/pagamento\/(fake_pay_[a-f0-9]+)$/))) {
    if (getProvider().name !== 'fake') return false;
    const pay = openDb().prepare(`SELECT * FROM payments WHERE provider_id = ?`).get(r[1]) as { subscription_id: string; status: string } | undefined;
    if (!pay) return ctx.html(404, page('Não encontrado', '<h1>Cobrança não encontrada</h1>')), true;
    const sub = getSubscription(pay.subscription_id);
    if (m === 'GET') return ctx.html(200, cartaoTestePage(sub, r[1])), true;
    if (m === 'POST') {
      const f = await ctx.body();
      if (!ctx.csrfOk()) return ctx.html(403, page('Pedido recusado', '<h1>Pedido recusado</h1>')), true;
      const res = f.get('resultado') === 'recusar' ? 'recusar' : 'aprovar';
      if (pay.status === 'pendente') await simulate(r[1], res);
      const renovacao = listPayments(sub.id).filter((x) => x.status === 'pago').length > 1;
      ctx.redirect(res === 'aprovar' ? (renovacao ? '/painel?assinatura=paga#minha-assinatura' : `/assinar/sucesso/${sub.id}`) : `/assinar/recusado/${sub.id}`, 303);
      return true;
    }
  }

  // Trocar forma de pagamento e reativar: só com sessão; funcionam mesmo sem acesso ao painel (em atraso ou encerrada).
  if (p === '/painel/assinatura/pagamento' || p === '/painel/assinatura/reativar') {
    const f = m === 'POST' ? await ctx.body() : null;
    if (f && !ctx.csrfOk()) return ctx.html(403, page('Pedido recusado', '<h1>Pedido recusado</h1>')), true;
    if (m !== 'GET' && m !== 'POST') return false;
    const sess = requestSession(req);
    if (!sess) return ctx.redirect('/entrar', 303), true;
    const sub = currentSubscription(sess.subscriber.id);
    if (!sub) return ctx.redirect('/painel', 303), true;
    const checkout = `/assinar?${new URLSearchParams({ plano: sub.plano, cnpj: sess.subscriber.cnpj, email: sess.subscriber.email, metodo: sub.metodo })}`;
    if (p.endsWith('/reativar')) {
      if (!reativavel(sub)) return ctx.redirect(checkout, 303), true;
      if (!f) return ctx.html(200, reativarPage(sub)), true;
      if (f.get('confirmar') !== '1') return ctx.html(400, reativarPage(sub, 'Marque a confirmação antes de continuar.')), true;
      await reactivateSubscription(sub.id);
      return ctx.redirect('/painel?assinatura=reativada#minha-assinatura', 303), true;
    }
    if (sub.status !== 'ativa' && sub.status !== 'em_atraso') return ctx.redirect(checkout, 303), true;
    if (!f) return ctx.html(200, trocarPagamentoPage(sub)), true;
    const metodo = f.get('metodo');
    if (!isMetodo(metodo)) return ctx.html(400, trocarPagamentoPage(sub, 'Escolha a nova forma de pagamento.')), true;
    if (f.get('confirmar') !== '1') return ctx.html(400, trocarPagamentoPage(sub, 'Marque a confirmação antes de continuar.')), true;
    const { sub: nova, cobranca } = await changePaymentMethod(sub.id, metodo);
    if (nova.status === 'em_atraso' && cobranca) {
      if (metodo === 'cartao') return ctx.redirect(`/teste/pagamento/${encodeURIComponent(cobranca.provider_id ?? '')}`, 303), true;
      return ctx.redirect(metodo === 'pix_automatico' ? `/assinar/autorizar/${nova.id}` : `/assinar/pix/${nova.id}`, 303), true;
    }
    return ctx.redirect('/painel?assinatura=metodo#minha-assinatura', 303), true;
  }

  if (m === 'POST' && (r = p.match(/^\/painel\/assinatura\/(cancelar|reembolso)$/))) {
    const f = await ctx.body();
    if (!ctx.csrfOk()) return ctx.html(403, page('Pedido recusado', '<h1>Pedido recusado</h1>')), true;
    const sess = requestSession(req);
    if (!sess) return ctx.redirect('/entrar', 303), true;
    const sub = currentSubscription(sess.subscriber.id);
    if (!sub) return ctx.redirect('/painel', 303), true;
    if (f.get('confirmar') !== '1') return ctx.redirect('/painel?assinatura=confirme#minha-assinatura', 303), true;
    if (r[1] === 'cancelar') {
      try {
        await cancelar({ subscriberId: sess.subscriber.id }, { canal: 'painel', por: sess.subscriber.email });
      } catch (e) {
        if (e instanceof CancelError) return ctx.redirect('/painel?assinatura=sem-cancelamento#minha-assinatura', 303), true;
        throw e;
      }
      return ctx.redirect('/painel?assinatura=cancelada#minha-assinatura', 303), true;
    }
    const dec = await refundPayment(sub.id);
    if (!dec.ok) return ctx.redirect('/painel?assinatura=sem-reembolso#minha-assinatura', 303), true;
    const valor = (dec.valorCentavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const pago = listPayments(sub.id).filter((x) => x.status === 'pago' || x.status === 'reembolsado').pop();
    enviar('reembolso', sess.subscriber.email, {
      ...baseVars({ nome: await nomeCliente(sess.subscriber.cnpj), email: sess.subscriber.email, plano: sub.plano, metodo: sub.metodo, cnpj: sess.subscriber.cnpj }),
      valor, numero_pedido: pago?.id ?? sub.id, data_pedido: dataBr(pago?.paid_at ?? sub.current_period_start),
    });
    destroySession(parseCookies(req)[COOKIE] ?? '');
    ctx.html(200, page('Reembolso confirmado', `<h1>Reembolso confirmado</h1><p role="status">Devolvemos ${esc(valor)} e o acesso foi encerrado. Enviamos a confirmação para ${esc(sess.subscriber.email)}.</p><p><a href="/">Voltar ao início</a></p>`));
    return true;
  }

  return false;
}

/** Seção "Minha assinatura" do painel. */
export function minhaAssinatura(subscriberId: string, aviso: string | null): string {
  const sub = currentSubscription(subscriberId);
  if (!sub) return '';
  const pagos = listPayments(sub.id).filter((x) => x.status === 'pago' && x.paid_at);
  const vigente = sub.status === 'ativa' || sub.status === 'em_atraso';
  const linha = sub.cancel_at_period_end || sub.status === 'cancelada'
    ? `Acesso até ${dia(sub.current_period_end)} (renovação cancelada)`
    : vigente ? `Próxima cobrança em ${dia(sub.current_period_end)}` : '';
  const msgs: Record<string, string> = {
    cancelada: 'Renovação cancelada. O acesso continua até o fim do período pago.',
    confirme: 'Marque a confirmação antes de continuar.',
    'sem-reembolso': 'O reembolso não está disponível para esta assinatura.',
    'sem-cancelamento': 'Não há assinatura ativa para cancelar.',
    reativada: 'Assinatura reativada. A renovação automática voltou, sem nenhuma cobrança agora.',
    metodo: 'Forma de pagamento trocada. Ela vale para a próxima cobrança.',
    paga: 'Pagamento confirmado. Sua assinatura está ativa de novo.',
  };
  let reembolso = '';
  if (vigente && pagos.length && sub.current_period_start && sub.current_period_end) {
    const dec = refundDecision({
      plano: sub.plano, firstPaidAt: pagos[0].paid_at!, now: new Date().toISOString(), valorPagoCentavos: pagos[pagos.length - 1].valor_centavos,
      periodStart: sub.current_period_start, periodEnd: sub.current_period_end, policy: refundPolicyFromEnv(),
    });
    const regra = sub.plano === 'mensal'
      ? 'No mensal, o reembolso vale só nos 7 primeiros dias. Depois, cancele e o acesso vai até o fim do mês pago.'
      : refundPolicyFromEnv() === 'proporcional'
        ? 'No anual, depois de 7 dias o reembolso é proporcional ao tempo que falta.'
        : 'No anual, depois de 7 dias não há reembolso; cancele e o acesso vai até o fim do ano pago.';
    const dentro = (Date.now() - Date.parse(pagos[0].paid_at!)) / 86_400_000 <= 7;
    reembolso = dec.ok
      ? `<form method="post" action="/painel/assinatura/reembolso" class="acao-assinatura">
          <label class="opcao"><input type="checkbox" name="confirmar" value="1" required> Confirmo: quero o reembolso de ${(dec.valorCentavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} e o acesso termina agora.</label>
          <button type="submit" class="btn btn-sair">Pedir reembolso</button>
        </form>${dentro ? '' : `<p class="hint">${regra}</p>`}`
      : `<p class="hint">${regra}</p>`;
  }
  const cancelar = vigente && !sub.cancel_at_period_end
    ? `<form method="post" action="/painel/assinatura/cancelar" class="acao-assinatura">
        <label class="opcao"><input type="checkbox" name="confirmar" value="1" required> Confirmo o cancelamento. O acesso continua até ${dia(sub.current_period_end)}.</label>
        <button type="submit" class="btn btn-sair">Cancelar assinatura</button>
      </form>` : '';
  return `
    <section id="minha-assinatura" class="minha-assinatura" aria-labelledby="titulo-assinatura">
      <h2 id="titulo-assinatura">Minha assinatura</h2>
      ${aviso && msgs[aviso] ? `<p class="aviso-form ${['cancelada', 'reativada', 'metodo', 'paga'].includes(aviso) ? 'ok' : 'erro'}" role="status">${msgs[aviso]}</p>` : ''}
      <dl class="ficha">
        <dt>Plano</dt><dd>${PLANOS[sub.plano].nome} · ${METODOS[sub.metodo]}</dd>
        <dt>Status</dt><dd>${sub.cancel_at_period_end && sub.status === 'ativa' ? 'Cancelada (acesso até o fim do período)' : STATUS[sub.status] ?? sub.status}</dd>
        ${linha ? `<dt>${sub.cancel_at_period_end ? 'Fim do acesso' : 'Renovação'}</dt><dd>${linha}</dd>` : ''}
      </dl>
      ${vigente ? `<p class="acoes"><a href="/painel/assinatura/pagamento">Trocar forma de pagamento</a>${sub.cancel_at_period_end ? ' <a class="btn" href="/painel/assinatura/reativar">Reativar assinatura</a>' : ''}</p>` : ''}
      ${sub.plano === 'anual' && vigente ? '<p class="acoes"><a class="btn" href="/painel/bonus/guia.pdf" download>Baixar o Guia prático: como participar da sua primeira licitação</a></p>' : ''}
      ${cancelar}${reembolso}
    </section>`;
}
