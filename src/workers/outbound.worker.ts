import { randomUUID } from 'node:crypto';
import type { Logger } from '../config/logger';
import type { Database } from '../db/client';
import type { CircuitBreaker } from '../integrations/salesforce/circuit-breaker';
import type { OutboundJobModel } from '../models/outbound-job.model';
import type { OutboundDispatchService } from '../services/outbound-dispatch.service';

export interface OutboundWorkerOptions {
  db: Database;
  logger: Logger;
  outboundJobModel: OutboundJobModel;
  dispatchService: OutboundDispatchService;
  circuitBreaker: CircuitBreaker;
  onOutageRecovered?: () => void;
  pollIntervalMs: number;
  batchSize: number;
  leaseMs: number;
}

export class OutboundWorker {
  private readonly opts: OutboundWorkerOptions;
  private readonly workerId = `worker-${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activeCycle: Promise<unknown> | null = null;

  constructor(opts: OutboundWorkerOptions) {
    this.opts = opts;
  }

  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(0);
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeCycle) {
      await this.activeCycle;
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.activeCycle = this.tick().finally(() => {
        this.activeCycle = null;
        this.scheduleNext(this.opts.pollIntervalMs);
      });
    }, delayMs);
  }

  public async tick(): Promise<number> {
    try {
      const stateBefore = this.opts.circuitBreaker.getState();
      if (stateBefore === 'OPEN') {
        return 0;
      }

      const claimLimit = stateBefore === 'HALF_OPEN' ? 1 : this.opts.batchSize;
      const jobs = await this.opts.outboundJobModel.claimBatch(
        this.opts.db,
        this.workerId,
        claimLimit,
        this.opts.leaseMs,
      );
      if (jobs.length === 0) {
        return 0;
      }

      await Promise.all(jobs.map((job) => this.opts.dispatchService.dispatchJob(job)));

      if (stateBefore === 'HALF_OPEN' && this.opts.circuitBreaker.getState() === 'CLOSED') {
        this.opts.logger.info('Salesforce circuit recovered; triggering post-outage reconciliation');
        this.opts.onOutageRecovered?.();
      }
      return jobs.length;
    } catch (error) {
      this.opts.logger.error('Outbound worker cycle error', {
        workerId: this.workerId,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
      return 0;
    }
  }
}
