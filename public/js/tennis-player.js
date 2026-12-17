// Tennis avatar painter: an animated, Wii-style Mii with floating hands, a physically
// driven racket, motion ribbons, reaction poses and a seat-coloured name tag.
//
//   drawTennisPlayer(ctx, W, H, p, st, renderer)
//
// `p` is one entry of the tennis snapshot's `players`, `st` the snapshot, and `renderer`
// supplies: project(x, y, z, W, H) -> {x, y, scale, depth} | null (already view-flipped),
// _view.flip (red point of view), time (seconds), focusSeat (seat the viewport belongs to)
// and reducedMotion. Optional: renderer.tagSafeBottom (px from the canvas bottom that name
// tags should stay clear of, e.g. a serve prompt).
//
// Animation state is kept per renderer + seat in a WeakMap and only advances when
// renderer.time moves forward, so drawing the same player into several split-screen
// viewports in one frame is safe. World-space data is stored, never screen-space.
import { PHASE, SEAT_COLORS, TEAMS, clamp } from '../../shared/protocol.js';
import { HUD, ease, roundRect, setFont } from './hud-theme.js';
import { drawHand, drawMii, tone } from './mii.js';

const TAU = Math.PI * 2;
const INK_DARK = '#1D2A35';
const OUTLINE = 'rgba(30, 40, 50, 0.32)';
const SKIN_FALLBACK = '#F8CDA2';

const lerp = (a, b, t) => a + (b - a) * t;
const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeInOut = (t) => {
  const u = sat(t);
  return u < 0.5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2;
};
const easeIn = (t) => sat(t) ** 2;
const blend = (out, a, b, t) => {
  for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
  return out;
};

// ---------------------------------------------------------------------------
// Racket poses. Vectors are [lat, y, fwd, ax, ay, az]:
//   hand offset: lat = towards the racket-hand side, y = height (m), fwd = towards the net
//   racket axis (handle -> head), same local frame.
// Off hand uses [lat, y, fwd].
// ---------------------------------------------------------------------------
const K_READY = [0.5, 1.0, 0.32, 0.22, 0.85, 0.5];
const K_LOW = [0.4, 0.85, 0.4, 0.1, 0.15, 0.95];
const K_TROPHY = [0.3, 1.85, -0.3, 0.2, 0.2, -0.95];
const K_VICTORY = [0.5, 2.1, 0.05, 0.2, 0.95, 0.15];
const K_PUMP = [0.55, 1.55, 0.2, 0.25, 0.9, 0.3];
const K_SLUMP = [0.32, 0.55, 0.12, 0.18, -0.9, 0.35];

const SWING_KEYS = {
  forehand: {
    wind: [0.95, 1.05, -0.25, 0.95, 0.15, -0.35],
    hit: [0.62, 0.95, 0.62, 0.12, 0.28, 0.95],
    follow: [-0.55, 1.5, 0.35, -0.9, 0.6, 0.25],
    contact: 0.2
  },
  backhand: {
    wind: [-0.55, 1.0, -0.1, -0.95, 0.2, -0.3],
    hit: [-0.3, 0.95, 0.65, -0.1, 0.28, 0.95],
    follow: [0.95, 1.45, 0.3, 0.9, 0.55, 0.3],
    contact: 0.2
  },
  overhead: {
    wind: [0.3, 1.85, -0.3, 0.2, 0.2, -0.95],
    hit: [0.15, 2.25, 0.15, 0.05, 0.97, 0.25],
    follow: [-0.4, 1.1, 0.65, -0.5, -0.6, 0.6],
    contact: 0.16
  }
};

const O_READY = [-0.45, 0.95, 0.2];
const O_LOW = [-0.3, 0.7, 0.3];
const O_TOSS = [-0.12, 2.25, 0.25];
const O_DROP = [-0.35, 0.9, 0.1];
const O_VICTORY = [-0.5, 2.05, 0.05];
const O_PUMP = [-0.4, 0.9, 0.1];
const O_SLUMP = [-0.32, 0.5, 0.05];

const RACKET = { butt: -0.08, throat: 0.3, base: 0.34, center: 0.62, tip: 0.9, half: 0.2 };
const TRAIL_LIFE = 0.28;
const TRAIL_MAX = 20;
const RECOVER = 0.26;

// Scratch buffers (single-threaded, reused every call).
const tmpA = [0, 0, 0, 0, 0, 0];
const tmpB = [0, 0, 0, 0, 0, 0];
const tmpO = [0, 0, 0];
const tmpO2 = [0, 0, 0];
const xfOut = { x: 0, y: 0 };

// ---------------------------------------------------------------------------
// Per-player animation state
// ---------------------------------------------------------------------------
const FX = new WeakMap();
const FALLBACK_OWNER = {};

function makeFx() {
  return {
    t: -1,
    init: false,
    svx: 0,
    svz: 0,
    moveAmt: 0,
    phase: 0,
    alpha: 1,
    alphaT: null,
    phaseName: '',
    phaseT0: 0,
    swingT0: -1,
    swingDur: 0.34,
    swingKind: 'forehand',
    swingPower: 0,
    prevTimer: 0,
    racket: [0, 0, 0, 0, 0, 0],
    off: [0, 0, 0],
    bob: 0,
    hop: 0,
    crouch: 0,
    handVel: [0, 0, 0],
    headPrev: null,
    wf: 0.8,
    trail: [],
    nameKey: '',
    nameFit: '',
    nameW: 0,
    flash: 0,
    gaze: 0
  };
}

