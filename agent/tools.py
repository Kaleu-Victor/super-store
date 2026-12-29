"""Ferramentas (tools) do agente de compras Super Store para Strands Agents."""

from __future__ import annotations

import json
import os
from typing import Any
from urllib.parse import quote

import requests
from dotenv import load_dotenv
from strands import tool

load_dotenv()

BASE_URL = os.getenv(
    "SUPERSTORE_API_URL",
    "https://miqoysq99k.execute-api.us-east-2.amazonaws.com",
).rstrip("/")

REQUEST_TIMEOUT_SECONDS = 15

ALLOWED_PAYMENTS = (
    "Cartão de Crédito",
    "Boleto Bancário",
    "Pix",
)


def _format_json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _extract_api_error(response: requests.Response) -> str:
    try:
        payload = response.json()
        if isinstance(payload, dict) and payload.get("error"):
            return str(payload["error"])
    except ValueError:
        pass
    return response.text.strip() or f"HTTP {response.status_code}"


def _handle_http_response(response: requests.Response, action: str) -> str:
    if 200 <= response.status_code < 300:
        try:
            return _format_json(response.json())
        except ValueError:
            return response.text

    detail = _extract_api_error(response)

    if response.status_code == 400:
        return f"Erro de validação (400) ao {action}: {detail}"
    if response.status_code == 404:
        return f"Recurso não encontrado (404) ao {action}: {detail}"
    if response.status_code >= 500:
        return (
            f"Erro interno no servidor ({response.status_code}) ao {action}: {detail}. "
            "Peça ao cliente para tentar novamente em instantes."
        )

    return f"Erro HTTP {response.status_code} ao {action}: {detail}"


