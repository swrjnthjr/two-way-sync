import type { Server } from 'node:http';
import type { Express } from 'express';
import { type AppEnv, loadEnv } from './config/env';
import { createLogger, type Logger } from './config/logger';
import { createDatabase, type DatabaseHandle } from './db/client';
import { SalesforceHttpClient } from './integrations/salesforce/salesforce-http.client';
import { createExpressApp } from './app';
import { createRootRouter } from './routes/index';

export interface SyncApplication {
  env: AppEnv;
  logger: Logger;
  dbHandle: DatabaseHandle;
  salesforceClient: SalesforceHttpClient;
  app: Express;
  startHttpServer(port?: number): Promise<{ server: Server; port: number; baseUrl: string }>;
  stop(): Promise<void>;
}

export function createSyncApplication(envOverrides?: Partial<Record<keyof AppEnv, string>>): SyncApplication {
  const env = loadEnv(envOverrides);
  const logger = createLogger(env.LOG_LEVEL);
  const dbHandle = createDatabase(env.DATABASE_URL);
  const salesforceClient = new SalesforceHttpClient({
    baseUrl: env.SALESFORCE_BASE_URL,
    apiToken: env.SALESFORCE_API_TOKEN,
    integrationUserId: env.SALESFORCE_INTEGRATION_USER_ID,
  });

  const rootRouter = createRootRouter();
  const app = createExpressApp({ logger, rootRouter });

  let httpServer: Server | null = null;

  return {
    env,
    logger,
    dbHandle,
    salesforceClient,
    app,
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
