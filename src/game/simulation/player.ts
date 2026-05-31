import { MathUtils, Vector3 } from 'three';
import { GAME_CONFIG } from '../config';
import type { PlayerState } from '../types';
import { depthBelowSurface, depthProgress } from '../utils/depth';
import { wrapPositionInPlace, WORLD_SIZE } from '../utils/worldTopology';
import { angleBetweenVectors, clampLength, smoothstep, slerpVector } from './flightMath';
import { getRuntimeFlightTuning } from './runtimeTuning';

const SOFT_TURN_ANGLE = MathUtils.degToRad(GAME_CONFIG.ship.softTurnAngleDeg);
const STALL_ANGLE = MathUtils.degToRad(GAME_CONFIG.ship.stallAngleDeg);
const DIVE_TURN_BOOST = 92;
const GLIDE_GRAVITY_ACCEL = 13.0;
const DIVE_SPEED_CAP_MULTIPLIER = 2.05;
const DIVE_ENERGY_DRAIN = 0.028;
const CLIMB_GRAVITY_LOSS = 10.5;
const SPIN_ENTRY_SPEED_RATIO = 0.42;
const SPIN_ENTRY_STALL = 0.35;
const SPIN_BUILD_RATE = 24.0;
const SPIN_RECOVERY_RATE = 0.55;
const SPIN_SINK_ACCEL = 9.0;
const SPIN_ROLL_RATE = 8.0;
const CRUISE_ACCEL_SCALE = 0.55;
const INITIAL_SPEED_FRACTION = 0.35;
const WORLD_UP = new Vector3(0, 1, 0);
const AUTO_LEVEL_RATE = 0.85;

export function createInitialPlayerState(): PlayerState {
  const spawnDir = new Vector3(0, 0, 1);
  const spawnSpeed = GAME_CONFIG.ship.maxSpeed * INITIAL_SPEED_FRACTION;
  return {
    position: new Vector3(GAME_CONFIG.world.spawn.x, GAME_CONFIG.world.spawn.y, GAME_CONFIG.world.spawn.z),
    previousPosition: new Vector3(GAME_CONFIG.world.spawn.x, GAME_CONFIG.world.spawn.y, GAME_CONFIG.world.spawn.z),
    velocity: spawnDir.clone().multiplyScalar(spawnSpeed),
    forward: spawnDir.clone(),
    thrustForward: spawnDir.clone(),
    targetThrustForward: spawnDir.clone(),
    up: new Vector3(0, 1, 0),
    speed: spawnSpeed,
    stallAmount: 0,
    glideEnergy: 1,
    spinAmount: 0,
    radius: GAME_CONFIG.ship.radius,
    hp: GAME_CONFIG.ship.hp,
    loot: 0,
    alive: true,
    invulnerabilityTimer: 0,
  };
}

