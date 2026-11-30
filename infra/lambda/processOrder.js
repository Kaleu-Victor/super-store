const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

exports.handler = async (event) => {
    const { orderId } = event.detail;
    console.log(`Processando evento assíncrono do pedido: ${orderId}`);

    await ddb.send(new UpdateCommand({
        TableName: process.env.ORDERS_TABLE,
        Key: { orderId },
        UpdateExpression: 'SET #st = :status, processadoEm = :now',
        ExpressionAttributeNames: { '#st': 'status' },
        ExpressionAttributeValues: {
            ':status': 'PROCESSADO_E_CONFIRMADO',
            ':now': new Date().toISOString(),
        },
    }));
};