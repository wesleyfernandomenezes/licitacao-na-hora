import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.ts';

export const BETA_EMAILS_DIR = process.env.LNH_BETA_EMAILS_DIR ?? path.join(DATA, 'beta-emails');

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
  | { mode: 'resend'; messageId: string };

function safeSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'destinatario';
}

/**
 * Envio de e-mail do beta.
 * Ordem (fora de --dry-run): RESEND_API_KEY -> Resend; senão BREVO_API_KEY -> Brevo; senão arquivo em data/beta-emails/.
 */
export async function sendBetaEmail(input: BetaEmailInput): Promise<BetaEmailResult> {
  const resendKey = process.env.RESEND_API_KEY?.trim() ?? '';
  if (!input.dryRun && resendKey) return sendResend(input, resendKey);
  const apiKey = process.env.BREVO_API_KEY?.trim() ?? '';
  if (input.dryRun || !apiKey) {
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
          mode: input.dryRun ? 'dry-run' : 'file-fallback-no-brevo-key',
          created_at: new Date().toISOString(),
          sender: {
            name: 'Licitação na Hora',
            email: process.env.BREVO_SENDER_EMAIL ?? 's2fnc3vh@mail.grokbot.com',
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
