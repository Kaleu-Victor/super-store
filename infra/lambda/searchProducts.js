const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { BedrockRuntimeClient, InvokeModelCommand } = require('@aws-sdk/client-bedrock-runtime');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const bedrock = new BedrockRuntimeClient({
    region: process.env.AWS_REGION || 'us-east-2',
});

const TABLE_NAME = process.env.PRODUCTS_TABLE_NAME || process.env.PRODUCTS_TABLE;
const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID || 'amazon.titan-embed-text-v2:0';
const EMBEDDING_DIMENSIONS = 512;
const MIN_SIMILARITY_SCORE = 0.18;
const MAX_HYBRID_SCORE = 0.98;
const PRIMARY_MATCH_BOOST = 0.4;
const SECONDARY_MATCH_BOOST = 0.2;

const STOPWORDS = new Set([
    'a', 'as', 'o', 'os', 'e', 'ou', 'de', 'da', 'do', 'das', 'dos',
    'em', 'no', 'na', 'nos', 'nas', 'para', 'pra', 'por', 'com', 'sem',
    'um', 'uma', 'uns', 'umas', 'que', 'qual', 'quais', 'quero', 'preciso',
    'item', 'itens', 'produto', 'produtos', 'algo', 'coisa', 'coisas',
]);

const PRODUCT_SEMANTIC_HINTS = {
    1: 'áudio, música, podcast, chamada, som, ouvir música, headset, bluetooth',
    2: 'relógio inteligente, exercício, corrida, saúde, treino, academia, esporte, monitoramento cardíaco',
    3: 'fotografia, vídeo, filmagem, viagem, vlog, foto, gravação 4K',
    4: 'calçado esportivo, caminhada, corrida, treino, academia, passeio, sapato confortável',
    5: 'viagem, trabalho, notebook, trilha leve, escritório, faculdade, laptop',
    6: 'praia, sol, verão, proteção UV, passeio, acessório solar, dirigir',
    7: 'café, cozinha, café da manhã, bebida quente, escritório, casa',
    8: 'iluminação, estudo, leitura, escritório, home office, trabalho, mesa',
    9: 'água gelada, hidratação, academia, treino, viagem, café quente, trilha, bebida térmica',
};

const NAME_KEYWORD_HINTS = [
    { match: 'fone', hints: PRODUCT_SEMANTIC_HINTS[1] },
    { match: 'smartwatch', hints: PRODUCT_SEMANTIC_HINTS[2] },
    { match: 'camera', hints: PRODUCT_SEMANTIC_HINTS[3] },
    { match: 'tenis', hints: PRODUCT_SEMANTIC_HINTS[4] },
    { match: 'mochila', hints: PRODUCT_SEMANTIC_HINTS[5] },
    { match: 'oculos', hints: PRODUCT_SEMANTIC_HINTS[6] },
    { match: 'cafeteira', hints: PRODUCT_SEMANTIC_HINTS[7] },
    { match: 'luminaria', hints: PRODUCT_SEMANTIC_HINTS[8] },
    { match: 'garrafa', hints: PRODUCT_SEMANTIC_HINTS[9] },
];

const CATEGORY_SEMANTIC_HINTS = {
    eletronicos: 'tecnologia, gadget, dispositivo eletrônico, presente tech',
    calcados: 'calçado esportivo, caminhada, corrida, treino, academia, passeio',
    acessorios: 'viagem, trabalho, passeio, estilo, uso diário',
    casa: 'cozinha, escritório, utilidades domésticas, rotina em casa',
};

// Cache em memória no escopo global da Lambda para evitar recomputar embeddings dos produtos
const productEmbeddingCache = new Map();

const JSON_HEADERS = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
};

const jsonResponse = (statusCode, payload) => ({
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
});

const normalizeKey = (value) =>
    String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();

const tokenizeText = (value) =>
    normalizeKey(value)
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 2);

const tokenizeQuery = (query) => {
    const unique = new Set(
        tokenizeText(query).filter((token) => !STOPWORDS.has(token))
    );
    return Array.from(unique);
};

const singularizeToken = (token) => {
    if (token.length >= 5 && token.endsWith('ns')) {
        return `${token.slice(0, -2)}m`;
    }
    if (token.length >= 4 && token.endsWith('s') && !token.endsWith('ss')) {
        return token.slice(0, -1);
    }
    return token;
};

