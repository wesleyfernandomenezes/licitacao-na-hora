import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type http from 'node:http';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnh-sec-test-'));
process.env.LNH_DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.BETA_MODE = '1';
delete process.env.GAS_MAIL_URL;
delete process.env.GAS_MAIL_SECRET;
delete process.env.RESEND_API_KEY;
delete process.env.BREVO_API_KEY;

const { start, resetRateLimits } = await import('./web.ts');
const { openDb } = await import('./db.ts');
const { safeHttpsUrl } = await import('./painel.ts');

let server: http.Server;
let baseUrl: string;

const VALID_CNPJ = '33000167000101';

before(async () => {
  openDb();
  resetRateLimits();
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

function assertSecurityHeaders(res: Response, expectHsts = false): void {
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  const pp = res.headers.get('permissions-policy') ?? '';
  assert.match(pp, /camera=\(\)/);
  assert.match(pp, /microphone=\(\)/);
  assert.match(pp, /geolocation=\(\)/);
  assert.match(pp, /payment=\(\)/);
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /https:\/\/fonts\.googleapis\.com/);
  assert.match(csp, /https:\/\/fonts\.gstatic\.com/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-powered-by'), null);
  if (expectHsts) {
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
  } else {
    assert.equal(res.headers.get('strict-transport-security'), null);
  }
}

describe('Security hardening', () => {
  it('aplica headers de segurança em /, /api/vitrine, /styles.css, 404 e HSTS em HTTPS', async () => {
    const root = await fetch(`${baseUrl}/`);
    assert.equal(root.status, 200);
    assertSecurityHeaders(root, false);
    const html = await root.text();
    // Garante que não há <script> inline quebrando script-src 'self'
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);

    const vitrine = await fetch(`${baseUrl}/api/vitrine`);
    assert.equal(vitrine.status, 200);
    assertSecurityHeaders(vitrine, false);

    const css = await fetch(`${baseUrl}/styles.css`);
    assert.equal(css.status, 200);
    assertSecurityHeaders(css, false);

    const notFound = await fetch(`${baseUrl}/rota-inexistente`);
    assert.equal(notFound.status, 404);
    assertSecurityHeaders(notFound, false);

    const httpsProxy = await fetch(`${baseUrl}/`, { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(httpsProxy.status, 200);
    assertSecurityHeaders(httpsProxy, true);
  });

  it('bloqueia path traversal, dotfiles e arquivos sensíveis com 404', async () => {
    const paths = [
      '/.env',
      '/data/licitacoes.sqlite',
      '/data/pncp.sqlite',
      '/data/seed.sqlite.gz',
      '/package.json',
      '/src/web.ts',
      '/../package.json',
      '/%2e%2e/package.json',
      '/%2e%2e%2fpackage.json',
      '/%E0%A4%A',
    ];
    for (const p of paths) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 404, `esperava 404 em ${p}, recebeu ${res.status}`);
      const text = await res.text();
      assert.doesNotMatch(text, /Error:|at \S+ \(/i);
      assertSecurityHeaders(res, false);
    }
  });

  it('retorna 413 para POST com body acima de 16 KB', async () => {
    const big = JSON.stringify({
      nome: 'A'.repeat(20_000),
      email: 'grande@exemplo.com',
      cnpj: VALID_CNPJ,
      aceite_privacidade: true,
    });
    const res = await fetch(`${baseUrl}/api/lista-espera`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        'x-forwarded-for': '203.0.113.10',
      },
      body: big,
    });
    assert.equal(res.status, 413);
    const body = (await res.json()) as { erro: string };
    assert.ok(body.erro.length > 0);
    assertSecurityHeaders(res, false);
  });

  it('aplica rate limit (429 + Retry-After) em /api/lista-espera, /api/consulta e /api/descadastrar', async () => {
    // /api/lista-espera: limite 10/15min
    const wlIp = '203.0.113.21';
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${baseUrl}/api/lista-espera`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': wlIp },
        body: JSON.stringify({ nome: 'X', email: 'bad', cnpj: '0', aceite_privacidade: false }),
      });
      assert.equal(r.status, 400);
    }
    const wl429 = await fetch(`${baseUrl}/api/lista-espera`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': wlIp },
      body: JSON.stringify({ nome: 'X', email: 'bad', cnpj: '0', aceite_privacidade: false }),
    });
    assert.equal(wl429.status, 429);
    assert.ok(Number(wl429.headers.get('retry-after')) >= 1);
    const wlErr = (await wl429.json()) as { erro: string };
    assert.ok(wlErr.erro.length > 0);

    // /api/consulta: limite 20/min
    const cIp = '203.0.113.22';
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${baseUrl}/api/consulta?cnpj=00000000000000`, {
        headers: { 'x-forwarded-for': cIp },
      });
      assert.equal(r.status, 400);
    }
    const c429 = await fetch(`${baseUrl}/api/consulta?cnpj=00000000000000`, {
      headers: { 'x-forwarded-for': cIp },
    });
    assert.equal(c429.status, 429);
    assert.ok(Number(c429.headers.get('retry-after')) >= 1);

    // /api/descadastrar: limite 15/15min
    const uIp = '203.0.113.23';
    for (let i = 0; i < 15; i++) {
      const r = await fetch(`${baseUrl}/api/descadastrar?token=tokeninvalido`, {
        headers: { 'x-forwarded-for': uIp },
      });
      assert.equal(r.status, 404);
    }
    const u429 = await fetch(`${baseUrl}/api/descadastrar?token=tokeninvalido`, {
      headers: { 'x-forwarded-for': uIp },
    });
    assert.equal(u429.status, 429);
    assert.ok(Number(u429.headers.get('retry-after')) >= 1);
  });

  it('valida estritamente CNPJ, e-mail, WhatsApp, URLs e não vaza PII nem stack traces', async () => {
    const ip = '203.0.113.30';
    // CNPJs inválidos / SQLi
    for (const bad of ['00000000000000', '11111111111111', "' OR 1=1 --", '1'.repeat(50)]) {
      const r = await fetch(`${baseUrl}/api/consulta?cnpj=${encodeURIComponent(bad)}`, {
        headers: { 'x-forwarded-for': ip },
      });
      assert.equal(r.status, 400);
    }

    // E-mail > 254 chars ou com tags HTML -> 400
    const longEmail = 'a'.repeat(250) + '@exemplo.com';
    for (const email of [longEmail, '<script>@exemplo.com', 'sem-tld@localhost']) {
      const r = await fetch(`${baseUrl}/api/waitlist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': '203.0.113.31' },
        body: JSON.stringify({ nome: 'Teste', email, cnpj: VALID_CNPJ, aceite_privacidade: true }),
      });
      assert.equal(r.status, 400, `esperava 400 para email ${email.slice(0, 30)}`);
    }

    // WhatsApp inválido -> 400
    const badWa = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': '203.0.113.32' },
      body: JSON.stringify({ nome: 'Teste', email: 'wa@exemplo.com', whatsapp: '123', cnpj: VALID_CNPJ, aceite_privacidade: true }),
    });
    assert.equal(badWa.status, 400);

    // Cadastro válido com WhatsApp formatado + checa que /api/vitrine não vaza PII
    const ok = await fetch(`${baseUrl}/api/waitlist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': '203.0.113.33' },
      body: JSON.stringify({
        nome: '<b>Empresa Teste</b>',
        email: 'seguro@exemplo.com.br',
        whatsapp: '(11) 98765-4321',
        cnpj: VALID_CNPJ,
        aceite_privacidade: true,
      }),
    });
    assert.equal(ok.status, 201);

    const vitrineText = await (await fetch(`${baseUrl}/api/vitrine`)).text();
    assert.doesNotMatch(vitrineText, /seguro@exemplo\.com\.br/);
    assert.doesNotMatch(vitrineText, /987654321/);
    assert.doesNotMatch(vitrineText, /unsubscribe_token/);

    // safeHttpsUrl bloqueia javascript: e data:
    assert.equal(safeHttpsUrl('javascript:alert(1)'), 'https://pncp.gov.br/app/editais');
    assert.equal(safeHttpsUrl('data:text/html,<script>alert(1)</script>'), 'https://pncp.gov.br/app/editais');
    assert.equal(safeHttpsUrl('https://pncp.gov.br/app/editais/123'), 'https://pncp.gov.br/app/editais/123');
  });
});
