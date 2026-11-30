## 🌐 Acesse o projeto

* 🔗 **Loja Online (CloudFront HTTPS):** https://d321eewnd78ty7.cloudfront.net
* 🔗 **API Back-end (API Gateway HTTP):** https://miqoysq99k.execute-api.us-east-2.amazonaws.com

A aplicação está hospedada na **AWS** utilizando **Amazon S3 + Amazon CloudFront** para entrega global via HTTPS e back-end **100% Serverless orientado a eventos**.

---

# 🛍️ Super Store ⚡

Uma aplicação de e-commerce headless serverless desenvolvida como desafio do **Bootcamp AWS AI FDE for Commerce**.

O projeto foi construído com **React + Vite** no front-end e provisionado na AWS com **AWS CDK (TypeScript)**, aplicando o conceito de **Headless Commerce** com separação completa entre interface, API REST/HTTP, processamento síncrono e fluxo assíncrono orientado a eventos.

## 🎯 Sobre o projeto

A **Super Store** aplica na prática uma arquitetura cloud moderna e desacoplada para e-commerce:

* **Camada de Apresentação & CDN:** O front-end React é armazenado no **Amazon S3** e distribuído globalmente com cache na borda e HTTPS pelo **Amazon CloudFront**.
* **Catálogo Dinâmico:** Os produtos são consultados em tempo real no **Amazon DynamoDB** (`ProductsTable`) por meio do **Amazon API Gateway** e da função **AWS Lambda** (`getProducts`).
* **Checkout Orientado a Eventos:** Ao finalizar um pedido, a API aciona a Lambda `createOrder`, que registra o pedido com status `PENDENTE` na tabela `OrdersTable` e publica o evento `PedidoCriado` no **Amazon EventBridge**. De forma assíncrona, uma regra dispara a Lambda `processOrder` para processar e confirmar o pedido (`PROCESSADO_E_CONFIRMADO`).

## 🏗️ Arquitetura da Solução

![Diagrama de Arquitetura](docs/arquitetura.png)

### Separação de Fluxos (Síncrono vs. Assíncrono)

| Fluxo | Caminho na Arquitetura | Responsabilidade |
| :--- | :--- | :--- |
| **Entrega Estática (CDN)** | `Cliente` → `CloudFront` → `S3` | Entrega global da SPA React/Vite sobre HTTPS com cache e invalidação sob demanda. |
| **Síncrono (Catálogo)** | `Cliente` → `API Gateway` → `getProducts` → `DynamoDB (ProductsTable)` | Consulta imediata dos produtos disponíveis na vitrine (`GET /products`). |
| **Síncrono (Checkout)** | `Cliente` → `API Gateway` → `createOrder` → `DynamoDB (OrdersTable)` + `EventBridge` | Valida o carrinho, grava o pedido como `PENDENTE` e emite o evento `PedidoCriado` (`POST /orders`). |
| **Assíncrono (Processamento)** | `EventBridge (SuperStoreOrderBus)` ⇢ `processOrder` ⇢ `DynamoDB (OrdersTable)` | Consome o evento em segundo plano e atualiza o status final para `PROCESSADO_E_CONFIRMADO`. |

## ✨ Funcionalidades

* 🔎 Busca de produtos por nome e descrição
* 🏷️ Filtro por categoria
* 🛒 Carrinho de compras interativo com persistência
* ➕ Controle de quantidade e remoção de itens
* 💰 Cálculo automático do valor total
* 📦 Fluxo completo de checkout integrado à API na AWS
* ⚡ Processamento assíncrono de pedidos via EventBridge
* 🧾 Retorno e visualização do payload do pedido registrado
* 📱 Interface responsiva
* 📺 Página `/como-fiz` com documentação e apresentação técnica

## 🎥 Página `/como-fiz`

Além da loja virtual, o projeto possui uma página dedicada chamada **`/como-fiz`**, criada para apresentar o desenvolvimento e as decisões técnicas tomadas durante o desafio:

* 🎬 **Vídeo de apresentação**
* 🧠 Explicação do funcionamento do código e da arquitetura
* 🛒 Demonstração do fluxo completo de compra e checkout
* ☁️ Discussão dos conceitos de nuvem e respostas às questões do desafio

## 🧩 Tecnologias utilizadas

* **Front-end:** JavaScript, React, Vite, CSS3
* **CDN & Hospedagem:** Amazon CloudFront + Amazon S3 (Static Website Hosting)
* **API & Compute:** Amazon API Gateway (HTTP API) + AWS Lambda (Node.js 24)
* **Mensageria / Eventos:** Amazon EventBridge (`SuperStoreOrderBus`)
* **Banco de Dados:** Amazon DynamoDB (`ProductsTable` e `OrdersTable` On-Demand)
* **Infraestrutura como Código (IaC):** AWS CDK (TypeScript)

## 🛒 Fluxo de compra

1. Navegar pelo catálogo carregado via `GET /products`.
2. Pesquisar produtos ou filtrar por categoria.
3. Adicionar itens ao carrinho e ajustar quantidades.
4. Avançar para o checkout e preencher os dados de entrega e pagamento.
5. Finalizar o pedido (`POST /orders`), gravando no DynamoDB e disparando o processamento assíncrono no EventBridge.

## 🚀 Como executar e implantar

### 1. Executar o Front-end localmente

```bash
git clone https://github.com/Kaleu-Victor/super-store.git
cd super-store
npm install
npm run dev