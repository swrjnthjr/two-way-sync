import { sql } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { Database } from '../db/client';
import type { CircuitBreaker } from '../integrations/salesforce/circuit-breaker';
import type { GlobalRateLimiter } from '../integrations/salesforce/rate-limiter';
import type { CheckpointModel } from '../models/checkpoint.model';
import type { InboundEventModel } from '../models/inbound-event.model';
import type { OutboundJobModel } from '../models/outbound-job.model';

export interface HealthControllerDeps {
  db: Database;
  outboundJobModel: OutboundJobModel;
  inboundEventModel: InboundEventModel;
  checkpointModel: CheckpointModel;
  rateLimiter: GlobalRateLimiter;
  circuitBreaker: CircuitBreaker;
}

export class HealthController {
  private readonly deps: HealthControllerDeps;

  constructor(deps: HealthControllerDeps) {
    this.deps = deps;
  }

  public getHealth = async (_req: Request, res: Response): Promise<void> => {
    try {
      await this.deps.db.execute(sql`SELECT 1`);
      res.status(200).json({ status: 'ok', database: 'connected' });
    } catch {
      res.status(503).json({ status: 'degraded', database: 'unavailable' });
    }
  };

  public getMetrics = async (
    _req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const [outboundCounts, inboundCounts, checkpoints] = await Promise.all([
        this.deps.outboundJobModel.countByStatus(this.deps.db),
        this.deps.inboundEventModel.countByEntityAndStatus(this.deps.db),
        this.deps.checkpointModel.listCheckpoints(this.deps.db),
      ]);

      res.status(200).json({
        circuitBreaker: this.deps.circuitBreaker.getState(),
        rateLimiter: this.deps.rateLimiter.getStats(),
        outboundJobs: outboundCounts,
        inboundEvents: inboundCounts,
        checkpoints,
      });
    } catch (error) {
      next(error);
    }
  };
}
