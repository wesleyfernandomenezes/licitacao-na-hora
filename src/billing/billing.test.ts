// Testes da cobrança (parte 1): só lógica e banco temporário, sem servidor e sem rede.
// Rodar: node --import tsx --test src/billing/billing.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lnh-cobranca-'));
process.env.LNH_DB_PATH = path.join(tmp, 'teste.sqlite');
process.env.LNH_MAIL_OUTBOX = path.join(tmp, 'mail');
process.env.BILLING_WEBHOOK_SECRET = 'segredo-do-teste';
delete process.env.BILLING_PROVIDER;
// As regras de estado são testadas sem carência; a carência padrão (3) tem teste próprio abaixo.
process.env.GRACE_DAYS = '0';

// Nenhum teste pode tocar a rede.
const redes: string[] = [];
globalThis.fetch = (async (u: string) => { redes.push(String(u)); throw new Error('rede proibida no teste'); }) as typeof fetch;

const dom = await import('./domain.ts');
const bill = await import('./index.ts');
const { fakeProvider } = await import('./fake.ts');
const { asaasProvider } = await import('./asaas.ts');
const { addSubscriber } = await import('../auth.ts');
const { openDb } = await import('../db.ts');

const T0 = '2026-11-14T12:00:00.000Z';
const dia = (n: number) => new Date(Date.parse(T0) + n * 86_400_000).toISOString();
const st = (status: dom.SubStatus, plano: dom.Plano = 'mensal', periodEnd: string | null = null): dom.SubState =>
  ({ status, plano, periodStart: periodEnd ? T0 : null, periodEnd, cancelAtPeriodEnd: false });

function novoAssinante(email: string) {
  return addSubscriber('08343492000120', email).subscriber;
}
async function assinarEPagar(email: string, plano: dom.Plano, metodo: dom.Metodo = 'pix', at = T0) {
  const s = novoAssinante(email);
  const c = await bill.createSubscription(s.id, plano, metodo, at);
  const w = fakeProvider.simulate(c.providerPaymentId, 'aprovar', { at });
  bill.handleWebhook('fake', w.headers, w.body);
  return { s, c };
}

test('transição: pagamento confirmado → ativa, período de 1 mês / 1 ano, assinante ativo', () => {
  const m = dom.transition(st('pendente'), { kind: 'pago', at: T0 });
  assert.equal(m.sub.status, 'ativa'); assert.equal(m.subscriber, 'ativo'); assert.equal(m.payment, 'pago');
  assert.equal(m.sub.periodEnd, '2026-12-14T12:00:00.000Z');
  const a = dom.transition(st('pendente', 'anual'), { kind: 'pago', at: T0 });
  assert.equal(a.sub.periodEnd, '2027-11-14T12:00:00.000Z');
  assert.equal(dom.addPeriod('2026-01-31T00:00:00.000Z', 'mensal'), '2026-02-28T00:00:00.000Z');
});

test('transição: renovação estende a partir do fim do período', () => {
  const r = dom.transition(st('ativa', 'mensal', '2026-12-14T12:00:00.000Z'), { kind: 'pago', at: dia(28) });
  assert.equal(r.sub.periodStart, '2026-12-14T12:00:00.000Z');
  assert.equal(r.sub.periodEnd, '2027-01-14T12:00:00.000Z');
});

test('transição: recusado e vencido → em atraso', () => {
  assert.equal(dom.transition(st('ativa'), { kind: 'recusado' }).sub.status, 'em_atraso');
  assert.equal(dom.transition(st('pendente'), { kind: 'vencido' }).payment, 'vencido');
});

test('transição: cancelar agenda o fim e mantém acesso até o fim do período', () => {
  const c = dom.transition(st('ativa', 'mensal', dia(30)), { kind: 'cancelar' });
  assert.equal(c.sub.status, 'ativa'); assert.equal(c.sub.cancelAtPeriodEnd, true);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [c.sub], dia(29)), true);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [c.sub], dia(31)), false);
  assert.equal(dom.transition(st('pendente'), { kind: 'cancelar' }).sub.status, 'cancelada');
});

test('reembolso: dia 6 aceito (total), dia 8 recusado (mensal e anual nenhum), anual proporcional', () => {
  const base = { firstPaidAt: T0, valorPagoCentavos: 2990, periodStart: T0, periodEnd: '2026-12-14T12:00:00.000Z', policy: 'nenhum' as const };
  assert.deepEqual(dom.refundDecision({ ...base, plano: 'mensal', now: dia(6) }), { ok: true, valorCentavos: 2990, motivo: 'dentro de 7 dias corridos: reembolso total' });
  assert.equal(dom.refundDecision({ ...base, plano: 'mensal', now: dia(8) }).ok, false);
  assert.equal(dom.refundDecision({ ...base, plano: 'mensal', now: dia(8), policy: 'proporcional' }).ok, false);
  const anual = { ...base, plano: 'anual' as const, valorPagoCentavos: 24900, periodEnd: '2027-11-14T12:00:00.000Z' };
  assert.equal(dom.refundDecision({ ...anual, now: dia(6) }).ok, true);
  assert.equal(dom.refundDecision({ ...anual, now: dia(8) }).ok, false);
  const p = dom.refundDecision({ ...anual, now: dia(8), policy: 'proporcional' });
  // 365 dias no período, 357 restantes: floor(24900 × 357/365) = 24354
  assert.deepEqual(p, { ok: true, valorCentavos: Math.floor((24900 * 357) / 365), motivo: 'anual proporcional ao tempo restante do período' });
  assert.equal(p.ok && p.valorCentavos, 24354);
});

