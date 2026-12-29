# Super Store — Agente de Compras Conversacional (Strands Agents + Bedrock AgentCore)

Pasta isolada contendo o agente conversacional da **Super Store** construído com **Strands Agents** e preparado para empacotamento/execução no **Amazon Bedrock AgentCore**, consumindo diretamente a API REST/HTTP já publicada da loja.

## Arquitetura e Integração com a API

O agente utiliza o modelo `amazon.nova-lite-v1:0` no Amazon Bedrock (`us-east-2`) e se comunica com o API Gateway existente (`SUPERSTORE_API_URL`, padrão `https://miqoysq99k.execute-api.us-east-2.amazonaws.com`) por meio de 4 ferramentas (`@tool`) definidas em `tools.py`:

| Ferramenta (`@tool`) | Endpoint da Super Store | Responsabilidade |
| :--- | :--- | :--- |
| `listar_produtos()` | `GET /products` | Consulta o catálogo completo da `ProductsTable` no DynamoDB. |
| `buscar_produtos(query)` | `GET /search?q=...` | Executa a busca semântica híbrida (Bedrock Titan v2 + boost de sinônimos). |
| `criar_pedido(itens, nome_cliente, endereco_cliente, forma_pagamento)` | `POST /orders` | Registra um novo pedido após confirmação explícita do cliente (preços validados no servidor). |
| `consultar_pedido(order_id)` | `GET /orders/{id}` | Consulta o status atualizado do pedido (`PENDENTE` → `PROCESSADO_E_CONFIRMADO`). |

## Pré-requisitos

* Python 3.11+ (recomendado 3.11–3.13 caso alguma dependência nativa ainda não possua wheel pré-compilada para versões mais novas).
* Credenciais AWS configuradas no ambiente (`aws configure` ou variáveis `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN`) com permissão `bedrock:InvokeModel` / `bedrock:Converse` na região `us-east-2`.

## Instalação e Execução Local

### Windows (PowerShell)
```powershell
cd agent
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install --upgrade pip
pip install -r requirements.txt
python agent.py
```

### Linux / macOS
```bash
cd agent
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
python agent.py
```

## Variáveis de Ambiente (Opcional)

Você pode criar um arquivo `agent/.env` para sobrescrever os padrões:

```env
AWS_REGION=us-east-2
BEDROCK_MODEL_ID=amazon.nova-lite-v1:0
SUPERSTORE_API_URL=https://miqoysq99k.execute-api.us-east-2.amazonaws.com
```

## Exemplo de Fluxo de Conversa para Teste

1. *"Quais produtos vocês têm para corrida?"* → aciona `buscar_produtos("corrida")`.
2. *"Quero comprar 1 Tênis Casual Urban Confort e 1 Garrafa Térmica."* → o agente pede nome, endereço e forma de pagamento e mostra o resumo para confirmação.
3. *"Pode confirmar! Nome: Kaléu Victor, Endereço: Rua Principal, 100, Pagamento: Pix."* → aciona `criar_pedido(...)` e retorna `orderId`, `valorTotal` e `status`.
4. *"Pode consultar o status do meu pedido?"* → aciona `consultar_pedido(order_id)` e mostra a confirmação processada via EventBridge + SQS.
