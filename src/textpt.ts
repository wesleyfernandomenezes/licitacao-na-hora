import { stem } from './terms.ts';

/** Formatação de texto em português para nomes, objetos e parâmetros de template. */

const UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
];

const ACRONYMS = new Set([
  ...UFS,
  'UBS', 'CRAS', 'CREAS', 'USP', 'UNESP', 'UNICAMP', 'UFRJ', 'UFMG', 'UFSC', 'UFRGS',
  'UFSCar', 'UNB', 'UTFPR', 'IFES', 'IFSP', 'FOUSP',
  'TI', 'TIC', 'PNCP', 'CNPJ', 'CPF', 'BRL', 'NCM', 'ERP', 'API', 'SAAS', 'SaaS',
  'SUS', 'INSS', 'FGTS', 'ICMS', 'ISS', 'PIS', 'COFINS', 'ST', 'CFTV', 'GNSS',
  'REP', 'SAMU', 'PM', 'PRF', 'PF', 'TCU', 'TCE', 'MPU', 'MPF', 'IBGE', 'IBAMA',
  'ANVISA', 'ANS', 'ANATEL', 'ANEEL', 'BNDES', 'CEF', 'BB', 'ME', 'EPP', 'MEI',
  'EIRELI', 'MRV', 'TOTVS', 'HIS', 'BNDES',
]);

