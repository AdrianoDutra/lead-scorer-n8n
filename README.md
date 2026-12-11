# lead-scorer-n8n

Workflow n8n que pontua leads com LLM, grava os bons no HubSpot e mantém a planilha de origem como fonte da verdade.

## O problema

Quem capta lead em planilha acaba fazendo triagem na mão: ler a linha, decidir se vale responder, abrir o CRM, copiar os dados, voltar na planilha e marcar. É lento, não escala e o lead bom esfria enquanto a fila anda.

Automatizar isso com "um prompt e um nó de IA" costuma falhar em três pontos: a IA devolve texto livre que quebra o fluxo, o lead repetido duplica no CRM, e a falha da IA perde a linha para sempre.

## O que faz

1. Lê os leads pendentes de uma aba do Google Sheets.
2. Normaliza os campos (e-mail, telefone em E.164, site, nome, origem).
3. Classifica cada lead com LLM, nota **1 a 10**, justificativa e uma linha de abertura para a conversa.
4. Score **>= 7**: grava o contato no HubSpot e marca a linha como `enviado_crm`.
5. Score **< 7**: marca a linha como `descartado`, com score e justificativa registrados.
6. Falha da IA ou resposta fora do contrato: marca a linha como `erro` e **reprocessa na execução seguinte**.

## Diagrama do fluxo

```
A cada 15 minutos
       |
       v
 Ler leads (Google Sheets)
       |
       v
 Selecionar pendentes  <-- idempotência e deduplicação
       |
       v
 Rota por ação
   |            |              |
   | processar  | duplicado    | erro (sem e-mail)
   v            v              v
 Normalizar   Marcar         Marcar
 campos       duplicado      erro
   |
   v
 Preparar requisição LLM  (JSON Schema estrito)
   |
   v
 Classificar com LLM  (OpenAI, response_format=json_schema)
   |
   v
 Validar resposta do LLM
   |
   v
 Classificação válida?
   |                 |
   | sim             | não
   v                 v
 Score >= 7?      Marcar erro
   |        |
   | sim    | não
   v        v
 Salvar no   Marcar
 HubSpot     descartado
   |
   v
 Marcar enviado ao CRM
```

## Stack

- **n8n** (testado na linha 2.x; usa apenas nós nativos: Schedule, Google Sheets, Code, Switch, IF, HTTP Request)
- **OpenAI Chat Completions** com `response_format: json_schema` e `strict: true`
- **HubSpot CRM API v3** (`/crm/v3/objects/contacts/batch/upsert`)
- **Google Sheets API** via credencial nativa do n8n
- **Node.js** só para os testes (`node tests/run.js`), sem dependências

## Como rodar

### 1. Credenciais

Crie três credenciais no n8n (Credentials → New):

| Credencial | Tipo no n8n | Para quê |
|---|---|---|
| OpenAI | `OpenAiApi` | classificar os leads |
| HubSpot | `HubspotApi` | gravar contato no CRM |
| Google Sheets | `Google Sheets OAuth2` | ler e atualizar a planilha |

HubSpot: use um **Private App** com escopos `crm.objects.contacts.read` e `crm.objects.contacts.write`. A chave de API antiga (`hapikey`) não é mais aceita.

### 2. Planilha

Crie uma aba chamada `Leads` com esta linha de cabeçalho, exatamente estes nomes:

```
email  nome  empresa  cargo  telefone  site  origem  mensagem  status  score  justificativa  linha_abertura  erro  atualizado_em
```

Só as colunas `email` e `status` são obrigatórias para o fluxo rodar; as demais são preenchidas por ele (`status`, `score`, `justificativa`, `linha_abertura`, `erro`, `atualizado_em`).

`status` aceita: `novo`, vazio, `erro` (esses são processados), `enviado_crm`, `descartado`, `duplicado` (esses são ignorados). O `row_number` é gerado pelo próprio n8n ao ler a aba.

`examples/leads.csv` traz 20 leads de exemplo prontos para colar na planilha — inclusive repetidos e com status diferentes, para você ver a deduplicação funcionando.

