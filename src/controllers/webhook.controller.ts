import type { NextFunction, Request, Response } from 'express';
import type { InboundSyncService } from '../services/inbound-sync.service';
import type { SalesforceWebhookPayload } from '../shared/schemas';

export class WebhookController {
  private readonly inboundSyncService: InboundSyncService;

  constructor(inboundSyncService: InboundSyncService) {
    this.inboundSyncService = inboundSyncService;
  }

  public handleSalesforceWebhook = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const payload = req.body as SalesforceWebhookPayload;
      const result = await this.inboundSyncService.processWebhook(payload);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };
}
