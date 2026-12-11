#!/usr/bin/env node
/**
 * Harness de teste dos Code nodes do workflow, sem n8n.
 *
 * Executa os arquivos de code/ na mesma ordem e com o mesmo "contrato" do n8n:
 *  - $input.all() devolve os itens do nó anterior;
 *  - $('Nome do nó').all() devolve a saída de um nó já executado;
 *  - o código do nó roda como corpo de função e retorna o array de saída.
 *
 * O que isto cobre: seleção/idempotência, normalização, montagem do payload,
 * parsing e validação da resposta do LLM.
 * O que isto NÃO cobre: os nós do Google Sheets, HubSpot e a chamada HTTP real,
 * que dependem das suas credenciais.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const RAIZ = path.join(__dirname, '..');
const CODIGO = {
  selecionar: 'code/01-selecionar-pendentes.js',
  normalizar: 'code/02-normalizar-campos.js',
  preparar: 'code/03-preparar-requisicao.js',
  validar: 'code/04-validar-resposta.js',
};

function lerCodigo(rel) {
  return fs.readFileSync(path.join(RAIZ, rel), 'utf8');
}

/** Executa um Code node do n8n. */
function rodarNo(rel, entrada, anteriores = {}) {
  const fonte = lerCodigo(rel);
  const fn = new Function('$input', '$', `"use strict";\n${fonte}`);
  const $ = (nome) => {
    if (!(nome in anteriores)) throw new Error(`nó inexistente no teste: ${nome}`);
    return { all: () => anteriores[nome], item: anteriores[nome][0] };
  };
  const saida = fn({ all: () => entrada }, $);
  assert.ok(Array.isArray(saida), `${rel} deve retornar um array`);
  for (const item of saida) {
    assert.ok(item && typeof item === 'object' && 'json' in item, `${rel} deve retornar itens {json}`);
  }
  return saida;
}

