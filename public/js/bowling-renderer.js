// 3D-projected Party Bowling alley, shared by the TV and AirPlay views.
import { BOWLING_LANE, BOWLING_PHASE, clamp, predictBowlingPath } from '../../shared/protocol.js';
import { HUD, Perspective, drawCallout, drawCountdown, drawPrompt, drawRadar, drawRoomCode, ease, fillPanel, roundRect, setFont } from './hud-theme.js';
import { drawHand, drawMii, tone } from './mii.js';

const { HALF_WIDTH, GUTTER_WIDTH, LENGTH, HEADPIN_Z, PIN_RADIUS, PIN_HEIGHT, BALL_RADIUS } = BOWLING_LANE;
const { LOBBY, AIMING, ROLLING, PIN_SETTLE, MATCH_OVER } = BOWLING_PHASE;
const APPROACH_CAM = { x: 0, y: 2.85, z: 5.7, lookY: 0.3, lookZ: -5.2, fov: 35 };
const BACK_WALL_Z = -20;
const LANE_END_Z = -19.8;
const GUTTER_EDGE = HALF_WIDTH + GUTTER_WIDTH;
const MAX_PARTICLES = 120;
const CONFETTI_COLORS = [HUD.cyan, HUD.gold, '#FF78A5', HUD.green, HUD.white];
const SIDES = [-1, 1];
const SOLID_LINE = [];
const TAU = Math.PI * 2;
const byDepth = (a, b) => a.z - b.z;

export class BowlingRenderer {
  constructor(canvas, { showEmbeddedHud = true, pov = 'auto' } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.showEmbeddedHud = showEmbeddedHud;
    this.pov = pov;
    this.roomCode = '';
    this.reducedMotion = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    this.state = null;
    this.time = 0;
    this.cam = { ...APPROACH_CAM };
    this._view = new Perspective(0.46, 0.3);
    this._palette = {};
    this._ballGradients = new Map();
    this._players = [];
    this._bowler = null;
    this._pinQueue = [];
    this._aim = { x: NaN, angle: NaN, spin: NaN, points: [], gutter: false };
    this._strikeAt = -Infinity;
    this._turnAt = 0;

    this.ballTrail = [];
    this.particles = [];
    this._raf = null;
    this._lastFrame = 0;
  }

  setRoomCode(code) {
    this.roomCode = code || '';
  }

  updateState(state) {
    const previous = this.state;
    this.state = state;
    this.receivedAt = performance.now();
    this._players.length = 0;
    this._bowler = null;
    for (const player of state?.players ?? []) {
      if (!player.active) continue;
      this._players.push(player);
      if (player.seat === state.activeSeat) this._bowler = player;
    }
    this._pinQueue.length = 0;
    for (const pin of state?.pins ?? []) {
      if (!pin.cleared) this._pinQueue.push(pin);
    }
    this._pinQueue.sort(byDepth);

    if (state?.ball?.inPlay) {
      this.ballTrail.push(state.ball);
      if (this.ballTrail.length > 16) this.ballTrail.shift();
    } else if (!state || state.phase === AIMING || state.phase === LOBBY) {
      this.ballTrail.length = 0;
    }

    if (state?.phase === AIMING && (previous?.phase !== AIMING || previous.activeSeat !== state.activeSeat)) {
      this._turnAt = this.time;
    }
    if ((state?.phase === LOBBY && previous?.phase !== LOBBY) || (state?.phase === AIMING && previous?.phase === MATCH_OVER)) {
      this.particles.length = 0;
      this._strikeAt = -Infinity;
    }
  }

  handleGameEvent(evt) {
    if (!evt) return;
    if (this.reducedMotion && evt.type !== 'pin_hit') {
      if (evt.type === 'roll_over' && evt.isStrike) this._strikeAt = -Infinity;
      return;
    }
    if (evt.type === 'pin_hit') {
      this._spawnSparkles(evt.x ?? 0, 0.23, evt.z ?? HEADPIN_Z, 10, HUD.white, 3.8);
    } else if (evt.type === 'roll_over' && (evt.isStrike || evt.isSpare)) {
      const stars = evt.isStrike ? 27 : 18;
      const confetti = evt.isStrike ? 38 : 26;
      this.particles.length = Math.min(this.particles.length, MAX_PARTICLES - stars - confetti);
      this._spawnSparkles(0, 0.45, HEADPIN_Z, stars, evt.isStrike ? HUD.gold : HUD.cyan, 5.5);
      this._spawnConfetti(confetti, false);
      if (evt.isStrike) this._strikeAt = this.time;
    } else if (evt.type === 'match_over') {
      this.particles.length = Math.min(this.particles.length, MAX_PARTICLES - 58);
      this._spawnConfetti(58, true);
    }
  }

  _spawnSparkles(x, y, z, count, color, speed) {
    const budget = Math.min(count, MAX_PARTICLES - this.particles.length);
    for (let i = 0; i < budget; i++) {
      const angle = Math.random() * TAU;
      const speedXZ = speed * (0.26 + Math.random() * 0.58);
      const life = 0.37 + Math.random() * 0.38;
      this.particles.push({
        x, y, z,
        vx: Math.cos(angle) * speedXZ,
        vy: 1.4 + Math.random() * speed * 0.66,
        vz: Math.sin(angle) * speedXZ,
        color: i % 3 === 0 ? HUD.white : color,
        size: 0.026 + Math.random() * 0.042,
        life,
        maxLife: life,
        confetti: false
      });
    }
  }

