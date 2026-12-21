import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (m, d) => new AppError(400, 'VALIDATION_ERROR', m, d);
export const unauthorized = (m = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', m);
export const forbidden = (m = 'You are not allowed to do this') => new AppError(403, 'FORBIDDEN', m);
export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code, m, d) => new AppError(409, code, m, d);

// One consistent error envelope for every failure:
// { "error": { "code", "message", "details"?, "request_id" } }
export function errorHandler(log) {
  return (err, req, res, _next) => {
    let status = 500, code = 'INTERNAL_ERROR', message = 'Internal server error', details;
    if (err instanceof AppError) ({ status, code, message, details } = err);
    else if (err instanceof ZodError) {
      status = 400; code = 'VALIDATION_ERROR'; message = 'Request validation failed';
      details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    } else if (err?.type === 'entity.parse.failed') {
      status = 400; code = 'INVALID_JSON'; message = 'Request body is not valid JSON';
    } else if (err?.status && err.status < 500) {
      status = err.status; code = 'BAD_REQUEST'; message = err.message;
    } else if (log) console.error('[error]', req.id, err);
    if (res.headersSent) return res.end();
    res.status(status).json({ error: { code, message, ...(details ? { details } : {}), request_id: req.id } });
  };
}
