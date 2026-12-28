# Super Store — Headless Serverless E-commerce + IA (Amazon Bedrock) & GEO

* **Loja Online (CloudFront HTTPS):** https://d321eewnd78ty7.cloudfront.net
* **Distribuição CloudFront:** `E1ST9Z8GG4WLHU`
* **API HTTP (API Gateway):** `https://miqoysq99k.execute-api.us-east-2.amazonaws.com`

Aplicação de e-commerce **Headless Serverless** desenvolvida para o **Bootcamp AWS AI FDE for Commerce**, construída com **React + Vite** no front-end, **AWS CDK (TypeScript)** para infraestrutura como código e **Amazon Bedrock (`us-east-2`)** para busca semântica e assistente virtual RAG.

### Resumo do que foi implementado (Desafio 2)

* **Aplicação publicada (CloudFront HTTPS):** https://d321eewnd78ty7.cloudfront.net
* **SEO / GEO para 100% do catálogo:** JSON-LD Schema.org (`OnlineStore` + `ItemList` com todos os 9 `Product` + `Offer` em `BRL`), fallback semântico `<noscript>` injetado no build via plugin Vite, âncoras `#produto-{id}` e `public/robots.txt` liberando crawlers de busca de IA (`OAI-SearchBot` e `*`) enquanto bloqueia bots de treinamento (`GPTBot`, `Google-Extended`).
* **Busca Semântica (`GET /search`):** embeddings de 512 dimensões com `amazon.titan-embed-text-v2:0` no Amazon Bedrock, cache em memória na Lambda e ranqueamento por similaridade de cosseno (com debounce e fallback local no front-end).
* **Chatbot RAG (`POST /chat`):** assistente virtual flutuante integrado ao catálogo real do DynamoDB, ranqueamento semântico (`amazon.titan-embed-text-v2:0`) e geração com grounding estrito via `amazon.nova-lite-v1:0` (`ConverseCommand`).

---

## Arquitetura Atual (Desafio 1 + Desafio 2)

A solução separa completamente a entrega estática, os fluxos síncronos da API, o processamento assíncrono resiliente de pedidos e os serviços de Inteligência Artificial no Amazon Bedrock:

![Diagrama de Arquitetura](docs/arquitetura.png)

| Camada / Fluxo | Componentes AWS | Responsabilidade |
| :--- | :--- | :--- |
| **Entrega Estática (CDN)** | `Cliente` → `Amazon CloudFront (E1ST9Z8GG4WLHU)` → `Amazon S3` | Distribuição global da SPA React/Vite via HTTPS com JSON-LD e `<noscript>` pré-injetados no build. |
| **Síncrono — Catálogo** | `API Gateway (HTTP API)` → `GetProductsFn` → `DynamoDB (ProductsTable)` | Lista o catálogo ordenado (`GET /products`) com seed inicial automático. |
| **Síncrono — Criação de Pedido** | `API Gateway` → `CreateOrderFn` → `DynamoDB (ProductsTable + OrdersTable)` + `EventBridge` | Valida itens/quantidades no servidor, consulta preços autoritativos na `ProductsTable`, grava pedido `PENDENTE` na `OrdersTable` e publica `PedidoCriado` no `SuperStoreOrderBus`. |
| **Síncrono — Consulta de Pedido** | `API Gateway` → `GetOrderFn` → `DynamoDB (OrdersTable)` | Retorna o estado atualizado do pedido por `orderId` (`GET /orders/{id}`), consumido pelo polling do checkout. |
| **Assíncrono — Processamento Resiliente** | `EventBridge (OrderCreatedRule)` → `SQS (OrdersQueue)` (+ `OrdersDlq`) → `ProcessOrderFn` → `DynamoDB (OrdersTable)` | Desacopla e absorve falhas com até 3 tentativas (`maxReceiveCount: 3`), encaminha mensagens com erro persistente para a DLQ e confirma o pedido de forma idempotente (`PROCESSADO_E_CONFIRMADO`). |
| **IA — Busca Semântica** | `API Gateway` → `SearchProductsFn` → `DynamoDB (ProductsTable)` + `Bedrock (Titan Embed v2)` | Gera vetores de 512 dimensões para a query e produtos (com cache em memória) e ranqueia por similaridade de cosseno (`GET /search?q=...`). |
| **IA — Chatbot RAG** | `API Gateway` → `ChatAssistantFn` → `DynamoDB (ProductsTable)` + `Bedrock (Titan Embed v2 + Nova Lite)` | Recupera o catálogo real, ranqueia relevância semântica e gera respostas em português com grounding estrito via `ConverseCommand` (`POST /chat`). |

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

