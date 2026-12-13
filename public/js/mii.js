// Mii-style avatars: a canvas painter for the game renderers and an SVG builder for the UI.
// No DOM access at import time, so the renderers stay testable in Node.

const PANTS = '#3D4654';
const SHOE = '#FFFFFF';
const EYE = '#1F2328';
const MOUTH = '#B5322B';
const OUTLINE = 'rgba(30, 40, 50, 0.22)';

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.max(0, Math.min(255, Math.round(c + amt * 255)));
  const r = f(n >> 16);
  const g = f((n >> 8) & 255);
  const b = f(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

const shadeCache = new Map();
export function tone(hex, amt) {
  const key = hex + amt;
  let v = shadeCache.get(key);
  if (!v) {
    if (shadeCache.size > 512) shadeCache.clear();
    v = shade(hex, amt);
    shadeCache.set(key, v);
  }
  return v;
}

// Hair drawn behind the head (long styles only).
function hairBack(ctx, hx, hy, r, style, color) {
  if (style !== 2) return;
  ctx.fillStyle = tone(color, -0.06);
  ctx.beginPath();
  ctx.moveTo(hx - r * 1.08, hy + r * 0.62);
  ctx.quadraticCurveTo(hx - r * 1.22, hy - r * 1.2, hx, hy - r * 1.12);
  ctx.quadraticCurveTo(hx + r * 1.22, hy - r * 1.2, hx + r * 1.08, hy + r * 0.62);
  ctx.quadraticCurveTo(hx, hy + r * 0.8, hx - r * 1.08, hy + r * 0.62);
  ctx.fill();
}

function hairFront(ctx, hx, hy, r, style, color, facing) {
  ctx.fillStyle = color;
  if (facing < 0) {
    // Back of the head: hair covers most of it
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.04, r * 1.03, Math.PI * 0.88, Math.PI * 2.12);
    ctx.quadraticCurveTo(hx, hy + r * (style === 2 ? 1.05 : 0.62), hx - r * 1.03 * Math.cos(Math.PI * 0.12), hy + r * 0.32);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.02, r * 1.04, Math.PI * 1.02, Math.PI * 1.98);
    // Fringe
    ctx.quadraticCurveTo(hx + r * 0.62, hy - r * 0.28, hx + r * 0.2, hy - r * 0.42);
    ctx.quadraticCurveTo(hx - r * 0.1, hy - r * 0.2, hx - r * 0.42, hy - r * 0.4);
    ctx.quadraticCurveTo(hx - r * 0.8, hy - r * 0.2, hx - r * 1.03, hy - r * 0.08);
    ctx.fill();
  }
  if (style === 1) {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = Math.PI * (1.18 + i * 0.16);
      const bx = hx + Math.cos(a) * r * 0.9;
      const by = hy + Math.sin(a) * r * 0.9;
      const tx = hx + Math.cos(a) * r * 1.42;
      const ty = hy + Math.sin(a) * r * 1.42;
      ctx.moveTo(bx - Math.sin(a) * r * 0.2, by + Math.cos(a) * r * 0.2);
      ctx.lineTo(tx, ty);
      ctx.lineTo(bx + Math.sin(a) * r * 0.2, by - Math.cos(a) * r * 0.2);
    }
    ctx.fill();
  } else if (style === 3) {
    ctx.beginPath();
    ctx.arc(hx, hy - r * 1.12, r * 0.36, 0, Math.PI * 2);
    ctx.fill();
  }
}

