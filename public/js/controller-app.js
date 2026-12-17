// Phone motion controller runtime + live POV pad + AirPlay court/alley streamer + Google Cast / Presentation sender
import {
  BOWLING_PHASE, GAMES, HAIR_COLORS, HAIR_STYLES, MII_COLORS, MSG, PHASE, SEAT_COLORS, SKIN_TONES, TEAMS, clamp, sanitizeAvatar
} from '../../shared/protocol.js';
import { GameSocket } from '/js/ws-client.js';
import { PhoneMotionController } from '/js/motion-controller.js';
import { CastBridge } from '/js/cast-bridge.js';
import { CourtRenderer } from '/js/court-renderer.js';
import { BowlingRenderer } from '/js/bowling-renderer.js';
import { TennisAudio } from '/js/audio.js';
import { miiSVG } from '/js/mii.js';
import { drawCountdown } from '/js/hud-theme.js';

const params = new URLSearchParams(window.location.search);
let roomCode = (params.get('room') || '').toUpperCase().trim();
let joinBaseUrl = location.origin;
const autoCastMode = params.get('cast') || '';
const autoAirplay = params.get('airplay') === '1';
const quickGame = params.get('quick');
// Zero-based seat index (the TV links use the one-based player number instead)
const urlSeat = /^[0-3]$/.test(params.get('seat') || '') ? Number(params.get('seat')) : undefined;

const $ = (id) => document.getElementById(id);
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// Header
const seatBadgeAvatar = $('seat-badge-avatar');
const seatBadgeNum = $('seat-badge-num');
const seatLabel = $('seat-label');
const seatRole = $('seat-role');
const connMeta = $('conn-meta');
const roomPill = $('room-pill');
const ctrlRtt = $('ctrl-rtt');
const btnCastTv = $('btn-cast-tv');
const castBtnLabel = $('cast-btn-label');

// Sensor banner
const sensorBanner = $('sensor-banner');
const sensorBannerText = $('sensor-banner-text');
const btnEnableSensors = $('btn-enable-sensors');
const btnMotion = $('btn-motion');
const sensorModeLabel = $('sensor-mode-label');

// Views
const ctrlLobbyView = $('ctrl-lobby-view');
const ctrlPlayView = $('ctrl-play-view');
const ctrlOverView = $('ctrl-over-view');
const ctrlOverTitle = $('ctrl-over-title');
const ctrlOverSub = $('ctrl-over-sub');
const overAvatar = $('over-avatar');
const ctrlErrorView = $('ctrl-error-view');
const errorTitle = $('ctrl-error-title');
const errorText = $('ctrl-error-text');
const errorAvatar = $('error-avatar');
const btnJoinRetry = $('btn-join-retry');
const confettiEl = $('ctrl-confetti');

// Lobby
const inputPlayerName = $('input-player-name');
const avatarPreview = $('avatar-preview');
const avatarStageBob = $('avatar-stage-bob');
const btnAvatarRandom = $('btn-avatar-random');
const pickColor = $('pick-color');
const pickSkin = $('pick-skin');
const pickHair = $('pick-hair');
const pickStyle = $('pick-style');
const seatPickerGrid = $('seat-picker-grid');
const ctrlModeRow = $('ctrl-mode-row');
const ctrlFormatRow = $('ctrl-format-row');
const ctrlBowlingFormatRow = $('ctrl-bowling-format-row');
const ctrlLobbyTip = $('ctrl-lobby-tip');
const startLabel = $('start-label');
const btnCtrlStart = $('btn-ctrl-start');
const btnCtrlRematch = $('btn-ctrl-rematch');
const btnCtrlLobby = $('btn-ctrl-lobby');

// Play
const ctrlTennisStrip = $('ctrl-tennis-strip');
const ctrlBowlingStrip = $('ctrl-bowling-strip');
const ctrlBowlFrame = $('ctrl-bowl-frame');
const ctrlBowlTurn = $('ctrl-bowl-turn');
const ctrlBowlScore = $('ctrl-bowl-score');
const ctrlGamesBlue = $('ctrl-games-blue');
const ctrlPtsBlue = $('ctrl-pts-blue');
const ctrlGamesRed = $('ctrl-games-red');
const ctrlPtsRed = $('ctrl-pts-red');
const ctrlTeamBlue = $('ctrl-team-blue');
const ctrlTeamRed = $('ctrl-team-red');
const ctrlPrompt = $('ctrl-prompt');
const countdownCanvas = $('pad-countdown');
const racketPad = $('racket-pad');
const padCanvas = $('pad-canvas');
const padRing = $('pad-ring');
const padSparkles = $('pad-sparkles');
const padCue = $('pad-cue');
const padPose = $('pad-pose');
const racketSvg = $('racket-svg');
const bowlingBallSvg = $('bowling-ball-svg');
const padHint = $('pad-hint');
const shotFeedback = $('shot-feedback');
const shotFeedbackMain = $('shot-feedback-main');
const shotFeedbackTag = $('shot-feedback-tag');
const shotModGroup = $('shot-mod-group');
const bowlingControlsGroup = $('bowling-controls-group');
const btnBowlLeft = $('btn-bowl-left');
const inputBowlPos = $('input-bowl-pos');
const btnBowlCenter = $('btn-bowl-center');
const btnBowlRight = $('btn-bowl-right');
const swingMeterFill = $('swing-meter-fill');
const btnTapAction = $('btn-tap-action');
const moveStick = $('move-stick');
const moveGrip = $('move-grip');
const aBtnLabel = $('a-btn-label');
const btnCalibrate = $('btn-calibrate');

// Cast sheet
const castModal = $('cast-modal');
const btnCloseCastModal = $('btn-close-cast-modal');
const castStatusLine = $('cast-status-line');
const castStatusText = $('cast-status-text');
const castTvUrl = $('cast-tv-url');
const ownScreenUrl = $('own-screen-url');
const btnOwnCopy = $('btn-own-copy');
const btnOwnOpen = $('btn-own-open');
const btnCastGoogle = $('btn-cast-google');
const btnCastAirplay = $('btn-cast-airplay');
const btnCastWindow = $('btn-cast-window');
const airplayPip = $('airplay-pip');
const airplayVideo = $('airplay-video');
const btnAirplayPickerInline = $('btn-airplay-picker-inline');
const btnHidePip = $('btn-hide-pip');

// Settings sheet
const btnCtrlSettings = $('btn-ctrl-settings');
const settingsModal = $('settings-modal');
const btnCloseSettings = $('btn-close-settings');
const inputSensitivity = $('input-sensitivity');
const sensVal = $('sens-val');
const chkPhoneSound = $('chk-phone-sound');
const chkPadView = $('chk-pad-view');
const btnModalLobby = $('btn-modal-lobby');

const toastEl = $('toast');

const TEAM_CSS = ['var(--seat-1, #34BEED)', 'var(--seat-2, #F0503C)'];
const seatCss = (seat) => `var(--seat-${seat + 1}, ${SEAT_COLORS[seat]})`;

// State
let activeGameId = GAMES.TENNIS.id;
let myClientId = null;
let mySeat = urlSeat ?? 0;
let hasJoinedOnce = false;
let myHand = localStorage.getItem('pocketparty_hand') || 'right';
let myName = localStorage.getItem('pocketparty_name') || '';
let shotMod = 'auto';
let bowlHook = 0;
let bowlLaneX = 0.08;
let currentRoom = null;
let currentState = null;
let phoneSoundEnabled = localStorage.getItem('pocketparty_sound') !== 'off';
let padViewEnabled = Boolean(quickGame) || localStorage.getItem('pocketparty_padview') !== 'off';
let airplayRenderer = null;
let airplayRendererGameId = GAMES.TENNIS.id;
let airplayCanvas = null;
let mirroring = false;
let padRenderer = null;
let padRendererGameId = '';
let currentView = 'lobby';
let joined = false;
let lastTurnKey = '';
let lastInputAt = -Infinity;
let lastAimAt = -Infinity;
let feedbackTimer = null;
let toastTimer = null;
let enterTimer = null;

