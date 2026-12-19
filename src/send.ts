import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.ts';
import { aplicarFiltros, prefsDoCnpj, temFiltro } from './painel.ts';
import { filterCompany, PROOF, type Alert, type Company } from './filter.ts';
import {
  formatBrDate,
  isBusinessDay,
  isoDate,
  nextBusinessDay,
  parseIsoDate,
} from './bizdays.ts';
import {
  companyCase,
  displayCase,
  fillTemplate,
  formatBrl,
  openCountPhrase,
  readablePhrase,
  sanitizeParam,
  truncateAtWord,
  validateParamValue,
  validateTemplate,
  type TemplateDef,
} from './textpt.ts';
import { isStrongAlert, STRONG_ALERT_SCORE } from './filter.ts';

/** Versão usada nos exemplos oficiais de utility templates da Meta (2026). */
export const GRAPH_API_VERSION = 'v26.0';
const TEMPLATES_DIR = path.join(DATA, 'whatsapp', 'templates');
const OUTBOX = path.join(DATA, 'outbox');
const LIST_BASE = 'https://app.licitacaonahora.com.br/l/';
const PLACEHOLDER_TO = '5500000000000';

function loadTemplate(name: string): TemplateDef {
  const tpl = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, `${name}.json`), 'utf8')) as TemplateDef;
  const errors = validateTemplate(tpl);
  if (errors.length) throw new Error(`Template ${name} inválido:\n- ${errors.join('\n- ')}`);
  return tpl;
}

function bodyText(tpl: TemplateDef): string {
  const body = tpl.components.find((c) => c.type === 'BODY' || c.type === 'body');
  if (!body?.text) throw new Error(`Template ${tpl.name} sem corpo`);
  return body.text;
}

function buttonLabel(tpl: TemplateDef): string {
  return tpl.components.find((c) => c.type === 'BUTTONS' || c.type === 'buttons')?.buttons?.[0]?.text ?? '';
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

function isDryRun(): boolean {
  const flag = env('DRY_RUN');
  if (flag === '0' || flag === 'false') return false;
  return true;
}

function recipient(): string {
  return env('WHATSAPP_TO') ?? PLACEHOLDER_TO;
}

function deadlineDay(iso: string | null): string | null {
  if (!iso) return null;
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function pncpPath(url: string | null, t: Alert['tender']): string {
  if (t.orgao_cnpj && t.ano && t.sequencial) return `${t.orgao_cnpj}/${t.ano}/${t.sequencial}`;
  if (url) {
    const m = url.match(/editais\/(\d+\/\d+\/\d+)/);
    if (m) return m[1];
  }
  return '0/0/0';
}

type Built = {
  kind: 'diario' | 'lembrete';
  templateName: string;
  bodyParams: Record<string, string>;
  buttonSuffix: string;
  previewText: string;
  fixture?: boolean;
};

function param(label: string, value: string): string {
  const clean = sanitizeParam(value);
  const errors = validateParamValue(label, clean);
  if (errors.length) throw new Error(errors.join('; '));
  return clean;
}

function reasonTerm(alert: Alert | undefined): string {
  const reason = alert?.reasons[0];
  if (!reason) return 'correspondência com a atividade da empresa';
  return readablePhrase(reason.term, alert?.tender.objeto ?? reason.snippet);
}

function agencyName(name: string | null | undefined): string {
  const raw = (name ?? '').trim();
  return raw ? companyCase(raw) : 'não informado';
}

function buildDaily(company: Company, alerts: Alert[], dateIso: string): Built {
  const tpl = loadTemplate('resumo_diario');
  const top = alerts[0];
  const t = top?.tender;
  const dia = deadlineDay(t?.data_encerramento_proposta ?? null);
  const params = {
    data: param('data', formatBrDate(dateIso)),
    empresa: param('empresa', truncateAtWord(companyCase(company.nome_fantasia || company.razao_social, { shortAcronyms: true }), 80)),
    qtd_texto: param('qtd_texto', openCountPhrase(alerts.length)),
    orgao: param('orgao', truncateAtWord(agencyName(t?.orgao_nome), 80)),
    uf: param('uf', (t?.uf ?? '—').toUpperCase()),
    valor: param('valor', formatBrl(t?.valor_estimado ?? null)),
    prazo: param('prazo', dia ? formatBrDate(dia) : 'não informado'),
    motivo: param('motivo', truncateAtWord(reasonTerm(top), 80)),
    objeto: param(
      'objeto',
      top ? truncateAtWord(displayCase(t?.objeto ?? ''), 180) : 'Nenhuma licitação com prazo em aberto neste dia.',
    ),
  };
  const codigo = `${onlyDigits(company.cnpj)}-${dateIso}`;
  const rendered = fillTemplate(bodyText(tpl), params);
  const previewText = `${rendered}\n\n[${buttonLabel(tpl)}]\n${LIST_BASE}${codigo}`;
  return {
    kind: 'diario',
    templateName: tpl.name,
    bodyParams: params,
    buttonSuffix: codigo,
    previewText,
  };
}

function buildReminder(company: Company, alert: Alert, dueIso: string, fixture = false): Built {
  const tpl = loadTemplate('prazo_proposta');
  const t = alert.tender;
  const params = {
    empresa: param('empresa', truncateAtWord(companyCase(company.nome_fantasia || company.razao_social, { shortAcronyms: true }), 80)),
    orgao: param('orgao', truncateAtWord(agencyName(t.orgao_nome), 80)),
    uf: param('uf', (t.uf ?? '—').toUpperCase()),
    valor: param('valor', formatBrl(t.valor_estimado)),
    prazo: param('prazo', formatBrDate(dueIso)),
    objeto: param('objeto', truncateAtWord(displayCase(t.objeto ?? ''), 160)),
  };
  const caminho = pncpPath(t.pncp_url, t);
  const rendered = fillTemplate(bodyText(tpl), params);
  const note = fixture
    ? '\n\n[FIXTURE] Nenhum alerta desta empresa vence no próximo dia útil; este lembrete é só de teste, com o primeiro alerta e a data do próximo dia útil.'
    : '';
  const previewText =
    `${rendered}\n\n[${buttonLabel(tpl)}]\nhttps://pncp.gov.br/app/editais/${caminho}` + note;
  return {
    kind: 'lembrete',
    templateName: tpl.name,
    bodyParams: params,
    buttonSuffix: caminho,
    previewText,
    fixture,
  };
}

function onlyDigits(s: string): string {
  return s.replace(/\D/g, '');
}

/** Payload oficial de envio: POST /{PHONE_NUMBER_ID}/messages, type=template, parâmetros nomeados. */
export function buildPayload(to: string, built: Built): Record<string, unknown> {
  const bodyParameters = Object.entries(built.bodyParams).map(([name, text]) => ({
    type: 'text',
    parameter_name: name,
    text,
  }));
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: built.templateName,
      language: { code: 'pt_BR' },
      components: [
        { type: 'body', parameters: bodyParameters },
        {
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: built.buttonSuffix }],
        },
      ],
    },
  };
}

