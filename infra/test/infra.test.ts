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

  test('cria todas as 4 funções Lambda (GetProductsFn, CreateOrderFn, ProcessOrderFn e GetOrderFn)', () => {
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
  });

  test('expõe as rotas GET /products, POST /orders e GET /orders/{id} no API Gateway HTTP API', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /products',
    });

    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'POST /orders',
    });

    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /orders/{id}',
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
