import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { AutopilotBot } from '../src/game/simulation/autopilot';
import { createInitialPlayerState, updatePlayer } from '../src/game/simulation/player';
import { applyKeyboardSteering } from '../src/game/simulation/steering';
import { ChunkGenerator } from '../src/game/content/chunkGenerator';
import { worldToChunkCoord } from '../src/game/utils/chunk';
import type { ChunkData, Portal } from '../src/game/types';

function portal(center: Vector3): Portal {
  return {
    id: 'p',
    face: 'pz',
    center,
    radius: 4,
    bounds: {
      min: center.clone().addScalar(-4),
      max: center.clone().addScalar(4),
    },
    neighbor: { x: 0, y: 0, z: 1 },
  };
}

function chunk(portals: Portal[]): ChunkData {
  return {
    key: '0,0,0',
    coord: { x: 0, y: 0, z: 0 },
    seed: 1,
    bounds: { min: new Vector3(0, 0, 0), max: new Vector3(64, 64, 64) },
    cells: [],
    portals,
    adjacency: [],
    obstacles: [],
    loot: [],
    mines: [],
  };
}

describe('AutopilotBot', () => {
  it('turns toward a waypoint on the right instead of steering away', () => {
    const player = createInitialPlayerState();
    const bot = new AutopilotBot();
    bot.setEnabled(true);
    const input = bot.computeInput(player, [chunk([portal(player.position.clone().add(new Vector3(22, 0, 34)))])], 0.016);
    expect(input?.right).toBeGreaterThan(0);
  });

  it('prefers descending from spawn instead of climbing toward shallow portals', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, 12);
    player.forward.set(0, 0, 1);
    player.targetThrustForward.set(0, 0, 1);
    const bot = new AutopilotBot();
    bot.setEnabled(true);
    const input = bot.computeInput(player, [chunk([
      portal(player.position.clone().add(new Vector3(0, 0, 34))),
      portal(player.position.clone().add(new Vector3(0, 40, 18))),
      portal(player.position.clone().add(new Vector3(0, -48, 18))),
    ])], 0.016);
    expect(input).not.toBeNull();
    expect(input!.forward).toBeLessThan(0);
  });

  it('fallback waypoint descends when no portal is available', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, 12);
    player.forward.set(0, 0, 1);
    player.targetThrustForward.set(0, 0, 1);
    const bot = new AutopilotBot();
    bot.setEnabled(true);
    const input = bot.computeInput(player, [chunk([])], 0.016);
    expect(input).not.toBeNull();
    expect(input!.forward).toBeLessThan(0);
  });


  it('generated spawn-world autopilot does not climb in the first seconds', () => {
    const player = createInitialPlayerState();
    const startY = player.position.y;
    const base = worldToChunkCoord(player.position);
    const generator = new ChunkGenerator(133742);
    const chunks: ChunkData[] = [];
    for (let x = -1; x <= 1; x += 1) {
      for (let y = -1; y <= 1; y += 1) {
        for (let z = -1; z <= 1; z += 1) {
          chunks.push(generator.generate({ x: base.x + x, y: base.y + y, z: base.z + z }));
        }
      }
    }
    const bot = new AutopilotBot();
    bot.setEnabled(true);
    for (let i = 0; i < 180; i += 1) {
      const input = bot.computeInput(player, chunks, 1 / 60)!;
      applyKeyboardSteering(player, input, 1 / 60);
      updatePlayer(player, 1 / 60);
    }
    expect(player.position.y).toBeLessThanOrEqual(startY);
    expect(player.velocity.y).toBeLessThanOrEqual(0.01);
  });


  it('steers relative to ship local up and keeps upside-down orientation valid', () => {
    const player = createInitialPlayerState();
    player.up.set(0, -1, 0);
    player.targetThrustForward.set(0, 0, 1);
    for (let i = 0; i < 30; i += 1) {
      applyKeyboardSteering(player, {
        forward: 1,
        right: 0,
        vertical: 0,
        boost: false,
        brake: false,
        accelerationAdjust: 0,
        dragAdjust: 0,
        turnAdjust: 0,
        restartPressed: false,
        debugTogglePressed: false,
        chunkDebugTogglePressed: false,
        fogTogglePressed: false,
        debugUiTogglePressed: false,
        pausePressed: false,
        autopilotTogglePressed: false,
        cameraYaw: 0,
      }, 1 / 60);
    }
    expect(Number.isFinite(player.targetThrustForward.x)).toBe(true);
    expect(Math.abs(player.up.dot(player.targetThrustForward))).toBeLessThan(0.0001);
    expect(player.up.y).toBeLessThan(0);
  });

});
