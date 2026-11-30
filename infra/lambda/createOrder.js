const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { EventBridgeClient, PutEventsCommand } = require('@aws-sdk/client-eventbridge');
const crypto = require('crypto');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const eb = new EventBridgeClient({});

exports.handler = async (event) => {
    try {
        const body = JSON.parse(event.body || '{}');
        const orderId = `PED-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

        const order = {
            orderId,
            status: 'PENDENTE',
            ...body,
            criadoEm: new Date().toISOString(),
        };

        await ddb.send(new PutCommand({
            TableName: process.env.ORDERS_TABLE,
            Item: order,
        }));

        await eb.send(new PutEventsCommand({
            Entries: [{
                Source: 'superstore.orders',
                DetailType: 'PedidoCriado',
                Detail: JSON.stringify({ orderId, valorTotal: order.valorTotal }),
                EventBusName: process.env.EVENT_BUS_NAME,
            }],
        }));

        return {
            statusCode: 201,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(order),
        };
    } catch (err) {
        console.error(err);
        return { statusCode: 500, body: JSON.stringify({ error: 'Erro ao criar pedido' }) };
    }
};