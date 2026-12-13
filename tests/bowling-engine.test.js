import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BowlingEngine, computeBowlingScore } from '../server/bowling-engine.js';
import {
  BOWLING_FORMATS,
  BOWLING_LANE,
  BOWLING_PHASE,
  GAMES,
  CPU_NAMES,
  predictBowlingPath
} from '../shared/protocol.js';

function throwBall(engine, seat, { laneX, spin = 0, power = 0.8, aimAngle = 0 }) {
  engine.handleBowlAim(seat, { laneX, aimAngle, spin });
  assert.equal(engine.handleBowlThrow(seat, { power, spin }), true);
  advance(engine, 6);
}

function newMatch(humans, format = BOWLING_FORMATS.QUICK_3.id) {
  const events = [];
  const engine = new BowlingEngine({ format, onEvent: (e) => events.push(e) });
  humans.forEach((seat) => engine.setSeatPlayer(seat, { isHuman: true, clientId: `c${seat}`, name: `P${seat + 1}` }));
  engine.startMatch();
  return { engine, events };
}

function advance(engine, seconds, stepDt = 1 / 60) {
  const steps = Math.round(seconds / stepDt);
  for (let i = 0; i < steps; i++) {
    engine.tick(stepDt);
  }
}

describe('BowlingEngine scoring, physics, gutter detection, and AI', () => {
  it('computes authentic 10-pin bowling scores including spares, strikes, and 300 perfect game', () => {
    const perfect = computeBowlingScore(Array(12).fill(10), 10);
    assert.equal(perfect.total, 300);
    assert.equal(perfect.strikes, 12);
    assert.equal(perfect.spares, 0);

    const mixed = computeBowlingScore([10, 10, 10, 7, 3, 8, 1], 5);
    assert.equal(mixed.total, 104);
    assert.equal(mixed.strikes, 3);
    assert.equal(mixed.spares, 1);

    const sprint = computeBowlingScore([10, 10, 8, 2, 10], 3);
    assert.equal(sprint.total, 68);
    assert.equal(sprint.strikes, 3);
    assert.equal(sprint.spares, 1);
  });

  it('knocks down pins cleanly on a pocket throw and advances to next frame or roll', () => {
    const events = [];
    const engine = new BowlingEngine({
      format: BOWLING_FORMATS.QUICK_3.id,
      onEvent: (e) => events.push(e)
    });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
    engine.setSeatPlayer(1, { isHuman: true, clientId: 'p2', name: 'Bob' });
    engine.startMatch();

    assert.equal(engine.gameId, GAMES.BOWLING.id);
    assert.equal(engine.phase, BOWLING_PHASE.AIMING);
    assert.equal(engine._activeSeat(), 0);

    // Direct 1-3 pocket shot at high speed
    engine.handleBowlAim(0, { laneX: 0.08, aimAngle: 0, spin: 0 });
    assert.equal(engine.handleBowlThrow(0, { power: 0.95, spin: 0 }), true);
    assert.equal(engine.phase, BOWLING_PHASE.ROLLING);

    // Simulate ball roll + pin settle
    advance(engine, 4.0);

    const rollOver = events.find((e) => e.type === 'roll_over');
    assert.ok(rollOver, 'expected roll_over event after ball reaches pins');
    assert.ok(rollOver.knocked >= 7, `expected strong pocket hit (>=7 pins), got ${rollOver.knocked}`);
    assert.equal(engine.phase, BOWLING_PHASE.AIMING);
  });

  it('detects gutter balls without knocking down any pins', () => {
    const events = [];
    const engine = new BowlingEngine({
      format: BOWLING_FORMATS.QUICK_3.id,
      onEvent: (e) => events.push(e)
    });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
    engine.startMatch();

    engine.handleBowlAim(0, { laneX: 0.42, aimAngle: 0.04, spin: 0.75 });
    engine.handleBowlThrow(0, { power: 0.72, spin: 0.75 });
    advance(engine, 4.2);

    assert.ok(events.some((e) => e.type === 'gutter_ball'), 'expected gutter_ball event');
    const rollOver = events.find((e) => e.type === 'roll_over');
    assert.ok(rollOver);
    assert.equal(rollOver.knocked, 0);
  });

  it('simulates a complete CPU vs CPU 3-frame bowling match cleanly', () => {
    const engine = new BowlingEngine({ format: BOWLING_FORMATS.QUICK_3.id });
    engine.startMatch();

    let ticks = 0;
    while (engine.phase !== BOWLING_PHASE.MATCH_OVER && ticks < 60 * 180) {
      engine.tick(1 / 60);
      assert.ok(Number.isFinite(engine.ball.x) && Number.isFinite(engine.ball.z));
      ticks++;
    }

    assert.equal(engine.phase, BOWLING_PHASE.MATCH_OVER);
    assert.ok(engine.winnerSeat === 0 || engine.winnerSeat === 1);
    const snap = engine.getSnapshot();
    assert.equal(snap.gameId, GAMES.BOWLING.id);
    assert.equal(snap.players[0].frames.length, 3);
    assert.equal(snap.players[1].frames.length, 3);
  });
});

