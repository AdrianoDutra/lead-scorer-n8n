// Node: "Preparar requisição LLM"
// Monta o corpo exato da chamada à API da OpenAI e mantém os dados do lead
// no item, para os nós seguintes não dependerem de reparsear a resposta.
//
// O schema vai em response_format.json_schema com strict: true: a própria API
// garante o formato, então não existe parsing de texto livre em lugar nenhum.

const MODELO_PADRAO = 'gpt-4o-mini';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'justificativa', 'linha_abertura'],
  properties: {
    score: { type: 'integer', enum: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    justificativa: { type: 'string' },
    linha_abertura: { type: 'string' },
  },
};

const SISTEMA = [
  'Você qualifica leads B2B para um desenvolvedor freelancer que vende integração de APIs (WSO2), automação de processos (n8n) e backend (Java/C#).',
  'Dê uma nota de 1 a 10 para o quanto esse lead tem necessidade real e urgência de contratar alguém como ele.',
  'Critérios, em ordem de peso:',
  '1. Dor explícita e concreta na mensagem (integração travada, processo manual, sistema legado, prazo apertado) vale mais que empresa grande.',
  '2. Sinais de orçamento ou de decisão (é da área de TI, menciona time, projeto, contrato, prazo).',
  '3. Encaixe na oferta: WSO2, API, integração, automação, n8n, Java, C#, backend.',
  'Nota 1-3: fora do perfil, estudante, vaga de emprego, spam ou pedido genérico sem dor.',
  'Nota 4-6: encaixe parcial ou dor vaga.',
  'Nota 7-10: dor clara e encaixe direto na oferta.',
  'A justificativa deve citar o que está escrito no lead, em no máximo 2 frases, sem inventar informação que não esteja nos dados.',
  'A linha_abertura é a primeira frase de uma mensagem para essa pessoa: no máximo 2 frases, específica para o que ela escreveu, sem elogio genérico, sem "espero que esteja bem", sem promessa de resultado.',
].join('\n');

function ficha(lead) {
  const campos = [
    ['Nome', lead.nome],
    ['Empresa', lead.empresa],
    ['Cargo', lead.cargo],
    ['Site', lead.site],
    ['Origem', lead.origem],
    ['Mensagem', lead.mensagem],
  ];
  return campos
    .filter(([, valor]) => valor && String(valor).trim() !== '')
    .map(([rotulo, valor]) => `${rotulo}: ${valor}`)
    .join('\n');
}

return $input.all().map((item) => {
  const lead = item.json;

  const corpo = {
    model: MODELO_PADRAO,
    temperature: 0,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'lead_score', strict: true, schema: SCHEMA },
    },
    messages: [
      { role: 'system', content: SISTEMA },
      { role: 'user', content: `Dados do lead:\n${ficha(lead)}` },
    ],
  };

  return {
    json: {
      row_number: lead.row_number,
      email: lead.email,
      nome: lead.nome,
      empresa: lead.empresa,
      cargo: lead.cargo,
      telefone: lead.telefone,
      site: lead.site,
      origem: lead.origem,
      corpo: JSON.stringify(corpo),
    },
  };
});
