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

const buildProductSemanticText = (product) =>
    `${product.name || ''}. Categoria: ${product.category || ''}. ${product.description || ''}`.trim();

const sanitizeProductForResponse = (product) => {
    const clean = { ...product };
    delete clean.embedding;
    return clean;
};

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
    const decoded = new TextDecoder('utf-8').decode(response.body);
    const parsed = JSON.parse(decoded);

    if (!Array.isArray(parsed.embedding) || parsed.embedding.length === 0) {
        throw new Error('Resposta do Bedrock não retornou um vetor de embedding válido.');
    }

    return parsed.embedding;
}

async function getProductEmbedding(product) {
    if (Array.isArray(product.embedding) && product.embedding.length > 0) {
        return product.embedding;
    }

    const semanticText = buildProductSemanticText(product);
    const cacheKey = `${product.id}:${semanticText}`;

    if (productEmbeddingCache.has(cacheKey)) {
        return productEmbeddingCache.get(cacheKey);
    }

    const vector = await generateEmbedding(semanticText);
    productEmbeddingCache.set(cacheKey, vector);
    return vector;
}

function cosineSimilarity(vecA, vecB) {
    if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length !== vecB.length || vecA.length === 0) {
        return 0;
    }

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < vecA.length; i++) {
        const a = vecA[i];
        const b = vecB[i];
        dot += a * b;
        normA += a * a;
        normB += b * b;
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    return denominator === 0 ? 0 : dot / denominator;
}

exports.handler = async (event) => {
    try {
        const rawQuery = event.queryStringParameters?.q;
        const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';

        const scanResult = await ddb.send(new ScanCommand({ TableName: TABLE_NAME }));
        const products = (scanResult.Items || []).sort((a, b) => Number(a.id) - Number(b.id));

        if (!query) {
            return jsonResponse(200, products.map(sanitizeProductForResponse));
        }

        const [queryEmbedding, productEmbeddings] = await Promise.all([
            generateEmbedding(query),
            Promise.all(products.map((product) => getProductEmbedding(product))),
        ]);

        const rankedProducts = products
            .map((product, index) => {
                const similarity = cosineSimilarity(queryEmbedding, productEmbeddings[index]);
                return {
                    ...sanitizeProductForResponse(product),
                    score: Number(similarity.toFixed(4)),
                };
            })
            .sort((a, b) => b.score - a.score);

        return jsonResponse(200, rankedProducts);
    } catch (err) {
        console.error('Erro na busca semântica:', err);
        return jsonResponse(500, { error: 'Erro interno ao executar busca semântica.' });
    }
};
