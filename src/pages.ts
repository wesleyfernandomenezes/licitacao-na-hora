import { NEUTRAL_MSG } from './auth.ts';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const BRAND_MARK = `<span class="brand-mark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="currentColor" fill-opacity="0.14"/><circle cx="12" cy="12" r="6.5" stroke="currentColor" stroke-width="2"/><path d="M9.5 12.2l1.7 1.7 3.5-3.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;

const FOOTER_BETA = `
  <footer class="rodape">
    <div class="wrap">
      <div class="rodape-top">
        <div class="rodape-brand">
          <a class="logo" href="/">${BRAND_MARK}<span class="logo-text">Licitação <strong>na Hora</strong></span></a>
          <p class="rodape-desc">Radar gratuito de licitações abertas no PNCP pelo seu CNPJ, com alertas diários por e-mail nos dias úteis às 07:00 (Brasília).</p>
        </div>
        <ul class="links-rodape">
          <li><a href="/#consultar">Consultar</a></li>
          <li><a href="/#como-funciona">Como funciona</a></li>
          <li><a href="/#lista-espera">Entrar no Beta</a></li>
          <li><a href="/privacidade">Privacidade</a></li>
          <li><a href="/descadastrar">Descadastrar</a></li>
        </ul>
      </div>
      <div class="rodape-bottom">
        <p class="aviso">A Licitação na Hora é um serviço privado de informação. Não somos órgão público, não temos vínculo com governo ou portal oficial e não participamos das licitações. A fonte oficial é sempre o edital publicado pelo órgão no PNCP.</p>
        <p class="rodape-meta">© 2026 Licitação na Hora · Controlador: Wesley Fernando de Menezes · Contato: <a href="mailto:wesfdemenezes@gmail.com">wesfdemenezes@gmail.com</a></p>
      </div>
    </div>
  </footer>`;

const FOOTER = `
  <footer class="rodape">
    <div class="wrap">
      <div class="rodape-top">
        <div class="rodape-brand">
          <a class="logo" href="/">${BRAND_MARK}<span class="logo-text">Licitação <strong>na Hora</strong></span></a>
          <p class="rodape-desc">Licitações públicas do seu ramo, todo dia útil no seu WhatsApp. Você digita o CNPJ e a gente avisa o que combina com o que você vende.</p>
        </div>
        <ul class="links-rodape">
          <li><a href="/#como-funciona">Como funciona</a></li>
          <li><a href="/#planos">Planos</a></li>
          <li><a href="/#faq">Perguntas frequentes</a></li>
          <li><a href="/termos">Termos de Uso</a></li>
          <li><a href="/privacidade">Política de Privacidade</a></li>
          <li><a href="mailto:wesfdemenezes@gmail.com">Contato</a></li>
        </ul>
      </div>
      <div class="rodape-bottom">
        <p class="aviso">A Licitação na Hora é um serviço privado de informação. Não somos órgão público, não temos vínculo com nenhum governo ou portal oficial e não participamos das licitações. As informações vêm de fontes públicas oficiais, e a fonte que vale é sempre o edital publicado pelo órgão. Antes de participar, confira prazos e exigências no edital.</p>
        <p class="rodape-meta">© <span class="marca">[ANO]</span> Licitação na Hora · <span class="marca">[RAZÃO SOCIAL OU NOME DO RESPONSÁVEL]</span> · CNPJ <span class="marca">[CNPJ]</span></p>
      </div>
    </div>
  </footer>`;

export function layout(opts: { title: string; body: string; navExtra?: string }): string {
  const beta = process.env.BETA_MODE === '1';
  const nav = beta
    ? `
        <a href="/#consultar">Consultar</a>
        <a href="/#como-funciona">Como funciona</a>
        <a class="nav-cta" href="/#lista-espera">Entrar no Beta</a>`
    : `
        <a href="/#como-funciona">Como funciona</a>
        <a href="/#planos">Planos</a>
        <a href="/#faq">FAQ</a>
        ${opts.navExtra ?? '<a href="/entrar">Entrar</a>'}`;
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(opts.title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <a class="skip" href="#conteudo">Ir para o conteúdo</a>
  <header class="top">
    <div class="wrap bar">
      <a class="logo" href="/">${BRAND_MARK}<span class="logo-text">Licitação <strong>na Hora</strong></span></a>
      <nav aria-label="Navegação principal">${nav}
      </nav>
    </div>
  </header>
  <main id="conteudo">
    ${opts.body}
  </main>
  ${beta ? FOOTER_BETA : FOOTER}
</body>
</html>`;
}

