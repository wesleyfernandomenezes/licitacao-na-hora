import fs from 'node:fs';
import path from 'node:path';
import { getJson } from './http.ts';
import {
  countAll,
  countTenders,
  listStats,
  openDb,
  saveStats,
  upsertTender,
  type TenderRow,
} from './db.ts';
import { CACHE, MODALIDADES_PATH } from './paths.ts';
import { collectItems } from './collect-items.ts';

const PAGE_SIZE = 50;
const SOURCE = 'pncp';
const BASE = 'https://pncp.gov.br/api/consulta/v1/contratacoes/publicacao';

type Modalidade = { id: number; nome: string; statusAtivo?: boolean };

type PublicacaoPage = {
  data?: unknown[];
  totalRegistros?: number;
  totalPaginas?: number;
  numeroPagina?: number;
  empty?: boolean;
  message?: string;
};

function yyyymmdd(input: string): { compact: string; isoDate: string } {
  const digits = input.replace(/\D/g, '');
  if (digits.length !== 8) {
    throw new Error('Use a data no formato YYYY-MM-DD ou YYYYMMDD');
  }
  return {
    compact: digits,
    isoDate: `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`,
  };
}

function loadModalidades(): Modalidade[] {
  const raw = JSON.parse(fs.readFileSync(MODALIDADES_PATH, 'utf8')) as Modalidade[];
  return raw.filter((m) => m.statusAtivo !== false).sort((a, b) => a.id - b.id);
}

function datePart(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 10) return null;
  return value.slice(0, 10);
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function rec(obj: unknown): Record<string, unknown> {
  return obj && typeof obj === 'object' ? (obj as Record<string, unknown>) : {};
}

function toTender(item: unknown, collectedAt: string, isoDate: string): TenderRow | null {
  const r = rec(item);
  const id = text(r.numeroControlePNCP);
  if (!id) return null;
  const orgao = rec(r.orgaoEntidade);
  const unidade = rec(r.unidadeOrgao);
  const orgaoCnpj = text(orgao.cnpj)?.replace(/\D/g, '') ?? null;
  const ano = num(r.anoCompra);
  const sequencial = num(r.sequencialCompra);
  const pncpUrl =
    orgaoCnpj && ano && sequencial
      ? `https://pncp.gov.br/app/editais/${orgaoCnpj}/${ano}/${sequencial}`
      : null;
  return {
    numero_controle_pncp: id,
    source: SOURCE,
    modalidade_id: num(r.modalidadeId),
    modalidade_nome: text(r.modalidadeNome),
    objeto: text(r.objetoCompra),
    valor_estimado: num(r.valorTotalEstimado),
    uf: text(unidade.ufSigla),
    municipio: text(unidade.municipioNome),
    orgao_nome: text(orgao.razaoSocial) ?? text(unidade.nomeUnidade),
    orgao_cnpj: orgaoCnpj,
    data_encerramento_proposta: text(r.dataEncerramentoProposta),
    published_date: datePart(r.dataPublicacaoPncp) ?? isoDate,
    ano,
    sequencial,
    pncp_url: pncpUrl,
    situacao: text(r.situacaoCompraNome),
    collected_at: collectedAt,
  };
}

function cachePath(compactDate: string, modalidadeId: number, page: number): string {
  return path.join(
    CACHE,
    'pncp',
    compactDate,
    `mod-${modalidadeId}`,
    `page-${page}.json`,
  );
}

async function loadPage(
  compactDate: string,
  modalidadeId: number,
  page: number,
): Promise<{ status: number; body: PublicacaoPage; fromCache: boolean }> {
  const file = cachePath(compactDate, modalidadeId, page);
  if (fs.existsSync(file)) {
    const body = JSON.parse(fs.readFileSync(file, 'utf8')) as PublicacaoPage;
    return { status: 200, body, fromCache: true };
  }
  const url =
    `${BASE}?dataInicial=${compactDate}&dataFinal=${compactDate}` +
    `&codigoModalidadeContratacao=${modalidadeId}&pagina=${page}&tamanhoPagina=${PAGE_SIZE}`;
  const { status, json } = await getJson(url);
  let body = (json ?? {}) as PublicacaoPage;
  if (status === 204 || (status === 200 && (body.empty || Number(body.totalRegistros ?? -1) === 0))) {
    body = { data: [], totalRegistros: 0, totalPaginas: 0, empty: true };
  }
  if (status === 200 || status === 204) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body));
    return { status: 200, body, fromCache: false };
  }
  return { status, body, fromCache: false };
}

