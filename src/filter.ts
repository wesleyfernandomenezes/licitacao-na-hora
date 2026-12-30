import fs from 'node:fs';
import path from 'node:path';
import { listOpenTenders, loadItems, openDb, saveItems, type TenderRow } from './db.ts';
import { getJson } from './http.ts';
import { CACHE } from './paths.ts';
import { contentTokens, familyKey, isAmbiguousUnigram, loadTerms, normalize, phraseTokens, prepareText, stem, stripAccents, type CnaeTerms } from './terms.ts';
import {
  cnaeLink,
  cnaeRole,
  compatible,
  divisaoOf,
  objectKind,
  secaoOf,
  workTerms,
  type ObjKind,
} from './roles.ts';

export type CompanyCnae = { codigo: number; descricao: string; principal: boolean };

export type Company = {
  cnpj: string;
  razao_social: string;
  nome_fantasia?: string;
  cnaes: CompanyCnae[];
};

export type Reason = {
  cnae: string;
  cnaeFmt: string;
  cnaeDescricao: string;
  term: string;
  field: 'objeto' | 'item';
  snippet: string;
  itemNumero?: number;
};

export type Alert = {
  tender: TenderRow;
  reasons: Reason[];
  score: number;
  objectKind?: ObjKind;
};

export type DroppedCnae = {
  codigo: string;
  descricao: string;
  reason: string;
};

function onlyDigits(s: string): string {
  return s.replace(/\D/g, '');
}

export function nowBrasilia(): string {
  return new Date()
    .toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' })
    .replace(' ', 'T');
}

function cacheRead(file: string): unknown | null {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function cacheWrite(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

export class LookupError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'LookupError';
    this.status = status;
  }
}

export async function lookupCnpj(cnpj: string): Promise<Company> {
  const id = onlyDigits(cnpj);
  const file = path.join(CACHE, 'brasilapi', 'cnpj', `${id}.json`);
  let raw = cacheRead(file) as Record<string, unknown> | null;
  if (!raw) {
    const { status, json } = await getJson(`https://brasilapi.com.br/api/cnpj/v1/${id}`);
    if (status !== 200) {
      throw new LookupError(status, `BrasilAPI CNPJ ${id}: HTTP ${status} ${JSON.stringify(json)}`);
    }
    raw = json as Record<string, unknown>;
    cacheWrite(file, raw);
  }
  const cnaes: CompanyCnae[] = [];
  if (raw.cnae_fiscal != null) {
    cnaes.push({
      codigo: Number(raw.cnae_fiscal),
      descricao: String(raw.cnae_fiscal_descricao ?? ''),
      principal: true,
    });
  }
  for (const s of (raw.cnaes_secundarios as Array<{ codigo: number; descricao: string }> | undefined) ?? []) {
    cnaes.push({ codigo: Number(s.codigo), descricao: s.descricao, principal: false });
  }
  return {
    cnpj: String(raw.cnpj ?? id),
    razao_social: String(raw.razao_social ?? ''),
    nome_fantasia: raw.nome_fantasia ? String(raw.nome_fantasia) : undefined,
    cnaes,
  };
}

export function padCnae(code: number): string {
  return String(code).replace(/\D/g, '').padStart(7, '0');
}

/**
 * Limiar de um alerta “forte”, o mesmo recorte do destaque diário.
 * termScore de um termo de 2 palavras e 10 caracteres na CNAE principal:
 * (2 * 20 + 10) * 8 = 400. Fica acima de qualquer acerto só de CNAE secundária
 * (~30–90) e de licenças prontas rebaixadas (×0,25, ~112), e no patamar dos
 * destaques do dia (440–996 neste conjunto).
 */
export const STRONG_ALERT_SCORE = (2 * 20 + 10) * 8;

