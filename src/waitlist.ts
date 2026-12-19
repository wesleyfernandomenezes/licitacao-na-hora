import crypto from 'node:crypto';
import { openDb } from './db.ts';

export type WaitlistRow = {
  id: string;
  nome: string;
  email: string;
  whatsapp: string | null;
  cnpj: string;
  status: 'active' | 'unsubscribed';
  unsubscribe_token: string;
  consent_at: string;
  created_at: string;
  unsubscribed_at: string | null;
};

function digits(s: string): string {
  return s.replace(/\D/g, '');
}

export function addToWaitlist(input: {
  nome: string;
  email: string;
  whatsapp?: string | null;
  cnpj: string;
  consentAt?: string;
}): { row: WaitlistRow; created: boolean; reactivated: boolean } {
  const db = openDb();
  const nome = input.nome.trim();
  const email = input.email.trim().toLowerCase();
  const whatsapp = input.whatsapp?.trim() ? input.whatsapp.trim() : null;
  const cnpj = digits(input.cnpj);
  const now = input.consentAt ?? new Date().toISOString();

  const existing = db
    .prepare(`SELECT * FROM waitlist WHERE email = ? AND cnpj = ? LIMIT 1`)
    .get(email, cnpj) as WaitlistRow | undefined;

  if (existing) {
    const reactivated = existing.status === 'unsubscribed';
    db.prepare(
      `UPDATE waitlist
       SET nome = ?, whatsapp = COALESCE(?, whatsapp), status = 'active', consent_at = ?, unsubscribed_at = NULL
       WHERE id = ?`,
    ).run(nome, whatsapp, now, existing.id);
    const updated = db.prepare(`SELECT * FROM waitlist WHERE id = ?`).get(existing.id) as WaitlistRow;
    return { row: updated, created: false, reactivated };
  }

  const id = crypto.randomBytes(12).toString('hex');
  const token = crypto.randomBytes(24).toString('base64url');
  db.prepare(
    `INSERT INTO waitlist (id, nome, email, whatsapp, cnpj, status, unsubscribe_token, consent_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
  ).run(id, nome, email, whatsapp, cnpj, token, now, now);

  const row = db.prepare(`SELECT * FROM waitlist WHERE id = ?`).get(id) as WaitlistRow;
  return { row, created: true, reactivated: false };
}

export function listActiveWaitlist(): WaitlistRow[] {
  return openDb()
    .prepare(`SELECT * FROM waitlist WHERE status = 'active' ORDER BY created_at ASC`)
    .all() as WaitlistRow[];
}

export function getWaitlistByToken(token: string): WaitlistRow | undefined {
  if (!token) return undefined;
  return openDb()
    .prepare(`SELECT * FROM waitlist WHERE unsubscribe_token = ? LIMIT 1`)
    .get(token) as WaitlistRow | undefined;
}

export function unsubscribeByToken(token: string): WaitlistRow | null {
  const row = getWaitlistByToken(token);
  if (!row) return null;
  const now = new Date().toISOString();
  openDb()
    .prepare(
      `UPDATE waitlist
       SET status = 'unsubscribed', unsubscribed_at = COALESCE(unsubscribed_at, ?)
       WHERE id = ?`,
    )
    .run(now, row.id);
  return getWaitlistByToken(token) ?? null;
}
