import { Vector3 } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChunkGenerator } from '../src/game/content/chunkGenerator';
import { GAME_CONFIG } from '../src/game/config';
import { prioritizedChunkCoords } from '../src/game/simulation/chunkManager';
import {
  resolvePlayerObstacleCollision,
  resolvePlayerSurfaceCollision,
  sweptSphereHitsObstacle,
} from '../src/game/simulation/collisions';
import { updateMinesInChunk } from '../src/game/simulation/mines';
import { applyDamage, createInitialPlayerState, travelDirection, updatePlayer } from '../src/game/simulation/player';
import { applyRuntimeTuning, getRuntimeFlightTuning, resetRuntimeFlightTuning } from '../src/game/simulation/runtimeTuning';
import { SpawnBudgetController } from '../src/game/simulation/spawnBudget';
import type { InputState, LeafCell, Obstacle } from '../src/game/types';
import { applyKeyboardSteering } from '../src/game/simulation/steering';
import { bandForDangerLevel, depthBelowSurface, surfaceSpawnDensityScale, worldDangerLevel } from '../src/game/utils/depth';
import { chunkGenerationRadius, fogChunkRenderRadius, fogVisibilityDistance, isChunkInsideViewFrustum } from '../src/game/utils/visibility';
import { chunkKey, chunkBounds, worldToChunkCoord } from '../src/game/utils/chunk';
import { WORLD_SIZE, wrapChunkCoord, wrapPosition, shortestWrappedDelta, wrappedChunkDistance } from '../src/game/utils/worldTopology';
import { faceSeed } from '../src/game/utils/hash';
import { generatePortals } from '../src/game/content/portals';
import { buildAdjacency } from '../src/game/content/navigation';
import { isSkeletonGraphConnected, sampleWorldSkeleton, skeletonEdgesForMacroCoord } from '../src/game/content/worldSkeleton';
import { lodNodeKey, lodNodeSize, meshStepForLodLevel } from '../src/game/content/worldLodNodes';
import { buildWorldFieldCache, sampleCachedWorldField } from '../src/game/content/worldFieldCache';

function testInput(overrides: Partial<InputState> = {}): InputState {
  return {
    forward: 0,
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
    ...overrides,
  };
}


function spawnChunkCoord(): { x: number; y: number; z: number } {
  return worldToChunkCoord(new Vector3(
    GAME_CONFIG.world.spawn.x,
    GAME_CONFIG.world.spawn.y,
    GAME_CONFIG.world.spawn.z,
  ));
}

function spawnChunkOffset(x = 0, y = 0, z = 0): { x: number; y: number; z: number } {
  const base = spawnChunkCoord();
  return { x: base.x + x, y: base.y + y, z: base.z + z };
}

function serializeChunk(seed: number, coord: { x: number; y: number; z: number }): string {
  const generator = new ChunkGenerator(seed);
  const chunk = generator.generate(coord);
  return JSON.stringify({
    cells: chunk.cells.map((cell) => ({
      id: cell.id,
      kind: cell.kind,
      min: [cell.bounds.min.x, cell.bounds.min.y, cell.bounds.min.z],
      max: [cell.bounds.max.x, cell.bounds.max.y, cell.bounds.max.z],
    })),
    portals: chunk.portals.map((portal) => ({
      face: portal.face,
      center: [portal.center.x, portal.center.y, portal.center.z],
      radius: portal.radius,
    })),
    obstacles: chunk.obstacles.map((obstacle) => ({
      id: obstacle.id,
      type: obstacle.type,
      pos: [obstacle.position.x, obstacle.position.y, obstacle.position.z],
    })),
    loot: chunk.loot.map((loot) => ({
      id: loot.id,
      type: loot.type,
      pos: [loot.position.x, loot.position.y, loot.position.z],
    })),
  });
}

function testCell(id: string, min: [number, number, number], max: [number, number, number]): LeafCell {
  return {
    id,
    depth: 0,
    bounds: {
      min: new Vector3(min[0], min[1], min[2]),
      max: new Vector3(max[0], max[1], max[2]),
    },
    kind: 'empty',
    fieldBias: 0,
  };
}

