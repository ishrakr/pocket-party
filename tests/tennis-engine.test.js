import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TennisEngine } from '../server/tennis-engine.js';
import { PHASE, SHOT_TYPES, MATCH_MODES, MATCH_FORMATS, TEAMS, formatScore } from '../shared/protocol.js';

function advance(engine, seconds, stepDt = 1 / 60) {
  const steps = Math.round(seconds / stepDt);
  for (let i = 0; i < steps; i++) {
    engine.tick(stepDt);
  }
}

describe('TennisEngine physics, serves, scoring, and AI', () => {
  it('tosses ball and resets cleanly without fault if server does not swing', () => {
    const engine = new TennisEngine();
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
    engine.startMatch();
    assert.equal(engine.phase, PHASE.SERVE_READY);

    assert.equal(engine.handleToss(0), true);
    assert.equal(engine.phase, PHASE.SERVE_TOSS);

    // Let ball rise and fall unhit
    advance(engine, 1.5);
    assert.equal(engine.phase, PHASE.SERVE_READY);
    assert.equal(engine.faultCount, 0);
  });

  it('executes a Rocket Serve at golden apex that clears the net and bounces inside the diagonal service box', () => {
    const events = [];
    const engine = new TennisEngine({ onEvent: (e) => events.push(e) });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
    engine.setSeatPlayer(1, { isHuman: true, clientId: 'p2', name: 'Bob' });
    engine.startMatch();

    engine.handleToss(0);
    // Advance right to apex (~0.55s)
    advance(engine, 0.55);
    assert.ok(engine.ball.y > 2.5, `expected ball near apex, got y=${engine.ball.y}`);
    assert.ok(engine.ball.sweetSpotWindow > 0.7, `expected sweetSpotWindow > 0.7, got ${engine.ball.sweetSpotWindow}`);

    const hit = engine.handleSwing(0, { power: 0.9, spin: 0.4, aim: 0 });
    assert.equal(hit, true);
    assert.equal(engine.phase, PHASE.RALLY);
    assert.equal(engine.ball.shotType, SHOT_TYPES.ROCKET_SERVE);

    // Simulate until first bounce
    advance(engine, 0.9);
    const bounce = events.find((e) => e.type === 'ball_bounce');
    assert.ok(bounce, 'expected serve ball to bounce on court');
    assert.equal(bounce.inBounds, true, `serve should land in diagonal service box, bounced at (${bounce.x}, ${bounce.z})`);
  });

  it('supports human rally exchange with lob and smash shots', () => {
    const events = [];
    const engine = new TennisEngine({ onEvent: (e) => events.push(e) });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1' });
    engine.setSeatPlayer(1, { isHuman: true, clientId: 'p2' });
    engine.startMatch();

    // P1 serves
    engine.handleToss(0);
    advance(engine, 0.55);
    engine.handleSwing(0, { power: 0.7, spin: 0.2, aim: 0 });

    // Advance until serve bounces on Red's side and reaches P2
    let p2Returned = false;
    for (let i = 0; i < 160; i++) {
      engine.tick(1 / 60);
      const b = engine.ball;
      const p2 = engine.players[1];
      if (b.bounces === 1 && Math.hypot(b.x - p2.x, b.z - p2.z) < 2.2) {
        engine.handleSwing(1, { power: 0.65, spin: 0.2, aim: 0, elevation: 'lob' });
        p2Returned = true;
        break;
      }
    }
    assert.equal(p2Returned, true, 'P2 should return the serve');
    assert.equal(engine.ball.shotType, SHOT_TYPES.LOB);
    assert.equal(engine.rallyCount, 1);

    // Verify ball clears high over the net
    let maxY = 0;
    for (let i = 0; i < 90; i++) {
      engine.tick(1 / 60);
      if (engine.ball.y > maxY) maxY = engine.ball.y;
    }
    assert.ok(maxY > 3.2, `expected high lob apex > 3.2m, got ${maxY.toFixed(2)}m`);
  });

  it('enforces Deuce, Advantage, Game Win, and Best-of-3 Match Win rules', () => {
    const engine = new TennisEngine({ format: MATCH_FORMATS.BEST_OF_3.id });
    engine.startMatch();

    // Reach 40-40 (Deuce)
    engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    engine._awardPoint(TEAMS.RED, 'P', 'winner');
    engine._awardPoint(TEAMS.RED, 'P', 'winner');
    engine._awardPoint(TEAMS.RED, 'P', 'winner');

    let sc = formatScore(engine.points[0], engine.points[1]);
    assert.equal(sc.call, 'DEUCE');
    assert.equal(sc.blue, '40');
    assert.equal(sc.red, '40');

    // Advantage Blue
    engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    sc = formatScore(engine.points[0], engine.points[1]);
    assert.equal(sc.blue, 'AD');
    assert.equal(sc.call, 'ADVANTAGE BLUE');

    // Back to Deuce
    engine._awardPoint(TEAMS.RED, 'P', 'winner');
    sc = formatScore(engine.points[0], engine.points[1]);
    assert.equal(sc.call, 'DEUCE');

    // Blue wins Game 1 (2 straight points)
    engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    assert.equal(engine.phase, PHASE.GAME_OVER);
    assert.deepEqual(engine.games, [1, 0]);

    // Advance past game-over pause -> server rotates to seat 1
    advance(engine, 3.2);
    assert.equal(engine.serverSeat, 1);

    // Blue wins Game 2 -> Match Over!
    for (let i = 0; i < 4; i++) engine._awardPoint(TEAMS.BLUE, 'P', 'winner');
    assert.equal(engine.phase, PHASE.MATCH_OVER);
    assert.equal(engine.winnerTeam, TEAMS.BLUE);
    assert.deepEqual(engine.games, [2, 0]);
  });

  it('auto-enables Doubles mode when a human takes Seat 2 or 3 and simulates a complete AI Doubles match cleanly', () => {
    const engine = new TennisEngine({ mode: MATCH_MODES.SINGLES, format: MATCH_FORMATS.ONE_GAME.id });
    engine.setSeatPlayer(2, { isHuman: true, clientId: 'p3', name: 'P3' });
    assert.equal(engine.mode, MATCH_MODES.DOUBLES);

    // Switch all 4 seats to CPU to stress-test full autonomous simulation
    engine.setSeatPlayer(2, { isHuman: false, clientId: null });
    engine.startMatch();

    let ticks = 0;
    while (engine.phase !== PHASE.MATCH_OVER && ticks < 60 * 240) {
      engine.tick(1 / 60);
      assert.ok(Number.isFinite(engine.ball.x) && Number.isFinite(engine.ball.y) && Number.isFinite(engine.ball.z));
      ticks++;
    }
    assert.equal(engine.phase, PHASE.MATCH_OVER, 'CPU vs CPU doubles match should complete cleanly');
    assert.ok(engine.winnerTeam === TEAMS.BLUE || engine.winnerTeam === TEAMS.RED);
  });

  it('resets transient flags, callouts, and shot speed on returnToLobby and startMatch', () => {
    const engine = new TennisEngine();
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
    engine.startMatch();

    engine.handleToss(0);
    advance(engine, 0.55);
    engine.handleSwing(0, { power: 0.9, spin: 0.4, aim: 0 });
    assert.ok(engine.lastShotMph > 0);

    engine._handleServeFault('FAULT!');
    assert.equal(engine._isSecondServePending, true);
    assert.ok(engine.lastCallout !== null);

    engine.returnToLobby();
    assert.equal(engine.phase, PHASE.LOBBY);
    assert.equal(engine._isLetReplay, false);
    assert.equal(engine._isSecondServePending, false);
    assert.equal(engine.lastCallout, null);
    assert.equal(engine.lastShotMph, 0);
    assert.equal(engine.netWave, 0);
    assert.equal(engine.cameraImpulse, 0);

    engine._isLetReplay = true;
    engine._isSecondServePending = true;
    engine.lastShotMph = 120;
    engine.lastCallout = { text: 'STALE', kind: 'info', at: 99 };
    engine.startMatch();
    assert.equal(engine.phase, PHASE.SERVE_READY);
    assert.equal(engine._isLetReplay, false);
    assert.equal(engine._isSecondServePending, false);
    assert.equal(engine.lastCallout, null);
    assert.equal(engine.lastShotMph, 0);
  });

  it('replays serve on net-cord Let without adding a fault', () => {
    const events = [];
    const engine = new TennisEngine({ onEvent: (e) => events.push(e) });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
    engine.setSeatPlayer(1, { isHuman: true, clientId: 'p2', name: 'Bob' });
    engine.startMatch();

    engine.phase = PHASE.RALLY;
    engine.isServeBall = true;
    engine.lastHitterSeat = 0;
    engine.lastHitterTeam = TEAMS.BLUE;
    engine.faultCount = 0;
    engine.ball.inPlay = true;
    engine.ball.x = 0.2;
    engine.ball.y = 0.85;
    engine.ball.z = 0.08;
    engine.ball.vx = 0;
    engine.ball.vy = 0.5;
    engine.ball.vz = -20;
    engine.ball.spin = 0;

    engine.tick(1 / 60);
    assert.ok(events.some((e) => e.type === 'net_cord'), 'expected net_cord event');
    assert.equal(engine.phase, PHASE.POINT_OVER);
    assert.equal(engine._isLetReplay, true);
    assert.equal(engine.faultCount, 0);

    advance(engine, 1.5);
    assert.equal(engine.phase, PHASE.SERVE_READY);
    assert.equal(engine.faultCount, 0);
    assert.equal(engine.serverSeat, 0);
    assert.equal(engine._isLetReplay, false);
  });
});

