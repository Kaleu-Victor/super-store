import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { InfraStack } from '../lib/infra-stack';

describe('InfraStack — Super Store Serverless Architecture', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new InfraStack(app, 'SuperStoreTestStack');
    template = Template.fromStack(stack);
  });

  test('cria a fila SQS principal (OrdersQueue) com DLQ (OrdersDlq) e maxReceiveCount = 3', () => {
    template.resourceCountIs('AWS::SQS::Queue', 2);

    // Dead Letter Queue (retenção de 14 dias = 1209600s)
    template.hasResourceProperties('AWS::SQS::Queue', {
      MessageRetentionPeriod: 1209600,
    });

    // Fila principal vinculada à DLQ com 3 tentativas máximas
    template.hasResourceProperties('AWS::SQS::Queue', {
      VisibilityTimeout: 30,
      RedrivePolicy: {
        maxReceiveCount: 3,
        deadLetterTargetArn: {
          'Fn::GetAtt': [Match.stringLikeRegexp('^OrdersDlq'), 'Arn'],
        },
      },
    });
  });

  test('cria todas as 5 funções Lambda (GetProductsFn, CreateOrderFn, ProcessOrderFn, GetOrderFn e SearchProductsFn)', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'getProducts.handler',
      Runtime: 'nodejs24.x',
      Environment: {
        Variables: {
          PRODUCTS_TABLE: Match.anyValue(),
        },
      },
    });

    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'createOrder.handler',
      Runtime: 'nodejs24.x',
      Environment: {
        Variables: {
          PRODUCTS_TABLE: Match.anyValue(),
          ORDERS_TABLE: Match.anyValue(),
          EVENT_BUS_NAME: Match.anyValue(),
        },
      },
    });

    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'processOrder.handler',
      Runtime: 'nodejs24.x',
      Environment: {
        Variables: {
          ORDERS_TABLE: Match.anyValue(),
        },
      },
    });

    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'getOrder.handler',
      Runtime: 'nodejs24.x',
      Environment: {
        Variables: {
          ORDERS_TABLE: Match.anyValue(),
        },
      },
    });

    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'searchProducts.handler',
      Runtime: 'nodejs24.x',
      Environment: {
        Variables: {
          PRODUCTS_TABLE_NAME: Match.anyValue(),
          BEDROCK_MODEL_ID: 'amazon.titan-embed-text-v2:0',
        },
      },
    });
  });

  test('concede permissão bedrock:InvokeModel para amazon.titan-embed-text-v2:0 em us-east-2', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'bedrock:InvokeModel',
            Effect: 'Allow',
            Resource: 'arn:aws:bedrock:us-east-2::foundation-model/amazon.titan-embed-text-v2:0',
          }),
        ]),
      },
    });
  });

  test('expõe as rotas GET /products, POST /orders, GET /orders/{id} e GET /search no API Gateway HTTP API', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /products',
    });

    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'POST /orders',
    });

    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /orders/{id}',
    });

    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /search',
    });
  });

  test('configura a regra do EventBridge (PedidoCriado) apontando para OrdersQueue e o SqsEventSource em ProcessOrderFn', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: {
        source: ['superstore.orders'],
        'detail-type': ['PedidoCriado'],
      },
      Targets: Match.arrayWith([
        Match.objectLike({
          Arn: {
            'Fn::GetAtt': [Match.stringLikeRegexp('^OrdersQueue'), 'Arn'],
          },
        }),
      ]),
    });

    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 1,
      EventSourceArn: {
        'Fn::GetAtt': [Match.stringLikeRegexp('^OrdersQueue'), 'Arn'],
      },
      FunctionName: {
        Ref: Match.stringLikeRegexp('^ProcessOrderFn'),
      },
    });
  });
});
