/** Application error carrying an HTTP status + machine-readable code. */
export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (code: string, msg: string, details?: unknown) =>
  new AppError(400, code, msg, details);
export const unauthorized = (msg = 'Authentication required') =>
  new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Forbidden') => new AppError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new AppError(404, 'not_found', msg);
export const conflict = (code: string, msg: string) => new AppError(409, code, msg);
export const tooManyRequests = (msg = 'Too many requests') =>
  new AppError(429, 'rate_limited', msg);

/** Generic, enumeration-safe message reused across auth flows. */
export const GENERIC_AUTH_ERROR = 'Invalid credentials';
