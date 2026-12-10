import type { Database } from '../db/client';
import type { SyncOutboundJobRow } from '../db/schema/index';
import type { OutboundJobModel } from '../models/outbound-job.model';
import { NotFoundError } from '../shared/errors';

export class JobAdminService {
  private readonly db: Database;
  private readonly outboundJobModel: OutboundJobModel;

  constructor(db: Database, outboundJobModel: OutboundJobModel) {
    this.db = db;
    this.outboundJobModel = outboundJobModel;
  }

  public async listDeadLetters(limit: number): Promise<SyncOutboundJobRow[]> {
    return this.outboundJobModel.listDeadLetters(this.db, limit);
  }

  public async replayDeadLetter(jobId: number): Promise<SyncOutboundJobRow> {
    const job = await this.outboundJobModel.replayDeadLetter(this.db, jobId);
    if (!job) {
      throw new NotFoundError(`Dead-letter job ${jobId} not found`);
    }
    return job;
  }
}