### 4. `GET /search?q=...`
Executa busca semântica sobre o catálogo da `ProductsTable` utilizando embeddings do Amazon Bedrock.

**Exemplo de resposta (`200 OK` para `q=algo para ouvir musica`):**
```json
[
  {
    "id": 1,
    "name": "Fone de Ouvido Bluetooth sem Fio",
    "category": "Eletrônicos",
    "price": 199.9,
    "description": "Som estéreo de alta qualidade com cancelamento de ruído ativo.",
    "image": "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=500&auto=format&fit=crop&q=80",
    "score": 0.4821
  }
]
```

### 5. `POST /chat`
Endpoint do Chatbot RAG integrado ao catálogo real do DynamoDB e ao Amazon Bedrock (`Nova Lite`).

**Exemplo de payload (request):**
```json
{
  "message": "Qual o produto mais barato da loja?",
  "history": [
    { "role": "user", "content": "Olá!" },
    { "role": "assistant", "content": "Olá! Como posso ajudar você hoje na Super Store?" }
  ]
}
```

**Exemplo de resposta (`200 OK`):**
```json
{
  "reply": "O produto mais barato da Super Store é a **Garrafa Térmica de Aço Inox (500ml)**, por **R$ 69,90**.",
  "products": [
    {
      "id": 9,
      "name": "Garrafa Térmica de Aço Inox (500ml)",
      "price": 69.9,
      "category": "Casa",
      "image": "https://images.unsplash.com/photo-1602143407151-7111542de6e8?w=500&auto=format&fit=crop&q=80",
      "score": 0.3124
    }
  ]
}
```

---

## Decisões Técnicas Aplicadas (Desafio 1)

* **Validação estrita no servidor (`createOrder.js`):** removido qualquer spread `...body`; o servidor valida tipos e quantidades (`Number.isInteger(qty) && qty > 0`), consulta a `ProductsTable` para obter preços autoritativos, calcula o total em centavos no back-end, gera o `orderId` via `crypto.randomUUID()` e força `status: "PENDENTE"`.
* **Resiliência com SQS + DLQ (`infra-stack.ts`):** a regra `OrderCreatedRule` do EventBridge envia eventos para a fila `OrdersQueue` configurada com `OrdersDlq` (`maxReceiveCount: 3`, retenção de 14 dias na DLQ), evitando perda de pedidos em falhas transitórias.
* **Idempotência no processamento (`processOrder.js`):** a Lambda consome `event.Records` da SQS (`batchSize: 1`) e executa `UpdateCommand` com `ConditionExpression: 'attribute_exists(orderId) AND #status = :pendente'`. Exceções `ConditionalCheckFailedException` são tratadas sem relançamento para impedir reprocessamento ou envio indevido de duplicatas à DLQ.
* **Polling de status e persistência no front-end (`src/App.jsx`):** o carrinho é persistido no `localStorage` (`superstore_cart_v1`) para sobreviver a recarregamentos da página; após `POST /orders`, o front-end faz polling em `GET /orders/{id}` a cada 2 segundos (até ~20s) exibindo o `orderId` e a transição real de `PENDENTE` para `PROCESSADO_E_CONFIRMADO`.

---

## Desafio 2 — Inteligência Artificial (Amazon Bedrock) e GEO

### Arquitetura de IA no Amazon Bedrock (`us-east-2`)

Todos os recursos de IA operam na região **`us-east-2`** com permissões IAM de menor privilégio (`bedrock:InvokeModel` restrito apenas aos ARNs dos modelos utilizados):

* `arn:aws:bedrock:us-east-2::foundation-model/amazon.titan-embed-text-v2:0`
* `arn:aws:bedrock:us-east-2::foundation-model/amazon.nova-lite-v1:0`

### 1. Busca Semântica (`GET /search` e `infra/lambda/searchProducts.js`)