chkPhoneSound.checked = phoneSoundEnabled;
chkPadView.checked = padViewEnabled;
const savedSens = Number(localStorage.getItem('pocketparty_sens'));
if (savedSens) {
  inputSensitivity.value = String(savedSens);
  sensVal.textContent = `${savedSens.toFixed(2)}×`;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Game state arrives ~30 times a second; only touch the DOM when something changed.
function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function setData(el, key, value) {
  if (el.dataset[key] !== value) el.dataset[key] = value;
}

function setVar(el, name, value) {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

// Restarts a CSS animation that is driven by a class
function restart(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

function setPrompt(text, tone = '') {
  setText(ctrlPrompt, text);
  setData(ctrlPrompt, 'tone', tone);
}

function setPressed(selector, predicate) {
  document.querySelectorAll(selector).forEach((b) => {
    const on = predicate(b);
    if (b.classList.contains('active') !== on) b.classList.toggle('active', on);
    const aria = String(on);
    if (b.getAttribute('aria-pressed') !== aria) b.setAttribute('aria-pressed', aria);
  });
}

function toast(message, tone = '') {
  toastEl.textContent = message;
  toastEl.dataset.tone = tone;
  toastEl.classList.remove('is-hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('is-hidden'), tone === 'error' ? 5000 : 3000);
}

function openSheet(dlg) {
  if (dlg.open) return;
  resetControls();
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

function closeSheet(dlg) {
  if (!dlg.open) return;
  if (typeof dlg.close === 'function') dlg.close();
  else dlg.removeAttribute('open');
}

for (const dlg of [castModal, settingsModal]) {
  // Tap on the dimmed backdrop closes the sheet
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) closeSheet(dlg);
  });
}

const audio = new TennisAudio();
const socket = new GameSocket();
const castBridge = new CastBridge({
  roomCode: '',
  onMessage: (msg) => {
    if (msg?.type === 'CAST_TIMEOUT') castHelp('The receiver did not join. Check the Cast app ID or use Screen Mirroring.');
  },
  onStatusChange: (status) => {
    updateCastUI(status);
    if (status.active) $('cast-help').classList.add('hidden');
    socket.send({
      type: MSG.CAST_STATUS,
      active: status.active,
      method: status.method,
      deviceName: status.deviceName
    });
  }
});

fetch('/api/config')
  .then((r) => r.json())
  .then((cfg) => {
    joinBaseUrl = cfg.joinBaseUrl || location.origin;
    if (joined) updateCastUI(currentCastStatus());
    castBridge.castAppId ||= cfg.castAppId;
    castBridge.initGoogleCast();
  })
  .catch(() => {});

if (navigator.wakeLock?.request) {
  const requestWake = () => navigator.wakeLock.request('screen').catch(() => {});
  requestWake();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWake();
  });
}

// --- Avatar maker ---
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function randomAvatar() {
  return {
    color: pick(MII_COLORS),
    skin: pick(SKIN_TONES),
    hair: pick(HAIR_COLORS),
    hairStyle: Math.floor(Math.random() * HAIR_STYLES)
  };
}

function loadAvatar() {
  try {
    const saved = sanitizeAvatar(JSON.parse(localStorage.getItem('pocketparty_avatar') || '{}'));
    if (saved.color && saved.skin && saved.hair && saved.hairStyle !== undefined) return saved;
  } catch { /* fall through to a fresh random look */ }
  const fresh = randomAvatar();
  localStorage.setItem('pocketparty_avatar', JSON.stringify(fresh));
  return fresh;
}

let myAvatar = loadAvatar();
let avatarSyncTimer = 0;

function swatchHtml(values, selected, label) {
  return values.map((v, i) => (
    `<button type="button" class="swatch" role="radio" aria-checked="${v === selected}" aria-label="${label} ${i + 1}" data-value="${v}" style="--c:${v}"></button>`
  )).join('');
}

function renderPickers() {
  pickColor.innerHTML = swatchHtml(MII_COLORS, myAvatar.color, 'Colour');
  pickSkin.innerHTML = swatchHtml(SKIN_TONES, myAvatar.skin, 'Skin tone');
  pickHair.innerHTML = swatchHtml(HAIR_COLORS, myAvatar.hair, 'Hair colour');
  let styles = '';
  for (let i = 0; i < HAIR_STYLES; i++) {
    styles += `<button type="button" class="style-pick" role="radio" aria-checked="${i === myAvatar.hairStyle}" aria-label="Hair style ${i + 1}" data-value="${i}">${miiSVG({ ...myAvatar, hairStyle: i, mood: 'neutral' }, { full: false })}</button>`;
  }
  pickStyle.innerHTML = styles;
}

function renderAvatarPreview() {
  avatarPreview.innerHTML = miiSVG({ ...myAvatar, mood: 'neutral' }, { full: true });
  // The idle blink is pure CSS on the eye shapes
  avatarPreview.querySelectorAll('ellipse[rx="3.6"], circle[r="1.3"]').forEach((el) => el.classList.add('blink'));
  seatBadgeAvatar.innerHTML = miiSVG({ ...myAvatar, mood: 'happy' }, { full: false });
}

function syncAvatarSoon() {
  clearTimeout(avatarSyncTimer);
  avatarSyncTimer = setTimeout(() => socket.send({ type: MSG.UPDATE_PROFILE, avatar: myAvatar }), 150);
}

function applyAvatar(next, { bounce = true } = {}) {
  myAvatar = { ...myAvatar, ...next };
  localStorage.setItem('pocketparty_avatar', JSON.stringify(myAvatar));
  renderAvatarPreview();
  renderPickers();
  if (bounce) restart(avatarStageBob, 'is-bounce');
  lastSeatKey = '';
  if (currentRoom) renderSeatPicker(currentRoom);
  syncAvatarSoon();
}

function bindPicker(container, key, parse = (v) => v) {
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    const value = parse(btn.dataset.value);
    if (myAvatar[key] === value) {
      restart(avatarStageBob, 'is-bounce');
      return;
    }
    applyAvatar({ [key]: value });
  });
}
bindPicker(pickColor, 'color');
bindPicker(pickSkin, 'skin');
bindPicker(pickHair, 'hair');
bindPicker(pickStyle, 'hairStyle', Number);

btnAvatarRandom.addEventListener('click', () => {
  restart(btnAvatarRandom, 'is-spin');
  applyAvatar(randomAvatar());
});

document.querySelectorAll('.avatar-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.avatar-tab').forEach((t) => {
      const on = t === tab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.avatar-panel').forEach((p) => {
      const on = p.dataset.panel === tab.dataset.tab;
      p.classList.toggle('hidden', !on);
      if (on) restart(p, 'is-entering');
    });
  });
});

renderAvatarPreview();
renderPickers();
if (myName) inputPlayerName.value = myName;

// --- Views ---
const VIEWS = { lobby: ctrlLobbyView, play: ctrlPlayView, over: ctrlOverView, error: ctrlErrorView };

function setView(name) {
  if (name === currentView) return;
  resetControls();
  lastInputAt = -Infinity;
  currentView = name;
  for (const [key, el] of Object.entries(VIEWS)) {
    if (key !== name) {
      el.classList.add('hidden');
      el.classList.remove('is-entering');
    }
  }
  const el = VIEWS[name];
  el.classList.remove('hidden');
  restart(el, 'is-entering');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => el.classList.remove('is-entering'), 1200);
  document.body.dataset.view = name;
  if (name === 'lobby') lastTurnKey = '';
  if (name === 'play' && castBridge.activeMethod === 'airplay') airplayPip.classList.add('hidden');
  if (name === 'error') {
    closeSheet(castModal);
    closeSheet(settingsModal);
  }
  if (name !== 'over') {
    lastOverKey = '';
    confettiEl.classList.remove('is-on');
  }
  window.scrollTo(0, 0);
  syncPadRenderer();
}

// --- Live POV on the pad ---
function feedsGame(state, gameId) {
  return !state || !state.gameId || state.gameId === gameId;
}

function createRenderer(gameId, canvas, options) {
  const r = gameId === GAMES.BOWLING.id ? new BowlingRenderer(canvas, options) : new CourtRenderer(canvas, options);
  r.setRoomCode(roomCode);
  if (currentState && feedsGame(currentState, gameId)) r.updateState(currentState);
  return r;
}

function sizePadCanvas() {
  const rect = { width: racketPad.clientWidth, height: racketPad.clientHeight };
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const w = Math.round(Math.min(rect.width * dpr, mirroring ? 1600 : 640));
  const h = Math.round(w * (rect.height / rect.width));
  if (padCanvas.width !== w) padCanvas.width = w;
  if (padCanvas.height !== h) padCanvas.height = h;
}

function syncPadRenderer() {
  const live = (mirroring || padViewEnabled) && currentView === 'play' && !document.hidden;
  setData(racketPad, 'live', String(mirroring || padViewEnabled));
  if (!live) {
    padRenderer?.stop();
    return;
  }
  const gameId = activeGameId === GAMES.BOWLING.id ? GAMES.BOWLING.id : GAMES.TENNIS.id;
  if (!padRenderer || padRendererGameId !== gameId) {
    padRenderer?.stop();
    padRendererGameId = gameId;
    sizePadCanvas();
    padRenderer = createRenderer(gameId, padCanvas, { showEmbeddedHud: false, pov: mySeat });
  }
  padRenderer.showEmbeddedHud = mirroring;
  padRenderer.pov = mirroring ? 'auto' : mySeat;
  padRenderer.start();
}

if (window.ResizeObserver) new ResizeObserver(sizePadCanvas).observe(racketPad);
document.addEventListener('visibilitychange', syncPadRenderer);

