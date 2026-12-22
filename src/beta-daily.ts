import { formatBrDate, isBusinessDay, isWeekend, parseIsoDate } from './bizdays.ts';
import { filterCompany, type Alert } from './filter.ts';
import { pncpLink } from './painel.ts';
import { companyCase, displayCase, formatBrl, readablePhrase } from './textpt.ts';
import { openDb } from './db.ts';
import { listActiveWaitlist, type WaitlistRow } from './waitlist.ts';
import { sendBetaEmail, type BetaEmailResult } from './beta-mail.ts';

export type FilterFn = typeof filterCompany;

export function todayBrasilia(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function motivoAlerta(a: Alert): string {
  const r = a.reasons[0];
  if (!r) return 'Compatível com o CNAE da empresa';
  return readablePhrase(r.term, a.tender.objeto ?? r.snippet).replace(/[\s,;:.)(\-–]+$/, '');
}

/** Ordena para garantir a melhor licitação primeiro (maior score, depois maior valor estimado, depois prazo mais próximo). */
export function sortBestFirst(alerts: Alert[]): Alert[] {
  return [...alerts].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const va = a.tender.valor_estimado ?? -1;
    const vb = b.tender.valor_estimado ?? -1;
    if (vb !== va) return vb - va;
    const da = a.tender.data_encerramento_proposta ?? '9999-12-31';
    const db = b.tender.data_encerramento_proposta ?? '9999-12-31';
    return da.localeCompare(db);
  });
}

export function formatCnpj(d: string): string {
  const n = d.replace(/\D/g, '').padStart(14, '0');
  return `${n.slice(0, 2)}.${n.slice(2, 5)}.${n.slice(5, 8)}/${n.slice(8, 12)}-${n.slice(12, 14)}`;
}

