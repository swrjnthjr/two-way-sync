import { Router } from 'express';
import type { AuditController } from '../controllers/audit.controller';
import { validateRequest } from '../middleware/validate-request';
import { verifyInternalAuth } from '../middleware/verify-internal-auth';
import { auditPaginationQuerySchema, auditQueryParamsSchema } from '../shared/schemas';

export function createAuditRouter(
  controller: AuditController,
  internalApiKey: string,
): Router {
  const router = Router();

  router.get(
    '/:entityType/:portalId',
    verifyInternalAuth(internalApiKey),
    validateRequest({
      params: auditQueryParamsSchema,
      query: auditPaginationQuerySchema,
    }),
    controller.getEntityAuditHistory,
  );

  return router;
}
