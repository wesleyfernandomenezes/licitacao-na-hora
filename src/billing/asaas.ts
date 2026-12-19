/**
 * NÃO TESTADO contra a API: conferir rotas, campos e eventos na doc e no sandbox antes de ligar.
 *
 * Adaptador Asaas, escrito só a partir da documentação pública. Desligado por padrão:
 * só é usado com BILLING_PROVIDER=asaas e exige ASAAS_API_KEY e ASAAS_BASE_URL
 * (ex.: https://api-sandbox.asaas.com). Webhook valida ASAAS_WEBHOOK_TOKEN no header asaas-access-token.
 * Cartão: sempre a página de pagamento hospedada do Asaas (invoiceUrl); nunca tokenizamos cartão na nossa página.
 *
 * Páginas usadas (consultadas em 14/11/2026):
 * - Criar cliente: https://docs.asaas.com/reference/criar-novo-cliente  (POST /v3/customers, header access_token)
 * - Criar cobrança: https://docs.asaas.com/reference/criar-nova-cobranca  (POST /v3/payments, pixAutomaticAuthorizationId)
 * - Criar assinatura: https://docs.asaas.com/reference/criar-nova-assinatura  (POST /v3/subscriptions, cycle MONTHLY|YEARLY)
 * - Pix / QR Code: https://docs.asaas.com/docs/cobrancas-via-pix  (GET /v3/payments/{id}/pixQrCode → encodedImage, payload)
 * - Estorno: https://docs.asaas.com/reference/refund-payment  (POST /v3/payments/{id}/refund, value opcional)
 * - Pix Automático: https://docs.asaas.com/docs/pix-automatico-implementacao
 *   e https://docs.asaas.com/reference/create-an-automatic-pix-authorization  (POST /v3/pix/automatic/authorizations)
 * - Webhooks: https://docs.asaas.com/docs/receba-eventos-do-asaas-no-seu-endpoint-de-webhook
 *   e https://docs.asaas.com/docs/webhook-para-cobrancas e https://docs.asaas.com/docs/events-for-automatic-pix
 * A conferir (não li a página): DELETE /v3/subscriptions/{id}, GET /v3/subscriptions/{id}/payments,
 * GET /v3/payments/{id} (invoiceUrl), campos de immediateQrCode e o evento PAYMENT_REFUNDED.
 */
import type { Metodo } from './domain.ts';
import { WebhookError, type BillingEvent, type BillingProvider, type Checkout } from './provider.ts';

type Http = (url: string, init: RequestInit) => Promise<Response>;