// --- Motion controller ---
const motion = new PhoneMotionController({
  handedness: myHand,
  inputMode: () => {
    if (!canAct() || swipeStart || ctrlPlayView.querySelector('button:active, input:active') || performance.now() - lastInputAt < 200) return null;
    if (activeGameId === GAMES.BOWLING.id) return isMyBowlingTurn() ? 'bowl' : null;
    if (currentState.phase === PHASE.RALLY) {
      const player = currentState.players[mySeat];
      const incoming = currentState.ball.vz * (player.team === TEAMS.BLUE ? 1 : -1) > 0;
      return incoming ? 'return' : null;
    }
    return currentState.serverSeat === mySeat ? currentState.phase : null;
  },
  isServeReadyFn: () => activeGameId === GAMES.TENNIS.id && currentState?.phase === PHASE.SERVE_READY && currentState?.serverSeat === mySeat,
  onToss: () => triggerToss(),
  onSwing: (swing) => triggerSwing(swing),
  onPose: (pose) => {
    if (currentView !== 'play' || currentState?.countdown || swipeStart || settingsModal.open || castModal.open) return;
    // Keep the last steady lane angle through a bowling follow-through.
    if (activeGameId === GAMES.BOWLING.id && (motion.lastEnergy > 0.2 || !isMyBowlingTurn() || inputBowlPos.matches(':active'))) return;
    if (joined) socket.send({ type: MSG.POSE, pose });
    const deg = clamp(pose.roll * 45, -45, 45);
    const tilt = clamp(pose.pitch * 18, -22, 22);
    setPose(`translate3d(0, ${tilt.toFixed(1)}px, 0) rotate(${deg.toFixed(1)}deg)`);
  },
  onSensorState: (st) => {
    const checking = st.permission === 'checking';
    btnEnableSensors.disabled = btnMotion.disabled = checking;
    btnCalibrate.disabled = !st.active;
    btnMotion.setAttribute('aria-pressed', String(st.active));
    btnMotion.title = st.active ? 'Turn off motion' : 'Turn on motion';
    btnMotion.setAttribute('aria-label', btnMotion.title);
    sensorBanner.classList.toggle('hidden', st.active);
    sensorBanner.classList.toggle('warn', st.permission === 'denied' || st.permission === 'unavailable');
    if (st.active) {
      setText(sensorModeLabel, 'Motion on');
      toast('Motion on · Use the target to recenter');
      startMeterLoop();
    } else if (checking) {
      setText(sensorModeLabel, 'Hold still…');
      setText(btnEnableSensors, 'Checking…');
    } else if (st.permission === 'off') {
      setText(sensorModeLabel, 'Touch');
      setText(btnEnableSensors, 'Turn on motion');
      setText(sensorBannerText, 'Hold still in your playing position, then turn on motion.');
      setMeter(0);
      setPose('');
    } else if (st.permission === 'denied' || st.permission === 'unavailable') {
      const needsHttps = window.location.protocol !== 'https:' && window.location.hostname !== 'localhost';
      sensorBannerText.textContent = needsHttps
        ? 'Motion needs a secure (https) link. Swipe on the court to play for now.'
        : `Motion is off (${(st.reason || 'no sensor access').toLowerCase()}). Swipe on the court to play.`;
      btnEnableSensors.textContent = 'Try again';
      setText(sensorModeLabel, 'Touch');
      if (currentView === 'play') toast(sensorBannerText.textContent, 'error');
    }
  }
});
if (savedSens) motion.setSensitivity(savedSens);

const isLikelyMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
if (!isLikelyMobile && !PhoneMotionController.needsPermissionPrompt()) {
  sensorBannerText.textContent = 'On a computer, swipe the court or press Space to swing.';
  btnEnableSensors.textContent = 'Try motion';
  btnEnableSensors.classList.replace('btn-primary', 'btn-line');
}

// Pose and swipe both drive the same wrapper; only write when the value changes
let lastPose = '';
function setPose(value) {
  if (value === lastPose) return;
  lastPose = value;
  padPose.style.transform = value;
}

// Live power meter: only runs while sensors stream, and only writes on change
let meterRaf = 0;
let lastMeter = -1;
function setMeter(v) {
  const q = Math.round(clamp(v, 0, 1) * 100);
  if (q === lastMeter) return;
  lastMeter = q;
  swingMeterFill.style.transform = `scaleX(${q / 100})`;
}
function startMeterLoop() {
  if (meterRaf) return;
  const loop = () => {
    if (!motion.sensorActive) { meterRaf = 0; return; }
    if (!document.hidden && currentView === 'play' && !swipeStart && performance.now() - lastInputAt > 300) setMeter(motion.lastEnergy);
    meterRaf = requestAnimationFrame(loop);
  };
  meterRaf = requestAnimationFrame(loop);
}

let meterTimeout;
function pulseMeter(power) {
  clearTimeout(meterTimeout);
  setMeter(power);
  meterTimeout = setTimeout(() => { if (!motion.sensorActive && !swipeStart) setMeter(0); }, 300);
}

// --- Swing / toss dispatch ---
function canAct() {
  return joined && currentView === 'play' && currentState && !currentState.countdown &&
    !btnTapAction.disabled && !castModal.open && !settingsModal.open && !document.hidden;
}

function triggerToss() {
  if (!canAct() || currentState.phase !== PHASE.SERVE_READY || currentState.serverSeat !== mySeat) return;
  if (performance.now() - lastInputAt < 200) return;
  lastInputAt = performance.now();
  audio.unlock();
  if (phoneSoundEnabled) audio.playToss();
  flashPad();
  animateRacket('is-toss');
  socket.send({ type: MSG.TOSS });
}

function isMyBowlingTurn() {
  return joined && !currentState?.countdown && activeGameId === GAMES.BOWLING.id &&
    currentState?.phase === BOWLING_PHASE.AIMING &&
    currentState?.activeSeat === mySeat;
}

function triggerSwing(raw = {}) {
  if (!canAct() || performance.now() - lastInputAt < 180) return;
  audio.unlock();
  if (activeGameId === GAMES.BOWLING.id) {
    if (!isMyBowlingTurn()) return;
    lastInputAt = performance.now();
    const power = clamp(raw.power ?? 0.82, 0.35, 1.0);
    socket.send({ type: MSG.BOWL_THROW, power, spin: bowlHook });
    if (phoneSoundEnabled) audio.playWhoosh(power);
    flashPad();
    pulseMeter(power);
    restart(bowlingBallSvg, 'is-bowl');
    return;
  }

  const isServeReady = currentState?.phase === PHASE.SERVE_READY && currentState?.serverSeat === mySeat;
  if (isServeReady) {
    triggerToss();
    return;
  }

  lastInputAt = performance.now();
  let spin = raw.spin ?? 0;
  let elevation = raw.elevation || 'flat';
  if (shotMod === 'topspin' || shotMod === 'slice') {
    elevation = 'flat';
    spin = shotMod === 'topspin' ? 0.82 : -0.78;
  } else if (shotMod === 'lob') elevation = 'lob';

  const payload = {
    type: MSG.SWING,
    power: clamp(raw.power ?? 0.78, 0.25, 1.0),
    spin: clamp(spin, -1, 1),
    aim: clamp(raw.aim ?? 0, -1, 1),
    elevation,
    side: raw.side || 'auto'
  };

  socket.send(payload);
  if (phoneSoundEnabled) audio.playWhoosh(payload.power);
  flashPad();
  pulseMeter(payload.power);
  animateRacket(payload.side === 'backhand' ? 'is-swing-back' : 'is-swing');
}

function animateRacket(animation) {
  racketSvg.classList.remove('is-swing', 'is-swing-back', 'is-toss');
  restart(racketSvg, animation);
}

function aimBowlingLane(x, center = false) {
  if (!isMyBowlingTurn()) return;
  bowlLaneX = clamp(x, -0.42, 0.42);
  lastAimAt = performance.now();
  inputBowlPos.value = String(bowlLaneX);
  setAim(bowlLaneX);
  socket.send({ type: MSG.BOWL_AIM, laneX: bowlLaneX, aimAngle: center ? 0 : undefined, spin: bowlHook });
}

function nudgeBowlingLane(delta) {
  aimBowlingLane(bowlLaneX + delta);
}

function flashPad() {
  restart(racketPad, 'swing-flash');
  restart(btnTapAction, 'is-hit');
}

// Pad celebration: ring, sparkles, then the bubble springs in
const SPARKLE_COUNT = 8;
for (let i = 0; i < SPARKLE_COUNT; i++) {
  const s = document.createElement('i');
  const angle = (360 / SPARKLE_COUNT) * i + (i % 2 ? 12 : -8);
  s.style.setProperty('--a', `${angle}deg`);
  s.style.setProperty('--d', `${70 + (i % 3) * 18}px`);
  s.style.setProperty('--s', String(0.7 + (i % 4) * 0.18));
  padSparkles.appendChild(s);
}

function popPad({ big = false } = {}) {
  restart(padRing, 'is-pop');
  if (reducedMotion) return;
  padSparkles.dataset.big = String(big);
  restart(padSparkles, 'is-pop');
}

function showShotFeedback(text, tag = '', { sparkle = false, big = false } = {}) {
  setText(shotFeedbackMain, text);
  setText(shotFeedbackTag, tag);
  shotFeedbackTag.classList.toggle('hidden', !tag);
  setData(shotFeedback, 'big', String(big));
  shotFeedback.classList.remove('hidden');
  restart(shotFeedback, 'is-pop');
  if (sparkle) popPad({ big });
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => shotFeedback.classList.add('hidden'), 950);
}

