// PocketParty Tennis renderer: a sunny grass court in glossy white/cyan Classic party
// sports style. One animation loop draws 1-4 tracked player views (automatic split
// screen) from a single shared, interpolated copy of the server simulation, so every
// view sees the same ball, players and effects. Works on TVs, Cast receivers and the
// AirPlay canvas capture (the HUD is painted into the canvas).
import { COURT, PHASE, SHOT_TYPES, TEAMS, clamp } from '../../shared/protocol.js';
import {
  HUD, Perspective, drawCallout, drawCountdown, drawPrompt, drawRadar, drawRoomCode, ease,
  fillPanel, fillPill, paintSplitBackdrop, roundRect, setFont, splitRects
} from './hud-theme.js';
import { drawTennisPlayer } from './tennis-player.js';

const TAU = Math.PI * 2;
const TENNIS_FORMAT = { one_game: 'QUICK MATCH', best_of_3: 'BEST OF 3', best_of_5: 'BEST OF 5' };
const TEAM_KEYS = ['blue', 'red'];
const TEAM_COLORS = [HUD.teamBlue, HUD.teamRed];
const TEAM_NAMES = ['Blue', 'Red'];
const SEAT_TAGS = ['P1', 'P2', 'P3', 'P4'];
const MAX_PARTICLES = 140;
const MAX_TRAIL = 26;
const TRAIL_LIFE = 0.32;
const POP_LIFE = 1.15;
const CONFETTI_COLORS = [HUD.cyan, HUD.gold, '#FF78A5', HUD.green, HUD.white, HUD.red];

// Default camera behind the near (Blue) baseline. Red views use the same numbers in
// mirrored view space (Perspective.flip), so every player plays "up" the screen.
const BACK_CAM = { x: 0, y: 6.9, z: 21.5, lookY: 0.55, lookZ: 2.5, fov: 47 };
const FOLLOW_DISTANCE = 4.65;
const FOLLOW_CAM = { x: 0, y: 3.15, z: 12 + FOLLOW_DISTANCE, lookY: 0.6, lookZ: 1 + FOLLOW_DISTANCE, fov: 48 };
const OVERVIEW_CAM = { x: 0, y: 10.5, z: 24, lookY: 0, lookZ: -1, fov: 40 };

// Scenery (view space: always drawn at the far end of whichever side you play from)
const FIELD_HALF_LENGTH = 18.4;
const BOARD_X = 9.4;
const STAND_X = 16.5;
const STRIPES = 16;
const GRASS = ['#5CBF4A', '#6BCB56'];
const SHIRTS = ['#34BEED', '#F0503C', '#FFC928', '#5CC24A', '#FFFFFF', '#F27A1A', '#8E5BC8', '#F25C9C'];
const SKINS = ['#FFE3C8', '#F8CDA2', '#E8AE7E', '#C88452', '#94593A'];
const CLOUDS = [
  { x: 0.06, y: 0.30, s: 1.0, v: 0.9 },
  { x: 0.40, y: 0.15, s: 0.72, v: 0.6 },
  { x: 0.68, y: 0.38, s: 1.2, v: 1.1 },
  { x: 1.02, y: 0.22, s: 0.86, v: 0.75 }
];

const LINE_Y = 0.012;
const { HALF_LENGTH: HL, SINGLES_HALF_WIDTH: SW, DOUBLES_HALF_WIDTH: DW, SERVICE_LINE_Z: SZ } = COURT;
// [x1, z1, x2, z2, half width] — axis aligned court markings
const COURT_LINES = [
  [-DW, -HL, DW, -HL, 0.05], [-DW, HL, DW, HL, 0.05],
  [-DW, -HL, -DW, HL, 0.04], [DW, -HL, DW, HL, 0.04],
  [-SW, -HL, -SW, HL, 0.035], [SW, -HL, SW, HL, 0.035],
  [-SW, -SZ, SW, -SZ, 0.035], [-SW, SZ, SW, SZ, 0.035],
  [0, -SZ, 0, SZ, 0.035],
  [0, -HL, 0, -HL + 0.3, 0.035], [0, HL - 0.3, 0, HL, 0.035]
];
const NET_POINTS = Array.from({ length: 29 }, (_, i) => {
  const u = i / 28;
  return {
    u,
    x: -COURT.NET_POST_X + u * COURT.NET_POST_X * 2,
    height: COURT.NET_CENTER_HEIGHT + (COURT.NET_POST_HEIGHT - COURT.NET_CENTER_HEIGHT) * ((u - 0.5) * 2) ** 2
  };
});
const TRAIL_COLORS = {
  [SHOT_TYPES.DRIVE]: '#FFFFFF',
  [SHOT_TYPES.TOPSPIN]: '#FFB34D',
  [SHOT_TYPES.SLICE]: '#7FDCFF',
  [SHOT_TYPES.LOB]: '#C9A2FF',
  [SHOT_TYPES.SMASH]: '#FF6A55',
  [SHOT_TYPES.ROCKET_SERVE]: '#FFC928',
  [SHOT_TYPES.SERVE]: '#FFF6A8',
  [SHOT_TYPES.VOLLEY]: '#9BEA7E'
};