describe('BowlingEngine aim guide, straight shots and hooks', () => {
  it('defaults to a straight guide and a straight ball that hits the pocket', () => {
    const { engine } = newMatch([0, 1]);
    assert.equal(engine.previewSpin, 0);
    assert.equal(engine.aimAngle, 0);

    const guide = predictBowlingPath(engine.aimX, engine.aimAngle, engine.previewSpin);
    assert.equal(guide.gutter, false);
    assert.ok(Math.abs(guide.endX - engine.aimX) < 0.01, 'a straight guide does not drift');

    assert.equal(engine.handleBowlThrow(0, { power: 0.9 }), true);
    advance(engine, 6);
    assert.ok(engine.players[0].rolls[0] >= 8, `default straight throw should be a near-strike, got ${engine.players[0].rolls[0]}`);
  });

  it('hooks curve toward the spin side and stay playable instead of always gutting', () => {
    const hookRight = predictBowlingPath(-0.2, 0, 0.75);
    const hookLeft = predictBowlingPath(0.2, 0, -0.75);
    assert.ok(hookRight.endX > -0.2 + 0.1, 'positive spin curves toward +x');
    assert.ok(hookLeft.endX < 0.2 - 0.1, 'negative spin curves toward -x');
    assert.equal(hookRight.gutter, false);
    assert.equal(hookLeft.gutter, false);

    // Every default-range throw with a hook from the opposite side lands pins, not a gutter
    for (const power of [0.5, 0.8, 1.0]) {
      for (const [laneX, spin] of [[-0.3, 0.75], [0.3, -0.75]]) {
        const { engine, events } = newMatch([0, 1]);
        throwBall(engine, 0, { laneX, spin, power });
        const roll = events.find((e) => e.type === 'roll_over');
        assert.ok(roll.knocked >= 5, `hook from ${laneX} (power ${power}) should score, got ${roll.knocked}`);
        assert.ok(!events.some((e) => e.type === 'gutter_ball'));
      }
    }
  });

  it('keeps the aim guide aligned with where the ball really ends up', () => {
    for (const [laneX, spin] of [[0, 0], [-0.25, 0.75], [0.25, -0.75], [0.1, 0.4]]) {
      const { engine } = newMatch([0, 1]);
      engine.handleBowlAim(0, { laneX, aimAngle: 0, spin });
      const guide = predictBowlingPath(engine.aimX, engine.aimAngle, engine.previewSpin, 6.2 + 0.8 * 4.8);
      engine.handleBowlThrow(0, { power: 0.8, spin });
      let lastX = engine.ball.x;
      for (let i = 0; i < 60 * 6 && engine.ball.z > BOWLING_LANE.HEADPIN_Z + 0.5; i++) {
        engine.tick(1 / 60);
        lastX = engine.ball.x;
      }
      assert.ok(Math.abs(lastX - guide.endX) < 0.12, `guide ${guide.endX.toFixed(2)} vs ball ${lastX.toFixed(2)} for lane ${laneX}, spin ${spin}`);
    }
  });

  it('clamps wild aim input and ignores malformed player input', () => {
    const { engine } = newMatch([0, 1]);
    engine.handleBowlAim(0, { laneX: 5, aimAngle: 3, spin: 'wide' });
    assert.ok(engine.aimX <= 0.42);
    assert.ok(Math.abs(engine.aimAngle) < 0.1);
    assert.equal(engine.previewSpin, 0);

    assert.doesNotThrow(() => {
      engine.handleBowlAim(0, null);
      engine.handleBowlAim(0, 'nope');
      engine.handlePose(0, { pitch: 'x', roll: Infinity, yaw: NaN });
      engine.handlePose(-1, { pitch: 1 });
      engine.handlePose(99, { pitch: 1 });
      engine.handleMoveNudge(0, 'left');
      engine.handleMoveNudge(7, 1);
      engine.setSeatPlayer(9, { isHuman: true });
      engine.setSeatPlayer('1', { isHuman: true });
    });
    assert.equal(engine.players.length, 4);
    assert.equal(engine.handleBowlThrow(2, { power: 1 }), false);
    assert.equal(engine.handleBowlThrow(0, { power: 'NaN', spin: {}, aimOffset: [] }), true);
    assert.ok(Number.isFinite(engine.ball.vx) && Number.isFinite(engine.ball.vz));
    advance(engine, 6);
    assert.ok(Number.isFinite(engine.players[0].rolls[0]));
  });
});