/** Principal ou CNAE do mesmo papel, com pontuação no patamar do destaque. */
export function isStrongAlert(alert: Alert, company: Company): boolean {
  const principal = effectiveMain(company);
  if (!principal) return false;
  const pid = padCnae(principal.codigo);
  const role = cnaeRole(pid);
  const ok = alert.reasons.some((r) => r.cnae === pid || cnaeRole(r.cnae) === role);
  return ok && alert.score >= STRONG_ALERT_SCORE;
}

/** Núcleo do objeto: o que se compra/contrata, sem o complemento de finalidade (para/destinado a/visando). */
export function objectCore(text: string): string {
  // Preserva hífen para o prepareText juntar "pré-hospitalar"; só tira acento e pontuação.
  let t = stripAccents(text).toLowerCase().replace(/[^a-z0-9-]+/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/\bportal de compras publicas\b/g, ' ');
  t = t.replace(/\blicitanet\b/g, ' ');
  t = t.replace(/\bdestinad[oa]s?\s+(aos?|as|a)\b.*/, ' ');
  // "visando a execução de obra" é o objeto; "visando atender" é finalidade.
  t = t.replace(/\bvisando(\s+a)?\s+(atender|suprir|atendimento)\b.*/, ' ');
  t = t.replace(/\b(a fim de|com vistas a|para atender|para atendimento|em atendimento [aao]s?)\b.*/, ' ');
  // "Aquisição de X para Y": Y é destino; não cortar "registro/contratação para aquisição/prestação/execução".
  if (/\b(aquisicao|fornecimento|compra de|compras de)\b/.test(t)) {
    t = t.replace(/\bpara (?!(o |a |os |as )?(futur|eventual|aquisicao|fornecimento|prestacao|execucao|contratacao|locacao|implantacao|realizacao|desenvolvimento)).*/, ' ');
  }
  return t.replace(/\s+/g, ' ').trim();
}

/** Limpeza de fossa/esgoto não é o mesmo que limpeza em prédios e domicílios. */
function isSewerCleaning(text: string): boolean {
  const t = normalize(text);
  if (!/\blimpeza\b/.test(t)) return false;
  const sewer = /\b(fossas?|caixa[s]? de gordura|bocas? de lobo|esgotamento|esgoto|sumidouro|rede de esgoto)s?\b/;
  if (!sewer.test(t)) return false;
  const building = /\b(predios?|edificios?|dependencias|imoveis|areas comuns|escritorios|domicilios|instalacoes prediais)\b/;
  if (building.test(t)) return false;
  return /\blimpeza\b.{0,120}\b(fossas?|caixa[s]? de gordura|bocas? de lobo|esgotamento|esgoto|sumidouro|rede de esgoto)/.test(t)
    || /\b(fossas?|esgotamento|sumidouro).{0,40}\blimpeza\b/.test(t);
}

/** Núcleo é combustível (óleo diesel, gasolina…), não um gerador a diesel. */
function isFuelNucleus(core: string): boolean {
  const t = normalize(core);
  if (/\b(gerador|grupo gerador|motor)\b/.test(t)) return false;
  return /\b(oleo diesel|diesel s10|oleo s10|gasolina|etanol hidratado|oleo combustivel|combustiveis)\b/.test(t)
    || /\bcombustivel\b/.test(t);
}

/** Só derruba match que está só no complemento quando o núcleo tem papel claro e diferente do CNAE. */
function dropComplementMatch(core: string, text: string, cnaeId: string): boolean {
  if (isFuelNucleus(core)) return true;
  if (isSewerCleaning(text) || isSewerCleaning(core)) return true;
  const nk = objectKind(core);
  const ck = cnaeRole(cnaeId);
  if (nk === 'unknown') return false;
  if (nk === 'works' && ck !== 'works') return true;
  if (nk === 'services' && ck === 'goods') return true;
  if (nk === 'goods' && ck === 'services') return true;
  return false;
}