export function buildBetaEmail(opts: {
  subscriber: WaitlistRow;
  companyName: string;
  alerts: Alert[];
  hoje: string;
  baseUrl: string;
}): { subject: string; text: string; html: string } {
  const ordered = sortBestFirst(opts.alerts);
  const shown = ordered.slice(0, 15);
  const [best, ...rest] = shown;
  const firstName = opts.subscriber.nome.trim().split(/\s+/)[0] || '';
  const dataBr = formatBrDate(opts.hoje);
  const unsubUrl = `${opts.baseUrl.replace(/\/$/, '')}/descadastrar?token=${encodeURIComponent(opts.subscriber.unsubscribe_token)}`;

  const subject = `Licitação na Hora · ${ordered.length} ${ordered.length === 1 ? 'oportunidade' : 'oportunidades'} para ${opts.companyName} (${dataBr})`;

  const formatItemText = (a: Alert, label: string): string => {
    const orgao = companyCase(a.tender.orgao_nome ?? 'Órgão público');
    const uf = (a.tender.uf ?? '—').toUpperCase();
    const valor = formatBrl(a.tender.valor_estimado);
    const prazo = a.tender.data_encerramento_proposta ? formatBrDate(a.tender.data_encerramento_proposta) : 'Não informado';
    const motivo = motivoAlerta(a);
    const objeto = displayCase(a.tender.objeto ?? '');
    const link = pncpLink(a.tender);
    return [
      `${label}: ${orgao} / ${uf}`,
      `Objeto: ${objeto}`,
      `Valor estimado: ${valor} | Prazo: ${prazo}`,
      `Motivo do aviso: ${motivo}`,
      `Edital no PNCP: ${link}`,
    ].join('\n');
  };

  const textParts = [
    `Oi${firstName ? `, ${firstName}` : ''}! Aqui estão as licitações abertas no PNCP que combinam com ${opts.companyName} (CNPJ ${formatCnpj(opts.subscriber.cnpj)}) em ${dataBr}.`,
    '',
    '=== MELHOR LICITAÇÃO DO DIA (DESTAQUE) ===',
    formatItemText(best, 'Destaque'),
  ];

  if (rest.length) {
    textParts.push('', '=== OUTRAS LICITAÇÕES COMPATÍVEIS ===');
    rest.forEach((a, i) => {
      textParts.push('', formatItemText(a, `#${i + 2}`));
    });
  }

  if (ordered.length > shown.length) {
    textParts.push('', `Mostrando as ${shown.length} melhores de ${ordered.length} licitações abertas hoje.`);
  }

  textParts.push(
    '',
    '---',
    'Fase beta: ainda não há painel web no beta. Se quiser ajustar o filtro (UF, categoria ou valor mínimo), basta responder este e-mail.',
    'A Licitação na Hora é um serviço privado de informação e não participa das licitações. Confira sempre o edital oficial no PNCP.',
    `Para parar de receber estes alertas, descadastre-se em 1 clique: ${unsubUrl}`,
  );

  const formatItemHtml = (a: Alert, destaque: boolean): string => {
    const orgao = escapeHtml(companyCase(a.tender.orgao_nome ?? 'Órgão público'));
    const uf = escapeHtml((a.tender.uf ?? '—').toUpperCase());
    const valor = escapeHtml(formatBrl(a.tender.valor_estimado));
    const prazo = escapeHtml(
      a.tender.data_encerramento_proposta ? formatBrDate(a.tender.data_encerramento_proposta) : 'Não informado',
    );
    const motivo = escapeHtml(motivoAlerta(a));
    const objeto = escapeHtml(displayCase(a.tender.objeto ?? ''));
    const link = escapeHtml(pncpLink(a.tender));
    return `<div style="border:${destaque ? '2px solid #0b5f63;background:#e4f2f2' : '1px solid #d9d2c5;background:#fffdf8'};border-radius:10px;padding:14px 16px;margin:12px 0;">
      ${destaque ? '<div style="font-size:12px;font-weight:700;color:#0b5f63;text-transform:uppercase;margin-bottom:4px;">Melhor licitação do dia</div>' : ''}
      <div style="font-weight:700;font-size:16px;margin-bottom:6px;">${orgao} / ${uf}</div>
      <div style="margin-bottom:6px;">${objeto}</div>
      <div style="font-size:14px;color:#4a453c;margin-bottom:4px;"><strong>Valor:</strong> ${valor} · <strong>Prazo:</strong> ${prazo}</div>
      <div style="font-size:14px;margin-bottom:8px;"><strong>Motivo:</strong> ${motivo}</div>
      <div><a href="${link}" style="color:#0b5f63;font-weight:600;">Ver edital oficial no PNCP →</a></div>
    </div>`;
  };

  const html = `<!doctype html>
<html lang="pt-BR"><body style="font-family:Segoe UI,system-ui,sans-serif;color:#1c1915;background:#f4f1ea;padding:20px;">
  <div style="max-width:640px;margin:0 auto;background:#fffdf8;border:1px solid #d9d2c5;border-radius:12px;padding:20px;">
    <h1 style="font-size:20px;margin:0 0 8px;">Licitação <span style="color:#0b5f63;">na Hora</span> · Beta</h1>
    <p style="margin:0 0 14px;">Oi${firstName ? `, ${escapeHtml(firstName)}` : ''}! Encontramos <strong>${ordered.length}</strong> ${ordered.length === 1 ? 'licitação aberta' : 'licitações abertas'} no PNCP para <strong>${escapeHtml(opts.companyName)}</strong> (CNPJ ${escapeHtml(formatCnpj(opts.subscriber.cnpj))}) em ${escapeHtml(dataBr)}.</p>
    ${formatItemHtml(best, true)}
    ${rest.map((a) => formatItemHtml(a, false)).join('')}
    ${ordered.length > shown.length ? `<p style="font-size:14px;color:#4a453c;">Mostrando as ${shown.length} melhores de ${ordered.length} licitações abertas hoje.</p>` : ''}
    <hr style="border:none;border-top:1px solid #d9d2c5;margin:18px 0;">
    <p style="font-size:13px;color:#4a453c;"><strong>Fase beta:</strong> ainda não há painel web no beta. Para pedir ajuste de filtro (UF, categoria ou valor mínimo), basta responder este e-mail.</p>
    <p style="font-size:12px;color:#4a453c;">Serviço privado de informação, sem vínculo com governo. Confira sempre o edital oficial no PNCP.</p>
    <p style="font-size:12px;"><a href="${escapeHtml(unsubUrl)}" style="color:#4a453c;">Descadastrar alertas por e-mail</a></p>
  </div>
</body></html>`;

  return { subject, text: textParts.join('\n'), html };
}

export type SendEmailFn = typeof sendBetaEmail;

export type BetaDailyReport = {
  hoje: string;
  skipped: boolean;
  reason?: 'fim_de_semana' | 'feriado';
  processed: number;
  sent: number;
  alreadySent: number;
  empty: number;
  errors: Array<{ email: string; error: string }>;
  deliveries: Array<{ email: string; cnpj: string; totalAlerts: number; result: BetaEmailResult }>;
};

export function hasBetaDelivery(email: string, dia: string): boolean {
  const row = openDb()
    .prepare(`SELECT 1 FROM beta_deliveries WHERE email = ? AND dia = ? LIMIT 1`)
    .get(email.trim().toLowerCase(), dia);
  return Boolean(row);
}

function claimBetaDelivery(email: string, cnpj: string, dia: string, alertsCount: number): boolean {
  const res = openDb()
    .prepare(
      `INSERT OR IGNORE INTO beta_deliveries (email, cnpj, dia, mode, message_id, alerts_count, sent_at)
       VALUES (?, ?, ?, 'sending', NULL, ?, ?)`,
    )
    .run(email.trim().toLowerCase(), cnpj, dia, alertsCount, new Date().toISOString());
  return Number(res.changes) === 1;
}