function sendUrl(phoneNumberId: string): string {
  return `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`;
}


function clearStaleReminders(dateIso: string, cnpj: string): void {
  const dir = path.join(OUTBOX, dateIso);
  if (!fs.existsSync(dir)) return;
  const prefix = `${onlyDigits(cnpj)}-lembrete`;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(prefix) && (name.endsWith('.txt') || name.endsWith('.json'))) {
      fs.unlinkSync(path.join(dir, name));
    }
  }
}

function writeOutbox(
  dateIso: string,
  cnpj: string,
  built: Built,
  payload: Record<string, unknown>,
  suffix = '',
): string {
  const dir = path.join(OUTBOX, dateIso);
  fs.mkdirSync(dir, { recursive: true });
  const stem = path.join(dir, `${onlyDigits(cnpj)}-${built.kind}${suffix}`);
  const record = {
    dry_run: true,
    graph_api_version: GRAPH_API_VERSION,
    endpoint: sendUrl('<PHONE_NUMBER_ID>'),
    method: 'POST',
    template: built.templateName,
    kind: built.kind,
    fixture: built.fixture ?? false,
    cnpj: onlyDigits(cnpj),
    date: dateIso,
    payload,
  };
  fs.writeFileSync(`${stem}.json`, JSON.stringify(record, null, 2) + '\n');
  // O .txt é a mensagem renderizada como o usuário leria no WhatsApp, com *asteriscos* de negrito.
  fs.writeFileSync(`${stem}.txt`, built.previewText.endsWith('\n') ? built.previewText : `${built.previewText}\n`);
  return stem;
}

async function maybeSend(payload: Record<string, unknown>): Promise<void> {
  // Caminho real: só com DRY_RUN=0 e as três variáveis de ambiente. Não chamar neste MVP.
  if (isDryRun()) return;
  const token = env('WHATSAPP_TOKEN');
  const phoneId = env('WHATSAPP_PHONE_NUMBER_ID');
  const wabaId = env('WHATSAPP_WABA_ID');
  if (!token || !phoneId || !wabaId) {
    throw new Error(
      'Envio real exige DRY_RUN=0 e WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID e WHATSAPP_WABA_ID no ambiente.',
    );
  }
  throw new Error('Envio real à API da Meta está desligado neste módulo (não executar).');
}

