// Multiplayer Room Manager: coordinates TV/Cast displays, AirPlay streams, and 1-4 phone controllers.
import {
  MSG,
  PHASE,
  BOWLING_PHASE,
  BOWLING_FORMATS,
  GAMES,
  GAME_IDS,
  SEAT_DEFS,
  MATCH_MODES,
  MATCH_FORMATS,
  CPU_DIFFICULTIES,
  sanitizeAvatar,
  sanitizeName
} from '../shared/protocol.js';

// Rooms nobody ever joined (or everyone left) are dropped after this long.
const EMPTY_ROOM_TTL_MS = 90000;
const PLAY_INPUTS = new Set([MSG.TOSS, MSG.SWING, MSG.BOWL_THROW, MSG.BOWL_AIM, MSG.POSE, MSG.MOVE, MSG.MOVE_NUDGE]);

const isSeatIndex = (seat) => Number.isInteger(seat) && seat >= 0 && seat < SEAT_DEFS.length;
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
import { TennisEngine } from './tennis-engine.js';
import { BowlingEngine } from './bowling-engine.js';

// Easy-to-read uppercase room alphabet (omits O, 0, I, 1, L to avoid TV/phone typos)
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generateRoomCode(existing) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
    }
    if (!existing.has(code)) return code;
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}

export class GameRoom {
  constructor(code, onEmpty, options = {}) {
    this.code = code;
    this.createdAt = Date.now();
    this.onEmpty = onEmpty;
    this.emptyTtlMs = Number.isFinite(options.emptyTtlMs) ? options.emptyTtlMs : EMPTY_ROOM_TTL_MS;

    this.displays = new Set(); // TV / Chromecast Receiver / Presentation clients
    this.controllers = new Map(); // clientId -> { ws, seat, name, handedness, avatar }
    this.hostClientId = null;
    this.castState = {
      active: false,
      method: null, // 'google_cast' | 'presentation' | 'airplay' | 'tv_browser'
      deviceName: null
    };

    this.gameId = GAMES.TENNIS.id;
    this.engine = this._createEngine(this.gameId);
    this.countdown = null;
    this.quickUntil = 0;
    this.goTime = 0;
    this.starting = false;

    this._lastTick = Date.now();
    this._broadcastCounter = 0;
    this._emptyTimer = null;

    // 60Hz authoritative simulation loop, 30Hz state broadcast
    this._loop = setInterval(() => this._tick(), 1000 / 60);
    this._loop.unref?.();

    // A room created over REST that nobody ever opens must not live forever
    this._scheduleEmptyCleanup();
  }

  _createEngine(gameId) {
    if (gameId === GAMES.BOWLING.id) {
      return new BowlingEngine({
        onEvent: (evt) => this._handleEngineEvent(evt)
      });
    }
    return new TennisEngine({
      mode: MATCH_MODES.SINGLES,
      format: MATCH_FORMATS.ONE_GAME.id,
      difficulty: CPU_DIFFICULTIES.PRO,
      onEvent: (evt) => this._handleEngineEvent(evt)
    });
  }

  selectGame(gameId) {
    if (!GAME_IDS.includes(gameId)) return;
    if (this.gameId === gameId) return;
    if (this.engine.phase !== PHASE.LOBBY && this.engine.phase !== PHASE.MATCH_OVER) return;

    this.gameId = gameId;
    this.engine = this._createEngine(gameId);
    for (const ctrl of this.controllers.values()) this._seatController(ctrl);
    this.broadcastRoomState();
    this.broadcastGameState();
  }

  _tick() {
    const now = Date.now();
    if (this.quickUntil && this.controllers.size && now >= this.quickUntil) this._startMatch();
    const dt = Math.min((now - this._lastTick) / 1000, 0.05);
    this._lastTick = now;

    this._advance(dt);
    this._broadcastCounter++;

    // Broadcast live game state at 30Hz during match, 5Hz during lobby
    const stride = this.engine.phase === PHASE.LOBBY ? 12 : 2;
    if (this._broadcastCounter % stride === 0) {
      this.broadcastGameState();
    }
  }