// Tokens + radicais por texto: bestReasons testa centenas de termos no mesmo texto.
const textCache = new Map<string, { toks: string[]; stems: string[] }>();
const termCache = new Map<string, { toks: string[]; stems: string[] }>();
function tokenize(text: string, prepare: boolean, phrases = false) {
  const cache = prepare ? textCache : termCache;
  const key = phrases ? `p:${text}` : text;
  let hit = cache.get(key);
  if (!hit) {
    if (cache.size > 100_000) cache.clear();
    const source = prepare ? prepareText(text) : text;
    const toks = phrases ? phraseTokens(source) : contentTokens(source);
    hit = { toks, stems: toks.map(stem) };
    cache.set(key, hit);
  }
  return hit;
}

/** Palavras sem sentido de ramo: só valem dentro de expressão composta. */
const EMPTY_UNI = new Set(
  'multiplo multiplos novo novos natural naturais profissional profissionais relacionado relacionada relacionados relacionadas'.split(' '),
);
const CONTEXT_BEFORE = new Set(
  'secretaria departamento fundo centro complexo parque predio destinado destinada destinados destinadas atender atendimento incluindo incluso inclusa inclusos inclusas'.split(' '),
);
const OBJECT_START = /^(aquisicao|aquisicoes|fornecimento|contratacao|prestacao|registro|compra|compras|locacao|servico|servicos|curso|cursos)$/;
const VEHICLE_HEAD = new Set('utilitario utilitarios veiculo veiculos automovel automoveis automotor automotores suv caminhonete caminhonetes onibus'.split(' '));
const ORGAN_AFTER = new Set('municipal municipio vereador vereadores'.split(' '));
const ACTIVITY_UNI = new Set('locacao aluguel comercio fabricacao prestacao'.split(' '));

let unigramOwners: Map<string, Set<string>> | null = null;
function ownersOf(stemKey: string): Set<string> {
  if (!unigramOwners) {
    unigramOwners = new Map();
    for (const row of loadTerms()) {
      for (const term of row.terms) {
        if (term.includes(' ')) continue;
        const key = stem(term);
        const set = unigramOwners.get(key) ?? new Set<string>();
        set.add(row.id);
        unigramOwners.set(key, set);
      }
    }
  }
  return unigramOwners.get(stemKey) ?? new Set();
}

function packVocab(pack: Pack): Set<string> {
  const vocab = new Set<string>();
  for (const term of pack.terms) {
    for (const tok of phraseTokens(term)) vocab.add(stem(tok));
  }
  for (const tok of phraseTokens(pack.meta.descricao)) vocab.add(stem(tok));
  return vocab;
}

/**
 * Unigrama ambíguo vale quando está no que se compra, inclusive em enumeração.
 * Não vale em órgão, local, destino, nem quando só qualifica veículo.
 * Palavra vazia continua exigindo expressão composta.
 * Se a palavra seguinte nomeia outro ramo, ou a locação é de outra coisa, não vale.
 */
