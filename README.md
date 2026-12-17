# 🎾 PocketParty

Play motion-controlled tennis and bowling on phones, browsers and TVs. The server runs one simulation per room; players and displays exchange inputs, scores and live game snapshots over WebRTC data channels.

- **Quick Play:** choose Tennis or Bowling to match with the next person looking for the same sport. After 15 seconds, a computer opponent joins instead. Choose **Play the computer now** to skip the search.
- **Private room:** create a room on a phone or open `/tv` on a big screen. Send **Copy invite**, share the four-character code, or scan the TV’s QR code. Up to four people can play. Rooms are unlisted; anyone with the code can join. An empty room expires after 90 seconds.
- **Join by code:** enter the code on the home page. A missing or expired code shows an error instead of creating a different room.

---

## ✨ Features

- **Real Web Casting + Phone-as-Controller Flow**
  - **Google Cast Web Sender & Custom Web Receiver (`/receiver.html`)**: The sender passes the room code via `urn:x-cast:com.pocketparty.tennis`. The TV joins the game directly and confirms the room to the phone.
  - **W3C Presentation API (`PresentationRequest`)**: Open `/tv.html` on compatible secondary displays. Device availability depends on the browser and receiver.
  - **AirPlay:** In Safari, try **Cast → AirPlay** for a live canvas feed. Some Apple devices cannot send a MediaStream through the video picker. For those, use **Cast → Screen Mirroring**, select the Apple TV in Control Center → Screen Mirroring, then rotate to landscape. Tap, swipe or use motion on the full-screen court. The same view works with Chrome’s Cast tab feature.
  - **Universal TV Screen + Scannable QR Code**: Open `/tv` on any Smart TV browser, Apple TV Mirroring, or HDMI laptop — a crisp QR Code & 4-character Room Code let up to 4 phones join in seconds.
- **Arcade Motion Tennis Gameplay & Physics**
  - **60 Hz Authoritative 3D Physics Engine**: Gravity, air drag, **Magnus spin physics** (heavy topspin dips & kicks forward; backspin slice floats & skids low), net-cord deflections, serve **Let** replays, line calls, **Fault / Double Fault**, **Deuce / Advantage**, and realistic ball bounce decals.
  - **Assisted movement**: Drag **Move** with your left thumb to run. Push farther to speed up, and release to let your player cover the next shot automatically. Tap **A**, swipe the court or swing your phone with the other hand. Before tossing, the server can move along their half of the baseline.
  - **Follow camera**: Your side is always nearest in your own view. The camera rises as you approach the net and widens on runs to the sidelines. A yellow landing marker helps you judge depth.
  - **Full Motion Racket IMU Detection (`DeviceMotionEvent` & `DeviceOrientationEvent`)**:
    - Flick phone **UP** to toss your serve, then swing at the **Golden Sweet-Spot Apex** for a **120+ MPH Rocket Serve!**
    - The gold ring cues the swing slightly before contact. Aim left or right to place the ball; timing also affects direction. An early swing can be buffered, but a serve still has to bounce before the return.
    - Forehand vs Backhand detection, upward scoop **Lob**, downward **Power Smash**, wrist-twist **Topspin / Slice**, **Calibration**, and **Haptic Rumble (`navigator.vibrate`)** on hits & smashes.
    - Live 20 Hz phone orientation streams straight to your character's 3D racket on the TV!
  - **Desktop / Touch Swipe & Keyboard Support**: Built-in interactive swipe racket pad + keyboard controls (`Space`, `W/A/S/D`, `Shift`) + an instant **Split-Screen Demo (`/demo.html`)** so you can play or test multiplayer on any device.
- **1–4 Player Multiplayer**
  - **1v1 Singles** (1 Player vs CPU, or 2 Phones head-to-head)
  - **2v2 Doubles** (Co-op 2 Phones vs 2 CPUs, 3 Phones + 1 CPU, or full 4-Phone party match!)
  - Selectable Match Formats (**1 Game (Quick Match)**, **Best of 3**, **Best of 5**) and CPU skill tiers (**Rookie**, **Pro**, **Champion**).
  - CPU players use original names (Juno, Bram, Odie, Wren) with an optional rank suffix such as `Juno (Champ)`.
