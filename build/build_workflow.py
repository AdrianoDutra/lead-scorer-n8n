#!/usr/bin/env python3
"""Gera workflow.json a partir de build/workflow.template.json + code/*.js.

O corpo dos Code nodes vive em code/*.js (versionado, testável) e é injetado
aqui, para nunca haver duas cópias divergentes da mesma lógica.
"""
import json
import pathlib
import sys

RAIZ = pathlib.Path(__file__).resolve().parent.parent
TEMPLATE = RAIZ / "build" / "workflow.template.json"
SAIDA = RAIZ / "workflow.json"

# nome do node no template -> arquivo com o corpo do Code node
CODIGO = {
    "Selecionar pendentes": "code/01-selecionar-pendentes.js",
    "Normalizar campos": "code/02-normalizar-campos.js",
    "Preparar requisição LLM": "code/03-preparar-requisicao.js",
    "Validar resposta do LLM": "code/04-validar-resposta.js",
}


def main() -> int:
    template = json.loads(TEMPLATE.read_text(encoding="utf-8"))

    for node in template["nodes"]:
        alvo = CODIGO.get(node["name"])
        if alvo is None:
            continue
        corpo = (RAIZ / alvo).read_text(encoding="utf-8").rstrip() + "\n"
        node["parameters"] = {
            "mode": "runOnceForAllItems",
            "jsCode": corpo,
        }

    # Checagem: nenhum Code node ficou vazio e nenhum placeholder sobrou.
    for node in template["nodes"]:
        if node["type"] == "n8n-nodes-base.code" and not node["parameters"].get("jsCode"):
            print(f"ERRO: Code node sem código: {node['name']}", file=sys.stderr)
            return 1

    texto = json.dumps(template, ensure_ascii=False, indent=2) + "\n"
    for proibido in ("TODO", "COLE_AQUI", "SEU_", "xxx", "<your"):
        if proibido.lower() in texto.lower():
            print(f"ERRO: placeholder encontrado no workflow: {proibido}", file=sys.stderr)
            return 1

    SAIDA.write_text(texto, encoding="utf-8")
    print(f"ok: {SAIDA} ({len(template['nodes'])} nodes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
