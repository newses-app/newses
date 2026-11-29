import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as cxapi from 'aws-cdk-lib/cx-api';
import { describe, expect, it } from 'vitest';
import { BUILD_SERVICES } from './budget.ts';
import {
  ACCOUNT,
  ADOT_LAYER_ARN,
  BUDGET_USD,
  CERTIFICATE_ARN,
  REGION,
  STAGES,
} from './deploy-config.ts';
import { DatabaseStage } from './database.ts';
import { API_PATHS } from './edge-stack.ts';
import { PipelineStack } from './pipeline-stack.ts';
import { NewsesStage } from './stage.ts';

// Skips Lambda bundling, which needs esbuild and network access.
const newApp = (context: Record<string, unknown> = {}) =>
  new App({ context: { 'aws:cdk:bundling-stacks': [], ...context } });
const webDir = mkdtempSync(join(tmpdir(), 'web-'));
writeFileSync(join(webDir, 'index.html'), '<!doctype html>');

const [dev, prod] = STAGES;
if (!dev || !prod) throw new Error('dev and prod stages are configured');
const stage = new NewsesStage(newApp(), 'Test', { stage: dev, webDir });
const params = Template.fromStack(stage.params);
const data = Template.fromStack(stage.data);
const app = Template.fromStack(stage.app);
const edge = Template.fromStack(stage.edge);
const release = Template.fromStack(stage.release);

describe('NewsesStage', () => {
  it('keeps generated credentials in SSM parameters rather than Secrets Manager', () => {
    for (const template of [params, data, app, edge]) {
      template.resourceCountIs('AWS::SecretsManager::Secret', 0);
    }
    params.resourceCountIs('Custom::GeneratedParameter', 4);
    for (const template of [data, app, edge]) {
      template.resourceCountIs('Custom::GeneratedParameter', 0);
    }
    expect(stage.app.dependencies).toContain(stage.params);
  });

  it('names and tags resources with the project and stage', () => {
    expect(
      [stage.params, stage.data, stage.app, stage.edge, stage.release].map((s) => s.stackName),
    ).toEqual([
      'newses-dev-params',
      'newses-dev-data',
      'newses-dev-app',
      'newses-dev-edge',
      'newses-dev-release',
    ]);
    const functions = Object.values(
      app.findResources('AWS::Lambda::Function', {
        Properties: {
          Environment: { Variables: Match.objectLike({ DB_HOST: Match.anyValue() }) },
        },
      }),
    ) as { Properties: { FunctionName: string; Tags: { Key: string; Value: string }[] } }[];
    expect(functions.map((f) => f.Properties.FunctionName).sort()).toEqual(
      ['api', 'digest', 'extract', 'favicon', 'fetch', 'migrate', 'plugin', 'tick'].map(
        (name) => `newses-dev-${name}`,
      ),
    );
    for (const { Properties } of functions) {
      expect(Properties.Tags).toEqual(
        expect.arrayContaining([
          { Key: 'project', Value: 'newses' },
          { Key: 'stage', Value: 'dev' },
        ]),
      );
    }
    app.hasResourceProperties('AWS::SQS::Queue', { QueueName: 'newses-dev-feed-fetch' });
    app.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'newses-dev-plugin-dispatch',
      VisibilityTimeout: 1800,
    });
    app.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 1,
      ScalingConfig: { MaximumConcurrency: 2 },
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
    app.hasResourceProperties('AWS::Scheduler::Schedule', { Name: 'newses-dev-auth-prune' });
    edge.hasResourceProperties('AWS::CloudFront::Function', { Name: 'newses-dev-spa-routes' });
    edge.hasResourceProperties('AWS::CloudFront::Function', {
      Name: 'newses-dev-utf8-charset',
      FunctionCode: Match.stringLikeRegexp('image\\\\/svg'),
    });
  });

  it('gives every Lambda function a log group the stack owns', () => {
    for (const template of [data, app, edge]) {
      for (const fn of Object.values(template.findResources('AWS::Lambda::Function'))) {
        expect(fn).toMatchObject({
          Properties: { LoggingConfig: { LogGroup: expect.anything() as unknown } },
        });
      }
    }
  });

  it('keeps every stack in one region, so pipelines need no cross-region support stacks', () => {
    const regions = stage.node
      .findAll()
      .filter((c): c is Stack => Stack.isStack(c))
      .map((s) => s.region);
    expect(new Set(regions)).toEqual(new Set([REGION]));
  });
});

/**
 * A stack shared by both pipelines, as each pipeline synthesises it. With bundling skipped, asset
 * hashes come from the construct path; real synthesis hashes the bundle, the same in both. Path
 * metadata is on, as the CDK CLI synthesises.
 */
const sharedStacks = (stackName: string) =>
  STAGES.map((config) => {
    const root = newApp({ [cxapi.PATH_METADATA_ENABLE_CONTEXT]: true });
    new PipelineStack(root, `newses-${config.name}-pipeline`, {
      env: { account: ACCOUNT, region: REGION },
      stage: config,
      webDir,
    });
    const stack = root.node
      .findAll()
      .find((c): c is Stack => Stack.isStack(c) && c.stackName === stackName);
    if (!stack) throw new Error(`No ${stackName} stack in the ${config.name} pipeline`);
    return Template.fromStack(stack);
  });

