import { Vector3 } from 'three';
import { GAME_CONFIG } from '../config';
import type { InputState, PlayerState } from '../types';
import { getRuntimeFlightTuning } from './runtimeTuning';
import { slerpVector } from './flightMath';

const FALLBACK_RIGHT = new Vector3(1, 0, 0);

export function applyKeyboardSteering(player: PlayerState, input: InputState, dt: number): void {
  const tuning = getRuntimeFlightTuning();
  const yawDelta = input.right * tuning.turnInputSpeed * dt;
  const pitchDelta = input.forward * tuning.turnInputSpeed * dt * 0.8;

  if (Math.abs(yawDelta) > 0.0001 || Math.abs(pitchDelta) > 0.0001) {
    if (player.up.lengthSq() <= 0.0001) {
      player.up.set(0, 1, 0);
    }
    player.up.normalize();
    const right = new Vector3().crossVectors(player.up, player.targetThrustForward).normalize();
    const yawAxis = player.up.clone();
    const pitchAxis = right.lengthSq() > 0.0001 ? right : FALLBACK_RIGHT;
    player.targetThrustForward.applyAxisAngle(yawAxis, yawDelta).normalize();
    const right2 = new Vector3().crossVectors(player.up, player.targetThrustForward).normalize();
    const pitchAxis2 = right2.lengthSq() > 0.0001 ? right2 : pitchAxis;
    player.targetThrustForward.applyAxisAngle(pitchAxis2, -pitchDelta).normalize();
    player.up.applyAxisAngle(pitchAxis2, -pitchDelta);
    player.up.addScaledVector(player.targetThrustForward, -player.up.dot(player.targetThrustForward)).normalize();
  } else {
    // No input — dampen the steering target back toward the actual thrust direction.
    // This prevents the ship from spinning freely after a turn is released.
    const dragBlend = 1 - Math.exp(-GAME_CONFIG.ship.steeringAngularDrag * dt);
    slerpVector(player.targetThrustForward, player.thrustForward, dragBlend);
  }
}