const tokenMatchesWords = (queryToken, targetWords) => {
    const normalizedQuery = singularizeToken(queryToken);
    return targetWords.some((word) => {
        const normalizedWord = singularizeToken(word);
        if (normalizedWord === normalizedQuery || word === queryToken) {
            return true;
        }
        if (normalizedQuery.length >= 4 && normalizedWord.length >= 4) {
            return (
                normalizedWord.startsWith(normalizedQuery) ||
                normalizedQuery.startsWith(normalizedWord)
            );
        }
        return false;
    });
};

const getProductSpecificHints = (product) => {
    const idKey = Number(product.id ?? product.sku);
    if (Number.isInteger(idKey) && PRODUCT_SEMANTIC_HINTS[idKey]) {
        return PRODUCT_SEMANTIC_HINTS[idKey];
    }

    const normalizedName = normalizeKey(product.name);
    if (normalizedName) {
        const matchedByName = NAME_KEYWORD_HINTS.find((entry) =>
            normalizedName.includes(entry.match)
        );
        if (matchedByName) return matchedByName.hints;
    }

    return '';
};

const getCategoryHints = (product) => {
    const normalizedCategory = normalizeKey(product.category);
    if (normalizedCategory && CATEGORY_SEMANTIC_HINTS[normalizedCategory]) {
        return CATEGORY_SEMANTIC_HINTS[normalizedCategory];
    }
    return '';
};

const getSemanticHints = (product) =>
    getProductSpecificHints(product) || getCategoryHints(product);

const buildProductSemanticText = (product) => {
    const hints = getSemanticHints(product);

    return [
        product.name || '',
        product.category ? `Categoria: ${product.category}.` : '',
        product.description || '',
        hints ? `Sinônimos e casos de uso: ${hints}.` : '',
    ]
        .filter(Boolean)
        .join(' ')
        .trim();
};

const computeKeywordBoost = (queryTokens, product) => {
    if (!Array.isArray(queryTokens) || queryTokens.length === 0) {
        return 0;
    }

    const primaryWords = tokenizeText(
        `${product.name || ''} ${getProductSpecificHints(product)}`
    );
    const secondaryWords = tokenizeText(
        `${product.category || ''} ${product.description || ''} ${getCategoryHints(product)}`
    );

    let primaryMatches = 0;
    let secondaryMatches = 0;

    for (const token of queryTokens) {
        if (tokenMatchesWords(token, primaryWords)) {
            primaryMatches += 1;
        } else if (tokenMatchesWords(token, secondaryWords)) {
            secondaryMatches += 1;
        }
    }

    let boost = 0;
    if (primaryMatches > 0) {
        boost += PRIMARY_MATCH_BOOST + (primaryMatches - 1) * 0.12;
    }
    if (secondaryMatches > 0) {
        boost +=
            (primaryMatches > 0 ? 0.1 : SECONDARY_MATCH_BOOST) +
            (secondaryMatches - 1) * 0.08;
    }

    return Number(Math.min(MAX_HYBRID_SCORE, boost).toFixed(4));
};

const sanitizeProductForResponse = (product) => {
    const clean = { ...product };
    delete clean.embedding;
    return clean;
};

const isValidEmbeddingVector = (vec, expectedLength = EMBEDDING_DIMENSIONS) =>
    Array.isArray(vec) &&
    vec.length === expectedLength &&
    vec.every((value) => typeof value === 'number' && Number.isFinite(value));

async function generateEmbedding(inputText) {
    const command = new InvokeModelCommand({
        modelId: BEDROCK_MODEL_ID,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
            inputText,
            dimensions: EMBEDDING_DIMENSIONS,
            normalize: true,
        }),
    });

    const response = await bedrock.send(command);
    const decoded =
        typeof response.body === 'string'
            ? response.body
            : Buffer.from(response.body).toString('utf-8');
    const parsed = JSON.parse(decoded);

    const rawVector = Array.isArray(parsed.embedding)
        ? parsed.embedding
        : Array.isArray(parsed.embeddingsByType?.float)
          ? parsed.embeddingsByType.float
          : null;

    if (!rawVector || rawVector.length === 0) {
        throw new Error(
            `Resposta do Bedrock sem vetor de embedding válido. Chaves recebidas: ${Object.keys(parsed || {}).join(', ')}`
        );
    }

    const numericVector = rawVector.map(Number);
    if (!numericVector.every(Number.isFinite)) {
        throw new Error('Vetor de embedding retornado pelo Bedrock contém valores não numéricos (NaN/Infinity).');
    }

    return numericVector;
}