/** Lê o CSV de exemplo (com aspas e vírgulas dentro de campo). */
function lerCsv(texto) {
  const linhas = [];
  let campo = '';
  let linha = [];
  let dentroDeAspas = false;

  for (let i = 0; i < texto.length; i += 1) {
    const c = texto[i];
    if (dentroDeAspas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i += 1; }
      else if (c === '"') dentroDeAspas = false;
      else campo += c;
    } else if (c === '"') dentroDeAspas = true;
    else if (c === ',') { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i += 1;
      linha.push(campo); campo = '';
      if (linha.some((v) => v !== '')) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  if (campo !== '' || linha.length) { linha.push(campo); if (linha.some((v) => v !== '')) linhas.push(linha); }

  const [cabecalho, ...corpo] = linhas;
  return corpo.map((valores) => {
    const obj = {};
    cabecalho.forEach((nome, i) => { obj[nome.trim()] = (valores[i] ?? '').trim(); });
    return obj;
  });
}

const testes = [];
const teste = (nome, fn) => testes.push({ nome, fn });

const LEADS = lerCsv(fs.readFileSync(path.join(RAIZ, 'examples/leads.csv'), 'utf8'));

// O nó "Ler leads" do Google Sheets devolve as linhas com row_number,
// contando a partir de 2 (a linha 1 é o cabeçalho).
const linhasDaPlanilha = LEADS.map((lead, i) => ({ json: { row_number: i + 2, ...lead } }));

function dadosDoNo(item) { return item.json; }

teste('examples/leads.csv tem 20 leads', () => {
  assert.equal(LEADS.length, 20);
});

teste('CSV preserva vírgulas dentro de campos com aspas', () => {
  const primeiro = LEADS[0];
  assert.match(primeiro.mensagem, /WSO2/);
  assert.ok(primeiro.mensagem.includes('prazo do contrato e dezembro'));
});

teste('seleção: uma linha por e-mail pendente, duplicados marcados', () => {
  const saida = rodarNo(CODIGO.selecionar, linhasDaPlanilha).map(dadosDoNo);

  const processar = saida.filter((l) => l._acao === 'processar');
  const duplicados = saida.filter((l) => l._acao === 'duplicado');

  // ricardo aparece 2x pendente, maxdistribuidora 2x (1 nova + 1 enviada_crm),
  // fernanda 2x (1 nova + 1 descartado).
  const emailsProcessar = processar.map((l) => l._email);
  assert.equal(new Set(emailsProcessar).size, emailsProcessar.length, 'não pode processar o mesmo e-mail 2x');

  assert.ok(duplicados.length >= 1, 'deve marcar duplicado dentro do lote');

  // maxdistribuidora tem uma linha pendente e uma já enviada_crm:
  // o e-mail está resolvido, então nada dele deve ir para o LLM.
  assert.ok(!emailsProcessar.includes('contato@maxdistribuidora.com.br'),
    'e-mail com linha já enviada_crm não volta para o LLM');

  // fernanda: uma linha nova e uma descartado -> também resolvido.
  assert.ok(!emailsProcessar.includes('fernanda.alves@clinicasorriso.com.br'),
    'e-mail com linha descartada não volta para o LLM');

  // Lead novo de verdade entra.
  assert.ok(emailsProcessar.includes('ti@grupoandrade.com.br'));
});

teste('seleção: linha sem e-mail vai para erro, não para o LLM', () => {
  const saida = rodarNo(CODIGO.selecionar, linhasDaPlanilha).map(dadosDoNo);
  const semEmail = saida.filter((l) => l._acao === 'erro');
  assert.equal(semEmail.length, 0, 'o CSV de exemplo tem e-mail em todas as linhas');

  const comFalha = rodarNo(CODIGO.selecionar, [
    ...linhasDaPlanilha,
    { json: { row_number: 99, email: '', nome: 'Sem Email', status: 'novo' } },
  ]).map(dadosDoNo).filter((l) => l._acao === 'erro');

  assert.equal(comFalha.length, 1);
  assert.equal(comFalha[0].row_number, 99);
});

teste('seleção: status "erro" é reprocessado na execução seguinte', () => {
  const planilha = [
    { json: { row_number: 2, email: 'a@x.com', status: 'erro' } },
    { json: { row_number: 3, email: 'b@x.com', status: 'novo' } },
    { json: { row_number: 4, email: 'c@x.com', status: 'enviado_crm' } },
  ];
  const saida = rodarNo(CODIGO.selecionar, planilha).map(dadosDoNo);
  assert.deepEqual(saida.map((l) => l._email).sort(), ['a@x.com', 'b@x.com']);
});

teste('seleção: planilha vazia devolve zero itens (sem erro)', () => {
  const saida = rodarNo(CODIGO.selecionar, []);
  assert.equal(saida.length, 0);
});

teste('normalização: e-mail, telefone E.164, site e nome', () => {
  const pendentes = rodarNo(CODIGO.selecionar, linhasDaPlanilha);
  const normalizados = rodarNo(CODIGO.normalizar, pendentes).map(dadosDoNo);

  const ricardo = normalizados.find((l) => l.email === 'ricardo.mendes@transportesvale.com.br');
  assert.ok(ricardo, 'Ricardo deve estar entre os processados');
  assert.equal(ricardo.telefone, '5511987654321');
  assert.equal(ricardo.site, 'transportesvale.com.br');
  assert.equal(ricardo.nome, 'Ricardo Mendes');

  const carla = normalizados.find((l) => l.email === 'ti@grupoandrade.com.br');
  assert.equal(carla.telefone, '5531988881122');
  assert.equal(carla.origem, 'linkedin');
});

teste('normalização: nome em CAIXA ALTA e partículas', () => {
  const saida = rodarNo(CODIGO.normalizar, [
    { json: { row_number: 2, email: ' X@Y.COM ', nome: 'JOAO DA SILVA', telefone: '(11) 99999-8888', site: 'https://www.Exemplo.com.br/', origem: 'Site', mensagem: ' linha1\nlinha2 ' } },
  ]).map(dadosDoNo);

  assert.equal(saida[0].email, 'x@y.com');
  assert.equal(saida[0].nome, 'Joao da Silva');
  assert.equal(saida[0].telefone, '5511999998888');
  assert.equal(saida[0].site, 'exemplo.com.br');
  assert.equal(saida[0].mensagem, 'linha1 linha2');
});

teste('preparação: payload com json_schema estrito e dados do lead preservados', () => {
  const pendentes = rodarNo(CODIGO.selecionar, linhasDaPlanilha);
  const normalizados = rodarNo(CODIGO.normalizar, pendentes);
  const preparados = rodarNo(CODIGO.preparar, normalizados).map(dadosDoNo);

  for (const item of preparados) {
    const corpo = JSON.parse(item.corpo);
    assert.equal(corpo.response_format.type, 'json_schema');
    assert.equal(corpo.response_format.json_schema.strict, true);
    const schema = corpo.response_format.json_schema.schema;
    assert.deepEqual(schema.required.sort(), ['justificativa', 'linha_abertura', 'score']);
    assert.equal(schema.additionalProperties, false);
    assert.equal(corpo.temperature, 0);
    assert.equal(corpo.messages.length, 2);
    assert.ok(corpo.messages[1].content.includes('Dados do lead'));
    // row_number sobrevive para a atualização da planilha.
    assert.ok(Number.isInteger(item.row_number) && item.row_number >= 2);
    assert.ok(item.email.length > 0);
  }
});

teste('validação: resposta boa passa com os campos tipados', () => {
  const pendentes = rodarNo(CODIGO.selecionar, linhasDaPlanilha);
  const normalizados = rodarNo(CODIGO.normalizar, pendentes);
  const preparados = rodarNo(CODIGO.preparar, normalizados);

  const respostas = preparados.map((item, i) => ({
    json: {
      model: 'gpt-4o-mini-2024-07-18',
      choices: [{
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({
            score: i === 0 ? 9 : 4,
            justificativa: 'Citou WSO2 e prazo.',
            linha_abertura: 'Vi que o time precisa integrar o ERP em WSO2 até dezembro.',
          }),
        },
      }],
    },
  }));

  const validados = rodarNo(CODIGO.validar, respostas, { 'Preparar requisição LLM': preparados }).map(dadosDoNo);

  assert.equal(validados.length, preparados.length);
  for (const v of validados) {
    assert.equal(v.ok, true);
    assert.equal(typeof v.score, 'number');
    assert.ok(Number.isInteger(v.row_number));
    assert.ok(v.justificativa.length > 0);
    assert.ok(v.linha_abertura.length > 0);
  }
  assert.equal(validados[0].score, 9);
});