describe('BowlingEngine locked roster and CPU takeover', () => {
  it('keeps turn order when a bowler disconnects mid-roll and the CPU finishes their turns', () => {
    const { engine } = newMatch([0, 1, 2]);
    assert.deepEqual(engine.turnOrder, [0, 1, 2]);

    // Seat 0 throws, then drops while the ball is rolling
    assert.equal(engine.handleBowlThrow(0, { power: 0.8 }), true);
    engine.setSeatPlayer(0, { isHuman: false, clientId: null });
    assert.deepEqual(engine.turnOrder, [0, 1, 2], 'roster is locked while live');
    assert.equal(engine._activeSeat(), 0);
    assert.equal(engine.players[0].active, true);

    advance(engine, 6);
    assert.ok(engine.players[0].rolls.length >= 1, 'the in-flight roll still scores for seat 0');

    // Seat 0 now belongs to the CPU: the match keeps cycling 0, 1, 2 and finishes
    let ticks = 0;
    const seen = new Set();
    while (engine.phase !== BOWLING_PHASE.MATCH_OVER && ticks < 60 * 400) {
      if (engine.phase === BOWLING_PHASE.AIMING) {
        const seat = engine._activeSeat();
        seen.add(seat);
        if (engine.players[seat].isHuman) engine.handleBowlThrow(seat, { power: 0.8 });
      }
      engine.tick(1 / 60);
      ticks++;
    }
    assert.equal(engine.phase, BOWLING_PHASE.MATCH_OVER);
    assert.deepEqual([...seen].sort(), [0, 1, 2]);
    assert.equal(engine.players[0].isHuman, false);
    assert.ok(engine.players[0].rolls.length >= 3, 'CPU played the vacated seat to the end');
  });

  it('lets the CPU take over a disconnected bowler whose turn is aiming', () => {
    const { engine, events } = newMatch([0, 1]);
    assert.equal(engine._activeSeat(), 0);
    engine.setSeatPlayer(0, { isHuman: false, clientId: null });
    assert.equal(engine.phase, BOWLING_PHASE.AIMING);
    advance(engine, 2);
    assert.ok(events.some((e) => e.type === 'bowl_throw' && e.seat === 0), 'CPU threw for the vacated seat');
    advance(engine, 5);
    assert.ok(engine.players[0].rolls.length >= 1, 'the CPU roll was scored for seat 0');
  });

  it('does not drop a mid-match joiner into the roster, but returns CPU seats to their human', () => {
    const { engine } = newMatch([0, 1]);
    assert.equal(engine.canSeat(0), true);
    assert.equal(engine.canSeat(1), true);
    assert.equal(engine.canSeat(2), false, 'a third phone cannot join a live two-player match');
    assert.equal(engine.canSeat(3), false);
    assert.equal(engine.canSeat(-1), false);
    assert.equal(engine.canSeat(4), false);
    assert.equal(engine.canSeat(1.5), false);

    engine.setSeatPlayer(1, { isHuman: false, clientId: null });
    assert.equal(engine.canSeat(1), true);
    engine.setSeatPlayer(1, { isHuman: true, clientId: 'back', name: 'Back' });
    assert.deepEqual(engine.turnOrder, [0, 1]);
    assert.equal(engine.players[1].isHuman, true);
    assert.equal(engine.players[1].name, 'Back');
  });

  it('ignores config changes while a match is live', () => {
    const { engine } = newMatch([0, 1], BOWLING_FORMATS.QUICK_3.id);
    engine.setConfig({ format: BOWLING_FORMATS.FULL_10.id });
    assert.equal(engine.format, BOWLING_FORMATS.QUICK_3.id);
    assert.equal(engine.getSnapshot().totalFrames, 3);
  });

  it('rebuilds the roster for a rematch and for the lobby', () => {
    const { engine } = newMatch([0, 1]);
    engine.setSeatPlayer(1, { isHuman: false, clientId: null });
    engine.setSeatPlayer(0, { isHuman: false, clientId: null });

    let ticks = 0;
    while (engine.phase !== BOWLING_PHASE.MATCH_OVER && ticks < 60 * 400) {
      engine.tick(1 / 60);
      ticks++;
    }
    assert.equal(engine.phase, BOWLING_PHASE.MATCH_OVER);
    assert.deepEqual(engine.turnOrder, [0, 1]);

    // A third and fourth phone arrive on the results screen
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'a' });
    engine.setSeatPlayer(2, { isHuman: true, clientId: 'c' });
    engine.setSeatPlayer(3, { isHuman: true, clientId: 'd' });
    assert.equal(engine.players[2].active, true, 'newcomers are not shown inactive on the results screen');
    assert.equal(engine.players[3].active, true);

    engine.startMatch();
    assert.deepEqual(engine.turnOrder, [0, 2, 3]);
    assert.equal(engine.players[1].active, false);
    assert.ok(engine.players.every((p) => p.rolls.length === 0));

    engine.returnToLobby();
    engine.setSeatPlayer(2, { isHuman: false, clientId: null });
    assert.deepEqual(engine.turnOrder, [0, 3]);
  });

  it('names CPU bowlers with original names, not famous sports characters', () => {
    const famous = /mario|luigi|peach|yoshi|bowser|toad|matt|sakura|takumi|emma|tiger|jordan|federer/i;
    assert.equal(CPU_NAMES.length, 4);
    assert.equal(new Set(CPU_NAMES).size, 4);
    for (const name of CPU_NAMES) assert.doesNotMatch(name, famous);
    const { engine } = newMatch([0]);
    assert.ok(CPU_NAMES.includes(engine.players[1].name.replace(/ \(.*\)$/, '')));
  });
});
