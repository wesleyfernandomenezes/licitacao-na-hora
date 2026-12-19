/**
 * E-mails de cobrança, com o texto de /workspace/licitacoes/copy-cobranca.md v3 (rascunho do Copywriter).
 * `fill` troca as {chaves}; se sobrar alguma, lança erro (nenhum e-mail sai com {chave} no texto).
 * [A CONFIRMAR: link do WhatsApp] fica literal, de propósito.
 */
import { sendMail } from '../auth.ts';
import { formatBrDate } from '../bizdays.ts';
import { lookupCnpj } from '../filter.ts';
import { companyCase } from '../textpt.ts';
import { APP_URL } from './index.ts';

export type Vars = Record<string, string>;
type Tpl = { assunto: string; preview: string; corpo: string };

export function fill(s: string, v: Vars): string {
  const out = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? v[k] : m));
  const sobra = out.match(/\{\w+\}/g);
  if (sobra) throw new Error(`e-mail com variável sem dado: ${sobra.join(', ')}`);
  return out;
}

export const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const dataBr = (iso: string | null | undefined) => (iso ? formatBrDate(iso.slice(0, 10)) : '');
export const FORMA: Record<string, string> = { pix: 'Pix', pix_automatico: 'Pix Automático', cartao: 'Cartão de crédito' };
export const PLANO_NOME: Record<string, string> = { mensal: 'Mensal', anual: 'Anual' };

/** {nome}: não guardamos nome de pessoa; usamos o nome da empresa (BrasilAPI, com cache). */
export async function nomeCliente(cnpj: string): Promise<string> {
  try {
    const c = await lookupCnpj(cnpj);
    return companyCase(c.nome_fantasia || c.razao_social, { shortAcronyms: true });
  } catch {
    return 'cliente';
  }
}

export function baseVars(o: { nome: string; email: string; plano: string; metodo: string; cnpj: string }): Vars {
  return {
    nome: o.nome, email: o.email, plano: PLANO_NOME[o.plano] ?? o.plano, forma_pagamento: FORMA[o.metodo] ?? o.metodo,
    cnpj_cliente: o.cnpj, link_painel: `${APP_URL}/painel`, link_planos: `${APP_URL}/#planos`,
    link_trocar_pagamento: `${APP_URL}/painel/assinatura/pagamento`, link_reativar: `${APP_URL}/painel/assinatura/reativar`,
    link_checkout: `${APP_URL}/assinar?${new URLSearchParams({ plano: o.plano, cnpj: o.cnpj, email: o.email, metodo: o.metodo })}`,
  };
}

