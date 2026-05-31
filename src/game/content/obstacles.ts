import { MathUtils, Vector3 } from 'three';
import type { LeafCell, Obstacle, Portal } from '../types';
import { GAME_CONFIG } from '../config';
import { aabbCenter, aabbSize, intersectsAabb } from '../utils/chunk';
import { SeededRandom } from '../utils/rng';
import { surfaceSpawnDensityScale, worldDangerLevel } from '../utils/depth';

export function placeObstacles(cells: LeafCell[], portals: Portal[], rng: SeededRandom): Obstacle[] {
  const isTunnelField = GAME_CONFIG.world.generationProfile === ('tunnel_field' as string);
  const obstacles: Obstacle[] = [];
  const chunkDanger = cells.reduce((maxDanger, cell) => {
    const center = aabbCenter(cell.bounds);
    return Math.max(maxDanger, worldDangerLevel(center.y));
  }, 0);
  const maxObstacles = isTunnelField
    ? Number.POSITIVE_INFINITY
    : Math.round(
      GAME_CONFIG.world.maxObstaclesPerChunk
        * MathUtils.lerp(1, GAME_CONFIG.world.depthObstacleCapMultiplier, chunkDanger),
    );

  for (const cell of cells) {
    if (cell.kind === 'free') {
      continue;
    }
    const center = aabbCenter(cell.bounds);
    const surfaceScale = surfaceSpawnDensityScale(center.y);
    if (surfaceScale <= 0.001 || rng.next() > surfaceScale) {
      continue;
    }
    if (portals.some((portal) => intersectsAabb(cell.bounds, portal.bounds))) {
      continue;
    }

    const size = aabbSize(cell.bounds);
    const minSize = Math.min(size.x, size.y, size.z);
    if (minSize < 1.5) {
      continue;
    }

    const depthDanger = worldDangerLevel(aabbCenter(cell.bounds).y);
    if (depthDanger <= 0) {
      continue;
    }
    const densityBonus = depthDanger * GAME_CONFIG.world.depthObstacleDensityBonus;
    const shouldFill =
      isTunnelField
        ? cell.fieldBias <= GAME_CONFIG.world.tunnelWallThreshold
          || (
            cell.fieldBias < GAME_CONFIG.world.tunnelCoreThreshold
            && rng.next() < Math.min(0.96, 0.78 + densityBonus)
          )
          || (
            cell.fieldBias >= GAME_CONFIG.world.tunnelCoreThreshold
            && rng.next() < densityBonus * 0.2
          )
        : rng.next() < Math.min(0.9, 0.55 + densityBonus);

    if (!shouldFill) {
      continue;
    }

    if (isTunnelField) {
      const position = aabbCenter(cell.bounds);
      const boxSize = size.clone();
      obstacles.push({
        id: `${cell.id}:obs`,
        type: 'box',
        motion: 'static',
        bounds: {
          min: cell.bounds.min.clone(),
          max: cell.bounds.max.clone(),
        },
        position,
        basePosition: position.clone(),
        size: boxSize,
        damage: minSize > 8 ? GAME_CONFIG.collision.largeObstacleDamage : GAME_CONFIG.collision.obstacleDamage,
        cellId: cell.id,
        axis: new Vector3(0, 1, 0),
        angularSpeed: 0,
        driftAmplitude: 0,
        phase: 0,
      });
    } else {
      const radius = MathUtils.clamp(
        minSize * 0.36,
        GAME_CONFIG.ship.radius * 1.5,
        Math.max(GAME_CONFIG.ship.radius * 1.5, Math.min(Math.max(size.x, size.y, size.z) * 0.32, 7.5)),
      );
      const offsetLimit = Math.max(0, minSize * 0.5 - radius - GAME_CONFIG.ship.radius);
      const position = aabbCenter(cell.bounds).add(new Vector3(
        rng.range(-offsetLimit, offsetLimit),
        rng.range(-offsetLimit, offsetLimit),
        rng.range(-offsetLimit, offsetLimit),
      ));
      const rounded = rng.next() > 0.14;
      const boxSize = rounded ? undefined : new Vector3(
        radius * rng.range(1.1, 1.7),
        radius * rng.range(1.1, 1.7),
        radius * rng.range(1.1, 1.7),
      );
      const halfBox = boxSize?.clone().multiplyScalar(0.5);
      obstacles.push({
        id: `${cell.id}:obs`,
        type: rounded ? 'sphere' : 'box',
        motion: 'static',
        bounds: {
          min: halfBox ? position.clone().sub(halfBox) : position.clone().addScalar(-radius),
          max: halfBox ? position.clone().add(halfBox) : position.clone().addScalar(radius),
        },
        position,
        basePosition: position.clone(),
        radius: rounded ? radius : undefined,
        size: boxSize,
        damage: radius > 5 ? GAME_CONFIG.collision.largeObstacleDamage : GAME_CONFIG.collision.obstacleDamage,
        cellId: cell.id,
        axis: new Vector3(0, 1, 0),
        angularSpeed: 0,
        driftAmplitude: 0,
        phase: 0,
      });
    }

    if (obstacles.length >= maxObstacles) {
      break;
    }
  }

  return obstacles;
}