describe('Database', () => {
  const shared = new DatabaseStage(newApp(), 'Test');
  const database = Template.fromStack(shared.database);

  it('runs one small public PostgreSQL instance that requires TLS, without NAT', () => {
    database.resourceCountIs('AWS::EC2::NatGateway', 0);
    database.resourceCountIs('AWS::RDS::DBInstance', 1);
    database.hasResourceProperties('AWS::RDS::DBInstance', {
      DBInstanceIdentifier: 'newses-db',
      DBInstanceClass: 'db.t4g.micro',
      Engine: 'postgres',
      EngineVersion: '18',
      StorageType: 'gp3',
      AllocatedStorage: '20',
      StorageEncrypted: true,
      PubliclyAccessible: true,
      MultiAZ: false,
      DeletionProtection: true,
      MasterUsername: 'rss_admin',
      MasterUserPassword: '{{resolve:ssm-secure:/newses/db/master-password}}',
    });
    database.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Snapshot' });
    database.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: { 'rds.force_ssl': '1' },
    });
    database.hasResourceProperties('AWS::SSM::Parameter', { Name: '/newses/db/endpoint' });
    database.resourceCountIs('AWS::SecretsManager::Secret', 0);
    expect(shared.database.dependencies).toContain(shared.params);
  });

  it('is deployed the same by both pipelines', () => {
    for (const name of ['newses-db-params', 'newses-db']) {
      const [fromDev, fromProd] = sharedStacks(name).map((template) =>
        JSON.stringify(template.toJSON()).replaceAll(/"S3Key":"\w+\.zip"/g, '"S3Key":"asset"'),
      );
      expect(fromDev).toEqual(fromProd);
    }
  });

  it('gives each stage its own database and role, which migrate creates', () => {
    for (const config of STAGES) {
      const template = Template.fromStack(
        new NewsesStage(newApp(), 'Test', { stage: config, webDir }).app,
      );
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `newses-${config.name}-api`,
        Environment: {
          Variables: Match.objectLike({
            DB_NAME: `newses_${config.name}`,
            DB_USER: `newses_${config.name}`,
          }),
        },
      });
    }
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-migrate',
      Environment: {
        Variables: Match.objectLike({
          DB_MASTER_USER: 'rss_admin',
          DB_MASTER_PASSWORD_PARAMETER: '/newses/db/master-password',
          ADMIN_LOGIN: 'your-login',
        }),
      },
    });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-api',
      Environment: {
        Variables: Match.not(Match.objectLike({ DB_MASTER_PASSWORD_PARAMETER: Match.anyValue() })),
      },
    });
    // Only the admin password can be replaced, by migrate's `reissue-admin`.
    const writes = Object.values(app.findResources('AWS::IAM::Policy'))
      .flatMap(
        (policy) =>
          (policy as { Properties: { PolicyDocument: { Statement: { Action: unknown }[] } } })
            .Properties.PolicyDocument.Statement,
      )
      .filter((statement) => JSON.stringify(statement.Action).includes('ssm:PutParameter'));
    expect(writes.map((statement) => JSON.stringify(statement))).toEqual([
      expect.stringContaining('admin-password'),
    ]);
  });
});

