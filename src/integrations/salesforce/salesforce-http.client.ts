import {
  PermanentValidationError,
  RateLimitError,
  TransientIntegrationError,
} from '../../shared/errors';
import type { EntityType } from '../../shared/schemas';
import type {
  ModifiedSinceQueryResult,
  SalesforceClient,
  SalesforceContactInput,
  SalesforceContactPatch,
  SalesforceContactRecord,
  SalesforceCustomerInput,
  SalesforceCustomerPatch,
  SalesforceCustomerRecord,
  SalesforceWriteResult,
} from './salesforce.types';

export interface RateLimiterLike {
  acquire(): Promise<void>;
}

export interface CircuitBreakerLike {
  canExecute(): boolean;
  recordSuccess(): void;
  recordFailure(): void;
}

export interface SalesforceHttpClientOptions {
  baseUrl: string;
  apiToken: string;
  integrationUserId: string;
  timeoutMs?: number;
  rateLimiter?: RateLimiterLike;
  circuitBreaker?: CircuitBreakerLike;
}

interface HttpJsonResponse<T> {
  status: number;
  headers: Headers;
  body: T;
}

export class SalesforceHttpClient implements SalesforceClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly integrationUserId: string;
  private readonly timeoutMs: number;
  private readonly rateLimiter?: RateLimiterLike;
  private readonly circuitBreaker?: CircuitBreakerLike;

  constructor(options: SalesforceHttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiToken = options.apiToken;
    this.integrationUserId = options.integrationUserId;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.rateLimiter = options.rateLimiter;
    this.circuitBreaker = options.circuitBreaker;
  }

  public async createCustomer(
    input: SalesforceCustomerInput,
    correlationId: string,
  ): Promise<SalesforceWriteResult> {
    const response = await this.request<{ id?: string; salesforceId?: string; systemModstamp: string }>(
      'POST',
      '/sobjects/Account',
      input,
      correlationId,
    );
    return {
      salesforceId: response.body.salesforceId ?? response.body.id ?? '',
      systemModstamp: response.body.systemModstamp,
    };
  }

  public async updateCustomer(
    salesforceId: string,
    patch: SalesforceCustomerPatch,
    correlationId: string,
  ): Promise<SalesforceWriteResult> {
    const response = await this.request<{ id?: string; salesforceId?: string; systemModstamp: string }>(
      'PATCH',
      `/sobjects/Account/${encodeURIComponent(salesforceId)}`,
      patch,
      correlationId,
    );
    return {
      salesforceId: response.body.salesforceId ?? response.body.id ?? salesforceId,
      systemModstamp: response.body.systemModstamp,
    };
  }

  public async createContact(
    input: SalesforceContactInput,
    correlationId: string,
  ): Promise<SalesforceWriteResult> {
    const response = await this.request<{ id?: string; salesforceId?: string; systemModstamp: string }>(
      'POST',
      '/sobjects/Contact',
      input,
      correlationId,
    );
    return {
      salesforceId: response.body.salesforceId ?? response.body.id ?? '',
      systemModstamp: response.body.systemModstamp,
    };
  }

  public async updateContact(
    salesforceId: string,
    patch: SalesforceContactPatch,
    correlationId: string,
  ): Promise<SalesforceWriteResult> {
    const response = await this.request<{ id?: string; salesforceId?: string; systemModstamp: string }>(
      'PATCH',
      `/sobjects/Contact/${encodeURIComponent(salesforceId)}`,
      patch,
      correlationId,
    );
    return {
      salesforceId: response.body.salesforceId ?? response.body.id ?? salesforceId,
      systemModstamp: response.body.systemModstamp,
    };
  }

  public async getCustomer(salesforceId: string): Promise<SalesforceCustomerRecord | null> {
    try {
      const response = await this.request<SalesforceCustomerRecord>(
        'GET',
        `/sobjects/Account/${encodeURIComponent(salesforceId)}`,
      );
      return response.body;
    } catch (error) {
      if (error instanceof PermanentValidationError && error.statusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  public async getContact(salesforceId: string): Promise<SalesforceContactRecord | null> {
    try {
      const response = await this.request<SalesforceContactRecord>(
        'GET',
        `/sobjects/Contact/${encodeURIComponent(salesforceId)}`,
      );
      return response.body;
    } catch (error) {
      if (error instanceof PermanentValidationError && error.statusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  public async queryModifiedSince(
    entityType: EntityType,
    sinceIso: string,
    cursor?: string | null,
  ): Promise<ModifiedSinceQueryResult> {
    const params = new URLSearchParams({
      entityType,
      since: sinceIso,
    });
    if (cursor) {
      params.set('cursor', cursor);
    }

    const url = `${this.baseUrl}/query/modified-since?${params.toString()}`;
    const rawResponse = await this.executeRawFetch('GET', url);

    if (rawResponse.status === 501) {
      this.circuitBreaker?.recordSuccess();
      return {
        supported: false,
        records: [],
        nextCursor: null,
        hasMore: false,
      };
    }

    const parsed = await this.handleResponse<{
      records: Array<SalesforceCustomerRecord | SalesforceContactRecord>;
      nextCursor: string | null;
      hasMore: boolean;
    }>(rawResponse);

    return {
      supported: true,
      records: parsed.body.records,
      nextCursor: parsed.body.nextCursor,
      hasMore: parsed.body.hasMore,
    };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    payload?: unknown,
    correlationId?: string,
  ): Promise<HttpJsonResponse<T>> {
    const url = `${this.baseUrl}${path}`;
    const rawResponse = await this.executeRawFetch(method, url, payload, correlationId);
    return this.handleResponse<T>(rawResponse);
  }

  private async executeRawFetch(
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    payload?: unknown,
    correlationId?: string,
  ): Promise<Response> {
    if (this.circuitBreaker && !this.circuitBreaker.canExecute()) {
      throw new TransientIntegrationError('Salesforce circuit breaker is open', 503);
    }

    if (this.rateLimiter) {
      await this.rateLimiter.acquire();
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.apiToken}`,
        'X-Salesforce-Actor-Id': this.integrationUserId,
        'Content-Type': 'application/json',
      };
      if (correlationId) {
        headers['X-Correlation-Id'] = correlationId;
      }

      return await fetch(url, {
        method,
        headers,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      this.circuitBreaker?.recordFailure();
      const message = error instanceof Error ? error.message : 'Network failure';
      throw new TransientIntegrationError(`Salesforce request failed: ${message}`, 503);
    } finally {
      clearTimeout(timer);
    }
  }

  private async handleResponse<T>(response: Response): Promise<HttpJsonResponse<T>> {
    const text = await response.text();
    let body: unknown = {};
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { raw: text };
      }
    }

    if (response.ok) {
      this.circuitBreaker?.recordSuccess();
      return {
        status: response.status,
        headers: response.headers,
        body: body as T,
      };
    }

    if (response.status === 429) {
      const retryAfterSec = Number(response.headers.get('retry-after') ?? '1');
      const retryAfterMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 1000;
      throw new RateLimitError('Salesforce API rate limit exceeded (429)', retryAfterMs);
    }

    if (response.status >= 500) {
      this.circuitBreaker?.recordFailure();
      throw new TransientIntegrationError(
        `Salesforce API error (${response.status})`,
        response.status,
        body,
      );
    }

    if (response.status === 401 || response.status === 403) {
      this.circuitBreaker?.recordFailure();
      throw new TransientIntegrationError(
        `Salesforce authentication error (${response.status})`,
        response.status,
        body,
      );
    }

    throw new PermanentValidationError(
      `Salesforce rejected payload (${response.status})`,
      response.status,
      body,
    );
  }
}
