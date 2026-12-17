// Landing page: creates rooms, routes players, and shows casting/network setup.
import { CastBridge } from '/js/cast-bridge.js';
import { miiSVG } from '/js/mii.js';
import { MII_COLORS, SKIN_TONES, HAIR_COLORS, HAIR_STYLES } from '/shared/protocol.js';

const joinForm = document.getElementById('join-form');
const inputRoomCode = document.getElementById('input-room-code');
const joinError = document.getElementById('join-error');
const capList = document.getElementById('cap-list');
const lanHint = document.getElementById('lan-hint');
const tvUrlInline = document.getElementById('tv-url-inline');
const inputCastAppId = document.getElementById('input-cast-appid');
const btnSaveAppId = document.getElementById('btn-save-appid');
const appIdStatus = document.getElementById('appid-status');
const heroMiis = document.getElementById('hero-miis');

const bridge = new CastBridge();

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderCapabilities() {
  const c = bridge.capabilities;
  const items = [
    { label: 'Chrome casting', ready: c.presentation },
    { label: 'Chromecast app', ready: c.googleCast },
    { label: 'AirPlay', ready: c.airplay },
    { label: 'Remote playback', ready: c.remotePlayback },
    { label: 'Motion sensors', ready: 'DeviceMotionEvent' in window }
  ];
  capList.innerHTML = items
    .map((it) => `<li class="${it.ready ? 'ready' : ''}"><span class="dot"></span>${it.label}<span class="sr-only">${it.ready ? ' available' : ' not available'}</span></li>`)
    .join('');
}

fetch('/api/config')
  .then((r) => r.json())
  .then((cfg) => {
    bridge.castAppId ||= cfg.castAppId;
    bridge.initGoogleCast().then(renderCapabilities);
    inputCastAppId.value = bridge.castAppId || cfg.castAppId || '';

    const base = cfg.joinBaseUrl || window.location.origin;
    tvUrlInline.textContent = `${base.replace(/^https?:\/\//, '')}/tv`;

    if (cfg.isPublicDeployment) {
      lanHint.innerHTML = `<span class="url">${escapeHtml(base)}</span>`;
    } else {
      const proto = cfg.httpsEnabled ? 'https' : 'http';
      const p = cfg.httpsEnabled ? cfg.httpsPort : cfg.httpPort;
      const urls = cfg.lanIPs?.length ? cfg.lanIPs.map((ip) => `${proto}://${ip}:${p}`) : [window.location.origin];
      const secure = cfg.httpsEnabled || window.location.protocol === 'https:';
      lanHint.innerHTML = urls.map((u) => `<span class="url">${escapeHtml(u)}</span>`).join('<br>') +
        (secure ? '' : '<br>Phones need HTTPS for motion sensors on Wi-Fi. Start the server with <span class="url">npm run start:https</span>.');
    }
    renderCapabilities();
  })
  .catch(() => renderCapabilities());

renderCapabilities();

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function renderHeroMiis() {
  if (!heroMiis) return;
  const colors = [...MII_COLORS].sort(() => Math.random() - 0.5);
  const props = ['g-tennis', 'g-bowling', 'g-tennis', 'g-bowling', 'g-tennis'];
  heroMiis.innerHTML = props.map((prop, i) => {
    const mii = miiSVG({
      color: colors[i],
      skin: pick(SKIN_TONES),
      hair: pick(HAIR_COLORS),
      hairStyle: Math.floor(Math.random() * HAIR_STYLES),
      mood: i === 2 ? 'happy' : pick(['happy', 'neutral'])
    });
    return `<div class="hero-mii" style="--i:${i}"><div class="hero-mii-body">${mii}</div><svg class="hero-prop"><use href="/icons.svg#${prop}"/></svg></div>`;
  }).join('');
}

renderHeroMiis();

inputRoomCode.addEventListener('input', () => {
  const cleaned = inputRoomCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned !== inputRoomCode.value) inputRoomCode.value = cleaned;
  joinError.classList.add('hidden');
});

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = inputRoomCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 4) {
    joinError.textContent = 'Room codes have four characters. Check the code on the TV.';
    joinError.classList.remove('hidden');
    return;
  }
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
    if (res.status === 404) {
      joinError.textContent = `No room ${code} is open. Check the code on the TV.`;
      joinError.classList.remove('hidden');
      return;
    }
  } catch { /* offline check failed: try joining anyway */ }
  window.location.href = `/controller.html?room=${encodeURIComponent(code)}`;
});

btnSaveAppId.addEventListener('click', async () => {
  const id = inputCastAppId.value.trim();
  bridge.setCastAppId(id);
  await bridge.initGoogleCast();
  renderCapabilities();
  appIdStatus.textContent = id ? `Saved app ID ${id}. The Cast SDK will use it on this device.` : 'App ID cleared.';
});
