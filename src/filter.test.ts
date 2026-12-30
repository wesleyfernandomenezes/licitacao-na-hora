import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnh-filtro-test-'));
process.env.LNH_DB_PATH = path.join(tmpDir, 'filtro.sqlite');

const { openDb, closeDb, upsertTender } = await import('./db.ts');
const { filterCompany } = await import('./filter.ts');
const { isAmbiguousUnigram } = await import('./terms.ts');
const { motivoAlerta } = await import('./beta-daily.ts');
const { readablePhrase } = await import('./textpt.ts');
const { CACHE } = await import('./paths.ts');

const BB = '00000000000191';
const ARROZ = '11111111000191';
const MED = '22222222000191';
const LOC = '33333333000191';
const EVT = '44444444000191';
const INFO = '55555555000191';
const SPORT = '66666666000191';
const TUR = '77777777000191';
const PNEU = '88888888000191';
const TREINO = '99999999000191';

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
  musicais:
    'Aquisição de instrumentos musicais, peças e acessórios para a Orquestra. Ver especificação completa dos itens no Anexo III do Termo de Referência.',
  palco:
    'Contratação de empresa especializada para prestação de serviços de sonorização, iluminação profissional e locação de palco, compreendendo o fornecimento, transporte, montagem, instalação, testes, operação técnica e desmontagem dos equipamentos e estruturas necessários à realização do evento "54º Encontro de Folia de Reis", previsto para o dia 09 de janeiro de 2027, na Praça Conego Victor no Município de Três Pontas/MG.',
  veiculos:
    'REGISTRO DE PREÇOS PARA FUTURA E EVENTUAL CONTRATAÇÃO DE PESSOA JURÍDICA ESPECIALIZADA EM LOCAÇÃO DE VEÍCULOS, SEM MOTORISTA, PARA ATENDER ÀS NECESSIDADES DAS SECRETARIAS MUNICIPAIS E DEMAIS UNIDADES ADMINISTRATIVAS DA PREFEITURA MUNICIPAL DE BARREIRINHA/AM, CONFORME CONDIÇÕES, QUATITATIVOS E DEMAIS ESPECIFICAÇÕES DESCRITAS NO ESTUDO TÉCNICO PRELIMINAR – ETP, TERMO DE REFERÊNCIA E SEUS ANEXOS.',
  medico:
    'Registro de preços para possível aquisição de material médico-hospitalar para atender as unidades de saúde da Secretaria de Saúde de Itanhaém, pelo período de 12 meses.',
  eventos:
    'Contratação de empresa especializada para organização, planejamento e produção de eventos, incluindo fornecimento de infraestrutura, mobiliário, equipamentos de áudio, vídeo e iluminação, transmissão ao vivo, equipe técnica, alimentos e bebidas, decoração, recepção, limpeza, arranjos florais, púlpito e demais serviços auxiliares, conforme especificações do ETP e Termo de Referência (TR).',
  toner:
    '[LICITANET] - AQUISIÇÃO DE SUPRIMENTOS DE IMPRESSÃO (CARTUCHOS DE TONER E UNIDADES FOTOCONDUTORAS), DESTINADOS AO ATENDIMENTO DAS NECESSIDADES DAS UNIDADES ASSISTENCIAIS E ADMINISTRATIVAS DA SECRETARIA MUNICIPAL DE SAÚDE – SEMSAU.',
  materiaisEsportivos:
    '[Portal de Compras Públicas] - Aquisição de materiais esportivos destinados ao atendimento das diversas modalidades esportivas desenvolvidas pelo Município, contemplando o público em geral atendido pelos profissionais da área, tanto em projetos sociais quanto nas atividades de rendimento esportivo.',
  uniformesEsportivos:
    'Aquisição de uniformes esportivos para implementação e desenvolvimento do Programa Virada de Jogo Mudando Realidades através do desenvolvimento esportivo no município de Prudentópolis.',
  complexo:
    'EXECUÇÃO DE CALÇADAS EM CONCRETO JUNTO ÀS QUADRAS DE AREIA DO COMPLEXO ESPORTIVO MUNICIPAL ARTHUR LENHARDT E AO CENTRO DE EVENTOS CARLOS EUGÊNIO ECKERT, NO MUNICÍPIO DE PINHALZINHO/SC, CONFORME PROJETOS, MEMORIAL DESCRITIVO, PLANILHA ORÇAMENTÁRIA, CRONOGRAMA FÍSICO-FINANCEIRO E DEMAIS DOCUMENTOS TÉCNICOS INTEGRANTES DESTE PROCESSO.',
  suv:
    'Aquisição de 24 (vinte e quatro) veículos automotores, zero quilômetros, do tipo utilitário esportivo grande, conforme Portaria SPE nº 08, de 1 de setembro de 2026, visando o atendimento das demandas de deslocamento e apoio às atividades desenvolvidas pela Secretaria de Desenvolvimento Econômico.',
  gestaoTurismo:
    'Contratação de empresa especializada para prestação de serviços de planejamento e gestão do turismo para execução do Inventário da Oferta Turística do Município de Passos/MG, conforme metologia do Ministério do Turismo (INVTUR), com pesquisa de campo, georreferenciamento da oferta, estudo de capacidade de hospedagem e alimentação e entrega do produto.',
  secretariaTurismo:
    'Contratação de empresa especializada para locação de estruturas móveis de som e iluminação - trios elétricos - para atender demandas da Secretaria de Turismo e Desenvolvimento Econômico durante a realização de eventos públicos no ano de 2027.',
  lfda:
    'Aquisição de equipamentos/material permanente, em proveito dos laboratórios do LFDA-MG.',
  impressao:
    'Aquisição de suprimentos de impressão, conforme condições, quantidades e exigências estabelecidas neste Edital e seus anexos.',
  pneusCamaras:
    'Registro de Preços de pneus, câmaras de ar e protetores de câmara.',
  camaraMunicipal:
    'Aquisição de rack padrão 19" e acessórios compatíveis para instalação, organização e acomodação de equipamentos de tecnologia da informação da Câmara Municipal de Unaí-MG, conforme especificações do Termo de referência.',
  servicoTreinamento:
    'SERVIÇO DE TREINAMENTO TEÓRICO E PRÁTICO DE BRIGADA DE INCÊNDIO PARA FUNCIONÁRIOS   DO HOSPITAL INFANTIL ALBERT SABIN',
  centroTreinamento:
    'Aquisição de equipamentos e acessórios para academia do Centro de Treinamento Paralímpico Brasileiro',
  pacoteTurismo:
    'Constitui objeto desta licitação a contratação de empresa especializada na prestação de serviços de pacote integrado de turismo local, compreendendo transporte, alimentação e ingressos de visitação, destinados a realização de passeio turíst',
  esportivosEnum:
    'Contratação de empresa especializada para aquisição de materiais didáticos, lúdicos e esportivos destinados ao suporte das atividades pedagógicas e das aulas de Educação Física da Educação Infantil e do Ensino Fundamental Anos Iniciais, vis',
  perobal:
    'CREDENCIAMENTO para contratação de pessoa jurídica, isto é, INSTITUIÇÕES FINANCEIRAS PARA RECEBIMENTO, GESTÃO, ADMINISTRAÇÃO, INTERMEDIAÇÃO OU CUSTÓDIA DOS RECURSOS PREVIDENCIÁRIOS DO INSTITUTO DE PREVIDÊNCIA DE PEROBAL – IPREVP, sendo, Administradores, Gestores, Distribuidores, Custodiantes, Corretoras de Títulos e Valores Mobiliários, Instituições Financeiras Bancárias Administradoras de Carteira e Emissores de Ativos Financeiros de Renda Fixa que estejam autorizados, nos termos da legislação.',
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
  cacheCnpj(MED, {
    cnpj: MED,
    razao_social: 'MEDICO HOSPITALAR TESTE LTDA',
    cnae_fiscal: 4645101,
    cnae_fiscal_descricao:
      'Comércio atacadista de instrumentos e materiais para uso médico, cirúrgico, hospitalar e de laboratórios',
    cnaes_secundarios: [],
  });
  cacheCnpj(EVT, {
    cnpj: EVT,
    razao_social: 'EVENTOS TESTE LTDA',
    cnae_fiscal: 8230001,
    cnae_fiscal_descricao: 'Serviços de organização de feiras, congressos, exposições e festas',
    cnaes_secundarios: [],
  });
  cacheCnpj(SPORT, {
    cnpj: SPORT,
    razao_social: 'ESPORTE TESTE LTDA',
    cnae_fiscal: 4763602,
    cnae_fiscal_descricao: 'Comércio varejista de artigos esportivos',
    cnaes_secundarios: [],
  });
  cacheCnpj(TUR, {
    cnpj: TUR,
    razao_social: 'TURISMO TESTE LTDA',
    cnae_fiscal: 7990200,
    cnae_fiscal_descricao: 'Serviços de reservas e outros serviços de turismo não especificados anteriormente',
    cnaes_secundarios: [],
  });
  cacheCnpj(INFO, {
    cnpj: INFO,
    razao_social: 'INFORMATICA TESTE LTDA',
    cnae_fiscal: 4751201,
    cnae_fiscal_descricao: 'Comércio varejista especializado de equipamentos e suprimentos de informática',
    cnaes_secundarios: [],
  });
  cacheCnpj(PNEU, {
    cnpj: PNEU,
    razao_social: 'PNEUS TESTE LTDA',
    cnae_fiscal: 4530705,
    cnae_fiscal_descricao: 'Comércio a varejo de pneumáticos e câmaras de ar',
    cnaes_secundarios: [],
  });
  cacheCnpj(TREINO, {
    cnpj: TREINO,
    razao_social: 'TREINAMENTO TESTE LTDA',
    cnae_fiscal: 8599604,
    cnae_fiscal_descricao: 'Treinamento em desenvolvimento profissional e gerencial',
    cnaes_secundarios: [],
  });
  cacheCnpj(LOC, {
    cnpj: LOC,
    razao_social: 'LOCADORA TESTE LTDA',
    cnae_fiscal: 7711000,
    cnae_fiscal_descricao: 'Locação de automóveis sem condutor',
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
    tender('fp-musicais', REAL.musicais, 'Niterói', 'RJ'),
    tender('fp-palco', REAL.palco, 'Três Pontas', 'MG'),
    tender('ok-veiculos', REAL.veiculos, 'Barreirinha', 'AM'),
    tender('ok-medico', REAL.medico, 'Itanhaém', 'SP'),
    tender('ok-perobal', REAL.perobal, 'Perobal', 'PR'),
    tender('ok-eventos', REAL.eventos, 'Salvador', 'BA'),
    tender('ok-toner', REAL.toner, 'Ouro Preto do Oeste', 'RO'),
    tender('ok-impressao', REAL.impressao, 'Primeiro de Maio', 'PR'),
    tender('ok-mat-esp', REAL.materiaisEsportivos, 'Videira', 'SC'),
    tender('ok-unif-esp', REAL.uniformesEsportivos, 'Prudentópolis', 'PR'),
    tender('fp-complexo', REAL.complexo, 'Pinhalzinho', 'SC'),
    tender('fp-suv', REAL.suv, 'Teste', 'SP'),
    tender('ok-turismo', REAL.gestaoTurismo, 'Passos', 'MG'),
    tender('fp-sec-tur', REAL.secretariaTurismo, 'Teste', 'MG'),
    tender('ok-lfda', REAL.lfda, 'Pedro Leopoldo', 'MG'),
    tender('ok-pneus', REAL.pneusCamaras, 'Teste', 'RS'),
    tender('fp-camara', REAL.camaraMunicipal, 'Unaí', 'MG'),
    tender('ok-treino', REAL.servicoTreinamento, 'Fortaleza', 'CE'),
    tender('fp-centro-treino', REAL.centroTreinamento, 'Teste', 'DF'),
    tender('ok-pacote-tur', REAL.pacoteTurismo, 'Teste', 'SP'),
    tender('ok-esp-enum', REAL.esportivosEnum, 'Teste', 'SP'),
  ];
  for (const row of rows) upsertTender(row);
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Regra geral de unigrama ambíguo (CNAE)', () => {
  it('marca múltiplos e carteira como ligados, e arroz como específico', () => {
    assert.equal(isAmbiguousUnigram('multiplos', '6422100'), true);
    assert.equal(isAmbiguousUnigram('carteira', '6422100'), true);
    assert.equal(isAmbiguousUnigram('arroz', '1061901'), false);
    assert.equal(isAmbiguousUnigram('instrumentos', '4645101'), true);
    assert.equal(isAmbiguousUnigram('locacao', '7711000'), true);
  });
});