// --- AirPlay offscreen renderer -> live video stream ---
function ensureAirPlayRendererForGame(gameId) {
  const normalized = gameId === GAMES.BOWLING.id ? GAMES.BOWLING.id : GAMES.TENNIS.id;
  if (!airplayCanvas || !airplayRenderer || airplayRendererGameId === normalized) return;
  airplayRenderer.stop();
  airplayRendererGameId = normalized;
  airplayRenderer = createRenderer(normalized, airplayCanvas, { showEmbeddedHud: true, pov: 'auto' });
  airplayRenderer.start();
}

function ensureAirPlayStreamReady() {
  if (airplayRenderer) return;
  airplayCanvas = document.createElement('canvas');
  airplayCanvas.width = 1280;
  airplayCanvas.height = 720;
  airplayRendererGameId = activeGameId;
  airplayRenderer = createRenderer(activeGameId, airplayCanvas, { showEmbeddedHud: true, pov: 'auto' });
  airplayRenderer.start();
  castBridge.attachAirPlayStream(airplayVideo, airplayCanvas, audio.getMediaStreamTrack());
}

const METHOD_LABELS = {
  google_cast: 'Chromecast',
  presentation: 'Chrome casting',
  airplay: 'AirPlay',
  window: 'TV window'
};

function ownScreenLink() {
  return `${joinBaseUrl}/tv?room=${roomCode}&pov=${mySeat + 1}`;
}

function updateCastUI(status) {
  $('btn-stop-cast').classList.toggle('hidden', !status.active && !airplayRenderer && !castBridge.castSession && !castBridge.presentationConnection);
  setText(castTvUrl, `${joinBaseUrl.replace(/^https?:\/\//, '')}/tv?room=${roomCode}`);
  setText(ownScreenUrl, ownScreenLink());
  if (status.active) {
    const name = status.deviceName || METHOD_LABELS[status.method] || 'TV';
    castStatusText.textContent = `Showing on ${name}`;
    castStatusLine.dataset.state = 'on';
    castBtnLabel.textContent = 'On TV';
    btnCastTv.dataset.active = 'true';
  } else {
    castStatusText.textContent = 'Not showing on a TV yet';
    castStatusLine.dataset.state = 'off';
    castBtnLabel.textContent = 'Cast';
    btnCastTv.dataset.active = 'false';
  }
}

function currentCastStatus() {
  return { active: Boolean(castBridge.activeMethod), method: castBridge.activeMethod, deviceName: castBridge.deviceName };
}

// --- Socket handlers ---
function joinRoom() {
  const profile = { role: 'controller', name: myName || undefined, handedness: myHand, avatar: myAvatar };
  if (roomCode || params.has('room')) {
    socket.send({
      type: MSG.JOIN_ROOM,
      ...profile,
      roomCode,
      preferredSeat: hasJoinedOnce ? mySeat : urlSeat
    });
  } else if (quickGame) {
    socket.send({ type: MSG.QUICK_PLAY, ...profile, gameId: quickGame });
  } else {
    socket.send({ type: MSG.CREATE_ROOM, ...profile });
  }
}

$('copy-invite').addEventListener('click', async () => {
  if (!joined) return;
  const link = `${joinBaseUrl}/play?room=${encodeURIComponent(roomCode)}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite copied');
  } catch {
    window.prompt('Copy this invite link', link);
  }
});

$('quick-search').querySelector('a').addEventListener('click', () => {
  socket.send({ type: MSG.LEAVE_ROOM });
  socket.close();
});

socket.on('open', () => {
  connMeta.dataset.conn = 'on';
  document.body.dataset.conn = 'on';
  joined = false;
  joinRoom();
});

socket.on('close', () => {
  resetControls();
  connMeta.dataset.conn = 'off';
  document.body.dataset.conn = 'off';
  document.body.dataset.joined = 'false';
  btnCastTv.disabled = true;
  joined = false;
  setText(ctrlRtt, 'Reconnecting…');
});

socket.on('rtt', (ms) => {
  setText(ctrlRtt, `${socket.mode === 'rtc' ? 'RTC' : 'WS'} · ${ms} ms`);
});

socket.on(MSG.WELCOME, (msg) => {
  const firstJoin = !hasJoinedOnce;
  joined = true;
  btnCastTv.disabled = false;
  document.body.dataset.joined = 'true';
  myClientId = msg.clientId;
  mySeat = msg.seat;
  hasJoinedOnce = true;
  roomCode = msg.roomCode;
  roomPill.textContent = roomCode;
  setText($('invite-code'), roomCode);
  castBridge.setRoomCode(roomCode);
  if (airplayRenderer) airplayRenderer.setRoomCode(roomCode);
  if (padRenderer) padRenderer.setRoomCode(roomCode);
  applySeatIdentity();

  const url = new URL(window.location.href);
  if (firstJoin) {
    url.searchParams.set('room', roomCode);
    url.searchParams.delete('cast');
    url.searchParams.delete('airplay');
    url.searchParams.delete('quick');
    window.history.replaceState({}, '', url.toString());
  }

  updateCastUI(currentCastStatus());
  if (firstJoin && (autoCastMode || autoAirplay)) {
    openSheet(castModal);
    (autoAirplay ? btnCastAirplay : btnCastGoogle).focus();
  }
});

// An error before a seat is granted means the join failed: show a way out instead of dead controls
function joinErrorTitle(message) {
  const m = String(message).toLowerCase();
  if (m.includes('full')) return 'Room is full';
  if (m.includes('in progress')) return 'Match in progress';
  if (m.includes('not found')) return 'Room not found';
  return 'Couldn’t join';
}

function showJoinError(message) {
  setText(errorTitle, joinErrorTitle(message));
  setText(errorText, message || 'Something went wrong. Try again in a moment.');
  errorAvatar.innerHTML = miiSVG({ ...myAvatar, mood: 'sad' }, { full: true });
  setText(seatLabel, 'Not in a room');
  setText(roomPill, roomCode || '····');
  setText(seatRole, '');
  setText(seatBadgeNum, '–');
  btnJoinRetry.disabled = false;
  setText(btnJoinRetry, 'Try again');
  setView('error');
}

socket.on(MSG.ERROR, ({ message }) => {
  if (!joined) showJoinError(message);
  else toast(message, 'error');
});

btnJoinRetry.addEventListener('click', () => {
  btnJoinRetry.disabled = true;
  setText(btnJoinRetry, 'Trying…');
  joinRoom();
  // A failed retry answers with another error; if nothing came back, let the player press again
  setTimeout(() => {
    if (currentView === 'error') {
      btnJoinRetry.disabled = false;
      setText(btnJoinRetry, 'Try again');
    }
  }, 2500);
});

function seatRoleText(s, isBowling) {
  if (isBowling) return `Bowler ${s.seat + 1}`;
  return `${s.team === TEAMS.BLUE ? 'Blue' : 'Red'} ${s.role === 'front' ? 'net' : 'baseline'}`;
}

// Seat colour is the player's identity: header badge, ring, pad glow
function applySeatIdentity() {
  setVar(document.body, '--me', seatCss(mySeat));
  setText(seatBadgeNum, String(mySeat + 1));
  if (padRenderer) padRenderer.pov = mirroring ? 'auto' : mySeat;
  setText(ownScreenUrl, ownScreenLink());
}

socket.on(MSG.ROOM_STATE, ({ room }) => {
  currentRoom = room;
  activeGameId = room.gameId || GAMES.TENNIS.id;
  const isBowling = activeGameId === GAMES.BOWLING.id;
  ensureAirPlayRendererForGame(activeGameId);

  const mine = room.seats.find((s) => s.clientId === myClientId);
  if (mine) {
    if (mySeat !== mine.seat) resetControls();
    mySeat = mine.seat;
    applySeatIdentity();
    setText(seatLabel, mine.name);
    setText(seatRole, `${seatRoleText(mine, isBowling)} ·`);
    setData(ctrlTeamBlue.parentElement, 'mine', String(mine.team === TEAMS.BLUE));
    setData(ctrlTeamRed.parentElement, 'mine', String(mine.team === TEAMS.RED));
    if (!inputPlayerName.value && document.activeElement !== inputPlayerName && mine.name) inputPlayerName.placeholder = mine.name;
  }

  setPressed('#ctrl-game-group .game-tile', (b) => b.dataset.game === activeGameId);
  ctrlModeRow.classList.toggle('hidden', isBowling);
  ctrlFormatRow.classList.toggle('hidden', isBowling);
  ctrlBowlingFormatRow.classList.toggle('hidden', !isBowling);
  ctrlTennisStrip.classList.toggle('hidden', isBowling);
  ctrlBowlingStrip.classList.toggle('hidden', !isBowling);
  racketSvg.classList.toggle('hidden', isBowling);
  bowlingBallSvg.classList.toggle('hidden', !isBowling);
  shotModGroup.classList.toggle('hidden', isBowling);
  bowlingControlsGroup.classList.toggle('hidden', !isBowling);
  setData(document.body, 'game', activeGameId);

  setPressed('#ctrl-mode-group .seg-btn', (b) => b.dataset.mode === room.mode);
  setPressed('#ctrl-format-group .seg-btn', (b) => b.dataset.format === room.format);
  setPressed('#ctrl-bowling-format-group .seg-btn', (b) => b.dataset.format === room.format);
  setPressed('#ctrl-diff-group .seg-btn', (b) => b.dataset.diff === room.difficulty);

  setText(startLabel, isBowling ? 'Start bowling' : 'Start tennis');
  if (isBowling) {
    setText(ctrlLobbyTip, 'Drag sideways to aim. Swipe up or swing forward to roll.');
    setText(padHint, 'Swing forward, or swipe up on the lane.');
  } else {
    setText(ctrlLobbyTip, 'Drag Move to run, release for auto-positioning. Tap A or swing on gold.');
    setText(padHint, 'Swing your phone, or swipe across the court.');
  }

  renderSeatPicker(room);
  ctrlLobbyView.classList.toggle('searching', room.quickPlay);
  btnModalLobby.classList.toggle('hidden', room.quickPlay);
  $('quick-search').classList.toggle('hidden', !room.quickPlay);
  if (room.quickPlay) {
    setText($('quick-game'), isBowling ? 'Quick Play · Bowling' : 'Quick Play · Tennis');
    setText(startLabel, 'Play the computer now');
    setText(ctrlLobbyTip, 'Your match starts as soon as another player joins.');
  }

  if (room.phase === PHASE.LOBBY) setView('lobby');
  else if (room.phase === PHASE.MATCH_OVER) setView('over');
  else setView('play');
  syncPadRenderer();
});

// --- Match over ---
let lastOverKey = '';
const CONFETTI_COLORS = ['#34BEED', '#F0503C', '#5CC24A', '#F5A623', '#FFC928', '#FFFFFF'];
let confettiBuilt = false;

function buildConfetti() {
  if (confettiBuilt) return;
  confettiBuilt = true;
  for (let i = 0; i < 36; i++) {
    const p = document.createElement('i');
    p.style.setProperty('--x', `${(Math.random() * 100).toFixed(1)}%`);
    p.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 120)}px`);
    p.style.setProperty('--r', `${Math.round(360 + Math.random() * 540)}deg`);
    p.style.setProperty('--t', `${(2.6 + Math.random() * 1.6).toFixed(2)}s`);
    p.style.setProperty('--w', `${(Math.random() * 0.9).toFixed(2)}s`);
    p.style.setProperty('--c', CONFETTI_COLORS[i % CONFETTI_COLORS.length]);
    confettiEl.appendChild(p);
  }
}