  // Keep the warm-up on the room clock so late displays join on the same beat.
  _advance(dt) {
    if (this.countdown) {
      this.countdown.remaining -= dt;
      if (this.countdown.remaining <= 0) {
        this.countdown = null;
        this.goTime = 0.55;
      }
      return;
    }
    this.goTime = Math.max(0, this.goTime - dt);
    this.engine.tick(dt * this._playbackRate());
  }

  _playbackRate() {
    if (this.countdown) return 0;
    switch (this.engine.phase) {
      case PHASE.SERVE_TOSS: return 0.75;
      case PHASE.RALLY: return 0.72;
      case PHASE.SERVE_READY: return 0.65;
      case BOWLING_PHASE.AIMING: return 0.55;
      default: return 1;
    }
  }

  _handleEngineEvent(evt) {
    if (evt.type === 'match_start') {
      this.starting = true;
    } else if (evt.type === 'serve_ready' || evt.type === 'turn_ready') {
      this.goTime = 0;
      const bowling = evt.type === 'turn_ready';
      const duration = this.starting ? 3 : 2;
      // Give each roll its own result before asking the next bowler to aim.
      const result = bowling && !this.starting ? this.rollResult : null;
      this.countdown = {
        kind: this.starting ? 'start' : bowling ? 'turn' : 'serve',
        seat: bowling ? evt.seat : evt.serverSeat,
        duration,
        remaining: duration + (result ? 1.6 : 0),
        result
      };
      this.engine.lastCallout = null;
      this.starting = false;
      this.rollResult = null;
    } else if (evt.type === 'roll_over') {
      this.rollResult = {
        seat: evt.seat,
        text: this.engine.lastCallout.text.replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '').trim()
      };
    } else if (evt.type === 'match_over') {
      this.countdown = null;
      this.rollResult = null;
    }
    // Forward game event to all displays and controllers (for sound & animations)
    this._broadcastAll({ type: MSG.GAME_EVENT, event: evt });

