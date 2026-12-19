import { normalize } from './terms.ts';

/** Seção CNAE a partir da divisão (2 dígitos). */
export function secaoOf(divisao: string): string {
  const d = Number(divisao);
  if (d >= 1 && d <= 3) return 'A';
  if (d >= 5 && d <= 9) return 'B';
  if (d >= 10 && d <= 33) return 'C';
  if (d === 35) return 'D';
  if (d >= 36 && d <= 39) return 'E';
  if (d >= 41 && d <= 43) return 'F';
  if (d >= 45 && d <= 47) return 'G';
  if (d >= 49 && d <= 53) return 'H';
  if (d >= 55 && d <= 56) return 'I';
  if (d >= 58 && d <= 63) return 'J';
  if (d >= 64 && d <= 66) return 'K';
  if (d === 68) return 'L';
  if (d >= 69 && d <= 75) return 'M';
  if (d >= 77 && d <= 82) return 'N';
  if (d === 84) return 'O';
  if (d === 85) return 'P';
  if (d >= 86 && d <= 88) return 'Q';
  if (d >= 90 && d <= 93) return 'R';
  if (d >= 94 && d <= 96) return 'S';
  if (d === 97) return 'T';
  if (d === 99) return 'U';
  return '?';
}

export function divisaoOf(cnaeId: string): string {
  return cnaeId.replace(/\D/g, '').padStart(7, '0').slice(0, 2);
}

/** Grupos de divisões próximas (simétrico). Fora disso, só a mesma divisão permanece. */
const AFFINITY: string[][] = [
  ['41', '42', '43', '71'], // obras, infra e serviços de engenharia/arquitetura
  ['62', '63'],             // software, TI, dados e hospedagem
  ['20', '21'],             // químicos e fármacos
  ['10', '11'],             // alimentos e bebidas
  ['86', '87'],             // saúde e assistência social
];

export function affiliated(a: string, b: string): boolean {
  if (a === b) return true;
  return AFFINITY.some((g) => g.includes(a) && g.includes(b));
}

export function classeOf(cnaeId: string): string {
  return cnaeId.replace(/\D/g, '').padStart(7, '0').slice(0, 5);
}

function isMfgDiv(div: string): boolean {
  const n = Number(div);
  return n >= 10 && n <= 33;
}

function isTradeDiv(div: string): boolean {
  return div === '46' || div === '47';
}

/**
 * Famílias de produto: indústria (10–33) ↔ atacado (46) / varejo (47) da mesma linha.
 * Prefixos de divisão, classe ou subclasse, alinhados às denominações oficiais da CNAE.
 * Só liga indústria com comércio; não é exceção por empresa.
 */
