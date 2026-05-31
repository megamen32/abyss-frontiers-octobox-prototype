import { execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, appendFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = Number(process.env.PORT || 4188);
const dataDir = process.env.TELEMETRY_DIR || '/var/log/abyss-telemetry';
const maxBytes = Number(process.env.MAX_TELEMETRY_BYTES || 5_000_000);
const maxSummaryRecords = Number(process.env.MAX_TELEMETRY_SUMMARY_RECORDS || 2000);
const serverGitCommit = process.env.ABYSS_GIT_COMMIT || safeGitCommit();

await mkdir(dataDir, { recursive: true });

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true, dataDir });
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const summary = await buildSummary(Number(url.searchParams.get('limit') || maxSummaryRecords));
      sendHtml(res, renderSummaryHtml(summary));
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/summary' || url.pathname === '/summary.json')) {
      const summary = await buildSummary(Number(url.searchParams.get('limit') || maxSummaryRecords));
      sendJson(res, 200, summary);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/ingest') {
      await ingest(req, res);
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    console.error('[telemetry] request failed', error);
    sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
});

async function ingest(req, res) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      sendJson(res, 413, { error: 'payload too large' });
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
      gitCommit: parsed.gitCommit || parsed.buildGitCommit || serverGitCommit,
      buildGitCommit: parsed.buildGitCommit || parsed.gitCommit || serverGitCommit,
      frames: parsed.frames,
      fps: parsed.fps,
      frameMs: parsed.frameMs,
      droppedSleepFrames: parsed.droppedSleepFrames ?? 0,
      payload: {
        ...parsed,
        gitCommit: parsed.gitCommit || parsed.buildGitCommit || serverGitCommit,
        buildGitCommit: parsed.buildGitCommit || parsed.gitCommit || serverGitCommit,
      },
    };
    const file = join(dataDir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8');
    res.writeHead(204);
    res.end();
  } catch (error) {
    sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function buildSummary(limit) {
  const records = await loadRecentRecords(Math.min(Math.max(limit || maxSummaryRecords, 1), 10000));
  const sessions = new Map();
  let droppedSleepFrames = 0;
  for (const record of records) {
    const payload = record.payload ?? {};
    if (!payload.sessionId) continue;
    droppedSleepFrames += Number(payload.droppedSleepFrames ?? record.droppedSleepFrames ?? 0) || 0;
    const id = payload.sessionId;
    const session = sessions.get(id) ?? createSession(id);
    sessions.set(id, session);
    session.records += 1;
    session.frames += Number(payload.frames ?? 0) || 0;
    session.droppedSleepFrames += Number(payload.droppedSleepFrames ?? 0) || 0;
    session.url = payload.url || session.url;
    session.gitCommit = payload.gitCommit || record.gitCommit || session.gitCommit;
    session.buildGitCommit = payload.buildGitCommit || record.buildGitCommit || session.buildGitCommit;
    session.userAgent = payload.userAgent || session.userAgent;
    session.lastSeen = maxIso(session.lastSeen, record.receivedAt);
    session.replayEvents += Array.isArray(payload.replay) ? payload.replay.length : 0;
    session.recentSamples += Array.isArray(payload.recentSamples) ? payload.recentSamples.length : 0;
    session.lastPlayer = payload.player?.last ?? session.lastPlayer;
    mergeWindowSummary(session.fps, payload.fps, payload.frames);
    mergeWindowSummary(session.frameMs, payload.frameMs, payload.frames);
    mergeWindowSummary(session.workerStaticMeshMs, payload.performance?.workerStaticMeshMs, payload.frames);
    mergeWindowSummary(session.renderDrawMs, payload.performance?.renderDrawMs, payload.frames);
    mergeWindowSummary(session.drawCalls, payload.performance?.drawCalls, payload.frames);
    mergeWindowSummary(session.drawTriangles, payload.performance?.drawTriangles, payload.frames);
    mergeWindowSummary(session.boidCount, payload.boids?.boidCount, payload.frames);
    mergeWindowSummary(session.activeBoidCount, payload.boids?.activeBoidCount, payload.frames);
    mergeWindowSummary(session.boidsSimulationMs, payload.boids?.simulationMs, payload.frames);
  }

  const sessionList = [...sessions.values()]
    .map(finalizeSession)
    .sort((left, right) => String(right.lastSeen).localeCompare(String(left.lastSeen)));

  return {
    generatedAt: new Date().toISOString(),
    dataDir,
    records: records.length,
    sessions: sessionList,
    totals: {
      sessions: sessionList.length,
      frames: sessionList.reduce((sum, session) => sum + session.frames, 0),
      droppedSleepFrames,
      replayEvents: sessionList.reduce((sum, session) => sum + session.replayEvents, 0),
    },
  };
}

async function loadRecentRecords(limit) {
  const files = (await readdir(dataDir))
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .reverse();
  const records = [];
  for (const file of files) {
    const raw = await readFile(join(dataDir, file), 'utf8').catch(() => '');
    const lines = raw.trim().split('\n').filter(Boolean).reverse();
    for (const line of lines) {
      try {
        records.push(JSON.parse(line));
      } catch (error) {
        records.push({ receivedAt: new Date(0).toISOString(), parseError: String(error), raw: line.slice(0, 240) });
      }
      if (records.length >= limit) return records;
    }
  }
  return records;
}

function createSession(id) {
  return {
    sessionId: id,
    lastSeen: '',
    url: '',
    userAgent: '',
    gitCommit: '',
    buildGitCommit: '',
    records: 0,
    frames: 0,
    droppedSleepFrames: 0,
    replayEvents: 0,
    recentSamples: 0,
    lastPlayer: null,
    fps: emptyAccumulator(),
    frameMs: emptyAccumulator(),
    workerStaticMeshMs: emptyAccumulator(),
    renderDrawMs: emptyAccumulator(),
    drawCalls: emptyAccumulator(),
    drawTriangles: emptyAccumulator(),
    boidCount: emptyAccumulator(),
    activeBoidCount: emptyAccumulator(),
    boidsSimulationMs: emptyAccumulator(),
  };
}

function emptyAccumulator() {
  return { min: null, max: null, p95: null, avgWeightedSum: 0, weight: 0 };
}

function mergeWindowSummary(target, summary, weight = 1) {
  if (!summary || typeof summary !== 'object') return;
  const w = Math.max(1, Number(weight) || 1);
  for (const key of ['min', 'max', 'p95']) {
    const value = Number(summary[key]);
    if (!Number.isFinite(value)) continue;
    if (target[key] === null) {
      target[key] = value;
    } else if (key === 'min') {
      target[key] = Math.min(target[key], value);
    } else {
      target[key] = Math.max(target[key], value);
    }
  }
  const avg = Number(summary.avg);
  if (Number.isFinite(avg)) {
    target.avgWeightedSum += avg * w;
    target.weight += w;
  }
}

function finalizeSummary(acc) {
  return {
    min: round(acc.min ?? 0),
    max: round(acc.max ?? 0),
    avg: round(acc.weight > 0 ? acc.avgWeightedSum / acc.weight : 0),
    p95: round(acc.p95 ?? 0),
  };
}

function finalizeSession(session) {
  return {
    ...session,
    fps: finalizeSummary(session.fps),
    frameMs: finalizeSummary(session.frameMs),
    workerStaticMeshMs: finalizeSummary(session.workerStaticMeshMs),
    renderDrawMs: finalizeSummary(session.renderDrawMs),
    drawCalls: finalizeSummary(session.drawCalls),
    drawTriangles: finalizeSummary(session.drawTriangles),
    boidCount: finalizeSummary(session.boidCount),
    activeBoidCount: finalizeSummary(session.activeBoidCount),
    boidsSimulationMs: finalizeSummary(session.boidsSimulationMs),
  };
}

function renderSummaryHtml(summary) {
  const rows = summary.sessions.map((session) => `
    <tr>
      <td><code>${escapeHtml(session.sessionId.slice(0, 8))}</code><br>${escapeHtml(relativeTime(session.lastSeen))}</td>
      <td>${escapeHtml(shortDevice(session.userAgent))}<br><small><code>${escapeHtml(session.buildGitCommit || session.gitCommit || 'unknown')}</code></small></td>
      <td>${session.frames}<br><small>${session.records} windows</small></td>
      <td>${metricCell(session.fps, 'fps')}</td>
      <td>${metricCell(session.frameMs, 'ms')}</td>
      <td>${metricCell(session.workerStaticMeshMs, 'ms')}</td>
      <td>${metricCell(session.renderDrawMs, 'ms')}</td>
      <td>${metricCell(session.activeBoidCount, '')}</td>
      <td>${metricCell(session.boidsSimulationMs, 'ms')}</td>
      <td>${session.replayEvents}<br><small>drop ${session.droppedSleepFrames}</small></td>
      <td><code>${escapeHtml(formatVector(session.lastPlayer))}</code></td>
    </tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Abyss telemetry</title>
<style>
body{margin:0;background:#071018;color:#d7f6ff;font:14px system-ui,-apple-system,Segoe UI,sans-serif}main{padding:18px}h1{margin:0 0 8px}.meta{color:#8db8c8;margin-bottom:16px}table{border-collapse:collapse;width:100%;background:#091723;border:1px solid #1b4052}th,td{padding:8px 10px;border-bottom:1px solid #163242;text-align:left;vertical-align:top}th{position:sticky;top:0;background:#0d2230;color:#9deaff}code{color:#ffe3a3}small{color:#83a8b8}.metric{white-space:nowrap}.bad{color:#ff9d9d}.ok{color:#9dffcc}a{color:#8defff}
</style></head><body><main>
<h1>Abyss telemetry</h1>
<div class="meta">generated ${escapeHtml(summary.generatedAt)} · records ${summary.records} · sessions ${summary.totals.sessions} · frames ${summary.totals.frames} · dropped sleep/background frames ${summary.totals.droppedSleepFrames} · <a href="summary.json">json</a></div>
<table><thead><tr><th>session</th><th>device / commit</th><th>frames</th><th>fps</th><th>frame</th><th>static mesh</th><th>draw</th><th>boids</th><th>boid sim</th><th>replay</th><th>last xyz</th></tr></thead><tbody>${rows || '<tr><td colspan="11">No telemetry yet</td></tr>'}</tbody></table>
</main></body></html>`;
}

function metricCell(summary, suffix) {
  const cls = suffix === 'fps' && summary.avg < 24 ? 'bad' : 'ok';
  return `<span class="metric ${cls}">avg ${round(summary.avg)}${suffix}</span><br><small>p95 ${round(summary.p95)}${suffix} · min ${round(summary.min)} · max ${round(summary.max)}</small>`;
}

function shortDevice(userAgent) {
  if (!userAgent) return 'unknown';
  const isIphone = /iPhone/i.test(userAgent);
  const browser = /CriOS\/(\S+)/.exec(userAgent)?.[1]
    ? `Chrome iOS ${/CriOS\/(\S+)/.exec(userAgent)?.[1]}`
    : /Safari\/(\S+)/.exec(userAgent)?.[1]
      ? 'Safari'
      : 'browser';
  return `${isIphone ? 'iPhone' : 'desktop'} · ${browser}`;
}

function formatVector(v) {
  if (!v) return 'n/a';
  return `${round(v.x)}, ${round(v.y)}, ${round(v.z)}`;
}

function relativeTime(iso) {
  if (!iso) return 'never';
  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds)) return iso;
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  return `${Math.round(seconds / 3600)}h ago`;
}

function maxIso(a, b) {
  if (!a) return b || '';
  if (!b) return a;
  return a > b ? a : b;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, null, 2));
}

function sendHtml(res, html) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function round(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

server.listen(port, '127.0.0.1', () => {
  console.log(`[telemetry] listening on http://127.0.0.1:${port}, dir=${dataDir}`);
});


function safeGitCommit() {
  try {
    return execSync('git -C /home/roomhacker/apps/abyss-frontiers-octobox-prototype rev-parse --short=12 HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}
