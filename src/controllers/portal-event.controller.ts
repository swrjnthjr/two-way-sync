import type { NextFunction, Request, Response } from 'express';
import type { OutboundIngestService } from '../services/outbound-ingest.service';
import type { PortalChangeEvent } from '../shared/schemas';

export class PortalEventController {
  private readonly outboundIngestService: OutboundIngestService;

  constructor(outboundIngestService: OutboundIngestService) {
    this.outboundIngestService = outboundIngestService;
  }

  public ingestPortalEvent = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const event = req.body as PortalChangeEvent;
      const result = await this.outboundIngestService.ingestPortalEvent(event);
      res.status(202).json(result);
    } catch (error) {
      next(error);
    }
  };
}