describe('App', () => {
  it('runs every function on ARM64 Node 24 outside any VPC', () => {
    const functions = Object.values(
      app.findResources('AWS::Lambda::Function', {
        Properties: {
          Environment: { Variables: Match.objectLike({ DB_PASSWORD_PARAMETER: Match.anyValue() }) },
        },
      }),
    ) as { Properties: Record<string, unknown> }[];
    expect(functions).toHaveLength(8);
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-api',
      Environment: { Variables: Match.objectLike({ TRUST_PROXY: '2' }) },
    });
    for (const { Properties } of functions) {
      expect(Properties.Runtime).toBe('nodejs24.x');
      expect(Properties.Architectures).toEqual(['arm64']);
      expect(Properties.VpcConfig).toBeUndefined();
    }
  });

  it('fetches at most 8 hosts at once and schedules dispatch, purge, prune, and compaction', () => {
    app.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 1,
      ScalingConfig: { MaximumConcurrency: 8 },
    });
    app.resourceCountIs('AWS::Scheduler::Schedule', 4);
    app.hasResourceProperties('AWS::Scheduler::Schedule', {
      ScheduleExpression: 'cron(0/30 * * * ? *)',
    });
  });

  it('traces every function through the ADOT layer at the stage rate, without active tracing', () => {
    const functions = Object.values(
      app.findResources('AWS::Lambda::Function', {
        Properties: {
          Environment: { Variables: Match.objectLike({ DB_PASSWORD_PARAMETER: Match.anyValue() }) },
        },
      }),
    ) as {
      Properties: {
        Layers?: string[];
        TracingConfig?: unknown;
        Environment: { Variables: Record<string, string> };
      };
    }[];
    for (const { Properties } of functions) {
      expect(Properties.Layers).toEqual([ADOT_LAYER_ARN]);
      expect(Properties.TracingConfig).toBeUndefined();
      expect(Properties.Environment.Variables).toMatchObject({
        AWS_LAMBDA_EXEC_WRAPPER: '/opt/otel-instrument',
        OTEL_TRACES_SAMPLER: 'traceidratio',
        OTEL_TRACES_SAMPLER_ARG: String(dev.traceSampling),
        OTEL_AWS_APPLICATION_SIGNALS_ENABLED: 'false',
        OTEL_NODE_DISABLED_INSTRUMENTATIONS: 'http',
      });
    }
    app.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'] }),
        ]),
      },
    });

    const untraced = Template.fromStack(
      new NewsesStage(newApp(), 'Test', { stage: { ...dev, traceSampling: 0 }, webDir }).app,
    );
    for (const fn of Object.values(untraced.findResources('AWS::Lambda::Function'))) {
      expect(JSON.stringify(fn)).not.toContain('otel-instrument');
    }
  });

  it('names the instance, links the source, and suggests a distributor only when set', () => {
    const variables = (template: Template) =>
      Object.values(
        template.findResources('AWS::Lambda::Function', {
          Properties: {
            Environment: {
              Variables: Match.objectLike({ DB_PASSWORD_PARAMETER: Match.anyValue() }),
            },
          },
        }),
      ).map(
        (fn) =>
          (fn as { Properties: { Environment: { Variables: Record<string, unknown> } } }).Properties
            .Environment.Variables,
      );
    const stage = (instanceName?: string, sourceUrl?: string, pushDistributorUrl?: string) =>
      Template.fromStack(
        new NewsesStage(newApp(), 'Test', {
          stage: { ...dev, instanceName, sourceUrl, pushDistributorUrl },
          webDir,
        }).app,
      );
    for (const env of variables(stage())) {
      expect(env).not.toHaveProperty('INSTANCE_NAME');
      expect(env).not.toHaveProperty('SOURCE_URL');
      expect(env).not.toHaveProperty('PUSH_DISTRIBUTOR_URL');
    }
    for (const env of variables(
      stage('Home', 'https://git.example/fork', 'https://ntfy.newses.invalid'),
    ))
      expect(env).toMatchObject({
        INSTANCE_NAME: 'Home',
        SOURCE_URL: 'https://git.example/fork',
        PUSH_DISTRIBUTOR_URL: 'https://ntfy.newses.invalid',
      });
  });

  it('reads push tokens from their parameter only when the stage sets pushTokens', () => {
    const reads = (template: Template) =>
      Object.values(template.findResources('AWS::IAM::Policy'))
        .flatMap(
          (policy) =>
            (policy as { Properties: { PolicyDocument: { Statement: unknown[] } } }).Properties
              .PolicyDocument.Statement,
        )
        .filter((statement) => JSON.stringify(statement).includes('push-tokens'));
    expect(reads(app)).toEqual([]);
    expect(JSON.stringify(app.toJSON())).not.toContain('PUSH_TOKENS_PARAMETER');

    const withTokens = Template.fromStack(
      new NewsesStage(newApp(), 'Test', { stage: { ...dev, pushTokens: true }, webDir }).app,
    );
    const functions = Object.values(
      withTokens.findResources('AWS::Lambda::Function', {
        Properties: {
          Environment: { Variables: Match.objectLike({ DB_PASSWORD_PARAMETER: Match.anyValue() }) },
        },
      }),
    );
    expect(functions.length).toBeGreaterThan(0);
    for (const fn of functions)
      expect(JSON.stringify(fn)).toContain('"PUSH_TOKENS_PARAMETER":"/newses/dev/push-tokens"');
    expect(reads(withTokens).length).toBe(functions.length);
    for (const statement of reads(withTokens))
      expect(JSON.stringify(statement)).toContain('ssm:GetParameter');
  });

  it('publishes operations alerts from tick to the stage topic', () => {
    app.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'newses-dev-alerts' });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-tick',
      Environment: { Variables: Match.objectLike({ ALERT_TOPIC_ARN: Match.anyValue() }) },
    });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-api',
      Environment: {
        Variables: Match.not(Match.objectLike({ ALERT_TOPIC_ARN: Match.anyValue() })),
      },
    });
  });

  it('migrates before any other function is updated', () => {
    const [trigger] = Object.keys(app.findResources('Custom::Trigger'));
    const functions = app.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: Match.stringLikeRegexp('^newses-dev-') },
    });
    const resources = Object.values(functions) as {
      Properties: { FunctionName: string };
      DependsOn?: string[];
    }[];
    const others = resources.filter((fn) => fn.Properties.FunctionName !== 'newses-dev-migrate');
    expect(others).toHaveLength(7);
    const early = others
      .filter((fn) => !trigger || !(fn.DependsOn ?? []).includes(trigger))
      .map((fn) => fn.Properties.FunctionName);
    expect(early).toEqual([]);
  });

  it('sends digests from their queue, one per invocation and at most 2 at once', () => {
    app.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'newses-dev-digest-send',
      VisibilityTimeout: 1800,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 2 }),
    });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-digest',
      Timeout: 600,
    });
    app.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionName: Match.objectLike({ Ref: Match.stringLikeRegexp('^digestFunction') }),
      BatchSize: 1,
      ScalingConfig: { MaximumConcurrency: 2 },
    });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-api',
      Environment: { Variables: Match.objectLike({ DIGEST_SEND_QUEUE_URL: Match.anyValue() }) },
    });
    // The api queues them; it invokes no function.
    const invokes = Object.values(app.findResources('AWS::IAM::Policy'))
      .map((policy) => policy as { Properties: { PolicyDocument: unknown; Roles: unknown } })
      .filter(
        (policy) =>
          JSON.stringify(policy.Properties.PolicyDocument).includes('lambda:InvokeFunction') &&
          JSON.stringify(policy.Properties.Roles).includes('apiFunction'),
      );
    expect(invokes).toEqual([]);
  });

  it('emails users through SES from the stage domain when the stage sets mail', () => {
    app.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: 'reader-dev.newses.invalid',
      MailFromAttributes: { MailFromDomain: 'bounce.reader-dev.newses.invalid' },
    });
    app.hasResourceProperties('AWS::SES::ConfigurationSet', {
      Name: 'newses-dev-mail',
      SuppressionOptions: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
    });
    // Three Easy DKIM CNAMEs, and the MAIL FROM domain's MX and SPF records.
    const records = Object.values(app.findResources('AWS::Route53::RecordSet')).map(
      (r) => (r as { Properties: { Type: string } }).Properties.Type,
    );
    expect(records.sort()).toEqual(['CNAME', 'CNAME', 'CNAME', 'MX', 'TXT']);
    app.hasResourceProperties('AWS::Route53::RecordSet', {
      Type: 'MX',
      ResourceRecords: [`10 feedback-smtp.${REGION}.amazonses.com`],
    });

    // The roles of the policies that may send through SES.
    const sesSenders = (template: Template) =>
      Object.values(template.findResources('AWS::IAM::Policy'))
        .map((policy) => policy as { Properties: { PolicyDocument: unknown; Roles: unknown } })
        .filter((policy) => JSON.stringify(policy.Properties.PolicyDocument).includes('ses:Send'))
        .map((policy) => JSON.stringify(policy.Properties.Roles));
    const senders = sesSenders(app);
    expect(senders).toHaveLength(2);
    expect(senders.join()).toMatch(/apiFunction/);
    expect(senders.join()).toMatch(/digestFunction/);
    expect(senders.join()).not.toMatch(/tickFunction/);
    // tick queues digests only when mail is configured.
    for (const name of ['api', 'digest', 'tick'])
      app.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `newses-dev-${name}`,
        Environment: {
          Variables: Match.objectLike({ MAIL_SES_CONFIGURATION_SET: Match.anyValue() }),
        },
      });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-fetch',
      Environment: {
        Variables: Match.not(Match.objectLike({ MAIL_SES_CONFIGURATION_SET: Match.anyValue() })),
      },
    });

    const withoutMail = Template.fromStack(
      new NewsesStage(newApp(), 'Test', { stage: { ...dev, mail: false }, webDir }).app,
    );
    withoutMail.resourceCountIs('AWS::SES::EmailIdentity', 0);
    withoutMail.resourceCountIs('AWS::SES::ConfigurationSet', 0);
    withoutMail.resourceCountIs('AWS::Route53::RecordSet', 0);
    expect(sesSenders(withoutMail)).toEqual([]);
    expect(JSON.stringify(withoutMail.toJSON())).not.toContain('MAIL_SES_CONFIGURATION_SET');
  });

  it('archives in the blob bucket, catalogued for Athena by month, on both stages', () => {
    data.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            Prefix: 'archive/entries/',
            Transitions: [{ StorageClass: 'INTELLIGENT_TIERING', TransitionInDays: 0 }],
          }),
        ]),
      },
    });
    data.hasOutput('BlobBucket', {});
    data.hasResourceProperties('AWS::Glue::Database', {
      DatabaseInput: { Name: 'newses_dev' },
    });
    data.hasResourceProperties('AWS::Glue::Table', {
      TableInput: Match.objectLike({
        Name: 'archive_entries',
        PartitionKeys: [{ Name: 'month', Type: 'string' }],
        Parameters: Match.objectLike({
          'projection.month.type': 'date',
          'projection.month.format': 'yyyy-MM',
        }),
        StorageDescriptor: Match.objectLike({
          Columns: Match.arrayWith([
            { Name: 'id', Type: 'bigint' },
            { Name: 'sort_at', Type: 'timestamp' },
            {
              Name: 'enclosures',
              Type: 'array<struct<url:string,mime_type:string,length:bigint,width:int,height:int,duration_seconds:int>>',
            },
          ]),
        }),
      }),
    });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-tick',
      Environment: { Variables: Match.objectLike({ ARCHIVE_ENABLED: 'true' }) },
    });
    expect(prod.archive).toBe(true);
  });

  it('reads and compacts the archive through an Athena workgroup', () => {
    data.hasResourceProperties('AWS::Athena::WorkGroup', {
      Name: 'newses-dev',
      WorkGroupConfiguration: Match.objectLike({ EnforceWorkGroupConfiguration: true }),
    });
    app.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'newses-dev-api',
      Environment: {
        Variables: Match.objectLike({
          ARCHIVE_ATHENA_WORKGROUP: 'newses-dev',
          ARCHIVE_ATHENA_DATABASE: 'newses_dev',
        }),
      },
    });
    app.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: Match.arrayWith(['athena:StartQueryExecution']) }),
        ]),
      },
    });
    app.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'newses-dev-archive-compact',
      ScheduleExpression: 'cron(0 4 * * ? *)',
    });
  });
});

