# Super Store — Headless Serverless E-commerce

* **Loja Online (CloudFront HTTPS):** https://d321eewnd78ty7.cloudfront.net
* **API HTTP (API Gateway):** `https://miqoysq99k.execute-api.us-east-2.amazonaws.com`

Aplicação de e-commerce **Headless Serverless** desenvolvida para o **Bootcamp AWS AI FDE for Commerce**, construída com **React + Vite** no front-end e provisionada na AWS com **AWS CDK (TypeScript)**.

---

## Arquitetura Atual

A solução separa completamente a entrega estática, os fluxos síncronos da API e o processamento assíncrono resiliente de pedidos:

![Diagrama de Arquitetura](docs/arquitetura.png)

| Camada / Fluxo | Componentes AWS | Responsabilidade |
| :--- | :--- | :--- |
| **Entrega Estática (CDN)** | `Cliente` → `Amazon CloudFront` → `Amazon S3` | Distribuição global da SPA React/Vite via HTTPS com cache de borda. |
| **Síncrono — Catálogo** | `API Gateway (HTTP API)` → `GetProductsFn` → `DynamoDB (ProductsTable)` | Lista o catálogo ordenado (`GET /products`) com seed inicial automático. |
| **Síncrono — Criação de Pedido** | `API Gateway` → `CreateOrderFn` → `DynamoDB (ProductsTable + OrdersTable)` + `EventBridge` | Valida itens/quantidades no servidor, consulta preços autoritativos na `ProductsTable`, grava pedido `PENDENTE` na `OrdersTable` e publica `PedidoCriado` no `SuperStoreOrderBus`. |
| **Síncrono — Consulta de Pedido** | `API Gateway` → `GetOrderFn` → `DynamoDB (OrdersTable)` | Retorna o estado atualizado do pedido por `orderId` (`GET /orders/{id}`), consumido pelo polling do checkout. |
| **Assíncrono — Processamento Resiliente** | `EventBridge (OrderCreatedRule)` → `SQS (OrdersQueue)` (+ `OrdersDlq`) → `ProcessOrderFn` → `DynamoDB (OrdersTable)` | Desacopla e absorve falhas com até 3 tentativas (`maxReceiveCount: 3`), encaminha mensagens com erro persistente para a DLQ e confirma o pedido de forma idempotente (`PROCESSADO_E_CONFIRMADO`). |

---

## Endpoints da API

Base URL: `https://miqoysq99k.execute-api.us-east-2.amazonaws.com`

### 1. `GET /products`
Retorna todos os produtos ordenados por `id`.

**Exemplo de resposta (`200 OK`):**
```json
[
  {
    "id": 1,
    "name": "Fone de Ouvido Bluetooth sem Fio",
    "category": "Eletrônicos",
    "price": 199.9,
    "description": "Som estéreo de alta qualidade com cancelamento de ruído ativo.",
    "image": "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=500&auto=format&fit=crop&q=80"
  }
]
```

### 2. `POST /orders`
Cria um novo pedido com validação estrita no servidor. Qualquer preço, total, `orderId` ou `status` enviado pelo cliente é ignorado.

**Exemplo de payload (request):**
```json
{
  "cliente": {
    "nome": "Kaléu Victor",
    "endereco": "Rua Principal, 100"
  },
  "formaPagamento": "Pix",
  "itens": [
    { "id": 1, "quantidade": 2 },
    { "id": 5, "quantidade": 1 }
  ]
}
```

**Exemplo de resposta (`201 Created`):**
```json
{
  "orderId": "PED-9F3C2A10-4D8B-4B7E-9A12-3F5D7E8A1C2B",
  "status": "PENDENTE",
  "cliente": {
    "nome": "Kaléu Victor",
    "endereco": "Rua Principal, 100"
  },
  "formaPagamento": "Pix",
  "itens": [
    {
      "id": 1,
      "nome": "Fone de Ouvido Bluetooth sem Fio",
      "categoria": "Eletrônicos",
      "quantidade": 2,
      "precoUnitario": 199.9,
      "subtotal": 399.8
    },
    {
      "id": 5,
      "nome": "Mochila Executiva Impermeável",
      "categoria": "Acessórios",
      "quantidade": 1,
      "precoUnitario": 129.9,
      "subtotal": 129.9
    }
  ],
  "valorTotal": 529.7,
  "dataPedido": "21/12/2026, 17:40:00",
  "criadoEm": "2026-12-21T20:40:00.000Z"
}
```

* Retorna `400 Bad Request` se o JSON for inválido, a lista de itens estiver vazia ou a quantidade não for um inteiro estritamente maior que `0`.
* Retorna `404 Not Found` se algum `id`/`productId` não existir na `ProductsTable`.

