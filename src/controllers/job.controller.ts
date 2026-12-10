import type { NextFunction, Request, Response } from 'express';
import type { JobAdminService } from '../services/job-admin.service';

export class JobController {
  private readonly jobAdminService: JobAdminService;

  constructor(jobAdminService: JobAdminService) {
    this.jobAdminService = jobAdminService;
  }

  public listDeadLetters = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const limit = Number(req.query.limit ?? 50);
      const jobs = await this.jobAdminService.listDeadLetters(limit);
      res.status(200).json(jobs);
    } catch (error) {
      next(error);
    }
  };

  public replayDeadLetter = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const jobId = Number(req.params.jobId);
      const replayed = await this.jobAdminService.replayDeadLetter(jobId);
      res.status(200).json(replayed);
    } catch (error) {
      next(error);
    }
  };
}