function ambiguousAsObject(text: string, term: string, pack: Pack): boolean {
  const rawTerm = normalize(term);
  if (EMPTY_UNI.has(rawTerm) || EMPTY_UNI.has(stem(rawTerm))) return false;
  const want = familyKey(term);
  const core = objectCore(text);
  const source = core.split(' ').filter(Boolean).length >= 3 ? core : text;
  const words = normalize(prepareText(source)).split(' ').filter(Boolean);
  const content = phraseTokens(prepareText(source));
  const keys = words.map((w) => familyKey(w));
  let start = 0;
  const verbAt = words.findIndex((w) => OBJECT_START.test(w) || OBJECT_START.test(stem(w)));
  if (verbAt >= 0) start = verbAt;
  const adjective = /(ivo|iva|icos|icas|ico|ica)$/.test(stem(rawTerm)) || want === 'esport';
  const vocab = packVocab(pack);
  const desc = new Set(phraseTokens(pack.meta.descricao).map((w) => familyKey(w)));
  const activity = ACTIVITY_UNI.has(stem(rawTerm));
  for (let i = 0; i < words.length; i++) {
    if (keys[i] !== want) continue;
    if (i < start) continue;
    const before = words.slice(Math.max(0, i - 6), i);
    if (before.some((w) => CONTEXT_BEFORE.has(w))) continue;
    if (/\bcom fornecimento\b/.test(before.join(' '))) continue;
    const next = words[i + 1] ?? '';
    if (ORGAN_AFTER.has(next)) continue;
    const after = words.slice(i + 1, i + 4);
    if (after.some((w) => w === 'incluso' || w === 'inclusa' || w === 'incluindo')) continue;
    if (adjective && i > 0 && VEHICLE_HEAD.has(stem(words[i - 1]))) continue;
    const at = content.findIndex((w) => familyKey(w) === want);
    const follower = at >= 0 ? content[at + 1] : undefined;
    const followerStem = follower ? stem(follower) : '';
    const modifier = follower ? /(al|ar|ico|ica|oso|osa|ivo|iva|ario|aria|or|ora|es|is)$/.test(follower) || /(al|ar|ic|os|iv|ari)$/.test(followerStem) : false;
    if (followerStem && !vocab.has(followerStem)) {
      const alt = followerStem.endsWith('a') ? `${followerStem.slice(0, -1)}o` : followerStem;
      const foreign = modifier && [followerStem, alt].some((key) => [...ownersOf(key)].some((id) => id !== pack.meta.id));
      if (foreign) continue;
      if (activity) continue;
    }
    if (activity && followerStem && !vocab.has(followerStem)) continue;
    if (activity && !followerStem && !desc.has(want)) continue;
    if (!desc.has(want) && !activity && followerStem && !vocab.has(followerStem)) {
      const companion = content.some((w) => vocab.has(stem(w)) && familyKey(w) !== want);
      if (!companion) continue;
    }
    return true;
  }
  return false;
}

function matchTerm(text: string, term: string): string | null {
  const phrase = term.includes(' ');
  const { toks: textToks, stems: tStem } = tokenize(text, true, phrase);
  const { toks: termToks, stems: qStem } = tokenize(term, false, phrase);
  if (!termToks.length || !textToks.length) return null;
  const tKeys = qStem.length === 1 ? tStem.map((s, i) => familyKey(textToks[i] ?? s)) : tStem;
  const qKeys = qStem.length === 1 ? [familyKey(termToks[0] ?? qStem[0])] : qStem;
  const maxGap = qKeys.length === 2 ? 1 : 0;
  for (let i = 0; i < tKeys.length; i++) {
    if (tKeys[i] !== qKeys[0]) continue;
    let k = i;
    let ok = true;
    for (let q = 1; q < qStem.length; q++) {
      let found = -1;
      const until = Math.min(tStem.length, k + 1 + maxGap + 1);
      for (let j = k + 1; j < until; j++) {
        if (tStem[j] === qStem[q]) { found = j; break; }
      }
      if (found < 0) { ok = false; break; }
      k = found;
    }
    if (!ok) continue;
    const start = Math.max(0, i - 8);
    const end = Math.min(textToks.length, k + 9);
    return textToks.slice(start, end).join(' ');
  }
  return null;
}

const ADJ_PRINCIPAL_ONLY = process.env.ADJ_RULE !== 'off';

function isCeremonyObject(text: string): boolean {
  const t = normalize(text);
  if (/\b(cerimonia|solenidade|homenagem)\b/.test(t)) return true;
  // Buffet de confraternização é festa (comida + evento); jantar que só cita confraternização continua no ramo.
  return /\bbuffet\b/.test(t) && /\bconfraternizacao\b/.test(t);
}


type Pack = { meta: CnaeTerms; terms: string[]; principal?: boolean };

function termScore(term: string, principal = false): number {
  const n = term.split(' ').length;
  return (n * 20 + term.length) * (principal ? 8 : 1);
}

