import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type http from 'node:http';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnh-beta-test-'));
process.env.LNH_DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.LNH_BETA_EMAILS_DIR = path.join(tmpDir, 'beta-emails');
process.env.BETA_MODE = '1';
delete process.env.BREVO_API_KEY;
delete process.env.GAS_MAIL_URL;
delete process.env.GAS_MAIL_SECRET;
delete process.env.RESEND_API_KEY;

const { start } = await import('./web.ts');
const { openDb } = await import('./db.ts');
const { addToWaitlist, getWaitlistByToken } = await import('./waitlist.ts');
const { runBetaDaily, sortBestFirst } = await import('./beta-daily.ts');
import type { Alert } from './filter.ts';

let server: http.Server;
let baseUrl: string;

const VALID_CNPJ = '33000167000101'; // Petrobras (valid check digits)
const VALID_CNPJ_2 = '00000000000191'; // Banco do Brasil (valid check digits)

before(async () => {
  openDb();
  server = start(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Beta Web (BETA_MODE=1)', () => {
  it('GET / exibe landing beta sem botões de pagamento nem painel', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /Fase beta gratuita/i);
    assert.match(body, /07:00/);
    assert.match(body, /id="form-consulta"/);
    assert.match(body, /id="form-waitlist"/);
    assert.doesNotMatch(body, /href="\/assinar/);
    assert.doesNotMatch(body, /href="\/painel/);
    // Checkbox de privacidade começa desmarcado
    assert.match(body, /id="wl-aceite"[^>]*type="checkbox"/);
    assert.doesNotMatch(body, /id="wl-aceite"[^>]*checked/);
  });

  it('GET /api/vitrine devolve JSON com abertas e destaques', async () => {
    const res = await fetch(`${baseUrl}/api/vitrine`);
    assert.equal(res.status, 200);
    const v = (await res.json()) as { abertas: number; destaques: unknown[] };
    assert.equal(typeof v.abertas, 'number');
    assert.ok(Array.isArray(v.destaques));
  });

  it('GET /privacidade exibe LGPD com controlador, 12 meses e 15 dias', async () => {
    const res = await fetch(`${baseUrl}/privacidade`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /Wesley Fernando de Menezes/);
    assert.match(body, /12 meses/);
    assert.match(body, /15 dias/);
    assert.doesNotMatch(body, /\[CNPJ\]/);
  });

  it('GET /assinar, /painel e /entrar redirecionam para / em modo beta', async () => {
    for (const route of ['/assinar', '/painel', '/entrar']) {
      const res = await fetch(`${baseUrl}${route}`, { redirect: 'manual' });
      assert.equal(res.status, 302, `esperava 302 em ${route}`);
      assert.equal(res.headers.get('location'), '/');
    }
  });

  it('POST /api/waitlist recusa sem CSRF, sem aceite e com CNPJ/email inválidos', async () => {
    // Sem Origin/Referer -> 403
    const noCsrf = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nome: 'Maria', email: 'maria@exemplo.com', cnpj: VALID_CNPJ, aceite_privacidade: true }),
    });
    assert.equal(noCsrf.status, 403);

    // Sem aceite -> 400
    const noConsent = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ nome: 'Maria', email: 'maria@exemplo.com', cnpj: VALID_CNPJ, aceite_privacidade: false }),
    });
    assert.equal(noConsent.status, 400);

    // CNPJ inválido -> 400
    const badCnpj = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ nome: 'Maria', email: 'maria@exemplo.com', cnpj: '11111111111111', aceite_privacidade: true }),
    });
    assert.equal(badCnpj.status, 400);

    // Email inválido -> 400
    const badEmail = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ nome: 'Maria', email: 'invalido', cnpj: VALID_CNPJ, aceite_privacidade: true }),
    });
    assert.equal(badEmail.status, 400);
  });

  it('POST /api/waitlist grava no SQLite e GET /descadastrar funciona de forma idempotente', async () => {
    const res = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({
        nome: 'Ana Teste',
        email: 'ana@empresa.com.br',
        whatsapp: '11999998888',
        cnpj: VALID_CNPJ,
        aceite_privacidade: true,
      }),
    });
    assert.equal(res.status, 201);
    const data = (await res.json()) as { ok: boolean; id: string; cnpj: string };
    assert.equal(data.ok, true);
    assert.equal(data.cnpj, VALID_CNPJ);

    const row = openDb().prepare(`SELECT * FROM waitlist WHERE id = ?`).get(data.id) as {
      status: string;
      unsubscribe_token: string;
      consent_at: string;
    };
    assert.equal(row.status, 'active');
    assert.ok(row.unsubscribe_token.length >= 20);
    assert.ok(row.consent_at.includes('T'));

    // Descadastro válido
    const u1 = await fetch(`${baseUrl}/descadastrar?token=${encodeURIComponent(row.unsubscribe_token)}`);
    assert.equal(u1.status, 200);
    assert.match(await u1.text(), /Descadastro confirmado/);
    assert.equal(getWaitlistByToken(row.unsubscribe_token)?.status, 'unsubscribed');

    // Idempotente na 2ª chamada
    const u2 = await fetch(`${baseUrl}/descadastrar?token=${encodeURIComponent(row.unsubscribe_token)}`);
    assert.equal(u2.status, 200);

    // Token inválido -> 404
    const uBad = await fetch(`${baseUrl}/descadastrar?token=nao-existe`);
    assert.equal(uBad.status, 404);
  });
});

