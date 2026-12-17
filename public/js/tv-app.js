// TV display, Presentation API receiver, and Google Cast custom Web Receiver runtime.
import { CAST_NAMESPACE, GAMES, MSG, PHASE, SEAT_COLORS, TEAMS, avatarOf } from '../../shared/protocol.js';
import { GameSocket } from '/js/ws-client.js';
import { CourtRenderer } from '/js/court-renderer.js';
import { BowlingRenderer } from '/js/bowling-renderer.js';
import { TennisAudio } from '/js/audio.js';
import { renderQRToCanvas } from '/js/qr.js';
import { miiSVG } from '/js/mii.js';

const params = new URLSearchParams(window.location.search);
let targetRoomCode = (params.get('room') || '').toUpperCase().trim();
const castParam = params.get('cast') || (document.body.dataset.castReceiver ? 'google_cast' : null);
const isCastReceiver = Boolean(document.body.dataset.castReceiver);

const $ = (id) => document.getElementById(id);
const canvas = $('court-canvas');
const qrCanvas = $('qr-canvas');
const roomCodeDisplay = $('room-code-display');
const joinUrlDisplay = $('join-url-display');
const seatsGrid = $('seats-grid');
const playerCount = $('player-count-pill');
const lobbyOverlay = $('lobby-overlay');
const summaryOverlay = $('summary-overlay');
const summaryKicker = $('summary-kicker');
const summaryTitle = $('summary-title');
const summaryScore = $('summary-score');
const summaryStatsHead = $('summary-stats-head');
const summaryStatsBody = $('summary-stats-body');
const summaryPodium = $('summary-podium');
const celebrateBanner = $('celebrate-banner');
const lobbyHint = $('lobby-hint');
const screenLink = $('screen-link');
const castBadge = $('cast-badge');
const modeField = $('mode-field');
const formatField = $('format-field');
const bowlingFormatField = $('bowling-format-field');
const btnSound = $('btn-sound');
const btnFullscreen = $('btn-fullscreen');
const btnLayout = $('btn-layout');
const btnLobbyBack = $('btn-lobby-back');
const btnStartMatch = $('btn-start-match');
const btnRematch = $('btn-rematch');
const btnReturnLobby = $('btn-return-lobby');
const btnOpenCtrl = $('btn-open-ctrl');

const TEAM_COLORS = [SEAT_COLORS[0], SEAT_COLORS[1]];
const TEAM_NAMES = ['Blue', 'Red'];
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
// How long the winners celebrate on the court before the results card appears
const CELEBRATE_MS = 2600;
const CELEBRATE_REDUCED_MS = 500;

// ?pov=1..4 pins this screen to one player. The renderers take a zero-based seat,
// 'auto' (tennis splits one view per player) or 'single' (one shared view).
const povParam = Number.parseInt(params.get('pov') || '', 10);
const explicitPov = Number.isInteger(povParam) && povParam >= 1 && povParam <= 4 ? povParam - 1 : null;
let layoutMode = params.get('layout') === 'single' ? 'single' : 'auto';
const currentPov = () => (explicitPov ?? layoutMode);

let activeGameId = GAMES.TENNIS.id;
let renderer = new CourtRenderer(canvas, { showEmbeddedHud: true, pov: currentPov() });
renderer.pov = currentPov();
const audio = new TennisAudio();
const socket = new GameSocket();

let serverConfig = { joinBaseUrl: window.location.origin };
let currentRoom = null;
let joinedCode = '';
let currentGameState = null;
let lastQrUrl = '';
let lineupCards = [];
let summaryKey = null;
let summaryRevealed = false;
let celebrateTimer = 0;
let sawPlay = false;

function ensureRendererForGame(gameId) {
  const normalized = gameId === GAMES.BOWLING.id ? GAMES.BOWLING.id : GAMES.TENNIS.id;
  if (activeGameId === normalized && renderer) return;
  activeGameId = normalized;
  renderer.stop();
  const opts = { showEmbeddedHud: true, pov: currentPov() };
  renderer = normalized === GAMES.BOWLING.id
    ? new BowlingRenderer(canvas, opts)
    : new CourtRenderer(canvas, opts);
  renderer.pov = currentPov();
  if (currentRoom?.roomCode) renderer.setRoomCode(currentRoom.roomCode);
  if (currentGameState && currentGameState.gameId === normalized) {
    renderer.updateState(currentGameState);
  }
  renderer.start();
  syncLayoutButton();
}

