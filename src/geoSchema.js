export const SITE_URL = 'https://d321eewnd78ty7.cloudfront.net/';

const OBJECTIVE_DESCRIPTIONS = {
  1: 'Fone de ouvido Bluetooth sem fio com som estéreo e cancelamento de ruído ativo.',
  2: 'Smartwatch esportivo com monitoramento de batimentos cardíacos, sono e notificações.',
  3: 'Câmera compacta digital 4K com lente de alta resolução para fotos e vídeos.',
  4: 'Tênis casual urbano desenvolvido para uso diário.',
  5: 'Mochila executiva impermeável com compartimento acolchoado para notebook de até 15.6 polegadas.',
  6: 'Óculos de sol com proteção UV400 contra raios solares e armação leve.',
  7: 'Cafeteira elétrica programável com jarra de vidro.',
  8: 'Luminária de mesa LED com ajuste de intensidade de luz e temperatura de cor por toque.',
  9: 'Garrafa térmica de aço inox de 500ml que conserva bebidas geladas por 24h e quentes por até 12h.',
};

const getObjectiveDescription = (product) => {
  const mapped = OBJECTIVE_DESCRIPTIONS[Number(product.id)];
  if (mapped) return mapped;
  return String(product.description || product.name || '').trim();
};

const formatSchemaPrice = (price) => Number(price).toFixed(2);

const escapeHtml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formatBrlText = (price) =>
  `R$ ${Number(price).toFixed(2).replace('.', ',')}`;

export function buildCatalogJsonLd(products, siteUrl = SITE_URL) {
  const baseUrl = siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`;
  const storeId = `${baseUrl}#store`;
  const catalogId = `${baseUrl}#catalogo`;

  const sortedProducts = [...products].sort((a, b) => Number(a.id) - Number(b.id));

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'OnlineStore',
        '@id': storeId,
        name: 'Super Store',
        url: baseUrl,
        description:
          'Super Store: loja online de tecnologia, eletrônicos, calçados, acessórios e itens para casa com checkout rápido.',
      },
      {
        '@type': 'ItemList',
        '@id': catalogId,
        name: 'Catálogo de Produtos Super Store',
        url: catalogId,
        numberOfItems: sortedProducts.length,
        itemListElement: sortedProducts.map((product, index) => {
          const sku = String(product.id);
          const productUrl = `${baseUrl}#produto-${sku}`;

          return {
            '@type': 'ListItem',
            position: index + 1,
            url: productUrl,
            item: {
              '@type': 'Product',
              '@id': productUrl,
              name: product.name,
              description: getObjectiveDescription(product),
              sku,
              category: product.category,
              image: product.image,
              url: productUrl,
              additionalProperty: [
                {
                  '@type': 'PropertyValue',
                  name: 'Categoria',
                  value: product.category,
                },
              ],
              offers: {
                '@type': 'Offer',
                url: productUrl,
                price: formatSchemaPrice(product.price),
                priceCurrency: 'BRL',
                availability: 'https://schema.org/InStock',
                itemCondition: 'https://schema.org/NewCondition',
                seller: {
                  '@id': storeId,
                },
              },
            },
          };
        }),
      },
    ],
  };
}

export function serializeJsonLd(data) {
  return JSON.stringify(data, null, 2).replaceAll('<', '\\u003c');
}

export function buildCatalogNoscriptHtml(products, siteUrl = SITE_URL) {
  const baseUrl = siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`;
  const sortedProducts = [...products].sort((a, b) => Number(a.id) - Number(b.id));

  const itemsHtml = sortedProducts
    .map((product) => {
      const sku = escapeHtml(product.id);
      const name = escapeHtml(product.name);
      const category = escapeHtml(product.category);
      const description = escapeHtml(getObjectiveDescription(product));
      const price = escapeHtml(formatBrlText(product.price));
      const url = escapeHtml(`${baseUrl}#produto-${product.id}`);

      return [
        `        <li>`,
        `          <article id="produto-${sku}">`,
        `            <h2><a href="${url}">${name}</a></h2>`,
        `            <p>Categoria: ${category} | SKU: ${sku} | Disponibilidade: Em estoque</p>`,
        `            <p>${description}</p>`,
        `            <p>Preço: ${price}</p>`,
        `          </article>`,
        `        </li>`,
      ].join('\n');
    })
    .join('\n');

  return [
    `<noscript>`,
    `    <main>`,
    `      <h1>Super Store — Catálogo de Produtos</h1>`,
    `      <p>Loja online de tecnologia, eletrônicos, calçados, acessórios e itens para casa.</p>`,
    `      <section aria-label="Catálogo completo de produtos">`,
    `        <ul>`,
    itemsHtml,
    `        </ul>`,
    `      </section>`,
    `    </main>`,
    `  </noscript>`,
  ].join('\n');
}