function printTable(dataRef: string, isoDate: string): void {
  const rows = listStats(dataRef);
  console.log('\nProva do coletor — ' + isoDate);
  console.log(
    'mod'.padStart(4),
    'modalidade'.padEnd(42),
    'api'.padStart(6),
    'banco'.padStart(6),
    'ok',
  );
  let apiSum = 0;
  let dbSum = 0;
  let mismatches = 0;
  for (const r of rows) {
    const ok = r.total_registros_api === r.stored_count;
    if (!ok) mismatches++;
    apiSum += r.total_registros_api;
    dbSum += r.stored_count;
    console.log(
      String(r.modalidade_id).padStart(4),
      (r.modalidade_nome ?? '').slice(0, 42).padEnd(42),
      String(r.total_registros_api).padStart(6),
      String(r.stored_count).padStart(6),
      ok ? 'sim' : 'NÃO',
    );
  }
  console.log(
    ''.padStart(4),
    'TOTAL'.padEnd(42),
    String(apiSum).padStart(6),
    String(dbSum).padStart(6),
    mismatches === 0 ? 'sim' : `${mismatches} divergências`,
  );
}

async function collectDate(inputDate: string): Promise<void> {
  const { compact, isoDate } = yyyymmdd(inputDate);
  const modalidades = loadModalidades();
  openDb();
  const collectedAt = new Date().toISOString();
  const before = countAll();
  console.log(`Coletando PNCP ${isoDate} em ${modalidades.length} modalidades. Linhas já no banco: ${before}`);

  for (const mod of modalidades) {
    let page = 1;
    let totalPages = 1;
    let totalApi = 0;
    let fetched = 0;
    let cacheHits = 0;

    while (page <= totalPages) {
      const { status, body, fromCache } = await loadPage(compact, mod.id, page);
      if (fromCache) cacheHits++;
      else fetched++;

      if (status !== 200) {
        const msg = body.message ?? `HTTP ${status}`;
        if (page === 1) {
          console.log(`  modalidade ${mod.id} ${mod.nome}: ${msg} — tratando como 0 registros`);
          totalApi = 0;
          totalPages = 0;
          break;
        }
        throw new Error(`modalidade ${mod.id} página ${page}: ${msg}`);
      }

      const records = Array.isArray(body.data) ? body.data : [];
      if (page === 1) {
        totalApi = Number(body.totalRegistros ?? records.length);
        totalPages = Math.max(1, Number(body.totalPaginas ?? 1));
        if (body.empty || totalApi === 0) {
          totalApi = 0;
          totalPages = 0;
        }
      }
      const d = openDb();
      d.exec('BEGIN');
      try {
        for (const item of records) {
          const row = toTender(item, collectedAt, isoDate);
          if (row) upsertTender(row);
        }
        d.exec('COMMIT');
      } catch (e) {
        d.exec('ROLLBACK');
        throw e;
      }
      if (page === 1 || page === totalPages || page % 10 === 0) {
        process.stdout.write(
          `\r  ${mod.id} ${mod.nome}: página ${page}/${totalPages || 1} (api=${totalApi})   `,
        );
      }
      page++;
    }

    const stored = countTenders(mod.id, isoDate);
    saveStats({
      data_ref: compact,
      modalidade_id: mod.id,
      modalidade_nome: mod.nome,
      total_registros_api: totalApi,
      stored_count: stored,
      pages: totalPages,
      collected_at: collectedAt,
    });
    const ok = stored === totalApi ? 'ok' : 'DIVERGE';
    console.log(
      `\r  ${mod.id} ${mod.nome}: api=${totalApi} banco=${stored} ${ok} (baixas=${fetched}, cache=${cacheHits})      `,
    );
  }

  const after = countAll();
  printTable(compact, isoDate);
  console.log(`Linhas no banco: ${before} → ${after} (novas ou regravadas no total do arquivo: ${after - before} a mais)`);
}

const arg = process.argv[2] ?? '2026-11-13';
collectDate(arg)
  .then(() => (process.argv.includes('--no-items') ? undefined : collectItems(yyyymmdd(arg).isoDate)))
  .catch((err) => {
  console.error(err);
  process.exit(1);
});
