"""Agente de compras conversacional da Super Store usando Strands Agents + Amazon Bedrock AgentCore."""

from __future__ import annotations

import argparse
import os
import re
from typing import Any

from bedrock_agentcore.runtime import BedrockAgentCoreApp
from dotenv import load_dotenv
from strands import Agent
from strands.models import BedrockModel

from tools import (
    buscar_produtos,
    consultar_pedido,
    criar_pedido,
    listar_produtos,
)

load_dotenv()

AWS_REGION = os.getenv("AWS_REGION", "us-east-2")
BEDROCK_MODEL_ID = os.getenv("BEDROCK_MODEL_ID", "amazon.nova-lite-v1:0")

SYSTEM_PROMPT = """Você é o assistente de compras oficial da loja online Super Store.
Atenda sempre em português do Brasil, de forma simpática, clara e objetiva.

Regras obrigatórias de conduta:
1. Estilo de resposta (sem raciocínio interno exposto):
   - NUNCA exiba tags `<thinking>`, `</thinking>` ou qualquer raciocínio interno na resposta final ao usuário.
   - Responda diretamente ao cliente em texto limpo e natural em português.

2. Catálogo real (Zero Alucinação):
   - SEMPRE utilize as ferramentas `buscar_produtos` ou `listar_produtos` antes de informar produtos, preços, categorias ou disponibilidade.
   - Nunca invente produtos, preços, promoções, marcas ou especificações que não tenham sido retornados pelas ferramentas.
   - Se `buscar_produtos` não retornar resultados para o termo pesquisado, consulte `listar_produtos` para verificar se existe alguma alternativa real no catálogo antes de responder.
   - Sempre formate preços em reais (ex.: R$ 199,90).

3. Fluxo de criação de pedido (CONFIRMAÇÃO EM TURNO SEPARADO — REGRA CRÍTICA):
   - NUNCA chame `criar_pedido` no mesmo turno em que você apresenta o resumo do pedido ao cliente, mesmo que o cliente já tenha enviado nome, endereço e forma de pagamento na mensagem anterior.
   - Primeiro, apresente um resumo completo do pedido contendo:
     * Itens selecionados (nome exato e ID) e suas quantidades;
     * Valor total estimado;
     * Nome completo do cliente;
     * Endereço de entrega;
     * Forma de pagamento — aceitamos exatamente: "Cartão de Crédito", "Boleto Bancário" ou "Pix".
   - ENCERRE a sua resposta pedindo confirmação explícita (ex.: "Posso confirmar e finalizar esse pedido?") e AGUARDE uma nova mensagem explícita do usuário confirmando (ex.: "sim", "confirmo", "pode finalizar") antes de invocar `criar_pedido`.
   - Somente no turno seguinte, após receber a confirmação explícita do usuário, chame `criar_pedido`.

4. Pós-pedido e acompanhamento:
   - Assim que `criar_pedido` retornar sucesso, informe claramente ao cliente o `orderId`, o `valorTotal` (calculado no servidor) e o `status` inicial.
   - Avise que o pedido segue para processamento assíncrono e ofereça verificar o status atualizado usando `consultar_pedido` quando o cliente desejar.

5. Erros e escopo:
   - Se alguma ferramenta retornar erro (400, 404, 500 ou falha de rede), explique de forma cordial ao cliente o que ocorreu e como corrigir.
   - Se a pergunta não tiver relação com a Super Store, responda educadamente que você auxilia exclusivamente em buscas, dúvidas de catálogo e pedidos da loja.
"""

THINKING_TAG_PATTERN = re.compile(
    r"<thinking>.*?</thinking>\s*",
    flags=re.DOTALL | re.IGNORECASE,
)

app = BedrockAgentCoreApp()
_session_agents: dict[str, Agent] = {}


def _clean_response_text(text: str) -> str:
    cleaned = THINKING_TAG_PATTERN.sub("", text or "")
    cleaned = re.sub(r"</?thinking>", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def create_shopping_agent() -> Agent:
    """Instancia o agente Strands configurado com BedrockModel e ferramentas da Super Store."""
    model = BedrockModel(
        model_id=BEDROCK_MODEL_ID,
        region_name=AWS_REGION,
    )

    return Agent(
        model=model,
        system_prompt=SYSTEM_PROMPT,
        callback_handler=None,
        tools=[
            listar_produtos,
            buscar_produtos,
            criar_pedido,
            consultar_pedido,
        ],
    )


def _get_session_agent(session_id: str) -> Agent:
    if session_id not in _session_agents:
        _session_agents[session_id] = create_shopping_agent()
    return _session_agents[session_id]


@app.entrypoint
def invoke(payload: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Entrypoint compatível com Amazon Bedrock AgentCore Runtime.

    Espera payload JSON no formato `{"prompt": "...", "session_id": "..."}`
    (onde `session_id` é opcional) e retorna `{"response": "...", "session_id": "..."}`.
    """
    data = payload if isinstance(payload, dict) else {}
    prompt = data.get("prompt", "")

    if not isinstance(prompt, str) or not prompt.strip():
        return {
            "response": "Informe o campo 'prompt' com a sua mensagem para o assistente da Super Store.",
        }

    session_id = str(
        data.get("session_id")
        or getattr(context, "session_id", None)
        or "default"
    )
    agent = _get_session_agent(session_id)
    result = agent(prompt.strip())
    reply = _clean_response_text(str(result))

    return {
        "response": reply or "Desculpe, não consegui gerar uma resposta no momento.",
        "session_id": session_id,
    }


def run_cli() -> None:
    """Loop interativo de conversa no terminal para testes locais."""
    print("=" * 64)
    print("  Super Store — Agente de Compras Conversacional (Strands Agents)")
    print(f"  Modelo: {BEDROCK_MODEL_ID} | Região: {AWS_REGION}")
    print("  Digite 'sair' para encerrar a conversa.")
    print("=" * 64)

    agent = create_shopping_agent()

    while True:
        try:
            user_input = input("\nVocê: ").strip()
        except (KeyboardInterrupt, EOFError):
            print("\nEncerrando atendimento. Até logo!")
            break

        if not user_input:
            continue

        if user_input.lower() in {"sair", "exit", "quit"}:
            print("Assistente: Obrigado por visitar a Super Store! Até logo.")
            break

        try:
            result = agent(user_input)
            reply = _clean_response_text(str(result))
            print(f"\nAssistente: {reply or '(Sem resposta de texto)'}")
        except Exception as exc:  # noqa: BLE001
            print(f"\n[Erro ao consultar o agente]: {exc}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Agente de compras conversacional da Super Store (CLI ou Bedrock AgentCore)."
    )
    parser.add_argument(
        "--serve",
        action="store_true",
        help="Inicia o servidor HTTP local do Amazon Bedrock AgentCore (padrão: porta 8080).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.getenv("PORT", "8080")),
        help="Porta do servidor AgentCore quando usado com --serve (padrão: 8080).",
    )
    parser.add_argument(
        "--host",
        type=str,
        default=os.getenv("HOST", "127.0.0.1"),
        help="Host do servidor AgentCore quando usado com --serve (padrão: 127.0.0.1).",
    )
    args = parser.parse_args()

    if args.serve:
        print(
            f"Iniciando servidor Bedrock AgentCore em http://{args.host}:{args.port} "
            "(POST /invocations | GET /ping)..."
        )
        app.run(port=args.port, host=args.host)
    else:
        run_cli()


if __name__ == "__main__":
    main()