const teamOfSeat = (seat) => (seat % 2 === 1 ? TEAMS.RED : TEAMS.BLUE);
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export class CourtRenderer {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.showEmbeddedHud = options.showEmbeddedHud ?? true;
    // 'auto' (one view per human), 'single' (one shared view) or a zero-based seat
    this.pov = options.pov ?? 'auto';
    this.roomCode = '';
    this._motionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    this.reducedMotion = Boolean(this._motionQuery?.matches);

    this.state = null;
    this.prevState = null;
    this.stateReceivedAt = performance.now();
    this.time = 0;
    this._stateAge = 0;

    // Interpolated copy of the latest snapshot that every view draws from
    this._disp = null;
    this._dispPlayers = [];
    this._playerCache = [];
    this._playerPos = [];
    this._bySeat = [null, null, null, null];
    this._humans = [];
    this._ballPos = { x: 0, y: 0, z: 0, ox: 0, oy: 0, oz: 0, ready: false };

    // The camera/projection of the view currently being drawn (public API for
    // tennis-player.js: project(), _view.flip, focusSeat, time, reducedMotion)
    this.cam = { ...BACK_CAM };
    this._view = new Perspective(0.45, 0.35, 1.12);
    this.focusSeat = null;
    this._slots = new Map();
    this._specKey = '';
    this._specs = [];
    this._globalRects = [];
    this._viewRects = [];
    this._tagRects = [];
    this._queue = [];
    this._hudMode = 'single';
    this._clusterRect = null;

    // Shared effects (simulated once per frame, drawn in every view)
    this.ballTrail = [];
    this.particles = [];
    this.bounceMarks = [];
    this._rings = [];
    this._pops = [];
    this._flash = 0;
    this.crowdCheer = 0;
    this._buildCrowd();

    this._raf = null;
    this._lastFrame = performance.now();
  }

  _buildCrowd() {
    this._shirtGroups = SHIRTS.map((color) => ({ color, list: [] }));
    this._headGroups = SKINS.map((color) => ({ color, list: [] }));
    this._crowd = [];
    for (let row = 0; row < 5; row++) {
      const count = 30;
      for (let i = 0; i < count; i++) {
        if ((i * 7 + row * 5) % 11 === 0) continue; // a few empty seats
        const sp = {
          x: -STAND_X + 0.7 + (i / (count - 1)) * (STAND_X * 2 - 1.4) + (row % 2) * 0.3,
          y: 1.42 + row * 0.8,
          z: -19.2 - row * 0.9,
          phase: (i * 0.7 + row * 1.3) % TAU,
          p: null
        };
        this._crowd.push(sp);
        this._shirtGroups[(i * 5 + row * 3) % SHIRTS.length].list.push(sp);
        this._headGroups[(i * 3 + row * 2) % SKINS.length].list.push(sp);
      }
    }
  }

  setRoomCode(code) {
    this.roomCode = code || '';
  }

  updateState(newState) {
    const prev = this.state;
    this.prevState = prev;
    this.state = newState;
    this.stateReceivedAt = performance.now();
    this._stateAge = 0;
    if (!newState) return;

    const phase = newState.phase;
    if (phase !== prev?.phase && (phase === PHASE.SERVE_READY || phase === PHASE.LOBBY)) {
      this.ballTrail.length = 0;
      this.bounceMarks.length = 0;
    }
    if (phase === PHASE.LOBBY && prev?.phase !== PHASE.LOBBY) {
      this.particles.length = 0;
      this._pops.length = 0;
    }

    // Keep what is on screen continuous: the gap between the displayed position
    // and the fresh snapshot becomes an offset that decays over a few frames.
    const b = newState.ball;
    const bp = this._ballPos;
    if (b && bp.ready) {
      const ox = bp.x - b.x;
      const oy = bp.y - b.y;
      const oz = bp.z - b.z;
      const keep = b.inPlay && ox * ox + oy * oy + oz * oz < 2.25;
      bp.ox = keep ? ox : 0;
      bp.oy = keep ? oy : 0;
      bp.oz = keep ? oz : 0;
    }
    for (const p of newState.players || []) {
      const pos = this._playerPos[p.seat];
      if (!pos?.ready) continue;
      const ox = pos.x - p.x;
      const oz = pos.z - p.z;
      const keep = ox * ox + oz * oz < 2.25;
      pos.ox = keep ? ox : 0;
      pos.oz = keep ? oz : 0;
    }
  }

  handleGameEvent(evt) {
    if (!evt) return;
    const calm = this.reducedMotion;
    if (evt.type === 'ball_hit') {
      const isPower = evt.shotType === SHOT_TYPES.SMASH || evt.shotType === SHOT_TYPES.ROCKET_SERVE;
      const color = isPower ? HUD.goldDeep : (evt.sweetSpot ? HUD.gold : HUD.white);
      const count = (isPower ? 24 : (evt.sweetSpot ? 16 : 9)) * (calm ? 0.5 : 1);
      this._spawnBurst(evt.x ?? 0, evt.y ?? 1, evt.z ?? 0, Math.round(count), color, isPower ? 6 : 3.6);
      this._rings.push({ x: evt.x ?? 0, y: evt.y ?? 1, z: evt.z ?? 0, born: this.time, color, life: 0.42, size: isPower ? 1.5 : 0.9 });
      if (isPower) {
        this.crowdCheer = Math.max(this.crowdCheer, 0.8);
        if (!calm) this._flash = Math.max(this._flash, 1);
      }
      if (this.showEmbeddedHud) this._spawnPop(evt);
    } else if (evt.type === 'ball_bounce') {
      const inB = evt.inBounds !== false;
      this._spawnDust(evt.x ?? 0, evt.z ?? 0, calm ? 4 : 8, inB);
      this.bounceMarks.push({ x: evt.x ?? 0, z: evt.z ?? 0, inBounds: inB, born: this.time });
      if (this.bounceMarks.length > 6) this.bounceMarks.shift();
    } else if (evt.type === 'net_cord' || evt.type === 'net_hit') {
      this._spawnBurst(evt.x ?? 0, evt.y ?? COURT.NET_CENTER_HEIGHT, 0, calm ? 4 : 8, HUD.white, 2.2);
    } else if (evt.type === 'point_over' || evt.type === 'game_over') {
      this.crowdCheer = Math.max(this.crowdCheer, 1);
    } else if (evt.type === 'match_over') {
      this.crowdCheer = 1.5;
      if (calm) return;
      this.particles.length = Math.min(this.particles.length, MAX_PARTICLES - 70);
      for (let i = 0; i < 70; i++) {
        const life = 2.8 + Math.random() * 1.0;
        this.particles.push({
          x: (Math.random() - 0.5) * 14,
          y: 4 + Math.random() * 5,
          z: (Math.random() - 0.5) * 16,
          vx: (Math.random() - 0.5) * 3,
          vy: -1.1 - Math.random() * 1.3,
          vz: (Math.random() - 0.5) * 3,
          color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          size: 0.14,
          life,
          maxLife: life,
          kind: 'confetti'
        });
      }
    }
  }

  _spawnBurst(x, y, z, count, color, speed) {
    const budget = Math.min(count, MAX_PARTICLES - this.particles.length);
    for (let i = 0; i < budget; i++) {
      const a = Math.random() * TAU;
      const elev = (Math.random() - 0.2) * Math.PI * 0.7;
      const sp = speed * (0.4 + Math.random() * 0.7);
      const life = 0.4 + Math.random() * 0.3;
      this.particles.push({
        x, y, z,
        vx: Math.cos(a) * Math.cos(elev) * sp,
        vy: Math.sin(elev) * sp + 1.5,
        vz: Math.sin(a) * Math.cos(elev) * sp,
        color: i % 3 === 0 ? HUD.white : color,
        size: 0.06 + Math.random() * 0.06,
        life,
        maxLife: life,
        kind: i % 4 === 0 ? 'star' : 'spark'
      });
    }
  }

  _spawnDust(x, z, count, inBounds) {
    const budget = Math.min(count, MAX_PARTICLES - this.particles.length);
    for (let i = 0; i < budget; i++) {
      const a = Math.random() * TAU;
      const sp = 0.6 + Math.random() * 1.1;
      const life = 0.35 + Math.random() * 0.25;
      this.particles.push({
        x, y: 0.04, z,
        vx: Math.cos(a) * sp,
        vy: 0.8 + Math.random() * 1.2,
        vz: Math.sin(a) * sp,
        color: inBounds ? (i % 2 ? '#E9F8D8' : '#B9E59A') : '#FFB3A8',
        size: 0.05 + Math.random() * 0.05,
        life,
        maxLife: life,
        kind: 'dust'
      });
    }
  }

  // Timing feedback for the human who just struck the ball.
  _spawnPop(evt) {
    const p = this.state?.players?.find((q) => q.seat === evt.seat);
    if (!p?.isHuman) return;
    let text;
    let color;
    let timing = null;
    if (evt.isServe) {
      text = evt.sweetSpot ? 'PERFECT!' : 'NICE SERVE';
      color = evt.sweetSpot ? HUD.gold : HUD.cyan;
    } else {
      timing = evt.timingOffset;
      if (evt.shotType === SHOT_TYPES.SMASH) { text = 'SMASH!'; color = HUD.red; }
      else if (evt.isLunge) { text = 'STRETCH!'; color = HUD.cyan; }
      else if (evt.sweetSpot) { text = 'PERFECT!'; color = HUD.gold; }
      else if (evt.timing === 'Early' || evt.timing === 'Late') { text = evt.timing.toUpperCase(); color = HUD.goldDeep; }
      else { text = 'NICE!'; color = HUD.green; }
    }
    this._pops.push({ seat: evt.seat, text, color, timing, born: this.time });
    if (this._pops.length > 6) this._pops.shift();
  }

  start() {
    if (this._raf) return;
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
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  // World -> screen for the view being drawn (mirrors x and z on Red views).
  project(wx, wy, wz, W, H) {
    return this._view.project(this.cam, wx, wy, wz, W, H);
  }

  // View-space projection for symmetric scenery (never mirrored).
  _raw(wx, wy, wz, W, H) {
    return this._view.raw(this.cam, wx, wy, wz, W, H);
  }

  render(dt = 0.016) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (!(W > 0 && H > 0)) return;
    dt = clamp(Number.isFinite(dt) ? dt : 0.016, 0, 0.1);
    if (this._motionQuery) this.reducedMotion = Boolean(this._motionQuery.matches);

    this.time += dt;
    this._stateAge += dt;
    this.crowdCheer = Math.max(0, this.crowdCheer - dt * 0.45);
    this._flash = Math.max(0, this._flash - dt * 4);

    const st = this._syncDisplay(dt);
    this._updateTrail(st);
    this._updateParticles(dt);

    const s = Math.min(W / 1280, H / 720);
    const specs = this._viewSpecs();
    const split = specs.length > 1;
    this._layoutSlots(specs, W, H, s, dt);
    this._computeGlobalRects(W, H, s, st, specs);

    if (split) paintSplitBackdrop(ctx, W, H);
    for (let i = 0; i < specs.length; i++) {
      this._renderView(ctx, this._slots.get(specs[i].key), st, dt, split, s, specs.length);
    }
    if (this.showEmbeddedHud && st) this._drawGlobalHud(ctx, W, H, s, st);
  }

  // ---------------------------------------------------------------------------
  // Shared simulation: snapshot interpolation and effects
  // ---------------------------------------------------------------------------

  _syncDisplay(dt) {
    const st = this.state;
    this._humans.length = 0;
    this._bySeat.fill(null);
    if (!st) {
      this._disp = null;
      return null;
    }
    const age = Math.min(this._stateAge, 0.12) * (st.playbackRate ?? 1);
    const decay = Math.exp(-dt * 14);
    const d = this._disp || (this._disp = { ball: {}, players: this._dispPlayers });
    for (const key in st) {
      if (key !== 'ball' && key !== 'players') d[key] = st[key];
    }
    d.clock = (st.clock ?? 0) + (st.phase === PHASE.LOBBY ? 0 : age);

    // Ball: extrapolate along its velocity (with gravity) until the next snapshot
    const b = st.ball || {};
    const db = d.ball;
    Object.assign(db, b);
    const bp = this._ballPos;
    bp.ox *= decay;
    bp.oy *= decay;
    bp.oz *= decay;
    const t = b.inPlay ? Math.min(age, 0.08) : 0;
    bp.x = (b.x ?? 0) + (b.vx || 0) * t + bp.ox;
    bp.y = Math.max(COURT.BALL_RADIUS, (b.y ?? 0) + (b.vy || 0) * t - 4.9 * t * t + bp.oy);
    bp.z = (b.z ?? 0) + (b.vz || 0) * t + bp.oz;
    bp.ready = true;
    db.x = bp.x;
    db.y = bp.y;
    db.z = bp.z;

    const players = st.players || [];
    const list = this._dispPlayers;
    list.length = players.length;
    const tp = Math.min(age, 0.08);
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const seat = p.seat ?? i;
      const dp = this._playerCache[seat] || (this._playerCache[seat] = {});
      Object.assign(dp, p);
      const pos = this._playerPos[seat] || (this._playerPos[seat] = { x: 0, z: 0, ox: 0, oz: 0, ready: false });
      pos.ox *= decay;
      pos.oz *= decay;
      pos.x = (p.x ?? 0) + (p.vx || 0) * tp + pos.ox;
      pos.z = (p.z ?? 0) + (p.vz || 0) * tp + pos.oz;
      pos.ready = true;
      dp.x = pos.x;
      dp.z = pos.z;
      dp.swingTimer = Math.max(0, (p.swingTimer || 0) - age);
      list[i] = dp;
      if (seat >= 0 && seat < 4) this._bySeat[seat] = dp;
      if (p.active && p.isHuman) this._humans.push(seat);
    }
    this._humans.sort((a, b2) => a - b2);
    return d;
  }

  _updateTrail(st) {
    const trail = this.ballTrail;
    const b = st?.ball;
    if (b?.inPlay && b.visible) {
      const last = trail[trail.length - 1];
      if (!last || Math.hypot(b.x - last.x, b.y - last.y, b.z - last.z) > 0.08) {
        trail.push({ x: b.x, y: b.y, z: b.z, t: this.time, shot: b.shotType });
      }
    }
    while (trail.length && (trail.length > MAX_TRAIL || this.time - trail[0].t > TRAIL_LIFE)) trail.shift();

    let n = 0;
    for (const r of this._rings) if (this.time - r.born < r.life) this._rings[n++] = r;
    this._rings.length = n;
    n = 0;
    for (const p of this._pops) if (this.time - p.born < POP_LIFE) this._pops[n++] = p;
    this._pops.length = n;
  }

  _updateParticles(dt) {
    let count = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const pt = this.particles[i];
      pt.life -= dt;
      if (pt.life <= 0) continue;
      if (pt.kind === 'confetti') pt.vx += Math.sin(this.time * 6 + i) * dt * 1.4;
      else pt.vy -= (pt.kind === 'dust' ? 4 : 9.8) * dt;
      pt.x += pt.vx * dt;
      pt.y = Math.max(0.02, pt.y + pt.vy * dt);
      pt.z += pt.vz * dt;
      this.particles[count++] = pt;
    }
    this.particles.length = count;
  }

  // ---------------------------------------------------------------------------
  // Layout: which views exist and where they sit
  // ---------------------------------------------------------------------------

  _viewSpecs() {
    const pov = this.pov;
    const humans = this._humans;
    const seat = typeof pov === 'number' ? pov : (typeof pov === 'string' && /^[0-3]$/.test(pov) ? Number(pov) : NaN);
    let key;
    if (Number.isInteger(seat) && seat >= 0 && seat < 4) key = `s${seat}`;
    else if (pov === 'single' || humans.length <= 1) key = humans.length === 1 ? `s${humans[0]}` : 'n';
    else key = humans.slice(0, 4).map((h) => `s${h}`).join(',') + (humans.length === 3 ? ',o' : '');
    if (key !== this._specKey) {
      this._specKey = key;
      this._specs = key.split(',').map((k) => (k === 'n'
        ? { key: 'neutral', seat: null, kind: 'neutral' }
        : k === 'o'
          ? { key: 'overview', seat: null, kind: 'overview' }
          : { key: `seat${k.slice(1)}`, seat: Number(k.slice(1)), kind: 'player' }));
    }
    return this._specs;
  }

  _layoutSlots(specs, W, H, s, dt) {
    const gap = specs.length > 1 ? Math.max(6, Math.round(10 * s)) : 0;
    const rects = splitRects(W, H, specs.length, gap);
    const fresh = this._slots.size === 0;
    // Resize with the canvas immediately on rotation. Only animate transitions
    // between layouts within the same canvas, otherwise the near player clips.
    const resized = W !== this._layoutWidth || H !== this._layoutHeight;
    this._layoutWidth = W;
    this._layoutHeight = H;
    const k = this.reducedMotion || resized ? 1 : 1 - Math.exp(-dt * 9);
    const used = new Set();
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const target = rects[i];
      used.add(spec.key);
      let slot = this._slots.get(spec.key);
      if (!slot) {
        const flip = spec.seat != null && teamOfSeat(spec.seat) === TEAMS.RED;
        const playerView = spec.kind === 'player';
        const overview = spec.kind === 'overview';
        const camera = playerView ? FOLLOW_CAM : overview ? OVERVIEW_CAM : BACK_CAM;
        slot = {
          ...spec,
          flip,
          persp: playerView ? new Perspective(0.405, 0.35, 0.94)
            : new Perspective(overview ? 0.42 : 0.45, 0.35, overview ? 1.25 : 1.12),
          base: { ...camera },
          cam: { ...camera },
          palette: {},
          rect: { ...target },
          fade: fresh || this.reducedMotion ? 1 : 0
        };
        this._slots.set(spec.key, slot);
      }
      slot.index = i;
      slot.right = specs.length > 1 && i % 2 === 1;
      const r = slot.rect;
      r.x += (target.x - r.x) * k;
      r.y += (target.y - r.y) * k;
      r.w += (target.w - r.w) * k;
      r.h += (target.h - r.h) * k;
      if (Math.abs(target.w - r.w) < 0.5 && Math.abs(target.x - r.x) < 0.5) Object.assign(r, target);
      slot.fade = Math.min(1, slot.fade + dt / 0.35);
    }
    for (const key of this._slots.keys()) if (!used.has(key)) this._slots.delete(key);
  }

  _updateCamera(slot, st, dt) {
    const calm = this.reducedMotion;
    const base = slot.base;
    const b = st?.ball;
    const sign = slot.flip ? -1 : 1;
    const bx = b?.visible ? sign * b.x : 0;
    let tx;
    let ty;
    let tz;
    let lookY;
    let lookZ;
    let fov;
    const p = slot.seat != null ? this._bySeat[slot.seat] : null;
    const follow = p && p.active !== false;
    const px = follow ? sign * p.x : 0;
    const pz = follow ? sign * p.z : 0;
    if (slot.kind === 'overview') {
      ({ y: ty, z: tz, lookY, lookZ, fov } = OVERVIEW_CAM);
      tx = (calm ? 0 : Math.sin(this.time * 0.18) * 1.1) + bx * 0.12;
    } else if (follow) {
      // Stay just behind the player. Open up a little on wide runs and at
      // the net, where a cross-court return can enter from the side.
      const atNet = clamp((10.5 - pz) / 8, 0, 1);
      const wide = clamp((Math.abs(px) - 3) / 5, 0, 1);
      const narrow = clamp((1.25 - slot.rect.w / slot.rect.h) * 2.5, 0, 1);
      // Only anticipate the first bounce. Chasing the projected second
      // bounce would zoom out just as the player makes contact.
      const landing = st.predictedLanding;
      const targetZ = !b.bounces && landing?.team === p.team ? sign * landing.z : 0;
      const deep = st.phase === PHASE.RALLY ? clamp(Math.max(targetZ, sign * b.z) - pz, 0, 8) : 0;
      tz = pz + FOLLOW_DISTANCE + atNet * 1.15 + wide * 0.65 + deep;
      ty = FOLLOW_CAM.y + atNet * 0.9 + narrow * 0.35 + deep * 0.38;
      lookY = FOLLOW_CAM.lookY;
      lookZ = tz - 11;
      fov = FOLLOW_CAM.fov + atNet * 5 + wide * 6;
      tx = px * 0.8 + (calm ? 0 : clamp((bx - px) * 0.11, -0.6, 0.6));
    } else {
      ({ y: ty, z: tz, lookY, lookZ, fov } = BACK_CAM);
      tx = (calm ? 0 : Math.sin(this.time * 0.25) * 0.5) + bx * 0.08;
    }

    const kx = 1 - Math.exp(-dt * (follow ? 8 : 5.2));
    const kz = 1 - Math.exp(-dt * (follow ? 6 : 4));
    base.x += (tx - base.x) * kx;
    base.y += (ty - base.y) * kz;
    base.z += (tz - base.z) * kz;
    base.lookY += (lookY - base.lookY) * kz;
    base.lookZ += (lookZ - base.lookZ) * kz;
    base.fov += (fov - base.fov) * kz;
    if (follow) {
      // Keep a sprinting player in frame even on a narrow split or after a
      // sudden direction change. Move the look target with the camera.
      base.x = clamp(base.x, px - 1.45, px + 1.45);
      const pullback = Math.max(0, pz + FOLLOW_DISTANCE + (base.y - FOLLOW_CAM.y) * 0.58 - base.z);
      base.z += pullback;
      base.lookZ += pullback;
    }

    const impulse = calm ? 0 : (st?.cameraImpulse || 0);
    const cam = slot.cam;
    cam.x = base.x + Math.sin(this.time * 47) * impulse * 0.1;
    cam.y = base.y + Math.sin(this.time * 39 + 1) * impulse * 0.06;
    cam.z = base.z;
    cam.lookY = base.lookY;
    cam.lookZ = base.lookZ;
    cam.fov = base.fov;
  }

  // ---------------------------------------------------------------------------
  // One view
  // ---------------------------------------------------------------------------

  _renderView(ctx, slot, st, dt, split, s, count) {
    const W = Math.max(1, Math.round(slot.rect.w));
    const H = Math.max(1, Math.round(slot.rect.h));
    slot.rx = Math.round(slot.rect.x);
    slot.ry = Math.round(slot.rect.y);
    const sv = split ? s * (count === 2 ? 0.9 : 0.74) : s;

    this._updateCamera(slot, st, dt);
    this._view = slot.persp;
    this.cam = slot.cam;
    this.focusSeat = slot.seat;
    slot.persp.flip = slot.flip;
    slot.persp.update(this.cam, W, H);

    ctx.save();
    ctx.translate(slot.rx, slot.ry);
    if (split) {
      roundRect(ctx, 0, 0, W, H, HUD.panelRadius * s);
      ctx.clip();
    }

    this._drawScenery(ctx, W, H, sv, slot);
    this._drawCourt(ctx, W, H, sv);
    this._layoutViewHud(ctx, W, H, sv, st, slot, split);
    if (st) {
      this._drawGroundCues(ctx, W, H, sv, st, slot);
      this._drawActors(ctx, W, H, sv, st, slot);
    }
    this._drawRings(ctx, W, H, sv);
    this._drawParticles(ctx, W, H);
    if (st) {
      this._drawTags(ctx, W, H, sv, st, slot);
      if (this.showEmbeddedHud) this._drawPops(ctx, W, H, sv, slot);
    }
    if (this._flash > 0) {
      ctx.fillStyle = `rgba(255, 255, 255, ${(this._flash * 0.2).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (this.showEmbeddedHud && st) this._drawViewHud(ctx, W, H, sv, st, slot);
    if (slot.fade < 1) {
      ctx.fillStyle = `rgba(255, 255, 255, ${(1 - ease.outCubic(slot.fade)).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();

    if (split) {
      ctx.save();
      ctx.strokeStyle = HUD.white;
      ctx.lineWidth = Math.max(2, 3 * s);
      roundRect(ctx, slot.rx, slot.ry, W, H, HUD.panelRadius * s);
      ctx.stroke();
      ctx.strokeStyle = slot.seat != null ? HUD.seat[slot.seat] : HUD.edge;
      ctx.lineWidth = Math.max(1.5, 2.5 * s);
      const inset = 2.5 * s;
      roundRect(ctx, slot.rx + inset, slot.ry + inset, W - inset * 2, H - inset * 2, HUD.panelRadius * s - inset);
      ctx.stroke();
      ctx.restore();
    }
  }

  _poly(ctx, fill, a, b, c, d) {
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

  _palette(ctx, slot, W, H) {
    const pal = slot.palette;
    if (pal.W === W && pal.H === H) return pal;
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.5);
    sky.addColorStop(0, '#3AA6F2');
    sky.addColorStop(0.62, '#8CD4FA');
    sky.addColorStop(1, '#DDF4FF');
    const sun = ctx.createRadialGradient(W * 0.82, H * 0.06, 0, W * 0.82, H * 0.06, H * 0.34);
    sun.addColorStop(0, 'rgba(255, 255, 238, 0.95)');
    sun.addColorStop(0.16, 'rgba(255, 249, 205, 0.6)');
    sun.addColorStop(1, 'rgba(255, 249, 205, 0)');
    const shade = ctx.createLinearGradient(0, H * 0.55, 0, H);
    shade.addColorStop(0, 'rgba(18, 70, 24, 0)');
    shade.addColorStop(1, 'rgba(18, 70, 24, 0.16)');
    const board = ctx.createLinearGradient(0, H * 0.2, 0, H * 0.5);
    board.addColorStop(0, '#5ED0F7');
    board.addColorStop(1, HUD.cyanDeep);
    Object.assign(pal, { W, H, sky, sun, shade, board });
    return pal;
  }

  _drawScenery(ctx, W, H, sv, slot) {
    const pal = this._palette(ctx, slot, W, H);
    const v = this._view;
    const horizon = v.midY + (v.sinP / v.cosP) * v.focal;
    const calm = this.reducedMotion;

    // Sunny sky, sun glow and drifting clouds
    if (horizon > 0) {
      ctx.fillStyle = pal.sky;
      ctx.fillRect(0, 0, W, horizon + 2);
      ctx.fillStyle = pal.sun;
      ctx.fillRect(0, 0, W, horizon + 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      const span = W * 1.4;
      for (const c of CLOUDS) {
        const drift = calm ? 0 : this.time * c.v * W * 0.008;
        const x = ((c.x * W + drift - this.cam.x * W * 0.01) % span + span) % span - W * 0.2;
        const y = horizon * c.y;
        const r = Math.max(4, H * 0.045 * c.s);
        ctx.moveTo(x + r, y);
        ctx.ellipse(x, y, r * 1.5, r * 0.8, 0, 0, TAU);
        ctx.moveTo(x + r * 1.7, y + r * 0.2);
        ctx.ellipse(x + r * 1.1, y + r * 0.2, r * 1.1, r * 0.62, 0, 0, TAU);
        ctx.moveTo(x - r * 0.5, y - r * 0.3);
        ctx.ellipse(x - r * 1.1, y + r * 0.15, r, r * 0.58, 0, 0, TAU);
      }
      ctx.fill();

      // Rolling hills and a tree line on the horizon
      const phase = this.cam.x * 0.05 + (slot.flip ? 2.1 : 0);
      ctx.fillStyle = '#A6DE8E';
      ctx.beginPath();
      ctx.moveTo(0, horizon + 1);
      for (let i = 0; i <= 24; i++) {
        const u = i / 24;
        ctx.lineTo(u * W, horizon - H * (0.05 + 0.025 * Math.sin(u * 5.3 + phase) + 0.012 * Math.sin(u * 13 + phase * 2)));
      }
      ctx.lineTo(W, horizon + 1);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#4FAE57';
      ctx.beginPath();
      ctx.moveTo(0, horizon + 1);
      for (let i = 0; i <= 40; i++) {
        const u = i / 40;
        ctx.lineTo(u * W, horizon - H * (0.018 + 0.012 * Math.abs(Math.sin(u * 31 + phase * 3))));
      }
      ctx.lineTo(W, horizon + 1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#74C254';
    ctx.fillRect(0, Math.max(0, horizon), W, H);

    this._drawTrees(ctx, W, H);
    this._drawStand(ctx, W, H, sv, pal);
    this._drawSideStands(ctx, W, H, sv);
  }

  _drawTrees(ctx, W, H) {
    for (const [color, dy, dr] of [['#3E9C4C', 0, 1], ['#5BBA5E', 0.35, 0.62]]) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < 15; i++) {
        const x = -23 + i * 3.3;
        const p = this._raw(x, 8.6 + (i % 3) * 0.6 + dy, -27.5, W, H);
        if (!p) continue;
        const r = 2.1 * dr * p.scale;
        ctx.moveTo(p.x - r * 0.25 + r, p.y);
        ctx.arc(p.x - r * 0.25 * (dr < 1 ? 1 : 0), p.y, r, 0, TAU);
      }
      ctx.fill();
    }
  }

  _drawStand(ctx, W, H, sv, pal) {
    const X = STAND_X;
    const r = (x, y, z) => this._raw(x, y, z, W, H);
    // Back wall and seating slope
    this._poly(ctx, '#F4F8FA', r(-X, 7.6, -24), r(X, 7.6, -24), r(X, 5.3, -23.8), r(-X, 5.3, -23.8));
    this._poly(ctx, '#D9E5EC', r(-X, 5.4, -23.8), r(X, 5.4, -23.8), r(X, 1.15, -18.9), r(-X, 1.15, -18.9));
    for (let i = 0; i < 6; i += 2) {
      const y0 = 1.15 + i * 0.72;
      const z0 = -18.9 - i * 0.8;
      this._poly(ctx, '#EDF3F7', r(-X, y0 + 0.72, z0 - 0.8), r(X, y0 + 0.72, z0 - 0.8), r(X, y0, z0), r(-X, y0, z0));
    }
    this._drawCrowd(ctx, W, H);

    // Glossy cyan sponsor board with a white rail
    const tl = r(-X, 1.15, -18.7);
    const tr = r(X, 1.15, -18.7);
    const br = r(X, 0, -18.7);
    const bl = r(-X, 0, -18.7);
    this._poly(ctx, pal.board, tl, tr, br, bl);
    this._poly(ctx, HUD.white, tl, tr, r(X, 1.0, -18.7), r(-X, 1.0, -18.7));
    const mid = r(0, 0.52, -18.65);
    if (mid && mid.scale > 2) {
      ctx.save();
      ctx.fillStyle = HUD.white;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      setFont(ctx, 900, Math.max(6, 0.62 * mid.scale));
      ctx.fillText('POCKETPARTY', mid.x, mid.y, 9 * mid.scale);
      setFont(ctx, 800, Math.max(5, 0.46 * mid.scale));
      for (const sx of [-10.5, 10.5]) {
        const q = r(sx, 0.52, -18.65);
        if (q) ctx.fillText('TENNIS', q.x, q.y, 4 * q.scale);
      }
      ctx.restore();
    }

    // Canopy roof and its pillars
    const ca = r(-X - 0.6, 7.2, -21.4);
    const cb = r(X + 0.6, 7.2, -21.4);
    ctx.strokeStyle = '#F7FAFC';
    ctx.lineCap = 'round';
    for (const px of [-X * 0.62, X * 0.62]) {
      const top = r(px, 7.2, -21.4);
      const bot = r(px, 3.4, -21.4);
      if (!top || !bot) continue;
      ctx.lineWidth = Math.max(1, 0.2 * top.scale);
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(bot.x, bot.y);
      ctx.stroke();
    }
    this._poly(ctx, HUD.white, r(-X - 0.6, 7.9, -24.2), r(X + 0.6, 7.9, -24.2), cb, ca);
    if (ca && cb) {
      ctx.strokeStyle = HUD.cyanDeep;
      ctx.lineWidth = Math.max(1.5, 0.16 * ca.scale);
      ctx.beginPath();
      ctx.moveTo(ca.x, ca.y);
      ctx.lineTo(cb.x, cb.y);
      ctx.stroke();
    }
  }

  _drawCrowd(ctx, W, H) {
    const calm = this.reducedMotion;
    const cheer = calm ? 0 : this.crowdCheer;
    const amp = cheer * 0.32;
    const speed = 5 + cheer * 9;
    for (const sp of this._crowd) {
      const hop = amp > 0
        ? Math.abs(Math.sin(this.time * speed + sp.phase)) * amp
        : (calm ? 0 : Math.sin(this.time * 1.6 + sp.phase) * 0.025);
      sp.p = this._raw(sp.x, sp.y + hop, sp.z, W, H);
    }
    for (const g of this._shirtGroups) {
      ctx.fillStyle = g.color;
      ctx.beginPath();
      for (const { p } of g.list) {
        if (!p) continue;
        const rr = Math.max(1, 0.27 * p.scale);
        ctx.moveTo(p.x + rr, p.y + rr * 0.9);
        ctx.ellipse(p.x, p.y + rr * 0.9, rr, rr * 1.1, 0, 0, TAU);
      }
      ctx.fill();
    }
    for (const g of this._headGroups) {
      ctx.fillStyle = g.color;
      ctx.beginPath();
      for (const { p } of g.list) {
        if (!p) continue;
        const rr = Math.max(0.8, 0.17 * p.scale);
        ctx.moveTo(p.x + rr, p.y - rr * 0.5);
        ctx.arc(p.x, p.y - rr * 0.5, rr, 0, TAU);
      }
      ctx.fill();
    }
  }

  _drawSideStands(ctx, W, H, sv) {
    const zNear = Math.min(FIELD_HALF_LENGTH, this.cam.z - 2.2);
    const r = (x, y, z) => this._raw(x, y, z, W, H);
    for (const side of [-1, 1]) {
      const xb = side * BOARD_X;
      const xs = side * (BOARD_X + 0.3);
      const xt = side * 14.5;
      this._poly(ctx, '#E2ECF2', r(xs, 0.95, -18.6), r(xt, 3.7, -18.6), r(xt, 3.7, zNear), r(xs, 0.95, zNear));
      ctx.strokeStyle = HUD.white;
      ctx.lineWidth = Math.max(1, 1.4 * sv);
      ctx.beginPath();
      for (let k = 1; k <= 3; k++) {
        const u = k / 4;
        const a = r(xs + (xt - xs) * u, 0.95 + 2.75 * u, -18.6);
        const b = r(xs + (xt - xs) * u, 0.95 + 2.75 * u, zNear);
        if (!a || !b) continue;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      let i = 0;
      for (let z0 = -18.4; z0 < zNear; z0 += 3.07, i++) {
        const z1 = Math.min(z0 + 3.07, zNear);
        this._poly(ctx, i % 2 ? '#FFFFFF' : HUD.cyan, r(xb, 0.95, z0), r(xb, 0.95, z1), r(xb, 0, z1), r(xb, 0, z0));
      }
      const a = r(xb, 0.95, -18.4);
      const b = r(xb, 0.95, zNear);
      if (a && b) {
        ctx.strokeStyle = HUD.cyanDeep;
        ctx.lineWidth = Math.max(1, 1.6 * sv);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }

  _drawCourt(ctx, W, H, sv) {
    const zMax = Math.min(FIELD_HALF_LENGTH, this.cam.z - 1.1);
    const r = (x, y, z) => this._raw(x, y, z, W, H);
    const band = (FIELD_HALF_LENGTH * 2) / STRIPES;
    for (let i = 0; i < STRIPES; i++) {
      const z0 = -FIELD_HALF_LENGTH + i * band;
      if (z0 >= zMax) break;
      const z1 = Math.min(z0 + band, zMax);
      this._poly(ctx, GRASS[i % 2], r(-BOARD_X, 0, z0), r(BOARD_X, 0, z0), r(BOARD_X, 0, z1), r(-BOARD_X, 0, z1));
    }

    // Worn baseline patches where the players stand
    ctx.fillStyle = 'rgba(214, 206, 132, 0.33)';
    ctx.beginPath();
    for (const zc of [-HL - 0.6, HL + 0.6]) {
      if (zc + 0.8 > zMax) continue;
      const e = this._groundEllipse(zc < 0 ? 0 : 0, zc, 1.6, 0.8, true, W, H);
      if (!e) continue;
      ctx.moveTo(e.x + e.rx, e.y);
      ctx.ellipse(e.x, e.y, e.rx, e.ry, 0, 0, TAU);
    }
    ctx.fill();

    // Crisp white lines (true-perspective quads, outlined so far lines never vanish)
    ctx.beginPath();
    for (const [x1, z1, x2, z2, hw] of COURT_LINES) this._linePath(ctx, W, H, x1, z1, x2, z2, hw, zMax);
    ctx.fillStyle = HUD.white;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = Math.max(0.75, 0.8 * sv);
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Fresh bounce marks (world space)
    let marks = 0;
    for (const m of this.bounceMarks) {
      const age = this.time - m.born;
      if (age > 1.4) continue;
      this.bounceMarks[marks++] = m;
      const e = this._groundEllipse(m.x, m.z, 0.14 + (this.reducedMotion ? 0.2 : age * 0.5), null, false, W, H);
      if (!e) continue;
      const alpha = 1 - age / 1.4;
      ctx.strokeStyle = m.inBounds ? `rgba(255, 255, 255, ${(alpha * 0.9).toFixed(3)})` : `rgba(240, 80, 60, ${(alpha * 0.95).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.5, 2.6 * sv);
      ctx.beginPath();
      ctx.ellipse(e.x, e.y, e.rx, e.ry, 0, 0, TAU);
      ctx.stroke();
    }
    this.bounceMarks.length = marks;

    // Net shadow on the grass
    const P = COURT.NET_POST_X;
    this._poly(ctx, 'rgba(20, 70, 25, 0.22)',
      this.project(-P, 0.005, 0, W, H), this.project(P, 0.005, 0, W, H),
      this.project(P, 0.005, 0.8, W, H), this.project(-P, 0.005, 0.8, W, H));

    ctx.fillStyle = this._slotPaletteShade || 'rgba(0,0,0,0)';
  }

  _linePath(ctx, W, H, x1, z1, x2, z2, hw, zMax) {
    let a;
    let b;
    let c;
    let d;
    if (x1 === x2) {
      const zA = Math.min(z1, z2);
      const zB = Math.min(Math.max(z1, z2), zMax);
      if (zA >= zMax) return;
      a = this._raw(x1 - hw, LINE_Y, zA, W, H);
      b = this._raw(x1 + hw, LINE_Y, zA, W, H);
      c = this._raw(x1 + hw, LINE_Y, zB, W, H);
      d = this._raw(x1 - hw, LINE_Y, zB, W, H);
    } else {
      if (z1 + hw > zMax) return;
      a = this._raw(x1, LINE_Y, z1 - hw, W, H);
      b = this._raw(x2, LINE_Y, z1 - hw, W, H);
      c = this._raw(x2, LINE_Y, z1 + hw, W, H);
      d = this._raw(x1, LINE_Y, z1 + hw, W, H);
    }
    if (!a || !b || !c || !d) return;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.closePath();
  }

  // Screen ellipse of a circle lying on the ground (radius r, or rx/rz).
  _groundEllipse(x, z, r, rz, raw, W, H) {
    const proj = raw ? this._raw.bind(this) : this.project.bind(this);
    const c = proj(x, 0.015, z, W, H);
    const n = proj(x, 0.015, z - (rz ?? r), W, H);
    const f = proj(x, 0.015, z + (rz ?? r), W, H);
    if (!c || !n || !f) return null;
    return { x: c.x, y: c.y, rx: Math.max(0.5, r * c.scale), ry: Math.max(0.3, Math.abs(f.y - n.y) / 2) };
  }

  // ---------------------------------------------------------------------------
  // Actors
  // ---------------------------------------------------------------------------

  _drawGroundCues(ctx, W, H, sv, st, slot) {
    const b = st.ball;
    const calm = this.reducedMotion;

    // Predicted landing target (depth aid), strongest for the receiving side
    if (st.phase === PHASE.RALLY && st.predictedLanding && b?.inPlay) {
      const pulse = calm ? 1 : 0.88 + Math.sin(this.time * 12) * 0.12;
      const e = this._groundEllipse(st.predictedLanding.x, st.predictedLanding.z, 0.54 * pulse, null, false, W, H);
      if (e) {
        const mine = slot.seat == null || this._bySeat[slot.seat]?.team === st.predictedLanding.team;
        ctx.strokeStyle = mine ? '#F6FF72' : 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = Math.max(1.5, (mine ? 2.6 : 1.6) * sv);
        ctx.beginPath();
        ctx.ellipse(e.x, e.y, e.rx, e.ry, 0, 0, TAU);
        if (mine) {
          ctx.fillStyle = 'rgba(250, 255, 100, 0.24)';
          ctx.fill();
        }
        ctx.stroke();
      }
    }

    // Ball shadow straight below the ball
    if (b?.visible) {
      const e = this._groundEllipse(b.x, b.z, 0.13 + b.y * 0.015, null, false, W, H);
      if (e) {
        const fade = clamp(1 - b.y / 8.5, 0.25, 1);
        ctx.fillStyle = `rgba(20, 60, 25, ${(0.42 * fade).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(e.x, e.y, Math.max(2, e.rx), Math.max(1, e.ry), 0, 0, TAU);
        ctx.fill();
      }
    }

    // "That's you" ring in your own view, glowing gold when you can swing
    for (const p of st.players) {
      if (!p.active) continue;
      const own = p.seat === slot.seat;
      const strike = p.isHuman && p.swingCue && st.phase === PHASE.RALLY && (own || slot.seat == null);
      if (!own && !strike) continue;
      const pulse = strike && !calm ? 1 + Math.sin(this.time * 18) * 0.07 : 1;
      const e = this._groundEllipse(p.x, p.z, (strike ? 0.85 : 0.7) * pulse, null, false, W, H);
      if (!e) continue;
      ctx.strokeStyle = strike ? HUD.gold : HUD.seat[p.seat] || HUD.white;
      ctx.globalAlpha = strike ? 1 : 0.85;
      ctx.lineWidth = Math.max(1.5, (strike ? 3.4 : 2.4) * sv);
      ctx.beginPath();
      ctx.ellipse(e.x, e.y, e.rx, e.ry, 0, 0, TAU);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  _drawActors(ctx, W, H, sv, st, slot) {
    const flip = slot.flip;
    const q = this._queue;
    q.length = 0;
    for (const p of st.players) {
      if (p.active) q.push({ k: flip ? -p.z : p.z, kind: 0, p });
    }
    q.push({ k: -0.05, kind: 3, p: null });
    q.push({ k: 0, kind: 1, p: null });
    if (st.ball?.visible) {
      const depth = flip ? -st.ball.z : st.ball.z;
      // In a close player view the avatar can cover the incoming ball and
      // its timing ring. Keep both readable once the ball clears the net.
      q.push({ k: slot.kind === 'player' && depth > 0 ? Infinity : depth, kind: 2, p: null });
    }
    q.sort((a, b) => a.k - b.k);
    for (const item of q) {
      if (item.kind === 0) this._drawPlayer(ctx, W, H, sv, item.p, st, slot);
      else if (item.kind === 1) this._drawNet(ctx, W, H, sv, st.netWave || 0);
      else if (item.kind === 2) this._drawBall(ctx, W, H, sv, st, slot);
      else this._drawUmpire(ctx, W, H);
    }
  }

  _drawPlayer(ctx, W, H, sv, p, st, slot) {
    const foot = this.project(p.x, 0, p.z, W, H);
    if (!foot) return;
    let alpha = 1;
    if (p.seat !== slot.seat && foot.depth < 5.5) {
      // A partner right in front of the lens fades out instead of blocking the view
      alpha = clamp((foot.depth - 1.6) / 3.9, 0.12, 1);
    }
    if (alpha < 1) {
      ctx.save();
      ctx.globalAlpha = alpha;
    }
    drawTennisPlayer(ctx, W, H, p, st, this);
    if (alpha < 1) ctx.restore();
  }

  _drawUmpire(ctx, W, H) {
    const x = -(COURT.NET_POST_X + 1.0);
    const base = this.project(x, 0, 0, W, H);
    const seat = this.project(x, 1.9, 0, W, H);
    if (!base || !seat) return;
    const s = seat.scale;
    ctx.strokeStyle = '#F4F8FA';
    ctx.lineWidth = Math.max(1, 0.1 * s);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const dx of [-0.32, 0.32]) {
      ctx.moveTo(base.x + dx * base.scale, base.y);
      ctx.lineTo(seat.x + dx * 0.8 * s, seat.y);
    }
    ctx.stroke();
    ctx.fillStyle = '#2B4A6B';
    ctx.beginPath();
    ctx.ellipse(seat.x, seat.y - 0.32 * s, 0.26 * s, 0.36 * s, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#F8CDA2';
    ctx.beginPath();
    ctx.arc(seat.x, seat.y - 0.86 * s, 0.17 * s, 0, TAU);
    ctx.fill();
    ctx.fillStyle = HUD.white;
    ctx.fillRect(seat.x - 0.2 * s, seat.y - 1.02 * s, 0.4 * s, 0.08 * s);
    fillPanel(ctx, seat.x - 0.42 * s, seat.y - 0.06 * s, 0.84 * s, 0.22 * s, Math.max(0.05, s / 60));
  }

  _drawNet(ctx, W, H, sv, netWave) {
    const wave = this.reducedMotion ? 0 : netWave * 0.12;
    const sample = NET_POINTS.map(({ u, x, height }) => {
      const z = wave > 0 ? Math.sin(this.time * 42 + u * 10) * wave : 0;
      return { x, height, z, top: this.project(x, height, z, W, H), bottom: this.project(x, 0.03, z * 0.3, W, H) };
    });

    ctx.fillStyle = 'rgba(36, 48, 56, 0.36)';
    ctx.beginPath();
    for (const { top } of sample) if (top) ctx.lineTo(top.x, top.y);
    for (let i = sample.length - 1; i >= 0; i--) {
      const { bottom } = sample[i];
      if (bottom) ctx.lineTo(bottom.x, bottom.y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const { top, bottom } of sample) {
      if (!top || !bottom) continue;
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(bottom.x, bottom.y);
    }
    for (let r = 1; r <= 4; r++) {
      const frac = r / 5;
      let started = false;
      for (const { x, height, z } of sample) {
        const p = this.project(x, height * frac, z * frac, W, H);
        if (!p) continue;
        if (!started) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
        started = true;
      }
    }
    ctx.stroke();

    const mid = sample[14].top;
    const tape = Math.max(1.5, 0.07 * (mid?.scale || 20));
    ctx.strokeStyle = HUD.white;
    ctx.lineWidth = tape;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let started = false;
    for (const { top } of sample) {
      if (!top) continue;
      if (!started) ctx.moveTo(top.x, top.y);
      else ctx.lineTo(top.x, top.y);
      started = true;
    }
    ctx.stroke();
    const cBot = this.project(0, 0.02, 0, W, H);
    if (mid && cBot) {
      ctx.lineWidth = tape * 0.8;
      ctx.beginPath();
      ctx.moveTo(mid.x, mid.y);
      ctx.lineTo(cBot.x, cBot.y);
      ctx.stroke();
    }

    for (const sx of [-COURT.NET_POST_X, COURT.NET_POST_X]) {
      const top = this.project(sx, COURT.NET_POST_HEIGHT + 0.08, 0, W, H);
      const bot = this.project(sx, 0, 0, W, H);
      if (!top || !bot) continue;
      ctx.strokeStyle = HUD.edge;
      ctx.lineWidth = Math.max(3, 0.13 * top.scale);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bot.x, bot.y);
      ctx.lineTo(top.x, top.y);
      ctx.stroke();
      ctx.strokeStyle = HUD.white;
      ctx.lineWidth = Math.max(2, 0.09 * top.scale);
      ctx.stroke();
      ctx.fillStyle = HUD.cyanDeep;
      ctx.beginPath();
      ctx.arc(top.x, top.y, Math.max(2, 0.08 * top.scale), 0, TAU);
      ctx.fill();
    }
  }

  _drawBall(ctx, W, H, sv, st, slot) {
    const b = st.ball;
    const calm = this.reducedMotion;

    // Shot-coloured motion ribbon
    const trail = this.ballTrail;
    if (trail.length > 1 && b.inPlay) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = TRAIL_COLORS[b.shotType] || TRAIL_COLORS[SHOT_TYPES.DRIVE];
      let prev = this.project(trail[0].x, trail[0].y, trail[0].z, W, H);
      for (let i = 1; i < trail.length; i++) {
        const cur = this.project(trail[i].x, trail[i].y, trail[i].z, W, H);
        if (prev && cur) {
          const life = clamp(1 - (this.time - trail[i].t) / TRAIL_LIFE, 0, 1);
          const frac = i / trail.length;
          ctx.globalAlpha = life * frac * 0.75;
          ctx.lineWidth = Math.max(1, 0.12 * cur.scale * frac);
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.stroke();
        }
        prev = cur;
      }
      ctx.globalAlpha = 1;
    }

    const bp = this.project(b.x, b.y, b.z, W, H);
    if (!bp) return;
    const r = Math.max(this.showEmbeddedHud ? 3 : 5, 2.5 + 2.5 * sv, 0.15 * bp.scale);
    const blazing = b.inPlay && (b.shotType === SHOT_TYPES.SMASH || b.shotType === SHOT_TYPES.ROCKET_SERVE);
    if (blazing) {
      const glow = ctx.createRadialGradient(bp.x, bp.y, r * 0.5, bp.x, bp.y, r * 2.8);
      glow.addColorStop(0, 'rgba(255, 201, 40, 0.85)');
      glow.addColorStop(0.5, 'rgba(240, 80, 60, 0.4)');
      glow.addColorStop(1, 'rgba(240, 80, 60, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, r * 2.8, 0, TAU);
      ctx.fill();
    }
    const shine = ctx.createRadialGradient(bp.x - r * 0.35, bp.y - r * 0.4, r * 0.1, bp.x, bp.y, r);
    shine.addColorStop(0, '#FCFFC4');
    shine.addColorStop(0.45, HUD.ball);
    shine.addColorStop(1, '#AFC21E');
    ctx.fillStyle = shine;
    ctx.beginPath();
    ctx.arc(bp.x, bp.y, r, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(70, 90, 20, 0.45)';
    ctx.lineWidth = Math.max(1, r * 0.12);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = Math.max(1, r * 0.15);
    ctx.beginPath();
    ctx.arc(bp.x - r * 0.35, bp.y, r * 0.65, -0.8, 0.8);
    ctx.stroke();

    // Per-view timing cues: only the player who must act sees them
    const server = this._bySeat[st.serverSeat];
    if (st.phase === PHASE.SERVE_TOSS && (slot.seat === st.serverSeat || (slot.seat == null && server?.isHuman))) {
      const sw = clamp(b.sweetSpotWindow || 0, 0, 1);
      const hot = server?.swingCue;
      const ring = r * (1.5 + (1 - sw) * 3.2);
      ctx.strokeStyle = 'rgba(30, 50, 70, 0.25)';
      ctx.lineWidth = Math.max(2, 4.5 * sv);
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, ring, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = hot ? HUD.gold : HUD.white;
      ctx.lineWidth = Math.max(1.5, (hot ? 3.2 : 2.2) * sv);
      ctx.stroke();
      if (hot) this._swingPill(ctx, bp.x, bp.y - ring, sv, calm);
    } else if (st.phase === PHASE.RALLY && b.inPlay) {
      const focus = slot.seat != null ? this._bySeat[slot.seat] : null;
      const strike = focus
        ? focus.isHuman && focus.swingCue
        : slot.kind === 'neutral' && st.players.some((p) => p.active && p.isHuman && p.swingCue);
      if (strike) {
        const pulse = calm ? 1 : 0.88 + Math.sin(this.time * 20) * 0.12;
        const halo = Math.max(r * 2, 0.34 * bp.scale) * pulse;
        ctx.strokeStyle = HUD.gold;
        ctx.lineWidth = Math.max(2, 3 * sv);
        ctx.beginPath();
        ctx.arc(bp.x, bp.y, halo, 0, TAU);
        ctx.stroke();
        this._swingPill(ctx, bp.x, bp.y - halo, sv, calm);
      }
    }
  }

  _swingPill(ctx, x, y, sv, calm) {
    if (!this.showEmbeddedHud) sv = Math.max(sv, 1.05);
    const k = calm ? 1 : 1 + Math.sin(this.time * 14) * 0.05;
    const w = 74 * sv * k;
    const h = 24 * sv * k;
    x = clamp(x, w / 2 + 4, this._view.W - w / 2 - 4);
    y = clamp(y - 16 * sv, h / 2 + 4, this._view.H - h / 2 - 4);
    ctx.save();
    fillPill(ctx, x - w / 2, y - h / 2, w, h, HUD.gold);
    ctx.fillStyle = HUD.ink;
    setFont(ctx, 900, 14 * sv * k);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SWING!', x, y + sv, w - 8 * sv);
    ctx.restore();
  }

  _drawRings(ctx, W, H, sv) {
    for (const ring of this._rings) {
      const p = this.project(ring.x, ring.y, ring.z, W, H);
      if (!p) continue;
      const t = (this.time - ring.born) / ring.life;
      const rad = Math.max(1, (0.2 + ease.outCubic(t) * ring.size) * p.scale);
      ctx.globalAlpha = clamp(1 - t, 0, 1) * 0.85;
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = Math.max(1.5, (1 - t) * 0.12 * p.scale);
      ctx.beginPath();
      ctx.arc(p.x, p.y, rad, 0, TAU);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  _drawParticles(ctx, W, H) {
    for (let i = 0; i < this.particles.length; i++) {
      const pt = this.particles[i];
      const p = this.project(pt.x, pt.y, pt.z, W, H);
      if (!p) continue;
      ctx.globalAlpha = clamp(pt.life / pt.maxLife, 0, 1);
      ctx.fillStyle = pt.color;
      const sz = Math.max(1.5, pt.size * p.scale);
      if (pt.kind === 'confetti') {
        const a = this.time * 5 + i;
        const w = sz * Math.abs(Math.cos(a));
        ctx.fillRect(p.x - w, p.y - sz * 0.5, w * 2 + 0.5, sz);
      } else if (pt.kind === 'star') {
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - sz * 1.6);
        ctx.lineTo(p.x + sz * 0.5, p.y);
        ctx.lineTo(p.x, p.y + sz * 1.6);
        ctx.lineTo(p.x - sz * 0.5, p.y);
        ctx.closePath();
        ctx.moveTo(p.x - sz * 1.6, p.y);
        ctx.lineTo(p.x, p.y - sz * 0.5);
        ctx.lineTo(p.x + sz * 1.6, p.y);
        ctx.lineTo(p.x, p.y + sz * 0.5);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, sz, 0, TAU);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Name tags over everyone except the viewer's own player (shown in the chip).
  _drawTags(ctx, W, H, sv, st, slot) {
    const placed = this._tagRects;
    placed.length = 0;
    const hud = this._viewRects;
    for (const p of st.players) {
      if (!p.active || p.seat === slot.seat) continue;
      const head = this.project(p.x, 2.2, p.z, W, H);
      if (!head || head.depth < 3 || head.x < -40 || head.x > W + 40 || head.y < 0 || head.y > H) continue;
      const fs = Math.max(10, clamp(0.3 * head.scale, 10 * sv, 15 * sv));
      setFont(ctx, 850, fs);
      const serving = st.serverSeat === p.seat && (st.phase === PHASE.SERVE_READY || st.phase === PHASE.SERVE_TOSS);
      const tw = Math.min(160 * sv, ctx.measureText(p.name || SEAT_TAGS[p.seat]).width) + fs * (serving ? 2.3 : 1.3);
      const th = fs * 1.6;
      const rect = { x: head.x - tw / 2, y: head.y - th - fs * 0.4, w: tw, h: th };
      for (let tries = 0; tries < 3 && placed.some((o) => overlaps(o, rect)); tries++) rect.y -= th + 2 * sv;
      if (hud.some((o) => overlaps(o, rect))) continue;
      placed.push(rect);
      const color = HUD.seat[p.seat] || HUD.cyan;
      ctx.save();
      ctx.globalAlpha = clamp((head.depth - 3) / 2, 0, 1);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(head.x - fs * 0.35, rect.y + th - 1);
      ctx.lineTo(head.x + fs * 0.35, rect.y + th - 1);
      ctx.lineTo(head.x, rect.y + th + fs * 0.4);
      ctx.closePath();
      ctx.fill();
      fillPill(ctx, rect.x, rect.y, tw, th, color);
      ctx.fillStyle = HUD.white;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tx = head.x + (serving ? fs * 0.5 : 0);
      ctx.fillText(p.name || SEAT_TAGS[p.seat], tx, rect.y + th / 2 + sv, tw - fs);
      if (serving) {
        ctx.fillStyle = HUD.ball;
        ctx.beginPath();
        ctx.arc(rect.x + fs * 0.75, rect.y + th / 2, fs * 0.3, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  _drawPops(ctx, W, H, sv, slot) {
    const calm = this.reducedMotion;
    for (const pop of this._pops) {
      const own = pop.seat === slot.seat;
      if (!own && slot.kind !== 'neutral') continue;
      const age = this.time - pop.born;
      const p = this._bySeat[pop.seat];
      const head = p && this.project(p.x, 2.5, p.z, W, H);
      const ax = clamp(head ? head.x : W / 2, W * 0.18, W * 0.82);
      const ay = clamp(head ? head.y : H * 0.55, H * 0.2, H * 0.78);
      const k = calm ? 1 : ease.outBack(age / 0.3);
      const fade = clamp((POP_LIFE - age) / 0.3, 0, 1);
      const rise = calm ? 0 : age * 26 * sv;
      const size = (own ? 32 : 22) * sv;
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(ax, ay - rise);
      ctx.scale(k, k);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      setFont(ctx, 900, size);
      ctx.strokeStyle = 'rgba(30, 50, 70, 0.25)';
      ctx.lineWidth = size * 0.26;
      ctx.strokeText(pop.text, 0, size * 0.07);
      ctx.strokeStyle = HUD.white;
      ctx.lineWidth = size * 0.22;
      ctx.strokeText(pop.text, 0, 0);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, 0, 0);
      if (own && pop.timing != null) {
        // Early ... sweet spot ... late meter
        const w = 120 * sv;
        const h = 9 * sv;
        const y = size * 0.78;
        ctx.fillStyle = HUD.white;
        roundRect(ctx, -w / 2 - 3 * sv, y - 3 * sv, w + 6 * sv, h + 6 * sv, h);
        ctx.fill();
        ctx.fillStyle = HUD.silver;
        roundRect(ctx, -w / 2, y, w, h, h / 2);
        ctx.fill();
        ctx.fillStyle = HUD.green;
        roundRect(ctx, -w * 0.14, y, w * 0.28, h, h / 2);
        ctx.fill();
        ctx.fillStyle = pop.color;
        ctx.strokeStyle = HUD.white;
        ctx.lineWidth = Math.max(1, 2 * sv);
        ctx.beginPath();
        ctx.arc(pop.timing * w * 0.5, y + h / 2, h * 0.8, 0, TAU);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // HUD
  // ---------------------------------------------------------------------------

  _computeGlobalRects(W, H, s, st, specs) {
    const rects = this._globalRects;
    rects.length = 0;
    this._clusterRect = null;
    const split = specs.length > 1;
    const hasOverview = specs.some((v) => v.kind === 'overview');
    this._hudMode = !split ? 'single' : (hasOverview ? 'overview' : 'cluster');
    if (!this.showEmbeddedHud || !st) return;
    const pad = HUD.pad * s;
    const live = st.phase !== PHASE.LOBBY;
    if (this._hudMode === 'single') {
      if (live) rects.push({ x: pad, y: pad, w: 280 * s, h: (TENNIS_FORMAT[st.format] ? 112 : 92) * s });
      const rw = this._radarWidth(st);
      if (live && rw) rects.push({ x: W - pad - rw * s, y: pad, w: rw * s, h: 56 * s });
      if (this.roomCode) rects.push({ x: W - pad - 128 * s, y: H - pad - 38 * s, w: 128 * s, h: 41 * s });
    } else if (this._hudMode === 'cluster') {
      const w = 300 * s;
      let h = 58 * s;
      if (live && this._radarWidth(st)) h += 32 * s;
      if (this.roomCode) h += 34 * s;
      const y = specs.length === 2 ? 6 * s : (H - h) / 2;
      this._clusterRect = { x: (W - w) / 2, y, w, h };
      rects.push(this._clusterRect);
    }
  }

  _radarWidth(st) {
    const speed = st.lastShotMph > 0;
    const rally = st.rallyCount > 1;
    return speed && rally ? 150 : (speed || rally ? 84 : 0);
  }

  _promptFor(st, slot) {
    if (st.phase !== PHASE.SERVE_READY || st.countdown) return null;
    const srv = this._bySeat[st.serverSeat];
    if (!srv?.isHuman) return null;
    if (slot.kind === 'player') return slot.seat === srv.seat ? 'Tap or flick up to toss' : null;
    if (slot.kind === 'neutral') return `${srv.name} to serve — tap or flick up`;
    return null;
  }

  _layoutViewHud(ctx, W, H, sv, st, slot, split) {
    const rects = this._viewRects;
    rects.length = 0;
    slot.chip = null;
    slot.prompt = null;
    if (!this.showEmbeddedHud || !st) return;
    for (const g of this._globalRects) rects.push({ x: g.x - slot.rx, y: g.y - slot.ry, w: g.w, h: g.h });
    const pad = HUD.pad * sv;
    if (slot.kind === 'player') {
      const w = Math.min(W - pad * 2, 236 * sv);
      const h = 54 * sv;
      const x = split ? (slot.right ? W - pad - w : pad) : (W - w) / 2;
      slot.chip = { x, y: pad, w, h };
      rects.push(slot.chip);
    } else if (slot.kind === 'overview') {
      const live = st.phase !== PHASE.LOBBY;
      if (live) rects.push({ x: pad, y: pad, w: 280 * sv, h: 112 * sv });
      const rw = this._radarWidth(st);
      if (live && rw) rects.push({ x: W - pad - rw * sv, y: pad, w: rw * sv, h: 56 * sv });
      if (this.roomCode) rects.push({ x: W - pad - 128 * sv, y: H - pad - 38 * sv, w: 128 * sv, h: 41 * sv });
    }
    const text = this._promptFor(st, slot);
    if (text) {
      setFont(ctx, 800, 18 * sv);
      const w = Math.min(W - 40 * sv, Math.max(220 * sv, ctx.measureText(text).width + 64 * sv));
      slot.prompt = text;
      rects.push({ x: (W - w) / 2, y: H - 72 * sv, w, h: 52 * sv });
    }
  }

  _drawViewHud(ctx, W, H, sv, st, slot) {
    const calm = this.reducedMotion;
    if (slot.chip) this._drawSeatChip(ctx, slot.chip, sv, st, slot.seat);
    if (slot.kind === 'overview') {
      const live = st.phase !== PHASE.LOBBY;
      if (live) {
        this._drawScoreBug(ctx, HUD.pad * sv, HUD.pad * sv, sv, st);
        drawRadar(ctx, W, sv, st.lastShotMph, st.rallyCount);
      }
      drawRoomCode(ctx, W, H, sv, this.roomCode);
    }
    if (slot.prompt) drawPrompt(ctx, W, H, sv, slot.prompt, calm ? 0 : this.time, HUD.cyan);
  }

  _drawGlobalHud(ctx, W, H, s, st) {
    const live = st.phase !== PHASE.LOBBY;
    if (this._hudMode === 'single') {
      if (live) {
        this._drawScoreBug(ctx, HUD.pad * s, HUD.pad * s, s, st);
        drawRadar(ctx, W, s, st.lastShotMph, st.rallyCount);
      }
      drawRoomCode(ctx, W, H, s, this.roomCode);
    } else if (this._hudMode === 'cluster' && this._clusterRect) {
      this._drawCluster(ctx, this._clusterRect, s, st);
    }
    drawCallout(ctx, W, H, s, st.callout, st.clock, this.reducedMotion);
    drawCountdown(ctx, W, H, st, this.reducedMotion, this.pov);
  }

  _teamName(st, team) {
    let names = '';
    for (const p of st.players) {
      if (!p.active || p.team !== team) continue;
      names = names ? `${names} & ${p.name}` : p.name;
    }
    return names || TEAM_NAMES[team];
  }

  _drawScoreBug(ctx, x, y, s, st) {
    const w = 280 * s;
    const context = TENNIS_FORMAT[st.format];
    const h = (context ? 112 : 92) * s;
    const serverTeam = this._bySeat[st.serverSeat]?.team;
    ctx.save();
    fillPanel(ctx, x, y, w, h, s);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    setFont(ctx, 800, 10 * s);
    ctx.fillStyle = HUD.inkSoft;
    ctx.fillText('GAMES', x + w - 86 * s, y + 14 * s);
    ctx.fillText('POINTS', x + w - 35 * s, y + 14 * s);
    for (let i = 0; i < 2; i++) {
      const ry = y + (24 + i * 34) * s;
      const rh = 30 * s;
      ctx.fillStyle = TEAM_COLORS[i];
      roundRect(ctx, x + 10 * s, ry, 6 * s, rh, 3 * s);
      ctx.fill();
      ctx.fillStyle = HUD.ink;
      ctx.textAlign = 'left';
      setFont(ctx, 900, 16 * s);
      ctx.fillText(this._teamName(st, i), x + 24 * s, ry + rh / 2 + s, w - 158 * s);
      if (serverTeam === i) {
        ctx.fillStyle = HUD.ball;
        ctx.strokeStyle = 'rgba(70, 90, 20, 0.5)';
        ctx.lineWidth = Math.max(1, s);
        ctx.beginPath();
        ctx.arc(x + w - 122 * s, ry + rh / 2, 5.5 * s, 0, TAU);
        ctx.fill();
        ctx.stroke();
      }
      ctx.fillStyle = HUD.silver;
      roundRect(ctx, x + w - 106 * s, ry, 40 * s, rh, HUD.chipRadius * s);
      ctx.fill();
      ctx.strokeStyle = HUD.edge;
      ctx.lineWidth = Math.max(1, s);
      ctx.stroke();
      fillPill(ctx, x + w - 60 * s, ry, 50 * s, rh, TEAM_COLORS[i]);
      ctx.textAlign = 'center';
      setFont(ctx, 900, 18 * s);
      ctx.fillStyle = HUD.ink;
      ctx.fillText(String(st.games?.[i] ?? 0), x + w - 86 * s, ry + rh / 2 + s);
      ctx.fillStyle = HUD.white;
      ctx.fillText(String(st.scoreText?.[TEAM_KEYS[i]] ?? 0), x + w - 35 * s, ry + rh / 2 + s, 44 * s);
    }
    if (context) {
      ctx.fillStyle = HUD.edge;
      ctx.fillRect(x + 12 * s, y + 90 * s, w - 24 * s, Math.max(1, s));
      ctx.fillStyle = HUD.inkSoft;
      setFont(ctx, 800, 11 * s);
      ctx.textAlign = 'left';
      ctx.fillText(context, x + 14 * s, y + 101 * s);
      ctx.textAlign = 'right';
      ctx.fillText(st.mode === 'doubles' ? '2 VS 2' : '1 VS 1', x + w - 14 * s, y + 101 * s);
    }
    ctx.restore();
  }

  _drawCluster(ctx, rect, s, st) {
    const { x, y, w } = rect;
    const h = 58 * s;
    const serverTeam = this._bySeat[st.serverSeat]?.team;
    const live = st.phase !== PHASE.LOBBY;
    ctx.save();
    fillPanel(ctx, x, y, w, h, s);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 2; i++) {
      const cx = i === 0 ? x + 10 * s : x + w - 96 * s;
      fillPill(ctx, cx, y + 9 * s, 86 * s, 40 * s, TEAM_COLORS[i]);
      ctx.fillStyle = HUD.white;
      setFont(ctx, 900, 24 * s);
      ctx.fillText(String(st.scoreText?.[TEAM_KEYS[i]] ?? 0), cx + 43 * s, y + 30 * s, 76 * s);
      if (serverTeam === i && live) {
        ctx.fillStyle = HUD.ball;
        ctx.strokeStyle = HUD.white;
        ctx.lineWidth = Math.max(1, 2 * s);
        ctx.beginPath();
        ctx.arc(i === 0 ? cx + 8 * s : cx + 78 * s, y + 11 * s, 6 * s, 0, TAU);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.fillStyle = HUD.inkSoft;
    setFont(ctx, 800, 10 * s);
    ctx.fillText('GAMES', x + w / 2, y + 17 * s);
    ctx.fillStyle = HUD.ink;
    setFont(ctx, 900, 22 * s);
    ctx.fillText(`${st.games?.[0] ?? 0} – ${st.games?.[1] ?? 0}`, x + w / 2, y + 38 * s, 96 * s);

    let yy = y + h + 6 * s;
    if (live && this._radarWidth(st)) {
      const bits = [];
      if (st.rallyCount > 1) bits.push(`RALLY ${st.rallyCount}`);
      if (st.lastShotMph > 0) bits.push(`${st.lastShotMph} MPH`);
      const text = bits.join('  ·  ');
      setFont(ctx, 850, 12 * s);
      const tw = ctx.measureText(text).width + 28 * s;
      fillPanel(ctx, x + (w - tw) / 2, yy, tw, 26 * s, s);
      ctx.fillStyle = HUD.ink;
      ctx.fillText(text, x + w / 2, yy + 13 * s + s);
      yy += 32 * s;
    }
    if (this.roomCode) {
      const tw = 128 * s;
      fillPanel(ctx, x + (w - tw) / 2, yy, tw, 28 * s, s);
      ctx.textAlign = 'left';
      setFont(ctx, 700, 12 * s);
      ctx.fillStyle = HUD.inkSoft;
      ctx.fillText('Join', x + (w - tw) / 2 + 14 * s, yy + 14 * s + s);
      ctx.textAlign = 'right';
      setFont(ctx, 900, 17 * s);
      ctx.fillStyle = HUD.cyanDeep;
      ctx.fillText(this.roomCode, x + (w + tw) / 2 - 14 * s, yy + 14 * s + s, 70 * s);
    }
    ctx.restore();
  }

  // Own name, seat badge and own-team-first score for one player's view.
  _drawSeatChip(ctx, r, s, st, seat) {
    const p = this._bySeat[seat];
    const color = HUD.seat[seat] || HUD.cyan;
    const { x, y, w, h } = r;
    ctx.save();
    fillPanel(ctx, x, y, w, h, s, color);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const bx = x + 34 * s;
    const by = y + h / 2;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(bx, by, 16 * s, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.beginPath();
    ctx.ellipse(bx, by - 7 * s, 11 * s, 5 * s, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = HUD.white;
    setFont(ctx, 900, 13 * s);
    ctx.fillText(SEAT_TAGS[seat] || '', bx, by + s);

    const tx = x + 58 * s;
    const maxW = w - 68 * s;
    ctx.textAlign = 'left';
    ctx.fillStyle = HUD.ink;
    setFont(ctx, 900, 17 * s);
    ctx.fillText(p?.name || `Player ${seat + 1}`, tx, y + 19 * s, maxW);
    const ly = y + 39 * s;
    if (p && st.phase !== PHASE.LOBBY) {
      const own = p.team;
      const opp = 1 - own;
      const mine = String(st.scoreText?.[TEAM_KEYS[own]] ?? 0);
      const theirs = String(st.scoreText?.[TEAM_KEYS[opp]] ?? 0);
      let cx = tx;
      setFont(ctx, 900, 14 * s);
      ctx.fillStyle = TEAM_COLORS[own];
      ctx.fillText(mine, cx, ly);
      cx += ctx.measureText(mine).width;
      ctx.fillStyle = HUD.inkSoft;
      ctx.fillText(' – ', cx, ly);
      cx += ctx.measureText(' – ').width;
      ctx.fillStyle = TEAM_COLORS[opp];
      ctx.fillText(theirs, cx, ly);
      cx += ctx.measureText(theirs).width;
      setFont(ctx, 800, 12 * s);
      ctx.fillStyle = HUD.inkSoft;
      const games = `   Games ${st.games?.[own] ?? 0}–${st.games?.[opp] ?? 0}`;
      ctx.fillText(games, cx, ly, Math.max(0, tx + maxW - cx));
    } else {
      setFont(ctx, 800, 12 * s);
      ctx.fillStyle = HUD.inkSoft;
      ctx.fillText(p?.active ? `${TEAM_NAMES[p.team]} team` : 'Waiting to join', tx, ly, maxW);
    }
    ctx.restore();
  }
}