function fxFor(renderer, seat) {
  const owner = renderer || FALLBACK_OWNER;
  let map = FX.get(owner);
  if (!map) {
    map = new Map();
    FX.set(owner, map);
  }
  let fx = map.get(seat);
  if (!fx) {
    fx = makeFx();
    map.set(seat, fx);
  }
  return fx;
}

/** Drop cached animation state (e.g. when a new match starts). */
export function resetTennisPlayerFx(renderer) {
  FX.delete(renderer || FALLBACK_OWNER);
}

function swingKind(side) {
  if (side === 'serve' || side === 'smash') return 'overhead';
  return side === 'backhand' ? 'backhand' : 'forehand';
}

function celebrationInfo(p, st) {
  // Returns { mode: 'win' | 'lose' | null, level: 0..1 }
  const phase = st?.phase;
  if (phase !== PHASE.POINT_OVER && phase !== PHASE.GAME_OVER && phase !== PHASE.MATCH_OVER) {
    return { mode: null, level: 0 };
  }
  const kind = st.callout?.kind;
  const text = st.callout?.text || '';
  const replay = kind === 'info' || (kind === 'fault' && /2ND SERVE/i.test(text));
  if (replay) return { mode: null, level: 0 };
  const winner = phase === PHASE.MATCH_OVER && st.winnerTeam >= 0 ? st.winnerTeam : st.lastPointTeam;
  if (winner !== TEAMS.BLUE && winner !== TEAMS.RED) return { mode: null, level: 0 };
  let level = phase === PHASE.MATCH_OVER ? 1 : phase === PHASE.GAME_OVER ? 0.75 : 0.4;
  if (phase === PHASE.POINT_OVER && (kind === 'ace' || kind === 'winner')) level = 0.6;
  return { mode: p.team === winner ? 'win' : 'lose', level };
}

