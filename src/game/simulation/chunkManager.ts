import { Vector3 } from 'three';
import { GAME_CONFIG } from '../config';
import { detectCaveChunk } from '../content/caveSystem';
import type { AABB, ChunkBuildTimings, ChunkCoord, ChunkData, DebugTimingSnapshot, Face, ChunkSyncResult, TerrainMeshQuality } from '../types';
import { chunkKey, intersectsAabb, worldToChunkCoord } from '../utils/chunk';
import { shortestWrappedDelta, wrappedChunkDistance } from '../utils/worldTopology';
import {
  chunkEvictionRadius,
  fogVisibilityDistance,
  getChunkVisibilityBand,
  chunkGenerationRadius,
  getChunkFrustumPriority,
  getChunkOcclusionPenalty,
  type ViewFrustumSnapshot,
} from '../utils/visibility';
import { hydrateChunk } from '../content/chunkPayload';

interface ChunkWorkerResponse {
  type: 'ready';
  key: string;
  chunk: Parameters<typeof hydrateChunk>[0];
  timings: ChunkBuildTimings;
}

interface ChunkSyncOptions {
  caveOnly?: boolean;
  retentionAabb?: AABB;
  forcedCaves?: Array<{ coord: ChunkCoord; entranceFace: Face; clusterCenter: ChunkCoord; mouthRadiusChunks: number }>;
  viewFrustum?: ViewFrustumSnapshot;
}

export class ChunkManager {
  readonly activeChunks = new Map<string, ChunkData>();
  private readonly workers: Worker[];
  private readonly seed: number;
  private readonly deviceProfile: ChunkWorkerDeviceProfile;
  private readonly mobileMeshBudget: boolean;
  private readonly pendingKeys = new Set<string>();
  private readonly wantedKeys = new Set<string>();
  private readonly readyQueue: ChunkData[] = [];
  private readonly debugTimings: Pick<DebugTimingSnapshot, 'hydrateMs' | 'readyQueueMs' | 'workerTotalMs' | 'workerOctoboxMs' | 'workerStaticMeshMs' | 'workerSerializeMs' | 'workerCount'> = {
    hydrateMs: 0,
    readyQueueMs: 0,
    workerTotalMs: 0,
    workerOctoboxMs: 0,
    workerStaticMeshMs: 0,
    workerSerializeMs: 0,
    workerCount: 0,
  };
  private roundRobinIndex = 0;

  constructor(seed: number, workerCount = resolveChunkBuildWorkerCount()) {
    this.seed = seed;
    this.deviceProfile = detectChunkWorkerDeviceProfile();
    this.mobileMeshBudget = isMobileChunkProfile(this.deviceProfile);
    const resolvedWorkerCount = Math.max(1, Math.floor(workerCount));
    this.debugTimings.workerCount = resolvedWorkerCount;
    this.workers = Array.from({ length: resolvedWorkerCount }, () => {
      const worker = new Worker(new URL('../content/chunkWorker.ts', import.meta.url), { type: 'module' });
      worker.addEventListener('message', this.handleWorkerMessage);
      return worker;
    });
  }