function renderOver(title, sub, iWon) {
  setText(ctrlOverTitle, title);
  setText(ctrlOverSub, sub);
  const key = `${iWon}|${title}|${sub}`;
  if (key === lastOverKey) return;
  lastOverKey = key;
  overAvatar.innerHTML = miiSVG({ ...myAvatar, mood: iWon ? 'happy' : 'sad' }, { full: true });
  setData(overAvatar, 'mood', iWon ? 'happy' : 'sad');
  setData(ctrlOverView, 'win', String(iWon));
  if (iWon && !reducedMotion) {
    buildConfetti();
    restart(confettiEl, 'is-on');
  } else {
    confettiEl.classList.remove('is-on');
  }
  if (phoneSoundEnabled && iWon) audio.playFanfare?.('match');
}

function setAction(label, enabled = true) {
  setText(aBtnLabel, label);
  if (btnTapAction.disabled === enabled) btnTapAction.disabled = !enabled;
}

function setReady(on, cue = 'Swing now!') {
  if (on && !racketPad.classList.contains('is-ready')) {
    shotFeedback.classList.add('hidden');
    if (cue === 'Swing now!' && !document.hidden) motion.vibrate('ready');
  }
  if (racketPad.classList.contains('is-ready') !== on) racketPad.classList.toggle('is-ready', on);
  if (on) setText(padCue, cue);
}

function setAim(x) {
  setVar(racketPad, '--aim', String(Math.round(clamp(x, -0.5, 0.5) * 100) / 100));
}

// The server resets aim and hook at the start of every turn; mirror that so the guide and the throw agree
function syncBowlTurn(state, isMyTurn) {
  if (state.phase !== BOWLING_PHASE.AIMING) return;
  const key = `${state.activeSeat}|${state.currentFrame}|${state.currentRoll}`;
  if (key === lastTurnKey) return;
  lastTurnKey = key;
  if (!isMyTurn) return;
  bowlHook = Math.abs(state.previewSpin || 0) > 0.05 ? Math.sign(state.previewSpin) * 0.75 : 0;
  setPressed('#bowling-hook-group .seg-btn', (b) => Number(b.dataset.hook) === bowlHook);
  bowlLaneX = state.aimX ?? bowlLaneX;
  if (inputBowlPos) inputBowlPos.value = String(bowlLaneX);
}

function updateCountdown(state) {
  const cue = state.countdown;
  const visible = Boolean(cue || state.goTime);
  if (phoneSoundEnabled) audio.countdown(state);
  countdownCanvas.classList.toggle('hidden', !visible);
  setData(racketPad, 'waiting', String(Boolean(cue)));
  if (!visible) return;
  const width = countdownCanvas.clientWidth * 2;
  const height = countdownCanvas.clientHeight * 2;
  if (!mirroring && width && height) {
    if (countdownCanvas.width !== width) countdownCanvas.width = width;
    if (countdownCanvas.height !== height) countdownCanvas.height = height;
    const ctx = countdownCanvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    drawCountdown(ctx, width, height, state, reducedMotion, mySeat);
  }
  if (!cue) return;
  if (swipeStart) clearSwipeVisual();
  setReady(false);
  const result = cue.remaining > cue.duration && cue.result;
  const mine = cue.seat === mySeat;
  const bowling = state.gameId === GAMES.BOWLING.id;
  let hint = bowling ? 'Line up your shot' : 'Get ready to toss';
  if (!mine) hint = bowling ? 'Watch the lane' : 'Watch for the serve';
  setPrompt(result ? `Roll complete · ${result.text}` : `${hint} · ${Math.ceil(cue.remaining)}`, 'wait');
  setAction(result ? 'Score' : 'Ready', false);
}

