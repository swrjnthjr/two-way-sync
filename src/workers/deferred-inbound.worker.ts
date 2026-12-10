import type { Logger } from '../config/logger';
import type { Database } from '../db/client';
import type { InboundEventModel } from '../models/inbound-event.model';
import type { InboundSyncService } from '../services/inbound-sync.service';
import { salesforceWebhookPayloadSchema } from '../shared/schemas';

export interface DeferredInboundWorkerOptions {
  db: Database;
  logger: Logger;
  inboundEventModel: InboundEventModel;
  inboundSyncService: InboundSyncService;
  pollIntervalMs: number;
  maxAttempts: number;
  retryDelayMs?: number;
}

export class DeferredInboundWorker {
  private readonly opts: DeferredInboundWorkerOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activeCycle: Promise<unknown> | null = null;

  constructor(opts: DeferredInboundWorkerOptions) {
    this.opts = opts;
  }

  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(this.opts.pollIntervalMs);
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
      const dueEvents = await this.opts.inboundEventModel.claimDeferredEvents(this.opts.db, 20);
      for (const row of dueEvents) {
        const parsed = salesforceWebhookPayloadSchema.safeParse(row.payload);
        if (!parsed.success) {
          await this.opts.inboundEventModel.markDeferredFailed(
            this.opts.db,
            row.eventId,
            row.attemptCount + 1,
            'Invalid deferred webhook payload',
          );
          continue;
        }

        const result = await this.opts.inboundSyncService.retryDeferredEvent(
          parsed.data,
          row.attemptCount,
          this.opts.maxAttempts,
          this.opts.retryDelayMs ?? 150,
        );

        if (result.status === 'processed') {
          this.opts.logger.info('Deferred Contact webhook resolved', {
            eventId: row.eventId,
            portalId: result.portalId,
          });
        }
      }
      return dueEvents.length;
    } catch (error) {
      this.opts.logger.error('Deferred inbound worker cycle failed', {
        message: error instanceof Error ? error.message : 'Unknown error',
      });
      return 0;
    }
  }
}
