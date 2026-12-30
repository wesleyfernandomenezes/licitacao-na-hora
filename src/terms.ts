import fs from 'node:fs';
import { CNAE_PATH, OVERRIDES_PATH, TERMS_PATH } from './paths.ts';

export type CnaeEntry = {
  id: string;
  fmt: string;
  descricao: string;
  classe_id: string;
  classe: string;
  grupo: string;
  divisao_id: string;
  divisao: string;
  secao_id: string;
  secao: string;
};

export type CnaeTerms = {
  id: string;
  fmt: string;
  descricao: string;
  terms: string[];
};

const STOP = new Set(`
  a o as os de da do das dos e em no na nos nas para com por ou um uma uns umas
  ao aos ate ate que como seu sua seus suas nao sem sob pelo pela pelos pelas
  entre sobre ate etc outros outras outro outra qualquer quaisquer inclusive
  exclusive exceto relacionados relacionada relacionado respectivas respectivo
  respectivos especificados especificado especificadas especificada anteriormente
  nela nele neles nelas bem como ainda tambem atividade atividades
  respectivo semelhantemente iguais igual tais tal perante mediante atraves
  destina destinado destinada destinados destinadas uso fim fins geral gerais
  especial especiais similar similares diverso diversos diversa diversas
  naoespecificados
`.trim().split(/\s+/));

const GENERIC_UNI = new Set(`
  comercio comercial varejista varejo atacadista atacado servico servicos
  producao producoes fabricacao fabricacoes prestacao prestacoes produto
  produtos artigo artigos material materiais empresa empresas setor area
  ramo administracao publica municipal estadual federal nacional outros
  outras unidade unidades sistema sistemas suporte apoio gestao consultoria
  manutencao instalacao instalacoes reforma reformas obra obras servico
  processamento tratamento fornecimento aquisicao contratacao
  desenvolvimento programa programas computador encomenda tecnologia
  informacao informacoes consultoria projeto projetos tecnico tecnicos
  internacional intermunicipal interestadual municipal atendimento
`.trim().split(/\s+/));
// "obra"/"obras" are generic alone; kept as phrases in overrides (obra civil).
// "sistema" alone is too broad for IT. "instalacao"/"reforma"/"manutencao" too.

const BOILERPLATE = [
  /nao especificad[oa]s? anteriormente/g,
  /nao especificad[oa]s? em outras categorias/g,
];

export function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '');
}

// Mesmo objeto é normalizado várias vezes por consulta (papel, núcleo, filtros): guarda o resultado.
const normCache = new Map<string, string>();
export function normalize(s: string): string {
  let hit = normCache.get(s);
  if (hit === undefined) {
    if (normCache.size > 200_000) normCache.clear();
    hit = normalizeRaw(s);
    normCache.set(s, hit);
  }
  return hit;
}

