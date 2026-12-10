import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AuthenticationError } from '../shared/errors';

export function signWebhookPayload(rawBody: Buffer | string, secret: string): string {
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(secret: string) {
  return (req: Request & { rawBody?: Buffer }, _res: Response, next: NextFunction): void => {
    const headerSig = req.header('x-salesforce-signature');
    if (!headerSig || !req.rawBody) {
      next(new AuthenticationError('Missing webhook signature or raw payload'));
      return;
    }

    const expected = signWebhookPayload(req.rawBody, secret);
    const providedBuf = Buffer.from(headerSig.trim(), 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');

    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      next(new AuthenticationError('Invalid Salesforce webhook signature'));
      return;
    }

    next();
  };
}