socket.on(MSG.GAME_STATE, ({ state }) => {
  currentState = state;
  if (state.searchSeconds != null) {
    setText($('quick-seconds'), String(state.searchSeconds));
    $('quick-progress').value = 15 - state.searchSeconds;
  }
  if (state.gameId && state.gameId !== activeGameId) {
    activeGameId = state.gameId;
    ensureAirPlayRendererForGame(activeGameId);
    syncPadRenderer();
  }
  if (airplayRenderer && feedsGame(state, airplayRendererGameId)) airplayRenderer.updateState(state);
  if (padRenderer && feedsGame(state, padRendererGameId)) padRenderer.updateState(state);
  updateCountdown(state);
  const movable = canMove();
  if (!movable && (stickPointer !== null || moveTimer)) resetControls();
  if (moveStick.ariaDisabled !== String(!movable)) moveStick.ariaDisabled = String(!movable);

  if (state.gameId === GAMES.BOWLING.id) {
    setText(ctrlBowlFrame, `Frame ${state.currentFrame}/${state.totalFrames}`);
    const me = state.players?.[mySeat];
    setText(ctrlBowlScore, String(me?.totalScore ?? 0));
    const isMyTurn = state.activeSeat === mySeat;
    syncBowlTurn(state, isMyTurn);
    const bowler = state.players?.[state.activeSeat];
    const bowlerName = bowler?.name || 'Computer';
    const showingResult = state.countdown?.remaining > state.countdown?.duration;
    setText(ctrlBowlTurn, showingResult ? 'Roll complete' : isMyTurn ? 'Your turn' : `${bowlerName}’s turn`);
    setData(ctrlBowlTurn, 'mine', String(isMyTurn));
    if (performance.now() - lastAimAt > 180) bowlLaneX = state.aimX ?? bowlLaneX;
    setAim(bowlLaneX);
    const canAim = isMyBowlingTurn();
    if (bowlingControlsGroup.inert !== !canAim) bowlingControlsGroup.inert = !canAim;
    if (state.countdown) return;
    if (!inputBowlPos.matches(':active')) {
      const v = String(bowlLaneX);
      if (inputBowlPos.value !== v) inputBowlPos.value = v;
      inputBowlPos.disabled = !isMyTurn || state.phase !== BOWLING_PHASE.AIMING;
    }
    setReady(isMyTurn && state.phase === BOWLING_PHASE.AIMING, motion.sensorActive ? 'Swing forward' : 'Swipe up to roll');

    if (state.phase === BOWLING_PHASE.AIMING) {
      if (isMyTurn) {
        const tilt = motion.sensorActive && motion.lastRawOrientation;
        setPrompt(tilt ? 'Tilt to aim · Swing forward to roll' : 'Slide to aim · Swipe up to roll', 'go');
        setAction('Bowl');
      } else {
        setPrompt(`${bowlerName} is bowling`, 'wait');
        setAction('Wait', false);
      }
    } else if (state.phase === BOWLING_PHASE.ROLLING) {
      setPrompt('Rolling…', 'wait');
      setAction('Rolling', false);
    } else if (state.phase === BOWLING_PHASE.PIN_SETTLE) {
      setPrompt(state.callout?.text ? sentence(state.callout.text) : 'Counting pins…', '');
      setAction('Counting', false);
    } else if (state.phase === BOWLING_PHASE.MATCH_OVER) {
      const iWon = Array.isArray(state.winnerSeats) ? state.winnerSeats.includes(mySeat) : state.winnerSeat === mySeat;
      const winner = state.players?.[state.winnerSeats?.[0] ?? state.winnerSeat];
      const score = `You scored ${me?.totalScore ?? 0} over ${state.totalFrames} frames.`;
      renderOver(iWon ? 'You win!' : 'Good game', iWon || !winner ? score : `${winner.name} won. ${score}`, iWon);
      setView('over');
    }
    return;
  }

  setText(ctrlGamesBlue, String(state.games[0]));
  setText(ctrlGamesRed, String(state.games[1]));
  setText(ctrlPtsBlue, String(state.scoreText.blue));
  setText(ctrlPtsRed, String(state.scoreText.red));
  if (state.countdown) return;

  const isMyServe = state.serverSeat === mySeat;
  const myPlayer = state.players?.[mySeat];
  const readyToStrike = Boolean(myPlayer?.swingCue);
  const servingPartner = !isMyServe && state.players[state.serverSeat]?.team === myPlayer?.team;
  const serveReady = isMyServe && state.phase === PHASE.SERVE_READY;
  setReady(serveReady || readyToStrike, serveReady ? 'Toss' : 'Swing now!');

  if (state.phase === PHASE.SERVE_READY) {
    if (isMyServe) {
      setPrompt(motion.sensorActive ? 'Slide along the line · Flick up to toss' : 'Move along the line · Tap A to toss', 'go');
      setAction('Toss');
    } else {
      setPrompt(servingPartner ? 'Your partner is serving' : 'Move to position · Release for auto', 'wait');
      setAction('Swing');
    }
  } else if (state.phase === PHASE.SERVE_TOSS) {
    if (isMyServe) {
      setPrompt(readyToStrike ? 'Swing now!' : 'Watch the toss…', 'go');
      setAction('Serve');
    } else {
      setPrompt(servingPartner ? 'Your partner is serving' : 'Watch for the gold ring', '');
      setAction('Swing');
    }
  } else if (state.phase === PHASE.RALLY) {
    if (myPlayer?.prepared) {
      setPrompt('Swing lined up', 'wait');
      setAction('Ready', false);
    } else if (readyToStrike) {
      setPrompt('Swing now!', 'go');
      setAction('Swing!');
    } else {
      const incoming = state.ball.vz * (myPlayer.team === TEAMS.BLUE ? 1 : -1) > 0;
      setPrompt(incoming ? 'Get ready…' : state.rallyCount > 1 ? `Rally: ${state.rallyCount} shots` : 'Ball in play', '');
      setAction('Swing');
    }
  } else if (state.phase === PHASE.POINT_OVER || state.phase === PHASE.GAME_OVER) {
    setPrompt(state.callout?.text ? sentence(state.callout.text) : (state.phase === PHASE.GAME_OVER ? 'Game' : 'Point'), '');
    setAction('Next point', false);
  } else if (state.phase === PHASE.MATCH_OVER) {
    const myTeam = mySeat % 2 === 0 ? TEAMS.BLUE : TEAMS.RED;
    const iWon = state.winnerTeam === myTeam;
    const mine = state.games[myTeam];
    const theirs = state.games[1 - myTeam];
    renderOver(iWon ? 'You win!' : 'Good game', `${iWon ? 'You won' : 'You lost'} ${Math.max(mine, theirs)}–${Math.min(mine, theirs)} in games.`, iWon);
    setView('over');
  }
});

// Server callouts are shouted ("ACE!", "OUT • DEUCE"); calm them down for the phone
function sentence(text) {
  const t = String(text).replace(/\s*•\s*/g, '. ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const SHOT_NAMES = {
  drive: 'Drive', topspin: 'Topspin', slice: 'Slice', lob: 'Lob', smash: 'Smash',
  serve: 'Serve', rocket_serve: 'Rocket serve', volley: 'Volley'
};

socket.on(MSG.GAME_EVENT, ({ event }) => {
  if (airplayRenderer) airplayRenderer.handleGameEvent(event);
  if (padRenderer && currentView === 'play') padRenderer.handleGameEvent(event);
  if (!event) return;
  if (event.type === 'ball_hit' && event.seat === mySeat) {
    if (phoneSoundEnabled) audio.playHit({ power: event.power, shotType: event.shotType, sweetSpot: event.sweetSpot });
    const name = SHOT_NAMES[event.shotType] || 'Hit';
    const big = event.shotType === 'smash' || event.shotType === 'rocket_serve';
    showShotFeedback(`${name} · ${event.mph} mph`, event.timing || (event.sweetSpot ? 'Sweet spot!' : ''), { sparkle: true, big: big || Boolean(event.sweetSpot) });
  } else if (event.type === 'swing_miss' && event.seat === mySeat) {
    showShotFeedback(event.early ? 'Too early' : 'Too late');
  } else if (event.type === 'bowl_throw' && event.seat === mySeat) {
    if (phoneSoundEnabled) audio.playBowlRoll();
    showShotFeedback(`${event.mph} mph`);
  } else if (event.type === 'roll_over' && event.seat === mySeat) {
    if (event.isStrike) showShotFeedback('Strike!', '', { sparkle: true, big: true });
    else if (event.isSpare) showShotFeedback('Spare!', '', { sparkle: true });
    else showShotFeedback(`${event.knocked} pin${event.knocked === 1 ? '' : 's'}`);
  }
});

socket.on(MSG.HAPTIC, ({ pattern }) => {
  motion.vibrate(pattern);
});

// Seat cards: rebuilt only when what they show changes
let lastSeatKey = '';
function renderSeatPicker(room) {
  const isBowling = room.gameId === GAMES.BOWLING.id;
  const key = JSON.stringify([
    room.gameId, myClientId,
    room.seats.map((s) => [s.clientId, s.name, s.isHuman, s.active, s.color, s.skin, s.hair, s.hairStyle])
  ]);
  if (key === lastSeatKey) return;
  lastSeatKey = key;

  seatPickerGrid.innerHTML = '';
  for (const s of room.seats) {
    const isMine = s.clientId === myClientId;
    const takenByOther = s.isHuman && !isMine;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `seat-pick${isMine ? ' mine' : ''}${takenByOther ? ' taken' : ''}${s.active === false && !s.isHuman ? ' is-off' : ''}`;
    btn.disabled = takenByOther;
    btn.style.setProperty('--seat', seatCss(s.seat));
    const avatar = isMine ? myAvatar : s;
    const who = isMine ? 'You' : (s.isHuman ? escapeHtml(s.name) : 'Computer · tap to take');
    const name = isMine ? '' : (s.isHuman ? '' : escapeHtml(s.name));
    btn.innerHTML =
      `<span class="seat-pick-num">${s.seat + 1}</span>` +
      `<span class="seat-pick-avatar">${miiSVG({ color: avatar.color, skin: avatar.skin, hair: avatar.hair, hairStyle: avatar.hairStyle, mood: 'neutral' }, { full: false })}</span>` +
      `<span class="seat-pick-role">${seatRoleText(s, isBowling)}</span>` +
      `<span class="seat-pick-who">${who}</span>` +
      (name ? `<span class="seat-pick-cpu">${name}</span>` : '');
    if (!isMine && !takenByOther) {
      btn.addEventListener('click', () => socket.send({ type: MSG.SELECT_SEAT, seat: s.seat }));
    }
    seatPickerGrid.appendChild(btn);
  }
}

// --- Tennis movement: a separate pointer leaves the other thumb free to hit. ---
const keysHeld = new Set();
const moveKeys = new Set(['KeyA', 'KeyD', 'KeyW', 'KeyS', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
let stickPointer = null;
let stickRect;
let moveTimer = 0;
let moveRight = 0;
let moveForward = 0;

function canMove() {
  return joined && currentView === 'play' && activeGameId === GAMES.TENNIS.id &&
    !castModal.open && !settingsModal.open && !document.hidden && !currentState?.countdown &&
    (currentState?.phase === PHASE.SERVE_READY || currentState?.phase === PHASE.SERVE_TOSS || currentState?.phase === PHASE.RALLY);
}

function sendMove() {
  socket.send({ type: MSG.MOVE, right: moveRight, forward: moveForward });
}

function setMovement(right, forward) {
  const magnitude = Math.max(1, Math.hypot(right, forward));
  moveRight = Math.round(right / magnitude * 100) / 100;
  moveForward = Math.round(forward / magnitude * 100) / 100;
  const moving = Boolean(moveRight || moveForward);
  moveStick.classList.toggle('is-moving', moving);
  moveGrip.style.transform = `translate(${moveRight * 53}%, ${-moveForward * 53}%)`;
  // The grip tracks the finger locally. Send at 20 Hz, with immediate start
  // and release, so a stationary thumb can keep running without pointer events.
  if (moving && !moveTimer) {
    sendMove();
    moveTimer = setInterval(sendMove, 50);
  } else if (!moving && moveTimer) {
    clearInterval(moveTimer);
    moveTimer = 0;
    sendMove();
  }
}

function moveWithKeys() {
  if (stickPointer !== null || !canMove()) return;
  const left = keysHeld.has('KeyA') || keysHeld.has('ArrowLeft');
  const right = keysHeld.has('KeyD') || keysHeld.has('ArrowRight');
  const up = keysHeld.has('KeyW') || keysHeld.has('ArrowUp');
  const down = keysHeld.has('KeyS') || keysHeld.has('ArrowDown');
  setMovement(Number(right) - Number(left), Number(up) - Number(down));
}

function dragStick(e) {
  if (stickPointer !== e.pointerId) return;
  const right = (e.clientX - stickRect.left) / stickRect.width - 0.5;
  const forward = 0.5 - (e.clientY - stickRect.top) / stickRect.height;
  const distance = Math.hypot(right, forward);
  const strength = clamp((distance - 0.06) / 0.27, 0, 1);
  if (!strength) setMovement(0, 0);
  else setMovement(right * strength / distance, forward * strength / distance);
}

moveStick.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || stickPointer !== null || !canMove()) return;
  stickPointer = e.pointerId;
  stickRect = moveStick.getBoundingClientRect();
  moveStick.setPointerCapture(e.pointerId);
  dragStick(e);
});
moveStick.addEventListener('pointermove', dragStick);
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  moveStick.addEventListener(type, (e) => {
    if (stickPointer !== e.pointerId) return;
    stickPointer = null;
    setMovement(0, 0);
    moveWithKeys();
  });
}