export function updatePlayer(player: PlayerState, dt: number): void {
  player.previousPosition.copy(player.position);

  if (!player.alive) {
    player.velocity.multiplyScalar(Math.max(0, 1 - GAME_CONFIG.ship.baseDrag * 2.5 * dt));
    player.position.addScaledVector(player.velocity, dt);
    wrapPlayerPosition(player);
    player.speed = player.velocity.length();
    return;
  }

  const steeringBlend = 1 - Math.exp(-GAME_CONFIG.ship.steeringResponsiveness * dt);
  slerpVector(player.thrustForward, player.targetThrustForward, steeringBlend);
  orthonormalizeShipBasis(player);

  const tuning = getRuntimeFlightTuning();
  const baseAcceleration = accelerationAtDepth(player.position.y, tuning.baseAcceleration);
  const velocityDir = travelDirection(player);
  const turnAngle = angleBetweenVectors(velocityDir, player.thrustForward);
  const turnRatio = MathUtils.clamp(turnAngle / STALL_ANGLE, 0, 1);
  player.stallAmount = smoothstep(SOFT_TURN_ANGLE, STALL_ANGLE, turnAngle);

  const speed = player.velocity.length();
  const speedRatio = MathUtils.clamp(speed / GAME_CONFIG.ship.maxSpeed, 0, 1);
  const recoveryFromTurn = smoothstep(MathUtils.degToRad(18), STALL_ANGLE, turnAngle);
  const cruiseAcceleration = baseAcceleration * CRUISE_ACCEL_SCALE * MathUtils.lerp(1, 0.28, speedRatio);
  const thrustEfficiency = MathUtils.lerp(1, GAME_CONFIG.ship.thrustEfficiencyAtFullStall, player.stallAmount);
  const diveIntent = smoothstep(0.12, 0.85, -player.thrustForward.y);
  const climbIntent = smoothstep(0.08, 0.7, player.thrustForward.y);
  const sideSlipIntent = player.stallAmount * (1 - smoothstep(0.18, 0.82, Math.abs(player.thrustForward.y)));
  const diveCapMultiplier = MathUtils.lerp(1, DIVE_SPEED_CAP_MULTIPLIER, diveIntent * player.glideEnergy);
  const dynamicMaxSpeed = GAME_CONFIG.ship.maxSpeed * diveCapMultiplier;
  const dynamicSpeedRatio = MathUtils.clamp(speed / dynamicMaxSpeed, 0, 1);
  const diveAcceleration = DIVE_TURN_BOOST
    * recoveryFromTurn
    * diveIntent
    * player.glideEnergy
    * MathUtils.lerp(1, 0.12, dynamicSpeedRatio);
  const gravityAlongNose = GLIDE_GRAVITY_ACCEL * (-player.thrustForward.y);
  const climbLoss = CLIMB_GRAVITY_LOSS * climbIntent * MathUtils.lerp(0.45, 1.25, speedRatio);
  const speedLimitDrag = dynamicSpeedRatio > 0.82
    ? ((dynamicSpeedRatio - 0.82) / 0.18) ** 2 * GAME_CONFIG.ship.speedLimitExtraDrag
    : 0;
  updateSpin(player, speedRatio, dt);
  const totalDrag = tuning.baseDrag * 0.45
    + turnRatio * GAME_CONFIG.ship.turnDrag * 0.45
    + player.stallAmount * GAME_CONFIG.ship.stallDrag * 0.28
    + sideSlipIntent * GAME_CONFIG.ship.stallDrag * 0.85
    + climbIntent * GAME_CONFIG.ship.stallDrag * 0.55
    + player.spinAmount * GAME_CONFIG.ship.stallDrag * 1.4
    + speedLimitDrag;

  player.velocity.addScaledVector(
    player.thrustForward,
    (cruiseAcceleration * thrustEfficiency + diveAcceleration + gravityAlongNose - climbLoss) * dt,
  );
  if (player.spinAmount > 0.001) {
    player.velocity.y -= SPIN_SINK_ACCEL * player.spinAmount * dt;
  }
  player.velocity.multiplyScalar(Math.max(0, 1 - totalDrag * dt));
  clampLength(player.velocity, dynamicMaxSpeed);
  player.glideEnergy = MathUtils.clamp(
    player.glideEnergy - diveIntent * MathUtils.smoothstep(speedRatio, 0.55, 1) * DIVE_ENERGY_DRAIN * dt,
    0.68,
    1,
  );

  player.speed = player.velocity.length();
  const desiredForward = player.targetThrustForward.lengthSq() > 0.0001
    ? player.targetThrustForward.clone().normalize()
    : player.thrustForward.clone().normalize();
  const visualTurnRate = MathUtils.lerp(
    GAME_CONFIG.ship.visualForwardTurnRateMax,
    GAME_CONFIG.ship.visualForwardTurnRateMin,
    MathUtils.clamp(player.speed / GAME_CONFIG.ship.maxSpeed, 0, 1),
  );
  const forwardError = angleBetweenVectors(player.forward, desiredForward);
  const intentTurnBoost = smoothstep(MathUtils.degToRad(3), Math.PI * 0.5, forwardError);
  const visualBlend = 1 - Math.exp(-(visualTurnRate * 0.34 + intentTurnBoost * 8) * dt);
  slerpVector(player.forward, desiredForward, visualBlend);
  applySpinVisuals(player, dt);
  autoLevelUp(player, dt);

  player.position.addScaledVector(player.velocity, dt);
  wrapPlayerPosition(player);
  player.invulnerabilityTimer = Math.max(0, player.invulnerabilityTimer - dt);
}




function updateSpin(player: PlayerState, speedRatio: number, dt: number): void {
  const lowSpeed = 1 - smoothstep(SPIN_ENTRY_SPEED_RATIO * 0.65, SPIN_ENTRY_SPEED_RATIO, speedRatio);
  const highAoA = smoothstep(SPIN_ENTRY_STALL, 0.96, player.stallAmount);
  const entryTarget = MathUtils.clamp(lowSpeed * highAoA, 0, 1);
  const spinTarget = entryTarget > 0.05 || (player.spinAmount > 0.25 && player.stallAmount > SPIN_ENTRY_STALL * 0.5)
    ? Math.max(entryTarget, 0.92)
    : 0;
  const rate = spinTarget > player.spinAmount ? SPIN_BUILD_RATE : SPIN_RECOVERY_RATE;
  player.spinAmount += (spinTarget - player.spinAmount) * (1 - Math.exp(-rate * dt));
  player.spinAmount = MathUtils.clamp(player.spinAmount, 0, 1);
}

function applySpinVisuals(player: PlayerState, dt: number): void {
  if (player.spinAmount <= 0.001) return;
  const rollAxis = player.thrustForward.lengthSq() > 0.0001 ? player.thrustForward : player.forward;
  player.up.applyAxisAngle(rollAxis.clone().normalize(), SPIN_ROLL_RATE * player.spinAmount * dt);
  const downward = new Vector3(0, -1, 0).addScaledVector(player.thrustForward, -new Vector3(0, -1, 0).dot(player.thrustForward));
  if (downward.lengthSq() > 0.0001) {
    downward.normalize();
    slerpVector(player.targetThrustForward, downward, player.spinAmount * 0.025);
  }
}

