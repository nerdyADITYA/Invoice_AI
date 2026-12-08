// Aditya: shared Knex connection and migration settings (migrations live in /database/migrations).
import knex from 'knex';
import { fileURLToPath } from 'node:url';
import { config } from '../config/index.js';

export const db = knex({
  client: 'mysql2',
  connection: {
    uri: config.databaseUrl,
    timezone: 'Z',
    // Aditya: opt-in only, for the local/Compose MySQL reached over loopback or the private Docker network.
    // Lets mysql2 fetch the server key for caching_sha2_password without TLS; real deployments use TLS (Week 7).
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true',
  },
  pool: { min: 0, max: 10 },
});

export const migrationConfig = {
  directory: fileURLToPath(new URL('../../../../database/migrations', import.meta.url)),
  loadExtensions: ['.mjs'],
};