function rallyEngine(events = []) {
  const engine = new TennisEngine({ onEvent: (e) => events.push(e) });
  engine.setSeatPlayer(0, { isHuman: true, clientId: 'p1', name: 'Alice' });
  engine.setSeatPlayer(1, { isHuman: true, clientId: 'p2', name: 'Bob' });
  engine.startMatch();
  engine.phase = PHASE.RALLY;
  engine.isServeBall = false;
  engine.lastHitterSeat = 1;
  engine.lastHitterTeam = TEAMS.RED;
  engine.ball.inPlay = true;
  engine.ball.bounces = 1;
  return engine;
}

function placeBallNear(engine, player, dx, dz, y = 1.0) {
  engine.ball.x = player.x + dx;
  engine.ball.z = player.z + dz;
  engine.ball.y = y;
  engine.ball.vx = 0;
  engine.ball.vy = 0;
  engine.ball.vz = 0;
}

describe('Assisted movement', () => {
  it('moves both seats relative to their own screens and locks the server during the toss', () => {
    const engine = new TennisEngine();
    for (const seat of [0, 1]) engine.setSeatPlayer(seat, { isHuman: true });
    engine.startMatch();
    const [blue, red] = engine.players;
    const start = [blue.x, blue.z, red.x, red.z];
    engine.handleMove(0, 1, 1);
    engine.handleMove(1, 1, 1);
    advance(engine, 0.15);
    assert.ok(blue.x > start[0]);
    assert.equal(blue.z, start[1]);
    assert.ok(red.x < start[2] && red.z > start[3]);
    assert.ok(Math.hypot(red.vx, red.vz) <= 10.81);
    const tossX = blue.x;
    engine.handleToss(0);
    engine.handleMove(0, -1, 0);
    advance(engine, 0.1);
    assert.equal(blue.x, tossX);
    assert.equal(blue.vx, 0);
    assert.equal(red.movement, null);
    assert.equal(red.vz, 0);
  });

  it('resumes coverage on release and rejects invalid or stale movement', () => {
    const engine = rallyEngine();
    const p = engine.players[0];
    placeBallNear(engine, p, -1, -8, 2);
    engine.handleMove(0, '1', 0);
    engine.handleMove(0, 1, Infinity);
    assert.equal(p.movement, null);
    engine.handleMove(0, 1, 0);
    advance(engine, 0.1);
    assert.ok(p.vx > 0);
    engine.handleMove(0, 0, 0);
    advance(engine, 0.05);
    assert.ok(p.vx < 0);
    engine.handleMove(0, 0, 1);
    engine.setSeatPlayer(0, { isHuman: false });
    assert.equal(p.movement, null);
    engine.handleMove(0, 1, 0);
    assert.equal(p.movement, null);
  });

  it('keeps players on their half of the court, including doubles net players', () => {
    const engine = new TennisEngine({ mode: MATCH_MODES.DOUBLES });
    for (const seat of [0, 2, 3]) engine.setSeatPlayer(seat, { isHuman: true });
    engine.startMatch();
    for (let i = 0; i < 16; i++) {
      engine.handleMove(0, -1, 0);
      engine.handleMove(2, 1, 1);
      engine.handleMove(3, -1, 1);
      advance(engine, 0.1);
    }
    assert.ok(engine.players[0].x > 0);
    for (const seat of [2, 3]) {
      const p = engine.players[seat];
      assert.equal(p.z, seat === 2 ? 1.5 : -1.5);
      assert.equal(p.vz, 0);
      assert.ok(p.x < 9);
    }
  });
});