test('carência: padrão 3 dias, e GRACE_DAYS muda', () => {
  const fim = '2026-12-14T12:00:00.000Z';
  const sub = [{ status: 'em_atraso' as const, periodEnd: fim }];
  const at = (d: number) => new Date(Date.parse(fim) + d * 86_400_000).toISOString();
  delete process.env.GRACE_DAYS;
  assert.equal(dom.graceDaysFromEnv(), 3);
  assert.equal(dom.hasAccess({ status: 'ativo' }, sub, at(2)), true);
  assert.equal(dom.hasAccess({ status: 'ativo' }, sub, at(4)), false);
  assert.equal(dom.accessUntil(fim), at(3));
  process.env.GRACE_DAYS = '0';
  assert.equal(dom.hasAccess({ status: 'ativo' }, sub, at(1)), false);
});

test('hasAccess em cada estado', () => {
  const fut = dia(10), pass = dia(-1);
  assert.equal(dom.hasAccess({ status: 'teste' }, [], T0), true);
  assert.equal(dom.hasAccess({ status: 'cancelado' }, [st('ativa', 'mensal', fut)], T0), false);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('pendente')], T0), false);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('ativa', 'mensal', fut)], T0), true);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('ativa', 'mensal', pass)], T0), false);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('em_atraso', 'mensal', fut)], T0), true);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('em_atraso', 'mensal', pass)], T0), false);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('cancelada', 'mensal', fut)], T0), true);
  assert.equal(dom.hasAccess({ status: 'ativo' }, [st('reembolsada', 'mensal', fut)], T0), false);
});

test('banco: plans tem o seed', () => {
  const r = openDb().prepare(`SELECT id, valor_centavos, intervalo, bonus_pdf FROM plans ORDER BY id`).all();
  assert.deepEqual(r.map((x) => ({ ...x })), [
    { id: 'anual', valor_centavos: 24900, intervalo: 'ano', bonus_pdf: 1 },
    { id: 'mensal', valor_centavos: 2990, intervalo: 'mes', bonus_pdf: 0 },
  ]);
});

test('fluxo fake Pix: checkout TESTE com QR local, webhook aprova, assinante vira ativo', async () => {
  const s = novoAssinante('pix@example.com');
  assert.equal(bill.subscriberHasAccess(s.id, T0), true); // 'teste'
  const c = await bill.createSubscription(s.id, 'mensal', 'pix', T0);
  const co = await bill.getCheckout(c.subscriptionId);
  assert.equal(co.kind, 'pix');
  assert.ok(co.kind === 'pix' && co.copiaECola.startsWith('TESTE-PIX') && co.qrDataUrl.startsWith('data:image/png;base64,') && co.teste);
  const w = fakeProvider.simulate(c.providerPaymentId, 'aprovar', { at: T0 });
  assert.equal(bill.handleWebhook('fake', w.headers, w.body).duplicado, false);
  const sub = bill.getSubscription(c.subscriptionId);
  assert.equal(sub.status, 'ativa'); assert.equal(sub.current_period_end, '2026-12-14T12:00:00.000Z');
  assert.equal((openDb().prepare(`SELECT status FROM subscribers WHERE id = ?`).get(s.id) as { status: string }).status, 'ativo');
  assert.equal(bill.subscriberHasAccess(s.id, dia(10)), true);
  assert.equal(bill.subscriberHasAccess(s.id, dia(31)), false);
});

test('fake cartão: só URL de página (nada de número de cartão), recusar → em atraso', async () => {
  const s = novoAssinante('cartao@example.com');
  const c = await bill.createSubscription(s.id, 'anual', 'cartao', T0);
  const co = await bill.getCheckout(c.subscriptionId);
  assert.equal(co.kind, 'url');
  const w = fakeProvider.simulate(c.providerPaymentId, 'recusar');
  bill.handleWebhook('fake', w.headers, w.body);
  assert.equal(bill.getSubscription(c.subscriptionId).status, 'em_atraso');
  assert.equal(bill.listPayments(c.subscriptionId)[0].status, 'recusado');
});

