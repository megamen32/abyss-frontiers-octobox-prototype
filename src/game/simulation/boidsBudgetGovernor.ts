import type { BoidsDebugStats } from '../../boids/BoidsTypes';

const LOW_FPS_THRESHOLD = 24;
const MIN_ACTIVE_BOIDS_FOR_REDUCTION = 300;
const REDUCTION_COOLDOWN_SECONDS = 30;

export class BoidsBudgetGovernor {
  private elapsed = 0;
  private frames = 0;
  private fpsTotal = 0;
  private frameMsTotal = 0;
  private boidsMsTotal = 0;
  private activeBoidsTotal = 0;
  private cooldown = 0;

  constructor(private readonly sampleSeconds = 8) {}

  sample(dt: number, fps: number, stats: BoidsDebugStats, currentMaxBoids: number): boolean {
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.elapsed += dt;
    this.frames += 1;
    this.fpsTotal += fps;
    this.frameMsTotal += 1000 / Math.max(fps, 0.001);
    this.boidsMsTotal += stats.simulationMs + stats.renderMs;
    this.activeBoidsTotal += stats.activeBoidCount;
    if (this.elapsed < this.sampleSeconds) {
      return false;
    }

    const frames = Math.max(1, this.frames);
    const avgFps = this.fpsTotal / frames;
    const avgFrameMs = this.frameMsTotal / frames;
    const avgBoidsMs = this.boidsMsTotal / frames;
    const avgActiveBoids = this.activeBoidsTotal / frames;
    this.resetWindow();

    if (this.cooldown > 0 || currentMaxBoids <= MIN_ACTIVE_BOIDS_FOR_REDUCTION) {
      return false;
    }
    if (avgFps >= LOW_FPS_THRESHOLD || avgActiveBoids < MIN_ACTIVE_BOIDS_FOR_REDUCTION) {
      return false;
    }
    const boidsDominant = avgBoidsMs >= 10 || avgBoidsMs >= avgFrameMs * 0.35;
    if (!boidsDominant) {
      return false;
    }
    this.cooldown = REDUCTION_COOLDOWN_SECONDS;
    return true;
  }

  private resetWindow(): void {
    this.elapsed = 0;
    this.frames = 0;
    this.fpsTotal = 0;
    this.frameMsTotal = 0;
    this.boidsMsTotal = 0;
    this.activeBoidsTotal = 0;
  }
}
