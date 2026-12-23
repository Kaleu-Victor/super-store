import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as path from 'path';

export class InfraStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 1- Tabelas DynamoDB On Demand
    const productsTable = new dynamodb.Table(this, 'ProductsTable', {
      partitionKey: { name: 'id', type: dynamodb.AttributeType.NUMBER },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const ordersTable = new dynamodb.Table(this, 'OrdersTable', {
      partitionKey: { name: 'orderId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // 2- EventBridge + Fila SQS com DLQ para resiliência e retries
    const orderBus = new events.EventBus(this, 'SuperStoreEventBus', {
      eventBusName: 'SuperStoreOrderBus',
    });

    const ordersDlq = new sqs.Queue(this, 'OrdersDlq', {
      retentionPeriod: cdk.Duration.days(14),
    });

    const ordersQueue = new sqs.Queue(this, 'OrdersQueue', {
      visibilityTimeout: cdk.Duration.seconds(30),
      deadLetterQueue: {
        queue: ordersDlq,
        maxReceiveCount: 3,
      },
    });

    // 3- Funções Lambda com 128 MB mínimos e logs com retenção de 1 dia
    const getProductsFn = new lambda.Function(this, 'GetProductsFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'getProducts.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 128,
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: { PRODUCTS_TABLE: productsTable.tableName },
    });

    const createOrderFn = new lambda.Function(this, 'CreateOrderFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'createOrder.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 128,
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: {
        PRODUCTS_TABLE: productsTable.tableName,
        ORDERS_TABLE: ordersTable.tableName,
        EVENT_BUS_NAME: orderBus.eventBusName,
      },
    });

    const getOrderFn = new lambda.Function(this, 'GetOrderFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'getOrder.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 128,
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: { ORDERS_TABLE: ordersTable.tableName },
    });

    const processOrderFn = new lambda.Function(this, 'ProcessOrderFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'processOrder.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 128,
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: { ORDERS_TABLE: ordersTable.tableName },
    });

    const searchProductsFn = new lambda.Function(this, 'SearchProductsFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'searchProducts.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(15),
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: {
        PRODUCTS_TABLE_NAME: productsTable.tableName,
        BEDROCK_MODEL_ID: 'amazon.titan-embed-text-v2:0',
      },
    });

    const chatAssistantFn = new lambda.Function(this, 'ChatAssistantFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'chatAssistant.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(20),
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: {
        PRODUCTS_TABLE_NAME: productsTable.tableName,
        EMBEDDING_MODEL_ID: 'amazon.titan-embed-text-v2:0',
        CHAT_MODEL_ID: 'amazon.nova-lite-v1:0',
      },
    });

    // Permissões mínimas
    productsTable.grantReadWriteData(getProductsFn);
    productsTable.grantReadData(createOrderFn);
    ordersTable.grantWriteData(createOrderFn);
    orderBus.grantPutEventsTo(createOrderFn);
    ordersTable.grantReadData(getOrderFn);
    ordersTable.grantWriteData(processOrderFn);
    productsTable.grantReadData(searchProductsFn);
    searchProductsFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: ['arn:aws:bedrock:us-east-2::foundation-model/amazon.titan-embed-text-v2:0'],
      })
    );
    productsTable.grantReadData(chatAssistantFn);
    chatAssistantFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [
          'arn:aws:bedrock:us-east-2::foundation-model/amazon.titan-embed-text-v2:0',
          'arn:aws:bedrock:us-east-2::foundation-model/amazon.nova-lite-v1:0',
        ],
      })
    );

    // Regra EventBridge: envia PedidoCriado para a fila SQS OrdersQueue (com DLQ)
    new events.Rule(this, 'OrderCreatedRule', {
      eventBus: orderBus,
      eventPattern: {
        source: ['superstore.orders'],
        detailType: ['PedidoCriado'],
      },
      targets: [new targets.SqsQueue(ordersQueue)],
    });

    // Lambda processOrder consome a fila SQS OrdersQueue
    processOrderFn.addEventSource(
      new SqsEventSource(ordersQueue, {
        batchSize: 1,
      })
    );

    // 4- API Gateway HTTP
    const httpApi = new apigwv2.HttpApi(this, 'SuperStoreHttpApi', {
      corsPreflight: {
        allowHeaders: ['Content-Type'],
        allowMethods: [apigwv2.CorsHttpMethod.GET, apigwv2.CorsHttpMethod.POST, apigwv2.CorsHttpMethod.OPTIONS],
        allowOrigins: ['*'],
      },
    });

    httpApi.addRoutes({
      path: '/products',
      methods: [apigwv2.HttpMethod.GET],
      integration: new integrations.HttpLambdaIntegration('GetProductsIntegration', getProductsFn),
    });

    httpApi.addRoutes({
      path: '/orders',
      methods: [apigwv2.HttpMethod.POST],
      integration: new integrations.HttpLambdaIntegration('CreateOrderIntegration', createOrderFn),
    });

    httpApi.addRoutes({
      path: '/orders/{id}',
      methods: [apigwv2.HttpMethod.GET],
      integration: new integrations.HttpLambdaIntegration('GetOrderIntegration', getOrderFn),
    });

    httpApi.addRoutes({
      path: '/search',
      methods: [apigwv2.HttpMethod.GET],
      integration: new integrations.HttpLambdaIntegration('SearchProductsIntegration', searchProductsFn),
    });

    httpApi.addRoutes({
      path: '/chat',
      methods: [apigwv2.HttpMethod.POST],
      integration: new integrations.HttpLambdaIntegration('ChatAssistantIntegration', chatAssistantFn),
    });

    // 5- Hospedagem estática no S3 + Distribuição CloudFront (HTTPS)
    const siteBucket = new s3.Bucket(this, 'SuperStoreSiteBucket', {
      websiteIndexDocument: 'index.html',
      websiteErrorDocument: 'index.html',
      publicReadAccess: true,
      blockPublicAccess: new s3.BlockPublicAccess({
        blockPublicAcls: false,
        blockPublicPolicy: false,
        ignorePublicAcls: false,
        restrictPublicBuckets: false,
      }),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const distribution = new cloudfront.Distribution(this, 'SuperStoreDistribution', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: new origins.HttpOrigin(siteBucket.bucketWebsiteDomainName, {
          protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      errorResponses: [
        {
          httpStatus: 404,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
        },
      ],
    });

    // Saídas exibidas no terminal após o deploy
    // Nota: URL/ID do CloudFront fixos para evitar leitura de atributos bloqueada por SCP no CloudFormation
    new cdk.CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'CloudFrontUrl', { value: 'https://d321eewnd78ty7.cloudfront.net' });
    new cdk.CfnOutput(this, 'DistributionId', { value: 'CONSULTAR_NO_CONSOLE_CLOUDFRONT' });
    new cdk.CfnOutput(this, 'SiteBucketName', { value: siteBucket.bucketName });
  }
}