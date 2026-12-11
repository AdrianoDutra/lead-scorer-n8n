// Node: "Normalizar campos"
// Padroniza o que veio da planilha antes de mandar para o LLM e para o CRM:
// e-mail minúsculo, telefone só dígitos com DDI 55, site sem protocolo,
// nome em capitalização de título e texto em uma única linha.

function chave(nome) {
  return String(nome).toLowerCase().replace(/[\s_-]/g, '');
}

function campo(row, ...nomes) {
  const mapa = {};
  for (const k of Object.keys(row)) mapa[chave(k)] = row[k];
  for (const nome of nomes) {
    const v = mapa[chave(nome)];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return undefined;
}

function texto(valor) {
  return String(valor ?? '').replace(/\s+/g, ' ').trim();
}

// Nomes em CAIXA ALTA ou tudo minúsculo viram "Ricardo Mendes".
// Partículas ficam minúsculas: "joao da silva" -> "Joao da Silva".
const PARTICULAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);

function titulo(valor) {
  const palavras = texto(valor).toLowerCase().split(' ');
  return palavras
    .map((palavra, i) => (i > 0 && PARTICULAS.has(palavra) ? palavra : palavra.replace(/^([a-zà-ÿ])/, (m) => m.toUpperCase())))
    .join(' ');
}

function email(valor) {
  return texto(valor).toLowerCase().replace(/\s+/g, '');
}

// E.164: só dígitos, com 55 na frente quando vier número brasileiro sem DDI.
function telefone(valor) {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.length === 10 || digitos.length === 11) return `55${digitos}`;
  if (digitos.startsWith('55') && (digitos.length === 12 || digitos.length === 13)) return digitos;
  return digitos;
}

function site(valor) {
  return texto(valor)
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

// Unifica as origens que aparecem escritas de jeitos diferentes na planilha.
const ORIGENS = {
  site: 'site',
  site_novo: 'site',
  formulario: 'site',
  indicacao: 'indicacao',
  linkedin: 'linkedin',
  cold_outbound: 'cold_outbound',
  outbound: 'cold_outbound',
  evento: 'evento',
  instagram: 'instagram',
};

function origem(valor) {
  const bruto = texto(valor).toLowerCase().replace(/\s+/g, '_');
  return ORIGENS[bruto] ?? bruto;
}

return $input.all().map((item) => {
  const row = item.json;

  return {
    json: {
      row_number: Number(row.row_number ?? 0),
      email: email(campo(row, 'email', 'e-mail')) || item.json._email || '',
      nome: titulo(campo(row, 'nome', 'name', 'contato')),
      empresa: texto(campo(row, 'empresa', 'company')),
      cargo: texto(campo(row, 'cargo', 'cargo_funcao', 'jobtitle')),
      telefone: telefone(campo(row, 'telefone', 'phone', 'celular', 'whatsapp')),
      site: site(campo(row, 'site', 'website', 'url')),
      origem: origem(campo(row, 'origem', 'source')),
      mensagem: texto(campo(row, 'mensagem', 'message', 'observacao')),
      status_anterior: item.json._status_planilha ?? '',
    },
  };
});
