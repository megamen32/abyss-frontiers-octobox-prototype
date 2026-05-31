import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { AutopilotBot } from '../src/game/simulation/autopilot';
import { createInitialPlayerState } from '../src/game/simulation/player';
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

});