const PRODUCT_FAMILIES: { id: string; label: string; prefixes: string[] }[] = [
  {
    id: 'alimentos',
    label: 'alimentos',
    prefixes: [
      '101', '102', '103', '104', '105', '10619', '10627', '10635', '10643', '10651', '10694',
      '107', '108', '109',
      '46311', '46320', '46338', '46346', '46371', '46397', '46915',
      '47113', '47121', '47211', '47229', '47245', '47296',
    ],
  },
  {
    id: 'alimentos_animais',
    label: 'alimentos para animais',
    prefixes: ['10660', '46231'],
  },
  {
    id: 'bebidas',
    label: 'bebidas',
    prefixes: ['11', '46354', '47237'],
  },
  {
    id: 'farmaceuticos',
    label: 'produtos farmacêuticos',
    prefixes: ['21', '46443', '47717'],
  },
  {
    id: 'medico_odontologico',
    label: 'materiais e equipamentos médico-odontológicos',
    prefixes: ['3250701', '3250702', '3250703', '3250704', '3250705', '3250706', '46451', '46648', '47733'],
  },
  {
    id: 'optica',
    label: 'artigos ópticos',
    prefixes: ['3250707', '3250709', '47741'],
  },
  {
    id: 'higiene_limpeza',
    label: 'higiene, cosméticos e limpeza',
    prefixes: ['20614', '20622', '20631', '20525', '46460', '4649408', '4649409', '47725'],
  },
  {
    id: 'agroquimicos',
    label: 'adubos e defensivos agrícolas',
    prefixes: ['20126', '20134', '20517', '46834'],
  },
  {
    id: 'quimicos',
    label: 'produtos químicos',
    prefixes: ['201', '202', '203', '204', '207', '209', '46842'],
  },
  {
    id: 'texteis',
    label: 'têxteis',
    prefixes: ['13', '46419', '47555'],
  },
  {
    id: 'vestuario',
    label: 'vestuário',
    prefixes: ['14', '46427', '47814'],
  },
  {
    id: 'calcados',
    label: 'calçados e artigos de viagem',
    prefixes: ['15', '46435', '47822'],
  },
  {
    id: 'papel',
    label: 'papel, papelão e papelaria',
    prefixes: ['17', '46478', '46869', '47610'],
  },
  {
    id: 'informatica',
    label: 'informática',
    prefixes: ['262', '46516', '47512'],
  },
  {
    id: 'eletronicos_telecom',
    label: 'eletrônicos e telecom',
    prefixes: ['261', '263', '264', '265', '46524', '47521'],
  },
  {
    id: 'eletrodomesticos',
    label: 'eletrodomésticos',
    prefixes: ['275', '4649401', '4649402', '47539'],
  },
  {
    id: 'moveis',
    label: 'móveis e colchoaria',
    prefixes: ['310', '4649404', '47547'],
  },
  {
    id: 'madeira',
    label: 'madeira e artefatos',
    prefixes: ['16', '46711'],
  },
  {
    id: 'material_construcao',
    label: 'materiais de construção',
    prefixes: ['23', '46745', '46796', '47431', '47440'],
  },
  {
    id: 'ferragens_metais',
    label: 'ferragens e produtos de metal',
    prefixes: ['24', '25', '46729', '46851'],
  },
  {
    id: 'material_eletrico',
    label: 'material elétrico',
    prefixes: ['271', '272', '273', '274', '46737', '47423'],
  },
  {
    id: 'tintas',
    label: 'tintas e materiais para pintura',
    prefixes: ['20711', '20720', '47415'],
  },
  {
    id: 'maquinas_agro',
    label: 'máquinas agropecuárias',
    prefixes: ['283', '46613'],
  },
  {
    id: 'maquinas_construcao',
    label: 'máquinas para construção',
    prefixes: ['285', '46621'],
  },
  {
    id: 'maquinas_industriais',
    label: 'máquinas e equipamentos industriais',
    prefixes: ['28', '46630'],
  },
];

function prefixesOf(cnaeId: string): string[] {
  const d = cnaeId.replace(/\D/g, '').padStart(7, '0');
  return [d, d.slice(0, 5), d.slice(0, 4), d.slice(0, 3), d.slice(0, 2)];
}

function familiesOf(cnaeId: string): { id: string; label: string }[] {
  const keys = prefixesOf(cnaeId);
  return PRODUCT_FAMILIES.filter((f) => f.prefixes.some((p) => keys.includes(p)));
}

/** Família compartilhada só quando um lado é indústria e o outro é comércio da mesma linha. */
export function sharedProductFamily(a: string, b: string): { id: string; label: string } | null {
  const da = divisaoOf(a);
  const db = divisaoOf(b);
  const mfgTrade = (isMfgDiv(da) && isTradeDiv(db)) || (isTradeDiv(da) && isMfgDiv(db));
  if (!mfgTrade) return null;
  const fb = new Set(familiesOf(b).map((x) => x.id));
  return familiesOf(a).find((f) => fb.has(f.id)) ?? null;
}

export type CnaeLink =
  | { kind: 'divisao'; reason: string }
  | { kind: 'afinidade'; reason: string }
  | { kind: 'familia'; reason: string };

/** Por que o secundário permanece: mesma divisão, mapa de divisões, ou família de produto. */
export function cnaeLink(secondaryId: string, mainId: string): CnaeLink | null {
  const ds = divisaoOf(secondaryId);
  const dm = divisaoOf(mainId);
  if (ds === dm) {
    return { kind: 'divisao', reason: `mesma divisão ${dm} da CNAE principal` };
  }
  if (affiliated(ds, dm)) {
    return {
      kind: 'afinidade',
      reason: `divisões ${ds} e ${dm} no mapa de afinidade (ramos próximos)`,
    };
  }
  const fam = sharedProductFamily(secondaryId, mainId);
  if (fam) {
    return {
      kind: 'familia',
      reason: `mesma família de produto (${fam.label}): indústria e comércio do mesmo bem`,
    };
  }
  return null;
}

export type Role = 'works' | 'goods' | 'services';

