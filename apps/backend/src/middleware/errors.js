// Aditya: consistent JSON errors; validation errors become 400, unexpected errors are logged and hidden.
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Express recognises error handlers by their four parameters, so `next` must stay.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'Invalid request',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
  // Aditya: uploads over the route's size limit.
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File is too large' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}
