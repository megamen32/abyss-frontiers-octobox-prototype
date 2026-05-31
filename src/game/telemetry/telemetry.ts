import type { Vector3 } from 'three';
import type { DebugTimingSnapshot, InputState, PlayerState } from '../types';
import type { BoidsDebugStats } from '../../boids/BoidsTypes';

declare const __ABYSS_GIT_COMMIT__: string;

const FLUSH_INTERVAL_MS = 60_000;
const MAX_VISIBLE_FRAME_MS = 2_500;
const MAX_REPLAY_EVENTS = 12_000;
const INPUT_EPSILON = 0.001;
const SESSION_ID_KEY = 'abyss3.telemetry.sessionId';

type NumericMap = Record<string, number>;

interface ReplayInputEvent {
  t: number;
  frame: number;
  input: Record<string, number | boolean>;
  player: VectorSnapshot;
}

interface VectorSnapshot {
  x: number;
  y: number;
  z: number;
}

interface FrameTelemetrySample {
  t: number;
  frame: number;
  fps: number;
  frameMs: number;
  timings: NumericMap;
  boids: NumericMap;
  player: {
    position: VectorSnapshot;
    velocity: VectorSnapshot;
    forward: VectorSnapshot;
    speed: number;
    hp: number;
    loot: number;
    alive: boolean;
  };
  chunk: { x: number; y: number; z: number };
  depth: number;
  paused: boolean;
  autopilot: boolean;
}

interface MinuteTelemetryPayload {
  schema: 1;
  sessionId: string;
  url: string;
  userAgent: string;
  gitCommit: string;
  buildGitCommit: string;
  startedAt: string;
  windowStartedAt: string;
  windowEndedAt: string;
  elapsedMs: number;
  frames: number;
  fps: Summary;
  frameMs: Summary;
  performance: Record<string, Summary>;
  boids: Record<string, Summary>;
  gpuFrames: number;
  cpuFrames: number;
  player: {
    first: VectorSnapshot | null;
    last: VectorSnapshot | null;
    min: VectorSnapshot | null;
    max: VectorSnapshot | null;
  };
  replay: ReplayInputEvent[];
  recentSamples: FrameTelemetrySample[];
  droppedSleepFrames: number;
}

interface Summary {
  min: number;
  max: number;
  avg: number;
  p95: number;
}

interface RecordFrameOptions {
  fps: number;
  rawDt: number;
  timings: DebugTimingSnapshot;
  boids: BoidsDebugStats;
  player: PlayerState;
  chunk: { x: number; y: number; z: number };
  depth: number;
  input: InputState;
  paused: boolean;
  autopilot: boolean;
}

export class RuntimeTelemetry {
  private readonly sessionId = getSessionId();
  private readonly startedAt = Date.now();
  private windowStartedAt = Date.now();
  private frameCount = 0;
  private lastFlushAt = performance.now();
  private lastInputKey = '';
  private readonly samples: FrameTelemetrySample[] = [];
  private readonly replay: ReplayInputEvent[] = [];
  private droppedSleepFrames = 0;