    // Route targeted phone haptic rumble feedback!
    if (evt.type === 'ball_hit') {
      const controller = this._findControllerBySeat(evt.seat);
      if (controller) {
        const pattern = evt.shotType === 'smash' || evt.shotType === 'rocket_serve'
          ? 'smash'
          : (evt.sweetSpot ? 'sweet_spot' : 'hit');
        controller.ws.sendJSON({ type: MSG.HAPTIC, pattern, shotType: evt.shotType, mph: evt.mph });
      }
    } else if (evt.type === 'serve_toss' || evt.type === 'bowl_throw') {
      const controller = this._findControllerBySeat(evt.seat);
      if (controller) {
        controller.ws.sendJSON({ type: MSG.HAPTIC, pattern: 'toss' });
      }
    } else if (evt.type === 'roll_over' && (evt.isStrike || evt.isSpare)) {
      const controller = this._findControllerBySeat(evt.seat);
      if (controller) {
        controller.ws.sendJSON({ type: MSG.HAPTIC, pattern: evt.isStrike ? 'smash' : 'sweet_spot' });
      }
    } else if (evt.type === 'point_over' || evt.type === 'game_over' || evt.type === 'match_over') {
      if (evt.type === 'match_over') {
        this.broadcastRoomState();
        this.broadcastGameState();
      }
      for (const ctrl of this.controllers.values()) {
        const p = this.engine.players[ctrl.seat];
        const won = this.gameId === GAMES.BOWLING.id
          ? (Array.isArray(evt.winnerSeats) ? evt.winnerSeats.includes(ctrl.seat) : ctrl.seat === evt.winnerSeat)
          : Boolean(p && p.team === evt.winnerTeam);
        ctrl.ws.sendJSON({
          type: MSG.HAPTIC,
          pattern: evt.type === 'match_over' ? (won ? 'victory' : 'loss') : (won ? 'point_win' : 'point_loss')
        });
      }
    }
  }

  _seatController(ctrl) {
    this.engine.setSeatPlayer(ctrl.seat, {
      isHuman: true,
      clientId: ctrl.clientId,
      name: ctrl.name,
      handedness: ctrl.handedness,
      ...ctrl.avatar
    });
  }

  _findControllerBySeat(seat) {
    for (const ctrl of this.controllers.values()) {
      if (ctrl.seat === seat) return ctrl;
    }
    return null;
  }

  addDisplay(ws, meta = {}) {
    if (!isPlainObject(meta)) meta = {};
    this._cancelEmptyTimer();
    ws._roomCode = this.code;
    ws._role = 'display';
    this.displays.add(ws);

    if (typeof meta.castMethod === 'string' && meta.castMethod) {
      this.castState = {
        active: true,
        method: meta.castMethod.slice(0, 32),
        deviceName: (typeof meta.deviceName === 'string' && meta.deviceName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60)) || 'TV Display'
      };
    } else if (!this.castState.active) {
      this.castState = { active: true, method: 'tv_browser', deviceName: 'TV Screen' };
    }

    this.welcome(ws);
    this.broadcastRoomState();
    this.broadcastGameState();
  }

  addController(ws, meta = {}) {
    if (!isPlainObject(meta)) meta = {};
    const preferredSeat = isSeatIndex(meta.preferredSeat) ? meta.preferredSeat : null;
    const seat = this._allocateSeat(preferredSeat);
    if (seat === -1) {
      const message = this.controllers.size >= SEAT_DEFS.length
        ? 'Room is full (4/4 players).'
        : 'A match is already in progress with no free player slot. Join when it ends.';
      ws.sendJSON({ type: MSG.ERROR, message });
      return false;
    }

    this._cancelEmptyTimer();
    ws._roomCode = this.code;
    ws._role = 'controller';

    const def = SEAT_DEFS[seat];
    const name = sanitizeName(meta.name) || def.defaultName;
    const handedness = meta.handedness === 'left' ? 'left' : 'right';

    const record = {
      ws,
      clientId: ws.id,
      seat,
      name,
      handedness,
      avatar: sanitizeAvatar(meta.avatar || meta),
      joinedAt: Date.now()
    };
    this.controllers.set(ws.id, record);

    if (!this.hostClientId) {
      this.hostClientId = ws.id;
    }

    this._seatController(record);

    this.welcome(ws);

    if (this.quickUntil && this.controllers.size === 2) {
      this._startMatch();
      return true;
    }
    this.broadcastRoomState();
    this.broadcastGameState();
    return true;
  }

  welcome(ws) {
    const ctrl = this.controllers.get(ws.id);
    ws.sendJSON({
      type: MSG.WELCOME,
      role: ws._role,
      roomCode: this.code,
      clientId: ws.id,
      seat: ctrl?.seat,
      isHost: this.hostClientId === ws.id
    });
  }

  // Seats a new phone may take right now. While a match is live the lineup is
  // locked: joiners only reclaim a seat the CPU is playing, so nobody ends up
  // watching from an inactive seat and live singles never silently becomes doubles.
  _joinableSeats() {
    return SEAT_DEFS.map((def) => def.seat).filter((seat) => this.engine.canSeat(seat));
  }

  _allocateSeat(preferredSeat) {
    const taken = new Set([...this.controllers.values()].map((c) => c.seat));
    const joinable = this._joinableSeats().filter((seat) => !taken.has(seat));
    if (preferredSeat !== null && joinable.includes(preferredSeat)) {
      return preferredSeat;
    }
    // Natural fill order: P1 (Blue Back), P2 (Red Back), P3 (Blue Front), P4 (Red Front)
    return joinable.length ? joinable[0] : -1;
  }

  removeClient(ws) {
    if (this.displays.has(ws)) {
      this.displays.delete(ws);
      if (this.displays.size === 0 && this.castState.method !== 'airplay') {
        this.castState.active = false;
      }
    }

    const ctrl = this.controllers.get(ws.id);
    if (ctrl) {
      this.controllers.delete(ws.id);
      this.engine.setSeatPlayer(ctrl.seat, { isHuman: false, clientId: null });
      if (this.hostClientId === ws.id) {
        const next = this.controllers.values().next().value;
        this.hostClientId = next ? next.clientId : null;
      }
    }

    this.broadcastRoomState();
    this.broadcastGameState();

    if (this.displays.size === 0 && this.controllers.size === 0) {
      this._scheduleEmptyCleanup();
    }
  }

  selectSeat(clientId, targetSeat) {
    const ctrl = this.controllers.get(clientId);
    if (!ctrl) return;
    if (!isSeatIndex(targetSeat) || targetSeat === ctrl.seat) return;
    if (this.engine.phase !== PHASE.LOBBY) return;

    // Ensure target seat is not occupied by another human
    for (const other of this.controllers.values()) {
      if (other.seat === targetSeat) return;
    }

    this.engine.setSeatPlayer(ctrl.seat, { isHuman: false, clientId: null });
    ctrl.seat = targetSeat;
    this._seatController(ctrl);

    this.broadcastRoomState();
    this.broadcastGameState();
  }

  updateProfile(clientId, { name, handedness, avatar, ...rest } = {}) {
    const ctrl = this.controllers.get(clientId);
    if (!ctrl) return;
    const cleanName = sanitizeName(name);
    if (cleanName) ctrl.name = cleanName;
    if (handedness === 'left' || handedness === 'right') ctrl.handedness = handedness;
    Object.assign(ctrl.avatar, sanitizeAvatar(isPlainObject(avatar) ? avatar : rest));

    this._seatController(ctrl);
    this.broadcastRoomState();
    this.broadcastGameState();
  }

  updateConfig(config) {
    if (this.engine.phase !== PHASE.LOBBY || !isPlainObject(config)) return;
    // Don't switch back to singles if a human occupies seat 2 or 3 (other settings still apply)
    if (this.gameId === GAMES.TENNIS.id && config.mode === MATCH_MODES.SINGLES) {
      for (const c of this.controllers.values()) {
        if (c.seat >= 2) {
          config = { ...config, mode: undefined };
          break;
        }
      }
    }
    this.engine.setConfig(config);
    this.broadcastRoomState();
    this.broadcastGameState();
  }

  updateCastStatus(status) {
    this.castState = {
      active: Boolean(status.active),
      method: typeof status.method === 'string' && status.method ? status.method.slice(0, 32) : this.castState.method,
      deviceName: typeof status.deviceName === 'string' && status.deviceName
        ? status.deviceName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60) || null
        : null
    };
    this.broadcastRoomState();
  }

  handleMessage(ws, msg) {
    if (!isPlainObject(msg) || typeof msg.type !== 'string') return;
    if (this.countdown && PLAY_INPUTS.has(msg.type)) return;
    if (this.quickUntil && (!this.controllers.size || [MSG.SELECT_GAME, MSG.SELECT_SEAT, MSG.UPDATE_CONFIG, MSG.REMATCH].includes(msg.type))) return;
    const ctrl = this.controllers.get(ws.id);

    switch (msg.type) {
      case MSG.SELECT_GAME:
        if (typeof msg.gameId === 'string') this.selectGame(msg.gameId);
        break;
      case MSG.UPDATE_CONFIG:
        this.updateConfig(msg.config);
        break;
      case MSG.SELECT_SEAT:
        this.selectSeat(ws.id, msg.seat);
        break;
      case MSG.UPDATE_PROFILE:
        this.updateProfile(ws.id, msg);
        break;
      case MSG.START_MATCH:
      case MSG.REMATCH:
        // Only from the lobby or results screen: a stray tap must not reset a live match
        if (this.engine.phase !== PHASE.LOBBY && this.engine.phase !== PHASE.MATCH_OVER) break;
        this._startMatch();
        break;
      case MSG.RETURN_LOBBY:
        if (this.quickUntil) return;
        this.countdown = null;
        this.engine.returnToLobby();
        this.broadcastRoomState();
        this.broadcastGameState();
        break;
      case MSG.TOSS:
        if (ctrl && this.engine.handleToss) this.engine.handleToss(ctrl.seat);
        break;
      case MSG.SWING:
        if (ctrl && this.engine.handleSwing) this.engine.handleSwing(ctrl.seat, msg);
        break;
      case MSG.BOWL_AIM:
        if (ctrl && this.engine.handleBowlAim) {
          this.engine.handleBowlAim(ctrl.seat, msg);
          this.broadcastGameState();
        }
        break;
      case MSG.BOWL_THROW:
        if (ctrl && this.engine.handleBowlThrow) this.engine.handleBowlThrow(ctrl.seat, msg);
        break;
      case MSG.POSE:
        if (ctrl && this.engine.handlePose) this.engine.handlePose(ctrl.seat, msg.pose);
        break;
      case MSG.MOVE:
        if (ctrl && this.gameId === GAMES.TENNIS.id) this.engine.handleMove(ctrl.seat, msg.right, msg.forward);
        break;
      case MSG.MOVE_NUDGE:
        if (ctrl && this.engine.handleMoveNudge) {
          this.engine.handleMoveNudge(ctrl.seat, msg.nudgeX);
          if (this.gameId === GAMES.BOWLING.id) this.broadcastGameState();
        }
        break;
      case MSG.CAST_STATUS:
        if (this.displays.has(ws) || ctrl) this.updateCastStatus(msg);
        break;
      case MSG.PING:
        ws.sendJSON({ type: MSG.PONG, t: msg.t, serverTime: Date.now() });
        break;
    }
  }

  _startMatch() {
    this.quickUntil = 0;
    this.engine.startMatch();
    this.broadcastRoomState();
    this.broadcastGameState();
  }

  getRoomState() {
    const seats = SEAT_DEFS.map((def) => {
      const ctrl = this._findControllerBySeat(def.seat);
      const p = this.engine.players[def.seat];
      return {
        seat: def.seat,
        team: def.team,
        role: def.role,
        active: p.active,
        isHuman: Boolean(ctrl),
        isHost: Boolean(ctrl && ctrl.clientId === this.hostClientId),
        clientId: ctrl ? ctrl.clientId : null,
        name: p.name,
        color: p.color,
        skin: p.skin,
        hair: p.hair,
        hairStyle: p.hairStyle,
        handedness: p.handedness
      };
    });

    return {
      roomCode: this.code,
      gameId: this.gameId,
      phase: this.engine.phase,
      mode: this.engine.mode ?? MATCH_MODES.SINGLES,
      format: this.engine.format,
      difficulty: this.engine.difficulty,
      displayCount: this.displays.size,
      playerCount: this.controllers.size,
      quickPlay: Boolean(this.quickUntil && this.controllers.size),
      hostClientId: this.hostClientId,
      castState: this.castState,
      seats
    };
  }

  broadcastRoomState() {
    this._broadcastAll({ type: MSG.ROOM_STATE, room: this.getRoomState() });
  }

  broadcastGameState() {
    const state = this.engine.getSnapshot();
    state.countdown = this.countdown;
    state.goTime = state.phase === PHASE.SERVE_READY || state.phase === BOWLING_PHASE.AIMING ? this.goTime : 0;
    state.playbackRate = this._playbackRate();
    if (this.quickUntil && this.controllers.size) state.searchSeconds = Math.ceil(Math.max(0, this.quickUntil - Date.now()) / 1000);
    this._broadcastAll({ type: MSG.GAME_STATE, state });
  }

  _broadcastAll(payload) {
    const text = JSON.stringify(payload);
    for (const d of this.displays) {
      d.send(text, payload.type === MSG.GAME_STATE);
    }
    for (const c of this.controllers.values()) {
      c.ws.send(text, payload.type === MSG.GAME_STATE);
    }
  }

  _scheduleEmptyCleanup() {
    this._cancelEmptyTimer();
    // Keep empty rooms alive briefly (90s) so casting phone -> TV handoff never loses the room!
    this._emptyTimer = setTimeout(() => {
      if (this.displays.size === 0 && this.controllers.size === 0) {
        this.destroy();
        this.onEmpty?.(this.code);
      }
    }, this.emptyTtlMs);
    this._emptyTimer.unref?.();
  }

  _cancelEmptyTimer() {
    if (this._emptyTimer) {
      clearTimeout(this._emptyTimer);
      this._emptyTimer = null;
    }
  }

  destroy() {
    this._cancelEmptyTimer();
    clearInterval(this._loop);
  }
}