  syncAround(position: Vector3, forward: Vector3, speed: number, options: ChunkSyncOptions = {}): ChunkSyncResult {
    const currentCoord = worldToChunkCoord(position);
    const radius = chunkGenerationRadius();
    const evictRadius = chunkEvictionRadius();
    const wanted = new Set<string>();
    const keepAlive = new Set<string>();
    const added: ChunkData[] = [];
    const forcedCaves = new Map((options.forcedCaves ?? []).map((entry) => [chunkKey(entry.coord), entry]));

    // Build the generation set (inner radius) — request missing chunks from workers.
    for (const coord of prioritizedChunkCoords(currentCoord, radius, forward, speed, options.viewFrustum, this.activeChunks.values(), options.retentionAabb)) {
      const key = chunkKey(coord);
      const forcedEntry = forcedCaves.get(key);
      if (options.caveOnly && !forcedEntry && !detectCaveChunk(this.seed, coord)) {
        continue;
      }
      wanted.add(key);
      keepAlive.add(key);
      if (!this.activeChunks.has(key) && !this.pendingKeys.has(key)) {
        this.pendingKeys.add(key);
        const worker = this.workers[this.roundRobinIndex % this.workers.length];
        this.roundRobinIndex += 1;
        worker.postMessage({
          type: 'generate',
          seed: this.seed,
          coord,
          terrainMeshQuality: this.resolveTerrainMeshQuality(coord, currentCoord, options.viewFrustum),
          forceCaveEntranceFace: forcedEntry?.entranceFace,
          forceCaveClusterCenter: forcedEntry?.clusterCenter,
          forceCaveMouthRadiusChunks: forcedEntry?.mouthRadiusChunks,
        });
      }
    }

    // Build the eviction set (outer radius) — already-loaded chunks in this band are kept alive
    // even though we won't request new ones there.
    if (!options.caveOnly) {
      for (let x = -evictRadius; x <= evictRadius; x += 1) {
        for (let y = -evictRadius; y <= evictRadius; y += 1) {
          for (let z = -evictRadius; z <= evictRadius; z += 1) {
            const coord = { x: currentCoord.x + x, y: currentCoord.y + y, z: currentCoord.z + z };
            keepAlive.add(chunkKey(coord));
          }
        }
      }
    }

    if (options.retentionAabb) {
      for (const chunk of this.activeChunks.values()) {
        if (intersectsAabb(chunk.bounds, options.retentionAabb)) {
          keepAlive.add(chunk.key);
        }
      }
    }

    // wantedKeys governs which worker results are accepted; use the larger keepAlive set so
    // in-flight chunks for the buffer zone aren't discarded on arrival.
    this.wantedKeys.clear();
    for (const key of keepAlive) {
      this.wantedKeys.add(key);
    }

    const removed: string[] = [];
    for (const key of this.activeChunks.keys()) {
      if (!keepAlive.has(key)) {
        this.activeChunks.delete(key);
        removed.push(key);
      }
    }

    const noSpawnDist = fogVisibilityDistance() * 0.7;
    const noSpawnDistSq = noSpawnDist * noSpawnDist;
    const readyQueueStart = performance.now();
    const deferred: ChunkData[] = [];
    while (this.readyQueue.length > 0) {
      const chunk = this.readyQueue.shift();
      if (!chunk || !keepAlive.has(chunk.key) || this.activeChunks.has(chunk.key)) {
        continue;
      }

      // Frustum-visible and current chunks must become active immediately. The old near-player
      // guard was safe for cosmetic props, but for terrain/octree chunks it could drop the start
      // area and leave visible holes under the ship until the player moved into another chunk.
      const isWantedNow = wanted.has(chunk.key);
      const isCurrentChunk = chunk.key === chunkKey(currentCoord);
      const isForcedCave = forcedCaves.has(chunk.key);
      const visibleBand = options.viewFrustum ? getChunkVisibilityBand(chunk.bounds, options.viewFrustum) : 'partial';
      const inFrustum = visibleBand !== 'outside';
      if (!isWantedNow && !isCurrentChunk && !isForcedCave && !inFrustum) {
        const cx = (chunk.bounds.min.x + chunk.bounds.max.x) * 0.5;
        const cy = (chunk.bounds.min.y + chunk.bounds.max.y) * 0.5;
        const cz = (chunk.bounds.min.z + chunk.bounds.max.z) * 0.5;
        const delta = shortestWrappedDelta(position, new Vector3(cx, cy, cz));
        const dx = delta.x;
        const dy = delta.y;
        const dz = delta.z;
        if (dx * dx + dy * dy + dz * dz < noSpawnDistSq) {
          deferred.push(chunk);
          continue;
        }
      }
      this.activeChunks.set(chunk.key, chunk);
      added.push(chunk);
    }
    this.readyQueue.push(...deferred);
    this.debugTimings.readyQueueMs = smoothTiming(this.debugTimings.readyQueueMs, performance.now() - readyQueueStart);

    return { added, removed, currentCoord };
  }

