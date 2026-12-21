const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand } = require('@aws-sdk/lib-dynamodb');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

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
        const rawId = event.pathParameters?.id;
        const orderId = typeof rawId === 'string' ? decodeURIComponent(rawId).trim() : '';

        if (!orderId) {
            return jsonResponse(400, { error: 'Parâmetro "id" do pedido é obrigatório.' });
        }

        const result = await ddb.send(new GetCommand({
            TableName: process.env.ORDERS_TABLE,
            Key: { orderId },
        }));

        if (!result.Item) {
            return jsonResponse(404, { error: `Pedido não encontrado: ${orderId}.` });
        }

        return jsonResponse(200, result.Item);
    } catch (err) {
        console.error('Erro ao buscar pedido:', err);
        return jsonResponse(500, { error: 'Erro interno ao buscar pedido.' });
    }
};