function bestReasons(
  text: string,
  field: Reason['field'],
  packs: Pack[],
  itemNumero?: number,
  strongOnly = false,
): Reason[] {
  const found: (Reason & { _score: number })[] = [];
  const core = objectCore(text);
  const source = core.split(' ').filter(Boolean).length >= 3 ? core : text;
  const sewer = isSewerCleaning(text);
  for (const pack of packs) {
    const packHits: (Reason & { _score: number })[] = [];
    for (const term of pack.terms) {
      let snippet = matchTerm(source, term);
      if (!snippet) {
        const inFull = matchTerm(text, term);
        if (!inFull || dropComplementMatch(core, text, pack.meta.id)) continue;
        snippet = inFull;
      }
      if (sewer) continue;
      const adjectiveOnly = ADJ_PRINCIPAL_ONLY && !term.includes(' ') && /(ar|ares|ico|ica|icos|icas)$/.test(term);
      const secondaryLoose = strongOnly && !term.includes(' ') && !pack.principal;
      if (secondaryLoose || adjectiveOnly) continue;
      packHits.push({
        cnae: pack.meta.id,
        cnaeFmt: pack.meta.fmt,
        cnaeDescricao: pack.meta.descricao,
        term,
        field,
        snippet,
        itemNumero,
        _score: termScore(term, pack.principal),
      });
    }
    // Palavra ambígua só entra se for o objeto do edital, não contexto de órgão ou local.
    for (const hit of packHits) {
      if (isAmbiguousUnigram(hit.term, pack.meta.id) && !hit.term.includes(' ') && !ambiguousAsObject(text, hit.term, pack)) {
        continue;
      }
      found.push(hit);
    }
  }
  found.sort((a, b) => b._score - a._score);
  const uniq: (Reason & { _score: number })[] = [];
  for (const r of found) {
    if (uniq.some((u) => u.term.includes(r.term) || r.term.includes(u.term))) {
      continue;
    }
    uniq.push(r);
    if (uniq.length >= 2) break;
  }
  return uniq;
}

function alertScore(reasons: Reason[]): number {
  if (!reasons.length) return 0;
  return Math.max(...reasons.map((r) => termScore(r.term)));
}

type Item = { numeroItem?: number; descricao?: string; ncmNbsDescricao?: string };

/** Itens do banco; se faltarem, busca na API (com cache em disco) e grava no banco. */
export async function fetchItems(t: TenderRow): Promise<Item[]> {
  const stored = loadItems(t.numero_controle_pncp);
  if (stored) return stored;
  const items = await fetchItemsApi(t);
  if (items) saveItems(t.numero_controle_pncp, items);
  return items ?? [];
}

/** null = falha da API (não marca como buscado). */
async function fetchItemsApi(t: TenderRow): Promise<Item[] | null> {
  if (!t.orgao_cnpj || !t.ano || !t.sequencial) return [];
  const file = path.join(CACHE, 'pncp', 'itens', t.orgao_cnpj, String(t.ano), `${t.sequencial}.json`);
  const cached = cacheRead(file);
  if (cached) return cached as Item[];
  const items: Item[] = [];
  for (let page = 1; page <= 20; page++) {
    const url =
      `https://pncp.gov.br/api/pncp/v1/orgaos/${t.orgao_cnpj}/compras/${t.ano}/${t.sequencial}/itens` +
      `?pagina=${page}&tamanhoPagina=50`;
    const { status, json } = await getJson(url);
    if (status === 404) break;
    if (status !== 200) return null;
    const batch = Array.isArray(json)
      ? json
      : Array.isArray((json as { data?: unknown[] })?.data)
        ? ((json as { data: unknown[] }).data)
        : [];
    if (!batch.length) break;
    items.push(...(batch as Item[]));
    if (batch.length < 50) break;
  }
  cacheWrite(file, items);
  return items;
}

/** Principal que vale para o filtro: a do cadastro, ou, se for holding (64.6), o secundário da divisão mais frequente. */
export function effectiveMain(company: Company): CompanyCnae | undefined {
  const principal = company.cnaes.find((c) => c.principal);
  if (!principal || !/^646/.test(padCnae(principal.codigo))) return principal;
  return holdingMain(company.cnaes.filter((c) => !c.principal));
}

