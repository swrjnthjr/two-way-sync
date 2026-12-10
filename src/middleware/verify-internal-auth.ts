import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AuthenticationError } from '../shared/errors';

function constantTimeMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
}

export function verifyInternalAuth(expectedApiKey: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const apiKeyHeader = req.header('x-internal-api-key');
    const authHeader = req.header('authorization');
    const bearerToken =
      authHeader && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : undefined;

    const candidate = apiKeyHeader?.trim() ?? bearerToken;
    if (!candidate || !constantTimeMatch(candidate, expectedApiKey)) {
      next(new AuthenticationError('Invalid or missing internal API credentials'));
      return;
    }

    next();
  };
}