teste('validação: cada tipo de falha do LLM vira ok=false com motivo', () => {
  const pendentes = rodarNo(CODIGO.selecionar, linhasDaPlanilha);
  const normalizados = rodarNo(CODIGO.normalizar, pendentes);
  const preparados = rodarNo(CODIGO.preparar, normalizados);

  const casos = [
    { nome: 'sem choices', resposta: {}, esperado: /choices/ },
    { nome: 'recusa', resposta: { choices: [{ message: { refusal: 'não posso' } }] }, esperado: /recusa/ },
    { nome: 'truncado', resposta: { choices: [{ finish_reason: 'length', message: { content: '{"score":1' } }] }, esperado: /truncada/ },
    { nome: 'content vazio', resposta: { choices: [{ message: { content: '   ' } }] }, esperado: /vazio/ },
    { nome: 'json inválido', resposta: { choices: [{ message: { content: 'Aqui está: {"score":9}' } }] }, esperado: /JSON inválido/ },
    { nome: 'score texto', resposta: { choices: [{ message: { content: '{"score":"9","justificativa":"x","linha_abertura":"y"}' } }] }, esperado: /score fora/ },
    { nome: 'score fora da faixa', resposta: { choices: [{ message: { content: '{"score":11,"justificativa":"x","linha_abertura":"y"}' } }] }, esperado: /score fora/ },
    { nome: 'sem justificativa', resposta: { choices: [{ message: { content: '{"score":8,"linha_abertura":"y"}' } }] }, esperado: /justificativa/ },
    { nome: 'sem abertura', resposta: { choices: [{ message: { content: '{"score":8,"justificativa":"x"}' } }] }, esperado: /linha_abertura/ },
  ];

  for (const caso of casos) {
    const [validado] = rodarNo(CODIGO.validar, [{ json: caso.resposta }], { 'Preparar requisição LLM': preparados }).map(dadosDoNo);
    assert.equal(validado.ok, false, `${caso.nome}: deveria falhar`);
    assert.match(validado.erro, caso.esperado, `${caso.nome}: motivo inesperado (${validado.erro})`);
    assert.ok(Number.isInteger(validado.row_number), `${caso.nome}: precisa do row_number para marcar a linha`);
  }
});