function resetControls() {
  keysHeld.clear();
  stickPointer = null;
  setMovement(0, 0);
  clearSwipeVisual();
}

window.addEventListener('blur', resetControls);
document.addEventListener('visibilitychange', resetControls);
window.addEventListener('orientationchange', resetControls);

// --- Touch swipe pad: the racket or ball follows the finger and springs back on release ---
let swipeStart = null;
racketPad.addEventListener('pointerdown', (e) => {
  if (!canAct() || swipeStart || (!e.isPrimary && stickPointer === null) || e.button !== 0) return;
  audio.unlock();
  racketPad.setPointerCapture(e.pointerId);
  swipeStart = {
    id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(),
    lane: bowlLaneX, phase: currentState.phase, gesture: null
  };
  racketPad.classList.add('is-dragging');
});

let swipeRaf = 0;
let swipePos = null;

// Lock the gesture on the first deliberate movement. Dragging back to the
// starting lane or lifting a finger diagonally must not release the ball.
function lockBowlingGesture(dx, dy) {
  if (!swipeStart.gesture && Math.hypot(dx, dy) >= 14) {
    swipeStart.gesture = Math.abs(dx) > Math.abs(dy) ? 'aim' : 'roll';
  }
}

racketPad.addEventListener('pointermove', (e) => {
  if (swipeStart?.id !== e.pointerId) return;
  swipePos = { dx: e.clientX - swipeStart.x, dy: e.clientY - swipeStart.y };
  if (activeGameId === GAMES.BOWLING.id) lockBowlingGesture(swipePos.dx, swipePos.dy);
  if (swipeRaf) return;
  swipeRaf = requestAnimationFrame(() => {
    swipeRaf = 0;
    if (!swipeStart || !swipePos) return;
    const { dx, dy } = swipePos;
    if (swipeStart.gesture === 'aim') {
      aimBowlingLane(swipeStart.lane + dx / racketPad.clientWidth);
      return;
    }
    setMeter(swipePower(dx, dy));
    setPose(`translate3d(${clamp(dx * 0.3, -60, 60).toFixed(1)}px, ${clamp(dy * 0.3, -60, 60).toFixed(1)}px, 0) rotate(${clamp(dx * 0.25, -35, 35).toFixed(1)}deg)`);
  });
}, { passive: true });

function swipePower(dx, dy) {
  const distance = activeGameId === GAMES.BOWLING.id ? Math.max(0, -dy) : Math.hypot(dx, dy);
  if (distance < 14) return 0;
  const speed = distance / Math.max(45, performance.now() - swipeStart.t);
  return clamp(0.38 + distance / 390 + speed * 0.22, 0.38, 1);
}

function clearSwipeVisual() {
  if (!swipeStart) return;
  swipeStart = null;
  swipePos = null;
  setMeter(0);
  racketPad.classList.remove('is-dragging');
  setPose('');
}

for (const type of ['pointercancel', 'lostpointercapture']) {
  racketPad.addEventListener(type, (e) => {
    if (swipeStart?.id === e.pointerId) clearSwipeVisual();
  });
}

racketPad.addEventListener('pointerup', (e) => {
  if (swipeStart?.id !== e.pointerId) return;
  const start = swipeStart;
  const dx = e.clientX - swipeStart.x;
  const dy = e.clientY - swipeStart.y;
  const dt = Math.max(20, performance.now() - swipeStart.t);
  const dist = Math.hypot(dx, dy);
  const bowling = activeGameId === GAMES.BOWLING.id;
  if (bowling) lockBowlingGesture(dx, dy);
  const power = swipePower(dx, dy);
  clearSwipeVisual();
  if (start.phase !== currentState.phase || !canAct()) return;

  if (bowling) {
    if (start.gesture === 'aim') aimBowlingLane(start.lane + dx / racketPad.clientWidth);
    else if (start.gesture === 'roll' && dy < -32 && -dy >= Math.abs(dx)) triggerSwing({ power });
    else if (!start.gesture && dt < 400) triggerSwing({ power: 0.78 });
    return;
  }

  const isServeReady = currentState?.phase === PHASE.SERVE_READY && currentState?.serverSeat === mySeat;
  if (isServeReady) {
    triggerToss();
    return;
  }

  if (dist < 18) {
    triggerSwing({ power: 0.74, aim: 0, spin: 0.15, elevation: 'flat' });
    return;
  }

  const velocity = dist / dt;
  const aim = clamp(dx / Math.min(170, racketPad.clientWidth * 0.42), -0.95, 0.95);
  const side = (dx < 0) === (myHand === 'right') ? 'forehand' : 'backhand';

  let elevation = 'flat';
  let spin = 0.2;
  if (dy < -95 && velocity < 0.72 && Math.abs(dy) > Math.abs(dx) * 1.35) {
    elevation = 'lob';
  } else if (dy > 95 && velocity > 0.85) {
    elevation = 'smash';
    spin = 0.5;
  } else if (dy < -30) {
    spin = 0.72;
  } else if (dy > 35) {
    spin = -0.65;
  }

  triggerSwing({ power, aim, spin, elevation, side });
});

// --- Keyboard ---
window.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input:not([type=range]), select, textarea, [contenteditable=true]')) return;
  if (e.target === inputBowlPos && e.code.startsWith('Arrow')) return;
  if (castModal.open || settingsModal.open || currentView !== 'play') return;
  if (e.code === 'Space' || e.code === 'Enter') {
    if (e.target !== btnTapAction && e.target.matches?.('button:focus-visible, a')) return;
    e.preventDefault();
    if (e.repeat) return;
  }
  if (currentState?.countdown) return;
  keysHeld.add(e.code);
  if (activeGameId === GAMES.TENNIS.id && moveKeys.has(e.code)) {
    e.preventDefault();
    if (!e.repeat) moveWithKeys();
    return;
  }

  if (activeGameId === GAMES.BOWLING.id) {
    if (isMyBowlingTurn()) {
      if (e.code === 'KeyA' || e.code === 'ArrowLeft') {
        e.preventDefault();
        nudgeBowlingLane(-0.08);
        return;
      }
      if (e.code === 'KeyD' || e.code === 'ArrowRight') {
        e.preventDefault();
        nudgeBowlingLane(0.08);
        return;
      }
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        const power = keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight') ? 0.96 : 0.84;
        triggerSwing({ power });
      }
    }
    return;
  }

  const inActiveTennis = currentState && (
    currentState.phase === PHASE.SERVE_READY ||
    currentState.phase === PHASE.SERVE_TOSS ||
    currentState.phase === PHASE.RALLY
  );
  if ((e.code === 'Space' || e.code === 'Enter') && inActiveTennis) {
    e.preventDefault();
    const aim = (keysHeld.has('KeyA') || keysHeld.has('ArrowLeft') ? -0.75 : 0) +
      (keysHeld.has('KeyD') || keysHeld.has('ArrowRight') ? 0.75 : 0);
    const elevation = keysHeld.has('KeyW') || keysHeld.has('ArrowUp') ? 'lob'
      : (keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight') ? 'smash' : 'flat');
    const spin = keysHeld.has('KeyS') || keysHeld.has('ArrowDown') ? -0.75 : 0.45;
    const power = keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight') ? 0.95 : 0.8;
    triggerSwing({ power, aim, spin, elevation });
  }
});
window.addEventListener('keyup', (e) => {
  if (keysHeld.delete(e.code) && moveKeys.has(e.code)) moveWithKeys();
});