export function entrarPage(notice?: { kind: 'ok' | 'erro' | 'limite'; text: string }, volta = '/painel'): string {
  const n = notice
    ? `<p class="aviso-form ${notice.kind === 'ok' ? 'ok' : 'erro'}" role="status">${esc(notice.text)}</p>`
    : '';
  const body = `
    <section class="hero">
      <div class="wrap narrow">
        <h1>Entrar no painel</h1>
        <p class="lead">Digite o e-mail da sua assinatura. Se houver uma assinatura ativa ou de teste, enviamos um link. Ele vale por 15 minutos e só pode ser usado uma vez.</p>
        <form class="consulta" method="post" action="/entrar">
          <label for="email">E-mail</label>
          <input id="email" name="email" type="email" autocomplete="email" required placeholder="voce@example.com">
          ${volta !== '/painel' ? `<input type="hidden" name="volta" value="${esc(volta)}">` : ''}
          <button type="submit">Enviar link</button>
        </form>
        ${n}
      </div>
    </section>`;
  return layout({ title: 'Entrar · Licitação na Hora', body });
}

export function entrarEnviadoPage(): string {
  return entrarPage({ kind: 'ok', text: NEUTRAL_MSG });
}

export function linkInvalidoPage(): string {
  const body = `
    <section class="hero">
      <div class="wrap narrow">
        <h1>Este link não é mais válido</h1>
        <p class="lead">Ele expirou ou já foi usado. Peça outro link com o e-mail da sua assinatura. O novo link vale por 15 minutos e só pode ser usado uma vez.</p>
        <p><a class="btn" href="/entrar">Pedir outro link</a></p>
      </div>
    </section>`;
  return layout({ title: 'Link inválido · Licitação na Hora', body });
}

export type PainelItem = {
  orgao: string; uf: string; valor: string; prazo: string; dias: number;
  categoria: string; motivo: string; objeto: string; link: string;
};

export type PainelView = {
  nome: string; email: string; cnpj: string;
  itens: PainelItem[]; total: number; filtrados: number;
  pagina: number; paginas: number;
  categorias: Array<{ key: string; label: string; n: number; on: boolean }>;
  ufs: Array<{ uf: string; n: number; on: boolean }>;
  valorMin: number | null; ordem: 'relevancia' | 'prazo';
  usandoPadrao: boolean; salvo: boolean; temPadrao: boolean;
  qs: (pagina: number) => string;
};

function diasTxt(d: number): string {
  if (d <= 0) return 'encerra hoje';
  if (d === 1) return 'falta 1 dia';
  return `faltam ${d} dias`;
}