export class RoomManager {
  constructor(options = {}) {
    this.rooms = new Map();
    this.options = options;
  }

  createRoom(customCode = null) {
    let code = customCode ? String(customCode).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) : null;
    if (!code || this.rooms.has(code)) {
      code = generateRoomCode(this.rooms);
    }
    const room = new GameRoom(code, (emptyCode) => {
      if (this.rooms.get(emptyCode) === room) this.rooms.delete(emptyCode);
    }, { emptyTtlMs: this.options.emptyRoomTtlMs });
    this.rooms.set(code, room);
    return room;
  }

  getRoom(code) {
    if (!code) return null;
    return this.rooms.get(String(code).toUpperCase().trim()) || null;
  }

  getOrCreateRoom(code) {
    const existing = this.getRoom(code);
    if (existing) return existing;
    return this.createRoom(code);
  }

  quickPlay(ws, msg) {
    if (!GAME_IDS.includes(msg.gameId)) {
      ws.sendJSON({ type: MSG.ERROR, message: 'Choose tennis or bowling.' });
      return;
    }
    const now = Date.now();
    let room;
    for (const pending of this.rooms.values()) {
      if (pending.quickUntil > now && pending.gameId === msg.gameId && pending.controllers.size === 1) {
        room = pending;
        break;
      }
    }
    if (!room) {
      room = this.createRoom();
      room.selectGame(msg.gameId);
      if (msg.gameId === GAMES.BOWLING.id) room.updateConfig({ format: BOWLING_FORMATS.QUICK_3.id });
      room.quickUntil = now + 15000;
    }
    room.addController(ws, { ...msg, preferredSeat: undefined });
  }

  handleConnection(ws) {
    ws.on('resync', () => {
      const room = this.getRoom(ws._roomCode);
      if (!room) return;
      room.welcome(ws);
      room.broadcastRoomState();
      room.broadcastGameState();
    });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!isPlainObject(msg) || typeof msg.type !== 'string') return;

      if (msg.type === MSG.PING) {
        ws.sendJSON({ type: MSG.PONG, t: msg.t, serverTime: Date.now() });
        return;
      }

      if (msg.type === MSG.QUICK_PLAY) {
        if (!ws._roomCode) this.quickPlay(ws, msg);
        return;
      }

      if (msg.type === MSG.CREATE_ROOM) {
        this._detachClient(ws);
        const room = this.createRoom(typeof msg.roomCode === 'string' ? msg.roomCode : null);
        if (msg.role === 'display') {
          room.addDisplay(ws, msg);
        } else {
          room.addController(ws, msg);
        }
        return;
      }

      if (msg.type === MSG.JOIN_ROOM) {
        this._detachClient(ws);
        const code = typeof msg.roomCode === 'string' ? msg.roomCode.toUpperCase().trim() : '';
        if (!/^[A-Z0-9]{4,6}$/.test(code)) {
          ws.sendJSON({ type: MSG.ERROR, message: 'Room not found. Check the code.' });
          return;
        }
        const room = this.getRoom(code);
        if (!room) {
          ws.sendJSON({ type: MSG.ERROR, message: `Room "${code}" not found. Check the TV code!` });
          return;
        }
        if (msg.role === 'display') {
          room.addDisplay(ws, msg);
        } else {
          room.addController(ws, msg);
        }
        return;
      }

      if (msg.type === MSG.LEAVE_ROOM) {
        const room = this.getRoom(ws._roomCode);
        if (room?.quickUntil && room.controllers.has(ws.id)) room.quickUntil = 0;
        this._detachClient(ws);
        return;
      }

      const room = this.getRoom(ws._roomCode);
      if (room) {
        room.handleMessage(ws, msg);
      }
    });

    ws.on('close', () => {
      this._detachClient(ws);
    });
  }

  _detachClient(ws) {
    if (!ws._roomCode) return;
    const room = this.getRoom(ws._roomCode);
    ws._roomCode = null;
    if (room) {
      room.removeClient(ws);
    }
  }

  closeAll() {
    for (const room of this.rooms.values()) {
      room.destroy();
    }
    this.rooms.clear();
  }
}
