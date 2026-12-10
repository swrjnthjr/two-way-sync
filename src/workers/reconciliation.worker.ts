import type { Logger } from '../config/logger';
import type { CircuitBreaker } from '../integrations/salesforce/circuit-breaker';
import type { ReconciliationService } from '../services/reconciliation.service';

export interface ReconciliationWorkerOptions {
  logger: Logger;
  reconciliationService: ReconciliationService;
  circuitBreaker: CircuitBreaker;
  intervalMs: number;
}

export class ReconciliationWorker {
  private readonly opts: ReconciliationWorkerOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activeCycle: Promise<unknown> | null = null;

  constructor(opts: ReconciliationWorkerOptions) {
    this.opts = opts;
  }

  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(this.opts.intervalMs);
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

  public triggerAsync(): void {
    if (!this.running || this.activeCycle) {
      return;
    }
    this.activeCycle = this.tick().finally(() => {
      this.activeCycle = null;
    });
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.activeCycle = this.tick().finally(() => {
        this.activeCycle = null;
        this.scheduleNext(this.opts.intervalMs);
      });
    }, delayMs);
  }

  public async tick(): Promise<void> {
    if (this.opts.circuitBreaker.getState() === 'OPEN') {
      return;
    }
    try {
      await this.opts.reconciliationService.reconcileAll();
    } catch (error) {
      this.opts.logger.error('Reconciliation worker tick failed', {
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
}
