import { Vector3 } from 'three';
import { GAME_CONFIG } from '../config';
import type { ChunkData, InputState, PlayerState } from '../types';

const _desired = new Vector3();
const _toTarget = new Vector3();
const _avoid = new Vector3();
const _right = new Vector3();
const _future = new Vector3();
const _closestNow = new Vector3();
const _closestFuture = new Vector3();
export class AutopilotBot {
  private enabled = false;
  private currentWaypoint: Vector3 | null = null;
  private waypointAge = 0;

  toggle(): boolean {
    this.enabled = !this.enabled;
    if (!this.enabled) {
      this.currentWaypoint = null;
    }
    return this.enabled;
  }

  setEnabled(value: boolean): void {
    if (this.enabled === value) return;
    this.enabled = value;
    if (!this.enabled) {
      this.currentWaypoint = null;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getCurrentWaypoint(): Vector3 | null {
    return this.currentWaypoint?.clone() ?? null;
  }

  computeInput(
    player: PlayerState,
    activeChunks: Iterable<ChunkData>,
    dt: number,
  ): InputState | null {
    if (!this.enabled) return null;

    this.waypointAge += dt;
    const waypoint = this.pickWaypoint(player, activeChunks);
    if (!waypoint) {
      return { ...zeroInput() };
    }
    this.currentWaypoint = waypoint;

    _toTarget.copy(waypoint).sub(player.position);
    const dist = _toTarget.length();
    if (dist < 0.001) {
      return { ...zeroInput() };
    }
    _toTarget.divideScalar(dist);

    _avoid.set(0, 0, 0);
    this.avoidObstacles(player, activeChunks, _avoid);
    this.avoidMines(player, activeChunks, _avoid);

    const avoidStrength = _avoid.length();
    _desired.copy(_toTarget).addScaledVector(_avoid, avoidStrength > 0.1 ? 2.2 : 1.0);
    const surfaceDepth = GAME_CONFIG.world.spawn.y - player.position.y;
    const surfaceDescentBias = Math.max(0, Math.min(1, (GAME_CONFIG.world.chunkSize - surfaceDepth) / GAME_CONFIG.world.chunkSize));
    if (surfaceDescentBias > 0) {
      _desired.y = Math.min(_desired.y - surfaceDescentBias * 0.85, -surfaceDescentBias * 0.18);
    }
    _desired.normalize();

    const shipUp = player.up.lengthSq() > 0.0001 ? player.up.clone().normalize() : new Vector3(0, 1, 0);
    _right.crossVectors(shipUp, player.targetThrustForward).normalize();
    const localRight = Math.max(-1, Math.min(1, _desired.dot(_right) * 2.5));
    let localUp = Math.max(-1, Math.min(1, _desired.dot(shipUp) * 2.5));
    if (surfaceDescentBias > 0 && player.velocity.y > -0.5) {
      localUp = Math.min(localUp, -surfaceDescentBias * 0.35);
    }

    const speed = player.speed;
    const slow = speed < GAME_CONFIG.ship.maxSpeed * 0.4;
    const boost = !slow && dist > 8 && Math.abs(localRight) < 0.6 && Math.abs(localUp) < 0.6;

    return {
      forward: localUp,
      right: localRight,
      vertical: 0,
      boost,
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
    };
  }

  private pickWaypoint(player: PlayerState, chunks: Iterable<ChunkData>): Vector3 | null {
    if (this.currentWaypoint && this.waypointAge < 1.5) {
      return this.currentWaypoint;
    }
    this.waypointAge = 0;

    const vel = player.velocity;
    const velDir = vel.lengthSq() > 0.001 ? vel.clone().normalize() : player.forward.clone().normalize();
    let bestPortal: { center: Vector3; score: number } | null = null;

    for (const chunk of chunks) {
      if (chunk.isCaveChunk) continue;
      for (const portal of chunk.portals) {
        const portalCenter = portal.center;
        _toTarget.copy(portalCenter).sub(player.position);
        const dist = _toTarget.length();
        if (dist < 3) continue;
        _toTarget.divideScalar(dist);

        const alignment = _toTarget.dot(velDir);
        const descent = Math.max(0, player.position.y - portalCenter.y);
        const upwardPenalty = Math.max(0, portalCenter.y - player.position.y) * 0.05;
        const depthBias = descent * 0.02;
        const distancePenalty = dist > 40 ? (dist - 40) * 0.01 : 0;
        const score = alignment * 0.55 + depthBias - upwardPenalty - distancePenalty;

        if (!bestPortal || score > bestPortal.score) {
          bestPortal = { center: portalCenter, score };
        }
      }
    }

    if (!bestPortal) {
      const fallback = velDir.clone().multiplyScalar(30).add(player.position);
      fallback.y = player.position.y - GAME_CONFIG.world.chunkSize * 0.35;
      return fallback;
    }

    return bestPortal.center;
  }

  private avoidObstacles(player: PlayerState, chunks: Iterable<ChunkData>, out: Vector3): void {
    const avoidRadius = 34;
    const speed = player.velocity.length();
    _future.copy(player.position);
    if (speed > 0.01) {
      _future.addScaledVector(player.velocity, Math.min(2.4, Math.max(0.55, speed / Math.max(GAME_CONFIG.ship.maxSpeed, 1) * 2.0)));
    }
    for (const chunk of chunks) {
      for (const obs of chunk.obstacles) {
        closestPointOnObstacle(player.position, obs, _closestNow);
        closestPointOnObstacle(_future, obs, _closestFuture);
        const clearNow = player.position.distanceTo(_closestNow) - player.radius;
        const clearFuture = _future.distanceTo(_closestFuture) - player.radius;
        const clearance = Math.min(clearNow, clearFuture);
        if (clearance > avoidRadius) continue;
        _toTarget.copy(clearFuture < clearNow ? _future : player.position)
          .sub(clearFuture < clearNow ? _closestFuture : _closestNow);
        if (_toTarget.lengthSq() < 0.01) {
          _toTarget.copy(player.position).sub(obs.position);
        }
        const dist = Math.max(0.1, _toTarget.length());
        _toTarget.divideScalar(dist);
        const strength = ((avoidRadius - Math.max(0, clearance)) / avoidRadius) ** 2;
        out.addScaledVector(_toTarget, strength * (clearFuture < clearNow ? 12 : 6));
      }
    }
  }

  private avoidMines(player: PlayerState, chunks: Iterable<ChunkData>, out: Vector3): void {
    const avoidRadius = 30;
    for (const chunk of chunks) {
      for (const mine of chunk.mines) {
        if (mine.state === 'dead') continue;
        _toTarget.copy(player.position).sub(mine.position);
        const dist = _toTarget.length();
        if (dist > avoidRadius || dist < 0.1) continue;
        const urgency = mine.state === 'launched' || mine.state === 'rocket' ? 9 : 3;
        const strength = ((avoidRadius - dist) / avoidRadius) ** 2 * urgency;
        _toTarget.divideScalar(dist);
        out.addScaledVector(_toTarget, strength);
      }
    }
  }
}

function closestPointOnObstacle(point: Vector3, obstacle: ChunkData['obstacles'][number], out: Vector3): Vector3 {
  if (obstacle.type === 'sphere' && obstacle.radius) {
    out.copy(point).sub(obstacle.position);
    if (out.lengthSq() < 0.0001) {
      return out.copy(obstacle.position);
    }
    return out.setLength(obstacle.radius).add(obstacle.position);
  }
  const size = obstacle.size ?? new Vector3(1, 1, 1);
  const halfX = size.x * 0.5;
  const halfY = size.y * 0.5;
  const halfZ = size.z * 0.5;
  return out.set(
    Math.max(obstacle.position.x - halfX, Math.min(point.x, obstacle.position.x + halfX)),
    Math.max(obstacle.position.y - halfY, Math.min(point.y, obstacle.position.y + halfY)),
    Math.max(obstacle.position.z - halfZ, Math.min(point.z, obstacle.position.z + halfZ)),
  );
}

function zeroInput(): InputState {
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
  };
}
