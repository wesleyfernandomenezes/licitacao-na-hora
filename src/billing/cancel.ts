/**
 * Cancelamento num lugar só: painel, atendimento (npm run sub:cancel) e, depois, a palavra-chave do WhatsApp.
 * Efeito: cancel_at_period_end (acesso até o fim do período), registro em `cancellations` e e-mail local.
 * Idempotente: se já está cancelada, não grava de novo nem manda outro e-mail.
 */
import crypto from 'node:crypto';
import { openDb } from '../db.ts';
import { baseVars, dataBr, enviar, nomeCliente } from './emails.ts';
import { cancelSubscription, type SubRow } from './index.ts';

export type Canal = 'painel' | 'atendimento';
export class CancelError extends Error {}

type Alvo = SubRow & { email: string; cnpj: string };

/** Assinatura vigente (ativa ou em atraso, período não terminou) por id do assinante, CNPJ ou e-mail. */
export function findCancelable(q: { subscriberId?: string; cnpj?: string; email?: string }): Alvo | undefined {
  const [col, val] = q.subscriberId ? ['s.id', q.subscriberId] : q.cnpj ? ['s.cnpj', q.cnpj.replace(/\D/g, '')] : ['s.email', (q.email ?? '').trim().toLowerCase()];
  return openDb().prepare(`
    SELECT sub.*, s.email, s.cnpj FROM subscriptions sub JOIN subscribers s ON s.id = sub.subscriber_id
    WHERE ${col} = ? AND sub.status IN ('ativa', 'em_atraso') AND sub.current_period_end > ?
    ORDER BY sub.started_at DESC LIMIT 1`).get(val, new Date().toISOString()) as Alvo | undefined;
}

export async function cancelar(q: { subscriberId?: string; cnpj?: string; email?: string }, quem: { canal: Canal; por: string; motivo?: string }) {
  const alvo = findCancelable(q);
  if (!alvo) throw new CancelError(`nenhuma assinatura ativa para ${q.cnpj ? `o CNPJ ${q.cnpj}` : q.email ? `o e-mail ${q.email}` : 'este assinante'}`);
  if (alvo.cancel_at_period_end) return { jaCancelada: true as const, sub: alvo };
  const sub = await cancelSubscription(alvo.id);
  openDb().prepare(`INSERT INTO cancellations (id, subscription_id, canal, por, motivo, at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(`can_${crypto.randomBytes(8).toString('hex')}`, sub.id, quem.canal, quem.por, quem.motivo ?? null, new Date().toISOString());
  enviar('cancelamento', alvo.email, {
    ...baseVars({ nome: await nomeCliente(alvo.cnpj), email: alvo.email, plano: sub.plano, metodo: sub.metodo, cnpj: alvo.cnpj }),
    data_fim_acesso: dataBr(sub.current_period_end),
  });
  return { jaCancelada: false as const, sub: { ...sub, email: alvo.email, cnpj: alvo.cnpj } };
}
