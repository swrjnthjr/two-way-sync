import { Router, type Request, type Response } from 'express';

export interface RouteDependencies {
  webhookRouter?: Router;
  portalEventRouter?: Router;
  auditRouter?: Router;
  jobRouter?: Router;
  reconciliationRouter?: Router;
  healthRouter?: Router;
}

export function createRootRouter(deps: RouteDependencies = {}): Router {
  const router = Router();

  if (deps.healthRouter) {
    router.use(deps.healthRouter);
  } else {
    router.get('/health', (_req: Request, res: Response) => {
      res.status(200).json({ status: 'ok' });
    });
  }

  if (deps.webhookRouter) {
    router.use('/api/v1/webhooks', deps.webhookRouter);
  }
  if (deps.portalEventRouter) {
    router.use('/api/v1/portal', deps.portalEventRouter);
  }
  if (deps.auditRouter) {
    router.use('/api/v1/audit', deps.auditRouter);
  }
  if (deps.jobRouter) {
    router.use('/api/v1/jobs', deps.jobRouter);
  }
  if (deps.reconciliationRouter) {
    router.use('/api/v1/reconciliation', deps.reconciliationRouter);
  }

  return router;
}