export function painelPage(v: PainelView): string {
  const cats = v.categorias.map((c) => `
          <label class="opcao"><input type="checkbox" name="cat" value="${esc(c.key)}"${c.on ? ' checked' : ''}> ${esc(c.label)} <span class="n">(${c.n})</span></label>`).join('');
  const ufs = v.ufs.map((u) => `
          <label class="opcao uf"><input type="checkbox" name="uf" value="${esc(u.uf)}"${u.on ? ' checked' : ''}> ${esc(u.uf)} <span class="n">(${u.n})</span></label>`).join('');
  const lista = v.itens.map((it) => `
        <li class="card-aviso">
          <p class="aviso-topo"><strong>${esc(it.orgao)}</strong> <span class="uf-tag">${esc(it.uf)}</span></p>
          <p class="aviso-dados"><span>💰 ${esc(it.valor)}</span> <span>⏰ ${esc(it.prazo)} (${diasTxt(it.dias)})</span></p>
          <p class="aviso-cat">${esc(it.categoria)}</p>
          <p class="aviso-motivo"><strong>Por que te avisamos:</strong> ${esc(it.motivo)}</p>
          <p class="aviso-objeto">${esc(it.objeto)}</p>
          <p><a class="edital" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">Abrir edital<span class="visually-hidden"> de ${esc(it.orgao)} no PNCP (abre em nova aba)</span></a></p>
        </li>`).join('');
  const vazio = `
      <div class="vazio" role="status">
        <p>Nenhum aviso com estes filtros.</p>
        <p><a class="btn" href="/painel?f=1">Limpar filtros</a></p>
      </div>`;
  const nav = v.paginas > 1 ? `
      <nav class="paginacao" aria-label="Páginas">
        ${v.pagina > 1 ? `<a href="${esc(v.qs(v.pagina - 1))}" rel="prev">← Anterior</a>` : '<span></span>'}
        <span>Página ${v.pagina} de ${v.paginas}</span>
        ${v.pagina < v.paginas ? `<a href="${esc(v.qs(v.pagina + 1))}" rel="next">Próxima →</a>` : '<span></span>'}
      </nav>` : '';
  const aviso = v.salvo
    ? '<p class="aviso-form ok" role="status">Filtros salvos como padrão. O resumo do WhatsApp passa a usar os mesmos filtros.</p>'
    : v.usandoPadrao ? '<p class="nota">Mostrando com os seus filtros padrão.</p>' : '';
  const body = `
    <section class="bloco painel">
      <div class="wrap">
        <h1>Avisos de ${esc(v.nome)}</h1>
        <p class="nota">${esc(v.email)} · CNPJ ${esc(v.cnpj)}</p>
        ${aviso}
        <details class="filtros" id="filtros">
          <summary>Filtros</summary>
          <form method="get" action="/painel">
            <input type="hidden" name="f" value="1">
            <fieldset><legend>Categoria</legend>${cats}</fieldset>
            <fieldset><legend>UF</legend><div class="ufs">${ufs}</div></fieldset>
            <fieldset><legend>Valor e ordem</legend>
              <label for="min">Valor mínimo (R$)</label>
              <input id="min" name="min" inputmode="numeric" value="${v.valorMin != null ? esc(String(v.valorMin)) : ''}" placeholder="ex.: 100000">
              <label for="ordem">Ordenar por</label>
              <select id="ordem" name="ordem">
                <option value="relevancia"${v.ordem === 'relevancia' ? ' selected' : ''}>Relevância</option>
                <option value="prazo"${v.ordem === 'prazo' ? ' selected' : ''}>Prazo mais próximo</option>
              </select>
            </fieldset>
            <div class="acoes">
              <button type="submit">Aplicar filtros</button>
              <button type="submit" class="btn-sair" formmethod="post" formaction="/painel/padrao">Salvar como padrão</button>
              <a href="/painel?f=1">Limpar</a>
            </div>
          </form>
        </details>
        <script>if (matchMedia('(min-width: 720px)').matches || location.hash === '#abrir-filtros') document.getElementById('filtros').open = true;</script>
        <p class="contador" role="status"><strong>${v.filtrados}</strong> de ${v.total} avisos</p>
        ${v.itens.length ? `<ol class="avisos">${lista}</ol>` : vazio}
        ${nav}
        <!--minha-assinatura-->
        <form method="post" action="/sair" class="sair"><button class="btn btn-sair" type="submit">Sair</button></form>
      </div>
    </section>`;
  return layout({ title: 'Painel · Licitação na Hora', body, navExtra: '<a href="/painel">Painel</a>' });
}

export function semAcessoPage(acao = '<a class="btn" href="/#planos">Ver planos</a>'): string {
  const body = `
    <section class="hero">
      <div class="wrap narrow">
        <h1>Sua assinatura não está ativa</h1>
        <p class="lead">O período pago terminou ou o pagamento ainda não foi confirmado. Quando a assinatura estiver em dia, o painel volta a abrir.</p>
        <p>${acao}</p>
      </div>
    </section>`;
  return layout({ title: 'Assinatura inativa · Licitação na Hora', body });
}
