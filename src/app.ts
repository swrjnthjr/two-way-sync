import express, { type Express, type Request, type Router } from 'express';
import type { Logger } from './config/logger';
import { createErrorHandler } from './middleware/error-handler';

export interface AppDependencies {
  logger: Logger;
  rootRouter: Router;
}

export function createExpressApp({ logger, rootRouter }: AppDependencies): Express {
  const app = express();

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.use(rootRouter);
  app.use(createErrorHandler(logger));

  return app;
}