function updateFx(fx, p, st, renderer, time, reduced) {
  const first = fx.t < 0;
  const gap = first ? 0 : time - fx.t;
  const dt = clamp(gap, 0, 0.1);
  fx.t = time;
  if (gap > 0.6) {
    fx.trail.length = 0;
    fx.headPrev = null;
  }

  const handSign = p.handedness === 'left' ? -1 : 1;
  const sideSign = p.team === TEAMS.BLUE ? 1 : -1;
  const L = handSign * sideSign;
  const F = -sideSign;

  // Phase bookkeeping for reaction timing
  if (st?.phase !== fx.phaseName) {
    fx.phaseName = st?.phase || '';
    fx.phaseT0 = time;
  }

  // Smoothed velocity and stride phase
  const vk = first ? 1 : 1 - Math.exp(-10 * dt);
  fx.svx += ((p.vx || 0) - fx.svx) * vk;
  fx.svz += ((p.vz || 0) - fx.svz) * vk;
  const speed = Math.hypot(fx.svx, fx.svz);
  fx.moveAmt += (sat(speed / 2.2) - fx.moveAmt) * (first ? 1 : 1 - Math.exp(-12 * dt));
  fx.phase += speed * dt * 3.1 + (speed < 0.3 ? 0 : dt * 2.5);

  // Swing detection: the engine resets swingTimer to swingDuration on every hit.
  const timer = p.prepared ? 0 : p.swingTimer || 0;
  const dur = p.swingDuration > 0 ? p.swingDuration : 0.34;
  if (timer > 0 && (fx.prevTimer <= 0 || timer > fx.prevTimer + 0.02)) {
    // The ball is already leaving the racket on the contact snapshot. A
    // prepared stroke has done its wind-up, so go straight into the hit.
    fx.swingKind = swingKind(p.swingSide);
    const contact = p.madeContact ? SWING_KEYS[fx.swingKind].contact : 0;
    fx.swingT0 = time - (dur - timer) - dur * contact;
    fx.swingDur = dur;
    fx.swingPower = p.swingPower || 0;
  }
  fx.prevTimer = timer;

  const rec = celebrationInfo(p, st);
  const since = time - fx.phaseT0;

  // ----- body motion: bob, hop, crouch -----
  const inZone = Boolean(p.swingCue || p.prepared || p.inStrikeZone);
  const lunge = Boolean(p.isLunge);
  const swingEl = fx.swingT0 >= 0 ? time - fx.swingT0 : 99;
  const swinging = swingEl < fx.swingDur + RECOVER;
  const targetCrouch = lunge ? 0.9 : inZone ? 0.55 : st?.phase === PHASE.RALLY ? 0.22 : 0;
  fx.crouch += (targetCrouch - fx.crouch) * (first ? 1 : 1 - Math.exp(-9 * dt));

  let hop = 0;
  if (!reduced && rec.mode === 'win') {
    const el = since - 0.12;
    if (el > 0) {
      const amp = 0.1 + 0.2 * rec.level;
      const decay = rec.level >= 1 ? 1 : Math.exp(-el * (rec.level >= 0.75 ? 0.35 : 1.1));
      hop = amp * Math.abs(Math.sin(el * 5.4)) * decay;
    }
  }
  fx.hop = hop;
  const breathing = reduced ? 0 : Math.sin(time * 2.4 + p.seat * 1.3) * 0.012;
  const runBob = reduced ? 0 : Math.abs(Math.sin(fx.phase)) * 0.075 * fx.moveAmt;
  fx.bob = breathing + runBob + hop - fx.crouch * 0.04;

  // ----- racket pose -----
  const toss = st?.phase === PHASE.SERVE_TOSS && st.serverSeat === p.seat;
  const serveReady = st?.phase === PHASE.SERVE_READY && st.serverSeat === p.seat;
  const roll = p.pose?.roll || 0;
  const pitch = p.pose?.pitch || 0;

  const base = tmpA;
  const baseOff = tmpO;
  if (rec.mode === 'win') {
    const big = rec.level >= 0.7;
    const pump = reduced ? 0 : Math.sin(since * 9);
    blend(base, K_PUMP, K_VICTORY, big ? 1 : 0);
    base[1] += pump * 0.1 * (big ? 1 : 0.6);
    base[3] += reduced ? 0 : Math.sin(since * 7) * 0.25;
    baseOff[0] = lerp(O_PUMP[0], O_VICTORY[0], big ? 1 : 0);
    baseOff[1] = lerp(O_PUMP[1], O_VICTORY[1], big ? 1 : 0) + (big && !reduced ? Math.sin(since * 9 + 1.6) * 0.1 : 0);
    baseOff[2] = lerp(O_PUMP[2], O_VICTORY[2], big ? 1 : 0);
  } else if (rec.mode === 'lose') {
    for (let i = 0; i < 6; i++) base[i] = K_SLUMP[i];
    for (let i = 0; i < 3; i++) baseOff[i] = O_SLUMP[i];
    if (!reduced) base[3] += Math.sin(since * 2.2) * 0.06;
  } else if (toss) {
    for (let i = 0; i < 6; i++) base[i] = K_TROPHY[i];
    for (let i = 0; i < 3; i++) baseOff[i] = O_TOSS[i];
    if (!reduced) baseOff[1] += Math.sin(time * 5) * 0.03;
  } else if (serveReady) {
    for (let i = 0; i < 6; i++) base[i] = K_LOW[i];
    for (let i = 0; i < 3; i++) baseOff[i] = O_LOW[i];
    if (!reduced) baseOff[1] += Math.abs(Math.sin(time * 4.2 + p.seat)) * 0.14 - 0.07;
  } else {
    for (let i = 0; i < 6; i++) base[i] = K_READY[i];
    for (let i = 0; i < 3; i++) baseOff[i] = O_READY[i];
    // live phone orientation nudges the racket
    const handSignN = handSign;
    base[0] += roll * 0.25 * handSignN;
    base[1] += pitch * 0.22;
    base[3] += roll * 0.5 * handSignN;
    if (!reduced) {
      base[1] += Math.sin(time * 2.1 + p.seat) * 0.025;
      base[3] += Math.sin(time * 1.7 + p.seat * 2) * 0.04;
    }
    // load the racket back when the ball is in the hitting zone
    if (inZone && !swinging) {
      const bx = st?.ball?.x ?? p.x;
      const side = (bx - p.x) * L >= 0 ? SWING_KEYS.forehand : SWING_KEYS.backhand;
      blend(base, base, side.wind, p.prepared ? 0.95 : 0.58);
    }
  }

  const target = tmpB;
  const targetOff = tmpO2;
  let rate = rec.mode ? 14 : 12;
  if (swinging) {
    const key = SWING_KEYS[fx.swingKind];
    const u = swingEl / fx.swingDur;
    if (u < 1) {
      rate = 38;
      const c = key.contact;
      if (u < c) {
        blend(target, key.wind, key.hit, easeIn(u / c));
      } else {
        const f = ease.outCubic(sat((u - c) / (0.72 - c)));
        blend(target, key.hit, key.follow, f);
      }
      const w = Math.sin(sat(u) * Math.PI);
      if (fx.swingKind === 'overhead') {
        blend(targetOff, O_TOSS, O_DROP, ease.outCubic(sat(u * 1.6)));
      } else {
        targetOff[0] = O_READY[0] - 0.25 * w;
        targetOff[1] = O_READY[1] + 0.15 * w;
        targetOff[2] = O_READY[2] - 0.1 * w;
      }
      fx.flash = p.madeContact ? sat(1 - Math.abs(u - c - 0.05) / 0.18) : 0;
    } else {
      rate = 10;
      const r = easeInOut((swingEl - fx.swingDur) / RECOVER);
      blend(target, key.follow, base, r);
      for (let i = 0; i < 3; i++) targetOff[i] = lerp(O_READY[i], baseOff[i], r);
      fx.flash = 0;
    }
  } else {
    fx.flash = 0;
    for (let i = 0; i < 6; i++) target[i] = base[i];
    for (let i = 0; i < 3; i++) targetOff[i] = baseOff[i];
  }
  if (!swinging && fx.swingT0 >= 0) fx.swingT0 = -1;

  if (!fx.init) {
    for (let i = 0; i < 6; i++) fx.racket[i] = target[i];
    for (let i = 0; i < 3; i++) fx.off[i] = targetOff[i];
    fx.init = true;
  } else {
    const k = 1 - Math.exp(-rate * dt);
    for (let i = 0; i < 6; i++) fx.racket[i] += (target[i] - fx.racket[i]) * k;
    const ko = 1 - Math.exp(-(rate * 0.8) * dt);
    for (let i = 0; i < 3; i++) fx.off[i] += (targetOff[i] - fx.off[i]) * ko;
  }

  // ----- head trail (world space) + hand velocity for racket face orientation -----
  const r = fx.racket;
  const alen = Math.hypot(r[3], r[4], r[5]) || 1;
  const ax = (L * r[3]) / alen;
  const ay = r[4] / alen;
  const az = (F * r[5]) / alen;
  const hx = p.x + L * r[0];
  const hy = r[1] + fx.bob;
  const hz = p.z + F * r[2];
  const cx = hx + ax * RACKET.center;
  const cy = hy + ay * RACKET.center;
  const cz = hz + az * RACKET.center;
  if (!first && dt > 0.004 && fx.headPrev) {
    const pv = fx.headPrev;
    const dist = Math.hypot(cx - pv.x, cy - pv.y, cz - pv.z);
    const sp = dist / dt;
    // hand velocity (smoothed) used for the racket face normal
    const hk = 1 - Math.exp(-14 * dt);
    fx.handVel[0] += ((cx - pv.x) / dt - fx.handVel[0]) * hk;
    fx.handVel[1] += ((cy - pv.y) / dt - fx.handVel[1]) * hk;
    fx.handVel[2] += ((cz - pv.z) / dt - fx.handVel[2]) * hk;
    if (dist < 4) {
      fx.trail.push({ x: cx, y: cy, z: cz, t: time, k: sat((sp - 4) / 14) });
      if (fx.trail.length > TRAIL_MAX) fx.trail.shift();
    }
  }
  while (fx.trail.length && time - fx.trail[0].t > TRAIL_LIFE) fx.trail.shift();
  if (!fx.headPrev) fx.headPrev = { x: cx, y: cy, z: cz };
  else {
    fx.headPrev.x = cx;
    fx.headPrev.y = cy;
    fx.headPrev.z = cz;
  }

  // racket face: how open it looks to the camera
  const hv = fx.handVel;
  let dx = hv[0];
  let dy = hv[1];
  let dz = hv[2];
  if (Math.hypot(dx, dy, dz) < 1) {
    dx = L;
    dy = 0;
    dz = 0;
  }
  const nx = ay * dz - az * dy;
  const ny = az * dx - ax * dz;
  const nz = ax * dy - ay * dx;
  const nl = Math.hypot(nx, ny, nz) || 1;
  const wfTarget = clamp(0.3 + 0.7 * (Math.abs(nz / nl) * 0.9 + Math.abs(ny / nl) * 0.25), 0.3, 1);
  fx.wf += (wfTarget - fx.wf) * (first ? 1 : 1 - Math.exp(-16 * dt));
}

