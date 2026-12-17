import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { RTCPeerConnection } from 'werift';
import { WebSocketClient } from '../server/ws-server.js';
import { createAppServer } from '../server/index.js';
import { RoomManager } from '../server/room-manager.js';
import { MSG, MATCH_MODES, PHASE, GAMES, BOWLING_PHASE } from '../shared/protocol.js';

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox = [];
    const waiters = [];

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      const idx = waiters.findIndex((w) => w.pred(msg));
      if (idx !== -1) {
        const [w] = waiters.splice(idx, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        inbox.push(msg);
      }
    });

    ws.waitFor = (pred, timeoutMs = 3000) => {
      const existingIdx = inbox.findIndex(pred);
      if (existingIdx !== -1) {
        return Promise.resolve(inbox.splice(existingIdx, 1)[0]);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
        waiters.push({ pred, resolve: res, timer });
      });
    };

    ws.sendJSON = (obj) => ws.send(JSON.stringify(obj));

    ws.addEventListener('open', () => resolve(ws));
    ws.addEventListener('error', (err) => reject(err));
  });
}

describe('HTTP/HTTPS Server, RFC 6455 WebSockets & 4-Player Multiplayer Rooms', () => {
  let server;
  let httpPort;
  let httpsPort;

  after(async () => {
    if (server) await server.stop();
  });

  before(async () => {
    server = createAppServer({ port: 0, httpsPort: 0, https: true });
    const ports = await server.start();
    httpPort = ports.httpPort;
    httpsPort = ports.httpsPort;
  });

  it('starts HTTP + auto-generated HTTPS server and serves API and static routes', async () => {
    assert.ok(httpPort > 0);
    assert.ok(httpsPort > 0);

    const cfgRes = await fetch(`http://127.0.0.1:${httpPort}/api/config`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.httpsEnabled, true);

    const healthRes = await fetch(`http://127.0.0.1:${httpPort}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.app, 'PocketParty');

    const proxyCfgRes = await fetch(`http://127.0.0.1:${httpPort}/api/config`, {
      headers: {
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'pocketparty.example.com'
      }
    });
    assert.equal(proxyCfgRes.status, 200);
    const proxyCfg = await proxyCfgRes.json();
    assert.equal(proxyCfg.joinBaseUrl, 'https://pocketparty.example.com');
    assert.equal(proxyCfg.isPublicDeployment, true);
    assert.equal(proxyCfg.secure, true);

    const routes = ['/', '/tv', '/receiver', '/controller', '/play', '/demo', '/css/styles.css', '/icons.svg', '/favicon.svg', '/fonts/archivo.woff2', '/js/hud-theme.js', '/shared/protocol.js', '/js/court-renderer.js', '/js/bowling-renderer.js', '/js/tv-app.js', '/js/controller-app.js', '/js/landing-app.js', '/js/cast-bridge.js', '/js/motion-controller.js', '/js/qr.js', '/js/audio.js', '/js/ws-client.js'];
    for (const r of routes) {
      const res = await fetch(`http://127.0.0.1:${httpPort}${r}`);
      assert.equal(res.status, 200, `Expected 200 OK for ${r}`);
      if (r.endsWith('.js')) {
        const src = await res.text();
        // Verify every static ES import specifier in browser JS resolves to HTTP 200
        for (const match of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
          const resolved = new URL(match[1], `http://127.0.0.1:${httpPort}${r}`).pathname;
          const depRes = await fetch(`http://127.0.0.1:${httpPort}${resolved}`);
          assert.equal(depRes.status, 200, `Import "${match[1]}" from ${r} -> ${resolved} failed with ${depRes.status}`);
        }
      }
    }
  });

  it('joins on the WebRTC channel and recovers the same seat on the signaling connection', { timeout: 12000 }, async () => {
    const ws = await openWs(`ws://127.0.0.1:${httpPort}/ws`);
    const peer = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false });
    try {
      const welcome = new Promise((resolve) => {
        peer.ondatachannel = ({ channel }) => {
          channel.onmessage = ({ data }) => {
            const msg = JSON.parse(data);
            if (msg.type === MSG.WELCOME) resolve(msg);
          };
          const join = () => channel.send(JSON.stringify({ type: MSG.CREATE_ROOM, role: 'controller' }));
          if (channel.readyState === 'open') join();
          else channel.onopen = join;
        };
      });
      ws.sendJSON({ type: MSG.RTC_REQUEST });
      const offer = await ws.waitFor((m) => m.type === MSG.RTC_OFFER);
      await peer.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      ws.sendJSON({ type: MSG.RTC_ANSWER, sdp: peer.localDescription.sdp });
      const first = await welcome;
      ws.sendJSON({ type: MSG.RTC_FALLBACK });
      const recovered = await ws.waitFor((m) => m.type === MSG.WELCOME);
      assert.deepEqual(recovered, first);
      const room = server.roomManager.getRoom(first.roomCode);
      assert.equal(room.controllers.size, 1);
      ws.sendJSON({ type: MSG.SELECT_GAME, gameId: 'bowling' });
      await ws.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.gameId === 'bowling');
    } finally {
      ws.close();
      await peer.close();
    }
  });

  it('matches Quick Play by sport, keeps private rooms separate and rejects missing codes', async () => {
    const clients = await Promise.all(Array.from({ length: 4 }, () => openWs(`ws://127.0.0.1:${httpPort}/ws`)));
    const [host, first, bowler, second] = clients;
    const welcome = (client) => client.waitFor((m) => m.type === MSG.WELCOME);
    try {
      host.sendJSON({ type: MSG.CREATE_ROOM });
      const privateRoom = await welcome(host);
      first.sendJSON({ type: MSG.QUICK_PLAY, gameId: 'tennis' });
      const waiting = await welcome(first);
      assert.notEqual(waiting.roomCode, privateRoom.roomCode);
      bowler.sendJSON({ type: MSG.QUICK_PLAY, gameId: 'bowling' });
      const bowling = await welcome(bowler);
      assert.notEqual(waiting.roomCode, bowling.roomCode);
      second.sendJSON({ type: MSG.QUICK_PLAY, gameId: 'tennis' });
      const match = await welcome(second);
      assert.equal(match.roomCode, waiting.roomCode);
      assert.equal(match.seat, 1);
      await first.waitFor((m) => m.type === MSG.GAME_STATE && m.state.countdown?.kind === 'start');
      const bowlRoom = server.roomManager.getRoom(bowling.roomCode);
      bowlRoom.quickUntil = Date.now() - 1;
      await bowler.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === BOWLING_PHASE.AIMING);
      assert.equal(bowlRoom.engine.format, 'quick_3');
      host.sendJSON({ type: MSG.JOIN_ROOM, roomCode: 'ZZZZZZ', createIfMissing: true });
      await host.waitFor((m) => m.type === MSG.ERROR && /not found/.test(m.message));
      assert.equal(server.roomManager.getRoom('ZZZZZZ'), null);
    } finally {
      clients.forEach((client) => client.close());
    }
  });

  it('connects TV display + 4 phone controllers, handles Cast status, seat swap, match start, toss/swing & haptics', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;

    // 1. TV Display creates a room
    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display', castMethod: 'google_cast', deviceName: 'Living Room TV' });
    const tvWelcome = await tv.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(tvWelcome.role, 'display');
    const code = tvWelcome.roomCode;
    assert.equal(code.length, 4);

    // 2. Four phone controllers join the room
    const phones = [];
    for (let i = 0; i < 4; i++) {
      const p = await openWs(wsUrl);
      p.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: `Phone${i + 1}`, handedness: i === 1 ? 'left' : 'right' });
      const w = await p.waitFor((m) => m.type === MSG.WELCOME);
      assert.equal(w.seat, i);
      assert.equal(w.isHost, i === 0);
      phones.push(p);
    }

    // 5th phone should be rejected cleanly (room full)
    const extra = await openWs(wsUrl);
    extra.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code });
    const errMsg = await extra.waitFor((m) => m.type === MSG.ERROR);
    assert.match(errMsg.message, /full/i);
    extra.close();

    // Room should automatically be in Doubles mode with 4 human players
    const roomRes = await fetch(`http://127.0.0.1:${httpPort}/api/rooms/${code}`);
    const roomInfo = await roomRes.json();
    assert.equal(roomInfo.room.mode, MATCH_MODES.DOUBLES);
    assert.equal(roomInfo.room.playerCount, 4);
    assert.equal(roomInfo.room.castState.method, 'google_cast');

    // 3. Ping / Pong latency check
    phones[0].sendJSON({ type: MSG.PING, t: 12345 });
    const pong = await phones[0].waitFor((m) => m.type === MSG.PONG);
    assert.equal(pong.t, 12345);

    // 4. Start match from Phone 1, verify TV receives SERVE_READY, Phone 1 tosses & gets HAPTIC
    phones[0].sendJSON({ type: MSG.START_MATCH });
    const readyState = await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === PHASE.SERVE_READY);
    assert.equal(readyState.state.serverSeat, 0);
    assert.equal(readyState.state.countdown.duration, 3);
    await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === PHASE.SERVE_READY && !m.state.countdown, 6000);

    phones[0].sendJSON({ type: MSG.TOSS });
    const haptic = await phones[0].waitFor((m) => m.type === MSG.HAPTIC && m.pattern === 'toss');
    assert.equal(haptic.pattern, 'toss');

    // 5. Wait until TV has observed all 4 players, then disconnect Phone 1 -> Host transfers to Phone 2!
    await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.playerCount === 4);
    phones[0].close();
    const updatedRoom = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.playerCount === 3 && !m.room.seats[0].isHuman);
    assert.equal(updatedRoom.room.seats[0].isHuman, false);
    assert.equal(updatedRoom.room.seats[1].isHost, true);

    tv.close();
    phones.slice(1).forEach((p) => p.close());
  });

  it('broadcasts ROOM_STATE with MATCH_OVER to controllers when a match finishes and preserves preferredSeat on reconnect', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;

    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display' });
    const tvWelcome = await tv.waitFor((m) => m.type === MSG.WELCOME);
    const code = tvWelcome.roomCode;

    const p1 = await openWs(wsUrl);
    p1.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'P1' });
    const w1 = await p1.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(w1.seat, 0);

    const p2 = await openWs(wsUrl);
    p2.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'P2' });
    const w2 = await p2.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(w2.seat, 1);

    // Start match and finish it on the authoritative room engine
    p1.sendJSON({ type: MSG.START_MATCH });
    await p1.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.phase === PHASE.SERVE_READY);

    const room = server.roomManager.getRoom(code);
    for (let i = 0; i < 4; i++) {
      room.engine._awardPoint(0, 'ACE!', 'ace');
    }

    const overRoomMsg = await p1.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.phase === PHASE.MATCH_OVER);
    assert.equal(overRoomMsg.room.phase, PHASE.MATCH_OVER);
    const victoryHaptic = await p1.waitFor((m) => m.type === MSG.HAPTIC && m.pattern === 'victory');
    assert.equal(victoryHaptic.pattern, 'victory');

    // Vacate seat 0, then disconnect P2 and reconnect with preferredSeat: 1
    p1.close();
    await tv.waitFor((m) => m.type === MSG.ROOM_STATE && !m.room.seats[0].isHuman);

    p2.close();
    await tv.waitFor((m) => m.type === MSG.ROOM_STATE && !m.room.seats[1].isHuman);

    const p2Reconnect = await openWs(wsUrl);
    p2Reconnect.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, preferredSeat: 1, name: 'P2' });
    const w2Reconnect = await p2Reconnect.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(w2Reconnect.seat, 1);

    tv.close();
    p2Reconnect.close();
  });

  it('switches room game to Party Bowling via SELECT_GAME, accepts aim/throw, and broadcasts game state', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;

    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display' });
    const tvWelcome = await tv.waitFor((m) => m.type === MSG.WELCOME);
    const code = tvWelcome.roomCode;

    const p1 = await openWs(wsUrl);
    p1.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Bowler1' });
    await p1.waitFor((m) => m.type === MSG.WELCOME);

    p1.sendJSON({ type: MSG.SELECT_GAME, gameId: GAMES.BOWLING.id });
    const bowlRoom = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.gameId === GAMES.BOWLING.id);
    assert.equal(bowlRoom.room.gameId, GAMES.BOWLING.id);

    p1.sendJSON({ type: MSG.UPDATE_CONFIG, config: { format: 'quick_3' } });
    const cfgRoom = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.format === 'quick_3');
    assert.equal(cfgRoom.room.format, 'quick_3');

    p1.sendJSON({ type: MSG.START_MATCH });
    const aimingState = await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.gameId === GAMES.BOWLING.id && m.state.phase === BOWLING_PHASE.AIMING);
    assert.equal(aimingState.state.activeSeat, 0);
    assert.equal(aimingState.state.countdown.kind, 'start');
    await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === BOWLING_PHASE.AIMING && !m.state.countdown, 6000);

    p1.sendJSON({ type: MSG.BOWL_AIM, laneX: -0.15, aimAngle: 0.04, spin: 0.25 });
    const aimedState = await tv.waitFor((m) => m.type === MSG.GAME_STATE && Math.abs(m.state.aimX - (-0.15)) < 0.01);
    assert.ok(Math.abs(aimedState.state.aimX - (-0.15)) < 0.01);

    p1.sendJSON({ type: MSG.BOWL_THROW, power: 0.9, spin: 0 });
    const rollingState = await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === BOWLING_PHASE.ROLLING);
    assert.equal(rollingState.state.phase, BOWLING_PHASE.ROLLING);
    const tossHaptic = await p1.waitFor((m) => m.type === MSG.HAPTIC && m.pattern === 'toss');
    assert.equal(tossHaptic.pattern, 'toss');

    tv.close();
    p1.close();
  });

  it('keeps bowling turn order when a phone drops mid-roll and the CPU finishes the seat', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;
    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display' });
    const code = (await tv.waitFor((m) => m.type === MSG.WELCOME)).roomCode;

    const phones = [];
    for (let i = 0; i < 3; i++) {
      const p = await openWs(wsUrl);
      p.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: `B${i + 1}` });
      await p.waitFor((m) => m.type === MSG.WELCOME);
      phones.push(p);
    }
    phones[0].sendJSON({ type: MSG.SELECT_GAME, gameId: GAMES.BOWLING.id });
    await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.gameId === GAMES.BOWLING.id && m.room.playerCount === 3);
    phones[0].sendJSON({ type: MSG.UPDATE_CONFIG, config: { format: 'quick_3' } });
    phones[0].sendJSON({ type: MSG.START_MATCH });
    await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === BOWLING_PHASE.AIMING && !m.state.countdown, 6000);

    phones[0].sendJSON({ type: MSG.BOWL_THROW, power: 0.8 });
    await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === BOWLING_PHASE.ROLLING);
    phones[0].close();
    const afterDrop = await tv.waitFor((m) => m.type === MSG.GAME_STATE && m.state.phase === BOWLING_PHASE.ROLLING && m.state.players[0].isHuman === false);
    assert.equal(afterDrop.state.activeSeat, 0, 'the roll in flight stays with seat 0');
    assert.deepEqual(afterDrop.state.players.filter((p) => p.active).map((p) => p.seat), [0, 1, 2]);

    // The 4th phone cannot join a live 3-bowler match as a silent spectator: it reclaims seat 0 instead
    const late = await openWs(wsUrl);
    late.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Late' });
    const lateWelcome = await late.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(lateWelcome.seat, 0, 'a late phone reclaims the CPU-played seat');

    const fifth = await openWs(wsUrl);
    fifth.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Extra' });
    const fifthErr = await fifth.waitFor((m) => m.type === MSG.ERROR);
    assert.match(fifthErr.message, /in progress|full/i);

    [tv, late, fifth, ...phones.slice(1)].forEach((s) => s.close());
  });

  it('keeps a live singles match as singles and tells a third phone to wait', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;
    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display' });
    const code = (await tv.waitFor((m) => m.type === MSG.WELCOME)).roomCode;

    const p1 = await openWs(wsUrl);
    p1.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'One' });
    await p1.waitFor((m) => m.type === MSG.WELCOME);
    const p2 = await openWs(wsUrl);
    p2.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Two' });
    await p2.waitFor((m) => m.type === MSG.WELCOME);

    p1.sendJSON({ type: MSG.START_MATCH });
    await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.phase === PHASE.SERVE_READY);

    const p3 = await openWs(wsUrl);
    p3.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Three' });
    const err = await p3.waitFor((m) => m.type === MSG.ERROR);
    assert.match(err.message, /in progress/i);

    const info = await (await fetch(`http://127.0.0.1:${httpPort}/api/rooms/${code}`)).json();
    assert.equal(info.room.mode, MATCH_MODES.SINGLES);
    assert.equal(info.room.playerCount, 2);
    assert.deepEqual(info.room.seats.filter((s) => s.active).map((s) => s.seat), [0, 1]);

    // Once the match is back in the lobby the third phone may join, which makes it doubles
    p1.sendJSON({ type: MSG.RETURN_LOBBY });
    await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.phase === PHASE.LOBBY);
    p3.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Three' });
    const w3 = await p3.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(w3.seat, 2);
    const doubles = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.playerCount === 3);
    assert.equal(doubles.room.mode, MATCH_MODES.DOUBLES);
    assert.equal(doubles.room.seats[2].active, true);

    [tv, p1, p2, p3].forEach((s) => s.close());
  });

  it('survives malformed messages, invalid seats and junk preferredSeat without crashing', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;
    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display' });
    const code = (await tv.waitFor((m) => m.type === MSG.WELCOME)).roomCode;

    const p1 = await openWs(wsUrl);
    p1.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, preferredSeat: 99, name: 'x'.repeat(80) });
    const w1 = await p1.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(w1.seat, 0, 'out-of-range preferredSeat falls back to the first free seat');

    const p2 = await openWs(wsUrl);
    p2.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, preferredSeat: 1.5, name: { evil: true } });
    const w2 = await p2.waitFor((m) => m.type === MSG.WELCOME);
    assert.equal(w2.seat, 1);

    const room = server.roomManager.getRoom(code);
    assert.ok(room.getRoomState().seats[0].name.length <= 14);
    assert.equal(room.getRoomState().seats[1].name, 'Player 2');

    for (const bad of ['null', '42', '"str"', '[]', '{"type":42}', '{"type":"select_seat","seat":"1"}', '{"type":"select_seat","seat":-3}',
      '{"type":"select_seat","seat":2.5}', '{"type":"select_seat","seat":9}', '{"type":"update_config","config":"x"}',
      '{"type":"update_config","config":[1]}', '{"type":"update_profile","name":{"a":1},"avatar":"red"}',
      '{"type":"swing","power":"max","elevation":{},"side":[]}', '{"type":"toss"}', '{"type":"pose","pose":"up"}',
      '{"type":"bowl_aim","laneX":"x"}', '{"type":"move_nudge","nudgeX":{}}', '{"type":"select_game","gameId":{}}',
      '{"type":"cast_status","method":{},"deviceName":[]}']) {
      p1.send(bad);
    }
    p1.sendJSON({ type: MSG.SELECT_SEAT, seat: 3 });
    const moved = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.seats[3].isHuman);
    assert.equal(moved.room.seats[3].clientId, w1.clientId);

    p1.sendJSON({ type: MSG.PING, t: 7 });
    assert.equal((await p1.waitFor((m) => m.type === MSG.PONG)).t, 7);
    assert.equal(room.getRoomState().seats.filter((s) => s.isHuman).length, 2);

    [tv, p1, p2].forEach((s) => s.close());
  });

  it('updates a profile name and avatar and keeps avatar support through seat swaps', async () => {
    const wsUrl = `ws://127.0.0.1:${httpPort}/ws`;
    const tv = await openWs(wsUrl);
    tv.sendJSON({ type: MSG.CREATE_ROOM, role: 'display' });
    const code = (await tv.waitFor((m) => m.type === MSG.WELCOME)).roomCode;

    const p1 = await openWs(wsUrl);
    p1.sendJSON({ type: MSG.JOIN_ROOM, role: 'controller', roomCode: code, name: 'Ava', avatar: { color: '#123456', skin: '#FFE3C8', hairStyle: 3 } });
    await p1.waitFor((m) => m.type === MSG.WELCOME);
    const joined = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.seats[0].isHuman);
    assert.equal(joined.room.seats[0].color, '#123456');
    assert.equal(joined.room.seats[0].hairStyle, 3);

    p1.sendJSON({ type: MSG.UPDATE_PROFILE, name: 'Ava\u0000\u0007 Lee', avatar: { color: 'notacolor', hair: '#abcdef', hairStyle: 99 } });
    const updated = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.seats[0].hair === '#abcdef');
    assert.equal(updated.room.seats[0].color, '#123456', 'invalid colour is ignored');
    assert.equal(updated.room.seats[0].hairStyle, 3, 'invalid hairStyle is ignored');
    assert.equal(updated.room.seats[0].name, 'Ava Lee');

    p1.sendJSON({ type: MSG.SELECT_SEAT, seat: 2 });
    const swapped = await tv.waitFor((m) => m.type === MSG.ROOM_STATE && m.room.seats[2].isHuman);
    assert.equal(swapped.room.seats[2].color, '#123456');
    assert.equal(swapped.room.seats[0].isHuman, false);

    [tv, p1].forEach((s) => s.close());
  });

  it('serves static assets compressed with ETag revalidation and long-lived fonts', async () => {
    const base = `http://127.0.0.1:${httpPort}`;
    const first = await fetch(`${base}/js/court-renderer.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-encoding'), 'gzip');
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const body = await first.text();
    assert.match(body, /export class CourtRenderer/);

    const revalidated = await fetch(`${base}/js/court-renderer.js`, { headers: { 'If-None-Match': etag } });
    assert.equal(revalidated.status, 304);

    const font = await fetch(`${base}/fonts/archivo.woff2`);
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    assert.match(font.headers.get('cache-control'), /max-age=\d+/);

    const missing = await fetch(`${base}/nope.js`);
    assert.equal(missing.status, 404);
  });
});

function fakeSocket(id) {
  const sent = [];
  return {
    id,
    sent,
    send(text) { sent.push(JSON.parse(text)); },
    sendJSON(obj) { sent.push(obj); },
    on() {}
  };
}

describe('Room lifecycle and seat guards (no network)', () => {
  const managers = [];
  after(() => managers.forEach((m) => m.closeAll()));

  function manager(options = {}) {
    const m = new RoomManager(options);
    managers.push(m);
    return m;
  }

  it('skips disconnected Quick Play players and resumes their deadline on reconnect', () => {
    const m = manager();
    const first = fakeSocket('first');
    const second = fakeSocket('second');
    m.quickPlay(first, { gameId: 'tennis' });
    const room = m.getRoom(first._roomCode);
    room.handleMessage(first, { type: MSG.SELECT_GAME, gameId: 'bowling' });
    assert.equal(room.gameId, 'tennis');
    room.removeClient(first);
    m.quickPlay(second, { gameId: 'tennis' });
    assert.notEqual(first._roomCode, second._roomCode);
    room.quickUntil = Date.now() - 1;
    room._tick();
    assert.equal(room.engine.phase, PHASE.LOBBY);
    room.addController(fakeSocket('reconnected'));
    room._tick();
    assert.equal(room.countdown.kind, 'start');
    assert.equal(room.quickUntil, 0);
  });

  it('drops a room nobody ever joined after the idle TTL', async () => {
    const m = manager({ emptyRoomTtlMs: 30 });
    const room = m.createRoom('IDLE');
    assert.equal(m.getRoom('IDLE'), room);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(m.getRoom('IDLE'), null);
  });

  it('keeps a joined room alive, and drops it once everyone has left', async () => {
    const m = manager({ emptyRoomTtlMs: 30 });
    const room = m.createRoom('BUSY');
    const tv = fakeSocket('tv');
    room.addDisplay(tv, {});
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(m.getRoom('BUSY'), room, 'a room with a display is not cleaned up');

    room.removeClient(tv);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(m.getRoom('BUSY'), null);
  });

  it('a rejected join does not cancel the idle cleanup', async () => {
    const m = manager({ emptyRoomTtlMs: 40 });
    const room = m.createRoom('FULL');
    const sockets = [0, 1, 2, 3].map((i) => fakeSocket(`c${i}`));
    sockets.forEach((s) => room.addController(s, {}));
    const extra = fakeSocket('extra');
    assert.equal(room.addController(extra, {}), false);
    sockets.forEach((s) => room.removeClient(s));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(m.getRoom('FULL'), null);
  });

  it('freezes play during countdowns and cancels them on return to lobby', () => {
    const room = manager({}).createRoom('TIME');
    const phone = fakeSocket('phone');
    room.addController(phone);
    room.handleMessage(phone, { type: MSG.START_MATCH });
    const clock = room.engine.clock;
    room._advance(2.5);
    room.handleMessage(phone, { type: MSG.MOVE, right: 1, forward: 0 });
    assert.equal(room.engine.players[0].movement, null);
    room.handleMessage(phone, { type: MSG.TOSS });
    assert.equal(room.engine.phase, PHASE.SERVE_READY);
    assert.equal(room.engine.clock, clock);
    assert.equal(room.countdown.remaining, 0.5);
    room._advance(0.5);
    room.handleMessage(phone, { type: MSG.MOVE, seat: 1, right: 1, forward: 0 });
    assert.ok(room.engine.players[0].movement);
    assert.equal(room.engine.players[1].movement, null);
    room.handleMessage(phone, { type: MSG.TOSS });
    assert.equal(room.engine.phase, PHASE.SERVE_TOSS);
    room.engine._awardPoint(0, 'Point', 'winner');
    for (let i = 0; i < 45; i++) room._advance(0.05);
    assert.equal(room.countdown.kind, 'serve');
    room.handleMessage(phone, { type: MSG.RETURN_LOBBY });
    assert.equal(room.countdown, null);
    room.selectGame(GAMES.BOWLING.id);
    room.handleMessage(phone, { type: MSG.START_MATCH });
    room.handleMessage(phone, { type: MSG.BOWL_THROW });
    assert.equal(room.engine.phase, BOWLING_PHASE.AIMING);
    room._advance(3);
    room.handleMessage(phone, { type: MSG.BOWL_THROW });
    assert.equal(room.engine.phase, BOWLING_PHASE.ROLLING);
    for (let i = 0; i < 150 && !room.countdown; i++) room._advance(0.05);
    assert.equal(room.countdown.kind, 'turn');
    assert.equal(room.countdown.result.seat, 0);
    assert.ok(room.countdown.remaining > room.countdown.duration);
  });

  it('rejects invalid seat selections and keeps seats unique', () => {
    const m = manager({ emptyRoomTtlMs: 60000 });
    const room = m.createRoom('SEAT');
    const a = fakeSocket('a');
    const b = fakeSocket('b');
    room.addController(a, {});
    room.addController(b, {});

    for (const bad of [-1, 4, 9, 1.5, '2', null, undefined, NaN, {}, [1]]) {
      room.selectSeat('a', bad);
    }
    assert.equal(room.controllers.get('a').seat, 0);

    room.selectSeat('a', 1);
    assert.equal(room.controllers.get('a').seat, 0, 'occupied seat is refused');
    room.selectSeat('a', 3);
    assert.equal(room.controllers.get('a').seat, 3);
    assert.equal(room.engine.players[0].isHuman, false);
    assert.equal(room.engine.players[3].isHuman, true);

    room.selectSeat('ghost', 2);
    room.handleMessage(a, null);
    room.handleMessage(a, 'text');
    room.handleMessage(a, { type: 5 });
    room.handleMessage(a, { type: MSG.UPDATE_CONFIG, config: null });
    room.handleMessage(a, { type: MSG.SELECT_GAME, gameId: ['bowling'] });
    assert.equal(room.gameId, GAMES.TENNIS.id);
  });

  it('joins a live bowling match only into seats that match is already using', () => {
    const m = manager({ emptyRoomTtlMs: 60000 });
    const room = m.createRoom('BOWL');
    const a = fakeSocket('a');
    const b = fakeSocket('b');
    room.addController(a, {});
    room.addController(b, {});
    room.selectGame(GAMES.BOWLING.id);
    room.engine.startMatch();

    const c = fakeSocket('c');
    assert.equal(room.addController(c, { preferredSeat: 3 }), false, 'seat outside the live roster is refused');
    assert.match(c.sent.at(-1).message, /in progress/i);
    assert.deepEqual(room.engine.turnOrder, [0, 1]);

    room.removeClient(b);
    const d = fakeSocket('d');
    assert.equal(room.addController(d, { preferredSeat: 3 }), true);
    assert.equal(room.controllers.get('d').seat, 1, 'falls back to the CPU-played seat, never an inactive one');
    assert.equal(room.engine.players[1].active, true);
    assert.deepEqual(room.engine.turnOrder, [0, 1]);
  });

  it('does not let a mid-match config or singles/doubles switch change a live tennis match', () => {
    const m = manager({ emptyRoomTtlMs: 60000 });
    const room = m.createRoom('TENS');
    room.addController(fakeSocket('a'), {});
    room.addController(fakeSocket('b'), {});
    room.engine.startMatch();
    room.updateConfig({ mode: MATCH_MODES.DOUBLES });
    assert.equal(room.engine.mode, MATCH_MODES.SINGLES);
    assert.equal(room.addController(fakeSocket('c'), {}), false);
    assert.equal(room.engine.mode, MATCH_MODES.SINGLES);
  });

  it('applies other lobby settings even when a seat 3/4 human blocks the singles switch', () => {
    const m = manager({ emptyRoomTtlMs: 60000 });
    const room = m.createRoom('CFG');
    for (const id of ['a', 'b', 'c']) room.addController(fakeSocket(id), {});
    assert.equal(room.engine.mode, MATCH_MODES.DOUBLES);
    room.updateConfig({ mode: MATCH_MODES.SINGLES, difficulty: 'champion' });
    assert.equal(room.engine.mode, MATCH_MODES.DOUBLES);
    assert.equal(room.engine.difficulty, 'champion');
  });
});

describe('WebSocketClient socket errors', () => {
  it('closes the client instead of throwing when a socket error has no listener', () => {
    const socket = new net.Socket();
    const client = new WebSocketClient(socket, {});
    let closed = false;
    client.on('close', () => { closed = true; });
    assert.doesNotThrow(() => socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })));
    assert.equal(client.readyState, 3);
    assert.ok(closed);
    socket.destroy();
  });
});