const SMALL = new Set(['a', 'o', 'as', 'os', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas', 'para', 'por', 'com', 'ou', 'ao', 'aos']);

/** Acentos frequentes em nomes de empresas, órgãos e objetos (forma sem acento → acentuada). */
const ACCENTS: Record<string, string> = {
  participacoes: 'participações',
  participacao: 'participação',
  municipio: 'município',
  municipios: 'municípios',
  ribeirao: 'ribeirão',
  sao: 'são',
  jose: 'josé',
  josefa: 'josefa',
  conceicao: 'conceição',
  conceicao: 'conceição',
  comercio: 'comércio',
  construcao: 'construção',
  execucao: 'execução',
  licitacao: 'licitação',
  licenca: 'licença',
  gestao: 'gestão',
  informacao: 'informação',
  informacoes: 'informações',
  tecnologia: 'tecnologia',
  publica: 'pública',
  publicas: 'públicas',
  publico: 'público',
  publicos: 'públicos',
  orgao: 'órgão',
  orgaos: 'órgãos',
  predio: 'prédio',
  predios: 'prédios',
  edificio: 'edifício',
  edificios: 'edifícios',
  area: 'área',
  areas: 'áreas',
  codigo: 'código',
  servico: 'serviço',
  servicos: 'serviços',
  instalaçao: 'instalação',
  instalacao: 'instalação',
  instalacoes: 'instalações',
  manutencao: 'manutenção',
  atencao: 'atenção',
  educacao: 'educação',
  saude: 'saúde',
  basica: 'básica',
  basico: 'básico',
  constitucional: 'constitucional',
  infantil: 'infantil',
  fundacao: 'fundação',
  associacao: 'associação',
  federacao: 'federação',
  confederacao: 'confederação',
  administracao: 'administração',
  secretaria: 'secretaria',
  prefeitura: 'prefeitura',
  limpeza: 'limpeza',
  higiene: 'higiene',
  odontologico: 'odontológico',
  odontologicos: 'odontológicos',
  medico: 'médico',
  medicos: 'médicos',
  hospitalar: 'hospitalar',
  cirurgico: 'cirúrgico',
  cirurgicos: 'cirúrgicos',
  brasil: 'brasil',
  camara: 'câmara',
  pirenopolis: 'pirenópolis',
  promocao: 'promoção',
  assistencia: 'assistência',
  saude: 'saúde',
  helena: 'helena',
  colonia: 'colônia',
  unica: 'única',
  prestacao: 'prestação',
  locacao: 'locação',
  atualizacao: 'atualização',
  adequacao: 'adequação',
  orcamentarias: 'orçamentárias',
  orcamentaria: 'orçamentária',
  multiplo: 'múltiplo',
  multiplos: 'múltiplos',
  multipla: 'múltipla',
  multiplas: 'múltiplas',
};

const DE_HEAD = new Set(
  'cultivo fabricacao comercio construcao transporte servico locacao desenvolvimento preparacao criacao abate moagem fiacao tecelagem confeccao producao extracao'.split(
    ' ',
  ),
);



const SUFFIXES: Array<{ re: RegExp; to: string }> = [
  { re: /^s\.?\s*\/?\s*a\.?$/i, to: 'S.A.' },
  { re: /^ltda\.?$/i, to: 'Ltda.' },
  { re: /^eireli\.?$/i, to: 'Eireli' },
  { re: /^mei\.?$/i, to: 'MEI' },
  { re: /^s\.?a\.?s\.?$/i, to: 'S.A.S.' },
];

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function accentWord(word: string): string {
  const f = fold(word);
  return ACCENTS[f] ?? word;
}

function stripOuterPunct(tok: string): { pre: string; core: string; post: string } {
  if (SUFFIXES.some((s) => s.re.test(tok))) return { pre: '', core: tok, post: '' };
  const m = tok.match(/^([^\p{L}\p{N}]*)([\p{L}\p{N}]+(?:[.\/'’][\p{L}\p{N}]+)*)?([^\p{L}\p{N}]*)$/u);
  if (!m) return { pre: '', core: tok, post: '' };
  return { pre: m[1] ?? '', core: m[2] ?? '', post: m[3] ?? '' };
}

function applyAcronymOrWord(core: string, asTitle: boolean): string {
  if (!core) return core;
  const legal = SUFFIXES.find((s) => s.re.test(core));
  if (legal) return legal.to;
  const folded = fold(core);
  if (ACRONYMS.has(core.toUpperCase()) || ACRONYMS.has(folded.toUpperCase())) {
    const known = [...ACRONYMS].find((a) => a.toUpperCase() === core.toUpperCase() || fold(a) === folded);
    return known && /[a-z]/.test(known) ? known : core.toUpperCase();
  }
  const accented = accentWord(core.toLowerCase());
  if (!asTitle) return accented;
  return accented.charAt(0).toUpperCase() + accented.slice(1);
}

const PLACE_MARKERS = new Set(
  [
    'bairro', 'rua', 'avenida', 'av', 'praca', 'praça', 'travessa', 'alameda',
    'rodovia', 'estrada', 'loteamento', 'distrito', 'vila', 'comunidade',
    'conjunto', 'setor', 'quadra', 'bloco', 'residencial', 'parque', 'jardim',
    'recanto', 'povoado', 'regiao', 'região', 'zona', 'municipio', 'município',
    'cidade',
  ].map((w) => fold(w)),
);

const PLACE_LINKS = new Set(['de', 'da', 'do', 'das', 'dos']);

const VOWELS = /[aeiouy]/;

/** Texto em CAIXA ALTA: pouca ou nenhuma letra minúscula. */
export function isAllCaps(text: string): boolean {
  const letters = [...text].filter((c) => /\p{L}/u.test(c));
  if (letters.length < 4) return false;
  const lowers = letters.filter((c) => c !== c.toUpperCase());
  return lowers.length / letters.length <= 0.08;
}

function isUfPart(part: string): boolean {
  return UFS.includes(part.toUpperCase());
}

function isCodeToken(part: string): boolean {
  return /\p{L}/u.test(part) && /\d/.test(part);
}

function isAcronymToken(part: string): boolean {
  if (!part) return false;
  const upper = part.toUpperCase();
  const folded = fold(part);
  if (ACRONYMS.has(upper) || ACRONYMS.has(folded.toUpperCase()) || isUfPart(part)) return true;
  const letters = [...part].filter((c) => /\p{L}/u.test(c)).join('');
  return letters.length >= 2 && letters.length <= 5 && !VOWELS.test(fold(letters));
}

function isPlaceMarker(core: string): boolean {
  if (!core) return false;
  const f = fold(core);
  return PLACE_MARKERS.has(f) || PLACE_MARKERS.has(stem(f));
}

function isLink(core: string): boolean {
  return PLACE_LINKS.has(fold(core));
}

function isConnector(core: string): boolean {
  return SMALL.has(fold(core));
}

function splitUfCore(core: string): { city: string; sep: string; uf: string } | null {
  const m = core.match(/^(.*?)([\/–—-])([A-Za-zÁ-Úá-ú]{2})$/u);
  if (m && isUfPart(m[3])) return { city: m[1], sep: m[2], uf: m[3] };
  return null;
}

type CaseTok = { pre: string; core: string; post: string; raw: string };

/**
 * Exibe o objeto de forma legível.
 * Se o original já vem em caixa mista, preserva a escrita.
 * Se está em CAIXA ALTA: sentence case (primeira letra), acrônimos/UFs/códigos
 * preservados, e nomes próprios após marcadores de lugar.
 */
export function displayCase(text: string): string {
  const raw = text.replace(/\s+/g, ' ').trim();
  if (!raw) return raw;
  if (!isAllCaps(raw)) return raw;
  return sentenceCapsAndPlaces(raw);
}

/** @deprecated use displayCase; mantido como alias. */
export function sentenceCase(text: string): string {
  return displayCase(text);
}

function splitCoreParts(core: string): string[] {
  return core.split(/[\/]/);
}

function titleWord(part: string): string {
  const accented = accentWord(part.toLowerCase());
  if (!accented) return accented;
  return accented.charAt(0).toUpperCase() + accented.slice(1);
}

function lowerWord(part: string): string {
  return accentWord(part.toLowerCase());
}

function renderPart(part: string, mode: 'lower' | 'title' | 'first'): string {
  if (!part) return part;
  if (isCodeToken(part)) return part;
  if (!/\p{L}/u.test(part)) return part;
  if (isAcronymToken(part)) return applyAcronymOrWord(part, false);
  if (mode === 'lower') return lowerWord(part);
  return titleWord(part);
}

function nextCoreIndex(toks: CaseTok[], from: number): number {
  for (let j = from; j < toks.length; j++) if (toks[j].core) return j;
  return -1;
}

function markerIntroducesPlace(toks: CaseTok[], i: number): boolean {
  const j = nextCoreIndex(toks, i + 1);
  if (j < 0) return false;
  if (isLink(toks[j].core)) {
    const k = nextCoreIndex(toks, j + 1);
    return k >= 0 && !isConnector(toks[k].core);
  }
  if (isConnector(toks[j].core)) return false;
  return true;
}

function sentenceCapsAndPlaces(text: string): string {
  const toks: CaseTok[] = text.split(' ').map((raw) => {
    const { pre, core, post } = stripOuterPunct(raw);
    return { pre, core, post, raw };
  });
  const title = new Array<boolean>(toks.length).fill(false);

  for (let i = 0; i < toks.length; i++) {
    if (!toks[i].core || !splitUfCore(toks[i].core)) continue;
    title[i] = true;
    for (let j = i - 1; j >= 0; j--) {
      if (!toks[j].core) break;
      if (isConnector(toks[j].core) || isPlaceMarker(toks[j].core)) break;
      if (/[–—]/.test(toks[j].post) || /[–—]/.test(toks[j].raw)) break;
      title[j] = true;
      if (/[–—]/.test(toks[j].pre)) break;
    }
  }

  for (let i = 0; i < toks.length; i++) {
    if (!toks[i].core || !isPlaceMarker(toks[i].core) || !markerIntroducesPlace(toks, i)) continue;
    title[i] = true;
    for (let j = i + 1; j < toks.length; j++) {
      if (!toks[j].core) {
        if (/[–—.!?;:]/.test(toks[j].raw)) break;
        continue;
      }
      if (isLink(toks[j].core)) continue;
      if (isConnector(toks[j].core) || isPlaceMarker(toks[j].core)) break;
      title[j] = true;
      if (/[–—.!?;:]/.test(toks[j].post)) break;
    }
  }

  let startOfSentence = true;
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const { pre, core, post, raw } = toks[i];
    if (!core) {
      out.push(raw);
      continue;
    }
    const uf = splitUfCore(core);
    let body: string;
    if (uf) {
      const cityMode: 'lower' | 'title' | 'first' = title[i] || startOfSentence ? 'title' : 'lower';
      body = renderPart(uf.city, cityMode) + uf.sep + uf.uf.toUpperCase();
    } else {
      const mode: 'lower' | 'title' | 'first' = title[i] ? 'title' : startOfSentence ? 'first' : 'lower';
      body = splitCoreParts(core)
        .map((part, pi) => {
          if (isUfPart(part) && splitCoreParts(core).length > 1) return part.toUpperCase();
          const partFirst = startOfSentence && pi === 0;
          const partMode: 'lower' | 'title' | 'first' = title[i] ? 'title' : partFirst ? 'first' : 'lower';
          return renderPart(part, partMode);
        })
        .join('/');
    }
    out.push(pre + body + post);
    startOfSentence = /[.!?]$/.test(post);
  }
  return out.join(' ');
}

const TERM_STOP = new Set(
  'a o as os de da do das dos e em no na nos nas para com por ou um uma ao aos ate ate'.split(' '),
);

/**
 * Recupera um trecho curto e legível do objeto que corresponde ao termo,
 * ou reconstitui o termo com acentos e a preposição “de”.
 */
export function readablePhrase(term: string, source?: string): string {
  const span = source ? extractMatchSpan(source, term) : null;
  const raw = span ? displayCase(span) : displayCase(restoreTerm(term));
  return softenPhrase(balancePunct(raw));
}

/** Tira pontuação solta nas pontas e equilibra parênteses/colchetes do trecho. */
export function balancePunct(text: string): string {
  let t = text.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[\s"'“”‘’(\[{«]+/u, '').replace(/[\s"'“”‘’)\]}».,;:!?]+$/u, '');
  const opens = (t.match(/[(\[{]/g) ?? []).length;
  const closes = (t.match(/[)\]}]/g) ?? []).length;
  if (opens > closes) t = t.replace(/[(\[{]/g, '');
  if (closes > opens) t = t.replace(/[)\]}]/g, '');
  return t.replace(/\s+/g, ' ').trim();
}

function softenPhrase(text: string): string {
  const toks = text.split(' ');
  return toks
    .map((tok, i) => {
      const { pre, core, post } = stripOuterPunct(tok);
      if (!core) return tok;
      const folded = fold(core);
      const isAcro = ACRONYMS.has(core.toUpperCase()) || ACRONYMS.has(folded.toUpperCase());
      if (isAcro) return pre + applyAcronymOrWord(core, false) + post;
      if (i === 0) {
        const w = applyAcronymOrWord(core, true);
        return pre + w.charAt(0).toUpperCase() + w.slice(1) + post;
      }
      if (SMALL.has(folded)) return pre + folded + post;
      return pre + applyAcronymOrWord(core, false) + post;
    })
    .join(' ');
}

function restoreTerm(term: string): string {
  const toks = term
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => accentWord(w.toLowerCase()));
  if (toks.length === 2 && DE_HEAD.has(fold(toks[0]))) {
    return `${toks[0]} de ${toks[1]}`;
  }
  return toks.join(' ');
}

function extractMatchSpan(source: string, term: string): string | null {
  const q = term
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => stem(fold(w)))
    .filter((w) => w.length >= 3 && !TERM_STOP.has(w));
  if (!q.length) return null;
  const re = /\S+/g;
  const toks: Array<{ raw: string; fold: string; start: number; end: number; skip: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const core = m[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const f = stem(fold(core));
    toks.push({
      raw: m[0],
      fold: f,
      start: m.index,
      end: m.index + m[0].length,
      skip: !core || f.length < 3 || TERM_STOP.has(f),
    });
  }
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].skip || toks[i].fold !== q[0]) continue;
    let k = i;
    let ok = true;
    for (let qi = 1; qi < q.length; qi++) {
      let found = -1;
      let gaps = 0;
      const maxGap = q.length === 2 ? 1 : 0;
      for (let j = k + 1; j < toks.length; j++) {
        if (toks[j].skip) {
          gaps += 1;
          if (gaps > 3) break;
          continue;
        }
        if (toks[j].fold === q[qi]) {
          found = j;
          break;
        }
        gaps += 1;
        if (gaps > maxGap) break;
      }
      if (found < 0) {
        ok = false;
        break;
      }
      k = found;
    }
    if (!ok) continue;
    return balancePunct(source.slice(toks[i].start, toks[k].end));
  }
  return null;
}

/** Nome empresarial em caixa normal, com S.A./Ltda. legíveis e siglas conhecidas. */
/** Palavras comuns de até 4 letras em nomes de empresa: não são sigla mesmo em caixa alta. */
const PT_SHORT = new Set(`
casa lar sul rio bom boa mar sol luz paz rei ouro pao gas agua vida arte moda mais novo nova mega top mil sem
cia ilha vale foz sete dois tres um uma flor fe ze lua cor bar ar ferro aco lago alto alta bela belo real cana
leite gado soja frio fio som auto peca loja obra lixo agro sao sto sta via rede pet tudo zona eco bio net web
joao jose ana luiz luis rui ivo eva paulo dias lima melo reis leal cruz rosa leao neto filho alves rios
gomes porto norte leste oeste azul sete oito nove dez cem eixo arco base vila doce mel cafe cha sal pe
arroz pesca caca papel tela vidro barro tinta forte mix max one tec`.trim().split(/\s+/));

/** Sigla curta: nome todo em caixa alta, 2–4 letras, sem ser palavra comum do português. */
function shortAcronym(core: string, allCaps: boolean): boolean {
  if (!allCaps || !/^[A-Z]{2,4}$/.test(core)) return false;
  const f = fold(core);
  return !PT_SHORT.has(f) && !SMALL.has(f);
}

/** shortAcronyms: só para o nome da empresa; nomes de órgão têm muito topônimo curto (Mato, Ivaí, Acre). */
export function companyCase(text: string, opts: { shortAcronyms?: boolean } = {}): string {
  const raw = text.replace(/\s+/g, ' ').trim();
  if (!raw) return raw;
  const toks = raw.split(' ');
  const allCaps = !!opts.shortAcronyms && (isAllCaps(raw) || (/\p{L}/u.test(raw) && raw === raw.toUpperCase()));
  return toks
    .map((tok, i) => {
      const { pre, core, post } = stripOuterPunct(tok);
      if (!core) return tok;
      const legal = SUFFIXES.find((s) => s.re.test(core));
      if (legal) return pre + legal.to + post;
      const folded = fold(core);
      if (ACRONYMS.has(core.toUpperCase()) || ACRONYMS.has(folded.toUpperCase())) {
        const known = [...ACRONYMS].find((a) => a.toUpperCase() === core.toUpperCase() || fold(a) === folded);
        return pre + (known && /[a-z]/.test(known) ? known : core.toUpperCase()) + post;
      }
      if (i > 0 && SMALL.has(folded)) return pre + folded + post;
      if (shortAcronym(core, allCaps)) return pre + core + post;
      const accented = accentWord(core.toLowerCase());
      return pre + accented.charAt(0).toUpperCase() + accented.slice(1) + post;
    })
    .join(' ');
}

export function formatBrl(value: number | string | null | undefined): string {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n) || n === 0) return 'não informado';
  const [intRaw, fracRaw] = n.toFixed(2).split('.');
  const int = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${int},${fracRaw}`;
}

/** Corta no limite, no último espaço, e acrescenta reticências. */
export function truncateAtWord(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const budget = Math.max(1, max - 1);
  let cut = t.slice(0, budget);
  const sp = cut.lastIndexOf(' ');
  if (sp > 0) cut = cut.slice(0, sp);
  cut = cut.trimEnd();
  const parts = cut.split(' ');
  while (parts.length > 1 && SMALL.has(parts[parts.length - 1].toLowerCase())) parts.pop();
  return `${parts.join(' ')}…`;
}

/** Parâmetros da API não podem ter quebra de linha, tab nem 4+ espaços seguidos. */
export function sanitizeParam(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

export function openCountPhrase(n: number): string {
  if (n === 1) return '1 licitação aberta';
  return `${n} licitações abertas`;
}

export const NAMED_PARAM_RE = /^[a-z][a-z0-9_]*$/;
export const BODY_MAX = 1024;
export const FOOTER_MAX = 60;
export const HEADER_MAX = 60;
export const BUTTON_LABEL_MAX = 25;
export const BUTTON_URL_MAX = 2000;
export const EMOJI_SOFT_MAX = 10;

export type TemplateDef = {
  name: string;
  language: string;
  category?: string;
  parameter_format?: string;
  components: Array<{
    type: string;
    text?: string;
    example?: {
      body_text_named_params?: Array<{ param_name: string; example: string }>;
      header_text?: string[];
    };
    buttons?: Array<{ type: string; text: string; url: string }>;
  }>;
};

const PARAM_IN = /\{\{([a-z][a-z0-9_]*)\}\}/g;

export function placeholders(text: string): string[] {
  return [...text.matchAll(PARAM_IN)].map((m) => m[1]);
}

/** Valida o JSON do template contra as regras da Meta (corpo, parâmetros nomeados, emoji, limites). */
export function validateTemplate(tpl: TemplateDef): string[] {
  const errors: string[] = [];
  const body = tpl.components.find((c) => c.type === 'BODY' || c.type === 'body');
  if (!body?.text) {
    errors.push(`${tpl.name}: falta o componente BODY`);
    return errors;
  }
  const text = body.text;
  if (text.length > BODY_MAX) errors.push(`${tpl.name}: corpo com ${text.length} caracteres (máx. ${BODY_MAX})`);
  if (/^\s*\{\{/.test(text)) errors.push(`${tpl.name}: o corpo não pode começar com variável`);
  if (/\}\}\s*$/.test(text)) errors.push(`${tpl.name}: o corpo não pode terminar com variável`);
  if (/\n{3,}/.test(text)) errors.push(`${tpl.name}: no máximo uma linha em branco seguida (2 quebras)`);
  if (/ {4,}/.test(text) || /\t/.test(text)) errors.push(`${tpl.name}: tab ou 4+ espaços seguidos no corpo fixo`);
  if (/\}\}\{\{/.test(text)) errors.push(`${tpl.name}: variáveis consecutivas, sem texto no meio`);

  const names = placeholders(text);
  const seen = new Set<string>();
  for (const n of names) {
    if (!NAMED_PARAM_RE.test(n)) errors.push(`${tpl.name}: parâmetro inválido {{${n}}}`);
    if (seen.has(n)) errors.push(`${tpl.name}: parâmetro repetido {{${n}}}`);
    seen.add(n);
  }
  const examples = body.example?.body_text_named_params ?? [];
  const exNames = new Set(examples.map((e) => e.param_name));
  for (const n of names) {
    if (!exNames.has(n)) errors.push(`${tpl.name}: falta exemplo para {{${n}}}`);
  }
  for (const e of examples) {
    errors.push(...validateParamValue(`${tpl.name} exemplo ${e.param_name}`, e.example));
  }

  const fixedLen = text.replace(PARAM_IN, '').length;
  if (names.length && fixedLen < names.length * 8) {
    errors.push(`${tpl.name}: pouco texto fixo em relação às variáveis (risco de recusa da Meta)`);
  }

  const emoji = [...text.matchAll(/\p{Extended_Pictographic}/gu)].length;
  if (emoji > EMOJI_SOFT_MAX) errors.push(`${tpl.name}: ${emoji} emojis no corpo (a Meta pode recusar acima de ~10)`);

  const header = tpl.components.find((c) => c.type === 'HEADER' || c.type === 'header');
  if (header?.text) {
    if (header.text.length > HEADER_MAX) errors.push(`${tpl.name}: cabeçalho com mais de ${HEADER_MAX} caracteres`);
    if (/\p{Extended_Pictographic}/u.test(header.text) || /[*_~`]/.test(header.text) || /\n/.test(header.text)) {
      errors.push(`${tpl.name}: cabeçalho de texto não pode ter emoji, marcação nem quebra de linha`);
    }
  }

  const footer = tpl.components.find((c) => c.type === 'FOOTER' || c.type === 'footer');
  if (footer?.text) {
    if (footer.text.length > FOOTER_MAX) errors.push(`${tpl.name}: rodapé com mais de ${FOOTER_MAX} caracteres`);
    if (PARAM_IN.test(footer.text)) errors.push(`${tpl.name}: rodapé não admite variáveis`);
  }

  const buttons = tpl.components.find((c) => c.type === 'BUTTONS' || c.type === 'buttons')?.buttons ?? [];
  for (const b of buttons) {
    if (b.text.length > BUTTON_LABEL_MAX) errors.push(`${tpl.name}: rótulo de botão com mais de ${BUTTON_LABEL_MAX} caracteres`);
    if (b.url) {
      if (b.url.length > BUTTON_URL_MAX) errors.push(`${tpl.name}: URL do botão com mais de ${BUTTON_URL_MAX} caracteres`);
      const ph = placeholders(b.url);
      if (ph.length > 1) errors.push(`${tpl.name}: a URL do botão admite no máximo uma variável`);
      if (ph.length === 1 && !/\{\{[a-z][a-z0-9_]*\}\}$/.test(b.url) && !/\{\{1\}\}$/.test(b.url)) {
        errors.push(`${tpl.name}: a variável da URL deve ficar no final`);
      }
    }
  }

  const filled = text.replace(PARAM_IN, (_, n) => {
    const ex = examples.find((e) => e.param_name === n)?.example ?? '';
    return ex;
  });
  if (filled.length > BODY_MAX) {
    errors.push(`${tpl.name}: corpo preenchido com os exemplos tem ${filled.length} caracteres (máx. ${BODY_MAX})`);
  }
  return errors;
}

export function validateParamValue(label: string, value: string): string[] {
  const errors: string[] = [];
  if (/[\r\n\t]/.test(value)) errors.push(`${label}: parâmetro não pode ter quebra de linha nem tab`);
  if (/ {4,}/.test(value)) errors.push(`${label}: parâmetro não pode ter 4 ou mais espaços seguidos`);
  if (value.length > BODY_MAX) errors.push(`${label}: parâmetro com ${value.length} caracteres`);
  return errors;
}

export function fillTemplate(text: string, params: Record<string, string>): string {
  return text.replace(PARAM_IN, (_, n) => {
    if (!(n in params)) throw new Error(`Parâmetro ausente: {{${n}}}`);
    return params[n];
  });
}
