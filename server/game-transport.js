import { EventEmitter } from 'node:events';
import { isIP } from 'node:net';
import { RTCPeerConnection } from 'werift';
import { MSG } from '../shared/protocol.js';

// The server gathers candidates; browsers initiate ICE connectivity checks.
// TURN credentials, if configured, never leave the server.
export function rtcConfig(env = process.env) {
  const iceServers = env.RTC_TURN_URL ? [{
    urls: env.RTC_TURN_URL,
    username: env.RTC_TURN_USERNAME,
    credential: env.RTC_TURN_CREDENTIAL
  }] : [];
  const config = { iceServers, iceLite: !iceServers.length, iceUseDefaultStunServer: false };
  if (iceServers.length) {
    config.iceTransportPolicy = 'relay';
    config.iceTurnConnectTimeout = 3500;
  }
  if (env.RTC_PORT_RANGE) {
    const [min, max] = env.RTC_PORT_RANGE.split('-').map(Number);
    if (!/^\d+-\d+$/.test(env.RTC_PORT_RANGE) || min < 1024 || max > 65535 || min >= max) {
      throw new Error('RTC_PORT_RANGE must be a UDP port range, e.g. 45000-45100');
    }
    config.icePortRange = [min, max];
  }
  // A TURN allocation needs the browser's mapped address to grant permission.
  const stun = env.RTC_STUN_URL || env.RTC_TURN_URL?.split('?')[0].replace(/^turns?:/, 'stun:');
  return { config, stun };
}

// A signaling connection owns exactly one game participant, including when
// a device cannot use WebRTC or loses its UDP path during a match.
export class GameTransport extends EventEmitter {
  constructor(socket, { config, stun }) {
    super();
    this.id = socket.id;
    this.socket = socket;
    this.config = config;
    this.stun = stun;
    this.mode = 'initial';
    socket.on('message', (raw) => this._signal(raw));
    socket.on('close', () => {
      this.mode = 'closed';
      this._dispose();
      this.emit('close');
    });
  }

  _signal(raw) {
    if (this.mode === 'closed' || typeof raw !== 'string' || raw.length > 32768) return;
    if (this.mode === 'socket') return this.emit('message', raw);
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (this.mode === 'initial') {
      if (msg?.type !== MSG.RTC_REQUEST) {
        this.mode = 'socket';
        this.emit('message', raw);
        return;
      }
      this.mode = 'negotiating';
      this.timer = setTimeout(() => this._fallback(), 8000);
      this._offer().catch(() => this._fallback());
    } else if (msg?.type === MSG.RTC_ANSWER && this.mode === 'negotiating' && this.offered) {
      this.offered = false;
      if (typeof msg.sdp !== 'string' || !msg.sdp.startsWith('v=0')) return this._fallback();
      // Direct ICE-lite learns peer addresses from inbound checks. With TURN,
      // accept only numerical UDP mappings, never client-provided DNS names.
      const sdp = msg.sdp.split(/\r?\n/).filter((line) => {
        if (!line.startsWith('a=candidate:')) return line !== 'a=end-of-candidates';
        if (this.config.iceLite) return false;
        const [, component, protocol, , host, port, , type] = line.split(' ');
        return component === '1' && protocol?.toLowerCase() === 'udp' && type === 'srflx' &&
          isIP(host) && Number(port) >= 1024 && Number(port) <= 65535;
      }).join('\r\n');
      this.peer.setRemoteDescription({ type: 'answer', sdp }).catch(() => this._fallback());
    } else if (msg?.type === MSG.RTC_FALLBACK) {
      this._fallback();
    }
  }

  async _offer() {
    const peer = this.peer = new RTCPeerConnection(this.config);
    const channel = this.channel = peer.createDataChannel('pocketparty', { ordered: true });
    channel.onopen = () => {
      if (this.mode !== 'negotiating') return;
      clearTimeout(this.timer);
      this.mode = 'rtc';
    };
    channel.onmessage = ({ data }) => {
      if (this.mode === 'rtc' && typeof data === 'string' && data.length <= 16384) this.emit('message', data);
    };
    channel.onclose = channel.onerror = () => this._fallback();
    peer.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed') this._fallback();
    });
    await peer.setLocalDescription(await peer.createOffer());
    if (this.mode !== 'negotiating') return;
    this.offered = true;
    this.socket.sendJSON({ type: MSG.RTC_OFFER, sdp: peer.localDescription.sdp, stun: this.stun });
  }

  _dispose() {
    clearTimeout(this.timer);
    this.peer?.close().catch(() => {});
    this.peer = null;
    this.channel = null;
  }

  _fallback() {
    if (this.mode === 'closed' || this.mode === 'socket') return;
    this.mode = 'socket';
    this._dispose();
    this.socket.sendJSON({ type: MSG.RTC_FALLBACK, joined: Boolean(this._roomCode) });
    this.emit('resync');
  }

  send(text, replaceable = false) {
    if (this.mode === 'rtc') {
      if (replaceable && this.channel.bufferedAmount > 65536) return;
      try {
        if (this.channel.readyState === 'open') return this.channel.send(text);
      } catch { /* resync over signaling below */ }
      this._fallback();
    }
    if (this.mode === 'socket') {
      if (replaceable && this.socket.socket.writableLength > 65536) return;
      this.socket.send(text);
    }
  }

  sendJSON(msg) {
    this.send(JSON.stringify(msg));
  }
}