// A focused action button must not also click on Space/Enter: the window handler already swings
for (const type of ['keydown', 'keyup']) {
  btnTapAction.addEventListener(type, (e) => {
    if (e.code === 'Space' || e.code === 'Enter') e.preventDefault();
  });
}

// --- UI listeners ---
async function toggleMotion() {
  audio.unlock();
  if (motion.sensorActive) return motion.disableSensors();
  await motion.enableSensors();
}
btnEnableSensors.addEventListener('click', toggleMotion);
btnMotion.addEventListener('click', toggleMotion);

function tapAction() {
  triggerSwing({ power: 0.82, aim: 0, spin: 0.25 });
}

// A second thumb doesn't generate a native click while the stick is held.
btnTapAction.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' && !e.isPrimary && stickPointer !== null) {
    e.preventDefault();
    tapAction();
  }
});
btnTapAction.addEventListener('click', (e) => {
  if (e.pointerType === 'touch' && stickPointer !== null) return;
  tapAction();
});

btnCalibrate.addEventListener('click', () => {
  motion.calibrate();
  showShotFeedback('Motion recentered');
});

document.querySelectorAll('#ctrl-game-group .game-tile').forEach((btn) => {
  btn.addEventListener('click', () => socket.send({ type: MSG.SELECT_GAME, gameId: btn.dataset.game }));
});

document.querySelectorAll('#shot-mod-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    shotMod = btn.dataset.mod;
    setPressed('#shot-mod-group .seg-btn', (b) => b === btn);
  });
});

btnBowlLeft?.addEventListener('click', () => nudgeBowlingLane(-0.09));
inputBowlPos?.addEventListener('input', () => {
  aimBowlingLane(Number(inputBowlPos.value));
});
btnBowlCenter?.addEventListener('click', () => {
  if (motion.sensorActive) motion.calibrate();
  aimBowlingLane(0, true);
});
btnBowlRight?.addEventListener('click', () => nudgeBowlingLane(0.09));

document.querySelectorAll('#bowling-hook-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    bowlHook = Number(btn.dataset.hook) || 0;
    setPressed('#bowling-hook-group .seg-btn', (b) => b === btn);
    if (isMyBowlingTurn()) {
      socket.send({ type: MSG.BOWL_AIM, laneX: bowlLaneX, spin: bowlHook });
    }
  });
});

inputPlayerName.addEventListener('change', () => {
  const val = inputPlayerName.value.trim();
  if (!val) return;
  myName = val;
  localStorage.setItem('pocketparty_name', val);
  socket.send({ type: MSG.UPDATE_PROFILE, name: val });
});
inputPlayerName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') inputPlayerName.blur();
});

setPressed('#hand-group .seg-btn', (b) => b.dataset.hand === myHand);
document.querySelectorAll('#hand-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    myHand = btn.dataset.hand;
    localStorage.setItem('pocketparty_hand', myHand);
    motion.setHandedness(myHand);
    setPressed('#hand-group .seg-btn', (b) => b === btn);
    socket.send({ type: MSG.UPDATE_PROFILE, handedness: myHand });
  });
});

function bindConfig(selector, key, attr) {
  document.querySelectorAll(selector).forEach((btn) => {
    btn.addEventListener('click', () => socket.send({ type: MSG.UPDATE_CONFIG, config: { [key]: btn.dataset[attr] } }));
  });
}
bindConfig('#ctrl-mode-group .seg-btn', 'mode', 'mode');
bindConfig('#ctrl-format-group .seg-btn', 'format', 'format');
bindConfig('#ctrl-bowling-format-group .seg-btn', 'format', 'format');
bindConfig('#ctrl-diff-group .seg-btn', 'difficulty', 'diff');

btnCtrlStart.addEventListener('click', () => {
  audio.unlock();
  socket.send({ type: MSG.START_MATCH });
});

btnCtrlRematch.addEventListener('click', () => {
  audio.unlock();
  socket.send({ type: MSG.REMATCH });
});

btnCtrlLobby.addEventListener('click', () => socket.send({ type: MSG.RETURN_LOBBY }));

// --- Cast sheet ---
function castHelp(message) {
  updateCastUI(currentCastStatus());
  setText($('cast-help'), message);
  $('cast-help').classList.remove('hidden');
  openSheet(castModal);
}

function stopFeed() {
  airplayRenderer?.stop();
  airplayRenderer = airplayCanvas = null;
  airplayPip.classList.add('hidden');
  castBridge.detachAirPlayStream();
  audio.releaseMediaStream();
  updateCastUI(currentCastStatus());
}

function setMirror(on) {
  resetControls();
  mirroring = on;
  document.body.classList.toggle('mirroring', on);
  $('btn-end-mirror').classList.toggle('hidden', !on);
  closeSheet(castModal);
  sizePadCanvas();
  syncPadRenderer();
}

$('btn-stop-feed').addEventListener('click', stopFeed);
$('btn-stop-cast').addEventListener('click', () => {
  stopFeed();
  castBridge.stopCasting();
});
$('btn-mirror').addEventListener('click', () => {
  audio.unlock();
  stopFeed();
  setMirror(true);
  toast('Mirror this screen from Control Center or Chrome. Tap or swipe the court to play.');
});
$('btn-end-mirror').addEventListener('click', () => setMirror(false));

btnCastTv.addEventListener('click', () => {
  audio.unlock();
  updateCastUI(currentCastStatus());
  openSheet(castModal);
});

btnCloseCastModal.addEventListener('click', () => closeSheet(castModal));

btnCastGoogle.addEventListener('click', async () => {
  audio.unlock();
  try {
    if (castBridge.capabilities.googleCast) {
      await castBridge.startGoogleCast();
    } else if (castBridge.castAppId && castBridge.initializing) {
      castHelp('Google Cast is not ready. Use Chrome over HTTPS with a registered receiver, or choose Screen Mirroring.');
      return;
    } else if (castBridge.capabilities.presentation) {
      await castBridge.startPresentationCast();
    } else {
      castHelp('Use Chrome’s Cast tab option with Screen Mirroring, or open the TV link below.');
      return;
    }
    closeSheet(castModal);
  } catch (err) {
    if (err?.name !== 'AbortError' && err !== 'cancel') {
      castHelp('Couldn’t start Google Cast. Check the receiver and Wi-Fi, or choose Screen Mirroring.');
    }
  }
});

const triggerAirplayPicker = async () => {
  audio.unlock();
  try {
    if (!castBridge.capabilities.airplay) throw new Error('No AirPlay picker');
    ensureAirPlayStreamReady();
    airplayPip.classList.remove('hidden');
    await castBridge.promptAirPlayOrRemotePlayback();
    closeSheet(castModal);
  } catch {
    stopFeed();
    castHelp('Choose Screen Mirroring below, then open Control Center → Screen Mirroring and select your Apple TV.');
  }
};

btnCastAirplay.addEventListener('click', triggerAirplayPicker);
btnAirplayPickerInline.addEventListener('click', triggerAirplayPicker);
btnHidePip.addEventListener('click', () => {
  if (castBridge.activeMethod === 'airplay') airplayPip.classList.add('hidden');
  else stopFeed();
});

btnCastWindow.addEventListener('click', () => {
  const res = castBridge.openTVWindow();
  if (res.method === 'link') castHelp('Pop-up blocked. Open the TV link below in another browser.');
  else closeSheet(castModal);
});

btnOwnOpen.addEventListener('click', () => {
  const res = castBridge.openTVWindow({ pov: mySeat + 1 });
  if (res.method === 'link') toast('Your browser blocked the new window. Copy the link instead.');
  else closeSheet(castModal);
});

btnOwnCopy.addEventListener('click', async () => {
  const link = ownScreenLink();
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(ownScreenUrl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    try { document.execCommand('copy'); } catch { /* selection stays so it can be copied by hand */ }
  }
  setText(btnOwnCopy, 'Copied!');
  setTimeout(() => setText(btnOwnCopy, 'Copy link'), 1600);
});

// --- Settings sheet ---
btnCtrlSettings.addEventListener('click', () => openSheet(settingsModal));
btnCloseSettings.addEventListener('click', () => closeSheet(settingsModal));
inputSensitivity.addEventListener('input', () => {
  const v = Number(inputSensitivity.value);
  sensVal.textContent = `${v.toFixed(2)}×`;
  motion.setSensitivity(v);
  localStorage.setItem('pocketparty_sens', String(v));
});
chkPhoneSound.addEventListener('change', () => {
  phoneSoundEnabled = chkPhoneSound.checked;
  localStorage.setItem('pocketparty_sound', phoneSoundEnabled ? 'on' : 'off');
});
chkPadView.addEventListener('change', () => {
  padViewEnabled = chkPadView.checked;
  localStorage.setItem('pocketparty_padview', padViewEnabled ? 'on' : 'off');
  syncPadRenderer();
});
btnModalLobby.addEventListener('click', () => {
  socket.send({ type: MSG.RETURN_LOBBY });
  closeSheet(settingsModal);
});

setData(document.body, 'view', 'lobby');
setVar(document.body, '--me', seatCss(mySeat));
syncPadRenderer();
socket.connect();
