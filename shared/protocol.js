// Shared protocol, court dimensions, physics constants, and message types
// Imported by both the Node.js authoritative server and browser clients.

export const CAST_NAMESPACE = 'urn:x-cast:com.pocketparty.tennis';

export const GAMES = {
  TENNIS: {
    id: 'tennis',
    name: 'Motion Tennis',
    icon: '🎾',
    tagline: 'Singles or doubles, split screen for every player'
  },
  BOWLING: {
    id: 'bowling',
    name: 'Party Bowling',
    icon: '🎳',
    tagline: 'Take turns, 1 to 4 bowlers'
  }
};

export const GAME_IDS = Object.values(GAMES).map((g) => g.id);

export const BOWLING_FORMATS = {
  QUICK_3: { id: 'quick_3', label: '3 Frames (Sprint)', frames: 3 },
  CLASSIC_5: { id: 'classic_5', label: '5 Frames (Party)', frames: 5 },
  FULL_10: { id: 'full_10', label: '10 Frames (Regulation)', frames: 10 }
};

export const BOWLING_LANE = {
  WIDTH: 1.06,
  HALF_WIDTH: 0.53,
  GUTTER_WIDTH: 0.24,
  LENGTH: 18.29,
  HEADPIN_Z: -18.29,
  PIN_SPACING_X: 0.305,
  PIN_SPACING_Z: 0.264,
  PIN_RADIUS: 0.06,
  PIN_HEIGHT: 0.38,
  BALL_RADIUS: 0.109
};

// Hook model shared by the server physics and any client-side aim guide.
// Sideways acceleration scales with forward speed squared, so the curve a ball
// draws over the lane depends on its spin but not on how hard it was thrown.
export const BOWLING_HOOK = {
  CURVE: 0.009,
  OIL_WEIGHT: 0.12,
  DRY_START: 0.35,
  DRY_END: 0.75,
  // The lane is ~1m wide and 18m long: 0.045 rad already drifts ~0.8m by the pins
  MAX_ANGLE: 0.045,
  SWIPE_ANGLE: 0.02,
  MAX_LAUNCH_ANGLE: 0.06,
  PREVIEW_SPEED: 9
};

export function bowlingHookAccel(z, vz, spin) {
  if (!spin) return 0;
  const progress = clamp(-z / BOWLING_LANE.LENGTH, 0, 1);
  const t = clamp((progress - BOWLING_HOOK.DRY_START) / (BOWLING_HOOK.DRY_END - BOWLING_HOOK.DRY_START), 0, 1);
  const dry = t * t * (3 - 2 * t);
  const weight = BOWLING_HOOK.OIL_WEIGHT + (1 - BOWLING_HOOK.OIL_WEIGHT) * dry;
  return spin * BOWLING_HOOK.CURVE * weight * vz * vz;
}

// Predicted ball path for the aim guide: [[x, z], ...] from the foul line to the pins.
export function predictBowlingPath(laneX, angle, spin, speed = BOWLING_HOOK.PREVIEW_SPEED) {
  const dt = 0.025;
  const edge = BOWLING_LANE.HALF_WIDTH;
  const points = [[laneX, 0.05]];
  let x = laneX;
  let z = 0.05;
  let vx = Math.sin(angle) * speed;
  let vz = -Math.cos(angle) * speed;
  let gutter = false;
  for (let i = 1; i <= 400; i++) {
    vx += bowlingHookAccel(z, vz, spin) * dt;
    const drag = Math.exp(-0.028 * dt);
    vx *= drag;
    vz *= drag;
    x += vx * dt;
    z += vz * dt;
    if (Math.abs(x) > edge) {
      gutter = true;
      points.push([Math.sign(x) * edge, z]);
      break;
    }
    if (z <= BOWLING_LANE.HEADPIN_Z) {
      points.push([x, BOWLING_LANE.HEADPIN_Z]);
      break;
    }
    if (i % 4 === 0) points.push([x, z]);
  }
  return { points, endX: points[points.length - 1][0], gutter };
}

export const BOWLING_PHASE = {
  LOBBY: 'lobby',
  AIMING: 'aiming',
  ROLLING: 'rolling',
  PIN_SETTLE: 'pin_settle',
  MATCH_OVER: 'match_over'
};