function holdingMain(sec: CompanyCnae[]): CompanyCnae | undefined {
  const count = new Map<string, number>();
  for (const c of sec) count.set(divisaoOf(padCnae(c.codigo)), (count.get(divisaoOf(padCnae(c.codigo))) ?? 0) + 1);
  let best: CompanyCnae | undefined;
  for (const c of sec) if (!best || count.get(divisaoOf(padCnae(c.codigo)))! > count.get(divisaoOf(padCnae(best.codigo)))!) best = c;
  return best;
}

function selectCnaes(company: Company, all: CnaeTerms[]) {
  const byId = new Map(all.map((t) => [t.id, t]));
  const principal = company.cnaes.find((c) => c.principal);
  const effective = effectiveMain(company);
  // Holding ou sociedade de participação (64.6) não vende nada: a atividade real está nos secundários.
  // Vale como principal efetiva o 1º secundário da divisão mais frequente entre eles.
  const holding = !!principal && /^646/.test(padCnae(principal.codigo));
  const mainId = effective ? padCnae(effective.codigo) : '';
  const mainDiv = mainId ? divisaoOf(mainId) : '';
  const mainSec = mainDiv ? secaoOf(mainDiv) : '';
  const packs: Pack[] = [];
  const dropped: DroppedCnae[] = [];
  const admitted: DroppedCnae[] = [];

  for (const c of company.cnaes) {
    const id = padCnae(c.codigo);
    const meta = byId.get(id) ?? { id, fmt: id, descricao: c.descricao, terms: [] };
    const div = divisaoOf(id);
    const sec = secaoOf(div);
    if (holding && c.principal) {
      dropped.push({ codigo: id, descricao: c.descricao, reason: 'principal de holding/participação (64.6), sem atividade a licitar; valem os secundários' });
      continue;
    }
    const isMain = holding ? id === mainId : c.principal;
    if (!isMain) {
      const link = mainId ? cnaeLink(id, mainId) : null;
      if (!link) {
        dropped.push({
          codigo: id,
          descricao: c.descricao,
          reason:
            `divisão ${div} (seção ${sec}), distinta da divisão principal ${mainDiv} (seção ${mainSec}) e fora do mapa de afinidade ou família de produto`,
        });
        continue;
      }
      if (link.kind === 'familia') {
        admitted.push({ codigo: id, descricao: c.descricao, reason: link.reason });
      }
    }
    const extras = cnaeRole(id) === 'works' ? workTerms(div) : [];
    const terms = [...meta.terms];
    for (const e of extras) {
      if (!terms.includes(e)) terms.push(e);
    }
    if (!terms.length) continue;
    packs.push({ meta, terms, principal: isMain });
  }
  return { packs, dropped, admitted, mainDiv, mainSec };
}

function distinctiveStems(packs: Array<{ terms: string[] }>): Set<string> {
  const s = new Set<string>();
  for (const p of packs) {
    for (const term of p.terms) {
      if (!term.includes(' ') && term.length >= 6) s.add(stem(term));
    }
  }
  return s;
}

function packsForObject(packs: Pack[], obj: ObjKind): Pack[] {
  return packs.filter((p) => compatible(cnaeRole(p.meta.id), obj));
}

function serviceFit(text: string): number {
  const t = normalize(text);
  const strong =
    /desenvolvimento|customizacao|implantacao|plataforma|sistema de gestao|software de gestao|gestao publica|sob encomenda/.test(
      t,
    );
  // Compra de licença pronta (pacote/assinatura) não é o mesmo que desenvolver ou implantar sistema.
  const weak =
    /renovacao de licenca|licenca para software|licencas? d[oe] software|licencas? do software|contratacao de licencas|fornecimento.{0,80}licencas?|modalidade de assinatura|equipamentos de informatica|perifericos|impressora/.test(
      t,
    );
  if (weak && !strong) return 0.25;
  return 1;
}