  consumeDebugTimings(): Pick<DebugTimingSnapshot, 'hydrateMs' | 'readyQueueMs' | 'workerTotalMs' | 'workerOctoboxMs' | 'workerStaticMeshMs' | 'workerSerializeMs' | 'workerCount'> {
    return { ...this.debugTimings };
  }

  dispose(): void {
    for (const worker of this.workers) {
      worker.removeEventListener('message', this.handleWorkerMessage);
      worker.terminate();
    }
  }


  private resolveTerrainMeshQuality(coord: ChunkCoord, currentCoord: ChunkCoord, viewFrustum?: ViewFrustumSnapshot): TerrainMeshQuality {
    const dist = wrappedChunkDistance(currentCoord, coord);
    const backlog = this.pendingKeys.size + this.readyQueue.length;
    const meshHot = this.debugTimings.workerStaticMeshMs > (this.mobileMeshBudget ? 55 : 140);
    if (this.mobileMeshBudget) {
      if (backlog > 5 || meshHot) {
        return dist <= 1 ? 'surface-medium' : 'greedy';
      }
      if (dist === 0) return 'surface-medium';
      if (dist === 1) return 'surface-medium';
      return 'greedy';
    }
    if (backlog > 10 || meshHot) {
      return dist <= 1 ? 'surface-medium' : 'greedy';
    }
    if (dist <= 1) return 'surface-high';
    if (dist === 2 && viewFrustum) return 'surface-medium';
    return 'surface-coarse';
  }

  private handleWorkerMessage = (event: MessageEvent<ChunkWorkerResponse>): void => {
    if (event.data.type !== 'ready') {
      return;
    }
    this.pendingKeys.delete(event.data.key);
    this.debugTimings.workerTotalMs = smoothTiming(this.debugTimings.workerTotalMs, event.data.timings.totalMs);
    this.debugTimings.workerOctoboxMs = smoothTiming(this.debugTimings.workerOctoboxMs, event.data.timings.octoboxMs);
    this.debugTimings.workerStaticMeshMs = smoothTiming(this.debugTimings.workerStaticMeshMs, event.data.timings.staticMeshMs);
    this.debugTimings.workerSerializeMs = smoothTiming(this.debugTimings.workerSerializeMs, event.data.timings.serializeMs);
    const hydrateStart = performance.now();
    const chunk = hydrateChunk(event.data.chunk);
    this.debugTimings.hydrateMs = smoothTiming(this.debugTimings.hydrateMs, performance.now() - hydrateStart);
    if (!this.wantedKeys.has(chunk.key) || this.activeChunks.has(chunk.key)) {
      return;
    }
    this.readyQueue.push(chunk);
  };
}

interface ChunkWorkerDeviceProfile {
  hardwareConcurrency?: number;
  maxTouchPoints?: number;
  coarsePointer?: boolean;
  viewportWidth?: number;
  configuredMax?: number;
}

export function resolveChunkBuildWorkerCount(profile: ChunkWorkerDeviceProfile = detectChunkWorkerDeviceProfile()): number {
  const configuredMax = Math.max(1, Math.floor(profile.configuredMax ?? GAME_CONFIG.world.chunkBuildWorkers));
  const logicalCpu = Math.max(1, Math.floor(profile.hardwareConcurrency ?? 4));
  const mobile = isMobileChunkProfile(profile);
  if (mobile) {
    return Math.max(1, Math.min(2, configuredMax, logicalCpu));
  }
  return Math.max(1, Math.min(4, configuredMax, Math.max(1, logicalCpu - 2)));
}


function isMobileChunkProfile(profile: ChunkWorkerDeviceProfile): boolean {
  return (profile.maxTouchPoints ?? 0) > 0 || profile.coarsePointer === true || (profile.viewportWidth ?? 1024) < 820;
}

