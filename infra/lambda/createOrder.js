const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { EventBridgeClient, PutEventsCommand } = require('@aws-sdk/client-eventbridge');
const crypto = require('crypto');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const eb = new EventBridgeClient({});

const ALLOWED_PAYMENTS = new Set(['Cartão de Crédito', 'Boleto Bancário', 'Pix']);

const JSON_HEADERS = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
};

const jsonResponse = (statusCode, payload) => ({
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
});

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

        // Aceita tanto `itens` (frontend atual) quanto `items` (API REST)
        const rawItems = body.itens ?? body.items;
        if (!Array.isArray(rawItems) || rawItems.length === 0) {
            return jsonResponse(400, { error: 'O pedido deve conter uma lista não vazia de itens.' });
        }

        // Valida cliente quando enviado (obrigatório no checkout)
        let cliente = null;
        if (body.cliente !== undefined) {
            if (!body.cliente || typeof body.cliente !== 'object' || Array.isArray(body.cliente)) {
                return jsonResponse(400, { error: 'Campo "cliente" inválido.' });
            }
            const nome = typeof body.cliente.nome === 'string' ? body.cliente.nome.trim() : '';
            const endereco = typeof body.cliente.endereco === 'string' ? body.cliente.endereco.trim() : '';
            if (!nome || !endereco) {
                return jsonResponse(400, { error: 'Nome e endereço do cliente são obrigatórios.' });
            }
            cliente = { nome, endereco };
        }

        // Valida forma de pagamento quando enviada
        let formaPagamento = 'Não informado';
        if (body.formaPagamento !== undefined) {
            if (typeof body.formaPagamento !== 'string' || !ALLOWED_PAYMENTS.has(body.formaPagamento)) {
                return jsonResponse(400, {
                    error: 'Forma de pagamento inválida. Opções aceitas: Cartão de Crédito, Boleto Bancário ou Pix.',
                });
            }
            formaPagamento = body.formaPagamento;
        }

        // Valida estritamente cada item (id/productId inteiro > 0 e quantidade inteira > 0)
        // Agrupa quantidades caso o mesmo produto apareça mais de uma vez
        const quantityByProductId = new Map();
        for (const rawItem of rawItems) {
            if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
                return jsonResponse(400, { error: 'Cada item do pedido deve ser um objeto válido.' });
            }

            const rawId = rawItem.id ?? rawItem.productId;
            const productId = typeof rawId === 'number' ? rawId : Number(rawId);
            if (rawId === undefined || rawId === null || rawId === '' || !Number.isInteger(productId) || productId <= 0) {
                return jsonResponse(400, { error: 'Cada item deve possuir um id/productId numérico inteiro positivo.' });
            }

            const qty = rawItem.quantidade ?? rawItem.quantity;
            if (typeof qty !== 'number' || !Number.isInteger(qty) || qty <= 0) {
                return jsonResponse(400, {
                    error: `Quantidade inválida para o produto ${productId}: deve ser um número inteiro maior que zero.`,
                });
            }

            quantityByProductId.set(productId, (quantityByProductId.get(productId) || 0) + qty);
        }

        // Consulta a ProductsTable no DynamoDB para confirmar existência e obter preços autoritativos
        const uniqueIds = Array.from(quantityByProductId.keys());
        const productResults = await Promise.all(
            uniqueIds.map((productId) =>
                ddb.send(new GetCommand({
                    TableName: process.env.PRODUCTS_TABLE,
                    Key: { id: productId },
                }))
            )
        );

        const validatedItems = [];
        let totalInCents = 0;

        for (let i = 0; i < uniqueIds.length; i++) {
            const productId = uniqueIds[i];
            const dbProduct = productResults[i].Item;

            if (!dbProduct) {
                return jsonResponse(404, { error: `Produto não encontrado: id ${productId}.` });
            }

            const dbPrice = Number(dbProduct.price);
            if (!Number.isFinite(dbPrice) || dbPrice < 0) {
                console.error(`Preço inválido no DynamoDB para o produto ${productId}:`, dbProduct.price);
                return jsonResponse(500, { error: 'Erro ao validar preço do produto no catálogo.' });
            }

            const quantidade = quantityByProductId.get(productId);
            const unitPriceInCents = Math.round(dbPrice * 100);
            const subtotalInCents = unitPriceInCents * quantidade;
            totalInCents += subtotalInCents;

            validatedItems.push({
                id: dbProduct.id,
                nome: dbProduct.name,
                categoria: dbProduct.category,
                quantidade,
                precoUnitario: Number((unitPriceInCents / 100).toFixed(2)),
                subtotal: Number((subtotalInCents / 100).toFixed(2)),
            });
        }

        // Constrói o pedido explicitamente no servidor (sem spread de `body`)
        const orderId = `PED-${crypto.randomUUID().toUpperCase()}`;
        const nowIso = new Date().toISOString();

        const order = {
            orderId,
            status: 'PENDENTE',
            ...(cliente ? { cliente } : {}),
            formaPagamento,
            itens: validatedItems,
            valorTotal: Number((totalInCents / 100).toFixed(2)),
            dataPedido: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
            criadoEm: nowIso,
        };

        await ddb.send(new PutCommand({
            TableName: process.env.ORDERS_TABLE,
            Item: order,
            ConditionExpression: 'attribute_not_exists(orderId)',
        }));

        await eb.send(new PutEventsCommand({
            Entries: [{
                Source: 'superstore.orders',
                DetailType: 'PedidoCriado',
                Detail: JSON.stringify({ orderId, valorTotal: order.valorTotal }),
                EventBusName: process.env.EVENT_BUS_NAME,
            }],
        }));

        return jsonResponse(201, order);
    } catch (err) {
        console.error('Erro ao criar pedido:', err);
        return jsonResponse(500, { error: 'Erro interno ao criar pedido.' });
    }
};
