// Node: "Selecionar pendentes"
// Entrada: todas as linhas da aba de leads (Google Sheets -> Get Row(s)).
// Saída: um item por linha pendente, marcado com _acao:
//   processar  -> deve ir para o LLM
//   duplicado  -> mesmo e-mail de uma linha já resolvida ou de outra linha do lote
//   erro       -> não há e-mail, então não dá para casar no CRM
//
// Por que row_number e não e-mail: a planilha pode ter a mesma pessoa em duas
// linhas. Atualizar "a linha com este e-mail" acertaria a errada; row_number
// identifica exatamente a linha lida.

const PENDENTES = new Set(['novo', 'erro', '']);
const RESOLVIDOS = new Set(['enviado_crm', 'descartado', 'duplicado']);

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

function normalizarEmail(valor) {
  return String(valor ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

const itens = $input.all().map((item) => item.json);

// 1) Agrupa por e-mail para saber o que já foi resolvido.
const grupos = new Map();
const semEmail = [];

for (const row of itens) {
  const email = normalizarEmail(campo(row, 'email', 'e-mail', 'mail'));
  const status = String(campo(row, 'status') ?? '').trim().toLowerCase();
  const linha = {
    row,
    email,
    status,
    row_number: Number(campo(row, 'row_number', 'rownumber') ?? 0),
  };

  if (!email) {
    if (PENDENTES.has(status)) semEmail.push(linha);
    continue;
  }

  if (!grupos.has(email)) grupos.set(email, { linhas: [], resolvido: false });
  const grupo = grupos.get(email);
  grupo.linhas.push(linha);
  if (RESOLVIDOS.has(status)) grupo.resolvido = true;
}

// 2) Uma linha pendente por e-mail é processada; as outras são marcadas.
const saida = [];

for (const [email, grupo] of grupos) {
  if (grupo.resolvido) continue;

  const pendentes = grupo.linhas
    .filter((l) => PENDENTES.has(l.status))
    .sort((a, b) => a.row_number - b.row_number);

  pendentes.forEach((linha, indice) => {
    saida.push({
      json: {
        ...linha.row,
        row_number: linha.row_number,
        _email: email,
        _status_planilha: linha.status,
        _acao: indice === 0 ? 'processar' : 'duplicado',
        _motivo: indice === 0 ? '' : 'mesmo e-mail de outra linha pendente deste lote',
      },
    });
  });
}

for (const linha of semEmail) {
  saida.push({
    json: {
      ...linha.row,
      row_number: linha.row_number,
      _email: '',
      _status_planilha: linha.status,
      _acao: 'erro',
      _motivo: 'linha sem e-mail: não há chave para casar no CRM',
    },
  });
}

return saida;