* **Modelo:** `amazon.titan-embed-text-v2:0` via `InvokeModelCommand` (`@aws-sdk/client-bedrock-runtime`), configurado com `dimensions: 512` e `normalize: true`.
* **Cache em memória:** vetores dos produtos são armazenados no `Map` global `productEmbeddingCache` durante o ciclo de vida da Lambda (ou reutilizados caso o item já tenha `embedding` no DynamoDB), evitando chamadas repetidas ao Bedrock e reduzindo latência/custo.
* **Ranqueamento:** calcula a **similaridade de cosseno** entre o vetor da query `q` e o vetor de cada produto, retornando o catálogo ordenado por relevância com o campo `score`.
* **Integração no front-end (`src/App.jsx`):** debounce de `400ms`, disparo imediato ao pressionar `Enter`, cancelamento de requisições obsoletas com `AbortController`, indicador discreto `"Buscando..."`, badge de relevância nos cards e fallback automático para o filtro local em caso de indisponibilidade.

### 2. Chatbot RAG (`POST /chat`, `infra/lambda/chatAssistant.js` e `src/components/ChatWidget.jsx`)

* **Retrieval & Contexto:** lê os produtos da `ProductsTable` no DynamoDB e envia todos os 9 itens (~250 tokens) ordenados por preço no contexto RAG — permitindo responder com exatidão tanto a buscas por necessidade quanto a perguntas comparativas globais (ex.: *"Qual o produto mais barato da loja?"* → *Garrafa Térmica de Aço Inox (500ml) por R$ 69,90*; *"Qual o mais caro?"* → *Câmera Compacta Digital 4K por R$ 899,90*).
* **Ranqueamento Semântico dos Cards:** utiliza `amazon.titan-embed-text-v2:0` (`dimensions: 512`, `normalize: true`) com cache em memória para calcular o `score` de similaridade semântica e ordenar os cards compactos retornados em `products`.
* **Geração (`ConverseCommand`):** invoca `amazon.nova-lite-v1:0` com `inferenceConfig: { maxTokens: 350, temperature: 0.2 }`, validação de tamanho de mensagem (máx. 500 caracteres) e janela de histórico normalizada (últimas 6 mensagens com alternância estrita `user`/`assistant`).
* **Interface (`src/components/ChatWidget.jsx`):** botão flutuante **Assistente IA** no canto inferior direito, sugestões rápidas de perguntas, indicador `"Digitando..."`, renderização segura de trechos `**negrito**` como `<strong>` (sem asteriscos literais) e cards compactos com ações **Ver** (scroll até `#produto-{id}`) e **+ Sacola**.

### 3. Detalhes do Prompt do Agente (`SYSTEM_PROMPT`)

O texto exato da constante `SYSTEM_PROMPT` definida em `infra/lambda/chatAssistant.js` é:

```text
Você é o assistente virtual de atendimento da loja online Super Store.
Responda sempre em português do Brasil, de forma clara, objetiva, educada e prestativa.
REGRA CRÍTICA (GROUNDING ESTRITO): Baseie suas respostas EXCLUSIVAMENTE nos produtos fornecidos no CONTEXTO DO CATÁLOGO DA SUPER STORE desta conversa.
Nunca invente produtos, preços, promoções, descontos, marcas, prazos de entrega ou especificações técnicas que não estejam explicitamente informados no contexto.
Sempre que recomendar um produto, cite o nome exato do produto e o preço formatado em reais (ex.: R$ 199,90).
Se a pergunta do cliente não tiver relação com a Super Store ou se o produto procurado não existir no catálogo fornecido, informe educadamente que o item não está disponível na loja e, quando fizer sentido, sugira apenas alternativas reais presentes no contexto.
Mantenha respostas concisas e fáceis de ler (no máximo 2 parágrafos curtos ou lista objetiva).
```

**Regras de Grounding e Anti-Alucinação aplicadas:**

* **Fonte fechada de verdade:** o modelo recebe apenas o catálogo real vindo do DynamoDB e é proibido de extrapolar marcas, especificações técnicas, prazos de entrega ou descontos inexistentes.
* **Baixa temperatura (`temperature: 0.2`) e limite de saída (`maxTokens: 350`):** reduzem criatividade indesejada, aumentam determinismo e controlam custo por requisição.
* **Citação exata:** exigir o nome exato e o preço em `R$` permite ao back-end cruzar a resposta com os produtos reais do catálogo para exibir apenas cards coerentes com a recomendação.
* **Tratamento de escopo:** perguntas fora do domínio da loja ou itens ausentes recebem recusa educada, sem invenção de produtos fictícios.

