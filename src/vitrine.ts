import { openDb, type TenderRow } from './db.ts';
import { formatBrDate } from './bizdays.ts';
import { nowBrasilia } from './filter.ts';
import { pncpLink } from './painel.ts';
import { companyCase, displayCase, formatBrl } from './textpt.ts';

/** Ramos da vitrine: casamento simples por palavras no objeto (LIKE do SQLite). */
const RAMOS: Array<{ ramo: string; like: string[]; not?: string[] }> = [
  { ramo: 'Obras e Construção', like: ['%obra%', '%pavimenta%', '%reforma%', '%construção%'] },
  { ramo: 'Tecnologia e TI', like: ['%software%', '%sistema informatizado%', '%tecnologia da informação%', '%licença de uso%', '%sistemas de gestão%'] },
  { ramo: 'Materiais e Equipamentos', like: ['%aquisição de material%', '%aquisição de equipamento%', '%aquisição de materiais%', '%aquisição de equipamentos%'] },
  { ramo: 'Serviços', like: ['%prestação de serviço%'], not: ['%obra%', '%software%', '%sistema%', '%reforma%'] },
];

const OPEN = 'data_encerramento_proposta IS NOT NULL AND data_encerramento_proposta > ?';
const TTL = 5 * 60_000;
let cache: { at: number; body: unknown } | null = null;

export function vitrine() {
  if (cache && Date.now() - cache.at < TTL) return cache.body;
  const db = openDb();
  const now = nowBrasilia();
  const abertas = (db.prepare(`SELECT COUNT(*) AS n FROM tenders WHERE ${OPEN}`).get(now) as { n: number }).n;
  const usados = new Set<string>();
  const destaques = [];
  for (const r of RAMOS) {
    const like = r.like.map(() => 'objeto LIKE ?').join(' OR ');
    const not = (r.not ?? []).map(() => ' AND objeto NOT LIKE ?').join('');
    const rows = db.prepare(
      `SELECT * FROM tenders WHERE ${OPEN} AND valor_estimado > 0 AND (${like})${not}
       ORDER BY (valor_estimado >= 20000) DESC, (data_encerramento_proposta > date(?, '+2 days')) DESC, published_date DESC LIMIT 50`,
    ).all(now, ...r.like, ...(r.not ?? []), now) as TenderRow[];
    const t = rows.find((x) => !usados.has(x.orgao_cnpj ?? x.orgao_nome ?? x.numero_controle_pncp));
    if (!t) continue;
    usados.add(t.orgao_cnpj ?? t.orgao_nome ?? t.numero_controle_pncp);
    const obj = displayCase(t.objeto ?? '');
    destaques.push({
      ramo: r.ramo,
      uf: t.uf ?? '',
      orgao: companyCase(t.orgao_nome ?? ''),
      objeto: obj.length > 140 ? obj.slice(0, 137).replace(/\s+\S*$/, '') + '…' : obj,
      valor: formatBrl(t.valor_estimado),
      valor_estimado: t.valor_estimado,
      prazo: formatBrDate(t.data_encerramento_proposta!),
      data_encerramento: t.data_encerramento_proposta,
      pncp_url: pncpLink(t as never),
    });
  }
  const body = { abertas, destaques, atualizado_em: now };
  cache = { at: Date.now(), body };
  return body;
}