  recordFrame(options: RecordFrameOptions): void {
    const now = performance.now();
    this.frameCount += 1;
    const frameMs = finite(options.rawDt * 1000);
    if (shouldDropTelemetryFrame(frameMs)) {
      this.droppedSleepFrames += 1;
      if (now - this.lastFlushAt >= FLUSH_INTERVAL_MS && this.samples.length > 0) {
        void this.flush('interval');
      }
      return;
    }
    const playerPosition = vectorSnapshot(options.player.position);
    const sample: FrameTelemetrySample = {
      t: Math.round(now),
      frame: this.frameCount,
      fps: finite(options.fps),
      frameMs,
      timings: numericObject(options.timings as unknown as Record<string, unknown>),
      boids: numericObject(options.boids as unknown as Record<string, unknown>),
      player: {
        position: playerPosition,
        velocity: vectorSnapshot(options.player.velocity),
        forward: vectorSnapshot(options.player.forward),
        speed: finite(options.player.speed),
        hp: finite(options.player.hp),
        loot: finite(options.player.loot),
        alive: options.player.alive,
      },
      chunk: options.chunk,
      depth: finite(options.depth),
      paused: options.paused,
      autopilot: options.autopilot,
    };
    this.samples.push(sample);

    const inputSnapshot = inputForReplay(options.input);
    const inputKey = stableInputKey(inputSnapshot);
    if (inputKey !== this.lastInputKey) {
      this.lastInputKey = inputKey;
      this.replay.push({ t: Math.round(now), frame: this.frameCount, input: inputSnapshot, player: playerPosition });
      if (this.replay.length > MAX_REPLAY_EVENTS) {
        this.replay.splice(0, this.replay.length - MAX_REPLAY_EVENTS);
      }
    }

    if (now - this.lastFlushAt >= FLUSH_INTERVAL_MS) {
      void this.flush('interval');
    }
  }

  flush(reason = 'manual'): Promise<void> {
    if (this.samples.length === 0) {
      return Promise.resolve();
    }
    const payload = this.buildPayload(reason);
    this.samples.length = 0;
    this.replay.length = 0;
    this.droppedSleepFrames = 0;
    this.windowStartedAt = Date.now();
    this.lastFlushAt = performance.now();
    return sendTelemetry(payload);
  }

  installLifecycleFlush(): void {
    const flushNow = () => { void this.flush('pagehide'); };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void this.flush('hidden');
      }
    });
  }

  private buildPayload(reason: string): MinuteTelemetryPayload & { reason: string } {
    const first = this.samples[0] ?? null;
    const last = this.samples[this.samples.length - 1] ?? null;
    const performanceKeys = collectKeys(this.samples.map((sample) => sample.timings));
    const boidsKeys = collectKeys(this.samples.map((sample) => sample.boids));
    const performance: Record<string, Summary> = {};
    const boids: Record<string, Summary> = {};
    for (const key of performanceKeys) {
      performance[key] = summarize(this.samples.map((sample) => sample.timings[key]));
    }
    for (const key of boidsKeys) {
      boids[key] = summarize(this.samples.map((sample) => sample.boids[key]));
    }
    const positions = this.samples.map((sample) => sample.player.position);
    return {
      schema: 1,
      reason,
      sessionId: this.sessionId,
      url: window.location.href,
      userAgent: navigator.userAgent,
      gitCommit: __ABYSS_GIT_COMMIT__ || 'unknown',
      buildGitCommit: __ABYSS_GIT_COMMIT__ || 'unknown',
      startedAt: new Date(this.startedAt).toISOString(),
      windowStartedAt: new Date(this.windowStartedAt).toISOString(),
      windowEndedAt: new Date().toISOString(),
      elapsedMs: Math.round(performanceNowDelta(first?.t, last?.t)),
      frames: this.samples.length,
      fps: summarize(this.samples.map((sample) => sample.fps)),
      frameMs: summarize(this.samples.map((sample) => sample.frameMs)),
      performance,
      boids,
      gpuFrames: this.samples.filter((sample) => sample.boids.gpuMode >= 1).length,
      cpuFrames: this.samples.filter((sample) => sample.boids.gpuMode < 1).length,
      player: {
        first: first?.player.position ?? null,
        last: last?.player.position ?? null,
        min: positions.length > 0 ? minVector(positions) : null,
        max: positions.length > 0 ? maxVector(positions) : null,
      },
      replay: [...this.replay],
      recentSamples: this.samples.slice(-120),
      droppedSleepFrames: this.droppedSleepFrames,
    };
  }
}


function shouldDropTelemetryFrame(frameMs: number): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return true;
  }
  return frameMs > MAX_VISIBLE_FRAME_MS;
}

