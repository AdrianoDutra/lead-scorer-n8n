// Node: "Validar resposta do LLM"
// A API devolve content como string JSON (mesmo com strict schema).
// Aqui: parse + validação explícita do contrato. Qualquer desvio vira
// ok=false com o motivo em `erro`, para a linha ser marcada e reprocessada.

const SCORE_MIN = 1;
const SCORE_MAX = 10;
const MAX_JUSTIFICATIVA = 800;
const MAX_ABERTURA = 600;

return $input.all().map((item, indice) => {
  // Os dados do lead vêm do nó anterior a este (a resposta HTTP só traz a resposta).
  const lead = $('Preparar requisição LLM').all()[indice]?.json ?? {};

  const base = {
    row_number: lead.row_number,
    email: lead.email ?? '',
    nome: lead.nome ?? '',
    empresa: lead.empresa ?? '',
    cargo: lead.cargo ?? '',
    telefone: lead.telefone ?? '',
    site: lead.site ?? '',
  };

  const falha = (motivo) => ({ json: { ...base, ok: false, erro: motivo } });

  const escolha = item.json?.choices?.[0];
  const mensagem = escolha?.message;

  if (!mensagem) return falha('resposta sem choices[0].message');
  if (mensagem.refusal) {
    return falha(`recusa do modelo: ${String(mensagem.refusal).slice(0, 200)}`);
  }
  if (escolha.finish_reason === 'length') {
    return falha('resposta truncada por limite de tokens');
  }

  const conteudo = mensagem.content;
  if (typeof conteudo !== 'string' || conteudo.trim() === '') {
    return falha('content vazio');
  }

  let dados;
  try {
    dados = JSON.parse(conteudo);
  } catch (erro) {
    return falha(`JSON inválido: ${erro.message}`);
  }

  const { score, justificativa, linha_abertura: abertura } = dados ?? {};

  if (!Number.isInteger(score) || score < SCORE_MIN || score > SCORE_MAX) {
    return falha(`score fora do contrato: ${JSON.stringify(dados?.score)}`);
  }
  if (typeof justificativa !== 'string' || justificativa.trim() === '') {
    return falha('justificativa ausente');
  }
  if (typeof abertura !== 'string' || abertura.trim() === '') {
    return falha('linha_abertura ausente');
  }
  if (justificativa.length > MAX_JUSTIFICATIVA) {
    return falha('justificativa acima do tamanho máximo');
  }
  if (abertura.length > MAX_ABERTURA) {
    return falha('linha_abertura acima do tamanho máximo');
  }

  return {
    json: {
      ...base,
      ok: true,
      score,
      justificativa: justificativa.trim(),
      linha_abertura: abertura.trim(),
      modelo: item.json.model ?? '',
    },
  };
});