describe('Edge', () => {
  it('serves the SPA from a private bucket and the API paths from the HTTP API', () => {
    edge.resourceCountIs('AWS::CloudFront::OriginAccessControl', 3);
    edge.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: [dev.domainName],
        ViewerCertificate: Match.objectLike({ AcmCertificateArn: CERTIFICATE_ARN }),
        CacheBehaviors: [
          Match.objectLike({ PathPattern: '/downloads' }),
          Match.objectLike({ PathPattern: '/downloads/*', AllowedMethods: ['GET', 'HEAD'] }),
          // Managed CachingOptimized policy.
          Match.objectLike({
            PathPattern: '/api/v1/images/*',
            CachePolicyId: '658327ea-f89d-4fab-a63d-7e88639e58f6',
          }),
          Match.objectLike({ PathPattern: '/favicons/*', AllowedMethods: ['GET', 'HEAD'] }),
          // Managed CachingDisabled policy.
          Match.objectLike({
            PathPattern: '/changes/*',
            AllowedMethods: ['GET', 'HEAD'],
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
          }),
          ...API_PATHS.map((path) => Match.objectLike({ PathPattern: path })),
        ],
      }),
    });
    edge.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: `${dev.domainName}.`,
      Type: 'A',
    });
  });
});

describe('Feed icons', () => {
  it('serves them from the blob bucket, cached for a year and sandboxed', () => {
    edge.hasResourceProperties('AWS::CloudFront::CachePolicy', {
      CachePolicyConfig: Match.objectLike({ Name: 'newses-dev-favicons', DefaultTTL: 31536000 }),
    });
    edge.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        Name: 'newses-dev-favicon-headers',
        CustomHeadersConfig: {
          Items: [
            {
              Header: 'cache-control',
              Value: 'public, max-age=31536000, immutable',
              Override: true,
            },
          ],
        },
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp('sandbox'),
          }),
        }),
      }),
    });
  });

  it('lets CloudFront read only the icons and change markers in the blob bucket', () => {
    const objects = (prefix: string) => ({
      'Fn::Join': ['', [Match.objectLike({ 'Fn::GetAtt': Match.anyValue() }), `/${prefix}/*`]],
    });
    data.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Principal: { Service: 'cloudfront.amazonaws.com' },
            Action: 's3:GetObject',
            Resource: [objects('favicons'), objects('changes')],
            Condition: {
              ArnLike: { 'AWS:SourceArn': `arn:aws:cloudfront::${ACCOUNT}:distribution/*` },
            },
          }),
        ]),
      },
    });
  });
});