function face(ctx, hx, hy, r, mood, blink, hair) {
  // Eyebrows
  ctx.strokeStyle = tone(hair, -0.08);
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, r * 0.07);
  const browY = hy - r * 0.3 + (mood === 'sad' ? r * 0.04 : 0);
  const tilt = mood === 'sad' ? -1 : (mood === 'happy' ? 0.4 : 0);
  ctx.beginPath();
  ctx.moveTo(hx - r * 0.42, browY + tilt * r * 0.05);
  ctx.lineTo(hx - r * 0.18, browY - tilt * r * 0.05);
  ctx.moveTo(hx + r * 0.18, browY - tilt * r * 0.05);
  ctx.lineTo(hx + r * 0.42, browY + tilt * r * 0.05);
  ctx.stroke();

  // Eyes
  const ey = hy - r * 0.06;
  if (blink || mood === 'happy') {
    ctx.strokeStyle = EYE;
    ctx.lineWidth = Math.max(1, r * 0.08);
    ctx.beginPath();
    if (mood === 'happy') {
      ctx.arc(hx - r * 0.3, ey + r * 0.04, r * 0.11, Math.PI * 1.1, Math.PI * 1.9);
      ctx.moveTo(hx + r * 0.41, ey + r * 0.04);
      ctx.arc(hx + r * 0.3, ey + r * 0.04, r * 0.11, Math.PI * 1.1, Math.PI * 1.9);
    } else {
      ctx.moveTo(hx - r * 0.4, ey);
      ctx.lineTo(hx - r * 0.2, ey);
      ctx.moveTo(hx + r * 0.2, ey);
      ctx.lineTo(hx + r * 0.4, ey);
    }
    ctx.stroke();
  } else {
    ctx.fillStyle = EYE;
    ctx.beginPath();
    ctx.ellipse(hx - r * 0.3, ey, r * 0.085, r * 0.13, 0, 0, Math.PI * 2);
    ctx.moveTo(hx + r * 0.385, ey);
    ctx.ellipse(hx + r * 0.3, ey, r * 0.085, r * 0.13, 0, 0, Math.PI * 2);
    ctx.fill();
    if (r > 6) {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(hx - r * 0.27, ey - r * 0.05, r * 0.03, 0, Math.PI * 2);
      ctx.moveTo(hx + r * 0.36, ey - r * 0.05);
      ctx.arc(hx + r * 0.33, ey - r * 0.05, r * 0.03, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Cheeks
  if (mood === 'happy' && r > 5) {
    ctx.fillStyle = 'rgba(255, 120, 120, 0.35)';
    ctx.beginPath();
    ctx.ellipse(hx - r * 0.5, hy + r * 0.2, r * 0.13, r * 0.08, 0, 0, Math.PI * 2);
    ctx.moveTo(hx + r * 0.63, hy + r * 0.2);
    ctx.ellipse(hx + r * 0.5, hy + r * 0.2, r * 0.13, r * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Mouth
  const my = hy + r * 0.36;
  if (mood === 'happy') {
    ctx.fillStyle = MOUTH;
    ctx.beginPath();
    ctx.moveTo(hx - r * 0.22, my - r * 0.04);
    ctx.quadraticCurveTo(hx, my + r * 0.34, hx + r * 0.22, my - r * 0.04);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.strokeStyle = MOUTH;
    ctx.lineWidth = Math.max(1, r * 0.07);
    ctx.beginPath();
    if (mood === 'sad') {
      ctx.moveTo(hx - r * 0.16, my + r * 0.08);
      ctx.quadraticCurveTo(hx, my - r * 0.1, hx + r * 0.16, my + r * 0.08);
    } else {
      ctx.moveTo(hx - r * 0.16, my - r * 0.02);
      ctx.quadraticCurveTo(hx, my + r * 0.12, hx + r * 0.16, my - r * 0.02);
    }
    ctx.stroke();
  }
}

/**
 * Paint a Mii standing on screen point (x, y).
 * s: horizontal pixels per metre, v: vertical pixels per metre (defaults to s).
 * facing: 1 = towards the camera, -1 = away from it.
 * Returns anchors so callers can attach floating hands and props.
 */
export function drawMii(ctx, o) {
  const s = o.s;
  const v = o.v ?? s;
  const facing = o.facing ?? 1;
  const color = o.color || '#3CAADF';
  const skin = o.skin || '#F8CDA2';
  const hair = o.hair || '#2B1B10';
  const style = o.hairStyle ?? 0;
  const mood = o.mood || 'neutral';
  const lift = (o.bob || 0) * v;
  const stride = o.stride || 0;
  const x = o.x;
  const y = o.y - lift;

  const hipY = y - 0.42 * v;
  const neckY = y - 1.0 * v;
  const headR = 0.3 * s;
  const headX = x + (o.lean || 0) * s * 0.4;
  const headY = y - 1.3 * v;

  if (o.alpha != null && o.alpha < 1) {
    ctx.save();
    ctx.globalAlpha = o.alpha;
  }

  // Legs
  ctx.fillStyle = PANTS;
  const legW = 0.13 * s;
  for (const side of [-1, 1]) {
    const lx = x + side * 0.11 * s;
    const footLift = Math.max(0, side * stride) * 0.12 * v;
    ctx.beginPath();
    ctx.moveTo(lx - legW / 2, hipY);
    ctx.lineTo(lx + legW / 2, hipY);
    ctx.lineTo(lx + legW / 2, y - footLift - 0.06 * v);
    ctx.lineTo(lx - legW / 2, y - footLift - 0.06 * v);
    ctx.fill();
  }
  ctx.fillStyle = SHOE;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const lx = x + side * 0.11 * s;
    const footLift = Math.max(0, side * stride) * 0.12 * v;
    ctx.moveTo(lx + 0.1 * s, y - footLift - 0.04 * v);
    ctx.ellipse(lx, y - footLift - 0.04 * v, 0.1 * s, 0.055 * v + 1, 0, 0, Math.PI * 2);
  }
  ctx.fill();

  // Body: rounded bell shape in the favourite colour
  const topW = 0.17 * s;
  const botW = 0.27 * s;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x - topW, neckY + 0.06 * v);
  ctx.quadraticCurveTo(x, neckY - 0.06 * v, x + topW, neckY + 0.06 * v);
  ctx.quadraticCurveTo(x + botW * 1.05, hipY - 0.2 * v, x + botW, hipY + 0.02 * v);
  ctx.quadraticCurveTo(x, hipY + 0.1 * v, x - botW, hipY + 0.02 * v);
  ctx.quadraticCurveTo(x - botW * 1.05, hipY - 0.2 * v, x - topW, neckY + 0.06 * v);
  ctx.fill();
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = Math.max(1, s * 0.012);
  ctx.stroke();
  // Soft highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.beginPath();
  ctx.ellipse(x - botW * 0.35, neckY + 0.22 * v, topW * 0.35, 0.16 * v, -0.2, 0, Math.PI * 2);
  ctx.fill();

  // Head
  hairBack(ctx, headX, headY, headR, style, hair);
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.ellipse(headX - headR * 0.98, headY + headR * 0.05, headR * 0.16, headR * 0.22, 0, 0, Math.PI * 2);
  ctx.moveTo(headX + headR * 1.14, headY + headR * 0.05);
  ctx.ellipse(headX + headR * 0.98, headY + headR * 0.05, headR * 0.16, headR * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(headX, headY, headR, headR * 1.04, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();
  if (facing > 0) face(ctx, headX, headY, headR, mood, o.blink, hair);
  hairFront(ctx, headX, headY, headR, style, hair, facing);

  if (o.alpha != null && o.alpha < 1) ctx.restore();

  return {
    headX,
    headY,
    headR,
    shoulderY: neckY + 0.12 * v,
    hipY,
    bodyW: botW
  };
}

export function drawHand(ctx, x, y, r, skin) {
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = Math.max(1, r * 0.12);
  ctx.stroke();
}

// ---------- SVG avatar for the lobby, phone and results screens ----------

function svgHair(style, color, dark) {
  const back = style === 2
    ? `<path d="M17 66 Q12 14 50 12 Q88 14 83 66 Q50 76 17 66Z" fill="${dark}"/>`
    : '';
  let top = `<path d="M18 42 A32 32 0 0 1 82 42 Q70 30 57 32 Q48 42 38 34 Q26 38 18 46Z" fill="${color}"/>`;
  if (style === 1) {
    top += `<path d="M24 30 L22 10 L36 22 L42 4 L52 20 L62 4 L66 22 L80 10 L76 30Z" fill="${color}"/>`;
  } else if (style === 3) {
    top += `<circle cx="50" cy="8" r="11" fill="${color}"/>`;
  }
  return { back, top };
}

function svgFace(mood, hair) {
  const brow = mood === 'sad'
    ? 'M30 33 L41 30 M59 30 L70 33'
    : 'M30 31 L41 30 M59 30 L70 31';
  const eyes = mood === 'happy'
    ? '<path d="M31 42 Q36 36 41 42 M59 42 Q64 36 69 42" stroke="#1F2328" stroke-width="3.2" fill="none" stroke-linecap="round"/>'
    : '<ellipse cx="36" cy="41" rx="3.6" ry="5.4" fill="#1F2328"/><ellipse cx="64" cy="41" rx="3.6" ry="5.4" fill="#1F2328"/><circle cx="37.2" cy="39" r="1.3" fill="#fff"/><circle cx="65.2" cy="39" r="1.3" fill="#fff"/>';
  const cheeks = mood === 'happy'
    ? '<ellipse cx="27" cy="52" rx="5" ry="3" fill="rgba(255,120,120,.4)"/><ellipse cx="73" cy="52" rx="5" ry="3" fill="rgba(255,120,120,.4)"/>'
    : '';
  const mouth = mood === 'happy'
    ? '<path d="M41 56 Q50 70 59 56Z" fill="#B5322B"/>'
    : mood === 'sad'
      ? '<path d="M43 62 Q50 56 57 62" stroke="#B5322B" stroke-width="2.8" fill="none" stroke-linecap="round"/>'
      : '<path d="M43 57 Q50 63 57 57" stroke="#B5322B" stroke-width="2.8" fill="none" stroke-linecap="round"/>';
  return `<path d="${brow}" stroke="${hair}" stroke-width="2.8" stroke-linecap="round" fill="none"/>${eyes}${cheeks}${mouth}`;
}

/** Returns an SVG string of a Mii bust/full body. */
export function miiSVG(o = {}, { full = true, title = '' } = {}) {
  const color = o.color || '#3CAADF';
  const skin = o.skin || '#F8CDA2';
  const hair = o.hair || '#2B1B10';
  const style = o.hairStyle ?? 0;
  const mood = o.mood || 'neutral';
  const dark = shade(hair, -0.06);
  const { back, top } = svgHair(style, hair, dark);
  const body = full
    ? `<rect x="38" y="104" width="9" height="14" fill="${PANTS}"/><rect x="53" y="104" width="9" height="14" fill="${PANTS}"/>
       <ellipse cx="42.5" cy="118" rx="7" ry="3.2" fill="#fff" stroke="rgba(0,0,0,.15)"/><ellipse cx="57.5" cy="118" rx="7" ry="3.2" fill="#fff" stroke="rgba(0,0,0,.15)"/>
       <path d="M37 72 Q50 66 63 72 Q73 90 70 106 Q50 112 30 106 Q27 90 37 72Z" fill="${color}" stroke="rgba(30,40,50,.2)"/>
       <circle cx="24" cy="92" r="6.5" fill="${skin}" stroke="rgba(30,40,50,.2)"/><circle cx="76" cy="92" r="6.5" fill="${skin}" stroke="rgba(30,40,50,.2)"/>`
    : `<path d="M28 84 Q50 70 72 84 L76 100 L24 100Z" fill="${color}"/>`;
  const vb = full ? '0 -6 100 128' : '0 -6 100 106';
  const label = title ? `<title>${String(title).replace(/[<&>]/g, '')}</title>` : '';
  return `<svg class="mii" viewBox="${vb}" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="${title ? 'false' : 'true'}">${label}
    ${body}${back}
    <ellipse cx="17" cy="46" rx="5" ry="7" fill="${skin}"/><ellipse cx="83" cy="46" rx="5" ry="7" fill="${skin}"/>
    <ellipse cx="50" cy="44" rx="32" ry="33" fill="${skin}" stroke="rgba(30,40,50,.18)"/>
    ${svgFace(mood, hair)}${top}
  </svg>`;
}
