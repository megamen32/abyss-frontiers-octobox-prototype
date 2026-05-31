import { describe, expect, it } from 'vitest';
import { BoidsBudgetGovernor } from '../src/game/simulation/boidsBudgetGovernor';
import type { BoidsDebugStats } from '../src/boids/BoidsTypes';

function stats(overrides: Partial<BoidsDebugStats> = {}): BoidsDebugStats {
  return {
    boidCount: 1000,
    activeBoidCount: 1000,
    gpuMode: false,
    activeCells: 8,
    gridOverflow: 0,
    avgBoidsPerCell: 125,
    simulationMs: 14,
    renderMs: 4,
    neighborSearchMs: 0,
    steeringMs: 0,
    avoidanceMs: 0,
    integrationMs: 0,
    mineUpdateMs: 0,
    spawnCount: 0,
    despawnCount: 0,
    avgNeighbors: 0,
    neighborResultAllocations: 0,
    heavyUpdates: 0,
    cheapUpdates: 0,
    boidsFullCount: 0,
    boidsClusterCount: 0,
    boidsPooledCount: 0,
    boidsCulledCount: 0,
    activeClusterCount: 0,
    clusterSplits: 0,
    clusterMerges: 0,
    boidsSkippedFrames: 0,
    boidsEffectiveUpdateHz: 0,
    boidsCollisionQueries: 0,
    boidsShaderLodCounts: { near: 0, cluster: 0, hidden: 0 },
    ...overrides,
  };
}

describe('BoidsBudgetGovernor', () => {
  it('reduces only after a low-fps boids-heavy sample window', () => {
    const governor = new BoidsBudgetGovernor(1);
    expect(governor.sample(0.5, 22, stats(), 1000)).toBe(false);
    expect(governor.sample(0.5, 22, stats(), 1000)).toBe(true);
  });

  it('does not blame boids for low fps when boids cost is small', () => {
    const governor = new BoidsBudgetGovernor(1);
    expect(governor.sample(0.5, 20, stats({ simulationMs: 2, renderMs: 1 }), 1000)).toBe(false);
    expect(governor.sample(0.5, 20, stats({ simulationMs: 2, renderMs: 1 }), 1000)).toBe(false);
  });
});
