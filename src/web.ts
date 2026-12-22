import fs from 'node:fs';
import http from 'node:http';
import { startScheduler } from './scheduler.ts';
import path from 'node:path';
import {
  RATE_MAX,
  allowLoginRequest,
  clearSessionCookie,
  COOKIE,
  clientIp,
  confirmToken,
  createSession,
  findLiveSubscriber,
  csrfOk,
  destroySession,
  isEmail,
  normalizeEmail,
  parseCookies,
  requestLoginLink,
  safeVolta,
  requestSession,
  sessionCookie,
} from './auth.ts';
import { formatBrDate } from './bizdays.ts';
import { LookupError, filterCompany, nowBrasilia, padCnae, type Alert } from './filter.ts';
import { ROOT } from './paths.ts';
import { WebhookError, currentSubscription, handleWebhook, subscriberHasAccess } from './billing/index.ts';
import { termosPage } from './termos.ts';
import { esc, layout } from './pages.ts';
import { vitrine } from './vitrine.ts';
import { addToWaitlist, unsubscribeByToken } from './waitlist.ts';

/** PDF bônus do anual: fora de public/, servido só pela rota do painel. */
const BONUS_PDF = process.env.LNH_BONUS_PATH ?? '/workspace/licitacoes/bonus/Guia-Primeira-Licitacao.pdf';

function bonusNegadoPage(mensal: boolean, texto?: string): string {
  const msg = texto ?? (mensal
    ? 'O Guia prático é o bônus do plano anual. No plano mensal ele não está incluído.'
    : 'O Guia prático é para assinaturas anuais ativas. Esta assinatura não tem acesso a ele.');
  return layout({ title: 'Guia prático · Licitação na Hora', body: `<section class="hero"><div class="wrap narrow"><h1>Guia prático</h1><p class="lead" role="alert">${esc(msg)}</p><p><a class="btn" href="/painel">Voltar ao painel</a></p></div></section>` });
}

/** Sem acesso: em atraso → trocar forma de pagamento; senão → checkout preenchido. */
function semAcessoAcao(s: { id: string; cnpj: string; email: string }): string {
  const sub = currentSubscription(s.id);
  if (sub?.status === 'em_atraso') return '<a class="btn" href="/painel/assinatura/pagamento">Trocar forma de pagamento e pagar</a>';
  const q = new URLSearchParams({ plano: sub?.plano ?? 'mensal', cnpj: s.cnpj, email: s.email, metodo: sub?.metodo ?? 'pix' });
  return `<a class="btn" href="/assinar?${q.toString().replace(/&/g, '&amp;')}">Assinar de novo</a>`;
}
import { handleCheckout, minhaAssinatura } from './checkout.ts';
import { entrarEnviadoPage, entrarPage, linkInvalidoPage, painelPage, semAcessoPage } from './pages.ts';
import { aplicarFiltros, categoriaOf, diasAte, filtrosDaQuery, lerPrefs, pncpLink, salvarPrefs, type Filtros } from './painel.ts';
import { companyCase, displayCase, formatBrl, readablePhrase } from './textpt.ts';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC = path.join(ROOT, 'public');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

const PUBLIC_REAL = fs.existsSync(PUBLIC) ? fs.realpathSync(PUBLIC) : path.resolve(PUBLIC);

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function applySecurityHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('content-security-policy', CSP);
  const xfProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  if (xfProto === 'https') {
    res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload too large');
  }
}

class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly max: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
    const timer = setInterval(() => this.sweep(), Math.max(60_000, windowMs));
    timer.unref();
  }

  check(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const arr = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (arr.length >= this.max) {
      this.hits.set(key, arr);
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + this.windowMs - now) / 1000));
      return { ok: false, retryAfterSec };
    }
    arr.push(now);
    this.hits.set(key, arr);
    return { ok: true };
  }

  sweep(): void {
    const cutoff = Date.now() - this.windowMs;
    for (const [k, arr] of this.hits) {
      const fresh = arr.filter((t) => t > cutoff);
      if (fresh.length === 0) this.hits.delete(k);
      else this.hits.set(k, fresh);
    }
  }

  clear(): void {
    this.hits.clear();
  }
}