describe('ChunkGenerator', () => {
  beforeEach(() => {
    resetRuntimeFlightTuning();
  });

  it('is deterministic for the same seed and chunk coordinate', () => {
    const first = serializeChunk(133742, { x: 0, y: 0, z: 0 });
    const second = serializeChunk(133742, { x: 0, y: 0, z: 0 });
    expect(first).toBe(second);
  });

  it('aligns portals between neighboring chunks', () => {
    const generator = new ChunkGenerator(133742);
    const left = generator.generate({ x: 0, y: 0, z: 0 });
    const right = generator.generate({ x: 1, y: 0, z: 0 });
    const leftPortal = left.portals.find((portal) => portal.face === 'px');
    const rightPortal = right.portals.find((portal) => portal.face === 'nx');

    expect(leftPortal).toBeDefined();
    expect(rightPortal).toBeDefined();
    expect(leftPortal?.center.y).toBe(rightPortal?.center.y);
    expect(leftPortal?.center.z).toBe(rightPortal?.center.z);
    expect(leftPortal?.center.x).toBe(rightPortal?.center.x);
    expect(leftPortal?.radius).toBe(rightPortal?.radius);
  });

  it('wraps positions and chunk coordinates into the finite torus', () => {
    const wrapped = wrapPosition(new Vector3(-1, WORLD_SIZE + 3, WORLD_SIZE * 2 + 7));
    expect(wrapped.x).toBe(WORLD_SIZE - 1);
    expect(wrapped.y).toBe(3);
    expect(wrapped.z).toBe(7);
    expect(wrapChunkCoord({ x: -1, y: 512, z: 513 })).toEqual({ x: 511, y: 0, z: 1 });
    expect(chunkKey({ x: -1, y: 512, z: 513 })).toBe('511,0,1');
    expect(wrappedChunkDistance({ x: 511, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBe(1);
    expect(shortestWrappedDelta(new Vector3(WORLD_SIZE - 2, 0, 0), new Vector3(3, 0, 0)).x).toBe(5);
  });

  it('aligns wrapped face seeds and portal offsets across world boundaries', () => {
    const left = { x: GAME_CONFIG.world.worldChunksPerAxis - 1, y: 0, z: 0 };
    const right = { x: 0, y: 0, z: 0 };
    expect(faceSeed(133742, left, 'px')).toBe(faceSeed(133742, right, 'nx'));

    const leftPortal = generatePortals(133742, left, chunkBounds(left)).find((portal) => portal.face === 'px');
    const rightPortal = generatePortals(133742, right, chunkBounds(right)).find((portal) => portal.face === 'nx');
    expect(leftPortal).toBeDefined();
    expect(rightPortal).toBeDefined();
    expect(leftPortal?.neighbor).toEqual(right);
    expect(rightPortal?.neighbor).toEqual(left);
    expect(leftPortal?.center.y).toBe(rightPortal?.center.y);
    expect(leftPortal?.center.z).toBe(rightPortal?.center.z);
  });

  it('uses sparse skeleton lookup and deterministic LOD node identities', () => {
    expect(isSkeletonGraphConnected()).toBe(true);
    const sample = sampleWorldSkeleton(new Vector3(GAME_CONFIG.world.spawn.x, GAME_CONFIG.world.spawn.y, GAME_CONFIG.world.spawn.z), 133742);
    expect(sample.distance).toBeLessThan(sample.radius);
    expect(skeletonEdgesForMacroCoord({ x: 0, y: 0, z: 0 }, 133742).length).toBeGreaterThan(0);
    expect(lodNodeSize('near')).toBe(64);
    expect(lodNodeSize('medium')).toBe(128);
    expect(lodNodeSize('far')).toBe(256);
    expect(meshStepForLodLevel('near')).toBe(8);
    expect(lodNodeKey({ level: 'medium', coord: { x: 3, y: 4, z: 5 } })).toBe('medium:1,2,2');
  });

  it('builds a chunk-level field cache for cheap terrain avoidance sampling', () => {
    const bounds = chunkBounds(spawnChunkCoord());
    const cache = buildWorldFieldCache(bounds, 133742, GAME_CONFIG.world.meshStepMedium);
    const sample = sampleCachedWorldField(cache, new Vector3(GAME_CONFIG.world.spawn.x, GAME_CONFIG.world.spawn.y, GAME_CONFIG.world.spawn.z));
    expect(cache.clearance.length).toBeGreaterThan(0);
    expect(sample.clearance).toBeGreaterThan(0);
    expect(Number.isFinite(sample.danger)).toBe(true);
    expect(Number.isFinite(sample.avoidance.length())).toBe(true);
  });

  it('snaps tunnel terrain obstacles to full octobox cells for greedy megacubes', () => {
    const generator = new ChunkGenerator(133742);
    const chunk = generator.generate(spawnChunkOffset(0, -10, 0));
    expect(chunk.obstacles.length).toBeGreaterThan(0);
    expect(chunk.obstacles.every((obstacle) => obstacle.type === 'box')).toBe(true);
    for (const obstacle of chunk.obstacles) {
      const cell = chunk.cells.find((candidate) => candidate.id === obstacle.cellId);
      expect(cell).toBeDefined();
      expect(obstacle.bounds.min.x).toBeCloseTo(cell!.bounds.min.x);
      expect(obstacle.bounds.min.y).toBeCloseTo(cell!.bounds.min.y);
      expect(obstacle.bounds.min.z).toBeCloseTo(cell!.bounds.min.z);
      expect(obstacle.bounds.max.x).toBeCloseTo(cell!.bounds.max.x);
      expect(obstacle.bounds.max.y).toBeCloseTo(cell!.bounds.max.y);
      expect(obstacle.bounds.max.z).toBeCloseTo(cell!.bounds.max.z);
      expect(obstacle.size!.x).toBeCloseTo(cell!.bounds.max.x - cell!.bounds.min.x);
      expect(obstacle.size!.y).toBeCloseTo(cell!.bounds.max.y - cell!.bounds.min.y);
      expect(obstacle.size!.z).toBeCloseTo(cell!.bounds.max.z - cell!.bounds.min.z);
    }
  });

  it('keeps a freer center in cave mode with 3x3x3 splitting', () => {
    const generator = new ChunkGenerator(133742);
    const chunk = generator.generate(spawnChunkCoord());
    const sorted = [...chunk.cells].sort((a, b) => b.fieldBias - a.fieldBias);
    const centralCells = sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.08)));
    const blockedCentral = centralCells.filter((cell) => cell.kind === 'obstacle').length;
    expect(blockedCentral).toBeLessThanOrEqual(Math.floor(centralCells.length * 0.4));
  });

  it('keeps leaf cells between ship scale and about twenty ship sizes', () => {
    const generator = new ChunkGenerator(133742);
    const chunk = generator.generate({ x: 0, y: 0, z: 0 });
    const shipDiameter = GAME_CONFIG.ship.radius * 2;
    const minAllowed = shipDiameter * GAME_CONFIG.world.octoboxMinCellSizeMultiplier;
    const maxAllowed = shipDiameter * GAME_CONFIG.world.octoboxMaxCellSizeMultiplier;

    for (const cell of chunk.cells) {
      const minEdge = Math.min(
        cell.bounds.max.x - cell.bounds.min.x,
        cell.bounds.max.y - cell.bounds.min.y,
        cell.bounds.max.z - cell.bounds.min.z,
      );
      expect(minEdge).toBeGreaterThanOrEqual(minAllowed - 0.01);
      expect(minEdge).toBeLessThanOrEqual(maxAllowed + 0.01);
    }
  });

  it('stops dense tunnel-wall subdivision before sub-passage leaves dominate deep chunks', () => {
    const generator = new ChunkGenerator(133742);
    const { chunk, timings } = generator.generateProfiled(spawnChunkOffset(0, -10, 0));
    expect(timings.octoboxSolidWallEarlyStops ?? 0).toBeGreaterThan(0);
    expect(chunk.cells.length).toBeLessThan(4000);
    expect(chunk.cells.some((cell) => cell.kind === 'free')).toBe(true);
  });

  it('keeps spawn chunk navigable in the wrapped torus', () => {
    const generator = new ChunkGenerator(133742);
    const chunk = generator.generate({ x: 0, y: 0, z: 0 });
    expect(chunk.cells.some((cell) => cell.kind === 'free')).toBe(true);
  });

  it('builds adjacency only for cells sharing a wide enough face overlap', () => {
    const minOpening = GAME_CONFIG.world.minPassageRadius * 2;
    const cells = [
      testCell('a', [0, 0, 0], [16, 16, 16]),
      testCell('b', [16, 0, 0], [32, 16, 16]),
      testCell('corner', [16, 16, 16], [32, 32, 32]),
      testCell('slit', [16, 0, 0], [32, minOpening - 0.1, 16]),
    ];

    const profile = { pairsTested: 0 };
    const adjacency = buildAdjacency(cells, profile);
    expect(adjacency).toContainEqual(['a', 'b']);
    expect(adjacency).not.toContainEqual(['a', 'corner']);
    expect(adjacency).not.toContainEqual(['a', 'slit']);
    expect(profile.pairsTested).toBeLessThan(6);
  });

  it('handles adjacency edge cases without duplicate or self edges', () => {
    const minOpening = GAME_CONFIG.world.minPassageRadius * 2;
    const cells = [
      testCell('root', [0, 0, 0], [16, 24, 24]),
      testCell('small-a', [16, 0, 0], [24, 8, 8]),
      testCell('small-b', [16, 8, 0], [24, 16, 8]),
      testCell('small-c', [16, 0, 8], [24, 8, 16]),
      testCell('small-d', [16, 16, 16], [24, 24, 24]),
      testCell('corner-only', [16, 24, 24], [24, 32, 32]),
      testCell('gap', [16 + 0.01, 0, 16], [24 + 0.01, 8, 24]),
      testCell('tolerance', [16 + 0.00004, 8, 8], [24 + 0.00004, 16, 16]),
      testCell('too-narrow', [16, 0, 24], [24, minOpening - 0.1, 32]),
    ];

    const profile = { pairsTested: 0 };
    const adjacency = buildAdjacency(cells, profile);
    const edgeKeys = new Set<string>();
    for (const [a, b] of adjacency) {
      expect(a).not.toBe(b);
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      expect(edgeKeys.has(key)).toBe(false);
      edgeKeys.add(key);
    }
    expect(adjacency).toContainEqual(['root', 'small-a']);
    expect(adjacency).toContainEqual(['root', 'small-b']);
    expect(adjacency).toContainEqual(['root', 'small-c']);
    expect(adjacency).toContainEqual(['root', 'small-d']);
    expect(adjacency).toContainEqual(['root', 'tolerance']);
    expect(adjacency).not.toContainEqual(['root', 'corner-only']);
    expect(adjacency).not.toContainEqual(['root', 'gap']);
    expect(adjacency).not.toContainEqual(['root', 'too-narrow']);
  });

  it('keeps wrap-boundary chunk adjacency unique after quantized face bucketing', () => {
    const generator = new ChunkGenerator(133742);
    const chunk = generator.generate({ x: 511, y: 511, z: 0 });
    const edgeKeys = new Set<string>();
    for (const [a, b] of chunk.adjacency) {
      expect(a).not.toBe(b);
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      expect(edgeKeys.has(key)).toBe(false);
      edgeKeys.add(key);
    }
  });



  it('keeps spawn terrain and mines sparse but reaches normal density by two hundred meters', () => {
    const generator = new ChunkGenerator(133742);
    const spawn = generator.generate(spawnChunkCoord());
    const twoHundredMeters = generator.generate(spawnChunkOffset(0, -4, 0));
    expect(surfaceSpawnDensityScale(GAME_CONFIG.world.spawn.y)).toBe(0);
    expect(surfaceSpawnDensityScale(GAME_CONFIG.world.spawn.y - 200)).toBe(1);
    expect(spawn.obstacles.length).toBeLessThanOrEqual(2);
    expect(spawn.mines.length).toBe(0);
    expect(twoHundredMeters.obstacles.length).toBeGreaterThan(spawn.obstacles.length + 20);
  });

  it('raises world danger and obstacle density with depth', () => {
    const generator = new ChunkGenerator(133742);
    const shallow = generator.generate(spawnChunkCoord());
    const aboveSpawn = generator.generate(spawnChunkOffset(0, 1, 0));
    const deep = generator.generate(spawnChunkOffset(0, -10, 0));

    expect(worldDangerLevel(GAME_CONFIG.world.spawn.y)).toBe(0);
    expect(depthBelowSurface(GAME_CONFIG.world.spawn.y)).toBe(0);
    expect(depthBelowSurface(GAME_CONFIG.world.spawn.y - 1)).toBe(1);
    expect(worldDangerLevel(GAME_CONFIG.world.spawn.y - 1)).toBeCloseTo(1 / GAME_CONFIG.world.depthDifficultyRamp);
    expect(aboveSpawn.cells.some((cell) => cell.kind === 'free')).toBe(true);
    expect(worldDangerLevel(deep.bounds.max.y)).toBeGreaterThan(worldDangerLevel(shallow.bounds.max.y));
    expect(bandForDangerLevel(worldDangerLevel(deep.bounds.max.y)).label).toBe('PRESSURE TRENCH');
    const deepNonCave = generator.generate(spawnChunkOffset(0, -10, 0));
    if (deepNonCave.obstacles.length > 0) {
      expect(deepNonCave.obstacles.length).toBeGreaterThanOrEqual(shallow.obstacles.length);
    }
  });

  it('accelerates gradually and gains more speed at depth', () => {
    const player = createInitialPlayerState();
    expect(player.hp).toBe(100);
    const initialSpeed = player.velocity.length();

    updatePlayer(player, 0.1);
    expect(player.velocity.length()).toBeGreaterThan(initialSpeed);
    expect(player.velocity.length()).toBeLessThan(GAME_CONFIG.ship.maxSpeed);

    const shallowSpeed = player.velocity.length();
    player.position.y = GAME_CONFIG.world.spawn.y - GAME_CONFIG.world.depthDifficultyRamp;
    updatePlayer(player, 0.2);
    expect(player.velocity.length()).toBeGreaterThan(shallowSpeed);
  });

  it('tracks the steering target under the current responsiveness tuning', () => {
    const player = createInitialPlayerState();

    applyKeyboardSteering(
      player,
      testInput({ right: -1 }),
      0.2,
    );
    const targetAfterInput = player.targetThrustForward.clone();
    const thrustBeforeUpdate = player.thrustForward.clone();

    updatePlayer(player, 0.1);
    const angleToTarget = player.thrustForward.angleTo(targetAfterInput);
    expect(player.thrustForward.x).toBeLessThan(0);
    expect(angleToTarget).toBeLessThan(thrustBeforeUpdate.angleTo(targetAfterInput));
    expect(angleToTarget).toBeLessThan(0.001);
  });

  it('maps A D to yaw and W S to pitch', () => {
    const player = createInitialPlayerState();

    applyKeyboardSteering(
      player,
      testInput({ right: -1 }),
      0.2,
    );
    expect(player.targetThrustForward.x).toBeLessThan(0);

    applyKeyboardSteering(
      player,
      testInput({ forward: 1 }),
      0.2,
    );
    expect(player.targetThrustForward.y).toBeGreaterThan(0);

    applyKeyboardSteering(
      player,
      testInput({ forward: -1, right: 1 }),
      0.2,
    );
    expect(player.targetThrustForward.x).toBeGreaterThan(-0.2);
    expect(player.targetThrustForward.y).toBeLessThan(0.2);
  });

  it('adjusts acceleration, drag, and turn speed at runtime', () => {
    applyRuntimeTuning(testInput({ accelerationAdjust: 2, dragAdjust: 1, turnAdjust: -2 }));
    const tuning = getRuntimeFlightTuning();
    expect(tuning.baseAcceleration).toBeCloseTo(GAME_CONFIG.ship.baseAcceleration + 1);
    expect(tuning.baseDrag).toBeCloseTo(GAME_CONFIG.ship.baseDrag + 0.02);
    expect(tuning.turnInputSpeed).toBeCloseTo(GAME_CONFIG.camera.keyboardYawSpeed - 0.2);
  });





  it('starts with modest forward speed and slowly auto-levels the local up vector', () => {
    const player = createInitialPlayerState();
    expect(player.velocity.length()).toBeGreaterThan(GAME_CONFIG.ship.maxSpeed * 0.12);
    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.5);
    player.speed = player.velocity.length();
    player.forward.set(0, 0, 1);
    player.thrustForward.set(0, 0, 1);
    player.targetThrustForward.set(0, 0, 1);
    player.up.set(1, 0, 0);
    for (let i = 0; i < 360; i += 1) {
      updatePlayer(player, 1 / 60);
    }
    expect(player.up.dot(new Vector3(0, 1, 0))).toBeGreaterThan(0.88);
  });

  it('does not rotate steering target without speed', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, 0);
    player.speed = 0;
    player.targetThrustForward.set(0, 0, 1);
    const before = player.targetThrustForward.clone();
    applyKeyboardSteering(player, testInput({ right: 1, forward: 1 }), 1);
    expect(player.targetThrustForward.distanceTo(before)).toBeLessThan(0.000001);
  });

  it('reduces joystick turn authority by roughly three times at flight speed', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed);
    player.speed = player.velocity.length();
    player.targetThrustForward.set(0, 0, 1);
    const turnSpeed = getRuntimeFlightTuning().turnInputSpeed;
    applyKeyboardSteering(player, testInput({ right: 1 }), 1);
    const angle = new Vector3(0, 0, 1).angleTo(player.targetThrustForward);
    expect(angle).toBeCloseTo(turnSpeed / 3, 2);
  });

  it('ship visual direction reacts to steering intent before velocity catches up', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.65);
    player.speed = player.velocity.length();
    player.forward.set(0, 0, 1);
    player.thrustForward.set(0, 0, 1);
    player.targetThrustForward.set(0.45, 0, 1).normalize();
    const velocityBefore = player.velocity.clone().normalize();

    updatePlayer(player, 0.016);
    const velocityAfter = player.velocity.clone().normalize();
    expect(player.forward.angleTo(player.targetThrustForward)).toBeLessThan(velocityAfter.angleTo(player.targetThrustForward));
    expect(player.forward.x).toBeGreaterThan(0.08);
    expect(velocityBefore.angleTo(velocityAfter)).toBeLessThan(0.05);
  });

  it('sharp turns at high speed trigger stall and reduce speed', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.95);
    player.speed = player.velocity.length();
    player.forward.set(0, 0, 1);
    player.thrustForward.set(1, 0, 0).normalize();
    player.targetThrustForward.copy(player.thrustForward);
    const speedBefore = player.velocity.length();

    updatePlayer(player, 0.25);
    expect(player.stallAmount).toBeGreaterThan(0.7);
    expect(player.velocity.length()).toBeLessThan(speedBefore);
  });





  it('dives can exceed cruise speed while spending glide energy', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.45);
    player.speed = player.velocity.length();
    player.thrustForward.set(0, -0.92, 0.38).normalize();
    player.targetThrustForward.copy(player.thrustForward);
    const startSpeed = player.velocity.length();
    for (let i = 0; i < 180; i += 1) {
      updatePlayer(player, 1 / 60);
    }
    expect(player.velocity.length()).toBeGreaterThan(startSpeed * 1.9);
    expect(player.velocity.length()).toBeGreaterThan(GAME_CONFIG.ship.maxSpeed);
    expect(player.glideEnergy).toBeLessThan(1);
  });

  it('enters a spin when high angle of attack is held at low speed', () => {
    const player = createInitialPlayerState();
    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.12);
    player.speed = player.velocity.length();
    player.thrustForward.set(1, 0, 0);
    player.targetThrustForward.copy(player.thrustForward);
    for (let i = 0; i < 120; i += 1) {
      updatePlayer(player, 1 / 60);
    }
    expect(player.spinAmount).toBeGreaterThan(0.3);
    expect(player.velocity.y).toBeLessThan(-1);
  });

  it('dive turns gain downward speed while climb turns bleed speed', () => {
    const dive = createInitialPlayerState();
    dive.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.45);
    dive.speed = dive.velocity.length();
    dive.thrustForward.set(0, -0.72, 0.72).normalize();
    dive.targetThrustForward.copy(dive.thrustForward);
    const diveSpeedBefore = dive.velocity.length();
    const diveZBefore = dive.velocity.z;
    updatePlayer(dive, 0.25);
    expect(dive.velocity.y).toBeLessThan(-0.5);
    expect(dive.velocity.z).toBeGreaterThan(diveZBefore);
    expect(dive.velocity.length()).toBeGreaterThan(diveSpeedBefore);

    const climb = createInitialPlayerState();
    climb.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.45);
    climb.speed = climb.velocity.length();
    climb.thrustForward.set(0, 1, 0);
    climb.targetThrustForward.copy(climb.thrustForward);
    const climbSpeedBefore = climb.velocity.length();
    updatePlayer(climb, 0.25);
    expect(climb.velocity.length()).toBeLessThan(climbSpeedBefore);
  });

  it('prioritizes chunk generation in front of the ship', () => {
    const player = createInitialPlayerState();
    const ordered = prioritizedChunkCoords({ x: 0, y: 0, z: 0 }, 1, travelDirection(player));
    expect(ordered[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(ordered[1]).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('includes frustum-visible vertical chunks outside the old forward cone', () => {
    const current = { x: 0, y: 0, z: 0 };
    const lower = { x: 0, y: -2, z: 0 };
    const snapshot = {
      position: new Vector3(32, 96, 32),
      lookAt: new Vector3(32, -128, 32),
      up: new Vector3(0, 0, 1),
      fov: 88,
      aspect: 1,
      near: 0.1,
      far: 320,
    };
    const lowerBounds = { min: new Vector3(0, -128, 0), max: new Vector3(64, -64, 64) };
    expect(isChunkInsideViewFrustum(lowerBounds, snapshot)).toBe(true);
    expect(prioritizedChunkCoords(current, 2, new Vector3(0, 0, 1))).not.toContainEqual(lower);
    expect(prioritizedChunkCoords(current, 2, new Vector3(0, 0, 1), 0, snapshot)).toContainEqual(lower);
  });

  it('keeps fog visibility and preload radius aligned', () => {
    expect(fogVisibilityDistance()).toBeGreaterThanOrEqual(GAME_CONFIG.world.chunkSize);
    expect(fogChunkRenderRadius()).toBeGreaterThanOrEqual(1);
    expect(chunkGenerationRadius()).toBe(fogChunkRenderRadius() + GAME_CONFIG.world.preloadRadiusPadding);
  });

  it('reduces spawn budget by one after a low-fps sample window but never below one', () => {
    const budget = new SpawnBudgetController();
    const framesPerWindow = 10;
    const dt = GAME_CONFIG.world.spawnBudgetSampleSeconds / framesPerWindow;
    const lowFps = GAME_CONFIG.world.spawnBudgetFpsThreshold - 1;
    const expectedAfterFirstWindow = Math.max(
      GAME_CONFIG.world.spawnBudgetMin,
      GAME_CONFIG.world.spawnBudgetInitial - 1,
    );

    for (let index = 0; index < framesPerWindow; index += 1) {
      budget.recordFrame(dt, lowFps);
    }
    expect(budget.getBudget()).toBe(expectedAfterFirstWindow);

    const extraMinutes = Math.max(0, expectedAfterFirstWindow - GAME_CONFIG.world.spawnBudgetMin);
    for (let index = 0; index < extraMinutes * framesPerWindow; index += 1) {
      budget.recordFrame(dt, lowFps);
    }
    expect(budget.getBudget()).toBe(GAME_CONFIG.world.spawnBudgetMin);
  });

  it('generates deterministic mines for simulation chunks', () => {
    const generator = new ChunkGenerator(133742);
    const first = generator.generate({ x: 0, y: 0, z: 0 });
    const second = generator.generate({ x: 0, y: 0, z: 0 });
    expect(first.mines.map((mine) => mine.id)).toEqual(second.mines.map((mine) => mine.id));
    expect(first.mines.every((mine) => mine.state === 'idle')).toBe(true);
  });

  it('does not place mines inside obstacle terrain cells', () => {
    const generator = new ChunkGenerator(133742);
    let chunk = generator.generate(spawnChunkOffset(0, -9, 0));
    if (chunk.mines.length === 0) {
      for (let x = -1; x <= 1 && chunk.mines.length === 0; x += 1) {
        for (let y = -12; y <= -9 && chunk.mines.length === 0; y += 1) {
          for (let z = -1; z <= 1 && chunk.mines.length === 0; z += 1) {
            chunk = generator.generate(spawnChunkOffset(x, y, z));
          }
        }
      }
    }
    expect(chunk.mines.length).toBeGreaterThan(0);
    for (const mine of chunk.mines) {
      const cell = chunk.cells.find((candidate) => candidate.id === mine.anchorCellId);
      expect(cell?.kind).not.toBe('obstacle');
    }
  });

  it('transitions deep mines through the active homing states', () => {
    const generator = new ChunkGenerator(133742);
    let chunk = generator.generate(spawnChunkOffset(0, -9, 0));

    if (chunk.mines.length === 0) {
      for (let x = -1; x <= 1 && chunk.mines.length === 0; x += 1) {
        for (let y = -12; y <= -9 && chunk.mines.length === 0; y += 1) {
          for (let z = -1; z <= 1 && chunk.mines.length === 0; z += 1) {
            chunk = generator.generate(spawnChunkOffset(x, y, z));
          }
        }
      }
    }

    expect(chunk.mines.length).toBeGreaterThan(0);

    const mine = chunk.mines[0];
    const player = createInitialPlayerState();

    player.position.copy(mine.position).add(new Vector3(0, 0, -(GAME_CONFIG.mines.rocketToLaunchedDistance + 16)));
    updateMinesInChunk(chunk, player, 0.1);
    expect(mine.state).toBe('rocket');
    expect(mine.targetPosition).not.toBeNull();

    player.position.copy(mine.position).add(new Vector3(0, 0, -GAME_CONFIG.mines.rocketToLaunchedDistance * 0.5));
    updateMinesInChunk(chunk, player, 0.1);
    expect(mine.state).toBe('launched');
  });

  it('telegraphs mine launch before firing', () => {
    const generator = new ChunkGenerator(133742);
    let chunk = generator.generate(spawnChunkCoord());

    if (chunk.mines.length === 0) {
      for (let x = -1; x <= 1 && chunk.mines.length === 0; x += 1) {
        for (let y = -1; y <= 1 && chunk.mines.length === 0; y += 1) {
          for (let z = -1; z <= 1 && chunk.mines.length === 0; z += 1) {
            chunk = generator.generate(spawnChunkOffset(x, y, z));
          }
        }
      }
    }

    expect(chunk.mines.length).toBeGreaterThan(0);

    const mine = chunk.mines[0];
    const player = createInitialPlayerState();
    player.position.copy(mine.position).add(new Vector3(0, 0, mine.triggerRadius * 0.5));
    player.velocity.set(0, 0, 6);

    updateMinesInChunk(chunk, player, 0.1);
    expect(mine.state).toBe('targeting');
    expect(mine.telegraphTimer).toBeCloseTo(GAME_CONFIG.mines.telegraphDuration);
    expect(mine.targetPosition).not.toBeNull();
    expect(mine.velocity.length()).toBe(0);

    const telegraphBeforePause = mine.telegraphTimer;
    updateMinesInChunk(chunk, player, 0);
    expect(mine.state).toBe('targeting');
    expect(mine.telegraphTimer).toBeCloseTo(telegraphBeforePause);
    expect(mine.velocity.length()).toBe(0);

    updateMinesInChunk(chunk, player, GAME_CONFIG.mines.telegraphDuration);
    expect(mine.state).toBe('launched');
    expect(mine.targetPosition).toBeNull();
    expect(mine.telegraphTimer).toBe(0);
  });

  it('detects and resolves fast ship collision against a box around distance 45', () => {
    const obstacle: Obstacle = {
      id: 'wall',
      type: 'box',
      motion: 'static',
      bounds: { min: new Vector3(-5, -5, 40), max: new Vector3(5, 5, 50) },
      position: new Vector3(0, 0, 45),
      basePosition: new Vector3(0, 0, 45),
      size: new Vector3(10, 10, 10),
      damage: 1,
      cellId: 'cell',
      axis: new Vector3(0, 1, 0),
      angularSpeed: 0,
      driftAmplitude: 0,
      phase: 0,
    };

    const player = createInitialPlayerState();
    player.previousPosition.set(0, 0, 30);
    player.position.set(0, 0, 52);
    player.velocity.set(0, 0, 22);

    expect(sweptSphereHitsObstacle(player.previousPosition, player.position, player.radius, obstacle)).toBe(true);

    resolvePlayerObstacleCollision(player, obstacle);
    expect(player.position.z).toBeLessThan(40);
    expect(player.velocity.z).toBeLessThan(0);
    expect(player.velocity.length()).toBeGreaterThan(6);
    expect(player.forward.angleTo(player.velocity.clone().normalize())).toBeLessThan(0.001);
  });

  it('survives five surface hits and gets knocked back underwater', () => {
    const player = createInitialPlayerState();
    player.position.set(0, GAME_CONFIG.world.spawn.y + 2, 0);
    player.previousPosition.set(0, GAME_CONFIG.world.spawn.y - 0.5, 0);
    player.velocity.set(3, 9, 1);

    for (let hit = 1; hit <= 5; hit += 1) {
      resolvePlayerSurfaceCollision(player, GAME_CONFIG.world.spawn.y);
      applyDamage(player, GAME_CONFIG.collision.surfaceDamage);

      expect(player.position.y).toBeLessThan(GAME_CONFIG.world.spawn.y);

      if (hit < 5) {
        expect(player.alive).toBe(true);
        expect(player.velocity.y).toBeLessThan(0);
        expect(player.forward.angleTo(player.velocity.clone().normalize())).toBeLessThan(0.001);
        expect(player.hp).toBe(GAME_CONFIG.ship.hp - GAME_CONFIG.collision.surfaceDamage * hit);
        player.invulnerabilityTimer = 0;
        player.position.y = GAME_CONFIG.world.spawn.y + 1.5;
        player.previousPosition.y = GAME_CONFIG.world.spawn.y - 0.25;
        player.velocity.set(2, 8, -1);
      } else {
        expect(player.hp).toBe(0);
        expect(player.alive).toBe(false);
        expect(player.velocity.length()).toBe(0);
      }
    }
  });
});