- **Party Bowling** (shared, turn-based)
  - One lane and one TV view for everybody: 1–4 bowlers take turns in seat order, with a CPU rival filling in when fewer than two phones are playing.
  - Pick **3, 5 or 10 frames**. Strikes, spares and the final-frame bonus rolls are scored the real way.
  - **Aim guide**: the dotted line on the lane shows exactly where your ball will go. It starts **straight at the pocket**; slide the lane position, then choose **Hook left / Straight / Hook right**. A hook skids straight through the oil and curves in the dry back half of the lane, so start wide and let it come back. The guide uses the same physics as the server, so it matches the real shot.
  - **Locked lineup**: once a match starts, the bowling order is fixed. If a phone drops, a CPU bowls that seat until the end of the match, and the same phone (or the next one to join) takes the seat back as soon as it reconnects. **Rematch** and **Back to lobby** rebuild the lineup from whoever is connected.
- **Live singles stays singles**: a third phone that tries to join a running singles tennis match, or a bowling match with no free seat, is told to wait for the next game instead of silently becoming a spectator or switching the match to doubles.
- **Networking:** Node.js 22+ with `werift` for WebRTC and a built-in WebSocket signaling server. No camera or microphone permissions are needed.

---

## 🚀 Quick Start

### 1. Run Locally (HTTP — Instant Desktop / Split-Screen Play)
```bash
npm ci --ignore-scripts
npm start
```
Open `http://localhost:3000` in your browser!
- Click **Try it here** to play immediately on one computer.
- Or open `http://localhost:3000/tv` on your big screen and connect phones via `http://<your-lan-ip>:3000/play?room=XXXX`.

### 2. Run with HTTPS over LAN Wi-Fi (Recommended for Real iPhone / Android Motion Sensors!)
Mobile Safari (iOS) and Chrome (Android) require **HTTPS** before allowing `DeviceMotionEvent` and `DeviceOrientationEvent` on non-localhost addresses. PocketParty automatically generates a LAN-IP TLS certificate via `openssl`:
```bash
npm run start:https
```
The server prints your exact LAN HTTPS URL (e.g. `https://192.168.1.42:3443`).
1. Open that HTTPS URL on your phone (accept the local self-signed dev certificate once).
2. Choose **Google Cast** or **AirPlay** under **Private room**, then tap the corresponding option on the phone to open the device picker.
3. Hold your phone still in your playing position, tap **Turn on motion** and allow sensor access. The phone button toggles motion during play. Tap the target to recenter; adjust **Swing sensitivity** in Settings for smaller or firmer strokes.
4. Friends scan the **QR Code** on the TV to join as Player 2, 3, or 4!

