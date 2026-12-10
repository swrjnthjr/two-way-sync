import { Router } from 'express';
import type { JobController } from '../controllers/job.controller';
import { validateRequest } from '../middleware/validate-request';
import { verifyInternalAuth } from '../middleware/verify-internal-auth';
import { deadLetterListQuerySchema, deadLetterReplayParamsSchema } from '../shared/schemas';

export function createJobRouter(controller: JobController, internalApiKey: string): Router {
  const router = Router();

  router.use(verifyInternalAuth(internalApiKey));

  router.get(
    '/dead-letter',
    validateRequest({ query: deadLetterListQuerySchema }),
    controller.listDeadLetters,
  );

  router.post(
    '/dead-letter/:jobId/replay',
    validateRequest({ params: deadLetterReplayParamsSchema }),
    controller.replayDeadLetter,
  );

  return router;
}
