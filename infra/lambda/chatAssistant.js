const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand } = require('@aws-sdk/lib-dynamodb');
const {
    BedrockRuntimeClient,
    InvokeModelCommand,
    ConverseCommand,
} = require('@aws-sdk/client-bedrock-runtime');

const SYSTEM_PROMPT = [
    'Você é o assistente virtual de atendimento da loja online Super Store.',
    'Responda sempre em português do Brasil, de forma clara, objetiva, educada e prestativa.',
    'REGRA CRÍTICA (GROUNDING ESTRITO): Baseie suas respostas EXCLUSIVAMENTE nos produtos fornecidos no CONTEXTO DO CATÁLOGO DA SUPER STORE desta conversa.',
    'Nunca invente produtos, preços, promoções, descontos, marcas, prazos de entrega ou especificações técnicas que não estejam explicitamente informados no contexto.',
    'Sempre que recomendar um produto, cite o nome exato do produto e o preço formatado em reais (ex.: R$ 199,90).',
    'Se a pergunta do cliente não tiver relação com a Super Store ou se o produto procurado não existir no catálogo fornecido, informe educadamente que o item não está disponível na loja e, quando fizer sentido, sugira apenas alternativas reais presentes no contexto.',
    'Mantenha respostas concisas e fáceis de ler (no máximo 2 parágrafos curtos ou lista objetiva).',
].join('\n');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const bedrock = new BedrockRuntimeClient({
    region: process.env.AWS_REGION || 'us-east-2',
});

const TABLE_NAME = process.env.PRODUCTS_TABLE_NAME || process.env.PRODUCTS_TABLE;
const EMBEDDING_MODEL_ID = process.env.EMBEDDING_MODEL_ID || 'amazon.titan-embed-text-v2:0';
const CHAT_MODEL_ID = process.env.CHAT_MODEL_ID || 'amazon.nova-lite-v1:0';
const EMBEDDING_DIMENSIONS = 512;
const MAX_MESSAGE_LENGTH = 500;
const MAX_HISTORY_MESSAGES = 6;
const RAG_TOP_K = 5;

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

const formatBrl = (price) =>
    `R$ ${Number(price).toFixed(2).replace('.', ',')}`;

const normalizeText = (value) =>
    String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

const buildProductSemanticText = (product) =>
    `${product.name || ''}. Categoria: ${product.category || ''}. Preço: ${formatBrl(product.price)}. ${product.description || ''}`.trim();

