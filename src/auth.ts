import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { openDb } from './db.ts';
import { MAIL_OUTBOX } from './paths.ts';

export const COOKIE = 'lnh_sessao';
export const TOKEN_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RATE_WINDOW_MS = 15 * 60 * 1000;
export const RATE_MAX = Number(process.env.LOGIN_RATE_MAX ?? 5);
export const NEUTRAL_MSG = 'Se o e-mail tiver assinatura, enviamos o link.';

export type Subscriber = {
  id: string;
  cnpj: string;
  email: string;
  status: 'teste' | 'ativo' | 'cancelado';
  created_at: string;
};

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function newId(bytes = 16): string {
  return crypto.randomBytes(bytes).toString('hex');
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  if (/[\x00-\x1f\x7f<>]/.test(email)) return false;
  const at = email.indexOf('@');
  if (at < 1 || at > 64 || email.indexOf('@', at + 1) !== -1) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function addSubscriber(cnpj: string, email: string): { subscriber: Subscriber; created: boolean } {
  const mail = normalizeEmail(email);
  const d = openDb();
  const existing = d.prepare(`SELECT * FROM subscribers WHERE email = ?`).get(mail) as Subscriber | undefined;
  if (existing) {
    if (existing.cnpj !== cnpj) {
      throw new Error(`e-mail já cadastrado em outro CNPJ (${existing.cnpj})`);
    }
    if (existing.status === 'cancelado') {
      d.prepare(`UPDATE subscribers SET status = 'teste' WHERE id = ?`).run(existing.id);
      return { subscriber: { ...existing, status: 'teste' }, created: false };
    }
    return { subscriber: existing, created: false };
  }
  const row: Subscriber = {
    id: newId(),
    cnpj,
    email: mail,
    status: 'teste',
    created_at: new Date().toISOString(),
  };
  d.prepare(
    `INSERT INTO subscribers (id, cnpj, email, status, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(row.id, row.cnpj, row.email, row.status, row.created_at);
  return { subscriber: row, created: true };
}

export function findLiveSubscriber(email: string): Subscriber | undefined {
  return openDb().prepare(
    `SELECT * FROM subscribers WHERE email = ? AND status IN ('teste', 'ativo')`,
  ).get(normalizeEmail(email)) as Subscriber | undefined;
}

export function getSubscriber(id: string): Subscriber | undefined {
  return openDb().prepare(`SELECT * FROM subscribers WHERE id = ?`).get(id) as Subscriber | undefined;
}

/** Único ponto de envio. Hoje grava um arquivo; trocar o provedor é só mudar aqui. */
export function sendMail(opts: { to: string; subject: string; text: string; preheader?: string }): string {
  fs.mkdirSync(MAIL_OUTBOX, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safe = opts.to.replace(/[^a-z0-9@._-]+/gi, '_').slice(0, 80);
  const file = path.join(MAIL_OUTBOX, `${stamp}-${safe}.txt`);
  const body = `To: ${opts.to}\nSubject: ${opts.subject}\n${opts.preheader ? `Preheader: ${opts.preheader}\n` : ''}\n${opts.text}\n`;
  fs.writeFileSync(file, body);
  console.log(`e-mail (simulado) para ${opts.to} → ${file}`);
  return file;
}

const hitsEmail = new Map<string, number[]>();
const hitsIp = new Map<string, number[]>();

function prune(map: Map<string, number[]>, key: string, now: number): number[] {
  const arr = (map.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length === 0) map.delete(key);
  else map.set(key, arr);
  return arr;
}

export function allowLoginRequest(email: string, ip: string): boolean {
  const now = Date.now();
  const mail = normalizeEmail(email);
  const e = prune(hitsEmail, mail, now);
  const i = prune(hitsIp, ip, now);
  if (e.length >= RATE_MAX || i.length >= RATE_MAX) return false;
  e.push(now);
  i.push(now);
  hitsEmail.set(mail, e);
  hitsIp.set(ip, i);
  return true;
}

/** Destino depois do login: só caminhos do painel (evita redirecionar para fora). */
export function safeVolta(v: string | null | undefined): string {
  return v && v.startsWith('/painel') && !v.startsWith('//') && !/[\\\s]/.test(v) ? v : '/painel';
}

export function requestLoginLink(email: string, baseUrl: string, opts: { volta?: string; extra?: string } = {}): void {
  const sub = findLiveSubscriber(email);
  if (!sub) return;
  const token = newToken();
  const expires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
  openDb().prepare(
    `INSERT INTO login_tokens (token_hash, subscriber_id, expires_at, used_at) VALUES (?, ?, ?, NULL)`,
  ).run(hashToken(token), sub.id, expires);
  const volta = safeVolta(opts.volta);
  const link = `${baseUrl}/entrar/confirmar?t=${encodeURIComponent(token)}${volta === '/painel' ? '' : `&volta=${encodeURIComponent(volta)}`}`;
  const text = [
    'Olá,',
    '',
    'Use o link abaixo para entrar no painel da Licitação na Hora.',
    'Ele vale por 15 minutos e só pode ser usado uma vez.',
    '',
    link,
    '',
    ...(opts.extra ? [opts.extra, ''] : []),
    'Se você não pediu este acesso, ignore esta mensagem.',
  ].join('\n');
  const file = sendMail({
    to: sub.email,
    subject: 'Seu link para entrar — Licitação na Hora',
    text,
  });
  console.log(`link mágico (${sub.email}): ${link}`);
  console.log(`arquivo: ${file}`);
}

export type ConfirmResult =
  | { ok: true; sessionId: string }
  | { ok: false; reason: 'invalid' | 'used' | 'expired' };

export function confirmToken(raw: string): ConfirmResult {
  const token = raw.trim();
  if (!token) return { ok: false, reason: 'invalid' };
  const d = openDb();
  const row = d.prepare(
    `SELECT token_hash, subscriber_id, expires_at, used_at FROM login_tokens WHERE token_hash = ?`,
  ).get(hashToken(token)) as
    | { token_hash: string; subscriber_id: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!row) return { ok: false, reason: 'invalid' };
  if (row.used_at) return { ok: false, reason: 'used' };
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
  const sub = getSubscriber(row.subscriber_id);
  if (!sub || (sub.status !== 'teste' && sub.status !== 'ativo')) return { ok: false, reason: 'invalid' };
  const now = new Date().toISOString();
  const sessionId = newId(32);
  const expires = sessionExpiry();
  d.exec('BEGIN');
  try {
    const used = d.prepare(
      `UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL`,
    ).run(now, row.token_hash);
    if (Number(used.changes) !== 1) {
      d.exec('ROLLBACK');
      return { ok: false, reason: 'used' };
    }
    d.prepare(
      `INSERT INTO sessions (id, subscriber_id, expires_at) VALUES (?, ?, ?)`,
    ).run(sessionId, sub.id, expires);
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  return { ok: true, sessionId };
}

export function sessionOf(sessionId: string): { subscriber: Subscriber; expiresAt: string } | undefined {
  if (!sessionId) return undefined;
  const row = openDb().prepare(`
    SELECT s.expires_at, sub.id, sub.cnpj, sub.email, sub.status, sub.created_at
    FROM sessions s
    JOIN subscribers sub ON sub.id = s.subscriber_id
    WHERE s.id = ?
  `).get(sessionId) as
    | (Subscriber & { expires_at: string })
    | undefined;
  if (!row) return undefined;
  if (new Date(row.expires_at).getTime() <= Date.now()) return undefined;
  if (row.status !== 'teste' && row.status !== 'ativo') return undefined;
  const { expires_at, ...subscriber } = row;
  return { subscriber, expiresAt: expires_at };
}

export function destroySession(sessionId: string): void {
  if (!sessionId) return;
  openDb().prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionId);
}

export function parseCookies(req: http.IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

export function requestSession(req: http.IncomingMessage) {
  return sessionOf(parseCookies(req)[COOKIE] ?? '');
}

function isLocalHost(host: string): boolean {
  const h = host.replace(/:\d+$/, '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function sessionCookie(sessionId: string, req: http.IncomingMessage): string {
  const host = req.headers.host ?? '127.0.0.1';
  const parts = [
    `${COOKIE}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (!isLocalHost(host)) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(): string {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function csrfOk(req: http.IncomingMessage, baseUrl: string): boolean {
  const allowed = [baseUrl, baseUrl.replace('127.0.0.1', 'localhost')];
  const origin = req.headers.origin;
  if (origin) return allowed.some((a) => origin === a);
  const referer = req.headers.referer ?? '';
  if (referer) return allowed.some((a) => referer.startsWith(a + '/') || referer === a);
  return false;
}

export function clientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  if (raw) {
    const first = raw.split(',')[0]?.trim() ?? '';
    if (/^[0-9a-fA-F:.]{3,45}$/.test(first)) return first;
  }
  return req.socket.remoteAddress ?? '0.0.0.0';
}

function sessionExpiry(): string {
  return new Date(Date.now() + SESSION_TTL_MS).toISOString();
}

/** Sessão direta (só a rota de dev usa). */
export function createSession(subscriberId: string): string {
  const id = newId(32);
  openDb().prepare(`INSERT INTO sessions (id, subscriber_id, expires_at) VALUES (?, ?, ?)`).run(id, subscriberId, sessionExpiry());
  return id;
}

/**
 * Assinante vindo do checkout. Novo entra como 'cancelado' (sem acesso) até o 1º pagamento,
 * quando a cobrança o passa para 'ativo'. Existente com o mesmo e-mail e CNPJ é reaproveitado.
 */
export function subscriberForCheckout(cnpj: string, email: string): Subscriber {
  const mail = normalizeEmail(email);
  const d = openDb();
  const existing = d.prepare(`SELECT * FROM subscribers WHERE email = ?`).get(mail) as Subscriber | undefined;
  if (existing) {
    if (existing.cnpj !== cnpj) throw new Error('Este e-mail já está ligado a outro CNPJ.');
    return existing;
  }
  const row: Subscriber = { id: newId(), cnpj, email: mail, status: 'cancelado', created_at: new Date().toISOString() };
  d.prepare(`INSERT INTO subscribers (id, cnpj, email, status, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(row.id, row.cnpj, row.email, row.status, row.created_at);
  return row;
}
