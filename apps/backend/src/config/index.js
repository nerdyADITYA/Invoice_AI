// Aditya: one place that reads and validates environment configuration, so a missing secret fails at startup.
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  accessTokenTtl: '15m',
  refreshTokenDays: 30,
  // Aditya: set only for on-premise installs; the backend then refuses to start without a valid signed licence.
  licenseFile: process.env.LICENSE_FILE || null,
  // Aditya: Week 2 intake settings. Each entry point (server.js, worker.js) checks the ones it needs.
  redisUrl: process.env.REDIS_URL || null,
  storageDir: process.env.STORAGE_DIR || null,
  clamavHost: process.env.CLAMAV_HOST || null,
  clamavPort: Number(process.env.CLAMAV_PORT ?? 3310),
  malwareScanDisabled: process.env.MALWARE_SCAN === 'disabled',
  aiServiceUrl: process.env.AI_SERVICE_URL || null,
  aiServiceToken: process.env.AI_SERVICE_TOKEN || null,
  // Aditya: Week 3 — a local LLM on CPU can take minutes per invoice, so the worker's wait is configurable.
  aiServiceTimeoutMs: Number(process.env.AI_SERVICE_TIMEOUT_MS ?? 600_000),
};

export function requireConfig(...keys) {
  const missing = keys.filter((k) => !config[k]);
  if (missing.length) throw new Error(`Missing configuration: ${missing.join(', ')}`);
}

if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