const extractMaxPriceLimit = (text) => {
    const match = text.match(/(?:at[eé]|menos de|abaixo de|no m[aá]ximo)\s*(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)/i);
    if (!match) return null;
    const parsed = Number(match[1].replace(',', '.'));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

async function generateEmbedding(inputText) {
    const command = new InvokeModelCommand({
        modelId: EMBEDDING_MODEL_ID,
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
        dot += vecA[i] * vecB[i];
        normA += vecA[i] * vecA[i];
        normB += vecB[i] * vecB[i];
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    return denominator === 0 ? 0 : dot / denominator;
}

function normalizeHistory(rawHistory) {
    if (!Array.isArray(rawHistory)) return [];

    const recent = rawHistory
        .slice(-MAX_HISTORY_MESSAGES)
        .filter(
            (entry) =>
                entry &&
                typeof entry === 'object' &&
                (entry.role === 'user' || entry.role === 'assistant') &&
                typeof entry.content === 'string' &&
                entry.content.trim().length > 0
        )
        .map((entry) => ({
            role: entry.role,
            content: [{ text: entry.content.trim().slice(0, MAX_MESSAGE_LENGTH) }],
        }));

    // ConverseCommand exige que a conversa comece com 'user' e alterne user/assistant
    const normalized = [];
    for (const msg of recent) {
        if (normalized.length === 0 && msg.role !== 'user') continue;
        if (normalized.length > 0 && normalized[normalized.length - 1].role === msg.role) {
            normalized[normalized.length - 1] = msg;
            continue;
        }
        normalized.push(msg);
    }

    // Como a nova mensagem do usuário será anexada ao final, o histórico não pode terminar em 'user'
    if (normalized.length > 0 && normalized[normalized.length - 1].role === 'user') {
        normalized.pop();
    }

    return normalized;
}

function formatRagContext(products) {
    if (products.length === 0) {
        return 'Nenhum produto encontrado no catálogo para o critério informado.';
    }

    return products
        .map(
            (p) =>
                `- ID: ${p.id} | Nome: ${p.name} | Categoria: ${p.category} | Preço: ${formatBrl(p.price)} | Descrição: ${p.description}`
        )
        .join('\n');
}

function selectSuggestedProducts(contextProducts, replyText) {
    const normalizedReply = normalizeText(replyText);

    const mentioned = contextProducts.filter((product) =>
        normalizedReply.includes(normalizeText(product.name))
    );

    if (mentioned.length > 0) {
        return mentioned.slice(0, 4);
    }

    return contextProducts
        .filter((product) => product.score >= 0.3)
        .slice(0, 3);
}

exports.handler = async (event) => {
    try {
        let body;
        try {
            body = JSON.parse(event.body || '');
        } catch {
            return jsonResponse(400, { error: 'Corpo da requisição deve ser um JSON válido.' });
        }

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return jsonResponse(400, { error: 'Payload inválido: esperado um objeto JSON.' });
        }

        const rawMessage = body.message;
        const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';

        if (!message) {
            return jsonResponse(400, { error: 'O campo "message" é obrigatório.' });
        }

        if (message.length > MAX_MESSAGE_LENGTH) {
            return jsonResponse(400, {
                error: `A mensagem excede o limite máximo de ${MAX_MESSAGE_LENGTH} caracteres.`,
            });
        }

        const scanResult = await ddb.send(new ScanCommand({ TableName: TABLE_NAME }));
        const catalog = (scanResult.Items || []).sort((a, b) => Number(a.id) - Number(b.id));

        const [queryEmbedding, productEmbeddings] = await Promise.all([
            generateEmbedding(message),
            Promise.all(catalog.map((product) => getProductEmbedding(product))),
        ]);

        const rankedProducts = catalog
            .map((product, index) => ({
                id: product.id,
                name: product.name,
                price: Number(product.price),
                category: product.category,
                description: product.description,
                image: product.image,
                score: Number(cosineSimilarity(queryEmbedding, productEmbeddings[index]).toFixed(4)),
            }))
            .sort((a, b) => b.score - a.score);

        // Se o cliente mencionar um teto explícito de preço (ex.: "até R$ 150"), garante todos os itens dentro da faixa no contexto RAG
        const maxPriceLimit = extractMaxPriceLimit(message);
        let contextProducts;
        if (maxPriceLimit !== null) {
            const withinBudget = rankedProducts.filter((p) => p.price <= maxPriceLimit);
            contextProducts = withinBudget.length > 0 ? withinBudget : rankedProducts.slice(0, RAG_TOP_K);
        } else {
            contextProducts = rankedProducts.slice(0, RAG_TOP_K);
        }

        const ragContext = formatRagContext(contextProducts);
        const historyMessages = normalizeHistory(body.history);

        const converseCommand = new ConverseCommand({
            modelId: CHAT_MODEL_ID,
            system: [{ text: SYSTEM_PROMPT }],
            messages: [
                ...historyMessages,
                {
                    role: 'user',
                    content: [
                        {
                            text: `CONTEXTO DO CATÁLOGO DA SUPER STORE:\n${ragContext}\n\nPERGUNTA DO CLIENTE:\n${message}`,
                        },
                    ],
                },
            ],
            inferenceConfig: {
                maxTokens: 350,
                temperature: 0.2,
            },
        });

        const converseResponse = await bedrock.send(converseCommand);
        const reply = (converseResponse.output?.message?.content || [])
            .map((block) => block.text || '')
            .join('')
            .trim();

        const suggestedProducts = selectSuggestedProducts(contextProducts, reply).map((p) => ({
            id: p.id,
            name: p.name,
            price: p.price,
            category: p.category,
            image: p.image,
            score: p.score,
        }));

        return jsonResponse(200, {
            reply: reply || 'Desculpe, não consegui gerar uma resposta no momento. Tente novamente.',
            products: suggestedProducts,
        });
    } catch (err) {
        console.error('Erro no Chatbot RAG:', err);
        return jsonResponse(500, { error: 'Erro interno ao processar a mensagem no assistente.' });
    }
};
