// Aditya: background worker process (same image as the backend, different command). Consumes the
// invoice-processing queue and calls the AI service. On start it re-queues invoices left queued or
// processing (e.g. after a restart, restore or Redis data loss); job ids stop double-processing.
import { Worker } from 'bullmq';
import { config, requireConfig } from './config/index.js';
import { db } from './database/knex.js';
import { aiServiceClient, processInvoice } from './jobs/processInvoice.js';
import { createLocalStorage } from './modules/documents/storage.js';
import { createInvoiceQueue, QUEUE_NAME, redisClient } from './queues/invoiceQueue.js';

requireConfig('redisUrl', 'storageDir', 'aiServiceUrl', 'aiServiceToken');

const deps = {
  db,
  storage: createLocalStorage(config.storageDir),
  // Aditya: Week 3 — timeout from config (local LLM runs are slow on CPU).
  extract: aiServiceClient({ url: config.aiServiceUrl, token: config.aiServiceToken, timeoutMs: config.aiServiceTimeoutMs }),
};

const worker = new Worker(
  QUEUE_NAME,
  (job) => processInvoice({ invoiceId: job.data.invoiceId, attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 }, deps),
  // BullMQ workers need maxRetriesPerRequest: null so they wait out Redis restarts.
  { connection: redisClient(config.redisUrl, { maxRetriesPerRequest: null }), concurrency: 4 },
);
worker.on('failed', (job, err) => console.error(`Invoice ${job?.data.invoiceId} attempt ${job?.attemptsMade} failed: ${err.message}`));
worker.on('error', (err) => console.error('Worker error:', err.message));

const queue = createInvoiceQueue(config.redisUrl);
await worker.waitUntilReady();
const pending = await db('invoices').whereIn('status', ['queued', 'processing']).pluck('id');
for (const id of pending) await queue.enqueue(id);
console.log(`Worker started; re-queued ${pending.length} pending invoice(s)`);

async function shutdown() {
  await worker.close();
  await queue.close();
  await db.destroy();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
