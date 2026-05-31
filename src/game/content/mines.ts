import { MathUtils, Vector3 } from 'three';
import { GAME_CONFIG } from '../config';
import type { LeafCell, Mine, Portal } from '../types';
import { aabbCenter, aabbSize, intersectsAabb } from '../utils/chunk';
import { surfaceSpawnDensityScale } from '../utils/depth';
import { SeededRandom } from '../utils/rng';

function mineRadiusForCell(minEdge: number): number {
  return MathUtils.clamp(
    minEdge * GAME_CONFIG.mines.radiusCellFraction,
    GAME_CONFIG.mines.radius,
    GAME_CONFIG.mines.radiusMax,
  );
}

export function placeMines(cells: LeafCell[], portals: Portal[], rng: SeededRandom, chunkKey: string): Mine[] {
  const mines: Mine[] = [];
  const candidates = cells
    .filter((cell) => cell.kind !== 'obstacle')
    .filter((cell) => !portals.some((portal) => intersectsAabb(cell.bounds, portal.bounds)))
    .sort((a, b) => a.fieldBias - b.fieldBias);

  for (const cell of candidates) {
    if (mines.length >= GAME_CONFIG.mines.maxPerChunk) {
      break;
    }
    const size = aabbSize(cell.bounds);
    const minEdge = Math.min(size.x, size.y, size.z);
    if (minEdge < GAME_CONFIG.ship.radius * 3.5) {
      continue;
    }
    const surfaceScale = surfaceSpawnDensityScale(aabbCenter(cell.bounds).y);
    if (surfaceScale <= 0.001 || rng.next() > 0.16 * surfaceScale) {
      continue;
    }

    const radius = mineRadiusForCell(minEdge);
    const scale = radius / GAME_CONFIG.mines.radius;
    const center = aabbCenter(cell.bounds);
    const offset = new Vector3(
      rng.range(-size.x * 0.15, size.x * 0.15),
      rng.range(-size.y * 0.15, size.y * 0.15),
      rng.range(-size.z * 0.15, size.z * 0.15),
    );
    mines.push({
      id: `${cell.id}:mine:${mines.length}`,
      originChunkKey: chunkKey,
      anchorCellId: cell.id,
      position: center.add(offset),
      velocity: new Vector3(),
      radius,
      triggerRadius: GAME_CONFIG.mines.triggerRadius * scale,
      speed: GAME_CONFIG.mines.launchSpeed,
      damage: Math.round(GAME_CONFIG.mines.damage * scale),
      state: 'idle',
      armed: true,
      targetPosition: null,
      telegraphTimer: 0,
    });
  }

  if (mines.length === 0 && candidates.some((cell) => surfaceSpawnDensityScale(aabbCenter(cell.bounds).y) > 0.75)) {
    const fallback = candidates.find((cell) => Math.min(...aabbSize(cell.bounds).toArray()) >= GAME_CONFIG.ship.radius * 3.5);
    if (fallback) {
      const size = aabbSize(fallback.bounds);
      const minEdge = Math.min(size.x, size.y, size.z);
      const radius = mineRadiusForCell(minEdge);
      const scale = radius / GAME_CONFIG.mines.radius;
      const center = aabbCenter(fallback.bounds);
      mines.push({
        id: `${fallback.id}:mine:0`,
        originChunkKey: chunkKey,
        anchorCellId: fallback.id,
        position: center,
        velocity: new Vector3(),
        radius,
        triggerRadius: GAME_CONFIG.mines.triggerRadius * scale,
        speed: GAME_CONFIG.mines.launchSpeed,
        damage: Math.round(GAME_CONFIG.mines.damage * scale),
        state: 'idle',
        armed: true,
        targetPosition: null,
        telegraphTimer: 0,
      });
    }
  }

  return mines;
}