// Cap the backing store at 1920px wide: 4K TVs and Chromecasts gain nothing visible
// from more pixels but pay for every fill.
const MAX_BACKING_WIDTH = 1920;
function resizeCanvas() {
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2, MAX_BACKING_WIDTH / Math.max(1, cssW));
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
}
let resizeRaf = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(resizeCanvas);
});
resizeCanvas();
renderer.start();
syncLayoutButton();

if (navigator.wakeLock?.request) {
  const requestWake = () => navigator.wakeLock.request('screen').catch(() => {});
  requestWake();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWake();
  });
}

window.addEventListener('pointerdown', () => audio.unlock(), { once: true });

// Hide the toolbar and cursor while a match is running and nobody touches the mouse
let idleTimer = 0;
function wake() {
  document.body.classList.remove('tv-idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const phase = currentRoom?.phase;
    if (phase && phase !== PHASE.LOBBY && phase !== PHASE.MATCH_OVER) document.body.classList.add('tv-idle');
  }, 3000);
}
window.addEventListener('pointermove', wake, { passive: true });
window.addEventListener('keydown', wake);

fetch('/api/config')
  .then((r) => r.json())
  .then((cfg) => {
    serverConfig = cfg;
    if (currentRoom?.roomCode) updateQrAndCode(currentRoom.roomCode);
    updateScreenLink();
  })
  .catch(() => {});

