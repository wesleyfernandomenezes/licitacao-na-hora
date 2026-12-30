/**
 * Gera data/unigram-ambiguity.json a partir do seed e dos termos CNAE.
 * Uso:
 *   LNH_DB_PATH=/tmp/seed.sqlite npx tsx scripts/build-unigram-ambiguity.ts
 * Sem LNH_DB_PATH, descompacta data/seed.sqlite.gz para um arquivo temporário.
 *
 * Regra (determinística):
 * - conta editais com prazo > 2026-12-21 cujo objeto contém o unigrama (radical);
 * - companion = outro radical do mesmo pacote CNAE ou da denominação/classe,
 *   fora de palavras genéricas e de radicais com DF > 400 na própria base;
 * - ambíguo se docs >= 4 e companion/docs < 0.40;
 * - se docs <= 8, a palavra fica específica (ex.: arroz): amostra pequena demais para bloquear.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { AMBIGUITY_PATH, CNAE_PATH, DATA, TERMS_PATH } from '../src/paths.ts';
import { contentTokens, loadTerms, prepareText, stem, type CnaeEntry } from '../src/terms.ts';

const ASOF = '2026-12-21';
const MIN_DOCS = 4;
const MAX_COMPANION_RATE = 0.4;
const RARE_KEEP_MAX_DOCS = 8;
const MAX_COMPANION_DF = 400;

const GENERIC = new Set(
  `comercio comercial varejista atacadista atacado servico atividade fabricacao produto material
   artigo empresa unidade sistema suporte apoio gestao manutencao instalacao uso geral outro
   outros outra outras nao especificada anteriormente inclusive exclusive
   contratacao especializada prestacao aquisicao fornecimento registro preco municipal municipio
   atender termo conforme bens publica incluso entrega`.split(/\s+/),
);

function stemsOf(text: string): Set<string> {
  return new Set(contentTokens(prepareText(text)).map(stem));
}

function openSeed(): { db: DatabaseSync; tmp?: string } {
  if (process.env.LNH_DB_PATH) return { db: new DatabaseSync(process.env.LNH_DB_PATH) };
  const gz = path.join(DATA, 'seed.sqlite.gz');
  const tmp = path.join(os.tmpdir(), `lnh-ambiguity-${process.pid}.sqlite`);
  fs.writeFileSync(tmp, gunzipSync(fs.readFileSync(gz)));
  return { db: new DatabaseSync(tmp), tmp };
}

function main(): void {
  const terms = loadTerms();
  const cnaes = JSON.parse(fs.readFileSync(CNAE_PATH, 'utf8')) as CnaeEntry[];
  const byId = new Map(cnaes.map((c) => [c.id, c]));
  const { db, tmp } = openSeed();
  const rows = db
    .prepare(`SELECT objeto FROM tenders WHERE data_encerramento_proposta > ? AND objeto IS NOT NULL`)
    .all(ASOF) as Array<{ objeto: string }>;
  const docs = rows.map((r) => stemsOf(r.objeto));
  const df = new Map<string, number>();
  for (const doc of docs) for (const s of doc) df.set(s, (df.get(s) ?? 0) + 1);

  const byCnae: Record<string, string[]> = {};
  const stats: Array<{ cnae: string; term: string; docs: number; companion: number; rate: number }> = [];

  for (const row of terms) {
    const meta = byId.get(row.id);
    const companionsBase = new Set<string>();
    for (const term of row.terms) {
      for (const tok of contentTokens(term)) {
        const s = stem(tok);
        if (!GENERIC.has(tok) && !GENERIC.has(s) && (df.get(s) ?? 0) <= MAX_COMPANION_DF) companionsBase.add(s);
      }
    }
    if (meta) {
      for (const field of [meta.descricao, meta.classe]) {
        for (const tok of contentTokens(field)) {
          const s = stem(tok);
          if (!GENERIC.has(tok) && !GENERIC.has(s) && (df.get(s) ?? 0) <= MAX_COMPANION_DF) companionsBase.add(s);
        }
      }
    }

    const ambiguous: string[] = [];
    for (const term of row.terms) {
      if (term.includes(' ')) continue;
      const u = stem(contentTokens(term)[0] ?? term);
      const companions = new Set([...companionsBase].filter((s) => s !== u));
      let n = 0;
      let hit = 0;
      for (const doc of docs) {
        if (!doc.has(u)) continue;
        n += 1;
        for (const c of companions) {
          if (doc.has(c)) {
            hit += 1;
            break;
          }
        }
      }
      const rate = n ? hit / n : 1;
      stats.push({ cnae: row.id, term, docs: n, companion: hit, rate: Number(rate.toFixed(4)) });
      if (n >= MIN_DOCS && n > RARE_KEEP_MAX_DOCS && rate < MAX_COMPANION_RATE) {
        ambiguous.push(term);
      }
    }
    if (ambiguous.length) byCnae[row.id] = ambiguous.sort();
  }

  const out = {
    generatedFrom: 'data/seed.sqlite.gz',
    asOf: ASOF,
    minDocs: MIN_DOCS,
    maxCompanionRate: MAX_COMPANION_RATE,
    rareKeepMaxDocs: RARE_KEEP_MAX_DOCS,
    maxCompanionDf: MAX_COMPANION_DF,
    tenderCount: docs.length,
    cnaeCount: Object.keys(byCnae).length,
    byCnae,
  };
  fs.writeFileSync(AMBIGUITY_PATH, JSON.stringify(out, null, 2) + '\n');
  console.log(
    `Ambiguity: ${out.cnaeCount} CNAEs, ${Object.values(byCnae).reduce((n, xs) => n + xs.length, 0)} unigramas → ${AMBIGUITY_PATH}`,
  );
  db.close();
  if (tmp) fs.rmSync(tmp, { force: true });
}

main();
