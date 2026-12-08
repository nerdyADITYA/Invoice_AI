// Aditya: malware scanning through ClamAV's clamd daemon (INSTREAM over TCP, no extra dependency).
// Uploads fail closed: if the scanner can't be reached, the upload is refused.
import net from 'node:net';

const CHUNK = 64 * 1024;

export function clamdScanner({ host, port = 3310, timeoutMs = 60_000 }) {
  return (buffer) =>
    new Promise((resolve, reject) => {
      const socket = net.connect({ host, port });
      const reply = [];
      socket.setTimeout(timeoutMs, () => socket.destroy(new Error('Malware scanner timed out')));
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < buffer.length; i += CHUNK) {
          const chunk = buffer.subarray(i, i + CHUNK);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length);
          socket.write(size);
          socket.write(chunk);
        }
        socket.end(Buffer.alloc(4)); // zero-length chunk ends the stream
      });
      socket.on('data', (d) => reply.push(d));
      socket.on('error', reject);
      socket.on('end', () => {
        const text = Buffer.concat(reply).toString().replace(/\0/g, '').trim();
        if (/: OK$/.test(text)) resolve({ clean: true });
        else if (/ FOUND$/.test(text)) resolve({ clean: false, signature: text.replace(/^stream: /, '').replace(/ FOUND$/, '') });
        else reject(new Error(`Unexpected malware scanner reply: ${text || '(empty)'}`));
      });
    });
}
