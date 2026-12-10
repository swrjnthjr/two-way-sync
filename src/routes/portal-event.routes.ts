import { Router } from 'express';
import type { PortalEventController } from '../controllers/portal-event.controller';
import { validateRequest } from '../middleware/validate-request';
import { verifyInternalAuth } from '../middleware/verify-internal-auth';
import { portalChangeEventSchema } from '../shared/schemas';

export function createPortalEventRouter(
  controller: PortalEventController,
  internalApiKey: string,
): Router {
  const router = Router();

  router.post(
    '/events',
    verifyInternalAuth(internalApiKey),
    validateRequest({ body: portalChangeEventSchema }),
    controller.ingestPortalEvent,
  );

  return router;
}