export async function runSend(opts: {
  dateIso: string;
  cnpjs: string[];
  forceReminder?: boolean;
}): Promise<void> {
  const day = parseIsoDate(opts.dateIso);
  const dateIso = isoDate(day);
  const asOf = `${dateIso}T00:00:00`;
  const due = isoDate(nextBusinessDay(day));
  const to = recipient();
  const dry = isDryRun();

  console.log(`Licitação na Hora — ${dry ? 'simulação (dry-run)' : 'envio'}`);
  console.log(`Data: ${dateIso}  Próximo dia útil: ${due}  Graph API: ${GRAPH_API_VERSION}`);
  console.log(`Destinatário (teste): ${to}${env('WHATSAPP_TO') ? '' : ' (placeholder)'}`);

  if (!isBusinessDay(day)) {
    console.log(`Dia ${dateIso} não é dia útil (fim de semana ou feriado nacional). Resumo diário não gerado.`);
  }

  let anyReminder = false;
  for (const cnpj of opts.cnpjs) {
    const r = await filterCompany(cnpj, { asOf });
    const company = r.company;
    // Preferências do painel valem também para o resumo (mesma função de filtro).
    const prefs = prefsDoCnpj(company.cnpj);
    if (prefs && temFiltro(prefs)) {
      const antes = r.alerts.length;
      r.alerts = aplicarFiltros(r.alerts, prefs);
      console.log(`  ${company.razao_social}: preferências do assinante aplicadas (${antes} → ${r.alerts.length})`);
    }

    if (isBusinessDay(day)) {
      const daily = buildDaily(company, r.alerts, dateIso);
      const payload = buildPayload(to, daily);
      const stem = writeOutbox(dateIso, company.cnpj, daily, payload);
      await maybeSend(payload);
      console.log(`  ${company.razao_social}: diário, ${r.alerts.length} alerta(s) → ${stem}.json`);
    }

    const closing = r.alerts.filter((a) => deadlineDay(a.tender.data_encerramento_proposta) === due);
    const dueAlerts = closing.filter((a) => isStrongAlert(a, company));
    if (!dueAlerts.length) {
      clearStaleReminders(dateIso, company.cnpj);
      if (closing.length) {
        console.log(
          `  ${company.razao_social}: sem lembrete — ${closing.length} alerta(s) vencem em ${due}, mas nenhum atinge o limiar (CNAE principal ou mesmo papel, score >= ${STRONG_ALERT_SCORE}).`,
        );
      }
    }
    if (dueAlerts.length) {
      anyReminder = true;
      for (const [i, alert] of dueAlerts.entries()) {
        const rem = buildReminder(company, alert, due);
        const payload = buildPayload(to, rem);
        const suffix = dueAlerts.length > 1 ? `-${i + 1}` : '';
        const stem = writeOutbox(dateIso, company.cnpj, rem, payload, suffix);
        console.log(`  ${company.razao_social}: lembrete ${alert.tender.numero_controle_pncp} → ${stem}.json`);
        await maybeSend(payload);
      }
    }
  }

  if (!anyReminder) {
    console.log(
      `Nenhum alerta das empresas selecionadas tem dataEncerramentoProposta em ${due} (próximo dia útil).`,
    );
    if (opts.forceReminder) {
      const cnpj = opts.cnpjs[0];
      const r = await filterCompany(cnpj, { asOf });
      const strong = r.alerts.find((a) => isStrongAlert(a, r.company));
      if (!strong) {
        console.log('Fixture de lembrete não gerada: não há alerta no limiar de relevância.');
        return;
      }
      const rem = buildReminder(r.company, strong, due, true);
      const payload = buildPayload(to, rem);
      const stem = writeOutbox(dateIso, r.company.cnpj, rem, payload);
      await maybeSend(payload);
      console.log(`  Fixture de lembrete gerada com o 1º alerta de ${r.company.razao_social} → ${stem}.json`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dateIdx = args.indexOf('--date');
  if (dateIdx < 0 || !args[dateIdx + 1]) {
    console.error('Uso: npm run send -- --date 2026-11-13 [--cnpj 08343492000120] [--force-reminder]');
    process.exit(1);
  }
  const cnpjs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--cnpj' && args[i + 1]) cnpjs.push(args[++i]);
  }
  await runSend({
    dateIso: args[dateIdx + 1],
    cnpjs: cnpjs.length ? cnpjs : PROOF.map((p) => p.cnpj),
    forceReminder: args.includes('--force-reminder'),
  });
}

if (process.argv[1] && (process.argv[1].endsWith('send.ts') || process.argv[1].endsWith('send.js'))) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
