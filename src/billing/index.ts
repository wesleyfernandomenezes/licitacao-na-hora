/**
 * Cobrança: interface única. Provedor padrão = fake (local). BILLING_PROVIDER=asaas liga o adaptador Asaas (não testado).
 * As regras ficam em domain.ts (transition, refundDecision, hasAccess); aqui só banco + provedor.
 */
import crypto from 'node:crypto';
import { openDb } from '../db.ts';
import { requestLoginLink } from '../auth.ts';
import { asaasProvider } from './asaas.ts';
import { bonusLinha } from './emails.ts';
import {
  accessUntil, hasAccess, refundDecision, refundPolicyFromEnv, transition,
  type DomainEvent, type Metodo, type Plano, type SubState, type SubStatus, type SubscriberStatus,
} from './domain.ts';
import { fakeProvider } from './fake.ts';
import { WebhookError, type BillingEvent, type BillingProvider, type Checkout, type PlanInfo } from './provider.ts';

export { accessUntil, hasAccess, WebhookError };
export type { BillingEvent, Checkout, Metodo, Plano };

export const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:3000';
let provider: BillingProvider | null = null;
export function getProvider(name = process.env.BILLING_PROVIDER ?? 'fake'): BillingProvider {
  if (name === 'fake') return fakeProvider;
  if (name === 'asaas') return (provider ??= asaasProvider());
  throw new Error(`provedor de cobrança desconhecido: ${name}`);
}

type SubRow = {
  id: string; subscriber_id: string; plano: Plano; metodo: Metodo; status: SubStatus; provider: string; provider_id: string | null;
  current_period_start: string | null; current_period_end: string | null; cancel_at_period_end: number; started_at: string;
};
type PayRow = { id: string; subscription_id: string; valor_centavos: number; status: string; paid_at: string | null; provider_id: string | null };

const newId = (p: string) => `${p}_${crypto.randomBytes(8).toString('hex')}`;
const d = () => openDb();

export function getPlan(id: Plano): PlanInfo {
  const r = d().prepare(`SELECT id, valor_centavos, intervalo FROM plans WHERE id = ?`).get(id) as { id: Plano; valor_centavos: number; intervalo: 'mes' | 'ano' } | undefined;
  if (!r) throw new Error(`plano inexistente: ${id}`);
  return { id: r.id, valorCentavos: r.valor_centavos, intervalo: r.intervalo };
}

export function getSubscription(id: string): SubRow {
  const r = d().prepare(`SELECT * FROM subscriptions WHERE id = ?`).get(id) as SubRow | undefined;
  if (!r) throw new Error(`assinatura inexistente: ${id}`);
  return r;
}

export function listPayments(subscriptionId: string): PayRow[] {
  return d().prepare(`SELECT * FROM payments WHERE subscription_id = ? ORDER BY due_date, rowid`).all(subscriptionId) as PayRow[];
}

const toState = (s: SubRow): SubState => ({
  status: s.status, plano: s.plano, periodStart: s.current_period_start, periodEnd: s.current_period_end, cancelAtPeriodEnd: !!s.cancel_at_period_end,
});