async function getProductEmbedding(product) {
    if (isValidEmbeddingVector(product.embedding, EMBEDDING_DIMENSIONS)) {
        return { vector: product.embedding, source: 'dynamodb' };
    }

    if (Array.isArray(product.embedding) && product.embedding.length > 0) {
        console.warn(
            `Ignorando embedding armazenado no DynamoDB para produto id=${product.id} (dimensão=${product.embedding.length}, esperado=${EMBEDDING_DIMENSIONS}).`
        );
    }

    const semanticText = buildProductSemanticText(product);
    const cacheKey = `${product.id ?? product.sku ?? product.name}:${semanticText}`;

    if (productEmbeddingCache.has(cacheKey)) {
        return { vector: productEmbeddingCache.get(cacheKey), source: 'cache' };
    }

    const vector = await generateEmbedding(semanticText);
    productEmbeddingCache.set(cacheKey, vector);
    return { vector, source: 'bedrock' };
}

function cosineSimilarity(vecA, vecB) {
    if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecB.length === 0) {
        return 0;
    }

    if (vecA.length !== vecB.length) {
        console.warn(`Dimensões incompatíveis na similaridade de cosseno: ${vecA.length} vs ${vecB.length}`);
        return 0;
    }

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < vecA.length; i++) {
        const a = Number(vecA[i]);
        const b = Number(vecB[i]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) {
            return 0;
        }
        dot += a * b;
        normA += a * a;
        normB += b * b;
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    if (!Number.isFinite(denominator) || denominator === 0) {
        return 0;
    }

    const similarity = dot / denominator;
    return Number.isFinite(similarity) ? similarity : 0;
}

const extractQueryParam = (event) => {
    if (typeof event.queryStringParameters?.q === 'string') {
        return event.queryStringParameters.q.trim();
    }
    if (typeof event.rawQueryString === 'string' && event.rawQueryString.length > 0) {
        const params = new URLSearchParams(event.rawQueryString);
        return (params.get('q') || '').trim();
    }
    return '';
};

exports.handler = async (event) => {
    try {
        const query = extractQueryParam(event);

        const scanResult = await ddb.send(new ScanCommand({ TableName: TABLE_NAME }));
        const products = (scanResult.Items || []).sort((a, b) => Number(a.id) - Number(b.id));

        if (!query) {
            return jsonResponse(200, products.map(sanitizeProductForResponse));
        }

        if (products.length === 0) {
            console.log(JSON.stringify({ query, productsCount: 0, message: 'ProductsTable vazia.' }));
            return jsonResponse(200, []);
        }

        const queryTokens = tokenizeQuery(query);
        const [queryEmbedding, productEmbeddingEntries] = await Promise.all([
            generateEmbedding(query),
            Promise.all(products.map((product) => getProductEmbedding(product))),
        ]);

        const scoredProducts = products
            .map((product, index) => {
                const entry = productEmbeddingEntries[index];
                const rawSemantic = cosineSimilarity(queryEmbedding, entry.vector);
                const semanticScore = Number.isFinite(rawSemantic)
                    ? Number(rawSemantic.toFixed(4))
                    : 0;
                const keywordBoost = computeKeywordBoost(queryTokens, product);
                const hybridScore = Math.min(
                    MAX_HYBRID_SCORE,
                    Number((Math.max(0, semanticScore) + keywordBoost).toFixed(4))
                );

                return {
                    ...sanitizeProductForResponse(product),
                    score: hybridScore,
                    _semanticScore: semanticScore,
                    _keywordBoost: keywordBoost,
                    _embeddingSource: entry.source,
                    _embeddingLength: entry.vector.length,
                };
            })
            .sort((a, b) => b.score - a.score);

        console.log(
            'Busca híbrida — scores antes do filtro:',
            JSON.stringify({
                query,
                queryTokens,
                productsCount: products.length,
                queryEmbeddingLength: queryEmbedding.length,
                minSimilarityScore: MIN_SIMILARITY_SCORE,
                scores: scoredProducts.map((p) => ({
                    id: p.id,
                    name: p.name,
                    semanticScore: p._semanticScore,
                    keywordBoost: p._keywordBoost,
                    score: p.score,
                    source: p._embeddingSource,
                })),
            })
        );

        const filteredProducts = scoredProducts
            .filter((product) => product.score >= MIN_SIMILARITY_SCORE)
            .map(
                ({
                    _semanticScore,
                    _keywordBoost,
                    _embeddingSource,
                    _embeddingLength,
                    ...product
                }) => product
            );

        return jsonResponse(200, filteredProducts);
    } catch (err) {
        console.error('Erro na busca semântica:', err);
        return jsonResponse(500, { error: 'Erro interno ao executar busca semântica.' });
    }
};
