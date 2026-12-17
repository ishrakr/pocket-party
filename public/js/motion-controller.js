// Phone IMU Motion Racket Controller + Calibration + Haptics + Touch/Keyboard Fallback.
// Pure swing classifier is exported so it can be deterministically unit-tested in Node.js!
import { clamp } from '../../shared/protocol.js';

export class SwingDetector {
  constructor(options = {}) {
    this.handedness = options.handedness || 'right';
    this.sensitivity = options.sensitivity ?? 1.0; // 0.6 (firm) .. 1.4 (light)
    this.cooldownMs = options.cooldownMs ?? 230;
    this.peakWindowMs = options.peakWindowMs ?? 38;
    this.reset();
  }

  reset() {
    this.lastTriggerAt = -Infinity;
    this.lastSampleAt = -Infinity;
    this.energy = 0;
    this.gravity = null;
    this.armed = true;
    this.quietSince = null;
    this._activePeak = null;
  }

  setHandedness(hand) {
    this.handedness = hand === 'left' ? 'left' : 'right';
  }

  setSensitivity(s) {
    this.sensitivity = clamp(Number(s) || 1.0, 0.55, 1.5);
  }

  /**
   * Process one IMU sample `{ t, ax, ay, az, hasLinear, gx, gy, gz, isServeReady }`.
   * - ax, ay, az: acceleration in m/s^2 (phone frame: +x right, +y top of phone, +z out of screen)
   * - gx, gy, gz: rotationRate in deg/s (alpha/z-yaw, beta/x-pitch, gamma/y-roll)
   * Returns a swing object `{ kind: 'toss'|'swing', power, spin, aim, elevation, side, peakMag }` or null.
   */
  processSample(sample) {
    const t = sample.t ?? 0;
    const elapsed = t - this.lastSampleAt;
    if (elapsed > 220 || elapsed < 0) this.reset();
    this.lastSampleAt = t;
    let ax = sample.ax || 0;
    let ay = sample.ay || 0;
    let az = sample.az || 0;

    // If device only gives accelerationIncludingGravity, subtract low-pass gravity estimate
    if (!sample.hasLinear) {
      // Start at the actual grip, including upright and left-handed holds.
      this.gravity ??= { x: ax, y: ay, z: az };
      const alpha = Math.exp(-Math.max(0, elapsed) / 130);
      this.gravity.x = alpha * this.gravity.x + (1 - alpha) * ax;
      this.gravity.y = alpha * this.gravity.y + (1 - alpha) * ay;
      this.gravity.z = alpha * this.gravity.z + (1 - alpha) * az;
      ax -= this.gravity.x;
      ay -= this.gravity.y;
      az -= this.gravity.z;
    }

    const gx = sample.gx || 0; // Pitch rate (beta) deg/s
    const gy = sample.gy || 0; // Roll rate (gamma) deg/s
    const gz = sample.gz || 0; // Yaw rate (alpha) deg/s

    const linMag = Math.hypot(ax, ay, az);
    const rotMag = Math.hypot(gx, gy, gz);
    // Combined swing energy (handles both fast wrist flicks and full-arm swings!)
    const energy = linMag + rotMag * 0.032;
    const triggerThreshold = 10.5 / this.sensitivity;
    const tossThreshold = 7.6 / this.sensitivity;
    this.energy = clamp(energy * this.sensitivity / 29, 0, 1);

    // A long follow-through is one stroke. Require quiet samples before
    // arming again, including when a countdown ends mid-gesture.
    if (sample.blocked || (this._activePeak && this._activePeak.mode !== sample.mode)) {
      this._activePeak = null;
      if (energy >= triggerThreshold * 0.52) this.armed = false;
    }
    if (!this.armed) {
      if (energy < triggerThreshold * 0.52) this.quietSince ??= t;
      else this.quietSince = null;
      if (this.quietSince === null || t - this.quietSince < 65) return null;
      this.armed = true;
    }
    if (sample.blocked || t - this.lastTriggerAt < this.cooldownMs) {
      return null;
    }

    // Serve Toss Detection: quick upward flick while waiting to serve
    if (sample.isServeReady && !this._activePeak) {
      const upwardLift = ay + Math.max(0, az) * 0.45;
      if (upwardLift > tossThreshold && linMag > tossThreshold * 0.95) {
        this.lastTriggerAt = t;
        this.armed = false;
        this.quietSince = null;
        return {
          kind: 'toss',
          power: clamp(upwardLift / 18, 0.4, 1.0),
          peakMag: upwardLift
        };
      }
      return null;
    }

    // Tilting sideways to line up a bowl must not release it. The forward
    // arc can register on either y or z depending on how the phone is held.
    const forward = Math.hypot(ay, az) + Math.abs(gx) * 0.032;
    if (!this._activePeak) {
      if (sample.mode === 'bowl' && (forward < triggerThreshold * 0.8 || forward < Math.abs(ax))) return null;
      if (energy >= triggerThreshold) {
        this._activePeak = {
          startT: t,
          mode: sample.mode,
          bestEnergy: energy,
          ax, ay, gx, gy, gz
        };
      }
      return null;
    }

    // Track the strongest sample before the follow-through reverses direction.
    if (energy > this._activePeak.bestEnergy) {
      this._activePeak.bestEnergy = energy;
      this._activePeak.ax = ax;
      this._activePeak.ay = ay;
      this._activePeak.gx = gx;
      this._activePeak.gy = gy;
      this._activePeak.gz = gz;
    }

    if (t - this._activePeak.startT < this.peakWindowMs) {
      return null;
    }

    // Finalize swing classification from captured peak!
    const pk = this._activePeak;
    this._activePeak = null;
    this.lastTriggerAt = t;
    this.armed = false;
    this.quietSince = null;

    const power = clamp(0.43 + (pk.bestEnergy * this.sensitivity - 10.5) / 33, 0.42, 1);

    // Forehand vs Backhand from lateral swing impulse + yaw rotation & handedness
    const lateralSignal = pk.ax + pk.gz * 0.025;
    const rightHandForehand = lateralSignal <= 0; // Right-hander swinging right->left yields -ax / -gz
    const side = this.handedness === 'right'
      ? (rightHandForehand ? 'forehand' : 'backhand')
      : (rightHandForehand ? 'backhand' : 'forehand');

    // Elevation: Upward scoop = Lob, Sharp downward chop = Smash
    let elevation = 'flat';
    if (pk.ay > 11.5 && pk.ay > Math.abs(pk.ax) * 0.9) {
      elevation = 'lob';
    } else if (pk.ay < -10.5 || (pk.gx < -240 && power > 0.68)) {
      elevation = 'smash';
    }

    // Wrist roll -> Topspin (+1) vs Slice (-1)
    const rollSign = this.handedness === 'right' ? 1 : -1;
    const spin = clamp(((pk.gy * rollSign) / 380) + (pk.ay * 0.022), -1, 1);

    // Aim steering from swing trajectory angle
    const aim = clamp((pk.ax * 0.021) + (pk.gz * 0.0008), -0.85, 0.85);

    return {
      kind: 'swing',
      power: Number(power.toFixed(2)),
      spin: Number(spin.toFixed(2)),
      aim: Number(aim.toFixed(2)),
      elevation,
      side,
      peakMag: Number(pk.bestEnergy.toFixed(1))
    };
  }
}