// ---------------------------------------------------------------------------
// Small drawing helpers
// ---------------------------------------------------------------------------
function star4(ctx, x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.38;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// Two-tone rubber-hose arm (sleeve then skin) from shoulder to floating hand.
function drawArm(ctx, sx, sy, hx, hy, s, sleeve, skin) {
  const dx = hx - sx;
  const dy = hy - sy;
  const d = Math.hypot(dx, dy);
  if (d < 1) return;
  let nx = -dy / d;
  let ny = dx / d;
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const bend = Math.min(0.2 * s, d * 0.2);
  const cx = sx + dx * 0.5 + nx * bend;
  const cy = sy + dy * 0.5 + ny * bend;
  const w = Math.max(2, 0.095 * s);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = w + Math.max(1.5, s * 0.03);
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.quadraticCurveTo(cx, cy, hx, hy);
  ctx.stroke();
  ctx.strokeStyle = skin;
  ctx.lineWidth = w;
  ctx.stroke();
  // sleeve = first 42 % of the curve (de Casteljau split)
  const t = 0.42;
  const c1x = sx + (cx - sx) * t;
  const c1y = sy + (cy - sy) * t;
  const c2x = cx + (hx - cx) * t;
  const c2y = cy + (hy - cy) * t;
  ctx.strokeStyle = sleeve;
  ctx.lineWidth = w * 1.12;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.quadraticCurveTo(c1x, c1y, c1x + (c2x - c1x) * t, c1y + (c2y - c1y) * t);
  ctx.stroke();
}

function fitText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 1;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}\u2026`).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}\u2026`;
}

