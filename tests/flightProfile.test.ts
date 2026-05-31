import { Vector3, MathUtils } from 'three';
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/game/config';
import { applyKeyboardSteering } from '../src/game/simulation/steering';
import { createInitialPlayerState, updatePlayer } from '../src/game/simulation/player';
import type { InputState, PlayerState } from '../src/game/types';

function input(overrides: Partial<InputState> = {}): InputState {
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

function setDirection(player: PlayerState, direction: Vector3): void {
  const dir = direction.clone().normalize();
  player.targetThrustForward.copy(dir);
  player.thrustForward.copy(dir);
  player.forward.copy(dir);
  player.up.set(0, 1, 0).addScaledVector(dir, -dir.y);
  if (player.up.lengthSq() < 0.001) player.up.set(1, 0, 0);
  player.up.normalize();
}

interface Sample {
  phase: string;
  t: number;
  pos: string;
  speed: number;
  velY: number;
  accelSpeed: number;
  accelY: number;
  aoaDeg: number;
  stall: number;
  upDotWorld: number;
  dragProxy: number;
  glideEnergy: number;
  spin: number;
}

function sample(phase: string, t: number, player: PlayerState, prevVelocity: Vector3, dt: number): Sample {
  const speed = player.velocity.length();
  const prevSpeed = prevVelocity.length();
  const accelSpeed = (speed - prevSpeed) / dt;
  const accelY = (player.velocity.y - prevVelocity.y) / dt;
  const velocityDir = speed > 0.001 ? player.velocity.clone().normalize() : player.thrustForward.clone();
  const aoaDeg = MathUtils.radToDeg(velocityDir.angleTo(player.thrustForward));
  return {
    phase,
    t: Number(t.toFixed(2)),
    pos: `${player.position.x.toFixed(1)},${player.position.y.toFixed(1)},${player.position.z.toFixed(1)}`,
    speed: Number(speed.toFixed(3)),
    velY: Number(player.velocity.y.toFixed(3)),
    accelSpeed: Number(accelSpeed.toFixed(3)),
    accelY: Number(accelY.toFixed(3)),
    aoaDeg: Number(aoaDeg.toFixed(1)),
    stall: Number(player.stallAmount.toFixed(3)),
    upDotWorld: Number(player.up.dot(new Vector3(0, 1, 0)).toFixed(3)),
    dragProxy: Number(Math.max(0, -accelSpeed).toFixed(3)),
    glideEnergy: Number(player.glideEnergy.toFixed(3)),
    spin: Number(player.spinAmount.toFixed(3)),
  };
}

function runPhase(
  player: PlayerState,
  phase: string,
  seconds: number,
  stepInput: (elapsed: number) => InputState,
  rows: Sample[],
): void {
  const dt = 1 / 60;
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) {
    const elapsed = i * dt;
    const prevVelocity = player.velocity.clone();
    applyKeyboardSteering(player, stepInput(elapsed), dt);
    updatePlayer(player, dt);
    if (i === 0 || i === steps - 1 || i % 60 === 0) {
      rows.push(sample(phase, elapsed, player, prevVelocity, dt));
    }
  }
}

describe('ship flight profile diagnostics', () => {
  it('logs staged physics profile for dive, side turn, vertical dive and climb', () => {
    const player = createInitialPlayerState();
    const rows: Sample[] = [];
    const down15 = new Vector3(0, -Math.sin(MathUtils.degToRad(15)), Math.cos(MathUtils.degToRad(15)));
    setDirection(player, down15);
    player.velocity.copy(down15).multiplyScalar(GAME_CONFIG.ship.maxSpeed * 0.35);

    runPhase(player, '15deg-down straight', 3, () => input(), rows);
    const afterStraightSpeed = player.velocity.length();

    runPhase(player, 'side turn ramp', 5, (t) => input({ right: Math.min(1, t / 4) }), rows);
    const afterSideTurnSpeed = player.velocity.length();

    setDirection(player, new Vector3(0, -0.98, 0.2));
    runPhase(player, 'near-vertical dive', 3, () => input(), rows);
    const afterDiveSpeed = player.velocity.length();
    const afterDiveVelY = player.velocity.y;
    const energyAfterFirstDive = player.glideEnergy;

    setDirection(player, new Vector3(0, 0.98, 0.2));
    runPhase(player, 'near-vertical climb', 3, () => input(), rows);
    const afterClimbSpeed = player.velocity.length();

    setDirection(player, new Vector3(0, -0.98, 0.2));
    runPhase(player, 'second dive after energy loss', 2, () => input(), rows);
    const afterSecondDiveSpeed = player.velocity.length();
    const energyAfterSecondDive = player.glideEnergy;

    player.velocity.set(0, 0, GAME_CONFIG.ship.maxSpeed * 0.12);
    setDirection(player, new Vector3(1, 0, 0));
    runPhase(player, 'low-speed high-AoA spin', 2, () => input(), rows);
    const spinAfterStall = player.spinAmount;

    console.log('\nFLIGHT_PROFILE_ROWS');
    console.table(rows);
    console.log('FLIGHT_PROFILE_SUMMARY', JSON.stringify({
      afterStraightSpeed: Number(afterStraightSpeed.toFixed(3)),
      afterSideTurnSpeed: Number(afterSideTurnSpeed.toFixed(3)),
      afterDiveSpeed: Number(afterDiveSpeed.toFixed(3)),
      afterDiveVelY: Number(afterDiveVelY.toFixed(3)),
      afterClimbSpeed: Number(afterClimbSpeed.toFixed(3)),
      afterSecondDiveSpeed: Number(afterSecondDiveSpeed.toFixed(3)),
      energyAfterFirstDive: Number(energyAfterFirstDive.toFixed(3)),
      energyAfterSecondDive: Number(energyAfterSecondDive.toFixed(3)),
      spinAfterStall: Number(spinAfterStall.toFixed(3)),
      finalPosition: player.position.toArray().map((v) => Number(v.toFixed(2))),
      finalUpDotWorld: Number(player.up.dot(new Vector3(0, 1, 0)).toFixed(3)),
    }));

    expect(createInitialPlayerState().velocity.length()).toBeGreaterThan(GAME_CONFIG.ship.maxSpeed * 0.12);
    expect(afterSideTurnSpeed).toBeLessThan(afterStraightSpeed + 2.5);
    expect(afterDiveSpeed).toBeGreaterThan(afterStraightSpeed * 1.35);
    expect(afterDiveSpeed).toBeGreaterThan(afterSideTurnSpeed * 1.6);
    expect(afterDiveVelY).toBeLessThan(-1);
    expect(afterClimbSpeed).toBeLessThan(afterDiveSpeed * 0.72);
    expect(energyAfterSecondDive).toBeLessThan(energyAfterFirstDive);
    expect(spinAfterStall).toBeGreaterThan(0.3);
    expect(player.up.dot(new Vector3(0, 1, 0))).toBeGreaterThan(-0.3);
  });
});
