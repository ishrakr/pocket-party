// Wii Menu Classic visual language for the canvas renderers: glossy white panels,
// rounded type, seat-coloured accents and bouncy callouts.
import { SEAT_COLORS, clamp } from '../../shared/protocol.js';

export const HUD = {
  white: '#FFFFFF',
  silver: '#EEF2F5',
  edge: '#C9D3DB',
  ink: '#3B4650',
  inkSoft: '#7A8791',
  cyan: '#34BEED',
  cyanDeep: '#0E9BD3',
  gold: '#FFC928',
  goldDeep: '#F28C18',
  red: '#F0503C',
  green: '#5CC24A',
  ball: '#E3F04A',
  teamBlue: SEAT_COLORS[0],
  teamRed: SEAT_COLORS[1],
  seat: SEAT_COLORS,
  panelRadius: 14,
  chipRadius: 9,
  pad: 18
};

const FONT_STACK = 'Nunito, "Arial Rounded MT Bold", "Helvetica Neue", Arial, sans-serif';
const fonts = new Map();

export function setFont(ctx, weight, px) {
  const size = Math.max(1, Math.round(px));
  const key = size * 1000 + weight;
  let font = fonts.get(key);
  if (!font) {
    if (fonts.size >= 256) fonts.clear();
    font = `${weight} ${size}px ${FONT_STACK}`;
    fonts.set(key, font);
  }
  ctx.font = font;
}

