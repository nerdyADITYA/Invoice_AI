// Aditya: BullMQ queue for invoice processing. The backend only enqueues; the worker process consumes.
// The job id is the invoice id, so the same invoice is never queued twice at once.
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_NAME = 'invoice-processing';
export const JOB_OPTIONS = { attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: true, removeOnFail: true };

// BullMQ in native ESM needs a ready-made ioredis client rather than connection options.
export const redisClient = (url, options = {}) => new Redis(url, options);

export function createInvoiceQueue(redisUrl) {
  // No offline queue: if Redis is down, enqueue fails at once instead of hanging the upload.
  const queue = new Queue(QUEUE_NAME, { connection: redisClient(redisUrl, { enableOfflineQueue: false }) });
  queue.on('error', (err) => console.error('Queue error:', err.message));
  return {
    enqueue: (invoiceId) => queue.add('process', { invoiceId }, { ...JOB_OPTIONS, jobId: invoiceId }),
    close: () => queue.close(),
  };
}