### 3. Optional: Native Google Cast Custom Web Receiver App ID
The TV browser and screen mirroring need no app registration. For native Chromecast app launching via the Google Cast SDK:
1. Host this server at a public HTTPS URL (or register your local testing Chromecast device in the [Google Cast SDK Developer Console](https://cast.google.com/publish/)).
2. Register a Custom Web Receiver pointing to `https://<your-domain>/receiver.html`.
3. Pass your Cast App ID via environment variable or enter it on the home page under **Casting and network setup**:
   ```bash
   CAST_APP_ID=YOUR_APP_ID npm run start:https
   ```

---

## ☁️ Deployment

Run one Node.js 22+ instance per matchmaking pool. Rooms are in memory. Forward `/ws` upgrades and HTTP requests to the same instance. Health checks: `/health` and `/healthz`.

**WebRTC connectivity:** Direct mode uses ICE-lite and requires a reachable server UDP address. For a LAN or a server with its own public IP, use host networking and optionally constrain the UDP ports with `RTC_PORT_RANGE`. Publishing only the HTTP port or routing HTTPS through a proxy does not expose UDP. Behind NAT, in a bridged container or on an HTTP-only platform, set the TURN variables below to use a relay. Use a TURN server with UDP enabled, authenticated allocations and private destinations blocked on public deployments. The browser must be able to reach its STUN service. Keep credentials server-side. If WebRTC is unavailable or fails, the same participant switches to WebSocket transport; the phone latency indicator shows `WebRTC` or `WS`.

### Environment Variables
Copy `.env.example` if needed:
- `PORT` — HTTP server port (default `3000`, automatically set by Render/Railway/Fly/Heroku).
- `PUBLIC_URL` — Optional canonical public HTTPS URL (e.g. `https://pocketparty.example.com`) used for QR codes and phone join links when behind a proxy.
- `CAST_APP_ID` — Optional Google Cast Custom Web Receiver App ID.
- `RTC_PORT_RANGE` — optional UDP range, e.g. `45000-45100`.
- `RTC_TURN_URL`, `RTC_TURN_USERNAME`, `RTC_TURN_CREDENTIAL` — relay URL (e.g. `turn:relay.example.com:3478`) and credentials. Set `RTC_STUN_URL` if the relay’s STUN service uses a different endpoint.
- `HTTPS` — Set to `true` only when running standalone LAN HTTPS without a reverse proxy (cloud platforms terminate TLS at their edge).
- `HTTPS_PORT` — Standalone LAN HTTPS port (default `3443`).

### Deploy to Render
Includes [`render.yaml`](render.yaml) Blueprint configuration:
1. Connect `https://github.com/ishrakr/pocket-party` in the Render Dashboard as a **Blueprint** or **Web Service**.
2. Render runs `npm start` and checks `/health`.
3. HTTPS and `wss://` WebSockets work automatically out of the box for iOS/Android motion sensors!

### Deploy to Railway / Fly.io / Heroku
- Includes [`Procfile`](Procfile) (`web: node server/index.js`) and [`Dockerfile`](Dockerfile).
- Set `PORT` (handled automatically by the platform) and optionally `PUBLIC_URL`.

### Run with Docker
```bash
docker build -t pocket-party .
docker run -p 3000:3000 -e PUBLIC_URL=https://your-domain.example pocket-party
```

---

## 📺 Screens, split screen and player views

- **Auto split-screen tennis**: `/tv?room=CODE` shows one view per player automatically (two views for singles, four for doubles). The layout button on the TV bar toggles between split and one shared view. Bowling always uses one shared lane view.
- **Pin a TV to one player**: add `&pov=` with a **one-based** player number: `/tv?room=CODE&pov=2` shows Player 2's screen (`pov=1` is Player 1, up to `pov=4`). Use it to give each person their own screen, for example one browser tab or Cast device per player. Player numbers match the seat order on the lobby screen (seat 1 = `pov=1`). An out-of-range value falls back to the automatic layout.
- **Phone live view**: while you play, the phone's racket pad can show a live mini view of your player. Turn it off under **Settings → Show live view on the pad** if your phone is slow or you only want the TV.
- **Avatars**: on the join screen, dress your character (colour, skin, hair, hair style) or tap the dice for a random look. Your avatar follows you across games and seat swaps and shows on the TV lineup, the court, the lane and the results card. CPU players keep their default look.

---

## 🧑‍🤝‍🧑 Two-player demo on one computer

Open `http://localhost:3000/demo` (**Try it here** on the home page) to play both phones on one keyboard. The page shows the TV in the middle and a phone for each player:

| | Player 1 | Player 2 |
|---|---|---|
| Move and aim | `W` `A` `S` `D` | Arrow keys |
| Swing, toss or bowl | `Space` | `Enter` |
| Power shot | Left `Shift` | Right `Shift` |

Keys work anywhere on the page, even if a phone frame has focus. Click a phone to type that player's name. In bowling, `A`/`D` (or `←`/`→`) slide your lane position on your turn, and the on-phone buttons choose the hook.

---

## 🎮 Controls Reference

| Action | Phone Motion Controller (IMU) | Touch Swipe Pad | Desktop Keyboard |
|---|---|---|---|
| **Move** | Left thumb on Move | Drag Move, release for assist | Hold `WASD` or arrow keys |
| **Serve Toss** | Flick phone upward | Tap or swipe up | `Space` |
| **Power / Rocket Serve** | Swing forward at Golden Apex | Swipe fast at Golden Apex | `Shift + Space` |
| **Forehand / Backhand** | Natural forehand/backhand swing | Swipe toward your target | `Space` (+ `A`/`D` aim) |
| **Topspin / Slice** | Roll wrist forward / under | Swipe up-forward / down-across (or tap modifier) | `Space` / `S + Space` |
| **High Lob** | Upward scoop swing | Slow, long swipe straight up (or tap Lob) | `W + Space` |
| **Overhead Smash** | Fast downward chop on high ball | Fast downward swipe | `Shift + Space` |
| **Bowl** | Swing forward | Tap, or swipe up to throw with power | `Space` / `Enter` (`Shift` for a harder throw) |
| **Aim on the lane** | Tilt gently to steer, target to recenter | Drag sideways, use the slider or `‹ ›` | `A` / `D` or `←` / `→` |
| **Hook** | Hook left / Straight / Hook right buttons | Same | Phone buttons |

---

## 🧪 Running Tests
```bash
npm test
```