### 3. `GET /orders/{id}`
Consulta um pedido existente na `OrdersTable` pelo `orderId`.

**Exemplo de resposta (`200 OK` após processamento assíncrono):**
```json
{
  "orderId": "PED-9F3C2A10-4D8B-4B7E-9A12-3F5D7E8A1C2B",
  "status": "PROCESSADO_E_CONFIRMADO",
  "valorTotal": 529.7,
  "criadoEm": "2026-12-21T20:40:00.000Z",
  "processadoEm": "2026-12-21T20:40:02.184Z"
}
```

* Retorna `404 Not Found` quando o `orderId` não existe na tabela.

---

## Decisões Técnicas Aplicadas

* **Validação estrita no servidor (`createOrder.js`):** removido qualquer spread `...body`; o servidor valida tipos e quantidades (`Number.isInteger(qty) && qty > 0`), consulta a `ProductsTable` para obter preços autoritativos, calcula o total em centavos no back-end, gera o `orderId` via `crypto.randomUUID()` e força `status: "PENDENTE"`.
* **Resiliência com SQS + DLQ (`infra-stack.ts`):** a regra `OrderCreatedRule` do EventBridge envia eventos para a fila `OrdersQueue` configurada com `OrdersDlq` (`maxReceiveCount: 3`, retenção de 14 dias na DLQ), evitando perda de pedidos em falhas transitórias.
* **Idempotência no processamento (`processOrder.js`):** a Lambda consome `event.Records` da SQS (`batchSize: 1`) e executa `UpdateCommand` com `ConditionExpression: 'attribute_exists(orderId) AND #status = :pendente'`. Exceções `ConditionalCheckFailedException` são tratadas sem relançamento para impedir reprocessamento ou envio indevido de duplicatas à DLQ.
* **Polling de status e persistência no front-end (`src/App.jsx`):** o carrinho é persistido no `localStorage` (`superstore_cart_v1`) para sobreviver a recarregamentos da página; após `POST /orders`, o front-end faz polling em `GET /orders/{id}` a cada 2 segundos (até ~20s) exibindo o `orderId` e a transição real de `PENDENTE` para `PROCESSADO_E_CONFIRMADO`.
* **GEO (Generative Engine Optimization):** plugin do Vite injeta em `dist/index.html` o JSON-LD completo (`@graph` com `OnlineStore` e `ItemList` dos 9 produtos) + fallback semântico `<noscript>` a partir de `public/products.json`, além de diretivas explícitas em `public/robots.txt`.

---

## Limitação Conhecida (Segurança S3 + CloudFront)

A migração do bucket S3 para `BlockPublicAccess.BLOCK_ALL` com **Origin Access Control (OAC)** e a adição de uma `ResponseHeadersPolicy` (cabeçalhos de segurança HTTP) na distribuição CloudFront são a prática recomendada para produção e estão documentadas como evolução pendente.

Essas alterações **não foram aplicadas no deploy atual** devido a uma **Service Control Policy (SCP)** ativa na conta AWS do laboratório, que retorna `Access denied` para operações em `AWS::CloudFront::Distribution` (inclusive impedindo o CloudFormation de ler atributos dinâmicos da distribuição durante atualizações da stack). Por esse motivo, a definição do bucket S3 e da distribuição CloudFront foi preservada intacta e os outputs relacionados ao CloudFront usam valores fixos em `infra/lib/infra-stack.ts`.

---

## Como Executar, Testar, Fazer Deploy e Destroy

### 1. Front-end local
```bash
git clone https://github.com/Kaleu-Victor/super-store.git
cd super-store
npm install
npm run dev
```

### 2. Testes unitários da infraestrutura (CDK Assertions)
```bash
cd infra
npm install
npm test
```

### 3. Deploy da infraestrutura AWS (CDK)
```bash
cd infra
npm run build
npx cdk diff
npx cdk deploy
```

### 4. Build e publicação do front-end no S3 + invalidação do CloudFront
Execute a partir da raiz do projeto (`super-store`):

```powershell
npm run build

$BUCKET = aws cloudformation describe-stacks --stack-name InfraStack --region us-east-2 --query "Stacks[0].Outputs[?OutputKey=='SiteBucketName'].OutputValue" --output text
aws s3 sync dist/ "s3://$BUCKET" --delete --region us-east-2

# Substitua <DISTRIBUTION_ID> pelo ID da distribuição no console do CloudFront (caso sua conta permita invalidação)
aws cloudfront create-invalidation --distribution-id <DISTRIBUTION_ID> --paths "/*"
```

### 5. Remover a stack (Destroy)
```bash
cd infra
npx cdk destroy
```
