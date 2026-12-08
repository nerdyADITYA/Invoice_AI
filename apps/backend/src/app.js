// Aditya: Express app assembly — /api/v1 routes, auth and company-context middleware, error handling.
import express from 'express';
import { db } from './database/knex.js';
import { authenticate, companyContext, requireSuperAdmin } from './middleware/auth.js';
import { errorHandler, HttpError } from './middleware/errors.js';
import { authRoutes } from './modules/auth/routes.js';
import { companyRoutes } from './modules/companies/routes.js';
import { isExpired } from './modules/license/license.js';
import { tenantRoutes } from './modules/tenants/routes.js';
import { userRoutes } from './modules/users/routes.js';

// Aditya: `license` is the verified on-prem licence (null in the cloud); routes read it from app.locals.
export function createApp({ license = null } = {}) {
  const app = express();
  app.locals.license = license;
  // Behind Nginx on the Docker network; trust it for the client IP used in audit logs and rate limiting.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();
  api.get('/health', async (req, res) => {
    await db.raw('select 1');
    res.json({ status: 'ok' });
  });
  // Aditya: an expired on-prem licence blocks everything except the health check above. Data stays intact.
  api.use((req, res, next) => {
    if (req.app.locals.license && isExpired(req.app.locals.license)) throw new HttpError(403, 'Licence expired. Contact Ampitics to renew.');
    next();
  });
  api.use('/auth', authRoutes);
  api.use('/tenants', authenticate, requireSuperAdmin, tenantRoutes);
  api.use('/companies', authenticate, companyContext, companyRoutes);
  api.use('/users', authenticate, companyContext, userRoutes);

  app.use('/api/v1', api);
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
