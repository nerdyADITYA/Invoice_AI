// Aditya: apply pending migrations; runs automatically before the backend starts in Docker.
import { db, migrationConfig } from '../database/knex.js';

try {
  const [batch, applied] = await db.migrate.latest(migrationConfig);
  console.log(applied.length ? `Batch ${batch}: ${applied.join(', ')}` : 'Database is up to date');
} finally {
  await db.destroy();
}