### 4. GEO (Generative Engine Optimization)

* **JSON-LD Schema.org (`src/geoSchema.js` + `vite.config.js`):** injeta no build (`dist/index.html`) um `@graph` com `OnlineStore` e `ItemList` contendo todos os 9 produtos (`Product` + `Offer`, `price` em string decimal, `priceCurrency: "BRL"`, `InStock`, `NewCondition`, sem `brand` inventada) e âncoras `#produto-{id}` sincronizadas em `src/App.jsx`.
* **Fallback `<noscript>`:** gera no build o catálogo completo em HTML semântico (título, categoria, SKU, descrição objetiva e preço em `R$`) para crawlers que não executam JavaScript.
* **`public/robots.txt`:** libera crawlers de busca (`OAI-SearchBot` e `*` com `Allow: /`) e bloqueia bots de treinamento (`GPTBot` e `Google-Extended` com `Disallow: /`).

---

## Limitação Conhecida (Segurança S3 + CloudFront)

A migração do bucket S3 para `BlockPublicAccess.BLOCK_ALL` com **Origin Access Control (OAC)** e a adição de uma `ResponseHeadersPolicy` (cabeçalhos de segurança HTTP) na distribuição CloudFront são a prática recomendada para produção e estão documentadas como evolução pendente.

Essas alterações **não foram aplicadas no deploy atual** devido a uma **Service Control Policy (SCP)** ativa na conta AWS do laboratório, que retorna `Access denied` para operações em `AWS::CloudFront::Distribution` (inclusive impedindo o CloudFormation de ler atributos dinâmicos da distribuição durante atualizações da stack). Por esse motivo, a definição do bucket S3 e da distribuição CloudFront foi preservada intacta e os outputs relacionados ao CloudFront usam valores fixos em `infra/lib/infra-stack.ts`.

---

## Como Executar, Testar, Fazer Deploy e Destroy

### 1. Front-end local e build de produção
```bash
git clone https://github.com/Kaleu-Victor/super-store.git
cd super-store
npm install

# Rodar em desenvolvimento local (Vite)
npm run dev

# Gerar build de produção em dist/ (injeta JSON-LD + <noscript> e copia robots.txt)
npm run build

# Pré-visualizar o build gerado localmente
npm run preview
```

### 2. Testes unitários da infraestrutura (CDK Assertions) e validação
```bash
# Testes do CDK (SQS/DLQ, 6 Lambdas, IAM Bedrock, EventBridge e rotas HTTP API)
cd infra
npm install
npm test
npm run build

# Build e lint do front-end (na raiz)
cd ..
npm run build
npx eslint src/
```

### 3. Deploy da infraestrutura AWS (CDK)
```bash
cd infra
npm run build
npx cdk diff
npx cdk deploy
```

### 4. Build e publicação do front-end no S3 + invalidação do CloudFront (`E1ST9Z8GG4WLHU`)
Execute a partir da raiz do projeto (`super-store`):

```powershell
npm run build

$BUCKET = aws cloudformation describe-stacks --stack-name InfraStack --region us-east-2 --query "Stacks[0].Outputs[?OutputKey=='SiteBucketName'].OutputValue" --output text
aws s3 sync dist/ "s3://$BUCKET" --delete --region us-east-2

aws cloudfront create-invalidation --distribution-id E1ST9Z8GG4WLHU --paths "/*"
```

### 5. Testes rápidos dos endpoints de IA (PowerShell)
```powershell
# Busca Semântica (GET /search)
Invoke-RestMethod "https://miqoysq99k.execute-api.us-east-2.amazonaws.com/search?q=algo%20para%20ouvir%20musica" | Select-Object id, name, price, score

# Chatbot RAG — comparação global de preço (POST /chat)
$chatBody = @{ message = "Qual o produto mais barato da loja?" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "https://miqoysq99k.execute-api.us-east-2.amazonaws.com/chat" -ContentType "application/json" -Body $chatBody

# Chatbot RAG — recomendação por orçamento (POST /chat)
$budgetBody = @{ message = "Opções de presente até R$ 150" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "https://miqoysq99k.execute-api.us-east-2.amazonaws.com/chat" -ContentType "application/json" -Body $budgetBody
```

### 6. Remover a stack (Destroy)
```bash
cd infra
npx cdk destroy
```