/** Aplica um evento de domínio e grava assinatura, pagamento e assinante juntos. */
function apply(sub: SubRow, ev: DomainEvent, paymentId?: string, paidAt?: string): SubRow {
  const t = transition(toState(sub), ev);
  const db = d();
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE subscriptions SET status = ?, current_period_start = ?, current_period_end = ?, cancel_at_period_end = ? WHERE id = ?`)
      .run(t.sub.status, t.sub.periodStart, t.sub.periodEnd, t.sub.cancelAtPeriodEnd ? 1 : 0, sub.id);
    if (t.payment && paymentId) {
      db.prepare(`UPDATE payments SET status = ?, paid_at = COALESCE(?, paid_at) WHERE id = ?`).run(t.payment, t.payment === 'pago' ? paidAt ?? null : null, paymentId);
    }
    if (t.subscriber) db.prepare(`UPDATE subscribers SET status = ? WHERE id = ?`).run(t.subscriber, sub.subscriber_id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return getSubscription(sub.id);
}

export async function createCustomer(subscriberId: string): Promise<{ id: string }> {
  const s = d().prepare(`SELECT email, cnpj FROM subscribers WHERE id = ?`).get(subscriberId) as { email: string; cnpj: string } | undefined;
  if (!s) throw new Error('assinante inexistente');
  return getProvider().createCustomer(s);
}

export async function createSubscription(subscriberId: string, plano: Plano, metodo: Metodo, now = new Date().toISOString()) {
  const p = getProvider();
  const plan = getPlan(plano);
  const customer = await createCustomer(subscriberId);
  const due = now.slice(0, 10);
  const r = await p.createSubscription({ customerId: customer.id, plano: plan, metodo, firstDueDate: due });
  const subId = newId('sub');
  const payId = newId('pay');
  const db = d();
  db.prepare(`INSERT INTO subscriptions (id, subscriber_id, plano, metodo, status, provider, provider_id, cancel_at_period_end, started_at)
    VALUES (?, ?, ?, ?, 'pendente', ?, ?, 0, ?)`).run(subId, subscriberId, plano, metodo, p.name, r.subscriptionId, now);
  db.prepare(`INSERT INTO payments (id, subscription_id, valor_centavos, metodo, status, due_date, provider_id) VALUES (?, ?, ?, ?, 'pendente', ?, ?)`)
    .run(payId, subId, plan.valorCentavos, metodo, r.dueDate, r.paymentId);
  return { subscriptionId: subId, paymentId: payId, providerPaymentId: r.paymentId };
}

export async function getCheckout(subscriptionId: string): Promise<Checkout> {
  const sub = getSubscription(subscriptionId);
  const pay = listPayments(subscriptionId).reverse().find((x) => x.status === 'pendente');
  if (!pay?.provider_id) throw new Error('nenhum pagamento pendente');
  return getProvider(sub.provider).getCheckout(pay.provider_id, sub.metodo);
}

export async function cancelSubscription(subscriptionId: string): Promise<SubRow> {
  const sub = getSubscription(subscriptionId);
  if (sub.provider_id) await getProvider(sub.provider).cancelSubscription(sub.provider_id);
  return apply(sub, { kind: 'cancelar' });
}

/** Desfaz o cancelamento agendado, se ainda está no período (+ carência). Não cobra nada. */
export async function reactivateSubscription(subscriptionId: string, now = new Date().toISOString()): Promise<SubRow | null> {
  const sub = getSubscription(subscriptionId);
  const vigente = (sub.status === 'ativa' || sub.status === 'em_atraso') && sub.cancel_at_period_end === 1
    && sub.current_period_end != null && accessUntil(sub.current_period_end) > now;
  if (!vigente) return null;
  if (sub.provider_id) await getProvider(sub.provider).reactivateSubscription(sub.provider_id);
  return apply(sub, { kind: 'reativar' });
}

/**
 * Troca a forma de pagamento. Vale para a próxima cobrança; cobranças pendentes passam ao novo método.
 * Em atraso: gera uma cobrança pendente no novo método (paga, a assinatura volta a ativa).
 */
export async function changePaymentMethod(subscriptionId: string, metodo: Metodo): Promise<{ sub: SubRow; cobranca?: PayRow }> {
  const sub = getSubscription(subscriptionId);
  const p = getProvider(sub.provider);
  if (sub.provider_id) await p.changePaymentMethod(sub.provider_id, metodo);
  d().prepare(`UPDATE subscriptions SET metodo = ? WHERE id = ?`).run(metodo, sub.id);
  d().prepare(`UPDATE payments SET metodo = ? WHERE subscription_id = ? AND status = 'pendente'`).run(metodo, sub.id);
  let cobranca = listPayments(sub.id).find((x) => x.status === 'pendente');
  if (sub.status === 'em_atraso' && !cobranca) {
    const valor = getPlan(sub.plano).valorCentavos;
    const hoje = new Date().toISOString().slice(0, 10);
    const r = await p.createCharge({ subscriptionId: sub.provider_id ?? sub.id, valorCentavos: valor, metodo, dueDate: hoje });
    const id = newId('pay');
    d().prepare(`INSERT INTO payments (id, subscription_id, valor_centavos, metodo, status, due_date, provider_id) VALUES (?, ?, ?, ?, 'pendente', ?, ?)`)
      .run(id, sub.id, valor, metodo, hoje, r.paymentId);
    cobranca = d().prepare(`SELECT * FROM payments WHERE id = ?`).get(id) as PayRow;
  }
  return { sub: getSubscription(sub.id), cobranca };
}

export async function refundPayment(subscriptionId: string, now = new Date().toISOString()) {
  const sub = getSubscription(subscriptionId);
  const pagos = listPayments(subscriptionId).filter((x) => x.status === 'pago' && x.paid_at);
  if (!pagos.length || !sub.current_period_start || !sub.current_period_end) return { ok: false as const, motivo: 'nenhum pagamento' };
  const ultimo = pagos[pagos.length - 1];
  const dec = refundDecision({
    plano: sub.plano, firstPaidAt: pagos[0].paid_at!, now, valorPagoCentavos: ultimo.valor_centavos,
    periodStart: sub.current_period_start, periodEnd: sub.current_period_end, policy: refundPolicyFromEnv(),
  });
  if (!dec.ok) return dec;
  await getProvider(sub.provider).refundPayment(ultimo.provider_id ?? '', dec.valorCentavos);
  if (sub.provider_id) await getProvider(sub.provider).cancelSubscription(sub.provider_id);
  d().prepare(`UPDATE payments SET refunded_centavos = ? WHERE id = ?`).run(dec.valorCentavos, ultimo.id);
  apply(sub, { kind: 'reembolsado' }, ultimo.id);
  return dec;
}

export function parseWebhook(providerName: string, headers: Record<string, string | string[] | undefined>, rawBody: string): BillingEvent {
  return getProvider(providerName).parseWebhook(headers, rawBody);
}

/** Valida, grava (idempotente por provider + event_id) e aplica. Evento repetido não reprocessa. */
export function handleWebhook(providerName: string, headers: Record<string, string | string[] | undefined>, rawBody: string) {
  const ev = parseWebhook(providerName, headers, rawBody);
  const ins = d().prepare(`INSERT INTO webhook_events (provider, event_id, tipo, payload) VALUES (?, ?, ?, ?) ON CONFLICT (provider, event_id) DO NOTHING`)
    .run(ev.provider, ev.eventId, ev.tipo, rawBody);
  if (Number(ins.changes) === 0) return { duplicado: true, event: ev };
  try {
    processEvent(ev);
  } catch (e) {
    // Falhou: tira o registro para o reenvio do provedor ser processado (não conta como duplicado).
    d().prepare(`DELETE FROM webhook_events WHERE provider = ? AND event_id = ?`).run(ev.provider, ev.eventId);
    throw e;
  }
  d().prepare(`UPDATE webhook_events SET processed_at = ? WHERE provider = ? AND event_id = ?`).run(new Date().toISOString(), ev.provider, ev.eventId);
  return { duplicado: false, event: ev };
}

function processEvent(ev: BillingEvent): void {
  if (ev.kind === 'ignorado' || ev.kind === 'autorizacao_ativa') return;
  let pay = ev.paymentId
    ? d().prepare(`SELECT * FROM payments WHERE provider_id = ?`).get(ev.paymentId) as PayRow | undefined
    : undefined;
  let sub: SubRow | undefined = pay ? getSubscription(pay.subscription_id) : undefined;
  if (!sub && ev.subscriptionId) {
    sub = d().prepare(`SELECT * FROM subscriptions WHERE provider = ? AND provider_id = ?`).get(ev.provider, ev.subscriptionId) as SubRow | undefined;
  }
  if (!sub) throw new WebhookError('assinatura não encontrada para o evento', 404);
  if (!pay && ev.paymentId) {
    // Cobrança recorrente gerada pelo provedor (assinatura ou Pix Automático): registra antes de aplicar.
    const id = newId('pay');
    d().prepare(`INSERT INTO payments (id, subscription_id, valor_centavos, metodo, status, due_date, provider_id) VALUES (?, ?, ?, ?, 'pendente', ?, ?)`)
      .run(id, sub.id, ev.valorCentavos ?? getPlan(sub.plano).valorCentavos, sub.metodo, ev.at.slice(0, 10), ev.paymentId);
    pay = d().prepare(`SELECT * FROM payments WHERE id = ?`).get(id) as PayRow;
  }
  const domain: DomainEvent = ev.kind === 'pago' ? { kind: 'pago', at: ev.at } : { kind: ev.kind };
  const depois = apply(sub, domain, pay?.id, ev.at);
  // 1º pagamento confirmado: manda o link de acesso (e-mail local).
  if (ev.kind === 'pago' && depois.status === 'ativa' && listPayments(sub.id).filter((x) => x.status === 'pago').length === 1) {
    const s = d().prepare(`SELECT email FROM subscribers WHERE id = ?`).get(sub.subscriber_id) as { email: string };
    // Anual: o bônus fica no painel (rota protegida), nunca anexado nem em link público.
    const extra = sub.plano === 'anual' ? bonusLinha() : undefined;
    requestLoginLink(s.email, APP_URL, { extra });
  }
}

/** Acesso ao painel para o assinante (usa hasAccess do domínio). */
export function subscriberHasAccess(subscriberId: string, now = new Date().toISOString()): boolean {
  const s = d().prepare(`SELECT status FROM subscribers WHERE id = ?`).get(subscriberId) as { status: SubscriberStatus } | undefined;
  if (!s) return false;
  const subs = d().prepare(`SELECT status, current_period_end AS periodEnd FROM subscriptions WHERE subscriber_id = ?`).all(subscriberId) as Array<{ status: SubStatus; periodEnd: string | null }>;
  return hasAccess(s, subs, now);
}

/** Assinatura mais recente do assinante (para "Minha assinatura"). */
export function currentSubscription(subscriberId: string): SubRow | undefined {
  return d().prepare(`SELECT * FROM subscriptions WHERE subscriber_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(subscriberId) as SubRow | undefined;
}