const consultaLimiter = new RateLimiter(Number(process.env.LNH_RATE_CONSULTA_MAX ?? 20), 60_000);
const waitlistLimiter = new RateLimiter(Number(process.env.LNH_RATE_WAITLIST_MAX ?? 10), 15 * 60_000);
const unsubLimiter = new RateLimiter(Number(process.env.LNH_RATE_UNSUB_MAX ?? 15), 15 * 60_000);

export function resetRateLimits(): void {
  consultaLimiter.clear();
  waitlistLimiter.clear();
  unsubLimiter.clear();
}

export function isValidWhatsapp(raw: string): boolean {
  const d = onlyDigits(raw);
  return d.length >= 10 && d.length <= 13;
}

function isValidToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(token);
}

export function onlyDigits(s: string): string {
  return s.replace(/\D/g, '');
}

/** CNPJ com dígitos verificadores. Aceita máscara. */
export function isValidCnpj(input: string): boolean {
  const d = onlyDigits(input);
  if (d.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(d)) return false;
  const check = (len: number, weights: number[]): number => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * weights[i];
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return (
    check(12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[12]) &&
    check(13, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[13])
  );
}

function send(
  res: http.ServerResponse,
  status: number,
  body: string | Buffer,
  type: string,
  extra: http.OutgoingHttpHeaders = {},
): void {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(buf);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extra: http.OutgoingHttpHeaders = {},
): void {
  send(res, status, JSON.stringify(body), 'application/json; charset=utf-8', extra);
}

function sendRateLimited(res: http.ServerResponse, retryAfterSec: number, isApi: boolean, msg: string): void {
  const extra = { 'retry-after': String(retryAfterSec) };
  if (isApi) {
    sendJson(res, 429, { erro: msg }, extra);
  } else {
    html(
      res,
      429,
      layout({
        title: 'Muitas tentativas · Licitação na Hora',
        body: `<section class="hero"><div class="wrap narrow"><h1>Muitas tentativas</h1><p class="lead" role="alert">${esc(msg)}</p><p><a class="btn" href="/">Voltar</a></p></div></section>`,
      }),
      extra,
    );
  }
}

function isBetaMode(): boolean {
  return process.env.BETA_MODE === '1';
}

