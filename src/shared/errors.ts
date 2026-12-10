export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 400, 'VALIDATION_ERROR', details);
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401, 'AUTHENTICATION_ERROR');
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404, 'NOT_FOUND');
  }
}

export class ConflictError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 409, 'CONFLICT_ERROR', details);
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterMs: number;

  constructor(message: string, retryAfterMs = 1000) {
    super(message, 429, 'RATE_LIMIT_EXCEEDED', { retryAfterMs });
    this.retryAfterMs = retryAfterMs;
  }
}

export class TransientIntegrationError extends AppError {
  constructor(message: string, statusCode = 503, details?: unknown) {
    super(message, statusCode, 'TRANSIENT_INTEGRATION_ERROR', details);
  }
}

export class PermanentValidationError extends AppError {
  constructor(message: string, statusCode = 422, details?: unknown) {
    super(message, statusCode, 'PERMANENT_VALIDATION_ERROR', details);
  }
}
