import { listOpenTenders, openDb, type TenderRow } from './db.ts';
import { fetchItems, nowBrasilia } from './filter.ts';

const CONCURRENCY = 4;

/** Itens das licitações com prazo futuro publicadas no dia (ou todas abertas, sem data). */
export async function collectItems(isoDate?: string): Promise<void> {
  const d = openDb();
  const open = listOpenTenders({ nowIso: nowBrasilia() }).filter((t) => !isoDate || t.published_date === isoDate);
  const done = new Set(
    (d.prepare(`SELECT numero_controle_pncp FROM tender_items_fetch`).all() as Array<{ numero_controle_pncp: string }>)
      .map((r) => r.numero_controle_pncp),
  );
  const todo = open.filter((t) => !done.has(t.numero_controle_pncp));
  console.log(`Itens ${isoDate ?? 'todas as datas'}: ${open.length} licitações abertas, ${open.length - todo.length} já no banco, ${todo.length} a buscar`);
  const t0 = Date.now();
  let n = 0;
  let fail = 0;
  const queue: TenderRow[] = [...todo];
  async function worker() {
    for (let t = queue.shift(); t; t = queue.shift()) {
      try {
        await fetchItems(t);
      } catch (e) {
        fail++;
        console.error(`\n${t.numero_controle_pncp}: ${String(e)}`);
      }
      n++;
      if (n % 50 === 0 || n === todo.length) {
        const s = (Date.now() - t0) / 1000;
        console.log(`  ${n}/${todo.length} em ${s.toFixed(0)}s (falhas ${fail})`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const cov = d.prepare(`SELECT COUNT(*) AS n FROM tender_items_fetch`).get() as { n: number };
  const items = d.prepare(`SELECT COUNT(*) AS n FROM tender_items`).get() as { n: number };
  console.log(`Licitações com itens buscados: ${cov.n}. Linhas em tender_items: ${items.n}. Falhas: ${fail}`);
}

if (process.argv[1]?.endsWith('collect-items.ts')) {
  const arg = process.argv[2];
  const iso = arg ? arg.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : undefined;
  collectItems(iso).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
