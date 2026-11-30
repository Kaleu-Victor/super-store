import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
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

    // 2- EventBridge
    const orderBus = new events.EventBus(this, 'SuperStoreEventBus', {
      eventBusName: 'SuperStoreOrderBus',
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
        ORDERS_TABLE: ordersTable.tableName,
        EVENT_BUS_NAME: orderBus.eventBusName,
      },
    });

    const processOrderFn = new lambda.Function(this, 'ProcessOrderFn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'processOrder.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda')),
      memorySize: 128,
      logRetention: logs.RetentionDays.ONE_DAY,
      environment: { ORDERS_TABLE: ordersTable.tableName },
    });

    // Permissões mínimas
    productsTable.grantReadWriteData(getProductsFn);
    ordersTable.grantWriteData(createOrderFn);
    orderBus.grantPutEventsTo(createOrderFn);
    ordersTable.grantWriteData(processOrderFn);

    // Regra EventBridge: dispara processOrderFn quando PedidoCriado ocorrer
    new events.Rule(this, 'OrderCreatedRule', {
      eventBus: orderBus,
      eventPattern: {
        source: ['superstore.orders'],
        detailType: ['PedidoCriado'],
      },
      targets: [new targets.LambdaFunction(processOrderFn)],
    });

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
    new cdk.CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'CloudFrontUrl', { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new cdk.CfnOutput(this, 'SiteBucketName', { value: siteBucket.bucketName });
  }
}