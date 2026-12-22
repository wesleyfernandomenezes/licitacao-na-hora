import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, DB_PATH, SCHEMA_PATH } from './paths.ts';

export type TenderRow = {
  numero_controle_pncp: string;
  source: string;
  modalidade_id: number | null;
  modalidade_nome: string | null;
  objeto: string | null;
  valor_estimado: number | null;
  uf: string | null;
  municipio: string | null;
  orgao_nome: string | null;
  orgao_cnpj: string | null;
  data_encerramento_proposta: string | null;
  published_date: string | null;
  ano: number | null;
  sequencial: number | null;
  pncp_url: string | null;
  situacao: string | null;
  collected_at: string;
};

let db: DatabaseSync | null = null;
let upsertStmt: ReturnType<DatabaseSync['prepare']> | null = null;

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
    upsertStmt = null;
  }
}

export function openDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 15000;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  return db;
}

export function upsertTender(row: TenderRow): void {
  const d = openDb();
  if (!upsertStmt) {
    upsertStmt = d.prepare(`
      INSERT INTO tenders (
        numero_controle_pncp, source, modalidade_id, modalidade_nome,
        objeto, valor_estimado, uf, municipio, orgao_nome, orgao_cnpj,
        data_encerramento_proposta, published_date, ano, sequencial,
        pncp_url, situacao, collected_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT (numero_controle_pncp) DO UPDATE SET
        source = excluded.source,
        modalidade_id = excluded.modalidade_id,
        modalidade_nome = excluded.modalidade_nome,
        objeto = excluded.objeto,
        valor_estimado = excluded.valor_estimado,
        uf = excluded.uf,
        municipio = excluded.municipio,
        orgao_nome = excluded.orgao_nome,
        orgao_cnpj = excluded.orgao_cnpj,
        data_encerramento_proposta = excluded.data_encerramento_proposta,
        published_date = excluded.published_date,
        ano = excluded.ano,
        sequencial = excluded.sequencial,
        pncp_url = excluded.pncp_url,
        situacao = excluded.situacao,
        collected_at = excluded.collected_at
    `);
  }
  upsertStmt.run(
    row.numero_controle_pncp,
    row.source,
    row.modalidade_id,
    row.modalidade_nome,
    row.objeto,
    row.valor_estimado,
    row.uf,
    row.municipio,
    row.orgao_nome,
    row.orgao_cnpj,
    row.data_encerramento_proposta,
    row.published_date,
    row.ano,
    row.sequencial,
    row.pncp_url,
    row.situacao,
    row.collected_at,
  );
}

export function countTenders(modalidadeId: number, publishedDate: string): number {
  const row = openDb()
    .prepare(`SELECT COUNT(*) AS n FROM tenders WHERE modalidade_id = ? AND published_date = ?`)
    .get(modalidadeId, publishedDate) as { n: number };
  return Number(row.n);
}

export function countAll(): number {
  const row = openDb().prepare(`SELECT COUNT(*) AS n FROM tenders`).get() as { n: number };
  return Number(row.n);
}

export function saveStats(row: {
  data_ref: string;
  modalidade_id: number;
  modalidade_nome: string;
  total_registros_api: number;
  stored_count: number;
  pages: number;
  collected_at: string;
}): void {
  openDb().prepare(`
    INSERT INTO collect_stats (
      data_ref, modalidade_id, modalidade_nome, total_registros_api,
      stored_count, pages, collected_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (data_ref, modalidade_id) DO UPDATE SET
      modalidade_nome = excluded.modalidade_nome,
      total_registros_api = excluded.total_registros_api,
      stored_count = excluded.stored_count,
      pages = excluded.pages,
      collected_at = excluded.collected_at
  `).run(
    row.data_ref,
    row.modalidade_id,
    row.modalidade_nome,
    row.total_registros_api,
    row.stored_count,
    row.pages,
    row.collected_at,
  );
}

export function listStats(dataRef: string) {
  return openDb().prepare(
    `SELECT * FROM collect_stats WHERE data_ref = ? ORDER BY modalidade_id`,
  ).all(dataRef) as Array<{
    data_ref: string;
    modalidade_id: number;
    modalidade_nome: string;
    total_registros_api: number;
    stored_count: number;
    pages: number;
  }>;
}

export function listOpenTenders(opts: {
  nowIso: string;
  uf?: string;
  minValor?: number;
}): TenderRow[] {
  const where = [
    `data_encerramento_proposta IS NOT NULL`,
    `data_encerramento_proposta > ?`,
  ];
  const params: unknown[] = [opts.nowIso];
  if (opts.uf) {
    where.push(`uf = ?`);
    params.push(opts.uf.toUpperCase());
  }
  if (opts.minValor != null) {
    where.push(`valor_estimado IS NOT NULL AND valor_estimado >= ?`);
    params.push(opts.minValor);
  }
  return openDb().prepare(
    `SELECT * FROM tenders WHERE ${where.join(' AND ')} ORDER BY data_encerramento_proposta`,
  ).all(...params) as TenderRow[];
}

export type ItemRow = { numeroItem?: number; descricao?: string; ncmNbsDescricao?: string };

/** null = itens ainda não buscados para essa licitação. */
export function loadItems(id: string): ItemRow[] | null {
  const d = openDb();
  if (!d.prepare(`SELECT 1 FROM tender_items_fetch WHERE numero_controle_pncp = ?`).get(id)) return null;
  return (d.prepare(
    `SELECT numero_item, descricao, ncm_nbs_descricao FROM tender_items WHERE numero_controle_pncp = ? ORDER BY numero_item`,
  ).all(id) as Array<{ numero_item: number; descricao: string | null; ncm_nbs_descricao: string | null }>).map((r) => ({
    numeroItem: r.numero_item,
    descricao: r.descricao ?? undefined,
    ncmNbsDescricao: r.ncm_nbs_descricao ?? undefined,
  }));
}

export function saveItems(id: string, items: ItemRow[]): void {
  const d = openDb();
  const up = d.prepare(`
    INSERT INTO tender_items (numero_controle_pncp, numero_item, descricao, ncm_nbs_descricao)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (numero_controle_pncp, numero_item) DO UPDATE SET
      descricao = excluded.descricao, ncm_nbs_descricao = excluded.ncm_nbs_descricao`);
  d.exec('BEGIN');
  try {
    items.forEach((it, i) => up.run(id, Number(it.numeroItem ?? i + 1), it.descricao ?? null, it.ncmNbsDescricao ?? null));
    d.prepare(`
      INSERT INTO tender_items_fetch (numero_controle_pncp, item_count, fetched_at) VALUES (?, ?, ?)
      ON CONFLICT (numero_controle_pncp) DO UPDATE SET item_count = excluded.item_count, fetched_at = excluded.fetched_at`,
    ).run(id, items.length, new Date().toISOString());
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}