@tool
def listar_produtos() -> str:
    """Lista todos os produtos disponíveis no catálogo da Super Store.

    Use esta ferramenta para consultar o catálogo completo, conferir categorias,
    comparar preços ou verificar todos os itens disponíveis na loja.

    Returns:
        JSON formatado com a lista de produtos (id, name, category, price, description, image).
    """
    try:
        response = requests.get(
            f"{BASE_URL}/products",
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        return _handle_http_response(response, "listar produtos")
    except requests.Timeout:
        return "Tempo esgotado ao consultar o catálogo da Super Store. Tente novamente."
    except requests.RequestException as exc:
        return f"Erro de comunicação ao listar produtos: {exc}"


@tool
def buscar_produtos(query: str) -> str:
    """Busca produtos na Super Store usando busca semântica híbrida (Bedrock + palavras-chave).

    Use esta ferramenta quando o cliente descrever uma necessidade, caso de uso
    ou produto específico (ex.: "corrida", "ouvir música", "trabalho com notebook",
    "itens de praia").

    Args:
        query: Termo ou frase descrevendo o produto ou necessidade do cliente.

    Returns:
        JSON formatado com os produtos encontrados ordenados por relevância (incluindo score).
    """
    cleaned_query = (query or "").strip()
    if not cleaned_query:
        return "Erro de validação: informe um termo de busca não vazio para pesquisar produtos."

    try:
        response = requests.get(
            f"{BASE_URL}/search",
            params={"q": cleaned_query},
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        result = _handle_http_response(response, f"buscar produtos por '{cleaned_query}'")
        if response.status_code == 200:
            try:
                parsed = response.json()
                if isinstance(parsed, list) and len(parsed) == 0:
                    return (
                        f"Nenhum produto encontrado para '{cleaned_query}'. "
                        "Você pode usar listar_produtos() para conferir todo o catálogo disponível."
                    )
            except ValueError:
                pass
        return result
    except requests.Timeout:
        return "Tempo esgotado ao executar a busca de produtos. Tente novamente."
    except requests.RequestException as exc:
        return f"Erro de comunicação ao buscar produtos: {exc}"


@tool
def criar_pedido(
    itens: list[dict[str, Any]],
    nome_cliente: str,
    endereco_cliente: str,
    forma_pagamento: str,
) -> str:
    """Cria um novo pedido na Super Store após confirmação explícita do cliente.

    Os preços e o valor total são calculados exclusivamente no servidor a partir do
    catálogo real no DynamoDB.

    Args:
        itens: Lista de dicionários no formato [{"id": 1, "quantidade": 2}].
            Cada item deve conter `id` (inteiro positivo) e `quantidade` (inteiro > 0).
        nome_cliente: Nome completo do cliente.
        endereco_cliente: Endereço completo de entrega.
        forma_pagamento: Deve ser exatamente "Cartão de Crédito", "Boleto Bancário" ou "Pix".

    Returns:
        JSON formatado com os dados do pedido criado (orderId, status, valorTotal, itens, criadoEm).
    """
    nome = (nome_cliente or "").strip()
    endereco = (endereco_cliente or "").strip()

    if not nome or not endereco:
        return (
            "Erro de validação: nome_cliente e endereco_cliente são obrigatórios "
            "e não podem estar vazios."
        )

    if forma_pagamento not in ALLOWED_PAYMENTS:
        return (
            f"Erro de validação: forma_pagamento inválida ('{forma_pagamento}'). "
            f"Use exatamente uma das opções aceitas: {', '.join(ALLOWED_PAYMENTS)}."
        )

    if not isinstance(itens, list) or len(itens) == 0:
        return "Erro de validação: o pedido deve conter uma lista não vazia de itens."

    normalized_items: list[dict[str, int]] = []
    for idx, item in enumerate(itens, start=1):
        if not isinstance(item, dict):
            return f"Erro de validação: o item #{idx} deve ser um objeto com 'id' e 'quantidade'."

        raw_id = item.get("id", item.get("productId"))
        raw_qty = item.get("quantidade", item.get("quantity"))

        if isinstance(raw_id, bool) or not isinstance(raw_id, int) or raw_id <= 0:
            return (
                f"Erro de validação: o item #{idx} deve possuir um 'id' inteiro positivo "
                f"(recebido: {raw_id!r})."
            )

        if isinstance(raw_qty, bool) or not isinstance(raw_qty, int) or raw_qty <= 0:
            return (
                f"Erro de validação: o item #{idx} (id={raw_id}) deve possuir 'quantidade' "
                f"inteira maior que zero (recebido: {raw_qty!r})."
            )

        normalized_items.append({"id": raw_id, "quantidade": raw_qty})

    payload = {
        "cliente": {
            "nome": nome,
            "endereco": endereco,
        },
        "formaPagamento": forma_pagamento,
        "itens": normalized_items,
    }

    try:
        response = requests.post(
            f"{BASE_URL}/orders",
            json=payload,
            headers={"Content-Type": "application/json"},
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        return _handle_http_response(response, "criar pedido")
    except requests.Timeout:
        return "Tempo esgotado ao registrar o pedido na API. Tente novamente."
    except requests.RequestException as exc:
        return f"Erro de comunicação ao criar pedido: {exc}"


@tool
def consultar_pedido(order_id: str) -> str:
    """Consulta o status e os detalhes de um pedido existente pelo seu orderId.

    Use esta ferramenta para acompanhar o processamento assíncrono do pedido
    (transição de PENDENTE para PROCESSADO_E_CONFIRMADO).

    Args:
        order_id: Código do pedido (ex.: "PED-9F3C2A10-4D8B-4B7E-9A12-3F5D7E8A1C2B").

    Returns:
        JSON formatado com o pedido encontrado no DynamoDB ou mensagem de erro.
    """
    cleaned_id = (order_id or "").strip()
    if not cleaned_id:
        return "Erro de validação: informe o order_id do pedido que deseja consultar."

    encoded_id = quote(cleaned_id, safe="")
    try:
        response = requests.get(
            f"{BASE_URL}/orders/{encoded_id}",
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        return _handle_http_response(response, f"consultar o pedido '{cleaned_id}'")
    except requests.Timeout:
        return "Tempo esgotado ao consultar o pedido. Tente novamente."
    except requests.RequestException as exc:
        return f"Erro de comunicação ao consultar o pedido: {exc}"