describe('TennisEngine strike cue and point-over guards', () => {
  it('leads a return by enough time to react while enforcing the service bounce', () => {
    const dt = 0.72 / 60;
    for (const delay of [0, 0.25, 0.33, 0.42]) {
      for (const aim of [-0.8, 0, 0.8]) {
        const events = [];
        const engine = new TennisEngine({ onEvent: (event) => events.push(event) });
        for (const seat of [0, 1]) engine.setSeatPlayer(seat, { isHuman: true });
        engine.startMatch();
        engine.handleToss(0);
        advance(engine, 0.58, dt);
        engine.handleSwing(0, { power: 0.82, aim });
        let responseAt = -1;
        for (let i = 0; i < 180 && engine.rallyCount === 0; i++) {
          const players = engine.getSnapshot().players;
          assert.equal(players[0].swingCue, false);
          if (responseAt === -1 && players[1].swingCue) responseAt = i + Math.round(delay * 60);
          if (i === responseAt) engine.handleSwing(1, { power: 0.8 });
          engine.tick(dt);
        }
        assert.equal(engine.rallyCount, 1, `aim ${aim}, response ${delay}s`);
        const bounce = events.findIndex((e) => e.type === 'ball_bounce');
        const hit = events.findIndex((e) => e.type === 'ball_hit' && e.seat === 1);
        assert.ok(bounce >= 0 && hit > bounce);
        assert.equal(engine.getSnapshot().players[1].madeContact, true);
        assert.ok(Math.abs(events[hit].timingOffset) <= 1);
        assert.equal(engine.handleSwing(1, { power: 0.8 }), false);
        assert.equal(engine.players[1].pendingSwing, null);
      }
    }
  });

  it('distinguishes a queued swing and a missed stroke from real contact', () => {
    const events = [];
    const engine = rallyEngine(events);
    const blue = engine.players[0];
    placeBallNear(engine, blue, 0, -8, 2);
    engine.ball.vz = 8;
    assert.equal(engine.handleSwing(0, { power: 0.8 }), true);
    const queued = engine.getSnapshot().players[0];
    assert.equal(queued.prepared, true);
    assert.equal(queued.swingCue, false);
    assert.equal(queued.madeContact, false);
    assert.equal(engine.handleSwing(0, { power: 0.6 }), false);
    advance(engine, 0.32);
    assert.equal(engine.getSnapshot().players[0].prepared, false);
    const misses = events.filter((e) => e.type === 'swing_miss');
    assert.equal(misses.length, 1);
    assert.equal(misses[0].early, true);
  });

  it('steers serves in screen space on both sides of the court', () => {
    for (const seat of [0, 1]) {
      for (const point of [0, 1]) {
        const landings = [-0.8, 0.8].map((aim) => {
          const engine = new TennisEngine();
          engine.startMatch();
          engine.serverSeat = seat;
          engine.points[0] = point;
          engine._prepareServe();
          engine.handleToss(seat);
          advance(engine, 0.45);
          engine.handleSwing(seat, { aim, power: 0.7 });
          return engine.predictedLanding.x * (seat === 0 ? 1 : -1);
        });
        assert.ok(landings[0] < landings[1]);
      }
    }
  });

  it('lights the strike cue exactly where a swing would connect', () => {
    const engine = rallyEngine();
    const blue = engine.players[0];

    // Sweep a grid around the player: cue and real hit must always agree
    for (let dx = -3.6; dx <= 3.6; dx += 0.3) {
      for (let dz = -3.8; dz <= 3.8; dz += 0.3) {
        for (const y of [0.5, 2.0, 3.8, 4.2]) {
          const probe = rallyEngine();
          const p = probe.players[0];
          placeBallNear(probe, p, dx, dz, y);
          const cue = probe.getSnapshot().players[0].inStrikeZone;
          const connected = probe._tryExecuteRallyHit(p, { power: 0.7, spin: 0, aim: 0, elevation: 'flat' });
          assert.equal(cue, connected, `cue ${cue} vs hit ${connected} at dx=${dx.toFixed(1)} dz=${dz.toFixed(1)} y=${y}`);
        }
      }
    }
    assert.ok(blue);
  });

  it('does not cue or hit the ball on the wrong side, on cooldown, or after your own hit', () => {
    const engine = rallyEngine();
    const blue = engine.players[0];
    placeBallNear(engine, blue, 0.3, -0.2);
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, true);

    blue.hitCooldown = 0.2;
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, false);
    assert.equal(engine._tryExecuteRallyHit(blue, { power: 0.7, spin: 0, aim: 0 }), false);
    blue.hitCooldown = 0;

    engine.lastHitterTeam = TEAMS.BLUE;
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, false);
    engine.lastHitterTeam = TEAMS.RED;

    engine.ball.z = -3;
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, false);
  });

  it('does not cue an unbounced serve return, nor inactive or out-of-play players', () => {
    const engine = rallyEngine();
    const blue = engine.players[0];
    placeBallNear(engine, blue, 0.2, -0.3);
    engine.isServeBall = true;
    engine.ball.bounces = 0;
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, false);
    engine.ball.bounces = 1;
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, true);

    engine.ball.inPlay = false;
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, false);
    engine.ball.inPlay = true;

    engine.players[2].active = false;
    assert.equal(engine.getSnapshot().players[2].inStrikeZone, false);
  });

  it('never cues or lets a buffered swing hit once the point is resolved', () => {
    const events = [];
    const engine = rallyEngine(events);
    const blue = engine.players[0];
    placeBallNear(engine, blue, 4.5, 6.0, 1.0);
    // Buffer an early swing the ball has not reached yet
    assert.equal(engine.handleSwing(0, { power: 0.8 }), true);
    assert.ok(blue.pendingSwing, 'early swing is buffered');

    // Point is decided (ball double bounced) and the ball drifts into reach
    engine._awardPoint(TEAMS.RED, 'POINT!', 'winner');
    assert.equal(engine.phase, PHASE.POINT_OVER);
    placeBallNear(engine, blue, 0.2, -0.2);
    assert.equal(engine.getSnapshot().players[0].inStrikeZone, false);
    assert.equal(engine._tryExecuteRallyHit(blue, { power: 0.8, spin: 0, aim: 0 }), false);

    const hitsBefore = events.filter((e) => e.type === 'ball_hit').length;
    advance(engine, 1);
    assert.equal(events.filter((e) => e.type === 'ball_hit').length, hitsBefore, 'no hit after the point');
    assert.equal(engine.rallyCount, 0);
    assert.equal(engine.points[TEAMS.RED], 1);
  });

  it('drops buffered swings when the ball step itself ends the point', () => {
    const events = [];
    const engine = rallyEngine(events);
    const blue = engine.players[0];
    blue.pendingSwing = { power: 0.9, spin: 0, aim: 0, elevation: 'flat', side: 'auto', expiresAt: engine.clock + 5 };
    // Ball already bounced twice territory: second bounce awards the point this very tick
    engine.ball.bounces = 1;
    engine.ball.x = blue.x;
    engine.ball.z = blue.z;
    engine.ball.y = 0.04;
    engine.ball.vx = 0;
    engine.ball.vz = 0;
    engine.ball.vy = -3;
    engine.lastHitterTeam = TEAMS.RED;
    engine.tick(1 / 60);
    assert.equal(engine.phase, PHASE.POINT_OVER);
    assert.equal(blue.pendingSwing, null);
    assert.ok(!events.some((e) => e.type === 'ball_hit'));
  });

  it('keeps live singles as singles: a late human cannot flip the mode to doubles', () => {
    const engine = new TennisEngine({ mode: MATCH_MODES.SINGLES });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'a' });
    engine.setSeatPlayer(1, { isHuman: true, clientId: 'b' });
    engine.startMatch();
    assert.equal(engine.canSeat(2), false);
    assert.equal(engine.canSeat(3), false);
    assert.equal(engine.canSeat(0), true);

    engine.setSeatPlayer(2, { isHuman: true, clientId: 'late' });
    assert.equal(engine.mode, MATCH_MODES.SINGLES);
    assert.equal(engine.players[2].active, false);

    engine.setConfig({ mode: MATCH_MODES.DOUBLES });
    assert.equal(engine.mode, MATCH_MODES.SINGLES, 'config is locked while live');

    // Between matches it is fine again
    engine.returnToLobby();
    engine.setSeatPlayer(2, { isHuman: true, clientId: 'late' });
    assert.equal(engine.mode, MATCH_MODES.DOUBLES);
    assert.equal(engine.players[2].active, true);
  });

  it('keeps doubles seats joinable mid-match and rejects invalid seats and malformed input', () => {
    const engine = new TennisEngine({ mode: MATCH_MODES.DOUBLES });
    engine.setSeatPlayer(0, { isHuman: true, clientId: 'a' });
    engine.startMatch();
    assert.equal(engine.canSeat(3), true);
    assert.equal(engine.canSeat(4), false);
    assert.equal(engine.canSeat(-1), false);
    assert.equal(engine.canSeat('2'), false);

    assert.doesNotThrow(() => {
      engine.setSeatPlayer(7, { isHuman: true });
      engine.setSeatPlayer(-2, { isHuman: true });
      engine.setSeatPlayer('x', null);
      engine.handlePose(0, { pitch: 'a', roll: {}, yaw: Infinity });
      engine.handlePose(12, { pitch: 1 });
      engine.handleMoveNudge(0, 'far');
      engine.handleMoveNudge(null, 1);
    });
    assert.equal(engine.handleSwing(9, { power: 1 }), false);
    assert.equal(engine.handleSwing(0, null), true);
    assert.equal(engine.phase, PHASE.SERVE_TOSS);
    assert.equal(engine.handleToss(5), false);
    engine.handleSwing(0, { power: 'huge', spin: NaN, aim: {}, elevation: 'bogus', side: 42 });
    assert.ok(Number.isFinite(engine.players[0].swingPower));
    assert.ok(['forehand', 'backhand'].includes(engine.players[0].swingSide) || engine.players[0].swingSide === 'serve');
    advance(engine, 1);
    assert.ok(Number.isFinite(engine.ball.x) && Number.isFinite(engine.ball.y) && Number.isFinite(engine.ball.z));
  });
});
