// Aditya: backend entry point.
import { createApp } from './app.js';
import { config } from './config/index.js';
import { loadLicense } from './modules/license/license.js';

// Aditya: on-prem installs load and verify the signed licence at startup; an invalid one stops the process.
const license = loadLicense(config.licenseFile);
if (license) console.log(`Licensed to ${license.customer} until ${license.expiresAt} (${license.maxUsers} users, ${license.maxCompanies} companies)`);

createApp({ license }).listen(config.port, () => console.log(`Backend listening on port ${config.port}`));
