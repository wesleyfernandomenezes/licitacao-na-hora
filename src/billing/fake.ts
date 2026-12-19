import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type { Metodo } from './domain.ts';
import { WebhookError, type BillingEvent, type BillingProvider, type Checkout } from './provider.ts';

/** Provedor falso: simula Pix, Pix Automático e cartão (aprovar/recusar). Nada sai da máquina. */
const id = (p: string) => `fake_${p}_${crypto.randomBytes(6).toString('hex')}`;

export function webhookSecret(): string {
  return process.env.BILLING_WEBHOOK_SECRET ?? 'segredo-local-de-teste';
}

export const fakeProvider: BillingProvider & {
  simulate(paymentId: string, resultado: 'aprovar' | 'recusar' | 'vencer', extra?: { subscriptionId?: string; at?: string }): { headers: Record<string, string>; body: string };
} = {
  name: 'fake',

  async createCustomer() {
    return { id: id('cus') };
  },

  async createSubscription({ firstDueDate }) {
    return { subscriptionId: id('sub'), paymentId: id('pay'), dueDate: firstDueDate };
  },

  async getCheckout(paymentId: string, metodo: Metodo): Promise<Checkout> {
    if (metodo === 'cartao') {
      // Cartão nunca é digitado na nossa página: no real é a página segura do provedor; aqui, uma página de teste com aprovar/recusar.
      return { kind: 'url', url: `/teste/pagamento/${encodeURIComponent(paymentId)}`, teste: true };
    }
    const recorrente = metodo === 'pix_automatico';
    const copiaECola = `TESTE-PIX${recorrente ? '-AUTOMATICO' : ''}-${paymentId}-NAO-PAGUE`;
    const qrDataUrl = await QRCode.toDataURL(copiaECola, { margin: 1, width: 240 });
    return {
      kind: 'pix', qrDataUrl, copiaECola, recorrente, teste: true,
      expiraEm: new Date(Date.now() + 30 * 60_000).toISOString(),
    };
  },

  async cancelSubscription() {},
  async reactivateSubscription() {},
  async changePaymentMethod() {},
  async createCharge() {
    return { paymentId: id('pay') };
  },
  async refundPayment() {},

  parseWebhook(headers, rawBody): BillingEvent {
    if (headers['x-billing-secret'] !== webhookSecret()) throw new WebhookError('segredo inválido', 401);
    let j: { id?: string; tipo?: string; paymentId?: string; subscriptionId?: string; at?: string };
    try {
      j = JSON.parse(rawBody);
    } catch {
      throw new WebhookError('JSON inválido');
    }
    if (!j.id || !j.tipo) throw new WebhookError('evento sem id ou tipo');
    const kind = ({ aprovado: 'pago', recusado: 'recusado', vencido: 'vencido', reembolsado: 'reembolsado', autorizacao_ativa: 'autorizacao_ativa' } as const)[j.tipo as 'aprovado'] ?? 'ignorado';
    return { provider: 'fake', eventId: j.id, tipo: j.tipo, kind, paymentId: j.paymentId, subscriptionId: j.subscriptionId, at: j.at ?? new Date().toISOString() };
  },

  /** Gera o webhook que o "provedor" mandaria. */
  simulate(paymentId, resultado, extra = {}) {
    const tipo = { aprovar: 'aprovado', recusar: 'recusado', vencer: 'vencido' }[resultado];
    const body = JSON.stringify({ id: id('evt'), tipo, paymentId, subscriptionId: extra.subscriptionId, at: extra.at });
    return { headers: { 'x-billing-secret': webhookSecret() }, body };
  },
};