function scoreReasons(reasons: Reason[], packs: Pack[], obj: ObjKind, objeto = ''): number {
  if (!reasons.length) return 0;
  const best = Math.max(
    ...reasons.map((r) =>
      termScore(r.term, packs.some((p) => p.principal && p.meta.id === r.cnae)),
    ),
  );
  // Obras no topo, à frente de compras de material, quando a empresa tem os dois papéis.
  const boost = obj === 'works' && reasons.some((r) => cnaeRole(r.cnae) === 'works') ? 1.5 : 1;
  const fit = obj === 'services' || reasons.some((r) => cnaeRole(r.cnae) === 'services')
    ? serviceFit(objeto)
    : 1;
  return best * boost * fit;
}

export async function filterCompany(
  cnpj: string,
  opts: { uf?: string; minValor?: number; itemBudget?: number; asOf?: string } = {},
): Promise<{
  company: Company;
  alerts: Alert[];
  openCount: number;
  dropped: DroppedCnae[];
  admitted: DroppedCnae[];
}> {
  openDb();
  const [company, terms] = await Promise.all([lookupCnpj(cnpj), Promise.resolve(loadTerms())]);
  const { packs, dropped, admitted } = selectCnaes(company, terms);
  const open = listOpenTenders({ nowIso: opts.asOf ?? nowBrasilia(), uf: opts.uf, minValor: opts.minValor });
  const alerts: Alert[] = [];
  const missed: TenderRow[] = [];

  for (const t of open) {
    // Contrato de cerimônia/solenidade junta comida, placas e som: o objeto inteiro não é do ramo.
    if (isCeremonyObject(t.objeto ?? '')) continue;
    const obj = objectKind(t.objeto ?? '');
    const reasons = t.objeto ? bestReasons(t.objeto, 'objeto', packsForObject(packs, obj), undefined, obj === 'unknown') : [];
    if (reasons.length) {
      alerts.push({
        tender: t,
        reasons,
        objectKind: obj,
        score: scoreReasons(reasons, packs, obj, t.objeto ?? ""),
      });
    } else {
      missed.push(t);
    }
  }

  const stems = distinctiveStems(packs);
  const budget = opts.itemBudget ?? 40;
  const candidates = missed.filter((t) => {
    if (!t.objeto) return false;
    const toks = normalize(t.objeto).split(' ').map(stem);
    return toks.some((w) => w.length >= 6 && stems.has(w));
  }).slice(0, budget);

  for (const t of candidates) {
    // Contrato de cerimônia/solenidade junta itens de tudo (comida, placas, som): item solto não define o ramo.
    if (isCeremonyObject(t.objeto ?? '')) continue;
    const items = await fetchItems(t);
    const itemReasons: Reason[] = [];
    let itemKind: ObjKind = 'unknown';
    for (const it of items) {
      const text = [it.descricao, it.ncmNbsDescricao].filter(Boolean).join(' ');
      if (!text) continue;
      itemKind = objectKind(text);
      itemReasons.push(...bestReasons(text, 'item', packsForObject(packs, itemKind), it.numeroItem, itemKind === 'unknown'));
    }
    if (itemReasons.length) {
      itemReasons.sort((a, b) => termScore(b.term) - termScore(a.term));
      const top = itemReasons.slice(0, 2);
      alerts.push({
        tender: t,
        reasons: top,
        objectKind: itemKind,
        score: scoreReasons(top, packs, itemKind, t.objeto ?? ""),
      });
    }
  }

  alerts.sort((a, b) => b.score - a.score);
  return { company, alerts: dedupe(alerts), openCount: open.length, dropped, admitted };
}

/**
 * A mesma compra publicada duas vezes: mesmo órgão (CNPJ), mesmo objeto (normalizado, 1ºs 200 caracteres)
 * e mesmo valor estimado. Fica a de maior score (a 1ª, pois a lista já vem ordenada).
 */
