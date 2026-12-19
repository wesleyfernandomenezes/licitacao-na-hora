import fs from 'node:fs';
import { openDb } from './db.ts';
import type { Alert } from './filter.ts';
import { CNAE_PATH } from './paths.ts';
import { cnaeRole, type Role } from './roles.ts';

/** Filtros do painel e do resumo do WhatsApp (a mesma regra nos dois). */
export type Filtros = { categorias: string[]; ufs: string[]; valorMin: number | null };

export const SEM_FILTRO: Filtros = { categorias: [], ufs: [], valorMin: null };

const ROLE_LABEL: Record<Role, string> = { works: 'Obras', goods: 'Bens', services: 'Serviços' };

let divisoes: Map<string, string> | null = null;
function divisaoNome(div: string): string {
  if (!divisoes) {
    divisoes = new Map();
    for (const s of JSON.parse(fs.readFileSync(CNAE_PATH, 'utf8')) as Array<{ divisao_id: string; divisao: string }>) {
      divisoes.set(s.divisao_id, s.divisao);
    }
  }
  const raw = (divisoes.get(div) ?? '').toLowerCase();
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** Categoria = papel do objeto (ou da CNAE, se o objeto for vago) + divisão da CNAE que gerou o aviso. */
export function categoriaOf(a: Alert): { key: string; label: string } {
  const cnae = a.reasons[0]?.cnae ?? '';
  const div = cnae.slice(0, 2);
  const role: Role = a.objectKind && a.objectKind !== 'unknown' ? a.objectKind : cnaeRole(cnae);
  return { key: `${role}-${div}`, label: `${ROLE_LABEL[role]} · Divisão ${div} — ${divisaoNome(div)}` };
}

export function aplicarFiltros(alerts: Alert[], f: Filtros): Alert[] {
  const cats = new Set(f.categorias);
  const ufs = new Set(f.ufs.map((u) => u.toUpperCase()));
  return alerts.filter((a) =>
    (!cats.size || cats.has(categoriaOf(a).key))
    && (!ufs.size || ufs.has((a.tender.uf ?? '').toUpperCase()))
    && (f.valorMin == null || (a.tender.valor_estimado ?? 0) >= f.valorMin));
}

export function temFiltro(f: Filtros): boolean {
  return f.categorias.length > 0 || f.ufs.length > 0 || f.valorMin != null;
}

export function lerPrefs(subscriberId: string): Filtros | null {
  const r = openDb().prepare(`SELECT categorias, ufs, valor_min FROM subscriber_prefs WHERE subscriber_id = ?`)
    .get(subscriberId) as { categorias: string; ufs: string; valor_min: number | null } | undefined;
  if (!r) return null;
  const split = (s: string) => s.split(',').filter(Boolean);
  return { categorias: split(r.categorias), ufs: split(r.ufs), valorMin: r.valor_min };
}

export function salvarPrefs(subscriberId: string, f: Filtros): void {
  openDb().prepare(`
    INSERT INTO subscriber_prefs (subscriber_id, categorias, ufs, valor_min, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (subscriber_id) DO UPDATE SET categorias = excluded.categorias, ufs = excluded.ufs,
      valor_min = excluded.valor_min, updated_at = excluded.updated_at`,
  ).run(subscriberId, f.categorias.join(','), f.ufs.join(','), f.valorMin, new Date().toISOString());
}

export function apagarPrefs(subscriberId: string): void {
  openDb().prepare(`DELETE FROM subscriber_prefs WHERE subscriber_id = ?`).run(subscriberId);
}

/** Preferências do assinante desse CNPJ (para o send). */
export function prefsDoCnpj(cnpj: string): Filtros | null {
  const rows = openDb().prepare(`SELECT id FROM subscribers WHERE cnpj = ? AND status IN ('teste','ativo') ORDER BY created_at`)
    .all(cnpj.replace(/\D/g, '')) as Array<{ id: string }>;
  for (const r of rows) {
    const p = lerPrefs(r.id);
    if (p) return p;
  }
  return null;
}

export function filtrosDaQuery(q: URLSearchParams): Filtros {
  const min = Number((q.get('min') ?? '').replace(/\./g, '').replace(',', '.'));
  return {
    categorias: q.getAll('cat').filter((c) => /^(works|goods|services)-\d{2}$/.test(c)),
    ufs: q.getAll('uf').filter((u) => /^[A-Za-z]{2}$/.test(u)).map((u) => u.toUpperCase()),
    valorMin: q.get('min') && Number.isFinite(min) && min > 0 ? min : null,
  };
}

export function safeHttpsUrl(u: string | null | undefined, fallback = 'https://pncp.gov.br/app/editais'): string {
  if (!u) return fallback;
  try {
    const parsed = new URL(u);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    /* ignore invalid url */
  }
  return fallback;
}

export function pncpLink(t: Alert['tender']): string {
  if (t.orgao_cnpj && t.ano && t.sequencial) {
    const cnpj = String(t.orgao_cnpj).replace(/\D/g, '');
    const ano = Number(t.ano);
    const seq = Number(t.sequencial);
    if (cnpj && Number.isInteger(ano) && Number.isInteger(seq)) {
      return `https://pncp.gov.br/app/editais/${cnpj}/${ano}/${seq}`;
    }
  }
  return safeHttpsUrl(t.pncp_url);
}

/** Dias corridos até o prazo, no calendário de America/Sao_Paulo. */
export function diasAte(prazoIso: string, hojeIso: string): number {
  const d = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((d(prazoIso) - d(hojeIso)) / 86_400_000);
}
