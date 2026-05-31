import { createServer } from 'node:http';
import { mkdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = Number(process.env.PORT || 4188);
const dataDir = process.env.TELEMETRY_DIR || '/var/log/abyss-telemetry';
const maxBytes = Number(process.env.MAX_TELEMETRY_BYTES || 5_000_000);

await mkdir(dataDir, { recursive: true });

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, dataDir }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/ingest') {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }

  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'payload too large' }));
      return;
    }
    chunks.push(chunk);
  }

  try {
    const raw = Buffer.concat(chunks).toString('utf8');
    const parsed = JSON.parse(raw);
    const record = {
      receivedAt: new Date().toISOString(),
      ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress,
      sessionId: parsed.sessionId,
      frames: parsed.frames,
      fps: parsed.fps,
      frameMs: parsed.frameMs,
      payload: parsed,
    };
    const file = join(dataDir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8');
    res.writeHead(204);
    res.end();
  } catch (error) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[telemetry] listening on http://127.0.0.1:${port}, dir=${dataDir}`);
});