function detectChunkWorkerDeviceProfile(): ChunkWorkerDeviceProfile {
  const nav = globalThis.navigator;
  return {
    hardwareConcurrency: nav?.hardwareConcurrency,
    maxTouchPoints: nav?.maxTouchPoints,
    coarsePointer: typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(pointer: coarse)').matches : false,
    viewportWidth: typeof globalThis.innerWidth === 'number' ? globalThis.innerWidth : undefined,
  };
}

function smoothTiming(current: number, next: number): number {
  if (current === 0) {
    return next;
  }
  return current * 0.82 + next * 0.18;
}

export function prioritizedChunkCoords(
  currentCoord: ChunkCoord,
  radius: number,
  forward: Vector3,
  speed = 0,
  viewFrustum?: ViewFrustumSnapshot,
  blockers?: Iterable<ChunkData>,
  corridorAabb?: AABB,
): ChunkCoord[] {
  const normalizedForward = forward.lengthSq() > 0.0001 ? forward.clone().normalize() : new Vector3(0, 0, 1);
  const predictedChunkOffset = normalizedForward
    .clone()
    .multiplyScalar((speed * GAME_CONFIG.world.generationLookaheadSeconds) / GAME_CONFIG.world.chunkSize);
  const queue: Array<{ coord: ChunkCoord; score: number }> = [];

  for (let x = -radius; x <= radius; x += 1) {
    for (let y = -radius; y <= radius; y += 1) {
      for (let z = -radius; z <= radius; z += 1) {
        const coord = { x: currentCoord.x + x, y: currentCoord.y + y, z: currentCoord.z + z };
        const offset = new Vector3(x, y, z);
        if (offset.lengthSq() === 0) {
          queue.push({ coord, score: Number.POSITIVE_INFINITY });
          continue;
        }
        const localSafetyShell = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1;
        const chunkLen = wrappedChunkDistance(currentCoord, coord);
        const direction = offset.normalize();
        const forwardness = direction.dot(normalizedForward);
        const predictedDistance = offset.distanceTo(predictedChunkOffset);
        const distancePenalty = chunkLen * 0.28;
        const verticalPenalty = Math.abs(direction.y) * 0.15;
        let frustumScore = 0;
        let occlusionPenalty = 0;
        let corridorBoost = 0;
        let visibleByFrustum = false;
        if (viewFrustum) {
          const size = GAME_CONFIG.world.chunkSize;
          const bounds = {
            min: new Vector3(coord.x * size, coord.y * size, coord.z * size),
            max: new Vector3((coord.x + 1) * size, (coord.y + 1) * size, (coord.z + 1) * size),
          };
          const band = getChunkVisibilityBand(bounds, viewFrustum);
          if (band === 'outside' && !corridorAabb && !localSafetyShell) {
            continue;
          }
          if (band === 'outside' && corridorAabb && !intersectsAabb(bounds, corridorAabb) && !localSafetyShell) {
            continue;
          }
          visibleByFrustum = band === 'inside' || band === 'fringe';
          frustumScore = getChunkFrustumPriority(bounds, viewFrustum) * 4.5;
          occlusionPenalty = blockers ? getChunkOcclusionPenalty(bounds, viewFrustum.position, blockers) : 0;
          if (corridorAabb && intersectsAabb(bounds, corridorAabb)) {
            corridorBoost = band === 'inside' ? 1.5 : 3.5;
          }
        }
        const maxLen = forwardness > 0.3 ? radius : forwardness > -0.3 ? radius * 0.5 : 1.0;
        if (!localSafetyShell && !visibleByFrustum && chunkLen > maxLen + 0.5) {
          continue;
        }
        queue.push({
          coord,
          score: (localSafetyShell ? 7.5 : 0) + frustumScore + corridorBoost + forwardness * 3.2 - distancePenalty - verticalPenalty - predictedDistance * 0.6 - occlusionPenalty,
        });
      }
    }
  }

  queue.sort((a, b) => b.score - a.score);
  return queue.map((entry) => entry.coord);
}
