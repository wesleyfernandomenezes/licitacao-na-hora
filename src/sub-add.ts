import { addSubscriber, isEmail, normalizeEmail } from './auth.ts';
import { isValidCnpj, onlyDigits } from './web.ts';

const args = process.argv.slice(2);
let cnpj = '';
let email = '';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--cnpj' && args[i + 1]) cnpj = args[++i];
  else if (args[i] === '--email' && args[i + 1]) email = args[++i];
}

if (!isValidCnpj(cnpj) || !isEmail(normalizeEmail(email))) {
  console.error('Uso: npm run sub:add -- --cnpj 08343492000120 --email nome@example.com');
  process.exit(1);
}

try {
  const { subscriber, created } = addSubscriber(onlyDigits(cnpj), email);
  const acao = created ? 'criada' : 'já existia';
  console.log(`assinatura ${acao}: ${subscriber.email} CNPJ ${subscriber.cnpj} status=${subscriber.status} id=${subscriber.id}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
