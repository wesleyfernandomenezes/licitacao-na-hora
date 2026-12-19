/** Regras de cobrança num lugar só: estado da assinatura, reembolso e acesso. Funções puras (sem banco). */

export type Plano = 'mensal' | 'anual';
export type Metodo = 'pix' | 'pix_automatico' | 'cartao';
export type SubStatus = 'pendente' | 'ativa' | 'em_atraso' | 'cancelada' | 'reembolsada';
export type PayStatus = 'pendente' | 'pago' | 'recusado' | 'vencido' | 'reembolsado';
export type SubscriberStatus = 'teste' | 'ativo' | 'cancelado';
export type RefundPolicy = 'nenhum' | 'proporcional';

export type SubState = {
  status: SubStatus;
  plano: Plano;
  periodStart: string | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
};

/** O que pode acontecer com uma assinatura. */
export type DomainEvent =
  | { kind: 'pago'; at: string }
  | { kind: 'recusado' }
  | { kind: 'vencido' }
  | { kind: 'cancelar' }
  | { kind: 'reembolsado' }
  | { kind: 'encerrar' }
  | { kind: 'reativar' };

export type Transition = {
  sub: SubState;
  payment?: PayStatus;
  subscriber?: SubscriberStatus;
};

export const REFUND_WINDOW_DAYS = 7;
const DAY = 86_400_000;

/** Fim do período: +1 mês (mesmo dia, ou último dia do mês) ou +1 ano. */
export function addPeriod(startIso: string, plano: Plano): string {
  const d = new Date(startIso);
  const y = d.getUTCFullYear() + (plano === 'anual' ? 1 : 0);
  const m = d.getUTCMonth() + (plano === 'mensal' ? 1 : 0);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out = new Date(d);
  out.setUTCFullYear(y, m, Math.min(d.getUTCDate(), last));
  return out.toISOString();
}

export function transition(sub: SubState, ev: DomainEvent): Transition {
  switch (ev.kind) {
    case 'pago': {
      // Renovação adiantada estende a partir do fim do período atual; senão começa no pagamento.
      const renovando = sub.periodEnd != null && sub.periodEnd > ev.at && (sub.status === 'ativa' || sub.status === 'em_atraso');
      const start = renovando ? sub.periodEnd! : ev.at;
      return {
        sub: { ...sub, status: 'ativa', periodStart: start, periodEnd: addPeriod(start, sub.plano) },
        payment: 'pago',
        subscriber: 'ativo',
      };
    }
    case 'recusado':
      return { sub: { ...sub, status: 'em_atraso' }, payment: 'recusado' };
    case 'vencido':
      return { sub: { ...sub, status: 'em_atraso' }, payment: 'vencido' };
    case 'cancelar':
      // Acesso continua até o fim do período já pago; sem período pago, encerra na hora.
      return sub.periodEnd
        ? { sub: { ...sub, cancelAtPeriodEnd: true } }
        : { sub: { ...sub, status: 'cancelada', cancelAtPeriodEnd: true } };
    case 'reativar':
      // Cancelamento agendado desfeito dentro do período: volta a renovar, sem cobrar nada agora.
      return { sub: { ...sub, cancelAtPeriodEnd: false } };
    case 'encerrar':
      // Fim do período de uma assinatura cancelada.
      return { sub: { ...sub, status: 'cancelada' } };
    case 'reembolsado':
      return {
        sub: { ...sub, status: 'reembolsada', periodEnd: sub.periodStart, cancelAtPeriodEnd: true },
        payment: 'reembolsado',
        subscriber: 'cancelado',
      };
  }
}

export type RefundDecision = { ok: true; valorCentavos: number; motivo: string } | { ok: false; motivo: string };

/**
 * Até 7 dias corridos do 1º pagamento: reembolso total.
 * Depois: mensal nunca; anual segue a política (nenhum | proporcional ao tempo que falta do período).
 */
export function refundDecision(opts: {
  plano: Plano;
  firstPaidAt: string;
  now: string;
  valorPagoCentavos: number;
  periodStart: string;
  periodEnd: string;
  policy: RefundPolicy;
}): RefundDecision {
  const dias = (Date.parse(opts.now) - Date.parse(opts.firstPaidAt)) / DAY;
  if (dias <= REFUND_WINDOW_DAYS) {
    return { ok: true, valorCentavos: opts.valorPagoCentavos, motivo: 'dentro de 7 dias corridos: reembolso total' };
  }
  if (opts.plano === 'mensal') return { ok: false, motivo: 'mensal: sem reembolso depois de 7 dias' };
  if (opts.policy === 'nenhum') return { ok: false, motivo: 'anual: política "nenhum" depois de 7 dias' };
  const total = Date.parse(opts.periodEnd) - Date.parse(opts.periodStart);
  const resta = Math.max(0, Date.parse(opts.periodEnd) - Date.parse(opts.now));
  const valor = Math.floor((opts.valorPagoCentavos * resta) / total);
  return valor > 0
    ? { ok: true, valorCentavos: valor, motivo: 'anual proporcional ao tempo restante do período' }
    : { ok: false, motivo: 'período já terminou' };
}

/** Anual depois de 7 dias: 'nenhum' (padrão, aprovado pelo Wesley: usa até o fim do ano pago) ou 'proporcional' (opção testável). */
export function refundPolicyFromEnv(): RefundPolicy {
  return process.env.ANNUAL_REFUND_AFTER_7D === 'proporcional' ? 'proporcional' : 'nenhum';
}

/**
 * Acesso ao painel. 'teste' sempre tem (testes locais); 'cancelado' nunca.
 * Assinatura dá acesso até o fim do período pago, inclusive em atraso ou com cancelamento agendado;
 * pendente e reembolsada não dão.
 */
export function hasAccess(
  subscriber: { status: SubscriberStatus },
  subs: Array<Pick<SubState, 'status' | 'periodEnd'>>,
  now: string,
  graceDays = graceDaysFromEnv(),
): boolean {
  if (subscriber.status === 'teste') return true;
  if (subscriber.status === 'cancelado') return false;
  return subs.some((s) =>
    (s.status === 'ativa' || s.status === 'em_atraso' || s.status === 'cancelada')
    && s.periodEnd != null && accessUntil(s.periodEnd, graceDays) > now);
}

/** Carência depois do fim do período. GRACE_DAYS, padrão 3 (aprovado pelo Wesley). */
export function graceDaysFromEnv(): number {
  const n = Number(process.env.GRACE_DAYS ?? 3);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 3;
}

/** Fim do acesso = fim do período + carência. */
export function accessUntil(periodEnd: string, graceDays = graceDaysFromEnv()): string {
  return new Date(Date.parse(periodEnd) + graceDays * DAY).toISOString();
}
