const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

exports.handler = async (event) => {
    const records = Array.isArray(event.Records) ? event.Records : [];

    for (const record of records) {
        const parsedBody = JSON.parse(record.body);
        const orderId = parsedBody?.detail?.orderId ?? parsedBody?.orderId;

        if (!orderId || typeof orderId !== 'string') {
            throw new Error(`Mensagem SQS inválida sem orderId: ${record.messageId}`);
        }

        console.log(`Processando mensagem SQS (${record.messageId}) para o pedido: ${orderId}`);

        try {
            await ddb.send(new UpdateCommand({
                TableName: process.env.ORDERS_TABLE,
                Key: { orderId },
                UpdateExpression: 'SET #status = :confirmado, processadoEm = :now',
                ConditionExpression: 'attribute_exists(orderId) AND #status = :pendente',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                    ':pendente': 'PENDENTE',
                    ':confirmado': 'PROCESSADO_E_CONFIRMADO',
                    ':now': new Date().toISOString(),
                },
            }));

            console.log(`Pedido ${orderId} atualizado com sucesso para PROCESSADO_E_CONFIRMADO.`);
        } catch (err) {
            if (err.name === 'ConditionalCheckFailedException') {
                console.log(
                    `Pedido ${orderId} já foi processado anteriormente ou não está mais PENDENTE (idempotência garantida). Ignorando sem enviar para DLQ.`
                );
                continue;
            }

            console.error(`Erro ao processar pedido ${orderId}:`, err);
            throw err;
        }
    }
};