### 3. Importar

1. No n8n: **Workflows → Import from File** → `workflow.json`.
2. Em **Ler leads**, escolha a planilha e confirme a aba `Leads`.
3. Os nós de atualização (**Marcar enviado ao CRM**, **Marcar descartado**, **Marcar erro**, **Marcar duplicado**) usam a mesma planilha; selecione-a em cada um (o n8n não copia o `documentId` para eles).
4. Em **Classificar com LLM**, selecione a credencial OpenAI. Em **Salvar no HubSpot**, a credencial HubSpot.
5. Rode uma vez no botão **Execute Workflow** e confira o resultado linha por linha.

### 4. Testes

```bash
node tests/run.js
```

Roda os quatro Code nodes fora do n8n, com o mesmo contrato (`$input.all()`, `$('Nó').all()`), sobre os 20 leads de exemplo: idempotência, normalização de campos, montagem do payload com schema estrito, e as nove formas de resposta inválida do LLM.

## Decisões técnicas

**JSON Schema estrito em vez de "pedir JSON no prompt".** O schema vai em `response_format.json_schema` com `strict: true`, então a própria OpenAI garante a forma. O nó de validação ainda confere o contrato, porque `strict` garante estrutura, não regra de negócio: ele rejeita score fora de 1–10, campo vazio, resposta truncada (`finish_reason: length`) e recusa do modelo (`refusal`).

**Chamada HTTP direta no lugar do nó de IA.** O `HTTP Request` para `/v1/chat/completions` custa um nó, deixa o prompt e o schema versionados no repositório (dentro de `code/`) e não depende de sub-nós de LangChain, que mudam de versão com frequência. O prompt fica revisável em diff de git.

**Idempotência em duas camadas.** Na planilha, a seleção ignora qualquer e-mail que já tenha uma linha `enviado_crm` ou `descartado`, e linha `erro` volta para a fila. No CRM, o `batch/upsert` com `idProperty: email` faz o HubSpot criar ou atualizar o contato existente. Rodar o workflow duas vezes não gera contato duplicado.

**Casamento por `row_number`, não por e-mail.** A planilha pode ter a mesma pessoa em duas linhas. Atualizar "a linha com este e-mail" acertaria a errada; `row_number` identifica exatamente a linha lida.

**Duplicado dentro do lote é marcado, não ignorado.** Se o mesmo e-mail aparece em duas linhas pendentes, a primeira é processada e a segunda recebe `status: duplicado` com o motivo, em vez de ficar invisível na planilha.

**Falha do LLM nunca perde o lead.** O nó HTTP não lança erro (`onError: continueRegularOutput` + `neverError`), então a validação roda mesmo com 429/500. A linha é marcada `erro` com o motivo e volta na próxima execução.

**O código dos Code nodes vive em arquivos, não no JSON.** `build/build_workflow.py` injeta `code/*.js` no template e gera o `workflow.json`, e o teste verifica que as duas cópias são idênticas. Sem isso, o JSON importável e o código testado divergem no primeiro ajuste.

**Sem segredo no repositório.** Nenhum ID de planilha, e-mail ou token está no `workflow.json`: a planilha é escolhida na importação e as credenciais vivem no cofre do n8n.

## Estrutura

```
workflow.json               entregável: importável no n8n, sem placeholder
code/01-selecionar-pendentes.js
code/02-normalizar-campos.js
code/03-preparar-requisicao.js
code/04-validar-resposta.js
build/workflow.template.json   template com os nós e conexões
build/build_workflow.py        injeta code/*.js e gera workflow.json
examples/leads.csv             20 leads de exemplo
tests/run.js                   testes dos Code nodes + validação do workflow
```

## O que este repositório não faz

- Não envia mensagem para o lead: ele qualifica e grava. O primeiro contato é seu.
- Não faz enriquecimento de dados (cargo, tamanho de empresa) a partir do site ou do LinkedIn.
- Não controla cota de LLM nem custo por lead.
- Não substitui revisão humana antes de responder um lead.

## Licença

MIT — veja [LICENSE](LICENSE).
