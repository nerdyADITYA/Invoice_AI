// Aditya: one place that reads and validates environment configuration. Sandbox conversion: the database,
// login secret, Redis, document storage and licence settings are gone; only the scanner and AI service remain.
export const config = {
  port: Number(process.env.PORT ?? 4000),
  clamavHost: process.env.CLAMAV_HOST || null,
  clamavPort: Number(process.env.CLAMAV_PORT ?? 3310),
  malwareScanDisabled: process.env.MALWARE_SCAN === 'disabled',
  aiServiceUrl: process.env.AI_SERVICE_URL || null,
  aiServiceToken: process.env.AI_SERVICE_TOKEN || null,
  // A local LLM on CPU can take minutes per invoice, so the wait is configurable.
  aiServiceTimeoutMs: Number(process.env.AI_SERVICE_TIMEOUT_MS ?? 600_000),
  sandboxConcurrency: Math.max(1, Number(process.env.SANDBOX_CONCURRENCY ?? 1)),
};

export function requireConfig(...keys) {
  const missing = keys.filter((k) => !config[k]);
  if (missing.length) throw new Error(`Missing configuration: ${missing.join(', ')}`);
}
