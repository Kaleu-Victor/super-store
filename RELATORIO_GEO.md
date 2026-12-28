# Relatório Técnico — Workshop de GEO (Generative Engine Optimization)

**Projeto:** Super Store (Headless Serverless E-commerce)  
**URL de Produção (CloudFront):** `https://d321eewnd78ty7.cloudfront.net/`  
**Distribuição CloudFront:** `E1ST9Z8GG4WLHU`  
**Stack Front-end:** React 19 + Vite 8 (SPA hospedada em Amazon S3 + CloudFront)

---

## 1. Objetivo e Diagnóstico Inicial

Em aplicações **SPA (Single Page Application)** construídas com React + Vite, o HTML inicial entregue pela CDN costuma conter apenas `<div id="root"></div>`, dependendo da execução de JavaScript e chamadas `fetch` assíncronas (`GET /products`) para renderizar o catálogo.

Esse modelo gera três barreiras diretas para **GEO (Generative Engine Optimization)** e motores de resposta baseados em IA:

1. **Crawlers sem execução de JavaScript:** agentes de busca generativa (como `OAI-SearchBot`, `PerplexityBot` e `ClaudeBot`) frequentemente leem apenas o HTML estático retornado pela borda (CloudFront), encontrando uma página vazia se não houver dados estruturados e fallback estático no `index.html`.
2. **Ausência de grafo estruturado completo:** inicialmente havia apenas um único `Product` estático (`id: 1`), deixando 8 dos 9 produtos invisíveis para mecanismos generativos.
3. **Risco de alucinação por ausência de dados objetivos:** descrições excessivamente promocionais ou campos inventados (como `brand` inexistente) prejudicam a confiabilidade factual na recomendação por LLMs.

---

## 2. Otimizações de GEO Implementadas

### 2.1. Dados Estruturados Schema.org em JSON-LD (`src/geoSchema.js`)

O módulo `src/geoSchema.js` centraliza a construção do grafo semântico Schema.org (`@context: "https://schema.org"`) em formato `@graph`, composto por:

* **`OnlineStore` (`@id: https://d321eewnd78ty7.cloudfront.net/#store`):** identifica oficialmente a loja (`name`, `url`, `description`), servindo como referência `seller` para todas as ofertas.
* **`ItemList` (`@id: https://d321eewnd78ty7.cloudfront.net/#catalogo`):** expõe `numberOfItems: 9` e a lista ordenada `itemListElement` contendo todos os **9 produtos** do catálogo (`id: 1` a `9`), cada um modelado como `ListItem` → `Product` + `Offer`.

#### Campos padronizados e política de Zero Alucinação

| Propriedade Schema.org | Valor / Regra aplicada | Origem |
| :--- | :--- | :--- |
| `@type` | `"Product"` e `offers.@type: "Offer"` | Schema.org |
| `@id` / `url` | `https://d321eewnd78ty7.cloudfront.net/#produto-{id}` | Derivado de `id` |
| `name` | Nome comercial exato do catálogo | `public/products.json` / DynamoDB |
| `sku` | String do identificador (`"1"` a `"9"`) | `id` |
| `category` / `additionalProperty` | Categoria real (`Eletrônicos`, `Calçados`, `Acessórios`, `Casa`) | `category` |
| `description` | Descrição técnica objetiva sem adjetivos vazios (mapeamento `OBJECTIVE_DESCRIPTIONS`) | Sanitizada a partir do catálogo real |
| `image` | URL oficial da imagem do produto | `image` |
| `offers.price` | String decimal com ponto e 2 casas (`"199.90"`, `"69.90"`, etc.) | `Number(price).toFixed(2)` |
| `offers.priceCurrency` | `"BRL"` | Moeda real da loja |
| `offers.availability` | `"https://schema.org/InStock"` | Estado de disponibilidade |
| `offers.itemCondition` | `"https://schema.org/NewCondition"` | Condição do item |
| `brand` | **Omitido propositalmente** | Nenhum produto possui marca cadastrada — evita alucinação |

Além disso, `serializeJsonLd()` escapa `<` como `\u003c` para impedir quebra acidental da tag `<script type="application/ld+json">`.

---

### 2.2. Injeção Estática no Build (`vite.config.js` + `index.html`)

Para resolver a limitação de renderização client-side (CSR) sem migrar para SSR nem alterar a infraestrutura S3 + CloudFront, foi criado o plugin `geoCatalogPlugin()` em `vite.config.js`:

* Durante o hook `transformIndexHtml` (tanto em `npm run dev` quanto em `npm run build`), o plugin lê `public/products.json` (fonte única de verdade).
* Substitui `<!-- GEO_CATALOG_JSONLD -->` no `<head>` do `index.html` pela tag `<script id="geo-catalog-jsonld" type="application/ld+json">` contendo o `@graph` completo dos 9 produtos.
* Substitui `<!-- GEO_CATALOG_NOSCRIPT -->` no `<body>` por um bloco `<noscript>` semântico gerado por `buildCatalogNoscriptHtml()`.

Como resultado, `dist/index.html` (~18,5 kB) já sai do build pronto para consumo direto por qualquer crawler HTTP, mesmo sem execução de JavaScript.

---

### 2.3. Fallback Semântico `<noscript>` para Crawlers sem JavaScript

O bloco `<noscript>` injetado em `dist/index.html` expõe uma estrutura HTML5 limpa (`<main>`, `<h1>`, `<section aria-label="Catálogo completo de produtos">`, `<ul>`, `<li>`, `<article id="produto-{id}">`) contendo, para cada um dos 9 itens:

