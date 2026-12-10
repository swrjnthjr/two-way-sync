import type { Server } from 'node:http';
import type { Express } from 'express';
import { createExpressApp } from './app';
import { type AppEnv, loadEnv } from './config/env';
import { createLogger, type Logger } from './config/logger';
import { AuditController } from './controllers/audit.controller';
import { PortalEventController } from './controllers/portal-event.controller';
import { WebhookController } from './controllers/webhook.controller';
import { createDatabase, type DatabaseHandle } from './db/client';
import { SalesforceHttpClient } from './integrations/salesforce/salesforce-http.client';
import { AuditLogModel } from './models/audit-log.model';
import { IdMappingModel } from './models/id-mapping.model';
import { InboundEventModel } from './models/inbound-event.model';
import { OutboundJobModel } from './models/outbound-job.model';
import { PortalModel } from './models/portal.model';
import { RecordStateModel } from './models/record-state.model';
import { UserMappingModel } from './models/user-mapping.model';
import { createAuditRouter } from './routes/audit.routes';
import { createRootRouter } from './routes/index';
import { createPortalEventRouter } from './routes/portal-event.routes';
import { createWebhookRouter } from './routes/webhook.routes';
import { AuditQueryService } from './services/audit-query.service';
import { ConflictResolutionService } from './services/conflict-resolution.service';
import { FieldDiffService } from './services/field-diff.service';
import { InboundSyncService } from './services/inbound-sync.service';
import { OutboundDispatchService } from './services/outbound-dispatch.service';
import { OutboundIngestService } from './services/outbound-ingest.service';
import { DeferredInboundWorker } from './workers/deferred-inbound.worker';
import { OutboundWorker } from './workers/outbound.worker';

export interface SyncApplication {
  env: AppEnv;
  logger: Logger;
  dbHandle: DatabaseHandle;
  salesforceClient: SalesforceHttpClient;
  outboundWorker: OutboundWorker;
  app: Express;
  startWorkers(): void;
  startHttpServer(port?: number): Promise<{ server: Server; port: number; baseUrl: string }>;
  stop(): Promise<void>;
}

export function createSyncApplication(
  envOverrides?: Partial<Record<keyof AppEnv, string>>,
): SyncApplication {
  const env = loadEnv(envOverrides);
  const logger = createLogger(env.LOG_LEVEL);
  const dbHandle = createDatabase(env.DATABASE_URL);
  const salesforceClient = new SalesforceHttpClient({
    baseUrl: env.SALESFORCE_BASE_URL,
    apiToken: env.SALESFORCE_API_TOKEN,
    integrationUserId: env.SALESFORCE_INTEGRATION_USER_ID,
  });

  const portalModel = new PortalModel();
  const idMappingModel = new IdMappingModel();
  const inboundEventModel = new InboundEventModel();
  const userMappingModel = new UserMappingModel();
  const recordStateModel = new RecordStateModel();
  const outboundJobModel = new OutboundJobModel();
  const auditLogModel = new AuditLogModel();

  const fieldDiffService = new FieldDiffService();
  const conflictResolutionService = new ConflictResolutionService();

  const inboundSyncService = new InboundSyncService({
    db: dbHandle.db,
    logger,
    portalModel,
    idMappingModel,
    userMappingModel,
    recordStateModel,
    inboundEventModel,
    outboundJobModel,
    auditLogModel,
    fieldDiffService,
    conflictResolutionService,
    integrationUserId: env.SALESFORCE_INTEGRATION_USER_ID,
    maxOutboundAttempts: env.OUTBOUND_JOB_MAX_ATTEMPTS,
  });

  const outboundIngestService = new OutboundIngestService({
    db: dbHandle.db,
    idMappingModel,
    userMappingModel,
    recordStateModel,
    outboundJobModel,
    auditLogModel,
    fieldDiffService,
    conflictResolutionService,
    maxAttempts: env.OUTBOUND_JOB_MAX_ATTEMPTS,
  });

  const outboundDispatchService = new OutboundDispatchService({
    db: dbHandle.db,
    logger,
    salesforceClient,
    idMappingModel,
    userMappingModel,
    recordStateModel,
    outboundJobModel,
  });

  const outboundWorker = new OutboundWorker({
    db: dbHandle.db,
    logger,
    outboundJobModel,
    dispatchService: outboundDispatchService,
    pollIntervalMs: env.OUTBOUND_WORKER_POLL_MS,
    batchSize: env.OUTBOUND_WORKER_BATCH_SIZE,
    leaseMs: env.OUTBOUND_JOB_LEASE_MS,
  });

  const deferredInboundWorker = new DeferredInboundWorker({
    db: dbHandle.db,
    logger,
    inboundEventModel,
    inboundSyncService,
    pollIntervalMs: env.DEFERRED_INBOUND_POLL_MS,
    maxAttempts: env.DEFERRED_INBOUND_MAX_ATTEMPTS,
  });

  const auditQueryService = new AuditQueryService(dbHandle.db, auditLogModel);

  const webhookController = new WebhookController(inboundSyncService);
  const portalEventController = new PortalEventController(outboundIngestService);
  const auditController = new AuditController(auditQueryService);

  const rootRouter = createRootRouter({
    webhookRouter: createWebhookRouter(webhookController, env.SALESFORCE_WEBHOOK_SECRET),
    portalEventRouter: createPortalEventRouter(portalEventController, env.INTERNAL_API_KEY),
    auditRouter: createAuditRouter(auditController, env.INTERNAL_API_KEY),
  });
  const app = createExpressApp({ logger, rootRouter });

  let httpServer: Server | null = null;

  return {
    env,
    logger,
    dbHandle,
    salesforceClient,
    outboundWorker,
    app,
    startWorkers() {
      outboundWorker.start();
      deferredInboundWorker.start();
    },
    startHttpServer(port = env.PORT) {
      return new Promise((resolve) => {
        httpServer = app.listen(port, () => {
          const addr = httpServer?.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({
            server: httpServer!,
            port: boundPort,
            baseUrl: `http://127.0.0.1:${boundPort}`,
          });
        });
      });
    },
    async stop() {
      await Promise.all([outboundWorker.stop(), deferredInboundWorker.stop()]);
      if (httpServer) {
        await new Promise<void>((resolve, reject) => {
          httpServer?.close((err) => (err ? reject(err) : resolve()));
        });
        httpServer = null;
      }
      await dbHandle.close();
    },
  };
}

if (require.main === module) {
  const instance = createSyncApplication();
  instance.startWorkers();
  void instance.startHttpServer().then(({ baseUrl }) => {
    instance.logger.info('Two-way sync service started', { baseUrl });
  });

  const shutdown = async (signal: string): Promise<void> => {
    instance.logger.info('Shutting down sync service', { signal });
    await instance.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
