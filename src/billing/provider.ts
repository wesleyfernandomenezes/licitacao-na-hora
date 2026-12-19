import type { Metodo, Plano } from './domain.ts';

export type Checkout =
  | { kind: 'pix'; qrDataUrl: string; copiaECola: string; expiraEm: string; recorrente: boolean; teste: boolean }
  | { kind: 'url'; url: string; teste: boolean };

/** Evento normalizado do provedor. */
export type BillingEvent = {
  provider: string;
  eventId: string;
  tipo: string;
  kind: 'pago' | 'recusado' | 'vencido' | 'reembolsado' | 'autorizacao_ativa' | 'ignorado';
  paymentId?: string;
  subscriptionId?: string;
  valorCentavos?: number;
  at: string;
};

export type PlanInfo = { id: Plano; valorCentavos: number; intervalo: 'mes' | 'ano' };

/** O que um provedor de pagamento precisa saber fazer. */
export interface BillingProvider {
  name: string;
  createCustomer(c: { email: string; cnpj: string; nome?: string }): Promise<{ id: string }>;
  createSubscription(input: { customerId: string; plano: PlanInfo; metodo: Metodo; firstDueDate: string })
    : Promise<{ subscriptionId: string; paymentId: string; dueDate: string }>;
  getCheckout(paymentId: string, metodo: Metodo): Promise<Checkout>;
  cancelSubscription(subscriptionId: string): Promise<void>;
  /** Desfaz o cancelamento agendado (sem cobrar). */
  reactivateSubscription(subscriptionId: string): Promise<void>;
  /** Troca a forma de pagamento das próximas cobranças. */
  changePaymentMethod(subscriptionId: string, metodo: Metodo): Promise<void>;
  /** Cobrança avulsa imediata (assinatura em atraso que trocou de método). */
  createCharge(input: { subscriptionId: string; valorCentavos: number; metodo: Metodo; dueDate: string }): Promise<{ paymentId: string }>;
  refundPayment(paymentId: string, valorCentavos: number): Promise<void>;
  parseWebhook(headers: Record<string, string | string[] | undefined>, rawBody: string): BillingEvent;
}

export class WebhookError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}
