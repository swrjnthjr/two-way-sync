import type { Server } from 'node:http';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { loadEnv } from '../config/env';
import { signWebhookPayload } from '../middleware/verify-webhook-signature';
import { type EmittedWebhookEvent, MockSalesforceStore } from './store';

export interface MockSalesforceServerOptions {
  webhookTargetUrl?: string;
  webhookSecret?: string;
  defaultHumanActorId?: string;
}

export interface MockSalesforceAppHandle {
  app: Express;
  store: MockSalesforceStore;
  setWebhookTargetUrl(url: string | undefined): void;
  start(port?: number): Promise<{ server: Server; port: number; baseUrl: string }>;
}

export function createMockSalesforceApp(
  options: MockSalesforceServerOptions = {},
): MockSalesforceAppHandle {
  const store = new MockSalesforceStore();
  let webhookTargetUrl = options.webhookTargetUrl;
  const webhookSecret = options.webhookSecret ?? 'dev-webhook-secret';
  const defaultHumanActorId = options.defaultHumanActorId ?? 'sf-sales-user-001';

  const app = express();
  app.use(express.json());

  const emitWebhookIfConfigured = async (event: EmittedWebhookEvent): Promise<void> => {
    if (!webhookTargetUrl || store.getFaults().suppressWebhooks) {
      return;
    }
    const raw = JSON.stringify(event);
    const signature = signWebhookPayload(raw, webhookSecret);
    try {
      await fetch(webhookTargetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Salesforce-Signature': signature,
        },
        body: raw,
      });
    } catch {
      // Ignore webhook delivery failures in mock to simulate dropped webhooks cleanly
    }
  };

  app.use('/mock-salesforce', async (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/admin')) {
      next();
      return;
    }

    store.recordRequest();
    const faults = store.getFaults();

    if (faults.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, faults.delayMs));
    }

    if (faults.outageStatus !== null) {
      res.status(faults.outageStatus).json({ error: 'Injected Salesforce outage' });
      return;
    }

    if (store.shouldThrottleRequest()) {
      res.setHeader('Retry-After', '1');
      res.status(429).json({ error: 'REQUEST_LIMIT_EXCEEDED' });
      return;
    }

    if ((req.method === 'POST' || req.method === 'PATCH') && store.consumeValidationFault()) {
      res.status(400).json({ error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' });
      return;
    }

    next();
  });

  app.post('/mock-salesforce/sobjects/Account', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    if (
      typeof body.Name !== 'string' ||
      body.Name.trim().length === 0 ||
      typeof body.Status !== 'string' ||
      typeof body.OwnerId !== 'string'
    ) {
      res.status(400).json({ error: 'REQUIRED_FIELD_MISSING' });
      return;
    }

    const actorId = req.header('x-salesforce-actor-id') ?? defaultHumanActorId;
    const explicitModstamp =
      typeof body._systemModstamp === 'string' ? body._systemModstamp : undefined;

    const { record, event } = store.createCustomer(
      {
        Name: body.Name,
        Status: body.Status,
        OwnerId: body.OwnerId,
        IsDeleted: typeof body.IsDeleted === 'boolean' ? body.IsDeleted : false,
      },
      actorId,
      explicitModstamp,
    );

    await emitWebhookIfConfigured(event);
    res.status(201).json({
      id: record.Id,
      salesforceId: record.Id,
      systemModstamp: record.SystemModstamp,
      record,
    });
  });

  app.patch('/mock-salesforce/sobjects/Account/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const body = req.body as Record<string, unknown>;
    const actorId = req.header('x-salesforce-actor-id') ?? defaultHumanActorId;
    const explicitModstamp =
      typeof body._systemModstamp === 'string' ? body._systemModstamp : undefined;

    if (body.Name !== undefined && (typeof body.Name !== 'string' || body.Name.trim().length === 0)) {
      res.status(400).json({ error: 'INVALID_CUSTOMER_NAME' });
      return;
    }

    const updated = store.updateCustomer(
      id,
      {
        ...(typeof body.Name === 'string' ? { Name: body.Name } : {}),
        ...(typeof body.Status === 'string' ? { Status: body.Status } : {}),
        ...(typeof body.OwnerId === 'string' ? { OwnerId: body.OwnerId } : {}),
        ...(typeof body.IsDeleted === 'boolean' ? { IsDeleted: body.IsDeleted } : {}),
      },
      actorId,
      explicitModstamp,
    );

    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    await emitWebhookIfConfigured(updated.event);
    res.status(200).json({
      id: updated.record.Id,
      salesforceId: updated.record.Id,
      systemModstamp: updated.record.SystemModstamp,
      record: updated.record,
    });
  });

  app.get('/mock-salesforce/sobjects/Account/:id', (req: Request, res: Response) => {
    const record = store.getCustomer(String(req.params.id ?? ''));
    if (!record) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.status(200).json(record);
  });

  app.post('/mock-salesforce/sobjects/Contact', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    if (
      typeof body.AccountId !== 'string' ||
      typeof body.FullName !== 'string' ||
      body.FullName.trim().length === 0 ||
      typeof body.OwnerId !== 'string'
    ) {
      res.status(400).json({ error: 'REQUIRED_FIELD_MISSING' });
      return;
    }

    const actorId = req.header('x-salesforce-actor-id') ?? defaultHumanActorId;
    const explicitModstamp =
      typeof body._systemModstamp === 'string' ? body._systemModstamp : undefined;

    const result = store.createContact(
      {
        AccountId: body.AccountId,
        FullName: body.FullName,
        Phone: body.Phone === null || typeof body.Phone === 'string' ? body.Phone : undefined,
        Email: body.Email === null || typeof body.Email === 'string' ? body.Email : undefined,
        City: body.City === null || typeof body.City === 'string' ? body.City : undefined,
        OwnerId: body.OwnerId,
        IsDeleted: typeof body.IsDeleted === 'boolean' ? body.IsDeleted : false,
      },
      actorId,
      explicitModstamp,
    );

    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }

    await emitWebhookIfConfigured(result.event);
    res.status(201).json({
      id: result.record.Id,
      salesforceId: result.record.Id,
      systemModstamp: result.record.SystemModstamp,
      record: result.record,
    });
  });

  app.patch('/mock-salesforce/sobjects/Contact/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const body = req.body as Record<string, unknown>;
    const actorId = req.header('x-salesforce-actor-id') ?? defaultHumanActorId;
    const explicitModstamp =
      typeof body._systemModstamp === 'string' ? body._systemModstamp : undefined;

    if (
      body.FullName !== undefined &&
      (typeof body.FullName !== 'string' || body.FullName.trim().length === 0)
    ) {
      res.status(400).json({ error: 'INVALID_CONTACT_NAME' });
      return;
    }

    const result = store.updateContact(
      id,
      {
        ...(typeof body.AccountId === 'string' ? { AccountId: body.AccountId } : {}),
        ...(typeof body.FullName === 'string' ? { FullName: body.FullName } : {}),
        ...(body.Phone === null || typeof body.Phone === 'string' ? { Phone: body.Phone } : {}),
        ...(body.Email === null || typeof body.Email === 'string' ? { Email: body.Email } : {}),
        ...(body.City === null || typeof body.City === 'string' ? { City: body.City } : {}),
        ...(typeof body.OwnerId === 'string' ? { OwnerId: body.OwnerId } : {}),
        ...(typeof body.IsDeleted === 'boolean' ? { IsDeleted: body.IsDeleted } : {}),
      },
      actorId,
      explicitModstamp,
    );

    if (result === null) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }

    await emitWebhookIfConfigured(result.event);
    res.status(200).json({
      id: result.record.Id,
      salesforceId: result.record.Id,
      systemModstamp: result.record.SystemModstamp,
      record: result.record,
    });
  });

  app.get('/mock-salesforce/sobjects/Contact/:id', (req: Request, res: Response) => {
    const record = store.getContact(String(req.params.id ?? ''));
    if (!record) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.status(200).json(record);
  });

  app.get('/mock-salesforce/query/modified-since', (req: Request, res: Response) => {
    if (store.getFaults().modifiedSinceUnsupported) {
      res.status(501).json({ error: 'MODIFIED_SINCE_NOT_SUPPORTED' });
      return;
    }

    const entityType = req.query.entityType;
    const since = req.query.since;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;

    if ((entityType !== 'customer' && entityType !== 'contact') || typeof since !== 'string') {
      res.status(400).json({ error: 'INVALID_QUERY_PARAMS' });
      return;
    }

    res.status(200).json(store.queryModifiedSince(entityType, since, cursor, limit));
  });

  app.post('/mock-salesforce/admin/faults', (req: Request, res: Response) => {
    const updated = store.setFaults(req.body as Record<string, never>);
    res.status(200).json(updated);
  });

  app.get('/mock-salesforce/admin/metrics', (_req: Request, res: Response) => {
    res.status(200).json(store.getMetrics());
  });

  app.post('/mock-salesforce/admin/reset', (_req: Request, res: Response) => {
    store.reset();
    res.status(200).json({ ok: true });
  });

  return {
    app,
    store,
    setWebhookTargetUrl(url: string | undefined) {
      webhookTargetUrl = url;
    },
    start(port = 0) {
      return new Promise((resolve) => {
        const server = app.listen(port, () => {
          const address = server.address();
          const boundPort = typeof address === 'object' && address ? address.port : port;
          resolve({
            server,
            port: boundPort,
            baseUrl: `http://127.0.0.1:${boundPort}/mock-salesforce`,
          });
        });
      });
    },
  };
}

if (require.main === module) {
  const env = loadEnv();
  const mock = createMockSalesforceApp({
    webhookTargetUrl: env.MOCK_SALESFORCE_TARGET_WEBHOOK_URL,
    webhookSecret: env.SALESFORCE_WEBHOOK_SECRET,
  });
  void mock.start(env.MOCK_SALESFORCE_PORT).then(({ baseUrl }) => {
    console.log(JSON.stringify({ message: 'Mock Salesforce server started', baseUrl }));
  });
}
