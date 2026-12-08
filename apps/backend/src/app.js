// Aditya: Express app assembly — /api/v1 routes, auth and company-context middleware, error handling.
import express from 'express';
import { db } from './database/knex.js';
import { authenticate, companyContext, requireSuperAdmin } from './middleware/auth.js';
import { errorHandler, HttpError } from './middleware/errors.js';
import { authRoutes } from './modules/auth/routes.js';
import { companyRoutes } from './modules/companies/routes.js';
import { exportRoutes } from './modules/exports/routes.js';
import { invoiceRoutes } from './modules/invoices/routes.js';
import { isExpired } from './modules/license/license.js';
import { tenantRoutes } from './modules/tenants/routes.js';
import { userRoutes } from './modules/users/routes.js';
import { vendorRoutes } from './modules/vendors/routes.js';

// Aditya: services are passed in (server.js builds real ones, tests pass fakes) and read by routes from app.locals.
// license: verified on-prem licence or null; storage: document store; queue: { enqueue }; scanFile: malware scan or null.
export function createApp({ license = null, storage = null, queue = null, scanFile = null } = {}) {
  const app = express();
  Object.assign(app.locals, { license, storage, queue, scanFile });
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
  api.use('/vendors', authenticate, companyContext, vendorRoutes);
  api.use('/invoices', authenticate, companyContext, invoiceRoutes);
  // Aditya: Week 5 — Excel export batches.
  api.use('/exports', authenticate, companyContext, exportRoutes);

  app.use('/api/v1', api);
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