* Título com link de âncora (`<a href="https://d321eewnd78ty7.cloudfront.net/#produto-{id}">`).
* Categoria, SKU e status de disponibilidade (`Em estoque`).
* Descrição objetiva.
* Preço formatado em reais (`R$ 199,90`).

---

### 2.4. Metadados de Identidade, Idioma e Open Graph (`index.html`)

No `<head>` de `index.html` foram configurados:

* `<html lang="pt-BR">` declarando explicitamente o idioma da página.
* `<title>Super Store — Catálogo de Produtos</title>` e `<meta name="description">` resumindo os 9 produtos em 4 categorias (`Eletrônicos`, `Calçados`, `Acessórios` e `Casa`).
* `<link rel="canonical" href="https://d321eewnd78ty7.cloudfront.net/" />`.
* Metadados Open Graph completos (`og:title`, `og:description`, `og:type="website"`, `og:url`, `og:site_name`, `og:locale="pt_BR"`) para exibição correta de título, descrição e preview em chats e buscadores.

---

### 2.5. Governança de Crawlers de IA (`public/robots.txt`)

O arquivo `public/robots.txt` define explicitamente a política de acesso para buscadores generativos versus bots de treinamento de modelos:

```txt
User-agent: OAI-SearchBot
Allow: /

User-agent: GPTBot
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: *
Allow: /
```

**Estratégia aplicada:**

* **`OAI-SearchBot` (`Allow: /`):** liberado explicitamente para indexação e citação do catálogo em respostas de busca generativa (ChatGPT Search).
* **`User-agent: *` (`Allow: /`):** libera buscadores tradicionais e demais crawlers de busca generativa (como `PerplexityBot` e `ClaudeBot`) que respeitam a diretiva curinga para recuperação de conteúdo e citações em tempo real.
* **`GPTBot` e `Google-Extended` (`Disallow: /`):** bloqueados explicitamente para restringir a coleta automatizada voltada ao treinamento de modelos fundacionais sem comprometer a visibilidade em busca generativa.

---

### 2.6. Deep-Linking `#produto-{id}`, Sincronização Dinâmica e UI Semântica (`src/App.jsx` e `src/App.css`)

* **Âncoras individuais por produto:** cada card de produto no catálogo é renderizado como `<article id="produto-{product.id}" className="product-card">`, mantendo correspondência 1:1 com as URLs `https://d321eewnd78ty7.cloudfront.net/#produto-{id}` declaradas no JSON-LD e no `<noscript>`.
* **Navegação direta por hash:** ao carregar a aplicação com `#produto-{id}` na URL (ou ao clicar em **Ver** em uma recomendação do `ChatWidget`), o `src/App.jsx` executa scroll suave diretamente até o card correspondente.
* **Sincronização leve em runtime:** quando `GET /products` retorna os dados atualizados do DynamoDB, um `useEffect` em `src/App.jsx` atualiza in-place o conteúdo de `<script id="geo-catalog-jsonld">` usando o mesmo `buildCatalogJsonLd(products)`, garantindo consistência entre o HTML estático e eventuais alterações no banco.
* **HTML semântico e acessibilidade (`src/App.jsx` / `src/App.css`):** uso consistente de landmarks (`<header>`, `<nav>`, `<main>`, `<section>`, `<article>`, `<footer>`), atributos `aria-label`, `aria-live="polite"`, `role="dialog"` nos modais/drawers e `alt` descritivo em todas as imagens.

---

## 3. Publicação no S3 e Invalidação de Cache no CloudFront (`E1ST9Z8GG4WLHU`)

Como o Amazon CloudFront faz cache de borda dos arquivos estáticos (incluindo `index.html` e `robots.txt`), toda atualização de GEO exige sincronizar `dist/` no bucket S3 e invalidar a distribuição `E1ST9Z8GG4WLHU`:

```powershell
# 1. Gerar o bundle de produção com JSON-LD completo e <noscript> injetados
npm run build

# 2. Sincronizar dist/ com o bucket S3 da stack
$BUCKET = aws cloudformation describe-stacks --stack-name InfraStack --region us-east-2 --query "Stacks[0].Outputs[?OutputKey=='SiteBucketName'].OutputValue" --output text
aws s3 sync dist/ "s3://$BUCKET" --delete --region us-east-2

# 3. Invalidar o cache na distribuição CloudFront E1ST9Z8GG4WLHU
aws cloudfront create-invalidation --distribution-id E1ST9Z8GG4WLHU --paths "/*"
```

---

## 4. Checklist de Validação Pós-Deploy

1. **HTML estático e JSON-LD sem JS:**
   ```powershell
   (Invoke-WebRequest "https://d321eewnd78ty7.cloudfront.net/").Content -match 'application/ld\+json'
   ```
2. **Diretivas de `robots.txt`:**
   ```powershell
   (Invoke-WebRequest "https://d321eewnd78ty7.cloudfront.net/robots.txt").Content
   ```
3. **Validação de Dados Estruturados:** colar `https://d321eewnd78ty7.cloudfront.net/` no **Schema Markup Validator** (`validator.schema.org`) ou **Google Rich Results Test**, confirmando `OnlineStore`, `ItemList` com 9 itens, preços em `BRL` (`"199.90"`, etc.), `InStock`, `NewCondition` e zero erros de sintaxe.
4. **Deep-linking:** abrir `https://d321eewnd78ty7.cloudfront.net/#produto-9` e confirmar o scroll automático até a `Garrafa Térmica de Aço Inox (500ml)`.