function dedupe(alerts: Alert[]): Alert[] {
  const seen = new Set<string>();
  return alerts.filter((a) => {
    const t = a.tender;
    const key = [t.orgao_cnpj ?? t.orgao_nome, normalize(t.objeto ?? '').slice(0, 200), t.valor_estimado ?? ''].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function brl(n: number | null): string {
  if (n == null) return '—';
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function printReport(
  company: Company,
  alerts: Alert[],
  openCount: number,
  dropped: DroppedCnae[],
  admitted: DroppedCnae[] = [],
  top = 5,
): void {
  const cnaeLines = company.cnaes.map((c) => {
    const id = padCnae(c.codigo);
    const tag = c.principal ? 'principal' : 'secundário';
    return `  - ${id} (${tag}) ${c.descricao}`;
  });
  console.log(`\nCNPJ: ${company.cnpj}`);
  console.log(`Empresa: ${company.razao_social}${company.nome_fantasia ? ' / ' + company.nome_fantasia : ''}`);
  console.log(`CNAEs:\n${cnaeLines.join('\n')}`);
  if (admitted.length) {
    console.log(`CNAEs secundários reincluídos por família de produto (${admitted.length}):`);
    for (const d of admitted) {
      console.log(`  - ${d.codigo} ${d.descricao} — ${d.reason}`);
    }
  }
  if (dropped.length) {
    console.log(`CNAEs secundários desconsiderados (${dropped.length}):`);
    for (const d of dropped) {
      console.log(`  - ${d.codigo} ${d.descricao} — ${d.reason}`);
    }
  } else {
    console.log('CNAEs secundários desconsiderados: nenhum');
  }
  console.log(`Licitações com prazo futuro consideradas: ${openCount}`);
  console.log(`Alertas: ${alerts.length}`);
  for (const [i, a] of alerts.slice(0, top).entries()) {
    const t = a.tender;
    console.log(`\n  ${i + 1}. ${t.numero_controle_pncp}  ${t.uf ?? '—'}  ${brl(t.valor_estimado)}`);
    console.log(`     ${t.modalidade_nome ?? ''} — ${t.orgao_nome ?? ''}`);
    console.log(`     Prazo: ${t.data_encerramento_proposta ?? '—'}  ${t.pncp_url ?? ''}`);
    console.log(`     Objeto: ${(t.objeto ?? '').slice(0, 240)}`);
    for (const r of a.reasons) {
      const where = r.field === 'item' ? `item ${r.itemNumero ?? ''}` : 'objeto';
      console.log(
        `     Motivo: CNAE ${r.cnaeFmt} «${r.cnaeDescricao}» — termo "${r.term}" em ${where}: «${r.snippet}»`,
      );
    }
  }
}

export const PROOF = [
  { cnpj: '08343492000120', label: 'construção' },
  { cnpj: '53113791000122', label: 'TI/software' },
  { cnpj: '82641325000118', label: 'material médico/hospitalar' },
  { cnpj: '61068276000104', label: 'higiene/limpeza' },
];

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--terms-only')) return;
  if (args.includes('--proof')) {
    for (const p of PROOF) {
      console.log(`\n======== ${p.label} ========`);
      const r = await filterCompany(p.cnpj);
      printReport(r.company, r.alerts, r.openCount, r.dropped, r.admitted);
    }
    return;
  }
  const cnpjIdx = args.indexOf('--cnpj');
  if (cnpjIdx < 0 || !args[cnpjIdx + 1]) {
    console.error('Uso: npm run filter -- --cnpj 53113791000122 [--uf SP] [--min 10000]\n       npm run filter -- --proof');
    process.exit(1);
  }
  const ufIdx = args.indexOf('--uf');
  const minIdx = args.indexOf('--min');
  const r = await filterCompany(args[cnpjIdx + 1], {
    uf: ufIdx >= 0 ? args[ufIdx + 1] : undefined,
    minValor: minIdx >= 0 ? Number(args[minIdx + 1]) : undefined,
  });
  printReport(r.company, r.alerts, r.openCount, r.dropped, r.admitted);
}

if (process.argv[1] && (process.argv[1].endsWith('filter.ts') || process.argv[1].endsWith('filter.js'))) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