describe('Change markers', () => {
  it('reach the bucket on every poll, readable from the apps, never cached by browsers', () => {
    edge.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        Name: 'newses-dev-changes-headers',
        CustomHeadersConfig: {
          Items: [{ Header: 'cache-control', Value: 'no-cache', Override: true }],
        },
        CorsConfig: {
          AccessControlAllowOrigins: { Items: ['*'] },
          AccessControlAllowMethods: { Items: ['GET', 'HEAD'] },
          AccessControlAllowHeaders: { Items: ['*'] },
          AccessControlAllowCredentials: false,
          OriginOverride: true,
        },
      }),
    });
  });

  it('leaves CORS headers to the CORS config, as CloudFront refuses them as custom headers', () => {
    const custom = Object.values(edge.findResources('AWS::CloudFront::ResponseHeadersPolicy'))
      .flatMap(
        (policy) =>
          (
            policy as {
              Properties: {
                ResponseHeadersPolicyConfig: {
                  CustomHeadersConfig?: { Items: { Header: string }[] };
                };
              };
            }
          ).Properties.ResponseHeadersPolicyConfig.CustomHeadersConfig?.Items ?? [],
      )
      .map((item) => item.Header.toLowerCase());
    expect(custom.filter((header) => header.startsWith('access-control-'))).toEqual([]);
  });
});

