import type { Server } from 'node:http';
import type { Express } from 'express';
import { createExpressApp } from './app';
import { type AppEnv, loadEnv } from './config/env';
import { createLogger, type Logger } from './config/logger';
import { AuditController } from './controllers/audit.controller';
import { HealthController } from './controllers/health.controller';
import { JobController } from './controllers/job.controller';
import { PortalEventController } from './controllers/portal-event.controller';
import { ReconciliationController } from './controllers/reconciliation.controller';
import { WebhookController } from './controllers/webhook.controller';
import { createDatabase, type DatabaseHandle } from './db/client';
import { CircuitBreaker } from './integrations/salesforce/circuit-breaker';
import { GlobalRateLimiter } from './integrations/salesforce/rate-limiter';
import { SalesforceHttpClient } from './integrations/salesforce/salesforce-http.client';
import { AuditLogModel } from './models/audit-log.model';
import { CheckpointModel } from './models/checkpoint.model';
import { IdMappingModel } from './models/id-mapping.model';
import { InboundEventModel } from './models/inbound-event.model';
import { OutboundJobModel } from './models/outbound-job.model';
import { PortalModel } from './models/portal.model';
import { RecordStateModel } from './models/record-state.model';
import { UserMappingModel } from './models/user-mapping.model';
import { createAuditRouter } from './routes/audit.routes';
import { createHealthRouter } from './routes/health.routes';
import { createRootRouter } from './routes/index';
import { createJobRouter } from './routes/job.routes';
import { createPortalEventRouter } from './routes/portal-event.routes';
import { createReconciliationRouter } from './routes/reconciliation.routes';
import { createWebhookRouter } from './routes/webhook.routes';
import { AuditQueryService } from './services/audit-query.service';
import { ConflictResolutionService } from './services/conflict-resolution.service';
import { FieldDiffService } from './services/field-diff.service';
import { InboundSyncService } from './services/inbound-sync.service';
import { JobAdminService } from './services/job-admin.service';
import { OutboundDispatchService } from './services/outbound-dispatch.service';
import { OutboundIngestService } from './services/outbound-ingest.service';
import { ReconciliationService } from './services/reconciliation.service';
import { DeferredInboundWorker } from './workers/deferred-inbound.worker';
import { OutboundWorker } from './workers/outbound.worker';
import { ReconciliationWorker } from './workers/reconciliation.worker';

export interface SyncApplication {
  env: AppEnv;
  logger: Logger;
  dbHandle: DatabaseHandle;
  salesforceClient: SalesforceHttpClient;
  rateLimiter: GlobalRateLimiter;
  circuitBreaker: CircuitBreaker;
  outboundWorker: OutboundWorker;
  deferredInboundWorker: DeferredInboundWorker;
  reconciliationWorker: ReconciliationWorker;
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

  const rateLimiter = new GlobalRateLimiter(env.SALESFORCE_RATE_LIMIT_RPS);
  const circuitBreaker = new CircuitBreaker({
    failureThreshold: env.CIRCUIT_BREAKER_FAILURE_THRESHOLD,
    resetTimeoutMs: env.CIRCUIT_BREAKER_RESET_TIMEOUT_MS,
  });

  const salesforceClient = new SalesforceHttpClient({
    baseUrl: env.SALESFORCE_BASE_URL,
    apiToken: env.SALESFORCE_API_TOKEN,
    integrationUserId: env.SALESFORCE_INTEGRATION_USER_ID,
    rateLimiter,
    circuitBreaker,
  });

  const portalModel = new PortalModel();
  const idMappingModel = new IdMappingModel();
  const inboundEventModel = new InboundEventModel();
  const userMappingModel = new UserMappingModel();
  const recordStateModel = new RecordStateModel();
  const outboundJobModel = new OutboundJobModel();
  const auditLogModel = new AuditLogModel();
  const checkpointModel = new CheckpointModel();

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

  const reconciliationService = new ReconciliationService({
    db: dbHandle.db,
    logger,
    salesforceClient,
    checkpointModel,
    inboundSyncService,
  });

  const auditQueryService = new AuditQueryService(dbHandle.db, auditLogModel);
  const jobAdminService = new JobAdminService(dbHandle.db, outboundJobModel);

  const reconciliationWorker = new ReconciliationWorker({
    logger,
    reconciliationService,
    circuitBreaker,
    intervalMs: env.RECONCILIATION_INTERVAL_MS,
  });

  const outboundWorker = new OutboundWorker({
    db: dbHandle.db,
    logger,
    outboundJobModel,
    dispatchService: outboundDispatchService,
    circuitBreaker,
    onOutageRecovered: () => reconciliationWorker.triggerAsync(),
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

  const webhookController = new WebhookController(inboundSyncService);
  const portalEventController = new PortalEventController(outboundIngestService);
  const auditController = new AuditController(auditQueryService);
  const jobController = new JobController(jobAdminService);
  const reconciliationController = new ReconciliationController(reconciliationService);
  const healthController = new HealthController({
    db: dbHandle.db,
    outboundJobModel,
    inboundEventModel,
    checkpointModel,
    rateLimiter,
    circuitBreaker,
  });

  const rootRouter = createRootRouter({
    healthRouter: createHealthRouter(healthController),
    webhookRouter: createWebhookRouter(webhookController, env.SALESFORCE_WEBHOOK_SECRET),
    portalEventRouter: createPortalEventRouter(portalEventController, env.INTERNAL_API_KEY),
    auditRouter: createAuditRouter(auditController, env.INTERNAL_API_KEY),
    jobRouter: createJobRouter(jobController, env.INTERNAL_API_KEY),
    reconciliationRouter: createReconciliationRouter(
      reconciliationController,
      env.INTERNAL_API_KEY,
    ),
  });
  const app = createExpressApp({ logger, rootRouter });

  let httpServer: Server | null = null;

  return {
    env,
    logger,
    dbHandle,
    salesforceClient,
    rateLimiter,
    circuitBreaker,
    outboundWorker,
    deferredInboundWorker,
    reconciliationWorker,
    app,
    startWorkers() {
      outboundWorker.start();
      deferredInboundWorker.start();
      reconciliationWorker.start();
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
      await Promise.all([
        outboundWorker.stop(),
        deferredInboundWorker.stop(),
        reconciliationWorker.stop(),
      ]);
      if (httpServer) {
        const srv = httpServer;
        httpServer = null;
        await new Promise<void>((resolve, reject) => {
          srv.close((err) => (err ? reject(err) : resolve()));
          srv.closeAllConnections?.();
        });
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