export const COURT = {
  // Standard tennis court dimensions in meters (origin at court center on ground)
  // X: left (-) to right (+), Y: up (+), Z: far baseline (-) to near baseline (+)
  HALF_LENGTH: 11.885,
  SINGLES_HALF_WIDTH: 4.115,
  DOUBLES_HALF_WIDTH: 5.485,
  SERVICE_LINE_Z: 6.40,
  NET_CENTER_HEIGHT: 0.914,
  NET_POST_HEIGHT: 1.07,
  NET_POST_X: 6.1,
  OUTER_HALF_WIDTH: 9.2,
  OUTER_HALF_LENGTH: 17.5,
  BALL_RADIUS: 0.034
};

export const MATCH_MODES = {
  SINGLES: 'singles', // 1v1 (up to 2 humans, rest CPU)
  DOUBLES: 'doubles'  // 2v2 (up to 4 humans, rest CPU)
};

export const MATCH_FORMATS = {
  ONE_GAME: { id: 'one_game', label: '1 Game (Quick Match)', gamesToWin: 1 },
  BEST_OF_3: { id: 'best_of_3', label: 'Best of 3 Games', gamesToWin: 2 },
  BEST_OF_5: { id: 'best_of_5', label: 'Best of 5 Games', gamesToWin: 3 }
};

export const CPU_DIFFICULTIES = {
  ROOKIE: 'rookie',
  PRO: 'pro',
  CHAMPION: 'champion'
};

export const SHOT_TYPES = {
  DRIVE: 'drive',
  TOPSPIN: 'topspin',
  SLICE: 'slice',
  LOB: 'lob',
  SMASH: 'smash',
  SERVE: 'serve',
  ROCKET_SERVE: 'rocket_serve',
  VOLLEY: 'volley'
};

export const TEAMS = {
  BLUE: 0, // Near side (+Z) — classic player perspective
  RED: 1   // Far side (-Z)
};

// Mii-style avatar palettes. A player's favorite color dresses their character;
// the seat color (Wii pointer colors) marks their screen, cursor and name tag.
export const MII_COLORS = [
  '#E0262B', '#F27A1A', '#F7D417', '#7DCB2F', '#139A3E', '#1F4FB4',
  '#3CAADF', '#F25C9C', '#7A3FB0', '#7A4A26', '#F2F2F2', '#2B2B2B'
];
export const SKIN_TONES = ['#FFE3C8', '#F8CDA2', '#E8AE7E', '#C88452', '#94593A', '#5E3824'];
export const HAIR_COLORS = ['#2B1B10', '#5A3A1E', '#A0632E', '#E2B04A', '#8C8C8C', '#C2412C'];
export const HAIR_STYLES = 4;
export const SEAT_COLORS = ['#34BEED', '#F0503C', '#5CC24A', '#F5A623'];

export const SEAT_DEFS = [
  // Seat 0: Blue Back (Near Baseline)
  { seat: 0, team: TEAMS.BLUE, role: 'back', defaultName: 'Player 1', color: '#3CAADF', skin: SKIN_TONES[1], hair: HAIR_COLORS[0], hairStyle: 0 },
  // Seat 1: Red Back (Far Baseline)
  { seat: 1, team: TEAMS.RED, role: 'back', defaultName: 'Player 2', color: '#E0262B', skin: SKIN_TONES[2], hair: HAIR_COLORS[1], hairStyle: 2 },
  // Seat 2: Blue Front (Near Net in Doubles)
  { seat: 2, team: TEAMS.BLUE, role: 'front', defaultName: 'Player 3', color: '#7DCB2F', skin: SKIN_TONES[3], hair: HAIR_COLORS[3], hairStyle: 1 },
  // Seat 3: Red Front (Far Net in Doubles)
  { seat: 3, team: TEAMS.RED, role: 'front', defaultName: 'Player 4', color: '#F27A1A', skin: SKIN_TONES[0], hair: HAIR_COLORS[2], hairStyle: 3 }
];

export const CPU_NAMES = ['Juno', 'Bram', 'Odie', 'Wren'];
const CPU_RANK = { rookie: 'Rookie', pro: '', champion: 'Champ' };

export function cpuName(seat, difficulty) {
  const rank = CPU_RANK[difficulty] ?? '';
  return rank ? `${CPU_NAMES[seat]} (${rank})` : CPU_NAMES[seat];
}