export class PhoneMotionController {
  constructor(options = {}) {
    this.detector = new SwingDetector({
      handedness: options.handedness || 'right',
      sensitivity: options.sensitivity ?? 1.0
    });
    this.onSwing = options.onSwing || (() => {});
    this.onToss = options.onToss || (() => {});
    this.onPose = options.onPose || (() => {});
    this.onSensorState = options.onSensorState || (() => {});
    this.isServeReadyFn = options.isServeReadyFn || (() => false);
    this.inputMode = options.inputMode || (() => 'tennis');

    this.sensorActive = false;
    this.permissionState = 'prompt'; // 'prompt' | 'granted' | 'denied' | 'unavailable'
    this.calibration = null;
    this.lastRawOrientation = null;
    this.lastPoseSent = 0;
    this.lastEnergy = 0;

    this._boundMotion = (e) => this._onDeviceMotion(e);
    this._boundOrientation = (e) => this._onDeviceOrientation(e);
    this._boundReset = () => this._resetGrip();
  }

  static isSensorSupported() {
    return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
  }

  static needsPermissionPrompt() {
    return typeof window !== 'undefined' &&
      typeof window.DeviceMotionEvent !== 'undefined' &&
      typeof window.DeviceMotionEvent.requestPermission === 'function';
  }

  async enableSensors() {
    if (this.sensorActive || this.listening) return true;
    if (!PhoneMotionController.isSensorSupported()) {
      this.permissionState = 'unavailable';
      this.onSensorState({ active: false, permission: 'unavailable', reason: 'No motion sensor API in this browser' });
      return false;
    }

    try {
      if (typeof window.DeviceMotionEvent.requestPermission === 'function') {
        const res = await window.DeviceMotionEvent.requestPermission();
        if (res !== 'granted') {
          this.permissionState = 'denied';
          this.onSensorState({ active: false, permission: 'denied', reason: 'Motion sensor permission denied' });
          return false;
        }
      }
      if (typeof window.DeviceOrientationEvent?.requestPermission === 'function') {
        try {
          await window.DeviceOrientationEvent.requestPermission();
        } catch { /* Orientation optional if motion granted */ }
      }
    } catch (err) {
      this.permissionState = 'denied';
      this.onSensorState({
        active: false,
        permission: 'denied',
        reason: err?.message || 'HTTPS is required for motion sensors on mobile Safari/Chrome.'
      });
      return false;
    }

    this._resetGrip();
    this.listening = true;
    window.addEventListener('devicemotion', this._boundMotion, { passive: true });
    window.addEventListener('deviceorientation', this._boundOrientation, { passive: true });
    window.addEventListener('orientationchange', this._boundReset);
    document.addEventListener('visibilitychange', this._boundReset);
    this.onSensorState({ active: false, permission: 'checking' });
    this.sampleTimeout = setTimeout(() => {
      if (!this.sensorActive) this.disableSensors('No motion readings received');
    }, 2600);
    return true;
  }

