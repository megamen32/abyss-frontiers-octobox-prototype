import { Vector3 } from 'three';
import { GAME_CONFIG } from '../config';
import type { WorldFieldSample } from '../types';
import { hashInts } from '../utils/hash';
import { worldDangerLevel } from '../utils/depth';
import { sampleWorldSkeletonField, type WorldSkeletonProfile } from './worldSkeleton';

const _gradientStep = GAME_CONFIG.world.meshStepNear;

export function sampleWorldField(position: Vector3, seed: number = GAME_CONFIG.seed, profile?: WorldSkeletonProfile): WorldFieldSample {
  const skeleton = sampleWorldSkeletonField(position, seed, profile);
  const noise = valueNoise(position, seed);
  const radius = skeleton.radius * (0.86 + noise * 0.28);
  const clearance = radius - skeleton.distance;
  const fieldBias = Math.max(0, Math.min(1, (clearance + radius) / (radius * 2)));
  const density = Math.max(0, Math.min(1, 1 - fieldBias));
  const danger = worldDangerLevel(position.y);
  return {
    density,
    clearance,
    danger,
    spawnWeight: Math.max(0, fieldBias - 0.25),
    profileId: GAME_CONFIG.world.generationProfile,
    avoidance: new Vector3(),
    fieldBias,
  };
}

export function sampleAvoidanceVector(position: Vector3, seed: number = GAME_CONFIG.seed): Vector3 {
  const cx = sampleClearance(position, seed);
  const px = sampleClearance(new Vector3(position.x + _gradientStep, position.y, position.z), seed);
  const nx = sampleClearance(new Vector3(position.x - _gradientStep, position.y, position.z), seed);
  const py = sampleClearance(new Vector3(position.x, position.y + _gradientStep, position.z), seed);
  const ny = sampleClearance(new Vector3(position.x, position.y - _gradientStep, position.z), seed);
  const pz = sampleClearance(new Vector3(position.x, position.y, position.z + _gradientStep), seed);
  const nz = sampleClearance(new Vector3(position.x, position.y, position.z - _gradientStep), seed);
  const gradient = new Vector3(px - nx, py - ny, pz - nz);
  if (gradient.lengthSq() <= 0.000001 || cx > GAME_CONFIG.ship.radius * 8) {
    return new Vector3();
  }
  return gradient.normalize().multiplyScalar(1 - Math.max(0, cx) / (GAME_CONFIG.ship.radius * 8));
}

function sampleClearance(position: Vector3, seed: number): number {
  const skeleton = sampleWorldSkeletonField(position, seed);
  const noise = valueNoise(position, seed);
  return skeleton.radius * (0.86 + noise * 0.28) - skeleton.distance;
}

function valueNoise(position: Vector3, seed: number): number {
  // Smooth fBM value noise. The old hash-per-cell version changed only at 32m
  // grid boundaries, which made the terrain look like square pillars. This keeps
  // deterministic hash lattice samples, but blends them with quintic smoothing and
  // combines a few octaves so tunnel radii vary organically instead of snapping.
  const baseScale = GAME_CONFIG.world.meshStepFar * 2;
  let amplitude = 0.55;
  let frequency = 1 / baseScale;
  let total = 0;
  let weight = 0;
  for (let octave = 0; octave < 4; octave += 1) {
    total += smoothValueNoise3(position.x * frequency, position.y * frequency, position.z * frequency, seed, octave) * amplitude;
    weight += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return weight > 0 ? total / weight : 0.5;
}

function smoothValueNoise3(x: number, y: number, z: number, seed: number, octave: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = smoothstep01(x - ix);
  const fy = smoothstep01(y - iy);
  const fz = smoothstep01(z - iz);

  const x00 = lerp(latticeNoise(seed, octave, ix, iy, iz), latticeNoise(seed, octave, ix + 1, iy, iz), fx);
  const x10 = lerp(latticeNoise(seed, octave, ix, iy + 1, iz), latticeNoise(seed, octave, ix + 1, iy + 1, iz), fx);
  const x01 = lerp(latticeNoise(seed, octave, ix, iy, iz + 1), latticeNoise(seed, octave, ix + 1, iy, iz + 1), fx);
  const x11 = lerp(latticeNoise(seed, octave, ix, iy + 1, iz + 1), latticeNoise(seed, octave, ix + 1, iy + 1, iz + 1), fx);
  const y0 = lerp(x00, x10, fy);
  const y1 = lerp(x01, x11, fy);
  return lerp(y0, y1, fz);
}

function latticeNoise(seed: number, octave: number, x: number, y: number, z: number): number {
  return hashInts(seed, 91 + octave * 131, x, y, z) / 0xffffffff;
}

function smoothstep01(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