export function roundRect(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const ease = {
  outBack(t) {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    const u = clamp(t, 0, 1) - 1;
    return 1 + c3 * u * u * u + c1 * u * u;
  },
  outElastic(t) {
    const u = clamp(t, 0, 1);
    if (u === 0 || u === 1) return u;
    return 2 ** (-10 * u) * Math.sin((u * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
  },
  outCubic(t) {
    const u = 1 - clamp(t, 0, 1);
    return 1 - u * u * u;
  }
};

// Glossy white Wii panel with a soft drop shadow and silver rim.
export function fillPanel(ctx, x, y, w, h, s, accent = null) {
  const r = HUD.panelRadius * s;
  // Offset fill instead of shadowBlur: blur is expensive on Cast-class GPUs
  ctx.fillStyle = 'rgba(40, 60, 80, 0.16)';
  roundRect(ctx, x, y + 3 * s, w, h, r);
  ctx.fill();
  ctx.fillStyle = HUD.white;
  roundRect(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.strokeStyle = HUD.edge;
  ctx.lineWidth = Math.max(1, 1.5 * s);
  roundRect(ctx, x, y, w, h, r);
  ctx.stroke();
  if (accent) {
    ctx.fillStyle = accent;
    roundRect(ctx, x + 5 * s, y + 5 * s, 5 * s, h - 10 * s, 3 * s);
    ctx.fill();
  }
}

// Coloured pill (name tags, chips).
export function fillPill(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  roundRect(ctx, x + h * 0.2, y + h * 0.1, w - h * 0.4, h * 0.36, h * 0.18);
  ctx.fill();
}

// Draw one shared cue above all viewports, including captured AirPlay frames.
export function drawCountdown(ctx, W, H, state, reduced, pov) {
  const cue = state.countdown;
  if (!cue && !state.goTime) return;
  const result = cue && cue.remaining > cue.duration ? cue.result : null;
  const seat = result?.seat ?? cue?.seat ?? state.serverSeat ?? state.activeSeat;
  const player = state.players[seat];
  const mine = pov === seat;
  const color = HUD.seat[seat];
  const s = Math.min(W / 680, H / 500);
  ctx.save();
  if (cue) {
    ctx.fillStyle = 'rgba(12, 38, 57, .35)';
    ctx.fillRect(0, 0, W, H);
  }
  ctx.translate(W / 2, H * (cue ? 0.5 : 0.32));
  ctx.scale(s, s);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (!cue) {
    if (!reduced) ctx.globalAlpha = Math.min(1, state.goTime * 5);
    fillPanel(ctx, -72, -27, 144, 54, 1, color);
    setFont(ctx, 900, 35);
    ctx.fillStyle = HUD.ink;
    ctx.fillText('Go!', 0, 1);
    ctx.restore();
    return;
  }
  if (result) {
    fillPanel(ctx, -212, -61, 424, 122, 1, color);
    setFont(ctx, 800, 24);
    ctx.fillStyle = HUD.ink;
    ctx.fillText(mine ? 'Your roll' : player.name, 0, -27, 370);
    setFont(ctx, 900, 44);
    ctx.fillText(result.text, 0, 18, 370);
  } else {
    const beat = Math.ceil(cue.remaining);
    const elapsed = beat - cue.remaining;
    const bowling = state.gameId === 'bowling';
    const action = bowling ? 'bowl' : 'serve';
    const label = mine ? (bowling ? 'Your turn' : 'Your serve') : `${player.name} to ${action}`;
    fillPanel(ctx, -196, 61, 392, 62, 1, color);
    ctx.fillStyle = HUD.ink;
    setFont(ctx, 900, 30);
    ctx.fillText(label, 0, 93, 346);
    ctx.translate(0, -36);
    const pulse = reduced ? 1 : 0.9 + ease.outBack(elapsed / 0.32) * 0.1;
    ctx.scale(pulse, pulse);
    ctx.beginPath();
    ctx.arc(0, 0, 83, 0, Math.PI * 2);
    ctx.fillStyle = HUD.white;
    ctx.fill();
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, 73, -Math.PI / 2, Math.PI * (1.5 - (reduced ? 0 : 2 * elapsed)));
    ctx.stroke();
    setFont(ctx, 900, 102);
    ctx.fillStyle = HUD.ink;
    ctx.fillText(String(beat), 0, 5);
  }
  ctx.restore();
}

export function drawRoomCode(ctx, W, H, s, code) {
  if (!code) return;
  const w = 128 * s;
  const h = 38 * s;
  const x = W - HUD.pad * s - w;
  const y = H - HUD.pad * s - h;
  ctx.save();
  fillPanel(ctx, x, y, w, h, s);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  setFont(ctx, 700, 13 * s);
  ctx.fillStyle = HUD.inkSoft;
  ctx.fillText('Join', x + 14 * s, y + h / 2);
  setFont(ctx, 900, 21 * s);
  ctx.fillStyle = HUD.cyanDeep;
  ctx.textAlign = 'right';
  ctx.fillText(code, x + w - 14 * s, y + h / 2 + s, 70 * s);
  ctx.restore();
}

// Bottom prompt bubble with a pulsing dot ("Flick up to serve").
export function drawPrompt(ctx, W, H, s, text, time = 0, color = HUD.cyan) {
  ctx.save();
  setFont(ctx, 800, 18 * s);
  const width = Math.min(W - 40 * s, Math.max(220 * s, ctx.measureText(text).width + 64 * s));
  const h = 46 * s;
  const x = (W - width) / 2;
  const y = H - h - 22 * s + Math.sin(time * 3) * 2 * s;
  fillPanel(ctx, x, y, width, h, s);
  const pulse = 0.75 + Math.sin(time * 6) * 0.25;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x + 24 * s, y + h / 2, 7 * s * pulse, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = HUD.ink;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, x + 42 * s, y + h / 2 + s, width - 58 * s);
  ctx.restore();
}

export function drawRadar(ctx, W, s, mph, rally = 0) {
  const hasSpeed = mph > 0;
  const hasRally = rally > 1;
  if (!hasSpeed && !hasRally) return;
  const width = (hasSpeed && hasRally ? 150 : 84) * s;
  const h = 56 * s;
  const x = W - HUD.pad * s - width;
  const y = HUD.pad * s;
  ctx.save();
  fillPanel(ctx, x, y, width, h, s);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const metric = (cx, label, value) => {
    setFont(ctx, 800, 10.5 * s);
    ctx.fillStyle = HUD.inkSoft;
    ctx.fillText(label, cx, y + 15 * s);
    setFont(ctx, 900, 24 * s);
    ctx.fillStyle = HUD.ink;
    ctx.fillText(String(value), cx, y + 36 * s);
  };
  if (hasSpeed) metric(x + (hasRally ? 42 * s : width / 2), 'MPH', mph);
  if (hasRally) metric(x + (hasSpeed ? 112 * s : width / 2), 'RALLY', rally);
  if (hasSpeed && hasRally) {
    ctx.fillStyle = HUD.edge;
    ctx.fillRect(x + 82 * s, y + 12 * s, Math.max(1, s), h - 24 * s);
  }
  ctx.restore();
}

const CALLOUT_FILL = {
  celebrate: ['#FFE15A', '#FF9F1C'],
  error: ['#FF8A7A', '#E8402C'],
  info: ['#7FDcFF', '#1FA7E0']
};
const gradientCache = new WeakMap();

function calloutGradient(ctx, kind, h) {
  let byCtx = gradientCache.get(ctx);
  if (!byCtx) {
    byCtx = new Map();
    gradientCache.set(ctx, byCtx);
  }
  const key = `${kind}:${Math.round(h)}`;
  let g = byCtx.get(key);
  if (!g) {
    if (byCtx.size > 32) byCtx.clear();
    const [a, b] = CALLOUT_FILL[kind];
    g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
    g.addColorStop(0, a);
    g.addColorStop(1, b);
    byCtx.set(key, g);
  }
  return g;
}

// Wii Sports style shout: chunky outlined letters that spring in and float away.
export function drawCallout(ctx, W, H, s, callout, clock) {
  if (!callout) return;
  const age = clock - callout.at;
  if (age < 0) return;
  const fade = clamp(1 - Math.max(0, age - 1.7) / 0.5, 0, 1);
  if (!fade) return;
  const celebrate = ['ace', 'strike', 'match_win', 'winner', 'game_win'].includes(callout.kind);
  const error = callout.kind === 'fault' || callout.kind === 'out';
  const kind = celebrate ? 'celebrate' : (error ? 'error' : 'info');
  const text = callout.text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();
  const [main, sub] = text.split(' • ');

  const pop = ease.outBack(age / 0.38);
  const rise = Math.max(0, age - 1.7) * 30 * s;
  const size = Math.min(64 * s, (W * 0.9) / Math.max(6, main.length * 0.62));

  ctx.save();
  ctx.globalAlpha = fade;
  ctx.translate(W / 2, H * 0.3 - rise);
  ctx.scale(pop, pop);
  ctx.rotate(Math.sin(age * 5) * 0.015);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  setFont(ctx, 900, size);
  ctx.strokeStyle = 'rgba(30, 50, 70, 0.25)';
  ctx.lineWidth = size * 0.24;
  ctx.strokeText(main, 0, size * 0.08, W * 0.92);
  ctx.strokeStyle = HUD.white;
  ctx.strokeText(main, 0, 0, W * 0.92);
  ctx.fillStyle = calloutGradient(ctx, kind, size);
  ctx.fillText(main, 0, 0, W * 0.92);
  ctx.strokeStyle = 'rgba(40, 50, 60, 0.35)';
  ctx.lineWidth = Math.max(1, size * 0.03);
  ctx.strokeText(main, 0, 0, W * 0.92);

  if (sub) {
    const subSize = size * 0.42;
    setFont(ctx, 900, subSize);
    const tw = Math.min(W * 0.8, ctx.measureText(sub).width + subSize * 1.4);
    const y = size * 0.82;
    fillPill(ctx, -tw / 2, y - subSize * 0.8, tw, subSize * 1.6, kind === 'error' ? HUD.red : HUD.cyan);
    ctx.fillStyle = HUD.white;
    ctx.fillText(sub, 0, y + subSize * 0.05, tw - subSize);
  }
  ctx.restore();
}

// Viewport rectangles for 1, 2, 3 or 4 player views with a white gutter between them.
export function splitRects(W, H, count, gap) {
  if (count <= 1) return [{ x: 0, y: 0, w: W, h: H }];
  const g = gap;
  if (count === 2) {
    const w = (W - g * 3) / 2;
    return [
      { x: g, y: g, w, h: H - g * 2 },
      { x: g * 2 + w, y: g, w, h: H - g * 2 }
    ];
  }
  const w = (W - g * 3) / 2;
  const h = (H - g * 3) / 2;
  const rects = [];
  for (let i = 0; i < 4; i++) {
    rects.push({ x: g + (i % 2) * (w + g), y: g + Math.floor(i / 2) * (h + g), w, h });
  }
  return rects;
}

// Fill the gutters of a split layout with the Wii menu's brushed silver.
let stripeCache = null;
export function paintSplitBackdrop(ctx, W, H) {
  if (!stripeCache || stripeCache.W !== W || stripeCache.H !== H || stripeCache.ctx !== ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#FBFCFD');
    g.addColorStop(1, '#DDE4EA');
    stripeCache = { W, H, ctx, g };
  }
  ctx.fillStyle = stripeCache.g;
  ctx.fillRect(0, 0, W, H);
}

// Camera projection shared by every renderer. A view can mirror the world
// (flip) so a far-side player sees the court from behind their own baseline.
export class Perspective {
  constructor(centerY, near, aspectFloor = 1.25) {
    this.centerY = centerY;
    this.near = near;
    this.aspectFloor = aspectFloor;
    this.flip = false;
  }

  update(cam, W, H) {
    if (this.W !== W || this.H !== H) {
      this.W = W;
      this.H = H;
      this.midX = W * 0.5;
      this.midY = H * this.centerY;
      this.focalH = -1;
    }
    if (this.y !== cam.y || this.z !== cam.z || this.lookY !== cam.lookY || this.lookZ !== cam.lookZ) {
      this.y = cam.y;
      this.z = cam.z;
      this.lookY = cam.lookY;
      this.lookZ = cam.lookZ;
      const pitch = Math.atan2(cam.lookY - cam.y, -(cam.lookZ - cam.z));
      this.cosP = Math.cos(pitch);
      this.sinP = Math.sin(pitch);
    }
    if (this.fov !== cam.fov || this.focalH !== H) {
      this.fov = cam.fov;
      this.focalH = H;
      // Narrow split-screen views keep a usable horizontal field of view
      const base = Math.min(H, W / this.aspectFloor);
      this.focal = (base * 0.5) / Math.tan((cam.fov * Math.PI) / 360);
    }
  }

  project(cam, wx, wy, wz, W, H) {
    return this.flip ? this.raw(cam, -wx, wy, -wz, W, H) : this.raw(cam, wx, wy, wz, W, H);
  }

  // View-space projection (ignores flip): for symmetric scenery.
  raw(cam, wx, wy, wz, W, H) {
    this.update(cam, W, H);
    const dy = wy - this.y;
    const dz = wz - this.z;
    const depth = -dz * this.cosP + dy * this.sinP;
    if (depth <= this.near) return null;
    const scale = this.focal / depth;
    const up = dy * this.cosP + dz * this.sinP;
    return { x: this.midX + (wx - cam.x) * scale, y: this.midY - up * scale, scale, depth };
  }
}