/** Assinatura que já dá acesso pago para este e-mail ou CNPJ (para não duplicar no checkout). */
export function activePaidFor(email: string, cnpj: string): SubRow | undefined {
  return d().prepare(`
    SELECT sub.* FROM subscriptions sub JOIN subscribers s ON s.id = sub.subscriber_id
    WHERE (s.email = ? OR s.cnpj = ?) AND sub.status IN ('ativa', 'em_atraso') AND sub.current_period_end > ?
    LIMIT 1`).get(email.trim().toLowerCase(), cnpj, new Date().toISOString()) as SubRow | undefined;
}

export function markOverdue(paymentId: string): void {
  const pay = d().prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId) as PayRow;
  apply(getSubscription(pay.subscription_id), { kind: 'vencido' }, pay.id);
}

export function endSubscription(subscriptionId: string): void {
  apply(getSubscription(subscriptionId), { kind: 'encerrar' });
}

/** Pix avulso: a cobrança da renovação. No fake, criada aqui; no Asaas, a assinatura gera e chega por webhook. */
export function ensureRenewalCharge(subscriptionId: string): PayRow | undefined {
  const sub = getSubscription(subscriptionId);
  const pend = listPayments(subscriptionId).find((x) => x.status === 'pendente');
  if (pend || sub.provider !== 'fake' || !sub.current_period_end) return pend;
  const id = newId('pay');
  d().prepare(`INSERT INTO payments (id, subscription_id, valor_centavos, metodo, status, due_date, provider_id) VALUES (?, ?, ?, ?, 'pendente', ?, ?)`)
    .run(id, sub.id, getPlan(sub.plano).valorCentavos, sub.metodo, sub.current_period_end.slice(0, 10), `fake_pay_${crypto.randomBytes(6).toString('hex')}`);
  return d().prepare(`SELECT * FROM payments WHERE id = ?`).get(id) as PayRow;
}

export type { SubRow, PayRow };