const T: Record<'reembolso' | 'aviso' | 'avisoPix' | 'vencido' | 'cancelamento', Tpl> = {
  reembolso: {
    assunto: 'Seu reembolso foi aprovado',
    preview: 'Pedido {numero_pedido}, valor de {valor}.',
    corpo: `Olá, {nome},

Seu pedido de reembolso foi aprovado.

- Pedido: {numero_pedido}, de {data_pedido}
- Plano: {plano}
- Valor reembolsado: {valor}
- Forma de pagamento: {forma_pagamento}

O estorno já foi solicitado. No Pix, o valor volta em até 2 dias úteis. No cartão de crédito, o estorno aparece conforme a fatura: pode cair na atual ou na seguinte, dependendo do banco.

Sua assinatura foi encerrada e os avisos no WhatsApp param a partir de hoje. Nenhuma outra cobrança será feita.

Se quiser voltar um dia, é só escolher um plano em {link_planos}.

Ficou com alguma dúvida? Responda este e-mail.

Equipe Licitação na Hora`,
  },
  // 3a: cartão e Pix Automático (cobrança automática).
  aviso: {
    assunto: 'Sua assinatura renova em {data_renovacao}',
    preview: 'Valor de {valor}, sem precisar fazer nada.',
    corpo: `Olá, {nome},

Passando pra avisar: sua assinatura da Licitação na Hora renova automaticamente em {data_renovacao}.

- Plano: {plano}
- Valor: {valor}
- Forma de pagamento: {forma_pagamento}

Se quiser continuar recebendo as licitações do seu CNPJ no WhatsApp, não precisa fazer nada.

Precisa trocar o cartão ou a forma de pagamento? Acesse {link_trocar_pagamento}.

Prefere cancelar? Faça isso até {data_renovacao} pelo {link_painel} ou pelo WhatsApp ([A CONFIRMAR: link do WhatsApp]). Você não será cobrado de novo e mantém o acesso até o fim do período já pago.

Equipe Licitação na Hora`,
  },
  // 3b: Pix avulso.
  avisoPix: {
    assunto: 'Seu plano vence em {data_renovacao}: pague o Pix pra continuar',
    preview: 'Valor de {valor}. Leva menos de um minuto.',
    corpo: `Olá, {nome},

Seu plano {plano} da Licitação na Hora vence em {data_renovacao}.

Como você paga por Pix, a renovação não é automática. Pra continuar recebendo as licitações do seu CNPJ no WhatsApp sem interrupção, pague o Pix de {valor} até {data_renovacao}:

{link_pix}

Se não quiser renovar, não precisa fazer nada. O acesso termina em {data_renovacao} e nada será cobrado.

Equipe Licitação na Hora`,
  },
  vencido: {
    assunto: 'Não conseguimos processar seu pagamento',
    preview: 'Seus avisos continuam até {data_fim_carencia}. Resolva em um minuto.',
    corpo: `Olá, {nome},

Tentamos cobrar a renovação do seu plano {plano} ({valor}) em {data_cobranca}, mas o pagamento não foi aprovado. Isso costuma acontecer por cartão vencido, falta de limite ou bloqueio do banco.

Seus avisos de licitação no WhatsApp continuam ativos até {data_fim_carencia}. Se o pagamento não for regularizado até lá, eles ficam pausados até a regularização.

Pra não perder nenhum aviso, atualize a forma de pagamento aqui: {link_trocar_pagamento}

Se preferir, faça um novo pagamento aqui: {link_checkout}

Se você já pagou, pode ignorar este e-mail. Ficou com alguma dúvida? Responda este e-mail.

Equipe Licitação na Hora`,
  },
  cancelamento: {
    assunto: 'Cancelamento confirmado',
    preview: 'Seu acesso continua até {data_fim_acesso}.',
    corpo: `Olá, {nome},

Confirmamos o cancelamento da sua assinatura da Licitação na Hora.

- Plano: {plano}
- Acesso até: {data_fim_acesso}
- Próximas cobranças: nenhuma

Até {data_fim_acesso}, você continua recebendo normalmente as licitações do CNPJ {cnpj_cliente} no WhatsApp. Depois disso, os avisos param e nada mais será cobrado.

Mudou de ideia? É só reativar aqui antes de {data_fim_acesso}: {link_reativar}

Obrigado por ter usado a Licitação na Hora.

Equipe Licitação na Hora`,
  },
};

/** Seção 6 do copy-cobranca.md: linha do bônus no e-mail de acesso do anual (texto puro, sem os asteriscos do negrito). */
export const BONUS_LINHA = 'Seu bônus já está liberado: o PDF "Guia prático: como participar da sua primeira licitação" (14 páginas) está pronto pra baixar no seu painel, em Minha assinatura: {link_painel}';
export const bonusLinha = () => fill(BONUS_LINHA, { link_painel: `${APP_URL}/painel#minha-assinatura` });

/** Monta e grava o e-mail no outbox local. Devolve o caminho do arquivo. */
export function enviar(tipo: keyof typeof T, to: string, v: Vars): string {
  const t = T[tipo];
  return sendMail({ to, subject: fill(t.assunto, v), preheader: fill(t.preview, v), text: fill(t.corpo, v) });
}
