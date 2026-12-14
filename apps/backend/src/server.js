// Aditya: backend entry point — sandbox conversion: builds the AI service client and malware scanner and
// starts the API. There is no database, queue or document storage to connect to.
import { createApp } from './app.js';
import { config, requireConfig } from './config/index.js';
import { clamdScanner } from './modules/documents/scanner.js';
import { aiServiceClient } from './modules/sandbox/aiClient.js';

requireConfig('aiServiceUrl', 'aiServiceToken');

// Scanning may only be skipped by explicitly setting MALWARE_SCAN=disabled (local development).
let scanFile = null;
if (config.clamavHost) scanFile = clamdScanner({ host: config.clamavHost, port: config.clamavPort });
else if (config.malwareScanDisabled) console.warn('WARNING: malware scanning of uploads is DISABLED (MALWARE_SCAN=disabled)');
else throw new Error('Set CLAMAV_HOST, or MALWARE_SCAN=disabled for local development only');

const app = createApp({
  extract: aiServiceClient({ url: config.aiServiceUrl, token: config.aiServiceToken, timeoutMs: config.aiServiceTimeoutMs }),
  scanFile,
});
// Aditya: the AI can take minutes per invoice, so the server must not drop the upload request first.
const server = app.listen(config.port, () => console.log(`Sandbox backend listening on port ${config.port}`));
server.requestTimeout = config.aiServiceTimeoutMs + 60_000;
server.headersTimeout = 60_000;
