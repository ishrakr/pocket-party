// WebRTC game channel. The WebSocket handles negotiation, recovery and
// receivers that have no RTCPeerConnection implementation.
import { MSG } from '../../shared/protocol.js';

export class GameSocket {
  constructor(url = null) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.url = url || `${proto}//${window.location.host}/ws`;
    this.ws = null;
    this.connected = false;
    this.rttMs = 0;
    this._listeners = new Map();
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._shouldReconnect = true;
    this.mode = 'offline';
  }

  on(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
    return () => this._listeners.get(type)?.delete(fn);
  }

  _emit(type, payload) {
    const set = this._listeners.get(type);
    if (!set) return;
    for (const fn of set) fn(payload);
  }

  connect() {
    this._shouldReconnect = true;
    this._open();
  }

  _open() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const ws = new WebSocket(this.url);
    this.ws = ws;

    this.mode = 'negotiating';
    this.pendingJoin = null;
    ws.addEventListener('open', () => {
      if (!window.RTCPeerConnection) return this._ready('socket');
      ws.send(JSON.stringify({ type: MSG.RTC_REQUEST }));
      this._timeout = setTimeout(() => this._fallback(), 6000);
    });

    ws.addEventListener('message', (evt) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      if (msg.type === MSG.RTC_OFFER && this.mode === 'negotiating') {
        this._answer(msg).catch(() => { if (this.ws === ws) this._fallback(); });
      } else if (msg.type === MSG.RTC_FALLBACK) {
        // The request or its welcome can be in flight when UDP fails. The
        // server repeats the welcome only if it already assigned a seat.
        if (this.pendingJoin && !msg.joined) ws.send(this.pendingJoin);
        this.pendingJoin = null;
        if (this.mode !== 'socket') this._ready('socket');
      } else if (this.mode === 'socket') this._receive(msg);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.mode = 'offline';
      document.body.dataset.transport = this.mode;
      this._disposePeer();
      clearInterval(this._pingTimer);
      this._emit('close');
      if (this._shouldReconnect) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = setTimeout(() => this._open(), 1400);
      }
    });

    ws.addEventListener('error', () => {
      // Close event handles reconnect
    });
  }

  async _answer({ sdp, stun }) {
    const peer = this.peer = new RTCPeerConnection({ iceServers: stun ? [{ urls: stun }] : [] });
    peer.onconnectionstatechange = () => {
      if (peer === this.peer && peer.connectionState === 'failed') this._fallback();
    };
    peer.ondatachannel = ({ channel }) => {
      if (peer !== this.peer || channel.label !== 'pocketparty') return channel.close();
      this.channel = channel;
      channel.onmessage = ({ data }) => {
        if (this.channel === channel) this._receive(JSON.parse(data));
      };
      channel.onclose = channel.onerror = () => { if (this.channel === channel) this._fallback(); };
      channel.onopen = () => { if (this.channel === channel) this._ready('rtc'); };
      if (channel.readyState === 'open') channel.onopen();
    };
    await peer.setRemoteDescription({ type: 'offer', sdp });
    await peer.setLocalDescription(await peer.createAnswer());
    if (stun && peer.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        peer.onicecandidate = ({ candidate }) => {
          if (!candidate || candidate.type === 'srflx') {
            clearTimeout(timer);
            resolve();
          }
        };
      });
    }
    if (peer === this.peer) this.ws.send(JSON.stringify({ type: MSG.RTC_ANSWER, sdp: peer.localDescription.sdp }));
  }

  _disposePeer() {
    clearTimeout(this._timeout);
    const peer = this.peer;
    this.channel = this.peer = null;
    peer?.close();
  }

  _fallback() {
    if (this.ws.readyState !== WebSocket.OPEN || this.mode === 'socket') return;
    this.ws.send(JSON.stringify({ type: MSG.RTC_FALLBACK }));
    this._ready('socket');
  }

  _ready(mode) {
    clearTimeout(this._timeout);
    if (mode === 'socket') this._disposePeer();
    this.mode = mode;
    document.body.dataset.transport = mode;
    this._emit('transport', mode);
    if (this.connected) return;
    this.connected = true;
    this._emit('open');
    this.lastReceived = performance.now();
    this._pingTimer = setInterval(() => {
      const now = performance.now();
      if (this.mode === 'rtc' && now - this.lastReceived > 5000) this._fallback();
      this.send({ type: MSG.PING, t: now });
    }, 3000);
  }

  _receive(msg) {
    this.lastReceived = performance.now();
    if (msg.type === MSG.WELCOME || msg.type === MSG.ERROR) this.pendingJoin = null;
    if (msg.type === MSG.PONG && typeof msg.t === 'number') {
      this.rttMs = Math.round(this.lastReceived - msg.t);
      this._emit('rtt', this.rttMs);
      return;
    }
    this._emit('message', msg);
    if (msg.type) this._emit(msg.type, msg);
  }

  send(obj) {
    // Never replay stale gestures after reconnecting. The open handler rejoins.
    if (!this.connected || this.ws.readyState !== WebSocket.OPEN) return;
    const data = JSON.stringify(obj);
    if (this.mode === 'rtc') {
      try {
        if (obj.type === MSG.POSE && this.channel.bufferedAmount > 8192) return;
        if (this.channel.readyState === 'open') {
          this.channel.send(data);
          if ([MSG.CREATE_ROOM, MSG.JOIN_ROOM, MSG.QUICK_PLAY].includes(obj.type)) this.pendingJoin = data;
          return;
        }
      } catch { /* switch transports before retrying this input */ }
      this._fallback();
    }
    this.ws.send(data);
  }

  close() {
    this._shouldReconnect = false;
    clearTimeout(this._reconnectTimer);
    clearInterval(this._pingTimer);
    this.ws?.close();
  }
}
