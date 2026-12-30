import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnh-filtro-test-'));
process.env.LNH_DB_PATH = path.join(tmpDir, 'filtro.sqlite');

const { openDb, closeDb, upsertTender } = await import('./db.ts');
const { filterCompany, palavraAmbigua } = await import('./filter.ts');
const { motivoAlerta } = await import('./beta-daily.ts');
const { readablePhrase } = await import('./textpt.ts');
const { CACHE } = await import('./paths.ts');

const BB = '00000000000191';
const ARROZ = '11111111000191';

function cacheCnpj(cnpj: string, body: Record<string, unknown>): void {
  const file = path.join(CACHE, 'brasilapi', 'cnpj', `${cnpj}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body));
}

function tender(id: string, objeto: string, municipio: string, uf: string) {
  return {
    numero_controle_pncp: id,
    source: 'pncp',
    modalidade_id: 6,
    modalidade_nome: 'Pregão - Eletrônico',
    objeto,
    valor_estimado: 100_000,
    uf,
    municipio,
    orgao_nome: municipio,
    orgao_cnpj: '00000000000000',
    data_encerramento_proposta: '2027-06-01T10:00:00',
    published_date: '2026-12-18',
    ano: 2026,
    sequencial: 1,
    pncp_url: null,
    situacao: 'Divulgada no PNCP',
    collected_at: '2026-12-18T06:00:00Z',
  };
}

/** Textos reais da base seed (PNCP) ou da API pública do PNCP. */
const REAL = {
  codevasf:
    'Serviços comuns de Engenharia, visando execução de pátios para múltiplos usos, com e sem cobertura, na área de atuação da 16.ª Superintendência Regional da Codevasf, no estado de minas gerais:',
  palhoca:
    'Contratação de empresa especializada na prestação de serviço de capina elétrica, com operador, por meio de comutação eletrônica de eletrodos múltiplos para eletrocussão de plantas daninhas (capina elétrica) nos locais designados no município de Palhoça. Empenho Global.',
  andradina:
    'CONTRATAÇÃO DE EMPRESA ESPECIALIZADA PARA CONSTRUÇÃO DE CENTRO DE MÚLTIPLO USO - MERCADÃO MUNICIPAL',
  barraBonita: 'Reforma e adequação do centro de múltiplo uso.',
  potirendaba:
    'o registro de preços para a prestação dos serviços de FORNECIMENTO E INSTALAÇÃO DE PLATAFORMA ELEVATÓRIA HIDRÁULICA PARA ACESSIBILIDADE, que será instalada no prédio do Centro Múltiplo Uso',
  mafra:
    'contratação de empresa especializada na implantação, locação, manutenção e suporte de sistema informatizado de gestão educacional integrado, em ambiente web, com múltiplos módulos (gestão educacional, alimentação escolar, transporte escolar, biblioteca, documentos, comunicação interna, portal de pais e alunos, portal de professores).',
  rioprevidencia:
    'Prestação de serviços técnicos especializados de avaliação de imóveis (elaboração de Laudo Técnico de Avaliação conforme ABNT NBR 14653), abrangendo os bens integrantes da carteira imobiliária do RIOPREVIDÊNCIA, remunerados conforme a Tabela de Remuneração por tipologia e faixa de área constante do item 6.2 do Termo de Referência (Anexo I).',
  laurentino:
    'contratação de instituição financeira (banco múltiplo, banco comercial, cooperativa de crédito ou instituição de pagamento autorizada pelo Banco Central do Brasil) para prestação de serviços contínuos de cobrança registrada e arrecadação de tributos municipais, conforme descrito no Termo de Referência.',
  cacule:
    'Chamamento Público nº 013/2026 para fins de Credenciamento de Instituições Financeiras autorizadas a funcionar pelo Banco Central do Brasil na forma de Banco múltiplo, Comercial ou Cooperativo e Cooperativa de Crédito, para, sob demanda, realizar a prestação de serviços de recolhimento de tributos, impostos, taxas, dívida ativa e demais receitas públicas devidas a esta municipalidade, através de Documentos de Arrecadação Municipal (DAM), em padrão FEBRABAN, por intermédio de suas agências, com prestação de contas por meio magnético dos valores arrecadados, conforme as especificações e condições constantes neste Edital, contemplando os critérios técnicos específicos, os pré-requisitos e os valores referenciais fixados para a realização da prestação dos serviços.',
  saoJoao:
    'Credenciamento de instituições financeiras autorizadas a funcionar pelo Banco Central do Brasil – bancos comerciais, múltiplos e cooperativos e cooperativas de crédito – para prestação de serviço de arrecadação das faturas de água do Serviço Municipal de Água de São João do Oeste mediante débito automático em conta dos usuários, com processamento eletrônico no padrão FEBRABAN, prestação de contas por meio magnético, conciliação e repasse dos valores arrecadados ao Município.',
  arroz:
    'Aquisição de açúcar cristal fino de cor branca e arroz branco, destinados ao atendimento das necessidades das diversas Secretarias e unidades administrativas do Município de Tamarana – PR.',
};

/** Real: PNCP 01612568000126-1-000060/2026, publicado depois do seed. */
const BOA_HORA_REAL =
  'Contratação de empresa especializada para a prestação de serviços de reforma e recuperação de carteiras escolares, visando atender às necessidades da Secretaria Municipal de Educação de Boa Hora – PI.';

before(() => {
  cacheCnpj(BB, {
    cnpj: BB,
    razao_social: 'BANCO DO BRASIL SA',
    cnae_fiscal: 6422100,
    cnae_fiscal_descricao: 'Bancos múltiplos, com carteira comercial',
    cnaes_secundarios: [],
  });
  cacheCnpj(ARROZ, {
    cnpj: ARROZ,
    razao_social: 'CEREALISTA TESTE LTDA',
    cnae_fiscal: 1061901,
    cnae_fiscal_descricao: 'Beneficiamento de arroz',
    cnaes_secundarios: [],
  });
  openDb();
  const rows = [
    tender('fp-codevasf', REAL.codevasf, 'Belo Horizonte', 'MG'),
    tender('fp-palhoca', REAL.palhoca, 'Palhoça', 'SC'),
    tender('fp-andradina', REAL.andradina, 'Andradina', 'SP'),
    tender('fp-barra', REAL.barraBonita, 'Barra Bonita', 'SC'),
    tender('fp-poti', REAL.potirendaba, 'Potirendaba', 'SP'),
    tender('fp-mafra', REAL.mafra, 'Mafra', 'SC'),
    tender('fp-boa-hora', BOA_HORA_REAL, 'Boa Hora', 'PI'),
    tender('fp-rio', REAL.rioprevidencia, 'Rio de Janeiro', 'RJ'),
    tender('ok-laurentino', REAL.laurentino, 'Laurentino', 'SC'),
    tender('ok-cacule', REAL.cacule, 'Caculé', 'BA'),
    tender('ok-sao-joao', REAL.saoJoao, 'São João do Oeste', 'SC'),
    tender('ok-arroz', REAL.arroz, 'Tamarana', 'PR'),
  ];
  for (const row of rows) upsertTender(row);
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Lista curta de palavras ambíguas', () => {
  it('marca múltiplo(s) e carteira(s); arroz continua específico', () => {
    assert.equal(palavraAmbigua('multiplos'), true);
    assert.equal(palavraAmbigua('multiplo'), true);
    assert.equal(palavraAmbigua('carteira'), true);
    assert.equal(palavraAmbigua('carteiras'), true);
    assert.equal(palavraAmbigua('privada'), true);
    assert.equal(palavraAmbigua('domicilios'), true);
    assert.equal(palavraAmbigua('condutor'), true);
    assert.equal(palavraAmbigua('beneficiados'), true);
    assert.equal(palavraAmbigua('gerencial'), true);
    assert.equal(palavraAmbigua('novos'), false);
    assert.equal(palavraAmbigua('predios'), false);
    assert.equal(palavraAmbigua('arroz'), false);
    assert.equal(palavraAmbigua('bancos multiplos'), false);
  });
});

describe('Falsos positivos do Banco do Brasil (CNAE 6422100)', () => {
  it('bloqueia múltiplos/carteira soltos e mantém banco múltiplo', async () => {
    const r = await filterCompany(BB, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));

    for (const id of ['fp-codevasf', 'fp-palhoca', 'fp-andradina', 'fp-barra', 'fp-poti', 'fp-mafra', 'fp-boa-hora', 'fp-rio']) {
      assert.equal(ids.has(id), false, `deveria bloquear ${id}`);
    }
    for (const id of ['ok-laurentino', 'ok-cacule', 'ok-sao-joao']) {
      assert.equal(ids.has(id), true, `deveria manter ${id}`);
    }
  });

  it('mostra motivo limpo, com acento e sem parêntese ou “de” indevido', async () => {
    const r = await filterCompany(BB, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const byId = new Map(r.alerts.map((a) => [a.tender.numero_controle_pncp, a]));

    const laurentino = motivoAlerta(byId.get('ok-laurentino')!);
    assert.match(laurentino, /^(Banco múltiplo|Instituição financeira)$/);
    assert.equal(laurentino.includes('('), false);

    const cacule = motivoAlerta(byId.get('ok-cacule')!);
    assert.match(cacule, /^(Banco múltiplo|Instituições financeiras|Instituição financeira)$/);

    const saoJoao = motivoAlerta(byId.get('ok-sao-joao')!);
    assert.match(saoJoao, /^(Bancos comerciais, múltiplos|Instituições financeiras)$/);
    assert.equal(saoJoao.includes('Bancos de multiplos'), false);
    assert.equal(/[()]/.test(saoJoao), false);
  });
});

describe('CNAE sem palavra da lista continua igual', () => {
  it('arroz casa sozinho em aquisição de arroz branco (texto real da base)', async () => {
    const r = await filterCompany(ARROZ, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const hit = r.alerts.find((a) => a.tender.numero_controle_pncp === 'ok-arroz');
    assert.ok(hit);
    assert.ok(hit!.reasons.some((x) => x.term === 'arroz' || x.term.includes('arroz')));
    assert.match(motivoAlerta(hit!), /Arroz/i);
  });
});

describe('Motivo na origem (readablePhrase)', () => {
  it('remove parêntese de abertura e restaura múltiplos sem inserir de', () => {
    assert.equal(readablePhrase('bancos multiplos', REAL.laurentino), 'Banco múltiplo');
    assert.equal(readablePhrase('bancos multiplos'), 'Bancos múltiplos');
    assert.equal(readablePhrase('cultivo arroz'), 'Cultivo de arroz');
    assert.equal(readablePhrase('bancos multiplos', REAL.saoJoao), 'Bancos comerciais, múltiplos');
  });
});