describe('Falsos positivos do Banco do Brasil (CNAE 6422100)', () => {
  it('bloqueia múltiplos/carteira soltos e mantém banco múltiplo / instituição financeira', async () => {
    const r = await filterCompany(BB, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));

    for (const id of ['fp-codevasf', 'fp-palhoca', 'fp-andradina', 'fp-barra', 'fp-poti', 'fp-mafra', 'fp-boa-hora', 'fp-rio']) {
      assert.equal(ids.has(id), false, `deveria bloquear ${id}`);
    }
    for (const id of ['ok-laurentino', 'ok-cacule', 'ok-sao-joao', 'ok-perobal']) {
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

describe('Casos reais do seed fora do banco', () => {
  it('bloqueia instrumentos musicais e mantém material médico-hospitalar', async () => {
    const r = await filterCompany(MED, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));
    assert.equal(ids.has('fp-musicais'), false);
    assert.equal(ids.has('ok-medico'), true);
    assert.equal(ids.has('ok-lfda'), true);
  });

  it('mantém material e uniforme esportivos e bloqueia complexo e SUV', async () => {
    const r = await filterCompany(SPORT, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));
    assert.equal(ids.has('ok-mat-esp'), true);
    assert.equal(ids.has('ok-unif-esp'), true);
    assert.equal(ids.has('fp-complexo'), false);
    assert.equal(ids.has('fp-suv'), false);
  });

  it('mantém gestão do turismo e bloqueia Secretaria de Turismo', async () => {
    const r = await filterCompany(TUR, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));
    assert.equal(ids.has('ok-turismo'), true);
    assert.equal(ids.has('fp-sec-tur'), false);
  });

  it('mantém pneus e câmaras de ar e bloqueia Câmara Municipal', async () => {
    const r = await filterCompany(PNEU, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));
    assert.equal(ids.has('ok-pneus'), true);
    assert.equal(ids.has('fp-camara'), false);
  });

  it('mantém serviço de treinamento e bloqueia centro de treinamento', async () => {
    const r = await filterCompany(TREINO, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));
    assert.equal(ids.has('ok-treino'), true);
    assert.equal(ids.has('fp-centro-treino'), false);
  });

  it('mantém pacote de turismo e enumeração com esportivos', async () => {
    const tur = await filterCompany(TUR, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const sport = await filterCompany(SPORT, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    assert.equal(tur.alerts.some((a) => a.tender.numero_controle_pncp === 'ok-pacote-tur'), true);
    assert.equal(sport.alerts.some((a) => a.tender.numero_controle_pncp === 'ok-esp-enum'), true);
  });

  it('mantém organização e produção de eventos e suprimentos de impressão', async () => {
    const eventos = await filterCompany(EVT, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const info = await filterCompany(INFO, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    assert.equal(eventos.alerts.some((a) => a.tender.numero_controle_pncp === 'ok-eventos'), true);
    assert.equal(info.alerts.some((a) => a.tender.numero_controle_pncp === 'ok-toner'), true);
    assert.equal(info.alerts.some((a) => a.tender.numero_controle_pncp === 'ok-impressao'), true);
  });

  it('bloqueia locação de palco e mantém locação de veículos', async () => {
    const r = await filterCompany(LOC, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const ids = new Set(r.alerts.map((a) => a.tender.numero_controle_pncp));
    assert.equal(ids.has('fp-palco'), false);
    assert.equal(ids.has('ok-veiculos'), true);
  });
});

describe('Unigrama específico continua casando sozinho', () => {
  it('arroz casa sozinho em aquisição de arroz branco (texto real da base)', async () => {
    const r = await filterCompany(ARROZ, { asOf: '2026-12-21T00:00:00', itemBudget: 0 });
    const hit = r.alerts.find((a) => a.tender.numero_controle_pncp === 'ok-arroz');
    assert.ok(hit);
    assert.ok(hit!.reasons.some((r) => r.term === 'arroz' || r.term.includes('arroz')));
    assert.match(motivoAlerta(hit!), /Arroz/i);
  });
});

describe('Motivo na origem (readablePhrase)', () => {
  it('remove parêntese de abertura e restaura múltiplos sem inserir de', () => {
    assert.equal(
      readablePhrase('bancos multiplos', REAL.laurentino),
      'Banco múltiplo',
    );
    assert.equal(readablePhrase('bancos multiplos'), 'Bancos múltiplos');
    assert.equal(readablePhrase('cultivo arroz'), 'Cultivo de arroz');
  });
});
