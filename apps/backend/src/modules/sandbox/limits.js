// Aditya: sandbox protection without accounts. The local model reads one invoice at a time, so uploads queue
// here (held in memory only), and each visitor (by IP) gets one invoice in flight and a few per hour.
// shortcut: in-process counters, so they reset on restart and assume one backend instance; move them to a shared
// store if the sandbox ever runs on several servers.
import { HttpError } from '../../middleware/errors.js';

export function createLimiter({ concurrency = 1, maxWaiting = 10, perHour = 20, now = () => Date.now() } = {}) {
  let running = 0;
  const waiting = [];
  const inFlight = new Set();
  const recent = new Map(); // ip → timestamps of uploads in the last hour

  const next = () => {
    while (running < concurrency && waiting.length) {
      running += 1;
      waiting.shift()();
    }
  };

  return {
    status: () => ({ running, waiting: waiting.length }),
    async run(ip, task) {
      const hourAgo = now() - 3_600_000;
      const times = (recent.get(ip) ?? []).filter((t) => t > hourAgo);
      if (inFlight.has(ip)) throw new HttpError(429, 'Your previous invoice is still being read. Wait for it to finish.');
      if (times.length >= perHour) throw new HttpError(429, `The sandbox reads up to ${perHour} invoices per hour per visitor. Try the sample invoices meanwhile.`);
      if (running >= concurrency && waiting.length >= maxWaiting) throw new HttpError(503, 'The sandbox is busy reading other invoices. Try again in a few minutes, or open a sample invoice.');
      recent.set(ip, [...times, now()]);
      inFlight.add(ip);
      try {
        await new Promise((resolve) => {
          waiting.push(resolve);
          next();
        });
        try {
          return await task();
        } finally {
          running -= 1;
          next();
        }
      } finally {
        inFlight.delete(ip);
      }
    },
  };
}
