import { Router } from 'express';
import type { WebhookController } from '../controllers/webhook.controller';
import { validateRequest } from '../middleware/validate-request';
import { verifyWebhookSignature } from '../middleware/verify-webhook-signature';
import { salesforceWebhookPayloadSchema } from '../shared/schemas';

export function createWebhookRouter(
  controller: WebhookController,
  webhookSecret: string,
): Router {
  const router = Router();

  router.post(
    '/salesforce',
    verifyWebhookSignature(webhookSecret),
    validateRequest({ body: salesforceWebhookPayloadSchema }),
    controller.handleSalesforceWebhook,
  );

  return router;
}
