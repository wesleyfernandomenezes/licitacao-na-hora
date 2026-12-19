/**
 * Rotina diária da cobrança: npm run billing:daily -- [--hoje AAAA-MM-DD]
 * 1) aviso 3 dias antes da renovação (e-mail local + WhatsApp só em dry-run no outbox), sem duplicar;
 * 2) cobranças passadas do prazo → vencidas (assinatura em atraso);
 * 3) canceladas que chegaram ao fim do período → encerradas.
 */
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../db.ts';
import { formatBrDate } from '../bizdays.ts';
import { DATA } from '../paths.ts';
import { APP_URL, accessUntil, endSubscription, ensureRenewalCharge, getPlan, getSubscription, markOverdue, type SubRow } from './index.ts';
import { baseVars, dataBr, enviar, nomeCliente } from './emails.ts';

const DAY = 86_400_000;
const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function whatsappDryRun(hoje: string, cnpj: string, params: Record<string, string>, caminho: string): string {
  const dir = path.join(DATA, 'outbox', hoje);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${cnpj}-aviso_vencimento.json`);
  const payload = {
    _dry_run: 'não enviado (template aviso_vencimento ainda não aprovado)',
    messaging_product: 'whatsapp', recipient_type: 'individual', to: process.env.WHATSAPP_TO ?? '5500000000000', type: 'template',
    template: {
      name: 'aviso_vencimento', language: { code: 'pt_BR' },
      components: [
        { type: 'body', parameters: Object.entries(params).map(([k, v]) => ({ type: 'text', parameter_name: k, text: v })) },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: caminho }] },
      ],
    },
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n');
  return file;
}

export async function runDaily(hoje: string): Promise<string[]> {
  const log: string[] = [];
  const db = openDb();
  const alvo = new Date(Date.parse(`${hoje}T00:00:00Z`) + 3 * DAY).toISOString().slice(0, 10);

  // 1) Avisos de renovação (3 dias antes).
  const renovam = db.prepare(`
    SELECT sub.*, s.email, s.cnpj FROM subscriptions sub JOIN subscribers s ON s.id = sub.subscriber_id
    WHERE sub.status = 'ativa' AND sub.cancel_at_period_end = 0 AND substr(sub.current_period_end, 1, 10) = ?`).all(alvo) as Array<SubRow & { email: string; cnpj: string }>;
  for (const sub of renovam) {
    const ins = db.prepare(`INSERT INTO billing_notices (subscription_id, period_end, sent_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(sub.id, sub.current_period_end, new Date().toISOString());
    if (Number(ins.changes) === 0) {
      log.push(`aviso já enviado: ${sub.email} (${sub.id})`);
      continue;
    }
    const valor = brl(getPlan(sub.plano).valorCentavos);
    const data = formatBrDate(alvo);
    let instrucao: string;
    if (sub.metodo === 'pix') {
      ensureRenewalCharge(sub.id);
      instrucao = `Gere o Pix da renovação e pague até ${data}: ${APP_URL}/assinar/pix/${sub.id}`;
    } else {
      instrucao = `Vamos cobrar ${valor} em ${data} ${sub.metodo === 'cartao' ? 'no cartão cadastrado' : 'pelo Pix Automático autorizado'}.`;
    }
    const nome = await nomeCliente(sub.cnpj);
    const v = { ...baseVars({ nome, email: sub.email, plano: sub.plano, metodo: sub.metodo, cnpj: sub.cnpj }), valor, data_renovacao: data };
    if (sub.metodo === 'pix') enviar('avisoPix', sub.email, { ...v, link_pix: `${APP_URL}/assinar/pix/${sub.id}` });
    else enviar('aviso', sub.email, v);
    const wa = whatsappDryRun(hoje, sub.cnpj, { plano: sub.plano, data, valor, instrucao }, 'painel#minha-assinatura');
    log.push(`aviso de renovação: ${sub.email} (${sub.metodo}) → e-mail local + ${path.relative(DATA, wa)}`);
  }

  // 2) Cobranças vencidas.
  const vencidas = db.prepare(`SELECT id FROM payments WHERE status = 'pendente' AND due_date < ?`).all(hoje) as Array<{ id: string }>;
  for (const p of vencidas) {
    markOverdue(p.id);
    const pay = db.prepare(`SELECT p.*, s.email, s.cnpj FROM payments p JOIN subscriptions sub ON sub.id = p.subscription_id JOIN subscribers s ON s.id = sub.subscriber_id WHERE p.id = ?`).get(p.id) as { subscription_id: string; valor_centavos: number; due_date: string; email: string; cnpj: string };
    const sub = getSubscription(pay.subscription_id);
    enviar('vencido', pay.email, {
      ...baseVars({ nome: await nomeCliente(pay.cnpj), email: pay.email, plano: sub.plano, metodo: sub.metodo, cnpj: pay.cnpj }),
      valor: brl(pay.valor_centavos), data_cobranca: dataBr(pay.due_date),
      // Fim do acesso = fim do período + GRACE_DAYS (o mesmo cálculo do hasAccess).
      data_fim_carencia: dataBr(accessUntil(sub.current_period_end ?? `${pay.due_date}T00:00:00.000Z`)),
    });
    log.push(`cobrança vencida: ${p.id} → e-mail local`);
  }

  // 3) Canceladas no fim do período.
  const fim = db.prepare(`SELECT id FROM subscriptions WHERE cancel_at_period_end = 1 AND status IN ('ativa', 'em_atraso') AND current_period_end <= ?`)
    .all(`${hoje}T23:59:59.999Z`) as Array<{ id: string }>;
  for (const s of fim) {
    endSubscription(s.id);
    log.push(`assinatura encerrada (fim do período): ${s.id}`);
  }
  return log;
}

const isMain = process.argv[1]?.endsWith('daily.ts');
if (isMain) {
  const i = process.argv.indexOf('--hoje');
  const hoje = i > 0 ? process.argv[i + 1] : new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hoje)) {
    console.error('Uso: npm run billing:daily -- [--hoje AAAA-MM-DD]');
    process.exit(1);
  }
  const log = await runDaily(hoje);
  console.log(`billing:daily ${hoje}: ${log.length} ação(ões)`);
  for (const l of log) console.log('  ' + l);
}
