import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnh-step3-test-'));
process.env.LNH_DB_PATH = path.join(tmpDir, 'step3.sqlite');
process.env.LNH_BETA_EMAILS_DIR = path.join(tmpDir, 'beta-emails');
process.env.LNH_ENABLE_SCHEDULER = '0';

const { buildSmtpConfig, resolveMailTransport, sendBetaEmail, summarizeMailTransport } = await import('./beta-mail.ts');
const { openDb, closeDb } = await import('./db.ts');
const { addToWaitlist } = await import('./waitlist.ts');
const { runBetaDaily, hasBetaDelivery } = await import('./beta-daily.ts');
const { brtNowParts, shouldRunJob, runScheduledJobsOnce, getSchedulerRun } = await import('./scheduler.ts');
import type { Alert } from './filter.ts';

const VALID_CNPJ = '33000167000101';

before(() => {
  openDb();
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('SMTP transport selection & config (beta-mail.ts)', () => {
  it('respeita a ordem de prioridade: GAS > Resend > SMTP > Brevo > arquivo local, e --dry-run sempre arquivo', () => {
    const allEnv: NodeJS.ProcessEnv = {
      GAS_MAIL_URL: 'https://script.google.com/macros/s/abc123/exec',
      GAS_MAIL_SECRET: 'gas-secret-super-secreto',
      RESEND_API_KEY: 're_test_123',
      SMTP_USER: 'radar@gmail.com',
      SMTP_PASS: 'senha-app-super-secreta',
      BREVO_API_KEY: 'xkeysib-123',
    };

    assert.equal(resolveMailTransport(allEnv, true), 'file');
    assert.equal(resolveMailTransport(allEnv, false), 'gas');

    const withoutGas: NodeJS.ProcessEnv = {
      RESEND_API_KEY: 're_test_123',
      SMTP_USER: 'radar@gmail.com',
      SMTP_PASS: 'senha-app-super-secreta',
      BREVO_API_KEY: 'xkeysib-123',
    };
    assert.equal(resolveMailTransport(withoutGas, false), 'resend');

    const smtpAndBrevo: NodeJS.ProcessEnv = {
      SMTP_USER: 'radar@gmail.com',
      SMTP_PASS: 'senha-app-super-secreta',
      BREVO_API_KEY: 'xkeysib-123',
    };
    assert.equal(resolveMailTransport(smtpAndBrevo, false), 'smtp');

    const onlyBrevo: NodeJS.ProcessEnv = {
      SMTP_USER: 'radar@gmail.com', // sem SMTP_PASS não ativa SMTP
      BREVO_API_KEY: 'xkeysib-123',
    };
    assert.equal(resolveMailTransport(onlyBrevo, false), 'brevo');

    assert.equal(resolveMailTransport({}, false), 'file');
  });

  it('GAS fica inativo se faltar URL ou SECRET, e o summary é exatamente "gas (apps script)"', () => {
    const secret = 'gas-secret-super-secreto';
    const url = 'https://script.google.com/macros/s/abc123/exec?token=nao-deve-vazar';

    assert.equal(resolveMailTransport({ GAS_MAIL_URL: url }, false), 'file');
    assert.equal(resolveMailTransport({ GAS_MAIL_SECRET: secret }, false), 'file');
    assert.equal(
      resolveMailTransport({ GAS_MAIL_URL: url, RESEND_API_KEY: 're_test_123' }, false),
      'resend',
    );
    assert.equal(
      resolveMailTransport(
        { GAS_MAIL_SECRET: secret, SMTP_USER: 'radar@gmail.com', SMTP_PASS: 'senha-app' },
        false,
      ),
      'smtp',
    );

    const gasEnv: NodeJS.ProcessEnv = {
      GAS_MAIL_URL: url,
      GAS_MAIL_SECRET: secret,
      RESEND_API_KEY: 're_test_123',
      SMTP_USER: 'radar@gmail.com',
      SMTP_PASS: 'senha-app-super-secreta',
    };
    assert.equal(resolveMailTransport(gasEnv, false), 'gas');
    assert.equal(summarizeMailTransport(gasEnv, false), 'gas (apps script)');
    assert.equal(summarizeMailTransport(gasEnv, false).includes(secret), false);
    assert.equal(summarizeMailTransport(gasEnv, false).includes(url), false);
    assert.equal(summarizeMailTransport(gasEnv, true), 'file (dry-run)');
  });

  it('aplica defaults do Gmail (smtp.gmail.com:465 SSL), aceita overrides e nunca expõe SMTP_PASS', () => {
    const secret = 'abcd-efgh-ijkl-mnop';
    const defCfg = buildSmtpConfig({ SMTP_USER: 'wesley@gmail.com', SMTP_PASS: secret });
    assert.ok(defCfg);
    assert.equal(defCfg.host, 'smtp.gmail.com');
    assert.equal(defCfg.port, 465);
    assert.equal(defCfg.secure, true);
    assert.equal(defCfg.user, 'wesley@gmail.com');
    assert.equal(defCfg.from, 'Licitação na Hora <wesley@gmail.com>');
    assert.equal(JSON.stringify(defCfg).includes(secret), false);

    const customCfg = buildSmtpConfig({
      SMTP_USER: 'alerts@dominio.com.br',
      SMTP_PASS: secret,
      SMTP_HOST: 'smtp.custom.local',
      SMTP_PORT: '587',
      SMTP_FROM: 'Alertas <alerts@dominio.com.br>',
    });
    assert.ok(customCfg);
    assert.equal(customCfg.host, 'smtp.custom.local');
    assert.equal(customCfg.port, 587);
    assert.equal(customCfg.secure, false);
    assert.equal(customCfg.from, 'Alertas <alerts@dominio.com.br>');

    const summary = summarizeMailTransport({ SMTP_USER: 'wesley@gmail.com', SMTP_PASS: secret }, false);
    assert.match(summary, /smtp.gmail.com:465/);
    assert.equal(summary.includes(secret), false);
  });
});

describe('Google Apps Script mail relay (beta-mail.ts)', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = {
    GAS_MAIL_URL: process.env.GAS_MAIL_URL,
    GAS_MAIL_SECRET: process.env.GAS_MAIL_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
  };

  after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function restoreMailEnv(): void {
    delete process.env.GAS_MAIL_URL;
    delete process.env.GAS_MAIL_SECRET;
    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.BREVO_API_KEY;
  }

  it('envia via GAS com POST text/plain, redirect follow e body {secret,to,subject,text,html}', async () => {
    restoreMailEnv();
    const secret = 'gas-secret-super-secreto';
    const url = 'https://script.google.com/macros/s/abc123/exec?foo=bar';
    process.env.GAS_MAIL_URL = url;
    process.env.GAS_MAIL_SECRET = secret;
    process.env.RESEND_API_KEY = 're_should_not_win';

    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ ok: true, quota: 42 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await sendBetaEmail({
      to: 'dest@empresa.com.br',
      toName: 'Destinatário',
      subject: 'Assunto GAS',
      text: 'corpo texto',
      html: '<p>corpo html</p>',
      dryRun: false,
    });

    assert.deepEqual(result, { mode: 'gas', messageId: '' });
    assert.equal(capturedUrl, url);
    assert.equal(capturedInit?.method, 'POST');
    assert.equal(capturedInit?.redirect, 'follow');
    const headers = new Headers(capturedInit?.headers);
    assert.equal(headers.get('content-type'), 'text/plain;charset=utf-8');
    assert.ok(capturedInit?.signal, 'deve usar AbortSignal de timeout');
    const body = JSON.parse(String(capturedInit?.body)) as Record<string, string>;
    assert.deepEqual(body, {
      secret,
      to: 'dest@empresa.com.br',
      subject: 'Assunto GAS',
      text: 'corpo texto',
      html: '<p>corpo html</p>',
    });
  });

  it('ok=false e HTTP 500 lançam erro útil sem incluir o secret nem a URL com query', async () => {
    restoreMailEnv();
    const secret = 'gas-secret-nao-pode-vazar';
    const url = 'https://script.google.com/macros/s/abc123/exec?secret=tambem-nao';
    process.env.GAS_MAIL_URL = url;
    process.env.GAS_MAIL_SECRET = secret;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: `quota esgotada ${secret} ${url}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        sendBetaEmail({
          to: 'dest@empresa.com.br',
          toName: 'Dest',
          subject: 'x',
          text: 't',
          html: '<p>t</p>',
          dryRun: false,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /GAS/);
        assert.match(err.message, /quota esgotada/);
        assert.equal(err.message.includes(secret), false);
        assert.equal(err.message.includes('secret=tambem-nao'), false);
        assert.equal(err.message.includes(url), false);
        return true;
      },
    );

    globalThis.fetch = (async () =>
      new Response(`falha interna ${secret} em ${url}`, { status: 500 })) as typeof fetch;

    await assert.rejects(
      () =>
        sendBetaEmail({
          to: 'dest@empresa.com.br',
          toName: 'Dest',
          subject: 'x',
          text: 't',
          html: '<p>t</p>',
          dryRun: false,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /GAS HTTP 500/);
        assert.equal(err.message.includes(secret), false);
        assert.equal(err.message.includes('secret=tambem-nao'), false);
        assert.equal(err.message.includes(url), false);
        return true;
      },
    );
  });
});

describe('Agendador America/Sao_Paulo & idempotência SQLite (scheduler.ts)', () => {
  it('calcula fuso America/Sao_Paulo e janelas 06:15 (PNCP) / 07:00 (beta:daily) apenas em dias úteis', () => {
    // Terça 2026-12-22 06:14 BRT = 09:14 UTC
    const beforePncp = brtNowParts(new Date('2026-12-22T09:14:00Z'));
    assert.equal(beforePncp.dia, '2026-12-22');
    assert.equal(beforePncp.isWeekday, true);
    assert.equal(shouldRunJob('pncp_sync', beforePncp), false);
    assert.equal(shouldRunJob('beta_daily', beforePncp), false);

    // Terça 2026-12-22 06:15 BRT = 09:15 UTC
    const atPncp = brtNowParts(new Date('2026-12-22T09:15:00Z'));
    assert.equal(shouldRunJob('pncp_sync', atPncp), true);
    assert.equal(shouldRunJob('beta_daily', atPncp), false);

    // Terça 2026-12-22 07:00 BRT = 10:00 UTC
    const atDaily = brtNowParts(new Date('2026-12-22T10:00:00Z'));
    assert.equal(shouldRunJob('pncp_sync', atDaily), false);
    assert.equal(shouldRunJob('beta_daily', atDaily), true);

    // Sábado 2026-12-19 07:05 BRT = 10:05 UTC -> fim de semana não roda nada
    const sat = brtNowParts(new Date('2026-12-19T10:05:00Z'));
    assert.equal(sat.isWeekday, false);
    assert.equal(shouldRunJob('pncp_sync', sat), false);
    assert.equal(shouldRunJob('beta_daily', sat), false);
  });

  it('executa cada job no máximo 1x por dia em Brasília, mesmo após reinício do banco SQLite', async () => {
    let pncpCalls = 0;
    let dailyCalls = 0;

    // 1ª execução às 06:15 BRT (terça 2026-12-22)
    const r1 = await runScheduledJobsOnce({
      now: new Date('2026-12-22T09:15:00Z'),
      runners: {
        pncp_sync: async () => {
          pncpCalls++;
          return 'ok 10 novas';
        },
        beta_daily: async () => {
          dailyCalls++;
          return 'ok';
        },
      },
    });
    assert.equal(r1.length, 1);
    assert.equal(r1[0].job, 'pncp_sync');
    assert.equal(r1[0].ran, true);
    assert.equal(r1[0].status, 'ok');
    assert.equal(pncpCalls, 1);

    // Simula reinício do container (fecha e reabre o SQLite do disco) às 06:25 BRT
    closeDb();
    const r2 = await runScheduledJobsOnce({
      now: new Date('2026-12-22T09:25:00Z'),
      runners: {
        pncp_sync: async () => {
          pncpCalls++;
          return 'nao deve rodar';
        },
      },
    });
    assert.equal(r2.length, 1);
    assert.equal(r2[0].job, 'pncp_sync');
    assert.equal(r2[0].ran, false);
    assert.equal(pncpCalls, 1);

    // Às 07:00 BRT roda beta_daily 1x; às 07:10 BRT após reinício não repete
    const r3 = await runScheduledJobsOnce({
      now: new Date('2026-12-22T10:00:00Z'),
      runners: {
        beta_daily: async () => {
          dailyCalls++;
          return 'ativos=1 enviados=1';
        },
      },
    });
    assert.equal(r3.length, 1);
    assert.equal(r3[0].job, 'beta_daily');
    assert.equal(r3[0].ran, true);
    assert.equal(dailyCalls, 1);

    closeDb();
    const r4 = await runScheduledJobsOnce({
      now: new Date('2026-12-22T10:10:00Z'),
      runners: {
        beta_daily: async () => {
          dailyCalls++;
          return 'nao deve rodar';
        },
      },
    });
    assert.equal(r4[0].ran, false);
    assert.equal(dailyCalls, 1);

    const row = getSchedulerRun(openDb(), 'beta_daily', '2026-12-22');
    assert.equal(row?.status, 'ok');
    assert.equal(row?.resumo, 'ativos=1 enviados=1');
  });
});

describe('Idempotência diária por destinatário em beta:daily (SQLite)', () => {
  it('envia no máximo 1 e-mail por destinatário no mesmo dia mesmo rodando beta:daily duas vezes após reinício', async () => {
    addToWaitlist({
      nome: 'João Idempotente',
      email: 'joao@idempotente.com.br',
      cnpj: VALID_CNPJ,
    });

    const sampleAlert: Alert = {
      score: 850,
      objectKind: 'goods',
      reasons: [{ cnae: '4751201', cnaeFmt: '4751-2/01', cnaeDescricao: 'Informática', term: 'notebook', field: 'objeto', snippet: 'Notebook' }],
      tender: {
        numero_controle_pncp: '9999-1-2026',
        source: 'pncp',
        modalidade_id: 6,
        modalidade_nome: 'Pregão - Eletrônico',
        objeto: 'Aquisição de notebooks corporativos',
        valor_estimado: 150_000,
        uf: 'SP',
        municipio: 'São Paulo',
        orgao_nome: 'Prefeitura Teste',
        orgao_cnpj: '46395000000139',
        data_encerramento_proposta: '2026-12-29T10:00:00',
        published_date: '2026-12-22',
        ano: 2026,
        sequencial: 1,
        pncp_url: null,
        situacao: 'Divulgada no PNCP',
        collected_at: '2026-12-22T06:15:00Z',
      },
    };

    let sendCalls = 0;
    const filterFn = async (cnpj: string) => ({
      company: { cnpj, razao_social: 'EMPRESA TESTE LTDA', nome_fantasia: 'Empresa Teste', cnaes: [] },
      alerts: [sampleAlert],
      openCount: 1,
      dropped: [],
      admitted: [],
    });
    const sendFn = async () => {
      sendCalls++;
      return { mode: 'smtp' as const, messageId: `<msg-${sendCalls}@smtp.gmail.com>` };
    };

    // 1ª execução real (dryRun: false)
    const run1 = await runBetaDaily({
      hoje: '2026-12-22',
      dryRun: false,
      baseUrl: 'https://licitacao-na-hora-beta-production.up.railway.app',
      filterFn,
      sendFn,
    });
    assert.equal(run1.sent, 1);
    assert.equal(run1.alreadySent, 0);
    assert.equal(sendCalls, 1);
    assert.equal(hasBetaDelivery('joao@idempotente.com.br', '2026-12-22'), true);

    // Simula reinício e roda novamente no mesmo dia -> 0 novos envios
    closeDb();
    const run2 = await runBetaDaily({
      hoje: '2026-12-22',
      dryRun: false,
      baseUrl: 'https://licitacao-na-hora-beta-production.up.railway.app',
      filterFn,
      sendFn,
    });
    assert.equal(run2.sent, 0);
    assert.equal(run2.alreadySent, 1);
    assert.equal(sendCalls, 1);

    // Dia útil seguinte (2026-12-23) -> envia novamente
    const run3 = await runBetaDaily({
      hoje: '2026-12-23',
      dryRun: false,
      baseUrl: 'https://licitacao-na-hora-beta-production.up.railway.app',
      filterFn,
      sendFn,
    });
    assert.equal(run3.sent, 1);
    assert.equal(run3.alreadySent, 0);
    assert.equal(sendCalls, 2);
  });
});