  _spawnConfetti(count, lineup) {
    for (let i = 0; i < count; i++) {
      const life = lineup ? 2.8 + Math.random() * 0.8 : 1.4 + Math.random() * 0.85;
      this.particles.push({
        x: (Math.random() - 0.5) * (lineup ? 4.5 : 0.65),
        y: lineup ? 2.3 + Math.random() * 1.8 : 0.48 + Math.random() * 0.24,
        z: lineup ? -0.15 - Math.random() * 5 : HEADPIN_Z + Math.random() * 0.9,
        vx: (Math.random() - 0.5) * (lineup ? 1.35 : 3.2),
        vy: lineup ? -0.55 - Math.random() * 0.5 : 1.3 + Math.random() * 2.2,
        vz: (Math.random() - 0.4) * 1.35,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        size: 0.034 + Math.random() * 0.026,
        life,
        maxLife: life,
        confetti: true
      });
    }
  }

  start() {
    if (this._raf !== null) return;
    // The first frame timestamp can predate start() in a busy tab. A negative
    // clock would index the moving aim dot before the start of its path.
    this._lastFrame = null;
    const tick = (now) => {
      const dt = Math.min((now - (this._lastFrame ?? now)) / 1000, 0.05);
      this._lastFrame = now;
      this.render(dt);
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  stop() {
    if (this._raf === null) return;
    cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  project(wx, wy, wz, W, H) {
    return this._view.project(this.cam, wx, wy, wz, W, H);
  }

  render(dt = 0.016) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (W <= 0 || H <= 0) return;
    const s = Math.min(W / 1280, H / 720);
    let st = this.state;
    // Fill the gaps between network frames on the approach. Stop predicting
    // before the pins, where a collision can change the ball's direction.
    if (st?.phase === ROLLING && st.ball.inPlay && st.ball.z > HEADPIN_Z + 1) {
      const age = clamp((performance.now() - this.receivedAt) / 1000, 0, 0.06);
      const ball = st.ball;
      st = { ...st, ball: {
        ...ball,
        x: ball.x + ball.vx * age,
        z: ball.z + ball.vz * age,
        rotAngle: ball.rotAngle + Math.hypot(ball.vx, ball.vz) * age / BALL_RADIUS
      } };
    }

    this.time += dt;
    this._updateCamera(st, dt);
    this._updateParticles(dt);
    this._view.update(this.cam, W, H);
    this._preparePalette(ctx, W, H, s);
    this._drawAlleyBackdrop(ctx, W, H, s);
    this._drawLane(ctx, W, H, s);
    if (st?.phase === AIMING) this._drawAim(ctx, W, H, s, st);
    if (st) this._drawActors(ctx, W, H, st);
    this._drawParticles(ctx, W, H, s);

    if (this.showEmbeddedHud && st) this._drawHud(ctx, W, H, s, st);
  }

  _updateCamera(st, dt) {
    const phase = st?.phase;
    let x = clamp((st?.aimX ?? 0) * 0.4, -0.25, 0.25);
    let { y, z, lookZ } = APPROACH_CAM;
    if (phase === ROLLING || phase === PIN_SETTLE) {
      const bz = st.ball?.z ?? 0;
      const follow = ease.outCubic((-bz - 0.45) / 7);
      const progress = clamp(-bz / LENGTH, 0, 1);
      x += (clamp((st.ball?.x ?? 0) * 0.45, -0.4, 0.4) - x) * follow;
      y += (1.52 - progress * 0.52 - y) * follow;
      z += (clamp(bz + 4.2, -13, z) - z) * follow;
      lookZ += (-18.6 - lookZ) * follow;
    } else if (phase !== AIMING) {
      x = this.reducedMotion ? 0 : Math.sin(this.time * 0.4) * 0.12;
    }

    const calm = this.reducedMotion;
    const impact = calm ? 0 : (st?.cameraImpulse ?? 0);
    const strikeAge = this.time - this._strikeAt;
    const bounce = !calm && strikeAge < 0.65 ? Math.sin(strikeAge * 18) * (1 - strikeAge / 0.65) * 0.13 : 0;
    x += Math.sin(this.time * 43) * impact * 0.075;
    y += Math.sin(this.time * 37) * impact * 0.05 + bounce;
    this.cam.x += (x - this.cam.x) * Math.min(1, dt * 4.8);
    const easeCamera = Math.min(1, dt * 3.8);
    this.cam.y += (y - this.cam.y) * easeCamera;
    this.cam.z += (z - this.cam.z) * easeCamera;
    this.cam.lookZ += (lookZ - this.cam.lookZ) * easeCamera;
  }

  _preparePalette(ctx, W, H, s) {
    if (this._palette.W === W && this._palette.H === H) return;
    const lounge = ctx.createLinearGradient(0, 0, 0, H);
    lounge.addColorStop(0, '#E9F6FA');
    lounge.addColorStop(0.49, '#FFF9EC');
    lounge.addColorStop(1, '#E6C49D');
    const maple = ctx.createLinearGradient(0, H * 0.22, 0, H);
    maple.addColorStop(0, '#FFF0D3');
    maple.addColorStop(0.42, '#F1C98E');
    maple.addColorStop(0.63, '#FFE1AF');
    maple.addColorStop(1, '#EABD84');
    const sheen = ctx.createLinearGradient(0, H * 0.19, 0, H);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.60)');
    sheen.addColorStop(0.56, 'rgba(255, 255, 255, 0.21)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.04)');
    const deck = ctx.createLinearGradient(0, H * 0.08, 0, H * 0.58);
    deck.addColorStop(0, '#E0C398');
    deck.addColorStop(0.46, '#FFF8E8');
    deck.addColorStop(1, '#E8C89B');
    const pin = ctx.createLinearGradient(-0.61, 0, 0.65, 0);
    pin.addColorStop(0, '#BCCCD4');
    pin.addColorStop(0.32, '#F8FCFF');
    pin.addColorStop(0.54, HUD.white);
    pin.addColorStop(1, '#B1C3CF');
    const shadow = ctx.createRadialGradient(0, 0, 0.08, 0, 0, 1);
    shadow.addColorStop(0, 'rgba(83, 60, 36, 0.29)');
    shadow.addColorStop(1, 'rgba(83, 60, 36, 0)');
    const pit = ctx.createLinearGradient(0, 0, 0, 1);
    pit.addColorStop(0, '#9DBCC5');
    pit.addColorStop(0.22, '#BED9DE');
    pit.addColorStop(0.55, '#E1F1F2');
    pit.addColorStop(1, '#C6DBDC');
    this._palette = { W, H, lounge, maple, sheen, deck, pin, shadow, pit, dash: [0.1, 12 * s] };
  }

  _drawAlleyBackdrop(ctx, W, H, s) {
    ctx.fillStyle = this._palette.lounge;
    ctx.fillRect(0, 0, W, H);

    const wallZ = Math.min(2.3, this.cam.z - 1.4);
    this._wallBand(ctx, W, H, 0, 3.55, '#FFF7E8', wallZ);
    this._wallBand(ctx, W, H, 0, 1.38, '#EAC89F', wallZ);
    this._wallBand(ctx, W, H, 1.4, 1.61, '#FDFEFF', wallZ);
    this._wallBand(ctx, W, H, 1.61, 1.67, '#AEDBEA', wallZ);
    this._wallBand(ctx, W, H, 2.6, 3.42, '#DFF1F5', wallZ);

    const left = this.project(-3.35, 3.53, BACK_WALL_Z, W, H);
    const right = this.project(3.35, 3.53, BACK_WALL_Z, W, H);
    const leftNear = this.project(-3.35, 3.53, wallZ, W, H);
    const rightNear = this.project(3.35, 3.53, wallZ, W, H);
    this._drawQuad(ctx, '#F3FAFC', left, right, rightNear, leftNear);

    ctx.strokeStyle = '#F4E4CE';
    ctx.lineWidth = Math.max(0.8, 1.5 * s);
    ctx.beginPath();
    for (const side of SIDES) {
      for (let z = -16; z < wallZ; z += 4) {
        const top = this.project(side * 3.35, 1.38, z, W, H);
        const bottom = this.project(side * 3.35, 0, z, W, H);
        if (!top || !bottom) continue;
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(bottom.x, bottom.y);
      }
    }
    ctx.stroke();

    for (let lane = -1; lane <= 1; lane++) {
      const cx = lane * 1.83;
      const a = this.project(cx - 0.73, 1.14, -19.98, W, H);
      const b = this.project(cx + 0.73, 0, -19.98, W, H);
      if (!a || !b || a.y > H) continue;
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.scale(a.scale, b.y - a.y);
      ctx.fillStyle = lane === 0 ? this._palette.pit : '#D4D9D3';
      roundRect(ctx, 0, 0, (b.x - a.x) / a.scale, 1, 0.105);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = lane === 0 ? '#EAFBFF' : '#F6F4EA';
      roundRect(ctx, a.x + 0.08 * a.scale, a.y + 0.09 * a.scale, b.x - a.x - 0.16 * a.scale, 0.115 * a.scale, 0.06 * a.scale);
      ctx.fill();
    }

    for (let z = -17.5; z <= -3.5; z += 7) {
      if (z + 0.42 >= wallZ) continue;
      this._drawFloorStrip(ctx, W, H, -1.43, 1.43, 3.51, z, z + 0.42, HUD.white);
    }
    this._drawMarquee(ctx, W, H, s);
  }

  _wallBand(ctx, W, H, bottom, top, fill, near) {
    const tl = this.project(-3.35, top, BACK_WALL_Z, W, H);
    const tr = this.project(3.35, top, BACK_WALL_Z, W, H);
    const br = this.project(3.35, bottom, BACK_WALL_Z, W, H);
    const bl = this.project(-3.35, bottom, BACK_WALL_Z, W, H);
    this._drawQuad(ctx, fill, tl, tr, br, bl);
    for (const side of SIDES) {
      const x = side * 3.35;
      this._drawQuad(ctx, fill,
        side < 0 ? tl : tr, this.project(x, top, near, W, H),
        this.project(x, bottom, near, W, H), side < 0 ? bl : br);
    }
  }

  _drawMarquee(ctx, W, H, s) {
    const left = this.project(-2.44, 2.66, -19.94, W, H);
    const right = this.project(2.44, 1.66, -19.94, W, H);
    if (!left || !right || right.y < 0) return;
    const w = right.x - left.x;
    const h = right.y - left.y;
    if (left.y < -0.23 * h) return;
    const cx = (left.x + right.x) / 2;
    const cy = (left.y + right.y) / 2;
    const px = h / 44;

    ctx.save();
    ctx.globalAlpha = clamp(1 + left.y / (0.23 * h), 0, 1);
    fillPanel(ctx, left.x, left.y, w, h, Math.max(s, px));
    ctx.fillStyle = '#D8F3FC';
    roundRect(ctx, left.x + w * 0.045, left.y + h * 0.16, w * 0.91, h * 0.68, h * 0.33);
    ctx.fill();
    setFont(ctx, 900, h * 0.53);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#25738E';
    ctx.fillText('PocketParty', cx, cy, w * 0.7);
    this._drawStar(ctx, left.x + w * 0.135, cy, h * 0.17, HUD.cyan);
    this._drawStar(ctx, right.x - w * 0.135, cy, h * 0.17, HUD.cyan);
    ctx.restore();
  }

  _drawLane(ctx, W, H, s) {
    const nearZ = Math.min(2.65, this.cam.z - 0.95);
    this._drawFloorStrip(ctx, W, H, -3.35, 3.35, -0.045, LANE_END_Z, nearZ, '#F1DEBE');
    for (const side of SIDES) {
      const x = side * 1.83;
      this._drawFloorStrip(ctx, W, H, x - GUTTER_EDGE, x + GUTTER_EDGE, -0.025, LANE_END_Z, nearZ, '#F5F4EB');
      this._drawFloorStrip(ctx, W, H, x - HALF_WIDTH, x + HALF_WIDTH, -0.014, LANE_END_Z, nearZ, '#EBD3AD');
    }

    const laneNearZ = Math.min(0, nearZ);
    this._drawFloorStrip(ctx, W, H, -GUTTER_EDGE, GUTTER_EDGE, -0.019, LANE_END_Z, laneNearZ, '#FAFEFF');
    for (const side of SIDES) {
      const outer = side * GUTTER_EDGE;
      const inner = side * (GUTTER_EDGE - 0.029);
      this._drawFloorStrip(ctx, W, H, Math.min(outer, inner), Math.max(outer, inner), 0, LANE_END_Z, laneNearZ, '#78CBDD');
      const lip = side * (HALF_WIDTH + 0.055);
      this._drawFloorStrip(ctx, W, H, Math.min(lip, side * HALF_WIDTH), Math.max(lip, side * HALF_WIDTH), -0.009, LANE_END_Z, laneNearZ, '#C7E5EC');
    }

    const { maple, sheen, deck } = this._palette;
    if (nearZ > 0) this._drawFloorStrip(ctx, W, H, -3.35, 3.35, 0, 0, nearZ, maple);
    this._drawFloorStrip(ctx, W, H, -HALF_WIDTH, HALF_WIDTH, 0, LANE_END_Z, laneNearZ, maple);
    this._drawFloorStrip(ctx, W, H, -HALF_WIDTH, HALF_WIDTH, 0.002, LANE_END_Z, HEADPIN_Z + 0.44, deck);
    this._drawFloorStrip(ctx, W, H, -0.38, -0.16, 0.003, LANE_END_Z, laneNearZ, sheen);
    this._drawFloorStrip(ctx, W, H, 0.11, 0.19, 0.003, LANE_END_Z, laneNearZ, sheen);

    ctx.strokeStyle = 'rgba(152, 101, 53, 0.18)';
    ctx.lineWidth = Math.max(0.7, s);
    ctx.beginPath();
    for (let i = -7; i <= 7; i++) {
      const x = i * HALF_WIDTH / 8;
      this._laneSeam(ctx, W, H, x, LANE_END_Z, nearZ);
    }
    if (nearZ > 0) {
      for (const side of SIDES) {
        for (let i = 1; i < 10; i++) this._laneSeam(ctx, W, H, side * (HALF_WIDTH + i * 0.14), 0, nearZ);
      }
    }
    ctx.stroke();

    if (nearZ >= 0) this._drawFloorStrip(ctx, W, H, -HALF_WIDTH, HALF_WIDTH, 0.008, -0.045, 0, '#AF7950');
    ctx.fillStyle = '#A57451';
    ctx.beginPath();
    for (let i = -3; i <= 3; i++) {
      const ax = i * 0.13;
      const az = -4.6 + Math.abs(i) * 0.22;
      if (az > nearZ) continue;
      const tip = this.project(ax, 0.008, az - 0.26, W, H);
      const left = this.project(ax - 0.032, 0.008, az, W, H);
      const right = this.project(ax + 0.032, 0.008, az, W, H);
      if (!tip || !left || !right) continue;
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(right.x, right.y);
      ctx.lineTo(left.x, left.y);
      ctx.closePath();
    }
    ctx.fill();
  }

  _laneSeam(ctx, W, H, x, farZ, nearZ) {
    const a = this.project(x, 0.005, farZ, W, H);
    const b = this.project(x, 0.005, nearZ, W, H);
    if (!a || !b) return;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }

  // The guide is the server's own prediction, so it stays accurate for every spin and angle
  _updateAimPath(x, angle, spin) {
    const aim = this._aim;
    if (x === aim.x && angle === aim.angle && spin === aim.spin) return aim;
    const path = predictBowlingPath(x, angle, spin);
    aim.x = x;
    aim.angle = angle;
    aim.spin = spin;
    aim.points = path.points;
    aim.gutter = path.gutter;
    return aim;
  }

  _drawAim(ctx, W, H, s, st) {
    const { points, gutter } = this._updateAimPath(st.aimX ?? 0, st.aimAngle ?? 0, st.previewSpin ?? 0);
    const count = points.length;
    if (count < 2) return;
    ctx.save();
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < count; i++) {
      const point = this.project(points[i][0], 0.024, points[i][1], W, H);
      if (!point) continue;
      if (started) ctx.lineTo(point.x, point.y);
      else ctx.moveTo(point.x, point.y);
      started = true;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(this._palette.dash);
    ctx.strokeStyle = HUD.white;
    ctx.lineWidth = Math.max(3, 7.2 * s);
    ctx.stroke();
    ctx.strokeStyle = gutter ? HUD.red : HUD.cyanDeep;
    ctx.lineWidth = Math.max(1.7, 4.3 * s);
    ctx.stroke();

    const t = (this.reducedMotion ? 0.999 : this.time * 0.68 % 1) * (count - 1);
    const i = Math.floor(t);
    const u = t - i;
    const a = points[i];
    const b = points[Math.min(i + 1, count - 1)];
    const dot = this.project(a[0] + (b[0] - a[0]) * u, 0.024, a[1] + (b[1] - a[1]) * u, W, H);
    if (dot) {
      const r = Math.max(2.4, 5.8 * s);
      ctx.setLineDash(SOLID_LINE);
      ctx.fillStyle = gutter ? HUD.red : HUD.cyan;
      ctx.strokeStyle = HUD.white;
      ctx.lineWidth = Math.max(1.1, 1.8 * s);
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, r, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawActors(ctx, W, H, st) {
    const phase = st.phase;
    let ball = (phase === ROLLING || phase === PIN_SETTLE) && st.ball?.visible !== false ? st.ball : null;
    if (ball?.inPlay) this._drawBallTrail(ctx, W, H, ball.inGutter);
    for (const pin of this._pinQueue) {
      if (ball && ball.z < pin.z) {
        this._drawBall(ctx, W, H, ball);
        ball = null;
      }
      this._drawPin(ctx, W, H, pin);
    }
    if (ball) this._drawBall(ctx, W, H, ball);

    const bowler = this._bowler;
    if (bowler && (phase === AIMING || (phase === ROLLING && bowler.swingTimer > 0))) {
      // Stand beside the line so the ball hand lines up with the guide. Step
      // through the release instead of sliding across the lane and vanishing.
      const side = bowler.handedness === 'left' ? -1 : 1;
      const x = (st.aimX ?? bowler.x) - side * 0.36;
      const progress = phase === AIMING ? 0 : 1 - clamp(bowler.swingTimer / bowler.swingDuration, 0, 1);
      ctx.save();
      ctx.globalAlpha = 1 - ease.outCubic(clamp((progress - 0.52) / 0.48, 0, 1));
      this._drawBowler(ctx, W, H, bowler, x, 0.23 - 0.32 * progress, phase, false, st.ball?.rotAngle);
      ctx.restore();
    } else if (phase === LOBBY || phase === MATCH_OVER) {
      const winners = st.winnerSeats;
      for (let i = 0; i < this._players.length; i++) {
        const player = this._players[i];
        const x = (i - (this._players.length - 1) / 2) * 0.98;
        const winner = phase === MATCH_OVER && (winners?.length ? winners.includes(player.seat) : st.winnerSeat === player.seat);
        this._drawBowler(ctx, W, H, player, x, 0.52, phase, winner);
      }
    }
  }

  _drawPin(ctx, W, H, pin) {
    const base = this.project(pin.x, 0, pin.z, W, H);
    if (!base) return;
    const h = PIN_HEIGHT * base.scale;
    const w = PIN_RADIUS * 1.9 * base.scale;
    this._drawShadow(ctx, base.x, base.y, w * 1.25, w * 0.49);

    ctx.save();
    ctx.translate(base.x, base.y);
    if (!pin.standing && pin.tilt > 0) {
      ctx.rotate(pin.tilt * Math.PI * 0.48 * Math.sign(pin.tiltDirX || 0.4));
    }
    ctx.scale(w, h);
    ctx.fillStyle = this._palette.pin;
    ctx.strokeStyle = '#A8BCC8';
    ctx.lineWidth = 0.036;
    ctx.beginPath();
    ctx.moveTo(-0.45, 0);
    ctx.bezierCurveTo(-0.83, -0.24, -0.5, -0.44, -0.28, -0.61);
    ctx.bezierCurveTo(-0.13, -0.73, -0.51, -0.91, -0.18, -0.983);
    ctx.quadraticCurveTo(0, -1.03, 0.18, -0.983);
    ctx.bezierCurveTo(0.51, -0.91, 0.13, -0.73, 0.28, -0.61);
    ctx.bezierCurveTo(0.5, -0.44, 0.83, -0.24, 0.45, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = HUD.red;
    ctx.beginPath();
    ctx.moveTo(-0.253, -0.735);
    ctx.quadraticCurveTo(0, -0.71, 0.253, -0.735);
    ctx.lineTo(0.248, -0.674);
    ctx.quadraticCurveTo(0, -0.645, -0.248, -0.674);
    ctx.closePath();
    ctx.moveTo(-0.266, -0.633);
    ctx.quadraticCurveTo(0, -0.603, 0.266, -0.633);
    ctx.lineTo(0.325, -0.575);
    ctx.quadraticCurveTo(0, -0.55, -0.325, -0.575);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    const twinkle = (this.time + (pin.id ?? 0) * 0.33) % 4.2;
    if (pin.standing && twinkle < 0.32) {
      const r = Math.max(1.5, w * 0.53) * Math.sin(twinkle / 0.32 * Math.PI);
      this._drawStar(ctx, base.x + w * 0.52, base.y - h * 0.87, r, HUD.white);
    }
  }

  _drawBallTrail(ctx, W, H, gutter) {
    ctx.save();
    ctx.strokeStyle = gutter ? HUD.red : HUD.cyan;
    ctx.lineCap = 'round';
    let previous = null;
    for (let i = 0; i < this.ballTrail.length; i++) {
      const sample = this.ballTrail[i];
      const point = this.project(sample.x, sample.y, sample.z, W, H);
      if (previous && point) {
        const opacity = i / this.ballTrail.length;
        ctx.globalAlpha = opacity * 0.28;
        ctx.lineWidth = Math.max(1.2, BALL_RADIUS * point.scale * opacity);
        ctx.beginPath();
        ctx.moveTo(previous.x, previous.y);
        ctx.lineTo(point.x, point.y);
        ctx.stroke();
      }
      previous = point;
    }
    ctx.restore();
  }

  _drawBall(ctx, W, H, ball) {
    const point = this.project(ball.x, ball.y, ball.z, W, H);
    if (!point) return;
    const r = Math.max(2.5, BALL_RADIUS * point.scale);
    const shadow = this.project(ball.x, 0.005, ball.z, W, H);
    if (shadow) this._drawShadow(ctx, shadow.x, shadow.y, r * 1.25, r * 0.54);
    this._drawBallFace(ctx, point.x, point.y, r, this._bowler, ball.rotAngle);
  }

  _drawBallFace(ctx, x, y, r, bowler, rotation = 0) {
    const seat = bowler?.seat ?? 0;
    const color = bowler?.color || HUD.seat[seat];
    let ink = this._ballGradients.get(seat);
    if (ink?.color !== color) {
      const gradient = ctx.createRadialGradient(-0.37, -0.41, 0.03, 0, 0, 1);
      gradient.addColorStop(0, tone(color, 0.44));
      gradient.addColorStop(0.45, color);
      gradient.addColorStop(1, tone(color, -0.29));
      ink = { color, gradient };
      this._ballGradients.set(seat, ink);
    }

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(r, r);
    ctx.fillStyle = ink.gradient;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.beginPath();
    ctx.ellipse(-0.37, -0.54, 0.24, 0.11, -0.45, 0, TAU);
    ctx.fill();

    ctx.rotate(rotation);
    ctx.fillStyle = 'rgba(33, 34, 45, 0.77)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.moveTo(0.35, -0.3);
    ctx.arc(0.23, -0.3, 0.12, 0, TAU);
    ctx.moveTo(0.57, -0.19);
    ctx.arc(0.46, -0.19, 0.11, 0, TAU);
    ctx.moveTo(0.38, 0.18);
    ctx.arc(0.24, 0.18, 0.14, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _drawBowler(ctx, W, H, player, x, z, phase, winner = false, rotation = 0) {
    const foot = this.project(x, 0, z, W, H);
    const top = this.project(x, 1.58, z, W, H);
    if (!foot || !top || foot.y - foot.scale * 1.8 > H) return;
    const s = foot.scale;
    const v = (foot.y - top.y) / 1.58;
    const beat = this.time + 0.59 * player.seat;
    const aiming = phase === AIMING;
    const rolling = phase === ROLLING;
    const friendly = phase === LOBBY || winner;
    const side = player.handedness === 'left' ? -1 : 1;
    const swing = rolling ? clamp(player.swingTimer / (player.swingDuration || 0.45), 0, 1) : 0;
    const bob = Math.sin(beat * 4.2) * 0.022 + (winner ? 0.34 * Math.max(0, Math.sin(beat * 6.7)) : 0);
    const color = player.color || HUD.seat[player.seat];
    const skin = player.skin || '#F8CDA2';
    const waving = friendly && (winner || beat % 3.1 < 1.75);

    this._drawShadow(ctx, foot.x, foot.y + s * 0.025, s * (0.39 - Math.max(0, bob) * 0.25), s * 0.125);
    const body = drawMii(ctx, {
      x: foot.x, y: foot.y, s, v,
      facing: aiming || rolling ? -1 : 1,
      color, skin, hair: player.hair, hairStyle: player.hairStyle,
      mood: winner || (phase === LOBBY && !waving) ? 'happy' : 'neutral',
      bob, blink: beat % 3.7 < 0.105,
      stride: rolling ? side * 0.8 * swing : 0,
      lean: rolling ? side * 0.58 * swing : 0
    });

    if (aiming) {
      const bx = foot.x + side * 0.36 * s;
      const by = body.shoulderY + 0.12 * v;
      const r = BALL_RADIUS * 1.32 * s;
      this._drawArm(ctx, foot.x - body.bodyW * 0.62, body.shoulderY, bx - r * 0.81, by + r * 0.4, s, color, skin);
      this._drawArm(ctx, foot.x + body.bodyW * 0.62, body.shoulderY, bx + r * 0.81, by + r * 0.21, s, color, skin);
      this._drawBallFace(ctx, bx, by, r, player, rotation);
    } else {
      const reachX = foot.x + side * (waving ? 0.5 + Math.sin(beat * 13) * 0.08 : 0.34 + swing * 0.31) * s;
      const reachY = body.shoulderY + (waving ? -0.33 : 0.26 - 0.69 * swing) * v;
      this._drawArm(ctx, foot.x - side * body.bodyW * 0.62, body.shoulderY, foot.x - side * 0.36 * s, body.hipY - 0.05 * v, s, color, skin);
      this._drawArm(ctx, foot.x + side * body.bodyW * 0.62, body.shoulderY, reachX, reachY, s, color, skin);
    }
  }

  _drawArm(ctx, shoulderX, shoulderY, x, y, s, color, skin) {
    ctx.strokeStyle = tone(color, -0.095);
    ctx.lineWidth = Math.max(1.5, 0.09 * s);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(shoulderX, shoulderY);
    ctx.quadraticCurveTo((shoulderX + x) / 2, Math.max(shoulderY, y) + 0.11 * s, x, y);
    ctx.stroke();
    drawHand(ctx, x, y, 0.072 * s, skin);
  }

  _updateParticles(dt) {
    let count = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const particle = this.particles[i];
      particle.life -= dt;
      if (particle.life <= 0) continue;
      if (particle.confetti) {
        particle.vx += Math.sin(this.time * 6 + i) * dt * 0.6;
        particle.vy = Math.max(-1.65, particle.vy - 4.5 * dt);
      } else {
        particle.vy -= 9.8 * dt;
      }
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.z += particle.vz * dt;
      if (particle.y > 0) this.particles[count++] = particle;
    }
    this.particles.length = count;
  }

  _drawParticles(ctx, W, H, s) {
    if (!this.particles.length) return;
    ctx.save();
    for (const particle of this.particles) {
      const p = this.project(particle.x, particle.y, particle.z, W, H);
      if (!p || p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > H + 20) continue;
      ctx.globalAlpha = Math.min(1, 2 * particle.life / particle.maxLife);
      const r = clamp(particle.size * p.scale, Math.max(1.2, 1.8 * s), Math.max(4, 11 * s));
      if (particle.confetti) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(this.time * 5 + particle.x);
        const flutter = 0.2 + Math.abs(Math.cos(this.time * 8 + particle.z)) * 0.55;
        ctx.fillStyle = particle.color;
        ctx.fillRect(-r, -r * flutter / 2, r * 2, r * flutter);
        ctx.restore();
      } else {
        this._drawStar(ctx, p.x, p.y, r, particle.color);
      }
    }
    ctx.restore();
  }

  _drawHud(ctx, W, H, s, st) {
    if (st.phase !== LOBBY) {
      this._drawScoreboard(ctx, s, st);
      drawRadar(ctx, W, s, st.lastShotMph);
      this._drawPinDiagram(ctx, W, s, st);
    }
    drawRoomCode(ctx, W, H, s, this.roomCode);
    const bowler = this._bowler;
    if (st.phase === AIMING && bowler && !st.countdown) {
      const color = HUD.seat[bowler.seat];
      if (this.pov === bowler.seat) {
        this._drawYourTurn(ctx, W, H, s, color, bowler.isHuman);
      } else if (bowler.isHuman) {
        drawPrompt(ctx, W, H, s, `${bowler.name}: swing or swipe up to roll`, this.time, color);
      }
    }
    drawCallout(ctx, W, H, s, st.callout, st.clock);
    drawCountdown(ctx, W, H, st, this.reducedMotion, this.pov);
  }

  _drawYourTurn(ctx, W, H, s, color, isHuman) {
    const w = 246 * s;
    const h = (isHuman ? 68 : 53) * s;
    const cx = W / 2;
    const y = H - h - 21 * s + Math.sin(this.time * 3.5) * 1.7 * s;
    const pop = ease.outBack((this.time - this._turnAt + 0.12) / 0.32);
    ctx.save();
    ctx.translate(cx, y + h / 2);
    ctx.scale(pop, pop);
    fillPanel(ctx, -w / 2, -h / 2, w, h, s, color);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = tone(color, -0.22);
    setFont(ctx, 900, 28 * s);
    ctx.fillText('Your turn!', 0, isHuman ? -11 * s : 0);
    if (isHuman) {
      ctx.fillStyle = HUD.ink;
      setFont(ctx, 800, 15 * s);
      ctx.fillText('Swing forward to bowl', 0, 15 * s);
    }
    ctx.restore();
  }

  _drawPinDiagram(ctx, W, s, st) {
    if (!st.pins || st.pins.length < 10) return;
    const w = 92 * s;
    const h = 76 * s;
    const x = W - HUD.pad * s - w;
    const y = (HUD.pad + (st.lastShotMph > 0 ? 66 : 0)) * s;
    ctx.save();
    fillPanel(ctx, x, y, w, h, s);
    ctx.strokeStyle = HUD.red;
    ctx.lineWidth = Math.max(0.8, 1.35 * s);
    for (let row = 0; row < 4; row++) {
      const count = 4 - row;
      const first = count * (count - 1) / 2;
      const py = y + (16 + row * 14.5) * s;
      for (let col = 0; col < count; col++) {
        const pin = st.pins[first + col];
        const standing = pin.standing && !pin.cleared;
        const px = x + w / 2 + (col - (count - 1) / 2) * 17 * s;
        ctx.fillStyle = standing ? HUD.white : HUD.edge;
        ctx.beginPath();
        ctx.arc(px, py, (standing ? 5.4 : 3.9) * s, 0, TAU);
        ctx.fill();
        if (standing) ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawScoreboard(ctx, s, st) {
    const x = HUD.pad * s;
    const y = HUD.pad * s;
    const w = 276 * s;
    ctx.save();
    fillPanel(ctx, x, y, w, (38 + this._players.length * 31) * s, s);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    setFont(ctx, 900, 14 * s);
    ctx.fillStyle = HUD.ink;
    ctx.fillText(`Frame ${st.currentFrame}/${st.totalFrames}`, x + 15 * s, y + 17 * s);
    setFont(ctx, 800, 12 * s);
    ctx.fillStyle = HUD.inkSoft;
    ctx.fillText(`Ball ${st.currentRoll}`, x + 106 * s, y + 17 * s);
    ctx.textAlign = 'center';
    ctx.fillText('Total', x + 241 * s, y + 17 * s);
    ctx.fillStyle = HUD.edge;
    ctx.fillRect(x + 14 * s, y + 29 * s, w - 28 * s, Math.max(0.7, s));

    for (let i = 0; i < this._players.length; i++) {
      const player = this._players[i];
      const ry = y + (34 + i * 31) * s;
      const active = player.seat === st.activeSeat && st.phase !== MATCH_OVER;
      const color = HUD.seat[player.seat];
      if (active) {
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.17;
        roundRect(ctx, x + 6 * s, ry, w - 12 * s, 27 * s, 8 * s);
        ctx.fill();
        ctx.globalAlpha = 1;
        roundRect(ctx, x + 7 * s, ry + 4 * s, 3 * s, 19 * s, 1.5 * s);
        ctx.fill();
      }
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x + 23 * s, ry + 13.5 * s, 4.6 * s, 0, TAU);
      ctx.fill();

      ctx.fillStyle = HUD.ink;
      ctx.textAlign = 'left';
      setFont(ctx, active ? 900 : 750, 16 * s);
      ctx.fillText(player.name, x + 36 * s, ry + 14 * s, 117 * s);
      const marks = player.frames?.[st.currentFrame - 1]?.display;
      ctx.textAlign = 'center';
      setFont(ctx, 850, 14 * s);
      for (let roll = 0; roll < 3; roll++) {
        const mark = marks?.[roll];
        if (mark) ctx.fillText(mark, x + (163 + roll * 16) * s, ry + 14 * s);
      }

      ctx.fillStyle = active ? HUD.white : HUD.silver;
      roundRect(ctx, x + 218 * s, ry + 2 * s, 46 * s, 23 * s, HUD.chipRadius * s);
      ctx.fill();
      ctx.fillStyle = HUD.ink;
      setFont(ctx, 900, 17 * s);
      ctx.fillText(String(player.totalScore ?? 0), x + 241 * s, ry + 14 * s);
    }
    ctx.restore();
  }

  _drawShadow(ctx, x, y, w, h) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(w, h);
    ctx.fillStyle = this._palette.shadow;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  _drawStar(ctx, x, y, r, color) {
    const inner = r * 0.22;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + inner, y - inner);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x + inner, y + inner);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - inner, y + inner);
    ctx.lineTo(x - r, y);
    ctx.lineTo(x - inner, y - inner);
    ctx.closePath();
    ctx.fill();
  }

  _drawFloorStrip(ctx, W, H, left, right, y, far, near, fill) {
    this._drawQuad(ctx, fill,
      this.project(left, y, far, W, H), this.project(right, y, far, W, H),
      this.project(right, y, near, W, H), this.project(left, y, near, W, H));
  }

  _drawQuad(ctx, fill, a, b, c, d) {
    if (!a || !b || !c || !d) return;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.closePath();
    ctx.fill();
  }
}