function finalizeBetaDelivery(email: string, dia: string, result: BetaEmailResult): void {
  const msgId = result.mode === 'file' ? result.filePath : result.messageId;
  openDb()
    .prepare(`UPDATE beta_deliveries SET mode = ?, message_id = ?, sent_at = ? WHERE email = ? AND dia = ?`)
    .run(result.mode, msgId, new Date().toISOString(), email.trim().toLowerCase(), dia);
}

function releaseBetaDelivery(email: string, dia: string): void {
  openDb()
    .prepare(`DELETE FROM beta_deliveries WHERE email = ? AND dia = ? AND mode = 'sending'`)
    .run(email.trim().toLowerCase(), dia);
}

export async function runBetaDaily(opts: {
  hoje?: string;
  dryRun?: boolean;
  baseUrl?: string;
  outDir?: string;
  filterFn?: FilterFn;
  sendFn?: SendEmailFn;
} = {}): Promise<BetaDailyReport> {
  const hoje = opts.hoje ?? todayBrasilia();
  const dryRun = opts.dryRun ?? false;
  const baseUrl = opts.baseUrl ?? process.env.BASE_URL ?? 'http://127.0.0.1:3000';
  const filterFn = opts.filterFn ?? filterCompany;
  const sendFn = opts.sendFn ?? sendBetaEmail;
  const dateObj = parseIsoDate(hoje);

  if (!isBusinessDay(dateObj)) {
    const reason = isWeekend(dateObj) ? 'fim_de_semana' : 'feriado';
    return { hoje, skipped: true, reason, processed: 0, sent: 0, alreadySent: 0, empty: 0, errors: [], deliveries: [] };
  }

  const active = listActiveWaitlist();
  const report: BetaDailyReport = {
    hoje,
    skipped: false,
    processed: active.length,
    sent: 0,
    alreadySent: 0,
    empty: 0,
    errors: [],
    deliveries: [],
  };

  for (const sub of active) {
    let claimed = false;
    try {
      if (!dryRun && hasBetaDelivery(sub.email, hoje)) {
        report.alreadySent++;
        continue;
      }

      const res = await filterFn(sub.cnpj, { asOf: `${hoje}T07:00:00` });
      if (!res.alerts.length) {
        report.empty++;
        continue;
      }

      if (!dryRun) {
        claimed = claimBetaDelivery(sub.email, sub.cnpj, hoje, res.alerts.length);
        if (!claimed) {
          report.alreadySent++;
          continue;
        }
      }

      const companyName = companyCase(res.company.nome_fantasia || res.company.razao_social, { shortAcronyms: true });
      const msg = buildBetaEmail({
        subscriber: sub,
        companyName,
        alerts: res.alerts,
        hoje,
        baseUrl,
      });
      const result = await sendFn({
        to: sub.email,
        toName: sub.nome,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
        dryRun,
        outDir: opts.outDir,
        dateTag: hoje,
      });
      if (claimed) finalizeBetaDelivery(sub.email, hoje, result);
      report.sent++;
      report.deliveries.push({ email: sub.email, cnpj: sub.cnpj, totalAlerts: res.alerts.length, result });
    } catch (err) {
      if (claimed) releaseBetaDelivery(sub.email, hoje);
      report.errors.push({ email: sub.email, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return report;
}

const isMain = process.argv[1] && (process.argv[1].endsWith('beta-daily.ts') || process.argv[1].endsWith('beta-daily.js'));
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const hoje = flag('--hoje') ?? todayBrasilia();
  const dryRun = args.includes('--dry-run');
  const baseUrl = flag('--base-url') ?? process.env.BASE_URL ?? 'http://127.0.0.1:3000';

  runBetaDaily({ hoje, dryRun, baseUrl })
    .then((r) => {
      if (r.skipped) {
        console.log(`[beta:daily] ${r.hoje}: pulado (${r.reason === 'fim_de_semana' ? 'fim de semana' : 'feriado nacional'}) — 0 e-mails enviados.`);
        return;
      }
      console.log(
        `[beta:daily] ${r.hoje} (dryRun=${dryRun}): ativos=${r.processed}, enviados=${r.sent}, ja_enviados=${r.alreadySent}, vazios=${r.empty}, erros=${r.errors.length}`,
      );
      for (const d of r.deliveries) {
        console.log(`  - ${d.email} (${d.cnpj}): ${d.totalAlerts} alertas → ${d.result.mode === 'file' ? d.result.filePath : d.result.messageId}`);
      }
      for (const e of r.errors) {
        console.error(`  ! ${e.email}: ${e.error}`);
      }
      if (r.errors.length) process.exitCode = 1;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