function updateQrAndCode(code) {
  if (roomCodeDisplay.textContent !== code) roomCodeDisplay.textContent = code;
  renderer.setRoomCode(code);
  updateScreenLink();
  const base = serverConfig.joinBaseUrl || window.location.origin;
  const joinUrl = `${base}/play?room=${encodeURIComponent(code)}`;
  if (joinUrl === lastQrUrl) return;
  lastQrUrl = joinUrl;
  joinUrlDisplay.textContent = joinUrl.replace(/^https?:\/\//, '');
  try {
    renderQRToCanvas(qrCanvas, joinUrl, { pixelSize: 204 });
  } catch { /* ignore */ }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setPressed(selector, predicate) {
  document.querySelectorAll(selector).forEach((b) => {
    const on = predicate(b);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function setIcon(btn, id) {
  btn?.querySelector('use')?.setAttribute('href', `/icons.svg#${id}`);
}

const isBowlingGame = (gameId) => gameId === GAMES.BOWLING.id;
const seatColor = (p, bowling) => (bowling ? SEAT_COLORS[p.seat] : TEAM_COLORS[p.team] || SEAT_COLORS[p.seat]);

// --- Layout and per-player screens ---
// The layout button only matters for tennis on a shared screen: other games
// and screens pinned with ?pov= have a single view anyway.
function syncLayoutButton() {
  if (!btnLayout) return;
  const available = !isCastReceiver && explicitPov === null && activeGameId === GAMES.TENNIS.id;
  btnLayout.classList.toggle('hidden', !available);
  const split = layoutMode === 'auto';
  btnLayout.setAttribute('aria-pressed', String(split));
  btnLayout.title = split ? 'Split screen: on' : 'Split screen: off';
  setIcon(btnLayout, split ? 'i-split' : 'i-single');
}

function setLayout(mode) {
  layoutMode = mode;
  renderer.pov = currentPov();
  syncLayoutButton();
}

function updateScreenLink() {
  if (!screenLink) return;
  const code = currentRoom?.roomCode || targetRoomCode;
  if (!code) {
    screenLink.replaceChildren();
    return;
  }
  if (explicitPov !== null) {
    screenLink.innerHTML = `<span>Showing player ${explicitPov + 1}’s screen</span>`;
    return;
  }
  // Point at the first phone in the room, or player 1 while the room is empty
  const firstHuman = currentRoom?.seats?.find((s) => s.isHuman);
  const n = (firstHuman ? firstHuman.seat : 0) + 1;
  const base = (serverConfig.joinBaseUrl || window.location.origin).replace(/^https?:\/\//, '');
  const url = `${escapeHtml(base)}<wbr>/tv?room=${encodeURIComponent(code)}<wbr>&amp;pov=${n}`;
  const html = `<span>Player ${n} own screen</span><b>${url}</b>`;
  if (screenLink.innerHTML !== html) screenLink.innerHTML = html;
}

// --- Lobby lineup ---
function seatRole(s, isBowling) {
  if (isBowling) return `Bowler ${s.seat + 1}`;
  const team = s.team === TEAMS.BLUE ? 'Blue' : 'Red';
  return s.role === 'front' ? `${team} · at the net` : `${team} · baseline`;
}

function seatTag(s, isBowling) {
  if (s.isHuman) return s.isHost ? 'Host' : 'Phone';
  if (s.active) return 'Computer';
  return isBowling ? 'Open' : 'Doubles only';
}

function createLineupCard(i) {
  const el = document.createElement('div');
  el.className = 'lineup-card is-off';
  el.style.setProperty('--i', i);
  el.innerHTML = '<div class="lineup-mii"></div><div class="lineup-name"></div><div class="lineup-role"></div><span class="lineup-tag"></span>';
  return { el, mii: el.children[0], name: el.children[1], role: el.children[2], tag: el.children[3], color: '', miiKey: '' };
}

// Swap the drawing inside the existing <svg> so the card's bob and hop
// animations keep running when a player edits their avatar.
function setMii(holder, avatar) {
  const html = miiSVG(avatar);
  const svg = holder.firstElementChild;
  if (!svg) {
    holder.innerHTML = html;
    return;
  }
  svg.innerHTML = html.slice(html.indexOf('>') + 1, html.lastIndexOf('</svg>'));
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function lobbyHintText(room, isBowling) {
  const names = room.seats.filter((s) => s.isHuman).map((s) => s.name);
  if (!names.length) {
    return isBowling ? 'Waiting for phones. Up to four people can bowl.' : 'Waiting for phones. The computer plays any empty seat.';
  }
  if (names.length >= 4) return 'Everyone’s in. Start whenever you’re ready.';
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} ${names.length === 1 ? 'is' : 'are'} in. ${isBowling ? 'Room for more bowlers.' : 'The computer plays the rest.'}`;
}

function renderSeats(room) {
  const isBowling = isBowlingGame(room.gameId);
  const countHtml = `<strong>${room.playerCount}</strong> of 4 phones`;
  if (playerCount.innerHTML !== countHtml) playerCount.innerHTML = countHtml;

  room.seats.forEach((s, i) => {
    let card = lineupCards[i];
    if (!card) {
      card = createLineupCard(i);
      lineupCards[i] = card;
      seatsGrid.appendChild(card.el);
    }
    const human = Boolean(s.isHuman);
    const off = !human && !s.active;
    const cls = `lineup-card ${human ? 'is-human' : off ? 'is-off' : 'is-cpu'}${human && s.isHost ? ' is-host' : ''}`;
    if (card.el.className !== cls) card.el.className = cls;
    const color = seatColor(s, isBowling);
    if (card.color !== color) {
      card.color = color;
      card.el.style.setProperty('--seat', color);
    }
    setText(card.name, s.name);
    setText(card.role, seatRole(s, isBowling));
    setText(card.tag, seatTag(s, isBowling));
    const mood = human ? 'happy' : 'neutral';
    const miiKey = [s.color, s.skin, s.hair, s.hairStyle, mood].join('|');
    if (card.miiKey !== miiKey) {
      card.miiKey = miiKey;
      setMii(card.mii, { ...avatarOf(s), mood });
    }
  });
  setText(lobbyHint, lobbyHintText(room, isBowling));
  document.querySelectorAll('#game-group button, .settings-row button').forEach((button) => {
    button.disabled = room.quickPlay;
  });
  if (!isCastReceiver) setText($('start-caption'), room.quickPlay ? 'Play the computer now' : 'Start match');
  updateScreenLink();

  const gameId = room.gameId || GAMES.TENNIS.id;
  setPressed('#game-group .game-tile', (b) => b.dataset.game === gameId);
  modeField?.classList.toggle('hidden', isBowling);
  formatField?.classList.toggle('hidden', isBowling);
  bowlingFormatField?.classList.toggle('hidden', !isBowling);
  syncLayoutButton();

  setPressed('#mode-group .seg-btn', (b) => b.dataset.mode === room.mode);
  setPressed('#format-group .seg-btn', (b) => b.dataset.format === room.format);
  setPressed('#bowling-format-group .seg-btn', (b) => b.dataset.format === room.format);
  setPressed('#diff-group .seg-btn', (b) => b.dataset.diff === room.difficulty);
}

// --- Match results ---
function podiumItem(p, i, { win, mood, score, color }) {
  return `<div class="podium-mii${win ? ' is-winner' : ''}" style="--seat:${color}; --i:${i}">` +
    miiSVG({ ...avatarOf(p), mood }) +
    `<span class="podium-name">${escapeHtml(p.name)}</span><span class="podium-score">${score}</span></div>`;
}

// Fills the results card and returns the line shown while the winners celebrate.
function renderSummary(state) {
  summaryKicker.textContent = 'Match over';
  const players = (state.players || []).filter((p) => p.active);

  if (isBowlingGame(state.gameId)) {
    const ranked = [...players].sort((a, b) => b.totalScore - a.totalScore || a.seat - b.seat);
    const best = ranked[0]?.totalScore ?? 0;
    const winSeats = state.winnerSeats?.length ? state.winnerSeats : ranked.filter((p) => p.totalScore === best).map((p) => p.seat);
    const winners = ranked.filter((p) => winSeats.includes(p.seat));
    const isTie = winners.length > 1;
    summaryTitle.textContent = isTie ? 'It’s a tie' : `${winners[0]?.name || 'Player 1'} wins`;
    summaryScore.textContent = isTie
      ? `${winners.map((p) => p.name).join(' and ')} tie on ${best} points`
      : `${best} points over ${state.totalFrames} frames`;
    summaryPodium.innerHTML = ranked.map((p, i) => podiumItem(p, i, {
      win: winSeats.includes(p.seat),
      mood: winSeats.includes(p.seat) ? 'happy' : 'neutral',
      score: p.totalScore,
      color: seatColor(p, true)
    })).join('');
    summaryStatsHead.innerHTML = '<tr><th style="text-align:left">Bowler</th><th>Strikes</th><th>Spares</th><th style="text-align:right">Total</th></tr>';
    summaryStatsBody.innerHTML = ranked.map((p) => `
      <tr>
        <td style="text-align:left"><span class="dot" style="color:${seatColor(p, true)}"></span>${escapeHtml(p.name)}</td>
        <td>${p.strikes}</td>
        <td>${p.spares}</td>
        <td style="text-align:right" class="${winSeats.includes(p.seat) ? 'win' : ''}">${p.totalScore}</td>
      </tr>`).join('');
    return isTie ? 'It’s a tie!' : `${winners[0]?.name || 'Player 1'} wins!`;
  }

  const games = state.games || [0, 0];
  const winTeam = state.winnerTeam === TEAMS.BLUE || state.winnerTeam === TEAMS.RED
    ? state.winnerTeam
    : (games[1] > games[0] ? TEAMS.RED : TEAMS.BLUE);
  const winners = players.filter((p) => p.team === winTeam);
  const losers = players.filter((p) => p.team !== winTeam);
  const title = winners.length === 1 ? `${winners[0].name} wins` : `${winTeam === TEAMS.BLUE ? 'Blue' : 'Red'} team wins`;
  summaryTitle.textContent = title;
  summaryScore.textContent = `${games[0]}–${games[1]} in games`;
  summaryPodium.innerHTML = [...winners, ...losers].map((p, i) => podiumItem(p, i, {
    win: p.team === winTeam,
    mood: p.team === winTeam ? 'happy' : 'sad',
    score: games[p.team],
    color: seatColor(p, false)
  })).join('');
  summaryStatsHead.innerHTML = `<tr><th style="color:${TEAM_COLORS[0]}">Blue</th><th></th><th style="color:${TEAM_COLORS[1]}">Red</th></tr>`;

  const st = state.stats;
  const rows = [
    [st.aces[0], 'Aces', st.aces[1]],
    [st.winners[0], 'Winners', st.winners[1]],
    [st.sweetSpots[0], 'Sweet spots and smashes', st.sweetSpots[1]],
    [st.maxMph[0], 'Fastest shot (mph)', st.maxMph[1]]
  ];
  summaryStatsBody.innerHTML = rows.map(([b, label, r]) => `
    <tr>
      <td class="${b > r ? 'win' : ''}">${b}</td>
      <td>${label}</td>
      <td class="${r > b ? 'win' : ''}">${r}</td>
    </tr>`).join('') +
    `<tr><td colspan="3" class="stats-foot">Longest rally: ${st.longestRally} shots</td></tr>`;
  return `${title}!`;
}

function showOverlay(el, show) {
  const wasHidden = el.classList.contains('hidden');
  el.classList.toggle('hidden', !show);
  if (show && wasHidden) {
    el.removeAttribute('data-enter');
    el.classList.remove('is-settled');
    void el.offsetWidth;
    el.setAttribute('data-enter', '');
    // After the entrance, players who join get their hop straight away
    if (el === lobbyOverlay) setTimeout(() => el.classList.add('is-settled'), 1600);
  }
}

// The court stays on screen while the winners celebrate, then the card pops in.
// A rematch or a trip back to the lobby cancels the wait.
function resetSummary() {
  clearTimeout(celebrateTimer);
  celebrateTimer = 0;
  summaryKey = null;
  summaryOverlay.classList.remove('is-celebrating');
  showOverlay(summaryOverlay, false);
}

function revealSummary() {
  celebrateTimer = 0;
  summaryOverlay.classList.remove('is-celebrating');
  document.body.classList.remove('tv-idle');
}

function onMatchOver(state) {
  const key = `${state.gameId}:${state.winnerTeam ?? ''}:${(state.winnerSeats || []).join(',')}`;
  if (summaryKey === key) return;
  summaryKey = key;
  const banner = renderSummary(state);
  clearTimeout(celebrateTimer);
  // Joined after the match ended: nothing to celebrate, show the results
  if (!sawPlay) {
    summaryOverlay.classList.remove('is-celebrating');
    showOverlay(summaryOverlay, true);
    revealSummary();
    return;
  }
  setText(celebrateBanner, banner);
  summaryOverlay.classList.add('is-celebrating');
  showOverlay(summaryOverlay, true);
  celebrateTimer = setTimeout(revealSummary, reducedMotion?.matches ? CELEBRATE_REDUCED_MS : CELEBRATE_MS);
}

function notePhase(phase) {
  if (phase === PHASE.LOBBY) sawPlay = false;
  else if (phase !== PHASE.MATCH_OVER) sawPlay = true;
}

function joinOrCreateDisplayRoom(code, method = castParam) {
  targetRoomCode = code || targetRoomCode;
  if (!socket.connected || (isCastReceiver && !targetRoomCode)) return;
  if (targetRoomCode) {
    socket.send({
      type: MSG.JOIN_ROOM,
      role: 'display',
      roomCode: targetRoomCode,
      castMethod: method || 'tv_browser',
      deviceName: method === 'google_cast' ? 'Chromecast' : (method === 'presentation' ? 'Cast display' : 'TV screen')
    });
  } else {
    socket.send({
      type: MSG.CREATE_ROOM,
      role: 'display',
      castMethod: method || 'tv_browser',
      deviceName: 'TV screen'
    });
  }
}

function setCastBadge(text) {
  castBadge.textContent = text;
  castBadge.classList.remove('hidden');
}

// --- Socket handlers ---
socket.on('open', () => {
  joinOrCreateDisplayRoom(targetRoomCode);
});

socket.on('close', () => {
  joinedCode = '';
  setCastBadge('Reconnecting…');
});

socket.on(MSG.ERROR, ({ message }) => {
  currentRoom = null;
  joinedCode = lastQrUrl = '';
  resetSummary();
  setText(joinUrlDisplay, message);
  setText(roomCodeDisplay, '—');
  qrCanvas.getContext('2d').clearRect(0, 0, qrCanvas.width, qrCanvas.height);
  setText(lobbyHint, 'Check the room code, or open /tv to host a new room.');
  showOverlay(lobbyOverlay, true);
});

socket.on(MSG.WELCOME, (msg) => {
  joinedCode = msg.roomCode;
  if (isCastReceiver) setCastBadge('Chromecast');
  else if (castParam === 'presentation') setCastBadge('Casting');
  else castBadge.classList.add('hidden');
  targetRoomCode = msg.roomCode;
  const url = new URL(window.location.href);
  if (url.searchParams.get('room') !== msg.roomCode) {
    url.searchParams.set('room', msg.roomCode);
    window.history.replaceState({}, '', url.toString());
  }
  updateQrAndCode(msg.roomCode);
  if (isCastReceiver) {
    const context = window.cast?.framework?.CastReceiverContext?.getInstance();
    context?.sendCustomMessage(CAST_NAMESPACE, undefined, { type: 'ROOM_JOINED', roomCode: msg.roomCode });
  }
});

socket.on(MSG.ROOM_STATE, ({ room }) => {
  currentRoom = room;
  ensureRendererForGame(room.gameId);
  updateQrAndCode(room.roomCode);
  renderSeats(room);
  notePhase(room.phase);

  const inLobby = room.phase === PHASE.LOBBY;
  const isOver = room.phase === PHASE.MATCH_OVER;
  showOverlay(lobbyOverlay, inLobby);
  if (!isOver) resetSummary();
  btnLobbyBack?.classList.toggle('hidden', inLobby);
  if (inLobby) document.body.classList.remove('tv-idle');
  else wake();

  if (room.castState?.active && room.castState.method !== 'tv_browser') {
    setCastBadge(room.castState.deviceName || 'Casting');
  }
});

socket.on(MSG.GAME_STATE, ({ state }) => {
  currentGameState = state;
  if (state.searchSeconds != null) setText(lobbyHint, `Finding an opponent… Computer match in ${state.searchSeconds}s`);
  audio.countdown(state);
  if (state.gameId) ensureRendererForGame(state.gameId);
  renderer.updateState(state);
  notePhase(state.phase);
  if (state.phase !== PHASE.MATCH_OVER && summaryKey) resetSummary();
  if (state.phase === PHASE.MATCH_OVER) {
    // State keeps streaming after the match; build the summary once per result
    onMatchOver(state);
    document.body.classList.remove('tv-idle');
  }
});

const AUDIO_EVENTS = {
  ball_hit: (e) => audio.playHit({ power: e.power, shotType: e.shotType, sweetSpot: e.sweetSpot }),
  swing_whoosh: (e) => audio.playWhoosh(e.power),
  ball_bounce: (e) => audio.playBounce(e.inBounds),
  serve_toss: () => audio.playToss(),
  net_hit: () => audio.playNetHit(),
  net_cord: () => audio.playNetHit(),
  fault: () => audio.playFault(),
  point_over: () => audio.playFanfare('point'),
  game_over: () => audio.playFanfare('game'),
  bowl_throw: () => audio.playBowlRoll(),
  pin_hit: (e) => audio.playPinCrash(e.intensity),
  gutter_ball: () => audio.playGutter(),
  roll_over: (e) => { if (e.isStrike || e.isSpare) audio.playFanfare(e.isStrike ? 'game' : 'point'); },
  match_over: () => audio.playFanfare('match')
};

socket.on(MSG.GAME_EVENT, ({ event }) => {
  renderer.handleGameEvent(event);
  if (!event) return;
  AUDIO_EVENTS[event.type]?.(event);
});

// --- TV controls ---
function bindGroup(selector, toMessage) {
  document.querySelectorAll(selector).forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.unlock();
      socket.send(toMessage(btn));
    });
  });
}

bindGroup('#game-group .game-tile', (b) => ({ type: MSG.SELECT_GAME, gameId: b.dataset.game }));
bindGroup('#mode-group .seg-btn', (b) => ({ type: MSG.UPDATE_CONFIG, config: { mode: b.dataset.mode } }));
bindGroup('#format-group .seg-btn', (b) => ({ type: MSG.UPDATE_CONFIG, config: { format: b.dataset.format } }));
bindGroup('#bowling-format-group .seg-btn', (b) => ({ type: MSG.UPDATE_CONFIG, config: { format: b.dataset.format } }));
bindGroup('#diff-group .seg-btn', (b) => ({ type: MSG.UPDATE_CONFIG, config: { difficulty: b.dataset.diff } }));

btnStartMatch?.addEventListener('click', () => {
  audio.unlock();
  socket.send({ type: MSG.START_MATCH });
});

btnRematch?.addEventListener('click', () => {
  audio.unlock();
  socket.send({ type: MSG.REMATCH });
});

btnReturnLobby?.addEventListener('click', () => {
  resetSummary();
  socket.send({ type: MSG.RETURN_LOBBY });
});
btnLobbyBack?.addEventListener('click', () => {
  resetSummary();
  socket.send({ type: MSG.RETURN_LOBBY });
});

btnSound?.addEventListener('click', () => {
  audio.unlock();
  audio.setMuted(!audio.muted);
  setIcon(btnSound, audio.muted ? 'i-volume-off' : 'i-volume');
  const label = audio.muted ? 'Unmute' : 'Mute';
  btnSound.title = label;
  btnSound.setAttribute('aria-label', label);
  btnSound.setAttribute('aria-pressed', String(audio.muted));
});

btnFullscreen?.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});

btnLayout?.addEventListener('click', () => {
  audio.unlock();
  setLayout(layoutMode === 'auto' ? 'single' : 'auto');
});

btnOpenCtrl?.addEventListener('click', () => {
  if (!targetRoomCode) return;
  window.open(`/controller.html?room=${encodeURIComponent(targetRoomCode)}`, '_blank', 'width=430,height=860');
});

// --- W3C Presentation API receiver ---
if (navigator.presentation?.receiver) {
  navigator.presentation.receiver.connectionList.then((list) => {
    const bindConn = (conn) => {
      setCastBadge('Casting');
      conn.addEventListener('message', (evt) => {
        try {
          const data = JSON.parse(evt.data);
          if (data.type === 'JOIN_ROOM' && /^[A-Z0-9]{4,6}$/.test(data.roomCode) && data.roomCode !== joinedCode) {
            joinOrCreateDisplayRoom(data.roomCode, 'presentation');
          }
        } catch { /* ignore */ }
      });
    };
    list.connections.forEach(bindConn);
    list.addEventListener('connectionavailable', (e) => bindConn(e.connection));
  }).catch(() => {});
}

// --- Google Cast custom Web Receiver ---
let castReceiverStarted = false;
function initGoogleCastReceiverIfPresent() {
  if (castReceiverStarted || !window.cast?.framework?.CastReceiverContext) return;
  try {
    const castCtx = window.cast.framework.CastReceiverContext.getInstance();
    castCtx.addCustomMessageListener(CAST_NAMESPACE, (evt) => {
      let data = evt.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { return; }
      }
      if (data?.type !== 'JOIN_ROOM' || !/^[A-Z0-9]{4,6}$/.test(data.roomCode)) return;
      audio.unlock();
      if (joinedCode === data.roomCode && socket.connected) {
        castCtx.sendCustomMessage(CAST_NAMESPACE, evt.senderId, { type: 'ROOM_JOINED', roomCode: data.roomCode });
      } else joinOrCreateDisplayRoom(data.roomCode, 'google_cast');
    });
    const opts = new window.cast.framework.CastReceiverOptions();
    opts.disableIdleTimeout = true;
    castCtx.start(opts);
    castReceiverStarted = true;
    setCastBadge('Chromecast');
  } catch { /* not on Cast hardware */ }
}

if (isCastReceiver) {
  initGoogleCastReceiverIfPresent();
  window.addEventListener('load', initGoogleCastReceiverIfPresent, { once: true });
}

socket.connect();
