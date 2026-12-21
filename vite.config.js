import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import {
  buildCatalogJsonLd,
  buildCatalogNoscriptHtml,
  serializeJsonLd,
} from './src/geoSchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function geoCatalogPlugin() {
  const productsPath = path.resolve(__dirname, 'public/products.json');

  return {
    name: 'super-store-geo-catalog',
    transformIndexHtml(html) {
      const products = JSON.parse(fs.readFileSync(productsPath, 'utf-8'));
      const jsonLd = serializeJsonLd(buildCatalogJsonLd(products));
      const noscriptHtml = buildCatalogNoscriptHtml(products);

      return html
        .replace(
          '<!-- GEO_CATALOG_JSONLD -->',
          `<script id="geo-catalog-jsonld" type="application/ld+json">\n${jsonLd}\n  </script>`
        )
        .replace('<!-- GEO_CATALOG_NOSCRIPT -->', noscriptHtml);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), geoCatalogPlugin()],
});