function ensurePlayerUp(player: PlayerState): void {
  if (player.up.lengthSq() <= 0.0001) {
    player.up.set(0, 1, 0);
  }
  player.up.normalize();
}

function autoLevelUp(player: PlayerState, dt: number): void {
  ensurePlayerUp(player);
  const referenceForward = player.targetThrustForward.lengthSq() > 0.0001
    ? player.targetThrustForward
    : player.thrustForward;
  const desiredUp = WORLD_UP.clone().addScaledVector(referenceForward, -WORLD_UP.dot(referenceForward));
  if (desiredUp.lengthSq() <= 0.0001) {
    return;
  }
  desiredUp.normalize();
  const speedFactor = MathUtils.clamp(player.speed / (GAME_CONFIG.ship.maxSpeed * 0.35), 0, 1);
  const stallFactor = 1 - player.stallAmount * 0.55;
  const blend = 1 - Math.exp(-AUTO_LEVEL_RATE * speedFactor * stallFactor * dt);
  slerpVector(player.up, desiredUp, blend);
  player.up.addScaledVector(referenceForward, -player.up.dot(referenceForward)).normalize();
}

function wrapPlayerPosition(player: PlayerState): void {
  const beforeX = player.position.x;
  const beforeY = player.position.y;
  const beforeZ = player.position.z;
  wrapPositionInPlace(player.position);
  if (
    Math.abs(player.position.x - beforeX) > WORLD_SIZE * 0.5 ||
    Math.abs(player.position.y - beforeY) > WORLD_SIZE * 0.5 ||
    Math.abs(player.position.z - beforeZ) > WORLD_SIZE * 0.5
  ) {
    player.previousPosition.copy(player.position);
  }
}

export function applyDamage(player: PlayerState, damage: number): void {
  if (!player.alive || player.invulnerabilityTimer > 0) {
    return;
  }
  player.hp = Math.max(0, player.hp - damage);
  player.invulnerabilityTimer = GAME_CONFIG.ship.hitInvulnerabilityTime;
  if (player.hp <= 0) {
    player.alive = false;
    player.velocity.multiplyScalar(0);
  }
}

export function alignPlayerToDirection(player: PlayerState, direction: Vector3, blend = 1): void {
  if (direction.lengthSq() <= 0.0001) {
    return;
  }

  const clampedBlend = MathUtils.clamp(blend, 0, 1);
  const normalizedDirection = direction.clone().normalize();
  slerpVector(player.forward, normalizedDirection, clampedBlend);
  slerpVector(player.thrustForward, normalizedDirection, clampedBlend);
  slerpVector(player.targetThrustForward, normalizedDirection, clampedBlend);
  orthonormalizeShipBasis(player);
}

export function orientationFromLook(direction: Vector3): { yaw: number; pitch: number } {
  const planar = Math.sqrt(direction.x ** 2 + direction.z ** 2);
  return {
    yaw: Math.atan2(direction.x, direction.z),
    pitch: MathUtils.clamp(Math.atan2(direction.y, planar), -1.2, 1.2),
  };
}

export function travelDirection(player: PlayerState): Vector3 {
  if (player.velocity.lengthSq() > 0.0001) {
    return player.velocity.clone().normalize();
  }
  if (player.thrustForward.lengthSq() > 0.0001) {
    return player.thrustForward.clone().normalize();
  }
  return player.forward.clone().normalize();
}


function orthonormalizeShipBasis(player: PlayerState): void {
  if (player.targetThrustForward.lengthSq() <= 0.0001) {
    player.targetThrustForward.set(0, 0, 1);
  }
  player.targetThrustForward.normalize();
  if (player.thrustForward.lengthSq() <= 0.0001) {
    player.thrustForward.copy(player.targetThrustForward);
  }
  player.thrustForward.normalize();
  if (player.up.lengthSq() <= 0.0001) {
    player.up.set(0, 1, 0);
  }
  player.up.addScaledVector(player.targetThrustForward, -player.up.dot(player.targetThrustForward));
  if (player.up.lengthSq() <= 0.0001) {
    const fallback = Math.abs(player.targetThrustForward.y) < 0.92 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    player.up.copy(fallback).addScaledVector(player.targetThrustForward, -fallback.dot(player.targetThrustForward));
  }
  player.up.normalize();
}

function accelerationAtDepth(positionY: number, baseAcceleration: number): number {
  const depth = depthBelowSurface(positionY);
  const depthRatio = depthProgress(depth, GAME_CONFIG.world.depthDifficultyRamp);
  return baseAcceleration * MathUtils.lerp(1, 1 + GAME_CONFIG.ship.depthAccelerationScale, depthRatio);
}