function normalizeRaw(s: string): string {
  let t = stripAccents(s).toLowerCase();
  for (const re of BOILERPLATE) t = t.replace(re, ' ');
  t = t.replace(/&/g, ' e ');
  t = t.replace(/[^a-z0-9]+/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

export function stem(word: string): string {
  let w = word;
  // materiais, instrumentais, hospitais: só tirar o -s deixava "materiai".
  if (w.length >= 7 && w.endsWith('ais') && w !== 'demais' && w !== 'jamais') {
    return w.slice(0, -3) + 'al';
  }
  const rules: [RegExp, string][] = [
    [/coes$/, 'cao'],
    [/aes$/, 'ao'],
    [/mente$/, ''],
    [/idades$/, 'idad'],
    [/idade$/, 'idad'],
    [/adoras$/, 'ador'],
    [/adores$/, 'ador'],
    [/adora$/, 'ador'],
    [/amentos$/, 'ament'],
    [/amento$/, 'ament'],
    [/eiras$/, 'eir'],
    [/eiros$/, 'eir'],
    [/eira$/, 'eir'],
    [/eiro$/, 'eir'],
    [/icas$/, 'ic'],
    [/icos$/, 'ic'],
    [/ica$/, 'ic'],
    [/ico$/, 'ic'],
  ];
  for (const [re, to] of rules) {
    if (re.test(w) && w.replace(re, to).length >= 4) {
      w = w.replace(re, to);
      break;
    }
  }
  if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  return w;
}

export function contentTokens(text: string): string[] {
  return normalize(text).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
}

function phrasesFrom(description: string): string[] {
  const toks = contentTokens(description);
  const out: string[] = [];
  for (let n = 3; n >= 2; n--) {
    for (let i = 0; i + n <= toks.length; i++) {
      out.push(toks.slice(i, i + n).join(' '));
    }
  }
  for (const w of toks) {
    if (w.length >= 5 && !GENERIC_UNI.has(w) && !GENERIC_UNI.has(stem(w))) {
      out.push(w);
    }
  }
  return out;
}

function unique(xs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    const k = x.trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

type Overrides = { byPrefix?: Record<string, string[]> };

/** "instituições não financeiras" não pode gerar o termo "instituições financeiras": tira o "não" e a palavra negada. */
export function dropNegated(desc: string): string {
  return stripAccents(desc)
    .replace(/\bnao especificad/gi, 'naoespecificad')
    .replace(/\bnao[- ]+[a-z]+/gi, ' ')
    .replace(/\bexceto\b[^,;]*/gi, ' ')
    .replace(/naoespecificad/g, 'nao especificad');
}

export function buildTerms(): CnaeTerms[] {
  const cnaes = JSON.parse(fs.readFileSync(CNAE_PATH, 'utf8')) as CnaeEntry[];
  const overrides = JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf8')) as Overrides;
  const byPrefix = overrides.byPrefix ?? {};
  const result: CnaeTerms[] = [];
  for (const c of cnaes) {
    const fromDesc = [
      ...phrasesFrom(dropNegated(c.descricao)),
      // Classe com várias subclasses: só frases. "Comércio varejista de livros, jornais, revistas e papelaria"
      // não pode dar "livros" a quem só vende papelaria.
      ...phrasesFrom(dropNegated(c.classe)).filter((ph) => ph.includes(' ') || normalize(c.classe) === normalize(c.descricao)),
    ];
    // grupo/divisão só entram como frases (mais específicas); unigramas desses níveis são genéricos demais
    for (const phrase of [...phrasesFrom(c.grupo), ...phrasesFrom(c.divisao)]) {
      if (phrase.includes(' ')) fromDesc.push(phrase);
    }
    const extra: string[] = [];
    for (const key of [c.id, c.classe_id, c.divisao_id]) {
      if (key && byPrefix[key]) extra.push(...byPrefix[key].map((t) => contentTokens(t).join(' ')).filter(Boolean));
    }
    result.push({
      id: c.id,
      fmt: c.fmt,
      descricao: c.descricao,
      terms: unique(fromDesc),
      // overrides applied after IDF so termos manuais não são descartados
      // (stashed below)
    } as CnaeTerms);
    const row = result[result.length - 1] as CnaeTerms & { _extra?: string[]; _heading?: Set<string> };
    row._extra = unique(extra);
    // Tokens da divisão = enunciado da rubrica (o grupo às vezes coincide com a subclasse).
    row._heading = new Set(contentTokens(c.divisao).flatMap((w) => [w, stem(w)]));
  }

  const df = new Map<string, number>();
  for (const row of result) {
    for (const term of new Set(row.terms)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const maxDf = 10; // termo automático que aparece em 10+ subclasses é genérico demais
  const WEAK = new Set(
    'maquinas equipamentos operador partes pecas aparelhos produtos material materiais comercio atacadista atacado especializado aluguel fabricacao'.split(
      ' ',
    ),
  );
  function isSpecific(term: string): boolean {
    const leftover = term.split(' ').filter((w) => !WEAK.has(w));
    if (leftover.length === 0) return false;
    if (leftover.length === 1 && ['construcao', 'aluguel', 'comercio', 'operador'].includes(leftover[0])) {
      return false;
    }
    return leftover.some((w) => w.length >= 5);
  }
  function notJustHeading(term: string, heading: Set<string>): boolean {
    const leftover = term.split(' ').filter((w) => !heading.has(w) && !heading.has(stem(w)));
    return leftover.length > 0;
  }
  for (const row of result) {
    const extra = (row as CnaeTerms & { _extra?: string[]; _heading?: Set<string> })._extra ?? [];
    const heading = (row as CnaeTerms & { _heading?: Set<string> })._heading ?? new Set<string>();
    delete (row as CnaeTerms & { _extra?: string[]; _heading?: Set<string> })._extra;
    delete (row as CnaeTerms & { _heading?: Set<string> })._heading;
    row.terms = unique([
      ...row.terms.filter(
        (term) => (df.get(term) ?? 0) < maxDf && isSpecific(term) && notJustHeading(term, heading),
      ),
      ...extra,
    ]).slice(0, 40);
  }
  return result;
}

export function saveTerms(terms = buildTerms()): CnaeTerms[] {
  fs.writeFileSync(TERMS_PATH, JSON.stringify(terms));
  return terms;
}

export function loadTerms(): CnaeTerms[] {
  if (!fs.existsSync(TERMS_PATH)) return saveTerms();
  return JSON.parse(fs.readFileSync(TERMS_PATH, 'utf8')) as CnaeTerms[];
}

type UnigramIndex = {
  edge: Set<string>;
  desc: Set<string>;
  afterDe: Set<string>;
  divs: Map<string, Set<string>>;
};

let unigramIndex: UnigramIndex | null = null;

function unigramKeys(word: string): string[] {
  const n = normalize(word);
  const s = stem(n);
  return n === s ? [n] : [n, s];
}

function loadUnigramIndex(): UnigramIndex {
  if (unigramIndex) return unigramIndex;
  const cnaes = JSON.parse(fs.readFileSync(CNAE_PATH, 'utf8')) as CnaeEntry[];
  const edge = new Set<string>();
  const desc = new Set<string>();
  const afterDe = new Set<string>();
  const divs = new Map<string, Set<string>>();
  const de = new Set(['de', 'do', 'da', 'dos', 'das']);
  for (const c of cnaes) {
    for (const field of [c.descricao, c.classe]) {
      const raw = normalize(field).split(' ').filter(Boolean);
      for (let i = 0; i < raw.length - 1; i++) {
        if (de.has(raw[i]) && raw[i + 1].length >= 3) {
          for (const key of unigramKeys(raw[i + 1])) afterDe.add(key);
        }
      }
      const toks = contentTokens(field);
      if (!toks.length) continue;
      for (const key of [...unigramKeys(toks[0]), ...unigramKeys(toks[toks.length - 1])]) edge.add(key);
      for (const tok of toks) {
        for (const key of unigramKeys(tok)) {
          desc.add(key);
          let set = divs.get(key);
          if (!set) {
            set = new Set();
            divs.set(key, set);
          }
          set.add(c.divisao_id);
        }
      }
    }
  }
  unigramIndex = { edge, desc, afterDe, divs };
  return unigramIndex;
}

/**
 * Unigrama que, na denominação CNAE, nunca é núcleo (1º ou último token de conteúdo)
 * e aparece em poucas divisões. Ex.: "múltiplos" e "carteira" em "Bancos múltiplos,
 * com carteira comercial". Palavra específica de ponta ("arroz"), nome de ação
 * ("licenciamento", "hospedagem") ou espalhada em 3+ divisões ("medicamentos")
 * continua podendo casar sozinha. Termo que só existe em override também casa sozinho.
 */
export function isBoundUnigram(term: string): boolean {
  if (!term || term.includes(' ')) return false;
  const idx = loadUnigramIndex();
  const keys = unigramKeys(term);
  if (!keys.some((k) => idx.desc.has(k))) return false;
  if (keys.some((k) => idx.edge.has(k))) return false;
  // Objeto de "de/do/da" na denominação ("cultivo de arroz", "criação de peixes").
  if (keys.some((k) => idx.afterDe.has(k))) return false;
  // Nome de ação/atividade: o miolo da denominação ainda nomeia o serviço.
  if (keys.some((k) => /(cao|mento|agem)$/.test(k))) return false;
  const divs = new Set<string>();
  for (const k of keys) for (const d of idx.divs.get(k) ?? []) divs.add(d);
  return divs.size > 0 && divs.size < 3;
}

if (import.meta.filename === process.argv[1]) {
  const terms = saveTerms();
  const withTerms = terms.filter((t) => t.terms.length > 0).length;
  console.log(`Termos CNAE gravados: ${terms.length} subclasses, ${withTerms} com pelo menos 1 termo → ${TERMS_PATH}`);
  const sample = terms.find((t) => t.id === '6201501') ?? terms[0];
  console.log('Exemplo', sample.id, sample.fmt, sample.terms.slice(0, 12));
}

/**
 * Texto de licitação antes de casar termos: "pré-hospitalar"/"médico-hospitalar" viram uma palavra só,
 * e trechos negados ("não perigosos", "exceto …", "não incluso") somem.
 */
export function prepareText(text: string): string {
  let t = stripAccents(text);
  // Cabeçalho do provedor do edital não é o objeto (senão "portais" casa com "Portal de Compras Públicas").
  t = t.replace(/\[?portal de compras publicas\]?/gi, ' ');
  t = t.replace(/\[?licitanet\]?/gi, ' ');
  return dropNegated(t.replace(/([A-Za-z])-([A-Za-z])/g, '$1$2').replace(/\bnaoespecificad/gi, 'nao especificad'));
}

