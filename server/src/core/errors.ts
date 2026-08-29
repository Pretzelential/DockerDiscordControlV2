/** Errors that are safe to show a user, with the HTTP status they map to. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, detail?: string): AppError =>
  new AppError(400, 'bad_request', message, detail);

export const unauthorized = (message = 'Sign in to continue'): AppError =>
  new AppError(401, 'unauthorized', message);

export const forbidden = (message = 'You do not have permission to do that'): AppError =>
  new AppError(403, 'forbidden', message);

export const notFound = (message = 'Not found'): AppError => new AppError(404, 'not_found', message);

export const conflict = (message: string): AppError => new AppError(409, 'conflict', message);

export const tooManyRequests = (message: string, retryAfterSeconds: number): AppError =>
  new AppError(429, 'rate_limited', message, `retry_after=${retryAfterSeconds}`);

export const upstreamFailure = (message: string, detail?: string): AppError =>
  new AppError(502, 'upstream_failure', message, detail);

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/** Message text that is safe to surface; anything else becomes generic. */
export function publicMessage(error: unknown): string {
  if (isAppError(error)) return error.message;
  return 'Something went wrong. Check the server logs for details.';
}
