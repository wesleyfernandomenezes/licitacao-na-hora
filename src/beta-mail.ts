import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { DATA } from './paths.ts';

export const BETA_EMAILS_DIR = process.env.LNH_BETA_EMAILS_DIR ?? path.join(DATA, 'beta-emails');

export type MailTransportKind = 'resend' | 'smtp' | 'brevo' | 'file';

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
};

export type BetaEmailInput = {
  to: string;
  toName: string;
  subject: string;
  text: string;
  html: string;
  dryRun: boolean;
  outDir?: string;
  dateTag?: string;
};

export type BetaEmailResult =
  | { mode: 'file'; filePath: string }
  | { mode: 'brevo'; messageId: string }
  | { mode: 'resend'; messageId: string }
  | { mode: 'smtp'; messageId: string };

function safeSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'destinatario';
}

function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join('[REDACTED]');
}

/**
 * Monta a configuração SMTP sem incluir SMTP_PASS no objeto retornado (nunca vaza senha em logs/erros).
 */
export function buildSmtpConfig(env: NodeJS.ProcessEnv = process.env): SmtpConfig | null {
  const user = env.SMTP_USER?.trim() ?? '';
  const pass = env.SMTP_PASS?.trim() ?? '';
  if (!user || !pass) return null;

  const host = env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  const rawPort = env.SMTP_PORT?.trim();
  const parsedPort = rawPort ? Number(rawPort) : 465;
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 465;
  const secure = port === 465;
  const from = env.SMTP_FROM?.trim() || env.BETA_FROM?.trim() || `Licitação na Hora <${user}>`;

  return { host, port, secure, user, from };
}

/**
 * Ordem de transporte fora de --dry-run:
 * 1. RESEND_API_KEY -> Resend
 * 2. SMTP_USER + SMTP_PASS -> SMTP (padrão Gmail smtp.gmail.com:465 SSL)
 * 3. BREVO_API_KEY -> Brevo
 * 4. Arquivo local em data/beta-emails/
 */
export function resolveMailTransport(env: NodeJS.ProcessEnv = process.env, dryRun = false): MailTransportKind {
  if (dryRun) return 'file';
  if (env.RESEND_API_KEY?.trim()) return 'resend';
  if (buildSmtpConfig(env)) return 'smtp';
  if (env.BREVO_API_KEY?.trim()) return 'brevo';
  return 'file';
}

/** Resumo seguro do transporte ativo para logs (jamais inclui senhas ou chaves). */
export function summarizeMailTransport(env: NodeJS.ProcessEnv = process.env, dryRun = false): string {
  const kind = resolveMailTransport(env, dryRun);
  if (kind === 'smtp') {
    const cfg = buildSmtpConfig(env);
    return cfg ? `smtp (${cfg.host}:${cfg.port}, user=${cfg.user})` : 'smtp';
  }
  return dryRun ? 'file (dry-run)' : kind;
}

export async function sendBetaEmail(input: BetaEmailInput): Promise<BetaEmailResult> {
  const kind = resolveMailTransport(process.env, input.dryRun);

  if (kind === 'resend') {
    return sendResend(input, process.env.RESEND_API_KEY!.trim());
  }
  if (kind === 'smtp') {
    return sendSmtp(input, process.env);
  }
  if (kind === 'brevo') {
    return sendBrevo(input, process.env.BREVO_API_KEY!.trim());
  }

  return writeLocalFile(input);
}

function writeLocalFile(input: BetaEmailInput): BetaEmailResult {
  const dir = input.outDir ?? BETA_EMAILS_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const tag = input.dateTag ?? new Date().toISOString().slice(0, 10);
  const stamp = Date.now();
  const base = `${tag}-${safeSlug(input.to)}-${stamp}`;
  const filePath = path.join(dir, `${base}.json`);
  fs.writeFileSync(
    filePath,
    JSON.stringify(
      {
        mode: input.dryRun ? 'dry-run' : 'file-fallback-no-provider',
        created_at: new Date().toISOString(),
        sender: {
          name: 'Licitação na Hora',
          email: process.env.SMTP_USER?.trim() || process.env.BREVO_SENDER_EMAIL?.trim() || 's2fnc3vh@mail.grokbot.com',
        },
        to: { name: input.toName, email: input.to },
        subject: input.subject,
        text: input.text,
        html: input.html,
      },
      null,
      2,
    ),
    'utf8',
  );
  return { mode: 'file', filePath };
}

async function sendSmtp(input: BetaEmailInput, env: NodeJS.ProcessEnv): Promise<BetaEmailResult> {
  const cfg = buildSmtpConfig(env);
  const pass = env.SMTP_PASS?.trim() ?? '';
  if (!cfg || !pass) {
    throw new Error('Configuração SMTP incompleta (defina SMTP_USER e SMTP_PASS).');
  }

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });

  try {
    const info = await transporter.sendMail({
      from: cfg.from,
      to: input.toName ? `"${input.toName.replace(/"/g, '')}" <${input.to}>` : input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    return { mode: 'smtp', messageId: String(info.messageId ?? '') };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(`SMTP (${cfg.host}:${cfg.port}): ${redactSecret(raw, pass).slice(0, 300)}`);
  } finally {
    transporter.close();
  }
}

async function sendBrevo(input: BetaEmailInput, apiKey: string): Promise<BetaEmailResult> {
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim() || 's2fnc3vh@mail.grokbot.com';
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'Licitação na Hora', email: senderEmail },
      to: [{ email: input.to, name: input.toName }],
      subject: input.subject,
      textContent: input.text,
      htmlContent: input.html,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Brevo HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  const data = (await res.json()) as { messageId?: string };
  return { mode: 'brevo', messageId: data.messageId ?? '' };
}

async function sendResend(input: BetaEmailInput, apiKey: string): Promise<BetaEmailResult> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: process.env.RESEND_FROM ?? 'Licitação na Hora <onboarding@resend.dev>',
      to: [input.to],
      subject: input.subject,
      text: input.text,
      html: input.html,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as { id?: string };
  return { mode: 'resend', messageId: data.id ?? '' };
}