teste('validação: erro HTTP da API (sem choices) não quebra o fluxo', () => {
  const pendentes = rodarNo(CODIGO.selecionar, linhasDaPlanilha);
  const normalizados = rodarNo(CODIGO.normalizar, pendentes);
  const preparados = rodarNo(CODIGO.preparar, normalizados);

  const [validado] = rodarNo(CODIGO.validar, [{ json: { error: { message: 'rate limit' } } }], { 'Preparar requisição LLM': preparados }).map(dadosDoNo);
  assert.equal(validado.ok, false);
  assert.match(validado.erro, /choices/);
});

teste('workflow.json: importável, sem placeholder e com nós ligados', () => {
  const bruto = fs.readFileSync(path.join(RAIZ, 'workflow.json'), 'utf8');
  for (const proibido of ['TODO', 'COLE_AQUI', 'SEU_', '<your', 'xxx']) {
    assert.ok(!bruto.toLowerCase().includes(proibido.toLowerCase()), `placeholder no workflow: ${proibido}`);
  }

  const wf = JSON.parse(bruto);
  assert.ok(Array.isArray(wf.nodes) && wf.nodes.length > 0);
  assert.ok(wf.connections && typeof wf.connections === 'object');

  const nomes = new Set(wf.nodes.map((n) => n.name));
  for (const [origem, saidas] of Object.entries(wf.connections)) {
    assert.ok(nomes.has(origem), `conexão parte de nó inexistente: ${origem}`);
    for (const ramo of saidas.main ?? []) {
      for (const alvo of ramo) assert.ok(nomes.has(alvo.node), `conexão aponta para nó inexistente: ${alvo.node}`);
    }
  }

  // Todo Code node tem código de verdade.
  for (const n of wf.nodes.filter((x) => x.type === 'n8n-nodes-base.code')) {
    assert.ok(n.parameters.jsCode.trim().length > 200, `Code node vazio: ${n.name}`);
  }

  // O código dentro do JSON é idêntico ao dos arquivos em code/.
  const porNome = Object.fromEntries(wf.nodes.map((n) => [n.name, n]));
  assert.equal(porNome['Selecionar pendentes'].parameters.jsCode, lerCodigo(CODIGO.selecionar));
  assert.equal(porNome['Normalizar campos'].parameters.jsCode, lerCodigo(CODIGO.normalizar));
  assert.equal(porNome['Preparar requisição LLM'].parameters.jsCode, lerCodigo(CODIGO.preparar));
  assert.equal(porNome['Validar resposta do LLM'].parameters.jsCode, lerCodigo(CODIGO.validar));

  // O nó de atualização da planilha casa por row_number, não por e-mail.
  for (const n of wf.nodes.filter((x) => x.type === 'n8n-nodes-base.googleSheets' && x.parameters.operation === 'update')) {
    assert.deepEqual(n.parameters.columns.matchingColumns, ['row_number'], `${n.name} deve casar por row_number`);
    assert.ok('row_number' in n.parameters.columns.value, `${n.name} deve enviar row_number`);
  }
});

teste('workflow.json: nenhum e-mail ou ID de planilha fixo embutido', () => {
  const wf = JSON.parse(fs.readFileSync(path.join(RAIZ, 'workflow.json'), 'utf8'));
  const texto = JSON.stringify(wf.nodes);
  assert.ok(!/@[a-z]+\.(com|com\.br)/i.test(texto), 'não deve haver e-mail fixo no workflow');

  // O documentId precisa ficar em branco para o usuário escolher a planilha na
  // importação; um ID real colado aqui quebraria em qualquer outra conta.
  const planilhas = wf.nodes.filter((n) => n.parameters && n.parameters.documentId);
  assert.ok(planilhas.length > 0, 'deve haver nós de planilha');
  for (const n of planilhas) {
    assert.equal(n.parameters.documentId.value, '', `${n.name}: documentId deve estar vazio`);
    assert.equal(n.parameters.documentId.mode, 'list', `${n.name}: documentId deve usar o seletor`);
  }
});

let falhas = 0;
for (const { nome, fn } of testes) {
  try {
    fn();
    console.log(`  ok   ${nome}`);
  } catch (erro) {
    falhas += 1;
    console.log(`  FAIL ${nome}`);
    console.log(`       ${erro.message}`);
  }
}

console.log(`\n${testes.length - falhas}/${testes.length} testes passaram`);
process.exit(falhas === 0 ? 0 : 1);