// ---------------------------------------------------------------------------
// Racket
// ---------------------------------------------------------------------------
function drawRacket(ctx, W, H, renderer, p, fx, accent, s, glow) {
  const r = fx.racket;
  const handSign = p.handedness === 'left' ? -1 : 1;
  const sideSign = p.team === TEAMS.BLUE ? 1 : -1;
  const L = handSign * sideSign;
  const F = -sideSign;
  const alen = Math.hypot(r[3], r[4], r[5]) || 1;
  const ax = (L * r[3]) / alen;
  const ay = r[4] / alen;
  const az = (F * r[5]) / alen;
  const hx = p.x + L * r[0];
  const hy = r[1] + fx.bob;
  const hz = p.z + F * r[2];
  const at = (k) => renderer.project(hx + ax * k, hy + ay * k, hz + az * k, W, H);
  const butt = at(RACKET.butt);
  const throat = at(RACKET.throat);
  const base = at(RACKET.base);
  const center = at(RACKET.center);
  const tip = at(RACKET.tip);
  if (!butt || !throat || !base || !center || !tip) return;

  const rLong = Math.max(2, Math.hypot(tip.x - base.x, tip.y - base.y) / 2);
  const rShort = Math.max(rLong * 0.2, rLong * 0.76 * fx.wf);
  const angle = Math.atan2(center.y - throat.y, center.x - throat.x);

  // Handle + shaft
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.lineWidth = Math.max(2, 0.075 * s);
  ctx.beginPath();
  ctx.moveTo(butt.x, butt.y);
  ctx.lineTo(throat.x, throat.y);
  ctx.stroke();
  ctx.strokeStyle = '#F1F4F7';
  ctx.lineWidth = Math.max(1, 0.03 * s);
  ctx.beginPath();
  ctx.moveTo(butt.x, butt.y);
  ctx.lineTo(throat.x, throat.y);
  ctx.stroke();
  // Throat wires
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.lineWidth = Math.max(1.4, 0.04 * s);
  ctx.beginPath();
  ctx.moveTo(throat.x, throat.y);
  ctx.lineTo(base.x, base.y);
  ctx.stroke();

  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(angle);

  // Sweet-spot glow when the ball is in range
  if (glow > 0) {
    ctx.fillStyle = `rgba(227, 240, 74, ${0.22 + 0.2 * glow})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rLong * 1.45, Math.max(rShort * 1.45, rLong * 0.5), 0, 0, TAU);
    ctx.fill();
  }

  // String bed
  ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
  ctx.beginPath();
  ctx.ellipse(0, 0, rLong, rShort, 0, 0, TAU);
  ctx.fill();
  if (rLong > 7) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0, rLong * 0.94, rShort * 0.94, 0, 0, TAU);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.lineWidth = Math.max(0.7, rLong * 0.03);
    ctx.beginPath();
    for (let i = -2; i <= 2; i++) {
      const o = (i / 3) * rLong;
      ctx.moveTo(o, -rShort);
      ctx.lineTo(o, rShort);
      const q = (i / 3) * rShort;
      ctx.moveTo(-rLong, q);
      ctx.lineTo(rLong, q);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Frame: dark rim for contrast, then the avatar's colour
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.7)';
  ctx.lineWidth = Math.max(3, 0.1 * s);
  ctx.beginPath();
  ctx.ellipse(0, 0, rLong, rShort, 0, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(1.8, 0.062 * s);
  ctx.stroke();
  ctx.restore();
}

function drawRibbon(ctx, W, H, renderer, fx, p, time, reduced, seatColor) {
  const tr = fx.trail;
  if (tr.length < 2) return;
  const strong = fx.swingPower > 0.78;
  const glowCol = strong ? HUD.gold : seatColor;
  let prev = renderer.project(tr[0].x, tr[0].y, tr[0].z, W, H);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 1; i < tr.length; i++) {
    const cur = renderer.project(tr[i].x, tr[i].y, tr[i].z, W, H);
    const a = prev;
    prev = cur;
    if (!a || !cur) continue;
    const life = 1 - (time - tr[i].t) / TRAIL_LIFE;
    const k = tr[i].k;
    if (life <= 0 || k < 0.06) continue;
    const w = (0.06 + 0.2 * k) * life * cur.scale;
    const alpha = life * Math.min(1, k * 1.4) * (reduced ? 0.5 : 0.85);
    ctx.globalAlpha = alpha * 0.8;
    ctx.strokeStyle = glowCol;
    ctx.lineWidth = Math.max(1.5, w);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(cur.x, cur.y);
    ctx.stroke();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1, w * 0.4);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// Name tag
// ---------------------------------------------------------------------------
function drawTag(ctx, W, H, p, st, renderer, fx, foot, s, seatColor, focus) {
  const ui = clamp(W / 1280, 0.5, 1.45);
  const narrow = W < 560;
  const fs = Math.max(11, Math.round(14 * ui));
  const th = Math.round(fs * 1.68);
  const badgeD = th - 5;
  const gap = Math.round(fs * 0.38);
  const padR = Math.round(fs * 0.55);
  const serving = st && st.serverSeat === p.seat && st.phase !== PHASE.LOBBY &&
    st.phase !== PHASE.GAME_OVER && st.phase !== PHASE.MATCH_OVER;
  const dotW = serving ? Math.round(fs * 0.95) : 0;
  const maxName = Math.min(W * (narrow ? 0.34 : 0.3), fs * (narrow ? 5.6 : 9.5));

  ctx.save();
  setFont(ctx, 800, fs);
  const name = String(p.name || `P${p.seat + 1}`);
  const key = `${name}|${fs}|${Math.round(maxName)}`;
  if (fx.nameKey !== key) {
    fx.nameKey = key;
    fx.nameFit = fitText(ctx, name, maxName);
    fx.nameW = ctx.measureText(fx.nameFit).width;
  }
  const tw = Math.ceil(2.5 + badgeD + gap + fx.nameW + dotW + padR);
  const margin = Math.max(3, 4 * ui);

  // Default: centred under the feet. Fall back to beside the avatar near the bottom edge.
  const safeBottom = Math.max(0, renderer.tagSafeBottom || 0);
  const below = foot.y + Math.max(7 * ui, 0.3 * s) + th / 2;
  const limit = H - margin - safeBottom - th / 2;
  let cx = foot.x;
  let cy = below;
  if (below > limit) {
    const dir = foot.x < W / 2 ? 1 : -1;
    cx = foot.x + dir * (0.52 * s + tw / 2 + 4 * ui);
    cy = Math.min(limit, foot.y - th * 0.15);
    // If the side position collides with the screen edge, put it above the head instead.
    if (cx - tw / 2 < margin || cx + tw / 2 > W - margin) {
      cx = foot.x;
      cy = Math.max(th / 2 + margin, foot.y - 2.05 * s - th * 0.75);
    }
  }
  const x = clamp(cx - tw / 2, margin, Math.max(margin, W - tw - margin));
  const y = clamp(cy - th / 2, margin, Math.max(margin, H - th - margin));

  const human = Boolean(p.isHuman);
  // Soft drop shadow
  ctx.fillStyle = 'rgba(30, 45, 60, 0.24)';
  roundRect(ctx, x, y + 2, tw, th, th / 2);
  ctx.fill();
  // White pill, seat-coloured rim (heavier for your own avatar)
  ctx.fillStyle = human ? 'rgba(255, 255, 255, 0.97)' : 'rgba(244, 247, 250, 0.9)';
  roundRect(ctx, x, y, tw, th, th / 2);
  ctx.fill();
  ctx.strokeStyle = seatColor;
  ctx.lineWidth = focus ? 3 : human ? 2.2 : 1.6;
  roundRect(ctx, x, y, tw, th, th / 2);
  ctx.stroke();

  // Seat badge
  const bx = x + 2.5 + badgeD / 2;
  const by = y + th / 2;
  ctx.fillStyle = seatColor;
  ctx.beginPath();
  ctx.arc(bx, by, badgeD / 2, 0, TAU);
  ctx.fill();
  ctx.fillStyle = INK_DARK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  setFont(ctx, 900, fs * 0.98);
  ctx.fillText(String(p.seat + 1), bx, by + 0.5);

  // Name
  setFont(ctx, 800, fs);
  ctx.textAlign = 'left';
  ctx.fillStyle = HUD.ink;
  ctx.fillText(fx.nameFit, x + 2.5 + badgeD + gap, by + 0.5);

  // Server ball
  if (serving) {
    const dx = x + tw - padR - fs * 0.32;
    ctx.fillStyle = HUD.ball;
    ctx.beginPath();
    ctx.arc(dx, by, fs * 0.34, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(60, 80, 20, 0.65)';
    ctx.lineWidth = Math.max(1, fs * 0.07);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(dx - fs * 0.34, by, fs * 0.3, -0.7, 0.7);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------
export function drawTennisPlayer(ctx, W, H, p, st, renderer) {
  if (!ctx || !p || !renderer || typeof renderer.project !== 'function') return;
  const foot = renderer.project(p.x, 0, p.z, W, H);
  if (!foot) return;
  const s = foot.scale;
  if (!(s > 1.5) || foot.x < -2.5 * s || foot.x > W + 2.5 * s || foot.y < -0.5 * s || foot.y > H + 3 * s) return;

  const time = Number.isFinite(renderer.time) ? renderer.time : 0;
  const reduced = Boolean(renderer.reducedMotion);
  const flip = Boolean(renderer._view?.flip);
  const fsx = flip ? -1 : 1; // screen x sign of world x
  const nearCam = (p.team === TEAMS.BLUE) !== flip;
  const facing = nearCam ? -1 : 1;
  const seatColor = SEAT_COLORS[p.seat % SEAT_COLORS.length] || HUD.cyan;
  const focus = renderer.focusSeat === p.seat;
  const skin = p.skin || SKIN_FALLBACK;
  const suit = p.color || '#3CAADF';

  const fx = fxFor(renderer, p.seat);
  if (time > fx.t) updateFx(fx, p, st, renderer, time, reduced);

  const handSign = p.handedness === 'left' ? -1 : 1;
  const sideSign = p.team === TEAMS.BLUE ? 1 : -1;
  const L = handSign * sideSign;
  const F = -sideSign;
  const rec = celebrationInfo(p, st);
  const inZone = Boolean(p.isHuman && p.swingCue && st.phase === PHASE.RALLY);
  const since = time - fx.phaseT0;
  const speed = Math.hypot(fx.svx, fx.svz);

  // ----- mood -----
  let mood = 'neutral';
  const swingEl = fx.swingT0 >= 0 ? time - fx.swingT0 : 99;
  if (rec.mode === 'win') mood = 'happy';
  else if (rec.mode === 'lose') mood = 'sad';
  else if (swingEl < fx.swingDur + 0.35 && fx.swingPower > 0.62 && swingEl > fx.swingDur * 0.2) mood = 'happy';
  else if (st?.callout?.kind === 'fault' && st.serverSeat === p.seat && /2ND SERVE/i.test(st.callout.text || '')) mood = 'sad';
  const blink = !reduced && mood === 'neutral' && ((time * 0.8 + p.seat * 1.37) % 3.7) < 0.13;

  // ----- occlusion-aware transparency: keep the ball visible through near-camera avatars -----
  let alphaTarget = 1;
  const ball = st?.ball;
  if (nearCam && ball?.visible && ball.inPlay) {
    alphaTarget = 0.94;
    const bp = renderer.project(ball.x, ball.y, ball.z, W, H);
    if (bp && bp.depth > foot.depth - 0.3) {
      const dxn = Math.abs(bp.x - foot.x) / (0.62 * s);
      const upm = (foot.y - bp.y) / s;
      if (upm > -0.4 && upm < 2.2) {
        const close = 1 - sat((dxn - 0.55) / 1.0);
        alphaTarget = Math.min(alphaTarget, 1 - 0.55 * close);
      }
    }
  }
  const dtA = fx.alphaT == null ? 1 : clamp(time - fx.alphaT, 0, 0.1);
  fx.alphaT = time;
  fx.alpha += (alphaTarget - fx.alpha) * (dtA >= 1 ? 1 : 1 - Math.exp(-14 * dtA));
  const figureAlpha = clamp(fx.alpha, 0.35, 1);

  ctx.save();

  // ----- ground shadow (shrinks when hopping) -----
  const hopK = clamp(fx.hop / 0.3, 0, 1);
  ctx.fillStyle = `rgba(15, 23, 42, ${0.34 - 0.12 * hopK})`;
  ctx.beginPath();
  ctx.ellipse(foot.x, foot.y, 0.5 * s * (1 - 0.18 * hopK), 0.2 * s * (1 - 0.18 * hopK), 0, 0, TAU);
  ctx.fill();

  // ----- strike-zone cue ring -----
  if (inZone) {
    const strong = focus || renderer.focusSeat == null || renderer.focusSeat < 0;
    const pulse = reduced ? 1 : 0.94 + Math.sin(time * 16) * 0.07;
    const lw = Math.max(2.5, 0.07 * s, 3.4 * (W / 1280));
    ctx.globalAlpha = strong ? 1 : 0.6;
    ctx.lineWidth = lw + 2;
    ctx.strokeStyle = 'rgba(30, 40, 50, 0.35)';
    ctx.beginPath();
    ctx.ellipse(foot.x, foot.y, 0.9 * s * pulse, 0.37 * s * pulse, 0, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = lw;
    ctx.strokeStyle = HUD.ball;
    ctx.stroke();
    ctx.lineWidth = Math.max(1.2, lw * 0.4);
    ctx.strokeStyle = seatColor;
    ctx.beginPath();
    ctx.ellipse(foot.x, foot.y, 0.74 * s * pulse, 0.3 * s * pulse, 0, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // ----- dust puffs + speed streaks -----
  if (!reduced && speed > 3.2) {
    const dirX = -Math.sign(fx.svx) * fsx;
    const a = sat((speed - 3.2) / 4);
    ctx.fillStyle = 'rgba(230, 236, 240, 0.4)';
    for (let i = 0; i < 2; i++) {
      const age = ((fx.phase / Math.PI + i * 0.5) % 1 + 1) % 1;
      const px = foot.x + dirX * (0.25 + age * 0.55) * s * (Math.abs(fx.svx) > Math.abs(fx.svz) ? 1 : 0.2);
      const py = foot.y - age * 0.12 * s;
      const pr = (0.07 + age * 0.12) * s;
      ctx.globalAlpha = (1 - age) * 0.55 * a;
      ctx.beginPath();
      ctx.ellipse(px, py, pr * 1.3, pr * 0.7, 0, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = a * 0.35;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, 0.03 * s);
    for (let i = 0; i < 3; i++) {
      const h = 0.35 + i * 0.4;
      const p0 = renderer.project(p.x - fx.svx * 0.06, h, p.z - fx.svz * 0.06, W, H);
      const p1 = renderer.project(p.x - fx.svx * (0.2 + i * 0.03), h, p.z - fx.svz * (0.2 + i * 0.03), W, H);
      if (!p0 || !p1) continue;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // ----- body transform: lean into motion, crouch, hop stretch -----
  const r = fx.racket;
  const swingW = sat(1 - Math.abs(swingEl / Math.max(0.001, fx.swingDur) - 0.45) / 0.9);
  let angle = clamp(fx.svx * fsx * 0.035, -0.2, 0.2);
  if (!reduced) angle += Math.sin(time * 1.6 + p.seat * 2.1) * 0.012;
  angle += clamp((r[0] - 0.5) * L * fsx * 0.07, -0.16, 0.16) * swingW;
  if (rec.mode === 'lose') angle += 0.05 * fsx * Math.sin(since * 1.8) * (reduced ? 0 : 1);
  const crouch = fx.crouch;
  const sy = 1 - 0.07 * crouch + (rec.mode === 'lose' ? -0.04 : 0) + clamp(fx.hop * 0.12, 0, 0.04);
  const sx = 1 + 0.045 * crouch + (rec.mode === 'lose' ? 0.02 : 0);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const toScreen = (lx, ly, out) => {
    const ax = lx * sx;
    const ay = ly * sy;
    out.x = foot.x + ax * cosA - ay * sinA;
    out.y = foot.y + ax * sinA + ay * cosA;
    return out;
  };

  // Head follows the ball a little; losers shake their head
  let lean = 0;
  if (ball?.inPlay) lean += clamp(((ball.x - p.x) * fsx) * 0.02, -0.1, 0.1);
  if (rec.mode === 'lose' && !reduced) lean += Math.sin(since * 7) * 0.09 * Math.exp(-since * 0.5);

  // Hand targets
  const handR = Math.max(2.2, 0.118 * s);
  const hwx = p.x + L * r[0];
  const hwy = r[1] + fx.bob;
  const hwz = p.z + F * r[2];
  const rHandP = renderer.project(hwx, hwy, hwz, W, H);
  const oHandP = renderer.project(p.x + L * fx.off[0], fx.off[1] + fx.bob, p.z + F * fx.off[2], W, H);

  if (figureAlpha < 1) ctx.globalAlpha = figureAlpha;

  // Shoulders are resolved after the body is drawn (anchors come back from drawMii), so work
  // out draw order from depth first.
  const rBehind = Boolean(rHandP && rHandP.depth > foot.depth + 0.12);
  const oBehind = Boolean(oHandP && oHandP.depth > foot.depth + 0.12);
  const shoulderLocalX = 0.2 * s;
  const rightSign = L * fsx; // screen side of the racket arm
  const sh = { x: 0, y: 0 };
  const shO = { x: 0, y: 0 };
  const shoulderY = -(1.0 - 0.12) * s - fx.bob * s;
  toScreen(shoulderLocalX * rightSign, shoulderY, sh);
  toScreen(-shoulderLocalX * rightSign, shoulderY, shO);

  const drawRacketArm = () => {
    if (!rHandP) return;
    const glow = inZone ? (reduced ? 0.6 : 0.5 + 0.5 * Math.sin(time * 16)) : 0;
    drawRacket(ctx, W, H, renderer, p, fx, tone(suit, -0.02), s, glow);
    drawArm(ctx, sh.x, sh.y, rHandP.x, rHandP.y, s, suit, skin);
    drawHand(ctx, rHandP.x, rHandP.y, handR * 1.04, skin);
  };
  const drawOffArm = () => {
    if (!oHandP) return;
    drawArm(ctx, shO.x, shO.y, oHandP.x, oHandP.y, s, suit, skin);
    drawHand(ctx, oHandP.x, oHandP.y, handR, skin);
  };

  if (oBehind) drawOffArm();
  if (rBehind) drawRacketArm();

  // ----- the Mii itself -----
  ctx.save();
  ctx.translate(foot.x, foot.y);
  ctx.rotate(angle);
  ctx.scale(sx, sy);
  const anchors = drawMii(ctx, {
    x: 0,
    y: 0,
    s,
    v: s,
    facing,
    color: p.color,
    skin: p.skin,
    hair: p.hair,
    hairStyle: p.hairStyle,
    mood,
    blink,
    bob: fx.bob,
    stride: Math.sin(fx.phase) * clamp(fx.moveAmt * 1.4, 0, 1) * (reduced ? 0.6 : 1),
    lean
  });
  ctx.restore();

  if (!oBehind) drawOffArm();
  if (!rBehind) drawRacketArm();

  if (figureAlpha < 1) ctx.globalAlpha = 1;

  // ----- motion ribbon (follows the racket head in world space) -----
  drawRibbon(ctx, W, H, renderer, fx, p, time, reduced, seatColor);

  // ----- contact flash -----
  if (fx.flash > 0.02 && rHandP) {
    const alen = Math.hypot(r[3], r[4], r[5]) || 1;
    const hc = renderer.project(
      hwx + ((L * r[3]) / alen) * RACKET.center,
      hwy + (r[4] / alen) * RACKET.center,
      hwz + ((F * r[5]) / alen) * RACKET.center,
      W,
      H
    );
    if (hc) {
      const big = fx.swingPower > 0.78 ? 1.3 : 1;
      const rad = (0.22 + 0.34 * fx.flash) * s * big;
      ctx.globalAlpha = fx.flash * 0.9;
      ctx.fillStyle = fx.swingPower > 0.78 ? HUD.gold : '#FFFFFF';
      star4(ctx, hc.x, hc.y, rad);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = Math.max(1.2, 0.035 * s);
      ctx.beginPath();
      ctx.arc(hc.x, hc.y, rad * 0.7, 0, TAU);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  // ----- reactions: stars for winners, sweat drop for losers -----
  const hx = anchors.headX;
  const hy = anchors.headY;
  const hr = anchors.headR;
  const hs = { x: 0, y: 0 };
  toScreen(hx, hy, hs);
  if (rec.mode === 'win') {
    const n = rec.level >= 0.7 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const a = reduced ? i * 2.2 - 1 : time * 2.4 + (i * TAU) / n;
      const rr = hr * (1.75 + 0.12 * Math.sin(time * 5 + i));
      const tw = reduced ? 0.8 : 0.65 + 0.35 * Math.sin(time * 9 + i * 2);
      ctx.globalAlpha = 0.95 * tw;
      ctx.fillStyle = i % 2 ? '#FFFFFF' : HUD.gold;
      star4(ctx, hs.x + Math.cos(a) * rr, hs.y - hr * 0.3 + Math.sin(a) * rr * 0.55, Math.max(2.6, hr * 0.34 * tw));
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (rec.mode === 'lose' || mood === 'sad') {
    const drip = reduced ? 0.4 : (time * 0.7) % 1;
    const dx = hs.x + hr * 0.95 * (nearCam ? 1 : -1);
    const dy = hs.y - hr * 0.55 + drip * hr * 1.2;
    const dr = Math.max(2, hr * 0.2);
    ctx.globalAlpha = 0.9 * (1 - drip * 0.5);
    ctx.fillStyle = '#9ED8F5';
    ctx.strokeStyle = 'rgba(30, 90, 140, 0.55)';
    ctx.lineWidth = Math.max(1, dr * 0.3);
    ctx.beginPath();
    ctx.moveTo(dx, dy - dr * 1.8);
    ctx.quadraticCurveTo(dx + dr * 1.3, dy, dx, dy + dr * 0.9);
    ctx.quadraticCurveTo(dx - dr * 1.3, dy, dx, dy - dr * 1.8);
    ctx.fill();
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // ----- "this is you" marker above the head (seat-coloured; yellow + faster when you can hit) -----
  if (focus) {
    const bounce = reduced ? 0 : Math.sin(time * (inZone ? 12 : 4.5)) * 0.06 * s;
    const mr = Math.max(6, 0.17 * s);
    const my = hs.y - hr * 1.12 - 0.2 * s - mr * 0.9 + bounce;
    ctx.lineJoin = 'round';
    ctx.fillStyle = inZone ? HUD.ball : seatColor;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(2, mr * 0.34);
    ctx.beginPath();
    ctx.moveTo(hs.x - mr, my - mr * 0.6);
    ctx.lineTo(hs.x + mr, my - mr * 0.6);
    ctx.lineTo(hs.x, my + mr * 0.75);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
  }

  ctx.restore();

  // The renderer labels opponents above their heads and TV players in the HUD.
  if (focus && !renderer.showEmbeddedHud && H > W * 0.75) {
    drawTag(ctx, W, H, p, st, renderer, fx, foot, s, seatColor, focus);
  }
}