describe('Beta Daily CLI (runBetaDaily)', () => {
  const makeAlert = (id: string, score: number, valor: number, objeto: string): Alert => ({
    score,
    objectKind: 'goods',
    reasons: [{ cnae: '4751201', cnaeFmt: '4751-2/01', cnaeDescricao: 'Informática', term: 'computador', field: 'objeto', snippet: objeto }],
    tender: {
      numero_controle_pncp: id,
      source: 'pncp',
      modalidade_id: 6,
      modalidade_nome: 'Pregão - Eletrônico',
      objeto,
      valor_estimado: valor,
      uf: 'SP',
      municipio: 'São Paulo',
      orgao_nome: 'Prefeitura de Teste',
      orgao_cnpj: '46395000000139',
      data_encerramento_proposta: '2026-12-28T10:00:00',
      published_date: '2026-12-18',
      ano: 2026,
      sequencial: Number(id.replace(/\D/g, '').slice(-4) || 1),
      pncp_url: null,
      situacao: 'Divulgada no PNCP',
      collected_at: '2026-12-18T06:00:00Z',
    },
  });

  it('pula fim de semana (sábado 2026-12-19) com 0 e-mails', async () => {
    const r = await runBetaDaily({ hoje: '2026-12-19', dryRun: true, baseUrl });
    assert.equal(r.skipped, true);
    assert.equal(r.reason, 'fim_de_semana');
    assert.equal(r.sent, 0);
  });

  it('dia útil: dia vazio = 0 e-mail, melhor licitação primeiro, link de descadastro e nota sem painel', async () => {
    const subCom = addToWaitlist({
      nome: 'Carlos Silva',
      email: 'carlos@comalertas.com.br',
      cnpj: VALID_CNPJ,
    }).row;
    addToWaitlist({
      nome: 'Beatriz Vazio',
      email: 'beatriz@semalertas.com.br',
      cnpj: VALID_CNPJ_2,
    });

    const aFraco = makeAlert('0001', 120, 50_000, 'Aquisição de cabos e mouse');
    const aMelhor = makeAlert('0002', 900, 320_000, 'Aquisição de computadores desktop corporativos');

    assert.equal(sortBestFirst([aFraco, aMelhor])[0].tender.numero_controle_pncp, '0002');

    const outDir = path.join(tmpDir, 'emails-run1');
    const r = await runBetaDaily({
      hoje: '2026-12-18', // sexta-feira
      dryRun: true,
      baseUrl,
      outDir,
      filterFn: async (cnpj) => ({
        company: { cnpj, razao_social: 'EMPRESA EXEMPLO LTDA', nome_fantasia: 'Empresa Exemplo', cnaes: [] },
        alerts: cnpj === VALID_CNPJ ? [aFraco, aMelhor] : [],
        openCount: 2,
        dropped: [],
        admitted: [],
      }),
    });

    assert.equal(r.skipped, false);
    assert.equal(r.processed, 2); // Ana foi descadastrada no teste anterior, então só Carlos e Beatriz estão ativos
    assert.equal(r.sent, 1);
    assert.equal(r.empty, 1);
    assert.equal(r.errors.length, 0);

    const files = fs.readdirSync(outDir);
    assert.equal(files.length, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(outDir, files[0]), 'utf8')) as {
      to: { email: string };
      text: string;
      html: string;
    };
    assert.equal(saved.to.email, 'carlos@comalertas.com.br');
    const idxMelhor = saved.text.indexOf('computadores desktop corporativos');
    const idxFraco = saved.text.indexOf('cabos e mouse');
    assert.ok(idxMelhor > 0 && idxFraco > idxMelhor, 'melhor licitação deve aparecer antes');
    assert.match(saved.text, /não há painel web no beta/i);
    assert.ok(saved.text.includes(`/descadastrar?token=${subCom.unsubscribe_token}`));
    assert.match(saved.text, /pncp\.gov\.br/);
  });
});
