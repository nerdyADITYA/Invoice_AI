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
};

if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