function getSessionId(): string {
  try {
    const existing = window.localStorage.getItem(SESSION_ID_KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    window.localStorage.setItem(SESSION_ID_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

function sendTelemetry(payload: MinuteTelemetryPayload): Promise<void> {
  const body = JSON.stringify(payload);
  try {
    const blob = new Blob([body], { type: 'application/json' });
    if (navigator.sendBeacon('/__telemetry__/ingest', blob)) {
      return Promise.resolve();
    }
  } catch {
    // fall through to fetch
  }
  return fetch('/__telemetry__/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    keepalive: true,
  }).then(() => undefined).catch((error) => {
    console.warn('[telemetry] upload failed', error);
  });
}

function summarize(values: Array<number | undefined>): Summary {
  const finiteValues = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (finiteValues.length === 0) return { min: 0, max: 0, avg: 0, p95: 0 };
  const sum = finiteValues.reduce((acc, value) => acc + value, 0);
  return {
    min: round(finiteValues[0]),
    max: round(finiteValues[finiteValues.length - 1]),
    avg: round(sum / finiteValues.length),
    p95: round(finiteValues[Math.min(finiteValues.length - 1, Math.floor(finiteValues.length * 0.95))]),
  };
}

function numericObject(source: Record<string, unknown>): NumericMap {
  const out: NumericMap = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number') {
      out[key] = finite(value);
    } else if (value && typeof value === 'object') {
      for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
        if (typeof nestedValue === 'number') {
          out[`${key}.${nestedKey}`] = finite(nestedValue);
        }
      }
    } else if (typeof value === 'boolean') {
      out[key] = value ? 1 : 0;
    }
  }
  return out;
}

function inputForReplay(input: InputState): Record<string, number | boolean> {
  return {
    forward: trimInput(input.forward),
    right: trimInput(input.right),
    vertical: trimInput(input.vertical),
    boost: input.boost,
    brake: input.brake,
    cameraYaw: trimInput(input.cameraYaw),
    accelerationAdjust: input.accelerationAdjust,
    dragAdjust: input.dragAdjust,
    turnAdjust: input.turnAdjust,
    restartPressed: input.restartPressed,
    debugTogglePressed: input.debugTogglePressed,
    chunkDebugTogglePressed: input.chunkDebugTogglePressed,
    fogTogglePressed: input.fogTogglePressed,
    debugUiTogglePressed: input.debugUiTogglePressed,
    pausePressed: input.pausePressed,
    autopilotTogglePressed: input.autopilotTogglePressed,
  };
}

function trimInput(value: number): number {
  return Math.abs(value) < INPUT_EPSILON ? 0 : round(value);
}

function stableInputKey(input: Record<string, number | boolean>): string {
  return Object.entries(input).map(([key, value]) => `${key}:${value}`).join('|');
}

function collectKeys(maps: NumericMap[]): string[] {
  const keys = new Set<string>();
  for (const map of maps) {
    for (const key of Object.keys(map)) keys.add(key);
  }
  return [...keys].sort();
}

function vectorSnapshot(vector: Vector3): VectorSnapshot {
  return { x: round(vector.x), y: round(vector.y), z: round(vector.z) };
}

function minVector(values: VectorSnapshot[]): VectorSnapshot {
  return {
    x: Math.min(...values.map((value) => value.x)),
    y: Math.min(...values.map((value) => value.y)),
    z: Math.min(...values.map((value) => value.z)),
  };
}

function maxVector(values: VectorSnapshot[]): VectorSnapshot {
  return {
    x: Math.max(...values.map((value) => value.x)),
    y: Math.max(...values.map((value) => value.y)),
    z: Math.max(...values.map((value) => value.z)),
  };
}

function performanceNowDelta(first?: number, last?: number): number {
  if (typeof first !== 'number' || typeof last !== 'number') return 0;
  return Math.max(0, last - first);
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function round(value: number): number {
  return Math.round(finite(value) * 1000) / 1000;
}