describe('Downloads', () => {
  it('keeps downloads in their own named bucket, where superseded prereleases expire', () => {
    edge.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: `newses-dev-downloads-${ACCOUNT}`,
      LifecycleConfiguration: {
        Rules: [
          Match.objectLike({
            TagFilters: [{ Key: 'superseded', Value: 'true' }],
            ExpirationInDays: 30,
          }),
        ],
      },
    });
    edge.hasResourceProperties('AWS::CloudFront::Function', {
      Name: 'newses-dev-downloads-index',
    });
  });

  it("lets the stage's project site read them, and no other origin", () => {
    edge.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        Name: 'newses-dev-downloads-headers',
        CorsConfig: Match.objectLike({
          AccessControlAllowOrigins: { Items: ['https://dev.newses.invalid'] },
          AccessControlAllowMethods: { Items: ['GET', 'HEAD'] },
          AccessControlAllowCredentials: false,
          OriginOverride: true,
        }),
      }),
    });
    const { downloadsCorsOrigins: _, ...withoutSite } = dev;
    const bare = Template.fromStack(
      new NewsesStage(newApp(), 'Bare', { stage: withoutSite, webDir }).edge,
    );
    bare.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        Name: 'newses-dev-downloads-headers',
        CorsConfig: Match.absent(),
      }),
    });
  });
});

describe('Release', () => {
  it('releases from prerelease tags to dev, and other version tags to prod', () => {
    for (const config of STAGES) {
      const template = Template.fromStack(
        new NewsesStage(newApp(), 'Test', { stage: config, webDir }).release,
      );
      template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
        Name: `newses-${config.name}-release`,
        Triggers: [
          Match.objectLike({
            GitConfiguration: Match.objectLike({
              Push: [
                {
                  Tags:
                    config.name === 'prod'
                      ? { Includes: ['v*'], Excludes: ['v*-*'] }
                      : { Includes: ['v*-*'] },
                },
              ],
            }),
          }),
        ],
      });
    }
  });

  it('builds and publishes only for a tag', () => {
    release.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Stages: [
        Match.objectLike({ Name: 'Source' }),
        Match.objectLike({
          Name: 'Build',
          BeforeEntry: Match.anyValue(),
          Actions: [
            Match.objectLike({ Name: 'LinuxAndroid' }),
            Match.objectLike({ Name: 'Windows' }),
            Match.objectLike({ Name: 'ImageAmd64' }),
            Match.objectLike({ Name: 'ImageArm64' }),
          ],
        }),
        Match.objectLike({ Name: 'Publish', BeforeEntry: Match.anyValue() }),
      ],
    });
  });

  it("gives each leg only its own signing parameters, and only publish the stage's downloads", () => {
    const policies = Object.entries(release.findResources('AWS::IAM::Policy')).map(
      ([id, policy]) => [id, JSON.stringify(policy)] as const,
    );
    const policy = (role: string) => {
      const found = policies.find(([id]) => id.startsWith(role));
      if (!found) throw new Error(`No policy for ${role}`);
      return found[1];
    };
    expect(policy('LinuxRole')).toContain('/newses/release/android-signing/keystore');
    expect(policy('LinuxRole')).not.toContain('windows-signing');
    expect(policy('WindowsRole')).toContain('/newses/release/windows-signing/client-secret');
    expect(policy('WindowsRole')).not.toContain('android-signing');
    expect(policy('PublishRole')).not.toMatch(/(windows|android)-signing/);
    for (const [id, document] of policies) {
      expect(document.includes(`newses-dev-downloads-${ACCOUNT}`)).toBe(
        id.startsWith('PublishRole'),
      );
      expect(document).not.toContain('newses-prod');
    }
  });

  it('builds the server image natively on each architecture, privileged', () => {
    release.hasResourceProperties('AWS::CodeBuild::Project', {
      Name: 'newses-dev-release-image-amd64',
      Source: Match.objectLike({ BuildSpec: 'infra/buildspec/release-image.yml' }),
      Environment: Match.objectLike({
        Type: 'LINUX_CONTAINER',
        PrivilegedMode: true,
        EnvironmentVariables: Match.arrayWith([
          {
            Name: 'IMAGE_REPOSITORY',
            Type: 'PLAINTEXT',
            Value: 'public.ecr.aws/your-alias/newses',
          },
          { Name: 'IMAGE_ARCH', Type: 'PLAINTEXT', Value: 'amd64' },
        ]),
      }),
    });
    release.hasResourceProperties('AWS::CodeBuild::Project', {
      Name: 'newses-dev-release-image-arm64',
      Environment: Match.objectLike({ Type: 'ARM_CONTAINER', PrivilegedMode: true }),
    });
    release.hasResourceProperties('AWS::CodeBuild::Project', {
      Name: 'newses-dev-release-publish',
      Environment: Match.objectLike({ PrivilegedMode: true }),
    });
    release.hasOutput('ImageArm64Project', { Value: Match.anyValue() });
  });

  it('lets the image legs push to the repository, and only publish tag and delete', () => {
    const policies = Object.entries(release.findResources('AWS::IAM::Policy')).map(
      ([id, policy]) => [id, JSON.stringify(policy)] as const,
    );
    for (const [id, document] of policies) {
      const image = id.startsWith('ImageAmd64Role') || id.startsWith('ImageArm64Role');
      const publishes = id.startsWith('PublishRole');
      expect(document.includes('ecr-public:PutImage')).toBe(image || publishes);
      expect(document.includes('ecr-public:BatchDeleteImage')).toBe(publishes);
      if (image || publishes) {
        expect(document).toContain(':ecr-public::');
        expect(document).toContain(':repository/newses"');
        expect(document).toContain('sts:GetServiceBearerToken');
      }
    }
  });

  it('builds and publishes no image for a stage without a repository', () => {
    const template = Template.fromStack(
      new NewsesStage(newApp(), 'Test', {
        stage: { ...dev, imageRepository: undefined },
        webDir,
      }).release,
    );
    template.resourceCountIs('AWS::CodeBuild::Project', 3);
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Name: 'newses-dev-release-publish',
      Environment: Match.objectLike({ PrivilegedMode: false }),
    });
    expect(JSON.stringify(template.toJSON())).not.toContain('ecr-public');
    expect(JSON.stringify(template.toJSON())).not.toContain('image-signing');
  });

  it('lets only the publish leg sign the image, with the key the alias names', () => {
    const policies = Object.entries(release.findResources('AWS::IAM::Policy')).map(
      ([id, policy]) => [id, JSON.stringify(policy)] as const,
    );
    for (const [id, document] of policies) {
      expect(document.includes('kms:Sign')).toBe(id.startsWith('PublishRole'));
    }
    release.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ['kms:Sign', 'kms:GetPublicKey', 'kms:DescribeKey'],
            Condition: {
              'ForAnyValue:StringEquals': { 'kms:ResourceAliases': 'alias/newses-image-signing' },
            },
          }),
        ]),
      }),
    });
    const publish = JSON.stringify(
      Object.values(release.findResources('AWS::CodeBuild::Project')).find((project) =>
        JSON.stringify(project).includes('newses-dev-release-publish'),
      ),
    );
    expect(publish).toContain('IMAGE_SIGNING_KEY');
    expect(publish).toContain(':alias/newses-image-signing');
  });

  it("reports each run's result to the stage's pipelines topic", () => {
    release.hasResourceProperties('AWS::CodeStarNotifications::NotificationRule', {
      Name: 'newses-dev-release-results',
      EventTypeIds: [
        'codepipeline-pipeline-pipeline-execution-succeeded',
        'codepipeline-pipeline-pipeline-execution-failed',
      ],
      Targets: [{ TargetType: 'SNS', TargetAddress: Match.anyValue() }],
    });
    const [rule] = Object.values(
      release.findResources('AWS::CodeStarNotifications::NotificationRule'),
    );
    expect(JSON.stringify(rule)).toContain(':newses-dev-pipelines');
  });
});