  disableSensors(reason) {
    clearTimeout(this.sampleTimeout);
    window.removeEventListener('devicemotion', this._boundMotion);
    window.removeEventListener('deviceorientation', this._boundOrientation);
    window.removeEventListener('orientationchange', this._boundReset);
    document.removeEventListener('visibilitychange', this._boundReset);
    this.listening = false;
    this.sensorActive = false;
    this.permissionState = reason ? 'unavailable' : 'off';
    this._resetGrip();
    this.onPose({ pitch: 0, roll: 0, yaw: 0 });
    this.onSensorState({ active: false, permission: this.permissionState, reason });
  }

  _resetGrip() {
    this.lastRawOrientation = null;
    this.calibration = null;
    this.filteredPose = { pitch: 0, roll: 0, yaw: 0 };
    this.lastEnergy = 0;
    this.detector.reset();
    this.settleUntil = performance.now() + 320;
  }

  calibrate() {
    this.calibration = this.lastRawOrientation;
    this.filteredPose = { pitch: 0, roll: 0, yaw: 0 };
    this.detector.reset();
    this.settleUntil = performance.now() + 320;
    this.onPose(this.filteredPose);
    this.vibrate('toss');
  }

  setHandedness(h) {
    this.detector.setHandedness(h);
  }

  setSensitivity(s) {
    this.detector.setSensitivity(s);
  }

  _onDeviceMotion(evt) {
    const lin = evt.acceleration;
    const grav = evt.accelerationIncludingGravity;
    const hasLinear = lin && [lin.x, lin.y, lin.z].some(Number.isFinite);
    const acc = hasLinear ? lin : grav;
    if (!acc || ![acc.x, acc.y, acc.z].some(Number.isFinite) || document.hidden) return;
    if (!this.sensorActive) {
      clearTimeout(this.sampleTimeout);
      this.sensorActive = true;
      this.permissionState = 'granted';
      this.onSensorState({ active: true, permission: 'granted' });
    }

    const rot = evt.rotationRate || {};
    const mode = this.inputMode();
    const now = performance.now();
    const angle = (window.screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const sample = {
      t: now,
      mode,
      blocked: !mode || now < this.settleUntil,
      ax: (acc.x || 0) * c + (acc.y || 0) * s,
      ay: (acc.y || 0) * c - (acc.x || 0) * s,
      az: acc.z || 0,
      hasLinear,
      gx: (rot.beta || 0) * c + (rot.gamma || 0) * s,
      gy: (rot.gamma || 0) * c - (rot.beta || 0) * s,
      gz: rot.alpha || 0,
      isServeReady: Boolean(this.isServeReadyFn())
    };

    const result = this.detector.processSample(sample);
    this.lastEnergy = this.detector.energy;
    if (!result) return;

    if (result.kind === 'toss') {
      this.onToss(result);
    } else if (result.kind === 'swing') {
      this.onSwing(result);
    }
  }

  _onDeviceOrientation(evt) {
    if (document.hidden || ![evt.beta, evt.gamma].some(Number.isFinite)) return;
    this.lastRawOrientation = {
      alpha: evt.alpha || 0,
      beta: evt.beta || 0,
      gamma: evt.gamma || 0
    };

    const now = performance.now();
    this.calibration ??= this.lastRawOrientation;
    if (now - this.lastPoseSent < 50) return; // 20Hz live racket tilt
    const smoothing = 1 - Math.exp(-(now - this.lastPoseSent) / 85);
    this.lastPoseSent = now;
    const delta = (key) => ((this.lastRawOrientation[key] - this.calibration[key] + 540) % 360 - 180) * Math.PI / 180;
    const angle = (window.screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
    const pitch = delta('beta');
    const roll = delta('gamma');
    const pose = {
      pitch: pitch * Math.cos(angle) + roll * Math.sin(angle),
      roll: roll * Math.cos(angle) - pitch * Math.sin(angle),
      yaw: delta('alpha')
    };
    for (const key of Object.keys(pose)) {
      const target = Math.abs(pose[key]) < 0.045 ? 0 : clamp(pose[key], -1.4, 1.4);
      this.filteredPose[key] += (target - this.filteredPose[key]) * smoothing;
      pose[key] = Number(this.filteredPose[key].toFixed(2));
    }
    if (this.sensorActive) this.onPose(pose);
  }

  vibrate(patternName) {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    const patterns = {
      ready: [10],
      toss: [14],
      hit: [28],
      sweet_spot: [22, 22, 42],
      smash: [35, 25, 80],
      point_win: [30, 30, 50],
      point_loss: [65],
      victory: [45, 35, 45, 35, 110],
      loss: [90, 40, 90]
    };
    const p = patterns[patternName];
    if (p) {
      try { navigator.vibrate(p); } catch { /* ignore */ }
    }
  }
}
