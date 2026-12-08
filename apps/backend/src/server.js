// Aditya: backend entry point — builds the real services (licence, storage, queue, malware scanner) and starts the API.
import { createApp } from './app.js';
import { config, requireConfig } from './config/index.js';
import { clamdScanner } from './modules/documents/scanner.js';
import { createLocalStorage } from './modules/documents/storage.js';
import { loadLicense } from './modules/license/license.js';
import { createInvoiceQueue } from './queues/invoiceQueue.js';

// On-prem installs load and verify the signed licence at startup; an invalid one stops the process.
const license = loadLicense(config.licenseFile);
if (license) console.log(`Licensed to ${license.customer} until ${license.expiresAt} (${license.maxUsers} users, ${license.maxCompanies} companies)`);

requireConfig('redisUrl', 'storageDir');

// Scanning may only be skipped by explicitly setting MALWARE_SCAN=disabled (local development).
let scanFile = null;
if (config.clamavHost) scanFile = clamdScanner({ host: config.clamavHost, port: config.clamavPort });
else if (config.malwareScanDisabled) console.warn('WARNING: malware scanning of uploads is DISABLED (MALWARE_SCAN=disabled)');
else throw new Error('Set CLAMAV_HOST, or MALWARE_SCAN=disabled for local development only');

const app = createApp({
  license,
  storage: createLocalStorage(config.storageDir),
  queue: createInvoiceQueue(config.redisUrl),
  scanFile,
});
app.listen(config.port, () => console.log(`Backend listening on port ${config.port}`));
