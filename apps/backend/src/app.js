// Aditya: Express app assembly — sandbox conversion: no accounts, no database. /api/v1/health and the
// stateless /api/v1/sandbox routes only (see modules/sandbox/routes.js).
import express from 'express';
import { errorHandler } from './middleware/errors.js';
import { sandboxRoutes } from './modules/sandbox/routes.js';

// Aditya: services are passed in (server.js builds real ones, tests pass fakes) and read by routes from app.locals.
// extract: AI service client; scanFile: malware scan or null.
export function createApp({ extract, scanFile = null } = {}) {
  const app = express();
  Object.assign(app.locals, { extract, scanFile });
  // Behind Nginx on the Docker network; trust it for the client IP used by the per-visitor limits.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));
  // Responses carry invoice data, so no cache may keep them.
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const api = express.Router();
  api.get('/health', (req, res) => res.json({ status: 'ok' }));
  api.use('/sandbox', sandboxRoutes);
  app.use('/api/v1', api);
  app.use(errorHandler);
  return app;
}