describe('PipelineStack', () => {
  it.each(STAGES)('deploys $name from the $branch branch', (config) => {
    const root = newApp();
    const pipeline = new PipelineStack(root, `newses-${config.name}-pipeline`, {
      env: { account: ACCOUNT, region: REGION },
      stage: config,
      webDir,
    });
    const template = Template.fromStack(pipeline);
    template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Stages: Match.arrayWith([
        Match.objectLike({
          Name: 'Source',
          Actions: [
            Match.objectLike({ Configuration: Match.objectLike({ BranchName: config.branch }) }),
          ],
        }),
      ]),
    });
    const [codePipeline] = Object.values(template.findResources('AWS::CodePipeline::Pipeline')) as {
      Properties: { Stages: { Name: string; Actions: { Name: string; RunOrder: number }[] }[] };
    }[];
    const stages = codePipeline?.Properties.Stages ?? [];
    const stageNames = stages.map((s) => s.Name);
    // The stage's functions read the shared database's address when they deploy.
    expect(stageNames.indexOf('newses-db')).toBeGreaterThan(-1);
    expect(stageNames.indexOf('newses-db')).toBeLessThan(
      stageNames.indexOf(`newses-${config.name}`),
    );
    // One action per stack, without change sets; the budget and release stacks deploy first,
    // alongside the stage's params and data, and the smoke test runs after the edge.
    expect(
      stages
        .flatMap((s) => s.Actions)
        .map((a) => a.Name)
        .filter((name) => name.endsWith('.Prepare')),
    ).toEqual([]);
    const runOrders = Object.fromEntries(
      stages
        .find((s) => s.Name === `newses-${config.name}`)
        ?.Actions.map((a) => [a.Name, a.RunOrder]) ?? [],
    );
    expect(runOrders).toEqual({
      'newses-budget.newses-budget.Deploy': 1,
      [`newses-${config.name}.params.Deploy`]: 1,
      [`newses-${config.name}.data.Deploy`]: 1,
      [`newses-${config.name}.release.Deploy`]: 1,
      [`newses-${config.name}.app.Deploy`]: 2,
      [`newses-${config.name}.edge.Deploy`]: 3,
      [`newses-${config.name}.SmokeTest`]: 4,
    });
    // Inline buildspecs are JSON; the asset publishing project names a buildspec file instead.
    const buildSpecs = Object.values(template.findResources('AWS::CodeBuild::Project'))
      .map(
        (project) =>
          (project as { Properties: { Source: { BuildSpec: string } } }).Properties.Source
            .BuildSpec,
      )
      .filter((spec) => spec.startsWith('{'))
      .map(
        (spec) =>
          JSON.parse(spec) as {
            phases: {
              install?: { 'runtime-versions'?: Record<string, unknown>; commands?: string[] };
              build?: { commands?: string[] };
            };
          },
      );
    const synth = buildSpecs.find((spec) =>
      spec.phases.install?.commands?.includes('corepack enable'),
    );
    expect(synth?.phases.install?.['runtime-versions']).toEqual({ nodejs: 24 });
    // The stages' plugins are installed, after the checks, for the bundles synth makes.
    const commands = synth?.phases.build?.commands ?? [];
    const step = (command: string) => commands.findIndex((c) => c.startsWith(command));
    expect(step('pnpm check')).toBeGreaterThanOrEqual(0);
    expect(step('pnpm --filter @newses/infra plugins:install')).toBeGreaterThan(step('pnpm check'));
    expect(step('cd infra && pnpm exec cdk synth')).toBeGreaterThan(
      step('pnpm --filter @newses/infra plugins:install'),
    );
    // All build projects log to the pipeline's own expiring group.
    for (const project of Object.values(template.findResources('AWS::CodeBuild::Project'))) {
      expect(project).toMatchObject({
        Properties: {
          LogsConfig: { CloudWatchLogs: { GroupName: expect.anything() as unknown } },
        },
      });
    }
    template.resourcePropertiesCountIs(
      'AWS::CodeBuild::Project',
      { Description: Match.stringLikeRegexp('FileAsset') },
      1,
    );
    // Each run's result goes to the stage's pipelines topic, which CodeStar Notifications may use.
    template.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: `newses-${config.name}-pipelines`,
    });
    template.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: [
          Match.objectLike({ Principal: { Service: 'codestar-notifications.amazonaws.com' } }),
        ],
      },
    });
    template.hasResourceProperties('AWS::CodeStarNotifications::NotificationRule', {
      Name: `newses-${config.name}-deploy-results`,
      EventTypeIds: [
        'codepipeline-pipeline-pipeline-execution-succeeded',
        'codepipeline-pipeline-pipeline-execution-failed',
      ],
      Targets: [{ TargetType: 'SNS', TargetAddress: { Ref: Match.stringLikeRegexp('^Results') } }],
    });
    // Created once the topic lets CodeStar Notifications publish, or the service refuses it.
    template.hasResource('AWS::CodeStarNotifications::NotificationRule', {
      DependsOn: Match.arrayWith([Match.stringLikeRegexp('^ResultsPolicy')]),
    });
    const stackNames = root.node
      .findAll()
      .filter((c): c is Stack => Stack.isStack(c))
      .map((s) => s.stackName);
    expect(stackNames.sort()).toEqual(
      [
        'newses-budget',
        'newses-db',
        'newses-db-params',
        ...['app', 'data', 'edge', 'params', 'pipeline', 'release'].map(
          (part) => `newses-${config.name}-${part}`,
        ),
      ].sort(),
    );
  });
});

