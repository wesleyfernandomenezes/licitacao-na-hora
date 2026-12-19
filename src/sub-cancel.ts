/** Cancelamento pelo atendimento: npm run sub:cancel -- (--cnpj X | --email Y) --por "atendente" [--motivo "..."] */
import { CancelError, cancelar } from './billing/cancel.ts';
import { dataBr } from './billing/emails.ts';

const a = process.argv.slice(2);
const opt = (k: string) => (a.indexOf(k) >= 0 ? a[a.indexOf(k) + 1] : undefined);
const cnpj = opt('--cnpj'), email = opt('--email'), por = opt('--por'), motivo = opt('--motivo');

if ((!cnpj && !email) || (cnpj && email) || !por) {
  console.error('Uso: npm run sub:cancel -- (--cnpj 08343492000120 | --email nome@example.com) --por "nome do atendente" [--motivo "..."]');
  process.exit(1);
}
try {
  const r = await cancelar({ cnpj, email }, { canal: 'atendimento', por, motivo });
  console.log(r.jaCancelada
    ? `já estava cancelada: ${r.sub.email} (${r.sub.id}), acesso até ${dataBr(r.sub.current_period_end)}. Nada mudou.`
    : `cancelada: ${r.sub.email} CNPJ ${r.sub.cnpj} (${r.sub.id}), acesso até ${dataBr(r.sub.current_period_end)}. E-mail de confirmação no outbox.`);
} catch (e) {
  console.error(e instanceof CancelError ? `erro: ${e.message}` : e);
  process.exit(1);
}