/** Papel típico da CNAE: obra, compra/indústria/comércio, ou serviço. */
export function cnaeRole(cnaeId: string): Role {
  const div = divisaoOf(cnaeId);
  const n = Number(div);
  if (['41', '42', '43', '71'].includes(div)) return 'works';
  if ((n >= 10 && n <= 33) || (n >= 45 && n <= 47)) return 'goods';
  return 'services';
}

export type ObjKind = 'works' | 'goods' | 'services' | 'unknown';

/**
 * Classifica o objeto do edital.
 * Software/licença conta como serviço (mesmo com "aquisição" ou "obras" no texto).
 * "Aquisição/fornecimento de materiais" conta como compra, mesmo se o material
 * se destina a uma obra.
 */
export function objectKind(text: string): ObjKind {
  const t = ` ${normalize(text)} `;
  const re = (p: string) => new RegExp(`\\b(?:${p})\\b`);

  if (
    re('software|saas|licenca de uso|licenca de software|sistema informatizado|aplicativo|desenvolvimento de sistemas|desenvolvimento de software|sistema de informacao|sistema de gestao').test(t)
  ) {
    return 'services';
  }

  // Refeição pronta é serviço de alimentação, mesmo quando o edital diz "aquisição".
  if (re('refeicoes|refeicao|marmitex|marmitas|coffee break|kit lanche|lanches|alimentacao preparada|alimentos preparados|alimentos prontos').test(t)) return 'services';

  // "Prestação de serviços de limpeza, com fornecimento de materiais" é serviço: vale o que aparece primeiro.
  const svc = t.search(/\bprestacao de servicos?\b/);
  const buy = t.search(/\b(aquisicao|adquirir|compra de|compras de|fornecimento de materia(l|is))\b/);
  if (svc >= 0 && (buy < 0 || svc < buy)) return 'services';

  if (
    re('aquisicao|adquirir|adquirida|adquiridos|compra de|compras de|fornecimento de materiais|fornecimento de material|fornecimento parcelado|insumos de|insumos basicos|materiais de construcao|material de construcao|materiais hidraulicos|materiais eletricos|materiais basicos|materiais de|material de|materiais e|material medico|material hospitalar|generos alimenticios|suprimentos de|registro de precos de materiais').test(t)
    || /fornecimento de [a-z]+ (e |, )?(materiais|material|insumos|medicamentos|medicamento)/.test(t)
  ) {
    return 'goods';
  }

  if (
    re('pavimentacao|terraplenagem|drenagem|empreitada|edificacao|reforma predial|reforma de|execucao de obra|execucao de obras|execucao de servicos de engenharia|servicos de engenharia|construcao de edificio|construcao de edificios|obra civil|obras publicas|construcao civil para execucao|execucao de servicos de').test(t)
    || /execucao.{0,50}\b(obra|obras|engenharia|pavimentacao)\b/.test(t)
  ) {
    return 'works';
  }

  if (re('prestacao de servicos|locacao de|manutencao corretiva|manutencao preventiva|consultoria|treinamento|implantacao de').test(t)) {
    return 'services';
  }

  return 'unknown';
}

/** Um CNAE só pontua objetos do mesmo papel, ou objeto ainda não classificado. */
export function compatible(cnae: Role, obj: ObjKind): boolean {
  if (obj === 'unknown') return true;
  if (cnae === obj) return true;
  // obra também cobre serviços de engenharia classificados como works acima
  return false;
}

/** Termos de obra/serviço, alinhados à divisão da CNAE (não um saco único). */
const WORK_TERMS_COMMON = [
  'execucao de obras',
  'empreitada',
  'obra civil',
];

const WORK_TERMS_BY_DIV: Record<string, string[]> = {
  '41': [
    'construcao de edificios',
    'construcao de edificio',
    'construcao de',
    'edificacao',
    'reforma predial',
    'reforma de',
    'incorporacao imobiliaria',
  ],
  '42': [
    'pavimentacao',
    'terraplenagem',
    'drenagem',
    'saneamento',
    'obra de infraestrutura',
    'construcao de',
  ],
  '43': [
    'instalacao eletrica',
    'instalacao hidraulica',
    'acabamento de obra',
    'reforma predial',
    'reforma de',
  ],
  '71': [
    'servicos de engenharia',
    'execucao de servicos de engenharia',
    'projeto de engenharia',
    'projetos de engenharia',
  ],
};

export function workTerms(divisao: string): string[] {
  return [...WORK_TERMS_COMMON, ...(WORK_TERMS_BY_DIV[divisao] ?? [])];
}