describe('Budget', () => {
  const budgetStacks = sharedStacks('newses-budget');

  it('deploys the same project budget from both pipelines, notifying its own topic', () => {
    app.resourceCountIs('AWS::Budgets::Budget', 0);
    const [fromDev, fromProd] = budgetStacks;
    expect(fromDev?.toJSON()).toEqual(fromProd?.toJSON());
    const budget = budgetStacks[0];
    if (!budget) throw new Error('budget stack');
    budget.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({
        BudgetName: 'newses',
        BudgetLimit: { Amount: BUDGET_USD, Unit: 'USD' },
        FilterExpression: {
          And: [
            { Tags: { Key: 'project', Values: ['newses'], MatchOptions: ['EQUALS'] } },
            { Not: { Dimensions: { Key: 'SERVICE', Values: BUILD_SERVICES } } },
          ],
        },
      }),
      NotificationsWithSubscribers: [
        Match.objectLike({
          Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 80 }),
        }),
        Match.objectLike({
          Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 100 }),
        }),
        Match.objectLike({
          Notification: Match.objectLike({ NotificationType: 'FORECASTED', Threshold: 100 }),
        }),
      ],
    });
    budget.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: [Match.objectLike({ Principal: { Service: 'budgets.amazonaws.com' } })],
      },
    });
    // Tagged with the project only, so neither stage claims it.
    budget.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'newses-budget',
      Tags: [{ Key: 'project', Value: 'newses' }],
    });
  });
});