function requestBaseUrl(req: http.IncomingMessage): string {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, '');
  const host = req.headers.host ?? `${HOST}:${PORT}`;
  const xfProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  const proto = xfProto || (host.includes('127.0.0.1') || host.includes('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

function csrfAllowed(req: http.IncomingMessage): boolean {
  const dyn = requestBaseUrl(req);
  if (csrfOk(req, dyn)) return true;
  if (csrfOk(req, BASE_URL)) return true;
  return false;
}

function publicFile(urlPath: string): string | null {
  let raw: string;
  try {
    raw = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!raw || raw.includes('\0') || raw.includes('\\')) return null;
  if (raw.split('/').some((seg) => seg === '..' || seg.startsWith('.'))) return null;
  const beta = isBetaMode();
  const rel =
    raw === '/'
      ? (beta ? 'beta.html' : 'index.html')
      : raw === '/privacidade'
        ? (beta ? 'privacidade-beta.html' : 'privacidade.html')
        : raw.replace(/^\//, '');
  if (!rel || rel.split('/').some((seg) => seg === '..' || seg.startsWith('.'))) return null;
  const full = path.resolve(PUBLIC, rel);
  if (!full.startsWith(PUBLIC + path.sep)) return null;
  if (!(path.extname(full) in MIME)) return null;
  return full;
}

function motivoOf(alert: { reasons: Array<{ term: string; snippet: string }>; tender: { objeto: string | null } }): string {
  const r = alert.reasons[0];
  if (!r) return '';
  return readablePhrase(r.term, alert.tender.objeto ?? r.snippet).replace(/[\s,;:.)(\-–]+$/, '');
}

async function consulta(cnpj: string) {
  const result = await filterCompany(cnpj);
  const principal = result.company.cnaes.find((c) => c.principal);
  const seenOrgao = new Set<string>();
  const diverse: Alert[] = [];
  const rest: Alert[] = [];
  for (const a of result.alerts) {
    const key = a.tender.orgao_cnpj ?? a.tender.orgao_nome ?? a.tender.numero_controle_pncp;
    if (!seenOrgao.has(key)) {
      seenOrgao.add(key);
      diverse.push(a);
    } else {
      rest.push(a);
    }
  }
  const top = [...diverse, ...rest].slice(0, 80);
  const exemplos = top.map((a) => ({
    orgao: companyCase(a.tender.orgao_nome ?? ''),
    uf: a.tender.uf ?? '',
    valor: formatBrl(a.tender.valor_estimado),
    valor_estimado: a.tender.valor_estimado ?? null,
    prazo: a.tender.data_encerramento_proposta
      ? formatBrDate(a.tender.data_encerramento_proposta)
      : '',
    data_encerramento: a.tender.data_encerramento_proposta ?? '',
    motivo: motivoOf(a),
    objeto: displayCase(a.tender.objeto ?? ''),
    pncp_url: pncpLink(a.tender),
  }));
  return {
    cnpj: onlyDigits(result.company.cnpj),
    nome: companyCase(result.company.nome_fantasia || result.company.razao_social, { shortAcronyms: true }),
    razao_social: result.company.razao_social,
    nome_fantasia: result.company.nome_fantasia ?? '',
    cnae_principal: principal
      ? { codigo: padCnae(principal.codigo), descricao: principal.descricao }
      : null,
    total: result.alerts.length,
    exemplos,
  };
}


const BASE_URL = `http://${HOST}:${PORT}`;
const DEV_LOGIN = process.env.DEV_LOGIN === '1' && HOST === '127.0.0.1';

function redirect(res: http.ServerResponse, location: string, extra: http.OutgoingHttpHeaders = {}, status = 302): void {
  res.writeHead(status, { location, 'cache-control': 'no-store', ...extra });
  res.end();
}

function readBody(req: http.IncomingMessage, max = 16_384): Promise<string> {
  return new Promise((resolve, reject) => {
    const cl = Number(req.headers['content-length']);
    if (Number.isFinite(cl) && cl > max) {
      req.resume();
      reject(new PayloadTooLargeError());
      return;
    }
    const chunks: Buffer[] = [];
    let n = 0;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      if (tooLarge) return;
      n += c.length;
      if (n > max) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) reject(new PayloadTooLargeError());
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function formField(body: string, name: string, contentType: string | undefined): string {
  const type = contentType ?? '';
  if (type.includes('application/json')) {
    try {
      const j = JSON.parse(body) as Record<string, unknown>;
      return String(j[name] ?? '');
    } catch {
      return '';
    }
  }
  return new URLSearchParams(body).get(name) ?? '';
}

function html(
  res: http.ServerResponse,
  status: number,
  body: string,
  extra: http.OutgoingHttpHeaders = {},
): void {
  send(res, status, body, 'text/html; charset=utf-8', extra);
}


const PAGE = 20;
const cache = new Map<string, { at: number; alerts: Alert[]; nome: string }>();

async function avisosDe(cnpj: string) {
  const hit = cache.get(cnpj);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit;
  const r = await filterCompany(cnpj);
  const v = { at: Date.now(), alerts: r.alerts, nome: companyCase(r.company.nome_fantasia || r.company.razao_social, { shortAcronyms: true }) };
  cache.set(cnpj, v);
  return v;
}

async function painel(sub: { id: string; cnpj: string; email: string }, q: URLSearchParams): Promise<string> {
  const { alerts, nome } = await avisosDe(sub.cnpj);
  const padrao = lerPrefs(sub.id);
  const explicito = q.has('f');
  const usandoPadrao = !explicito && padrao != null;
  const f: Filtros = explicito ? filtrosDaQuery(q) : padrao ?? filtrosDaQuery(q);
  const ordem = q.get('ordem') === 'prazo' ? 'prazo' : 'relevancia';
  let lista = aplicarFiltros(alerts, f);
  if (ordem === 'prazo') {
    lista = [...lista].sort((a, b) =>
      (a.tender.data_encerramento_proposta ?? '').localeCompare(b.tender.data_encerramento_proposta ?? '') || b.score - a.score);
  }
  const paginas = Math.max(1, Math.ceil(lista.length / PAGE));
  const pagina = Math.min(paginas, Math.max(1, Number(q.get('pagina')) || 1));
  const hoje = nowBrasilia().slice(0, 10);
  const contaCat = new Map<string, { label: string; n: number }>();
  const contaUf = new Map<string, number>();
  for (const a of alerts) {
    const c = categoriaOf(a);
    contaCat.set(c.key, { label: c.label, n: (contaCat.get(c.key)?.n ?? 0) + 1 });
    const uf = (a.tender.uf ?? '').toUpperCase();
    if (uf) contaUf.set(uf, (contaUf.get(uf) ?? 0) + 1);
  }
  const qs = (p: number) => {
    const o = new URLSearchParams({ f: '1' });
    f.categorias.forEach((c) => o.append('cat', c));
    f.ufs.forEach((u) => o.append('uf', u));
    if (f.valorMin != null) o.set('min', String(f.valorMin));
    o.set('ordem', ordem);
    o.set('pagina', String(p));
    return `/painel?${o}`;
  };
  return painelPage({
    nome, email: sub.email, cnpj: sub.cnpj,
    total: alerts.length, filtrados: lista.length, pagina, paginas,
    itens: lista.slice((pagina - 1) * PAGE, pagina * PAGE).map((a) => {
      const prazo = a.tender.data_encerramento_proposta ?? '';
      return {
        orgao: companyCase(a.tender.orgao_nome ?? ''),
        uf: a.tender.uf ?? '',
        valor: formatBrl(a.tender.valor_estimado),
        prazo: prazo ? formatBrDate(prazo) : 'não informado',
        dias: prazo ? diasAte(prazo, hoje) : 0,
        categoria: categoriaOf(a).label,
        motivo: motivoOf(a),
        objeto: displayCase(a.tender.objeto ?? ''),
        link: pncpLink(a.tender),
      };
    }),
    categorias: [...contaCat].sort((a, b) => b[1].n - a[1].n).map(([key, c]) => ({ key, label: c.label, n: c.n, on: f.categorias.includes(key) })),
    ufs: [...contaUf].sort((a, b) => a[0].localeCompare(b[0])).map(([uf, n]) => ({ uf, n, on: f.ufs.includes(uf) })),
    valorMin: f.valorMin, ordem, usandoPadrao, salvo: q.get('salvo') === '1', temPadrao: padrao != null, qs,
  });
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  applySecurityHeaders(req, res);
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${HOST}:${PORT}`}`);

    if (req.method === 'GET' && url.pathname === '/descadastrar') {
      const rl = unsubLimiter.check(clientIp(req));
      if (!rl.ok) {
        sendRateLimited(res, rl.retryAfterSec, false, 'Muitas tentativas de descadastro. Aguarde alguns minutos e tente novamente.');
        return;
      }
      const token = (url.searchParams.get('token') ?? '').trim();
      const row = token && isValidToken(token) ? unsubscribeByToken(token) : null;
      if (!row) {
        const heading = token ? 'Link de descadastro inválido' : 'Como fazer o descadastro';
        const copy = token
          ? 'Este link não foi encontrado ou já expirou. Se precisar de ajuda para remover seu e-mail, escreva para <a href="mailto:wesfdemenezes@gmail.com">wesfdemenezes@gmail.com</a>.'
          : 'Todo e-mail de alerta enviado pela Licitação na Hora traz um link exclusivo de descadastro em 1 clique no rodapé. Se preferir, escreva para <a href="mailto:wesfdemenezes@gmail.com">wesfdemenezes@gmail.com</a> e removemos seu cadastro imediatamente.';
        html(
          res,
          404,
          layout({
            title: `${heading} · Licitação na Hora`,
            body: `<section class="page-section"><div class="wrap narrow"><div class="status-card"><div class="status-icon status-icon-warn" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg></div><h1>${heading}</h1><p class="lead">${copy}</p><div class="status-actions"><a class="btn btn-primary" href="/">Voltar para a página inicial</a><a class="btn btn-secondary" href="/privacidade">Política de Privacidade</a></div></div></div></section>`,
          }),
        );
        return;
      }
      html(
        res,
        200,
        layout({
          title: 'Descadastro confirmado · Licitação na Hora',
          body: `<section class="page-section"><div class="wrap narrow"><div class="status-card"><div class="status-icon status-icon-ok" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></div><h1>Descadastro confirmado</h1><p class="lead">Pronto! O e-mail <strong>${esc(row.email)}</strong> foi removido da lista de alertas gratuitos do beta.</p><p class="muted-copy">Você não receberá mais e-mails diários da Licitação na Hora. Se quiser voltar no futuro, basta se cadastrar novamente na página inicial.</p><div class="status-actions"><a class="btn btn-primary" href="/">Voltar para a página inicial</a></div></div></div></section>`,
        }),
      );
      return;
    }

    if ((req.method === 'POST' || req.method === 'GET') && url.pathname === '/api/descadastrar') {
      const rl = unsubLimiter.check(clientIp(req));
      if (!rl.ok) {
        sendRateLimited(res, rl.retryAfterSec, true, 'Muitas tentativas de descadastro. Aguarde alguns minutos e tente novamente.');
        return;
      }
      let token = (url.searchParams.get('token') ?? '').trim();
      if (req.method === 'POST') {
        const raw = await readBody(req);
        if (!token) token = formField(raw, 'token', req.headers['content-type']).trim();
      }
      if (!isValidToken(token)) {
        sendJson(res, 400, { erro: 'Token de descadastro inválido.' });
        return;
      }
      const row = unsubscribeByToken(token);
      if (!row) {
        sendJson(res, 404, { erro: 'Link de descadastro não encontrado.' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (
      req.method === 'POST' &&
      (url.pathname === '/api/waitlist' || url.pathname === '/api/lista-espera' || url.pathname === '/lista-espera')
    ) {
      const isApi =
        url.pathname === '/api/waitlist' ||
        url.pathname === '/api/lista-espera' ||
        (req.headers['content-type'] ?? '').includes('application/json');
      const rl = waitlistLimiter.check(clientIp(req));
      if (!rl.ok) {
        sendRateLimited(res, rl.retryAfterSec, isApi, 'Muitas tentativas de cadastro. Aguarde alguns minutos e tente novamente.');
        return;
      }
      const raw = await readBody(req);
      if (!csrfAllowed(req)) {
        if (isApi) sendJson(res, 403, { erro: 'Pedido recusado (CSRF).' });
        else send(res, 403, 'Pedido recusado.', 'text/plain; charset=utf-8');
        return;
      }
      const ct = req.headers['content-type'];
      const nome = formField(raw, 'nome', ct).replace(/[\x00-\x1f\x7f]/g, '').trim();
      const email = normalizeEmail(formField(raw, 'email', ct));
      const whatsappRaw = formField(raw, 'whatsapp', ct).trim();
      const cnpj = onlyDigits(formField(raw, 'cnpj', ct));
      const aceiteRaw = formField(raw, 'aceite_privacidade', ct).trim().toLowerCase();
      const aceiteOk = aceiteRaw === '1' || aceiteRaw === 'true' || aceiteRaw === 'on' || aceiteRaw === 'sim';

      const fail = (erro: string) => {
        if (isApi) sendJson(res, 400, { erro });
        else html(res, 400, layout({ title: 'Cadastro · Licitação na Hora', body: `<section class="hero"><div class="wrap narrow"><h1>Não foi possível concluir</h1><p class="lead" role="alert">${esc(erro)}</p><p><a class="btn" href="/#lista-espera">Voltar</a></p></div></section>` }));
      };

      if (nome.length < 2 || nome.length > 120) { fail('Informe seu nome (entre 2 e 120 caracteres).'); return; }
      if (!isEmail(email)) { fail('Informe um e-mail válido.'); return; }
      if (whatsappRaw && !isValidWhatsapp(whatsappRaw)) { fail('Informe um WhatsApp válido com DDD (10 a 13 dígitos).'); return; }
      if (!isValidCnpj(cnpj)) { fail('Informe um CNPJ válido (14 dígitos).'); return; }
      if (!aceiteOk) { fail('É necessário aceitar a Política de Privacidade para entrar na lista de espera.'); return; }

      const whatsapp = whatsappRaw ? onlyDigits(whatsappRaw) : null;
      const saved = addToWaitlist({ nome, email, whatsapp, cnpj });
      if (isApi) {
        sendJson(res, saved.created ? 201 : 200, {
          ok: true,
          id: saved.row.id,
          created: saved.created,
          already_registered: !saved.created && !saved.reactivated,
          reactivated: saved.reactivated,
          nome: saved.row.nome,
          email: saved.row.email,
          cnpj: saved.row.cnpj,
        });
      } else {
        html(
          res,
          200,
          layout({
            title: 'Cadastro confirmado · Licitação na Hora',
            body: `<section class="hero"><div class="wrap narrow"><h1>Cadastro confirmado!</h1><p class="lead">Você entrou na lista de espera do beta gratuito. Os alertas serão enviados para <strong>${esc(saved.row.email)}</strong> nos dias úteis às 07:00 (horário de Brasília), somente nos dias com licitações do seu ramo.</p><p><a class="btn" href="/">Voltar para a página inicial</a></p></div></section>`,
          }),
        );
      }
      return;
    }

    if (
      isBetaMode() &&
      (url.pathname === '/assinar' ||
        url.pathname.startsWith('/assinar/') ||
        url.pathname === '/painel' ||
        url.pathname.startsWith('/painel/') ||
        url.pathname === '/entrar' ||
        url.pathname.startsWith('/entrar/'))
    ) {
      redirect(res, '/', {}, 302);
      return;
    }

    let bodyCache: Promise<string> | null = null;
    const handled = await handleCheckout(req, url, {
      html: (s, b) => html(res, s, b),
      json: (s, b) => sendJson(res, s, b),
      redirect: (l, s = 302) => redirect(res, l, {}, s),
      body: async () => new URLSearchParams(await (bodyCache ??= readBody(req))),
      csrfOk: () => csrfOk(req, BASE_URL),
    });
    if (handled) return;

    const hook = url.pathname.match(/^\/webhooks\/billing\/([a-z]+)$/);
    if (req.method === 'POST' && hook) {
      try {
        const r = handleWebhook(hook[1], req.headers, await readBody(req, 256_000));
        sendJson(res, 200, { ok: true, duplicado: r.duplicado });
      } catch (err) {
        if (err instanceof PayloadTooLargeError) throw err;
        if (err instanceof WebhookError) {
          sendJson(res, err.status, { erro: err.message });
          return;
        }
        console.error(err);
        sendJson(res, 400, { erro: 'Webhook inválido.' });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/entrar') {
      html(res, 200, entrarPage(undefined, safeVolta(url.searchParams.get('volta'))));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/entrar') {
      const raw = await readBody(req);
      const email = normalizeEmail(formField(raw, 'email', req.headers['content-type']));
      const volta = safeVolta(formField(raw, 'volta', req.headers['content-type']));
      if (!isEmail(email)) {
        html(res, 400, entrarPage({ kind: 'erro', text: 'Informe um e-mail válido.' }));
        return;
      }
      if (!allowLoginRequest(email, clientIp(req))) {
        html(res, 429, entrarPage({ kind: 'limite', text: `Muitos pedidos. Tente de novo em alguns minutos (limite de ${RATE_MAX} a cada 15 minutos).` }));
        return;
      }
      requestLoginLink(email, BASE_URL, { volta });
      html(res, 200, entrarEnviadoPage());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/entrar/confirmar') {
      const result = confirmToken(url.searchParams.get('t') ?? '');
      if (!result.ok) {
        html(res, 403, linkInvalidoPage());
        return;
      }
      redirect(res, safeVolta(url.searchParams.get('volta')), { 'set-cookie': sessionCookie(result.sessionId, req) });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/sair') {
      await readBody(req);
      if (!csrfOk(req, BASE_URL)) {
        send(res, 403, 'Pedido recusado.', 'text/plain; charset=utf-8');
        return;
      }
      const sid = parseCookies(req)[COOKIE];
      if (sid) destroySession(sid);
      redirect(res, '/entrar', { 'set-cookie': clearSessionCookie() });
      return;
    }

    // Só para prints locais: existe apenas com DEV_LOGIN=1 e no 127.0.0.1. Abre sessão pelo e-mail de uma assinatura.
    if (DEV_LOGIN && req.method === 'GET' && url.pathname === '/dev/login') {
      const sub = findLiveSubscriber(url.searchParams.get('email') ?? '');
      const next = url.searchParams.get('next') ?? '/painel';
      if (!sub || !next.startsWith('/painel')) {
        send(res, 404, 'Não encontrado', 'text/plain; charset=utf-8');
        return;
      }
      redirect(res, next, { 'set-cookie': sessionCookie(createSession(sub.id), req) });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/painel/padrao') {
      const body = await readBody(req);
      if (!csrfOk(req, BASE_URL)) {
        send(res, 403, 'Pedido recusado.', 'text/plain; charset=utf-8');
        return;
      }
      const sess = requestSession(req);
      if (!sess) {
        redirect(res, '/entrar', {}, 303);
        return;
      }
      const q = new URLSearchParams(body);
      salvarPrefs(sess.subscriber.id, filtrosDaQuery(q));
      redirect(res, '/painel?salvo=1', {}, 303);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/painel/bonus/guia.pdf') {
      const sess = requestSession(req);
      if (!sess) {
        redirect(res, `/entrar?volta=${encodeURIComponent(url.pathname)}`);
        return;
      }
      const sub = currentSubscription(sess.subscriber.id);
      const vigente = sub && (sub.status === 'ativa' || sub.status === 'em_atraso' || sub.status === 'cancelada');
      if (sub?.plano !== 'anual' || !vigente || !subscriberHasAccess(sess.subscriber.id)) {
        html(res, 403, bonusNegadoPage(sub?.plano === 'mensal'));
        return;
      }
      let pdf: Buffer;
      try {
        pdf = fs.readFileSync(BONUS_PDF);
      } catch {
        html(res, 404, bonusNegadoPage(false, 'O guia ainda não está disponível. Tente de novo mais tarde.'));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': pdf.length,
        'content-disposition': 'attachment; filename="Guia-Primeira-Licitacao.pdf"',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(pdf);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/termos') {
      html(res, 200, termosPage());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/painel') {
      const sess = requestSession(req);
      if (!sess) {
        redirect(res, '/entrar');
        return;
      }
      if (!subscriberHasAccess(sess.subscriber.id)) {
        html(res, 402, semAcessoPage(semAcessoAcao(sess.subscriber)));
        return;
      }
      html(res, 200, (await painel(sess.subscriber, url.searchParams)).replace('<!--minha-assinatura-->', minhaAssinatura(sess.subscriber.id, url.searchParams.get('assinatura'))));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/vitrine') {
      sendJson(res, 200, vitrine());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/consulta') {
      const rl = consultaLimiter.check(clientIp(req));
      if (!rl.ok) {
        sendRateLimited(res, rl.retryAfterSec, true, 'Muitas consultas em pouco tempo. Aguarde um instante e tente novamente.');
        return;
      }
      const raw = (url.searchParams.get('cnpj') ?? '').trim();
      if (raw.length > 32 || !isValidCnpj(raw)) {
        sendJson(res, 400, { erro: 'CNPJ inválido' });
        return;
      }
      try {
        sendJson(res, 200, await consulta(raw));
      } catch (err) {
        if (err instanceof LookupError && err.status === 404) {
          sendJson(res, 404, { erro: 'CNPJ não encontrado' });
          return;
        }
        console.error(err);
        sendJson(res, 502, { erro: 'BrasilAPI indisponível' });
      }
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      const file = publicFile(url.pathname);
      if (file) {
        try {
          const real = fs.realpathSync(file);
          if (real.startsWith(PUBLIC_REAL + path.sep)) {
            const st = fs.statSync(real);
            const type = MIME[path.extname(real)];
            if (st.isFile() && type) {
              if (req.method === 'HEAD') {
                res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'cache-control': 'no-store' });
                res.end();
                return;
              }
              send(res, 200, fs.readFileSync(real), type);
              return;
            }
          }
        } catch {
          /* cai no 404 */
        }
      }
    }

    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { erro: 'Não encontrado' });
      return;
    }
    send(res, 404, 'Não encontrado', 'text/plain; charset=utf-8');
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof PayloadTooLargeError) {
      sendJson(res, 413, { erro: 'Requisição muito grande (limite de 16 KB).' }, { connection: 'close' });
      return;
    }
    console.error(err);
    sendJson(res, 500, { erro: 'Erro interno' });
  }
}

export function start(port = PORT, host = HOST): http.Server {
  const server = http.createServer((req, res) => {
    void handle(req, res);
  });
  const stopScheduler = startScheduler();
  server.once('close', stopScheduler);
  return server.listen(port, host, () => {
    console.log(`Licitação na Hora em http://${host}:${port}`);
  });
}

const isMain = process.argv[1] && (process.argv[1].endsWith('web.ts') || process.argv[1].endsWith('web.js'));
if (isMain) start();