// Applies a seat assignment to an engine player record (shared by every game engine).
export function applySeatPlayer(p, { isHuman, clientId, name, handedness, ...avatar } = {}) {
  const def = SEAT_DEFS[p.seat];
  p.isHuman = Boolean(isHuman);
  p.clientId = clientId || null;
  if (!p.isHuman) {
    p.color = def.color;
    p.skin = def.skin;
    p.hair = def.hair;
    p.hairStyle = def.hairStyle;
    return;
  }
  const cleanName = sanitizeName(name);
  if (cleanName) p.name = cleanName;
  if (handedness === 'left' || handedness === 'right') p.handedness = handedness;
  Object.assign(p, sanitizeAvatar(avatar));
}

// Player-supplied display name: strings only, no control characters, max 14 chars.
export function sanitizeName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 14);
}

// Finite number from a client message (number or numeric string), else the fallback.
export function finiteNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

export function avatarOf(p) {
  return { color: p.color, skin: p.skin, hair: p.hair, hairStyle: p.hairStyle };
}

// Validates an avatar update from a client; returns only the fields that are valid.
export function sanitizeAvatar({ color, skin, hair, hairStyle } = {}) {
  const out = {};
  const hex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  if (hex(color)) out.color = color;
  if (hex(skin)) out.skin = skin;
  if (hex(hair)) out.hair = hair;
  const style = Number(hairStyle);
  if (Number.isInteger(style) && style >= 0 && style < HAIR_STYLES) out.hairStyle = style;
  return out;
}

export const PHASE = {
  LOBBY: 'lobby',
  SERVE_READY: 'serve_ready',
  SERVE_TOSS: 'serve_toss',
  RALLY: 'rally',
  POINT_OVER: 'point_over',
  GAME_OVER: 'game_over',
  MATCH_OVER: 'match_over'
};

export const MSG = {
  RTC_REQUEST: 'rtc_request',
  RTC_OFFER: 'rtc_offer',
  RTC_ANSWER: 'rtc_answer',
  RTC_FALLBACK: 'rtc_fallback',
  QUICK_PLAY: 'quick_play',
  // Client -> Server
  CREATE_ROOM: 'create_room',
  JOIN_ROOM: 'join_room',
  LEAVE_ROOM: 'leave_room',
  SELECT_GAME: 'select_game',
  UPDATE_CONFIG: 'update_config',
  SELECT_SEAT: 'select_seat',
  UPDATE_PROFILE: 'update_profile',
  START_MATCH: 'start_match',
  REMATCH: 'rematch',
  RETURN_LOBBY: 'return_lobby',
  SWING: 'swing',
  TOSS: 'toss',
  BOWL_AIM: 'bowl_aim',
  BOWL_THROW: 'bowl_throw',
  POSE: 'pose',
  MOVE: 'move', // Tennis: screen-right and forward axes, each in [-1, 1]
  MOVE_NUDGE: 'move_nudge',
  PING: 'ping',
  CAST_STATUS: 'cast_status',

  // Server -> Client
  WELCOME: 'welcome',
  ROOM_STATE: 'room_state',
  GAME_STATE: 'game_state',
  GAME_EVENT: 'game_event',
  HAPTIC: 'haptic',
  PONG: 'pong',
  ERROR: 'error'
};

export const POINT_LABELS = ['0', '15', '30', '40', 'AD'];

export function formatScore(pointsBlue, pointsRed) {
  if (pointsBlue >= 3 && pointsRed >= 3) {
    if (pointsBlue === pointsRed) return { blue: '40', red: '40', call: 'DEUCE' };
    if (pointsBlue > pointsRed) return { blue: 'AD', red: '40', call: 'ADVANTAGE BLUE' };
    return { blue: '40', red: 'AD', call: 'ADVANTAGE RED' };
  }
  return {
    blue: POINT_LABELS[Math.min(pointsBlue, 3)],
    red: POINT_LABELS[Math.min(pointsRed, 3)],
    call: null
  };
}

export function netHeightAt(x) {
  const ratio = Math.min(1, Math.abs(x) / COURT.NET_POST_X);
  return COURT.NET_CENTER_HEIGHT + (COURT.NET_POST_HEIGHT - COURT.NET_CENTER_HEIGHT) * (ratio * ratio);
}

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