test('fake Pix Automático: 1º pagamento + cobranças seguintes renovam o período', async () => {
  const { c } = await assinarEPagar('auto@example.com', 'mensal', 'pix_automatico');
  const co = await bill.getCheckout((await bill.createSubscription(novoAssinante('auto2@example.com').id, 'mensal', 'pix_automatico', T0)).subscriptionId);
  assert.ok(co.kind === 'pix' && co.recorrente && co.copiaECola.includes('AUTOMATICO'));
  const prov = bill.getSubscription(c.subscriptionId).provider_id!;
  for (const [i, at] of ['2026-12-14T12:00:00.000Z', '2027-01-14T12:00:00.000Z'].entries()) {
    const w = fakeProvider.simulate(`fake_pay_recorrente_${i}`, 'aprovar', { subscriptionId: prov, at });
    bill.handleWebhook('fake', w.headers, w.body);
  }
  assert.equal(bill.listPayments(c.subscriptionId).filter((p) => p.status === 'pago').length, 3);
  assert.equal(bill.getSubscription(c.subscriptionId).current_period_end, '2027-02-14T12:00:00.000Z');
});

test('webhook duplicado não duplica; segredo errado é recusado', async () => {
  const s = novoAssinante('dup@example.com');
  const c = await bill.createSubscription(s.id, 'mensal', 'pix', T0);
  const w = fakeProvider.simulate(c.providerPaymentId, 'aprovar', { at: T0 });
  assert.equal(bill.handleWebhook('fake', w.headers, w.body).duplicado, false);
  assert.equal(bill.handleWebhook('fake', w.headers, w.body).duplicado, true);
  const evt = JSON.parse(w.body).id;
  assert.equal((openDb().prepare(`SELECT COUNT(*) AS n FROM webhook_events WHERE event_id = ?`).get(evt) as { n: number }).n, 1);
  assert.equal(bill.getSubscription(c.subscriptionId).current_period_end, '2026-12-14T12:00:00.000Z'); // não estendeu de novo
  assert.throws(() => bill.handleWebhook('fake', { 'x-billing-secret': 'errado' }, w.body), /segredo inválido/);
  const orfao = fakeProvider.simulate('fake_pay_inexistente', 'aprovar');
  assert.throws(() => bill.handleWebhook('fake', orfao.headers, orfao.body), /não encontrada/);
  assert.throws(() => bill.handleWebhook('fake', orfao.headers, orfao.body), /não encontrada/); // reenvio é reprocessado, não "duplicado"
});

test('reembolso no banco: dia 6 aceito e acesso encerra na hora; dia 8 recusado', async () => {
  const a = await assinarEPagar('reemb6@example.com', 'mensal');
  const r6 = await bill.refundPayment(a.c.subscriptionId, dia(6));
  assert.equal(r6.ok, true);
  assert.equal(bill.getSubscription(a.c.subscriptionId).status, 'reembolsada');
  assert.equal(bill.listPayments(a.c.subscriptionId)[0].status, 'reembolsado');
  assert.equal(bill.subscriberHasAccess(a.s.id, dia(6)), false);
  const b = await assinarEPagar('reemb8@example.com', 'anual');
  assert.equal((await bill.refundPayment(b.c.subscriptionId, dia(8))).ok, false);
  assert.equal(bill.getSubscription(b.c.subscriptionId).status, 'ativa');
  process.env.ANNUAL_REFUND_AFTER_7D = 'proporcional';
  const p = await bill.refundPayment(b.c.subscriptionId, dia(8));
  delete process.env.ANNUAL_REFUND_AFTER_7D;
  assert.equal(p.ok && p.valorCentavos, 24354);
});

test('cancelar no banco: acesso até o fim do período', async () => {
  const a = await assinarEPagar('cancel@example.com', 'mensal');
  const sub = await bill.cancelSubscription(a.c.subscriptionId);
  assert.equal(sub.cancel_at_period_end, 1);
  assert.equal(bill.subscriberHasAccess(a.s.id, dia(20)), true);
  assert.equal(bill.subscriberHasAccess(a.s.id, dia(31)), false);
});

test('Asaas: recusa iniciar sem variáveis, não usa rede ao iniciar, e só liga com BILLING_PROVIDER=asaas', () => {
  assert.throws(() => asaasProvider({}), /ASAAS_API_KEY e ASAAS_BASE_URL/);
  assert.throws(() => asaasProvider({ ASAAS_API_KEY: 'x' }), /ASAAS_BASE_URL/);
  assert.throws(() => bill.getProvider('asaas'), /ASAAS_API_KEY/);
  let chamadas = 0;
  const p = asaasProvider({ ASAAS_API_KEY: 'chave-falsa', ASAAS_BASE_URL: 'https://exemplo.invalid' }, async () => { chamadas++; throw new Error('sem rede'); });
  assert.equal(p.name, 'asaas'); assert.equal(chamadas, 0);
  assert.equal(bill.getProvider().name, 'fake');
  assert.deepEqual(redes, []);
});