export function asaasProvider(env: NodeJS.ProcessEnv = process.env, http: Http = fetch): BillingProvider {
  const key = env.ASAAS_API_KEY;
  const base = env.ASAAS_BASE_URL;
  if (!key || !base) throw new Error('Asaas desligado: defina ASAAS_API_KEY e ASAAS_BASE_URL (e BILLING_PROVIDER=asaas)');
  const hook = env.ASAAS_WEBHOOK_TOKEN;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await http(`${base!.replace(/\/$/, '')}${path}`, {
      method,
      headers: { access_token: key!, 'content-type': 'application/json', 'user-agent': 'LicitacaoNaHora/0.1' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Asaas ${method} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  const reais = (c: number) => Math.round(c) / 100;

  return {
    name: 'asaas',

    async createCustomer(c) {
      const r = await call<{ id: string }>('POST', '/v3/customers', { name: c.nome ?? c.email, cpfCnpj: c.cnpj, email: c.email });
      return { id: r.id };
    },

    async createSubscription({ customerId, plano, metodo, firstDueDate }) {
      const value = reais(plano.valorCentavos);
      if (metodo === 'pix_automatico') {
        const auth = await call<{ id: string; paymentId?: string; immediateQrCode?: { paymentId?: string } }>('POST', '/v3/pix/automatic/authorizations', {
          customerId,
          frequency: plano.intervalo === 'ano' ? 'ANNUALLY' : 'MONTHLY',
          contractId: `lnh-${customerId}`.slice(0, 35),
          startDate: firstDueDate,
          value,
          paymentCreationMode: 'SUBSCRIPTION',
          immediateQrCode: { originalValue: value, expirationSeconds: 3600 }, // a conferir
        });
        return { subscriptionId: auth.id, paymentId: auth.immediateQrCode?.paymentId ?? auth.paymentId ?? '', dueDate: firstDueDate };
      }
      const sub = await call<{ id: string }>('POST', '/v3/subscriptions', {
        customer: customerId,
        billingType: metodo === 'cartao' ? 'CREDIT_CARD' : 'PIX',
        value,
        nextDueDate: firstDueDate,
        cycle: plano.intervalo === 'ano' ? 'YEARLY' : 'MONTHLY',
        description: `Licitação na Hora — plano ${plano.id}`,
      });
      const pays = await call<{ data: Array<{ id: string; dueDate: string }> }>('GET', `/v3/subscriptions/${sub.id}/payments`);
      return { subscriptionId: sub.id, paymentId: pays.data[0]?.id ?? '', dueDate: pays.data[0]?.dueDate ?? firstDueDate };
    },

    async getCheckout(paymentId: string, metodo: Metodo): Promise<Checkout> {
      if (metodo === 'cartao') {
        const p = await call<{ invoiceUrl: string }>('GET', `/v3/payments/${paymentId}`);
        return { kind: 'url', url: p.invoiceUrl, teste: false };
      }
      const q = await call<{ encodedImage: string; payload: string; expirationDate: string }>('GET', `/v3/payments/${paymentId}/pixQrCode`);
      return {
        kind: 'pix', qrDataUrl: `data:image/png;base64,${q.encodedImage}`, copiaECola: q.payload,
        expiraEm: q.expirationDate, recorrente: metodo === 'pix_automatico', teste: false,
      };
    },

    async cancelSubscription(subscriptionId) {
      await call('DELETE', `/v3/subscriptions/${subscriptionId}`);
    },

    // NÃO TESTADO: esqueleto. Conferir na doc se a assinatura cancelada (DELETE) pode ser reativada; talvez precise criar outra.
    async reactivateSubscription() {
      throw new Error('Asaas: reativar ainda não implementado (NÃO TESTADO)');
    },

    // NÃO TESTADO: esqueleto. Conferir PUT /v3/subscriptions/{id} com billingType (e Pix Automático, que usa autorização própria).
    async changePaymentMethod(subscriptionId, metodo) {
      if (metodo === 'pix_automatico') throw new Error('Asaas: troca para Pix Automático ainda não implementada (NÃO TESTADO)');
      await call('PUT', `/v3/subscriptions/${subscriptionId}`, { billingType: metodo === 'cartao' ? 'CREDIT_CARD' : 'PIX', updatePendingPayments: true });
    },

    // NÃO TESTADO: esqueleto. Cobrança avulsa ligada ao cliente da assinatura; falta buscar o customer da assinatura.
    async createCharge() {
      throw new Error('Asaas: cobrança avulsa ainda não implementada (NÃO TESTADO)');
    },

    async refundPayment(paymentId, valorCentavos) {
      await call('POST', `/v3/payments/${paymentId}/refund`, { value: reais(valorCentavos) });
    },

    parseWebhook(headers, rawBody): BillingEvent {
      if (!hook || headers['asaas-access-token'] !== hook) throw new WebhookError('token do webhook inválido', 401);
      const j = JSON.parse(rawBody) as {
        id: string; event: string; dateCreated?: string;
        payment?: { id: string; subscription?: string; value?: number; pixAutomaticAuthorizationId?: string };
        pixAutomaticAuthorization?: { id: string };
      };
      const map: Record<string, BillingEvent['kind']> = {
        PAYMENT_RECEIVED: 'pago',
        PAYMENT_CONFIRMED: 'pago',
        PAYMENT_OVERDUE: 'vencido',
        PAYMENT_CREDIT_CARD_CAPTURE_REFUSED: 'recusado',
        PAYMENT_REPROVED_BY_RISK_ANALYSIS: 'recusado',
        PAYMENT_REFUNDED: 'reembolsado',
        PIX_AUTOMATIC_RECURRING_AUTHORIZATION_ACTIVATED: 'autorizacao_ativa',
      };
      return {
        provider: 'asaas',
        eventId: j.id,
        tipo: j.event,
        kind: map[j.event] ?? 'ignorado',
        paymentId: j.payment?.id,
        subscriptionId: j.payment?.subscription ?? j.payment?.pixAutomaticAuthorizationId ?? j.pixAutomaticAuthorization?.id,
        valorCentavos: j.payment?.value != null ? Math.round(j.payment.value * 100) : undefined,
        at: j.dateCreated ? new Date(j.dateCreated.replace(' ', 'T') + '-03:00').toISOString() : new Date().toISOString(),
      };
    },
  };
}
