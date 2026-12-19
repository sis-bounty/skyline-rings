// Skyline Rings — an original arcade flight game.
// Chase and cockpit views over a patchwork valley: thread 12 numbered target
// rings, then land on the runway. Keyboard and mouse, live HUD with altitude,
// speed and heading, lit cockpit instruments, flight-assist, scoring and a
// graded finish. Static and offline: no network request, no assets, all art
// and sound are drawn and synthesized here.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = canvas.width;
const H = canvas.height;
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
const TEST = params.get('test') === '1';
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// Deterministic hash so the valley, town and clouds are the same every run.
function hash(n) {
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ------------------------------------------------------------------- course
// Twelve rings down a valley, then a runway. Ring x/y wander so the pilot
// must bank and climb; the last two line up with the runway centreline.
const RING_COUNT = 12;
const rings = [];
for (let i = 0; i < RING_COUNT; i++) {
  const t = i / (RING_COUNT - 1);
  rings.push({
    i,
    x: Math.round(Math.sin(i * 1.35) * 150 * (1 - t * 0.85)),
    y: Math.round(150 + Math.sin(i * 0.9 + 0.6) * 62),
    z: 520 + i * 430,
    r: 34,
    state: 'open', // open | hit | missed
  });
}
const RUNWAY = { x: 0, z0: 6400, z1: 7120, half: 26 };
const START = { x: 0, y: 165, z: -160 };

// Rolling hills, flattened near the course and the runway so a landing is
// always possible and a low pass is readable.
function terrainHeight(x, z) {
  const hills =
    Math.sin(x * 0.004 + z * 0.0016) * 26 +
    Math.cos(z * 0.003 - x * 0.0012) * 20 +
    Math.sin((x + z) * 0.0011) * 14;
  const courseDist = Math.abs(x - Math.sin(z * 0.0011) * 90);
  const flat = clamp((courseDist - 260) / 700, 0, 1);
  const runwayFlat = z > RUNWAY.z0 - 900 && Math.abs(x) < 420 ? 0 : 1;
  return Math.max(0, hills) * flat * runwayFlat;
}

// -------------------------------------------------------------------- state
const S = {
  mode: 'title', // title | flying | paused | crashed | finished
  view: 'chase', // chase | cockpit
  assist: false,
  muted: false,
  showHelp: false,
  time: 0,
  score: 0,
  next: 0,
  hit: 0,
  message: '',
  messageUntil: 0,
  shake: 0,
  prop: 0,
  finish: null,
  plane: null,
  particles: [],
};
function resetPlane(atStart = true) {
  const p = atStart ? START : { x: rings[Math.min(S.next, RING_COUNT - 1)].x, y: 190, z: (S.next ? rings[S.next - 1].z : START.z) + 60 };
  S.plane = {
    x: p.x, y: p.y, z: p.z,
    heading: 0, pitch: 0.02, bank: 0,
    speed: 52, throttle: 0.72, vy: 0,
  };
}
function newRun() {
  S.mode = 'flying';
  S.time = 0;
  S.score = 0;
  S.next = 0;
  S.hit = 0;
  S.finish = null;
  S.assist = false;
  S.particles = [];
  for (const r of rings) r.state = 'open';
  resetPlane(true);
  say('Thread ring 1 — follow the amber arrow!', 3.2);
}
function say(text, seconds = 2.4) {
  S.message = text;
  S.messageUntil = S.time + seconds;
}
resetPlane(true);

// -------------------------------------------------------------------- input
const keys = new Set();
const mouse = { x: W / 2, y: H / 2, seen: false, down: false };
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  keys.add(k);
  if (k === 'enter' || k === ' ') {
    if (S.mode === 'title' || S.mode === 'finished') newRun();
    else if (S.mode === 'crashed') respawn();
  }
  if (k === 'r' && S.mode !== 'title') newRun();
  if (k === 'c') S.view = S.view === 'chase' ? 'cockpit' : 'chase';
  if (k === 'f' && S.mode === 'flying') { S.assist = !S.assist; say(S.assist ? 'Flight-assist ON — sit back, or steer to override' : 'Flight-assist OFF', 2); }
  if (k === 'p' || k === 'escape') {
    if (S.mode === 'flying') S.mode = 'paused';
    else if (S.mode === 'paused') S.mode = 'flying';
  }
  if (k === 'm') S.muted = !S.muted;
  if (k === 'h') S.showHelp = !S.showHelp;
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
function canvasPoint(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (W / rect.width),
    y: (e.clientY - rect.top) * (H / rect.height),
  };
}
canvas.addEventListener('pointermove', (e) => {
  const p = canvasPoint(e);
  mouse.x = p.x; mouse.y = p.y; mouse.seen = true;
});
canvas.addEventListener('pointerdown', (e) => {
  const p = canvasPoint(e);
  mouse.x = p.x; mouse.y = p.y; mouse.seen = true; mouse.down = true;
  ensureAudio();
  if (S.mode === 'title' || S.mode === 'finished') newRun();
  else if (S.mode === 'crashed') respawn();
  else if (S.mode === 'paused') S.mode = 'flying';
});
addEventListener('pointerup', () => { mouse.down = false; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (S.plane) S.plane.throttle = clamp(S.plane.throttle - Math.sign(e.deltaY) * 0.06, 0, 1);
}, { passive: false });

function respawn() {
  S.mode = 'flying';
  S.score = Math.max(0, S.score - 150);
  resetPlane(false);
  say('Back in the air — minus 150 points. Ring ' + Math.min(S.next + 1, RING_COUNT) + ' is ahead.', 3);
}

// Read one frame of pilot intent: keyboard first, mouse position second,
// flight-assist last (any real steering input overrides the assist).
function pilotInput() {
  const input = { roll: 0, pitch: 0, throttleDelta: 0, manual: false };
  if (keys.has('arrowleft') || keys.has('a')) { input.roll -= 1; input.manual = true; }
  if (keys.has('arrowright') || keys.has('d')) { input.roll += 1; input.manual = true; }
  if (keys.has('arrowup') || keys.has('w')) { input.pitch += 1; input.manual = true; }
  if (keys.has('arrowdown') || keys.has('s')) { input.pitch -= 1; input.manual = true; }
  if (keys.has('shift') || keys.has('+') || keys.has('=')) input.throttleDelta += 0.55;
  if (keys.has('control') || keys.has('-') || keys.has('_')) input.throttleDelta -= 0.55;
  if (keys.has('b')) input.throttleDelta -= 1.1; // air brake
  if (!input.manual && mouse.seen && S.mode === 'flying') {
    const dx = (mouse.x - W / 2) / (W / 2);
    const dy = (H / 2 - mouse.y) / (H / 2);
    if (Math.abs(dx) > 0.06) { input.roll = clamp(dx * 1.6, -1, 1); input.manual = Math.abs(dx) > 0.22; }
    if (Math.abs(dy) > 0.06) { input.pitch = clamp(dy * 1.5, -1, 1); input.manual = input.manual || Math.abs(dy) > 0.22; }
  }
  if (S.assist && !input.manual) return assistInput();
  return input;
}

// Flight-assist: steer at the next ring (or the runway threshold), the same
// controller the self-test flies a full run with.
function assistInput() {
  const p = S.plane;
  const landing = S.next >= RING_COUNT;
  // On approach, first line up on a waypoint short of the threshold, then
  // aim at the touchdown point and fly a glide slope down to it: desired
  // height shrinks with distance, so the assist flares onto the runway
  // instead of circling a point in the air.
  const liningUp = landing && p.z < RUNWAY.z0 - 700;
  const target = landing
    ? (liningUp
      ? { x: RUNWAY.x, y: 82, z: RUNWAY.z0 - 620 }
      : { x: RUNWAY.x, y: 4, z: p.z > RUNWAY.z0 ? RUNWAY.z1 - 110 : RUNWAY.z0 + 460 })
    : rings[S.next];
  const want = Math.atan2(target.x - p.x, target.z - p.z);
  const err = wrapAngle(want - p.heading);
  const dist = Math.hypot(target.x - p.x, target.z - p.z);
  let wantPitch = clamp(Math.atan2(target.y - p.y, Math.max(dist, 60)), -0.34, 0.34);
  if (landing && !liningUp) {
    const toTouch = Math.max(RUNWAY.z0 + 460 - p.z, 0);
    const glideY = clamp(toTouch * 0.14, 2, 130);
    wantPitch = clamp((glideY - p.y) / Math.max(toTouch * 0.55, 70), -0.38, 0.2);
    if (toTouch < 150) wantPitch = clamp(wantPitch, -0.2, 0.02); // flare
    if (p.y < 20 && Math.abs(p.x) < RUNWAY.half && p.z > RUNWAY.z0) wantPitch = -0.07; // settle
  }
  return {
    // Landing uses a damped bank controller so the approach settles on
    // the centreline instead of weaving across it.
    roll: landing
      ? clamp((clamp(err * 1.35, liningUp ? -0.62 : -0.4, liningUp ? 0.62 : 0.4) - p.bank) * 2.4, -1, 1)
      : clamp(err * 1.9, -1, 1),
    pitch: landing
      ? clamp(wantPitch / 0.42 + (wantPitch - p.pitch) * 1.6, -1, 1)
      : clamp((wantPitch - p.pitch) * 2.6, -1, 1),
    throttleDelta: 0,
    targetThrottle: landing ? clamp(0.24 + dist / 4200, 0.24, 0.5) : 0.78,
    manual: false,
  };
}

// ------------------------------------------------------------------ physics
function step(dt) {
  if (S.mode !== 'flying') return;
  const p = S.plane;
  const input = pilotInput();
  S.time += dt;
  S.prop += dt * (14 + p.throttle * 46);
  if (input.targetThrottle !== undefined) {
    p.throttle += clamp(input.targetThrottle - p.throttle, -dt * 0.5, dt * 0.5);
  } else {
    p.throttle = clamp(p.throttle + input.throttleDelta * dt, 0, 1);
  }
  // Bank toward the stick, pitch toward the stick, heading follows the bank.
  const targetBank = input.roll * 0.95;
  p.bank += clamp(targetBank - p.bank, -dt * 2.6, dt * 2.6);
  const targetPitch = input.pitch * 0.42;
  p.pitch += clamp(targetPitch - p.pitch, -dt * 1.7, dt * 1.7);
  const turnRate = Math.tan(p.bank) * 9.81 / Math.max(p.speed, 24);
  p.heading = wrapAngle(p.heading + turnRate * dt * 1.55);
  // Speed: thrust against drag, gravity along the flight path.
  const thrust = p.throttle * 26;
  const drag = 0.0042 * p.speed * p.speed + Math.abs(p.bank) * 2.2;
  p.speed = clamp(p.speed + (thrust - drag - Math.sin(p.pitch) * 13) * dt, 17, 86);
  const stall = p.speed < 30 && p.pitch > 0.16;
  if (stall) { p.pitch -= dt * 0.55; S.shake = Math.min(S.shake + dt * 2, 1); }
  else S.shake = Math.max(0, S.shake - dt * 2);
  const liftSink = p.speed < 34 ? (34 - p.speed) * 0.16 : 0;
  p.vy = Math.sin(p.pitch) * p.speed - liftSink;
  const prev = { x: p.x, y: p.y, z: p.z };
  p.x += Math.sin(p.heading) * Math.cos(p.pitch) * p.speed * dt;
  p.z += Math.cos(p.heading) * Math.cos(p.pitch) * p.speed * dt;
  p.y += p.vy * dt;
  p.y = Math.min(p.y, 640);
  spawnTrail(dt);
  checkRing(prev);
  checkGround();
}
function checkRing(prev) {
  const p = S.plane;
  if (S.next >= RING_COUNT) return;
  const ring = rings[S.next];
  // Score the crossing of the ring's plane, so a dead-centre thread earns
  // the full bonus instead of triggering at the ring's near edge.
  const crossed = prev.z < ring.z && p.z >= ring.z;
  const lateral = Math.hypot(p.x - ring.x, p.y - ring.y);
  const dist = Math.hypot(p.x - ring.x, p.y - ring.y, p.z - ring.z);
  if ((crossed && lateral < ring.r) || dist < ring.r * 0.45) {
    ring.state = 'hit';
    S.hit++;
    const centre = clamp(1 - lateral / ring.r, 0, 1);
    const gained = 400 + Math.round(centre * 400);
    S.score += gained;
    burst(ring.x, ring.y, ring.z, '#ffd34d');
    chime(660 + S.hit * 45);
    S.next++;
    say(S.next < RING_COUNT
      ? `Ring ${S.hit} threaded! +${gained} — next is ring ${S.next + 1}.`
      : `All 12 rings threaded! +${gained} — now land on the runway ahead.`, 2.8);
    return;
  }
  // Flew well past it: mark missed and move on, so a run can never stick.
  if (prev.z < ring.z + 130 && p.z >= ring.z + 130 && Math.cos(p.heading) > 0.2) {
    ring.state = 'missed';
    S.next++;
    say(S.next < RING_COUNT
      ? `Ring ${ring.i + 1} missed — keep going, ring ${S.next + 1} is next.`
      : 'Last ring missed — the runway is ahead, bring her home.', 2.8);
  }
}
function checkGround() {
  const p = S.plane;
  const ground = terrainHeight(p.x, p.z);
  if (p.y > ground + 3) return;
  const onRunway = Math.abs(p.x - RUNWAY.x) < RUNWAY.half && p.z > RUNWAY.z0 && p.z < RUNWAY.z1;
  const gentle = p.vy > -9 && Math.abs(p.bank) < 0.42 && p.speed < 58;
  if (onRunway && gentle && S.next >= RING_COUNT) {
    finishRun(true);
  } else if (onRunway && gentle) {
    S.mode = 'crashed';
    say('You landed early — the rings come first. Enter to take off again.', 4);
    thud();
  } else {
    S.mode = 'crashed';
    S.shake = 1;
    burst(p.x, ground + 6, p.z, '#ff8a5c');
    say(onRunway ? 'Too fast or too steep for the runway!' : 'You clipped the valley floor!', 4);
    thud();
  }
  p.y = ground + 3;
}
function finishRun(landed) {
  const p = S.plane;
  const timeBonus = Math.max(0, Math.round((210 - S.time) * 6));
  const landingBonus = landed ? 800 + Math.round(clamp(58 - p.speed, 0, 30) * 14) : 0;
  S.score += timeBonus + landingBonus;
  const grade = S.hit === 12 && S.score >= 7600 ? 'S'
    : S.score >= 6200 ? 'A' : S.score >= 4500 ? 'B' : S.score >= 2800 ? 'C' : 'D';
  S.finish = { landed, timeBonus, landingBonus, grade, rings: S.hit, time: S.time, score: S.score };
  S.mode = 'finished';
  fanfare();
}

// ---------------------------------------------------------------- particles
function spawnTrail(dt) {
  const p = S.plane;
  if (Math.abs(p.bank) > 0.45 && hash(S.time * 60) > 0.35) {
    S.particles.push({
      x: p.x - Math.sin(p.heading) * 6, y: p.y - 1, z: p.z - Math.cos(p.heading) * 6,
      vx: 0, vy: -1.2, vz: 0, life: 0.9, max: 0.9, colour: 'rgba(255,255,255,', size: 2.6,
    });
  }
  for (const q of S.particles) {
    q.life -= dt;
    q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
  }
  S.particles = S.particles.filter((q) => q.life > 0).slice(-220);
}
function burst(x, y, z, colour) {
  for (let i = 0; i < 42; i++) {
    const a = hash(i * 3.7 + S.time) * TAU;
    const b = hash(i * 9.1 + S.time) * TAU;
    const sp = 9 + hash(i * 5.3) * 22;
    S.particles.push({
      x, y, z,
      vx: Math.cos(a) * sp, vy: Math.sin(b) * sp * 0.7, vz: Math.sin(a) * sp,
      life: 1.1, max: 1.1, colour: colour === '#ffd34d' ? 'rgba(255,211,77,' : 'rgba(255,138,92,',
      size: 3.4,
    });
  }
}

// -------------------------------------------------------------------- audio
let audio = null;
function ensureAudio() {
  if (audio || S.muted) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sawtooth';
    osc.frequency.value = 82;
    gain.gain.value = 0.0;
    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    osc.connect(filter).connect(gain).connect(ac.destination);
    osc.start();
    audio = { ac, osc, gain };
  } catch { audio = null; }
}
function engineSound() {
  if (!audio) return;
  const p = S.plane;
  const on = S.mode === 'flying' && !S.muted;
  audio.osc.frequency.value = 64 + p.throttle * 88 + p.speed * 0.35;
  audio.gain.gain.value = on ? 0.028 + p.throttle * 0.03 : 0;
}
function tone(freq, at, dur, type = 'sine', vol = 0.12) {
  if (!audio || S.muted) return;
  const { ac } = audio;
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(vol, ac.currentTime + at);
  g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + at + dur);
  o.connect(g).connect(ac.destination);
  o.start(ac.currentTime + at);
  o.stop(ac.currentTime + at + dur + 0.05);
}
function chime(base) { tone(base, 0, 0.22); tone(base * 1.5, 0.09, 0.3); }
function thud() { tone(64, 0, 0.4, 'triangle', 0.22); }
function fanfare() { [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.14, 0.42, 'triangle', 0.14)); }

// ------------------------------------------------------------------- camera
// A smoothed chase camera (or the pilot's eyes in cockpit view). Everything
// is projected through one pinhole model so rings, terrain and the runway
// agree with each other.
const cam = { x: 0, y: 180, z: -220, heading: 0, pitch: 0 };
function updateCamera(snap = false) {
  const p = S.plane;
  const back = S.view === 'cockpit' ? -2 : 42;
  const up = S.view === 'cockpit' ? 2.4 : 13;
  const tx = p.x - Math.sin(p.heading) * back;
  const ty = p.y + up - Math.sin(p.pitch) * back * 0.35;
  const tz = p.z - Math.cos(p.heading) * back;
  const k = snap ? 1 : 0.16;
  cam.x = lerp(cam.x, tx, k);
  cam.y = lerp(cam.y, ty, k);
  cam.z = lerp(cam.z, tz, k);
  cam.heading += wrapAngle(p.heading - cam.heading) * (snap ? 1 : 0.22);
  cam.pitch = lerp(cam.pitch, p.pitch * 0.72, snap ? 1 : 0.2);
}
function projector() {
  const sh = Math.sin(cam.heading), ch = Math.cos(cam.heading);
  const sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch);
  const fwd = { x: sh * cp, y: sp, z: ch * cp };
  const right = { x: ch, y: 0, z: -sh };
  const up = {
    x: fwd.y * right.z - fwd.z * right.y,
    y: fwd.z * right.x - fwd.x * right.z,
    z: fwd.x * right.y - fwd.y * right.x,
  };
  const focal = H * 0.92;
  const shakeX = S.shake ? (hash(S.time * 91) - 0.5) * S.shake * 9 : 0;
  const shakeY = S.shake ? (hash(S.time * 57 + 4) - 0.5) * S.shake * 7 : 0;
  return (x, y, z) => {
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    const rz = dx * fwd.x + dy * fwd.y + dz * fwd.z;
    if (rz < 4) return null;
    const rx = dx * right.x + dy * right.y + dz * right.z;
    const ry = dx * up.x + dy * up.y + dz * up.z;
    return {
      x: W / 2 + (rx / rz) * focal + shakeX,
      y: H * 0.46 - (ry / rz) * focal + shakeY,
      z: rz,
      scale: focal / rz,
    };
  };
}

// ------------------------------------------------------------------ drawing
const FIELD_COLOURS = ['#69b84f', '#8fce57', '#d9c95c', '#4da653', '#a8d86a', '#e4d47e', '#5fae7a', '#7cc24e'];
function poly(points, fill) {
  if (points.some((q) => !q)) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}
function drawSky() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#2f9be8');
  g.addColorStop(0.42, '#79c7f2');
  g.addColorStop(0.62, '#cdeffd');
  g.addColorStop(1, '#eaf9ff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Sun with a warm halo, fixed to the north-east sky.
  const sunX = W * 0.82 - Math.sin(cam.heading) * 160;
  const sunY = 104 - cam.pitch * 180;
  const halo = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, 150);
  halo.addColorStop(0, 'rgba(255,246,190,0.95)');
  halo.addColorStop(0.25, 'rgba(255,232,140,0.55)');
  halo.addColorStop(1, 'rgba(255,232,140,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(sunX - 160, sunY - 160, 320, 320);
  ctx.beginPath();
  ctx.arc(sunX, sunY, 34, 0, TAU);
  ctx.fillStyle = '#fff3b0';
  ctx.fill();
}
function drawMountains() {
  // Two parallax ridges with snow caps, sliding against the heading.
  const horizon = H * 0.46 + cam.pitch * 420;
  for (const layer of [
    { base: horizon + 6, amp: 118, colour: '#7fa8c9', snow: '#ffffff', speed: 90, seed: 3 },
    { base: horizon + 34, amp: 84, colour: '#4e7d68', snow: '#eaf6ff', speed: 170, seed: 11 },
  ]) {
    const off = -cam.heading * layer.speed;
    ctx.beginPath();
    ctx.moveTo(-40, layer.base + 90);
    const peaks = [];
    for (let x = -40; x <= W + 80; x += 80) {
      const n = Math.floor((x - off) / 80);
      const peakY = layer.base - (0.35 + hash(n * 1.7 + layer.seed) * 0.85) * layer.amp;
      peaks.push({ x: x + (hash(n + layer.seed) - 0.5) * 30, y: peakY });
      ctx.lineTo(peaks[peaks.length - 1].x, peakY);
      ctx.lineTo(x + 40, layer.base - hash(n * 2.3 + layer.seed) * layer.amp * 0.28);
    }
    ctx.lineTo(W + 40, layer.base + 90);
    ctx.closePath();
    ctx.fillStyle = layer.colour;
    ctx.fill();
    ctx.fillStyle = layer.snow;
    for (const pk of peaks) {
      if (pk.y > layer.base - layer.amp * 0.72) continue;
      ctx.beginPath();
      ctx.moveTo(pk.x - 17, pk.y + 24);
      ctx.lineTo(pk.x, pk.y);
      ctx.lineTo(pk.x + 17, pk.y + 24);
      ctx.lineTo(pk.x + 6, pk.y + 17);
      ctx.lineTo(pk.x, pk.y + 25);
      ctx.lineTo(pk.x - 7, pk.y + 16);
      ctx.closePath();
      ctx.fill();
    }
  }
}
function drawGround(project) {
  // Base meadow below the horizon, so low approaches never show sky
  // through the foreground where near cells fall behind the camera.
  const base = ctx.createLinearGradient(0, H * 0.5, 0, H);
  base.addColorStop(0, '#79bd58');
  base.addColorStop(1, '#4da653');
  ctx.fillStyle = base;
  ctx.fillRect(0, H * 0.5, W, H * 0.5);
  const p = S.plane;
  const cell = 150;
  const cells = [];
  const zStart = Math.floor((p.z - 300) / cell) * cell;
  for (let gz = zStart; gz < p.z + 3400; gz += cell) {
    for (let gx = -1500; gx <= 1500; gx += cell) {
      const cx = gx + Math.sin(gz * 0.0011) * 90;
      const d = Math.hypot(cx - p.x, gz - p.z);
      if (d > 3400) continue;
      cells.push({ gx: cx, gz, d });
    }
  }
  cells.sort((a, b) => b.d - a.d);
  for (const c of cells) {
    const corners = [
      [c.gx, c.gz], [c.gx + cell, c.gz], [c.gx + cell, c.gz + cell], [c.gx, c.gz + cell],
    ].map(([x, z]) => project(x, terrainHeight(x, z), z));
    if (corners.some((q) => !q)) continue;
    const idx = Math.floor(hash(Math.floor(c.gx / cell) * 31 + Math.floor(c.gz / cell) * 57) * FIELD_COLOURS.length);
    poly(corners, FIELD_COLOURS[idx]);
    ctx.strokeStyle = 'rgba(38,92,44,0.20)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  // The river: a bright ribbon winding down the west side of the valley.
  ctx.lineCap = 'round';
  for (let pass = 0; pass < 2; pass++) {
    ctx.beginPath();
    let started = false;
    for (let z = p.z - 200; z < p.z + 3200; z += 120) {
      const x = -620 + Math.sin(z * 0.0016) * 190;
      const q = project(x, terrainHeight(x, z) + 1.5, z);
      if (!q) { started = false; continue; }
      if (!started) { ctx.moveTo(q.x, q.y); started = true; }
      else ctx.lineTo(q.x, q.y);
    }
    ctx.strokeStyle = pass === 0 ? 'rgba(46,140,205,0.85)' : 'rgba(140,220,255,0.9)';
    ctx.lineWidth = pass === 0 ? 15 : 6;
    ctx.stroke();
  }
}
function drawTownAndTrees(project) {
  const p = S.plane;
  const items = [];
  // A little town east of the course, wind turbines on the west ridge,
  // and pine trees scattered by hash — recognisable terrain to fly over.
  for (let i = 0; i < 46; i++) {
    const z = 300 + i * 128 + hash(i * 7) * 60;
    const x = 430 + hash(i * 13) * 320;
    items.push({ kind: 'house', x, z, s: 13 + hash(i * 3) * 12, hue: i });
  }
  for (let i = 0; i < 7; i++) items.push({ kind: 'turbine', x: -880 + hash(i * 17) * 160, z: 500 + i * 820, s: 62 });
  for (let i = 0; i < 130; i++) {
    const z = Math.floor((p.z - 200) / 90) * 90 + i * 47;
    const side = hash(i * 19 + Math.floor(z / 4000)) > 0.5 ? 1 : -1;
    const x = side * (300 + hash(i * 23 + z * 0.01) * 780);
    items.push({ kind: 'tree', x, z, s: 15 + hash(i * 29) * 13 });
  }
  items.sort((a, b) => Math.hypot(b.x - p.x, b.z - p.z) - Math.hypot(a.x - p.x, a.z - p.z));
  for (const it of items) {
    const groundY = terrainHeight(it.x, it.z);
    const base = project(it.x, groundY, it.z);
    if (!base || base.z > 3200) continue;
    const s = it.s * base.scale;
    if (s < 2) continue;
    if (it.kind === 'tree') {
      ctx.fillStyle = '#6b4a2b';
      ctx.fillRect(base.x - s * 0.06, base.y - s * 0.32, s * 0.12, s * 0.32);
      ctx.fillStyle = '#1f7a45';
      for (let tier = 0; tier < 3; tier++) {
        const w = s * (0.62 - tier * 0.15);
        const y = base.y - s * (0.28 + tier * 0.3);
        ctx.beginPath();
        ctx.moveTo(base.x - w / 2, y);
        ctx.lineTo(base.x, y - s * 0.52);
        ctx.lineTo(base.x + w / 2, y);
        ctx.closePath();
        ctx.fill();
      }
    } else if (it.kind === 'house') {
      const wall = ['#fff4e0', '#ffe3c2', '#e8f2ff', '#ffd9d9'][it.hue % 4];
      const roof = ['#c0392b', '#8e5a33', '#33526e', '#b45a2d'][it.hue % 4];
      ctx.fillStyle = wall;
      ctx.fillRect(base.x - s / 2, base.y - s * 0.72, s, s * 0.72);
      ctx.fillStyle = roof;
      ctx.beginPath();
      ctx.moveTo(base.x - s * 0.62, base.y - s * 0.72);
      ctx.lineTo(base.x, base.y - s * 1.18);
      ctx.lineTo(base.x + s * 0.62, base.y - s * 0.72);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffe9a3';
      ctx.fillRect(base.x - s * 0.14, base.y - s * 0.5, s * 0.28, s * 0.3);
    } else {
      ctx.strokeStyle = '#f4f8fb';
      ctx.lineWidth = Math.max(2, s * 0.07);
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(base.x, base.y - s);
      ctx.stroke();
      const hubY = base.y - s;
      for (let blade = 0; blade < 3; blade++) {
        const a = S.time * 1.4 + blade * (TAU / 3) + it.z;
        ctx.beginPath();
        ctx.moveTo(base.x, hubY);
        ctx.lineTo(base.x + Math.cos(a) * s * 0.52, hubY + Math.sin(a) * s * 0.52);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(base.x, hubY, Math.max(2, s * 0.08), 0, TAU);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
  }
}
function drawRunway(project) {
  const corners = [
    [RUNWAY.x - RUNWAY.half, RUNWAY.z0], [RUNWAY.x + RUNWAY.half, RUNWAY.z0],
    [RUNWAY.x + RUNWAY.half, RUNWAY.z1], [RUNWAY.x - RUNWAY.half, RUNWAY.z1],
  ].map(([x, z]) => project(x, 0.6, z));
  if (corners.some((q) => !q)) return;
  poly(corners, '#3c4652');
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.stroke();
  // Centreline dashes and threshold bars.
  ctx.fillStyle = '#ffffff';
  for (let z = RUNWAY.z0 + 40; z < RUNWAY.z1 - 30; z += 90) {
    const a = project(RUNWAY.x - 1.6, 0.8, z);
    const b = project(RUNWAY.x + 1.6, 0.8, z);
    const c = project(RUNWAY.x + 1.6, 0.8, z + 42);
    const d = project(RUNWAY.x - 1.6, 0.8, z + 42);
    poly([a, b, c, d], '#ffffff');
  }
  for (let i = -3; i <= 3; i++) {
    if (i === 0) continue;
    const a = project(RUNWAY.x + i * 6 - 1.8, 0.8, RUNWAY.z0 + 8);
    const b = project(RUNWAY.x + i * 6 + 1.8, 0.8, RUNWAY.z0 + 8);
    const c = project(RUNWAY.x + i * 6 + 1.8, 0.8, RUNWAY.z0 + 58);
    const d = project(RUNWAY.x + i * 6 - 1.8, 0.8, RUNWAY.z0 + 58);
    poly([a, b, c, d], '#ffffff');
  }
  // Edge lights, amber, glowing when the runway is the target.
  const active = S.next >= RING_COUNT;
  for (let z = RUNWAY.z0; z <= RUNWAY.z1; z += 100) {
    for (const side of [-1, 1]) {
      const q = project(RUNWAY.x + side * (RUNWAY.half + 5), 1.5, z);
      if (!q) continue;
      ctx.beginPath();
      ctx.arc(q.x, q.y, clamp(q.scale * 1.6, 1.5, 6), 0, TAU);
      ctx.fillStyle = active ? '#ffd34d' : '#fff2c4';
      ctx.fill();
    }
  }
  if (active) {
    const q = project(RUNWAY.x, 46, RUNWAY.z0 + 120);
    if (q) label(q.x, q.y, '▼ RUNWAY — LAND HERE', '#ffd34d', 21);
  }
}
function label(x, y, text, colour, size = 18) {
  ctx.font = `800 ${size}px "Trebuchet MS", Verdana, sans-serif`;
  const w = ctx.measureText(text).width + 26;
  roundRect(x - w / 2, y - size * 0.95, w, size * 1.55, 10);
  ctx.fillStyle = 'rgba(7,38,58,0.82)';
  ctx.fill();
  ctx.strokeStyle = colour;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = colour;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y - size * 0.16);
}
function drawRings(project) {
  const ordered = [...rings].sort((a, b) => Math.hypot(b.x - S.plane.x, b.z - S.plane.z) - Math.hypot(a.x - S.plane.x, a.z - S.plane.z));
  for (const ring of ordered) {
    if (ring.state === 'hit') continue;
    const q = project(ring.x, ring.y, ring.z);
    if (!q || q.z > 3600) continue;
    const radius = ring.r * q.scale;
    if (radius < 3) continue;
    const isNext = ring.i === S.next;
    const pulse = isNext ? 1 + Math.sin(S.time * 5) * 0.045 : 1;
    ctx.save();
    ctx.translate(q.x, q.y);
    ctx.rotate(-S.plane.bank * 0.12);
    if (isNext) {
      ctx.beginPath();
      ctx.arc(0, 0, radius * pulse * 1.16, 0, TAU);
      ctx.strokeStyle = 'rgba(255,190,40,0.35)';
      ctx.lineWidth = Math.max(4, radius * 0.22);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(0, 0, radius * pulse, 0, TAU);
    ctx.strokeStyle = ring.state === 'missed' ? 'rgba(150,160,170,0.55)' : isNext ? '#ffb400' : 'rgba(255,140,0,0.78)';
    ctx.lineWidth = clamp(radius * 0.16, 3, 26);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, radius * pulse, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = clamp(radius * 0.045, 1, 7);
    ctx.setLineDash([radius * 0.5, radius * 0.34]);
    ctx.stroke();
    ctx.setLineDash([]);
    // Number pennant on top of the ring.
    if (radius > 26) {
      const text = String(ring.i + 1);
      ctx.font = `900 ${clamp(radius * 0.42, 18, 54)}px "Trebuchet MS", Verdana, sans-serif`;
      const w = ctx.measureText(text).width + 22;
      roundRect(-w / 2, -radius * pulse - clamp(radius * 0.42, 18, 54) * 1.25, w, clamp(radius * 0.42, 18, 54) * 1.2, 9);
      ctx.fillStyle = isNext ? '#ffb400' : 'rgba(255,255,255,0.92)';
      ctx.fill();
      ctx.fillStyle = '#17324a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 0, -radius * pulse - clamp(radius * 0.42, 18, 54) * 0.64);
    }
    ctx.restore();
  }
}
function drawClouds(project) {
  const p = S.plane;
  for (let i = 0; i < 26; i++) {
    const z = Math.floor((p.z - 400) / 360) * 360 + i * 173;
    const x = (hash(i * 31 + Math.floor(z / 5000)) - 0.5) * 2600;
    const y = 330 + hash(i * 41) * 190;
    const q = project(x, y, z);
    if (!q || q.z > 3400) continue;
    const s = clamp(120 * q.scale, 12, 190);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    for (const [dx, dy, r] of [[-0.7, 0.12, 0.52], [0, -0.12, 0.78], [0.72, 0.1, 0.55], [0.25, 0.22, 0.62]]) {
      ctx.beginPath();
      ctx.ellipse(q.x + dx * s, q.y + dy * s * 0.5, r * s, r * s * 0.42, 0, 0, TAU);
      ctx.fill();
    }
  }
}
function drawParticles(project) {
  for (const q of S.particles) {
    const s = project(q.x, q.y, q.z);
    if (!s) continue;
    ctx.beginPath();
    ctx.arc(s.x, s.y, clamp(q.size * s.scale, 1, 14), 0, TAU);
    ctx.fillStyle = q.colour + (0.75 * (q.life / q.max)).toFixed(3) + ')';
    ctx.fill();
  }
}

// The aeroplane, seen from behind and slightly above: red-and-white trainer
// with a glass canopy, spinning prop, lit nav lights and SR-12 on the tail.
function drawPlane(project) {
  const p = S.plane;
  const q = project(p.x, p.y, p.z);
  if (!q) return;
  const cx = q.x;
  const cy = q.y + 26;
  const u = 1.55; // one unit ≈ a metre of wing at chase distance
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-p.bank * 0.82);
  // Soft shadow blob is drawn on the ground separately; here the airframe.
  // Tailplane and fin.
  ctx.fillStyle = '#d63b2f';
  ctx.beginPath();
  ctx.moveTo(-46 * u, 34 * u); ctx.lineTo(46 * u, 34 * u);
  ctx.lineTo(34 * u, 46 * u); ctx.lineTo(-34 * u, 46 * u);
  ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-7 * u, 38 * u); ctx.lineTo(0, -2 * u); ctx.lineTo(9 * u, 38 * u);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 ${11 * u}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('SR-12', 0, 30 * u);
  // Main wing with red tips and aileron lines.
  const wingGrad = ctx.createLinearGradient(-118 * u, 0, 118 * u, 0);
  wingGrad.addColorStop(0, '#c22e24');
  wingGrad.addColorStop(0.16, '#ffffff');
  wingGrad.addColorStop(0.5, '#f2f7fb');
  wingGrad.addColorStop(0.84, '#ffffff');
  wingGrad.addColorStop(1, '#c22e24');
  ctx.fillStyle = wingGrad;
  ctx.beginPath();
  ctx.moveTo(-118 * u, 2 * u);
  ctx.quadraticCurveTo(-60 * u, -13 * u, -14 * u, -8 * u);
  ctx.lineTo(14 * u, -8 * u);
  ctx.quadraticCurveTo(60 * u, -13 * u, 118 * u, 2 * u);
  ctx.quadraticCurveTo(60 * u, 15 * u, 14 * u, 13 * u);
  ctx.lineTo(-14 * u, 13 * u);
  ctx.quadraticCurveTo(-60 * u, 15 * u, -118 * u, 2 * u);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(23,50,74,0.35)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-104 * u, 8 * u); ctx.lineTo(-58 * u, 10 * u);
  ctx.moveTo(104 * u, 8 * u); ctx.lineTo(58 * u, 10 * u);
  ctx.stroke();
  // Fuselage.
  const bodyGrad = ctx.createLinearGradient(0, -34 * u, 0, 48 * u);
  bodyGrad.addColorStop(0, '#ffffff');
  bodyGrad.addColorStop(0.55, '#eef4f9');
  bodyGrad.addColorStop(1, '#c9d8e4');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(0, -40 * u);
  ctx.quadraticCurveTo(21 * u, -26 * u, 19 * u, 8 * u);
  ctx.quadraticCurveTo(16 * u, 38 * u, 6 * u, 50 * u);
  ctx.lineTo(-6 * u, 50 * u);
  ctx.quadraticCurveTo(-16 * u, 38 * u, -19 * u, 8 * u);
  ctx.quadraticCurveTo(-21 * u, -26 * u, 0, -40 * u);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(23,50,74,0.4)';
  ctx.stroke();
  // Racing stripe and glass canopy with a bright reflection.
  ctx.fillStyle = '#d63b2f';
  ctx.fillRect(-19 * u, 12 * u, 38 * u, 7 * u);
  const glass = ctx.createLinearGradient(-14 * u, -34 * u, 14 * u, 6 * u);
  glass.addColorStop(0, '#bdf0ff');
  glass.addColorStop(0.45, '#38b6e8');
  glass.addColorStop(1, '#146b9e');
  ctx.fillStyle = glass;
  ctx.beginPath();
  ctx.moveTo(0, -36 * u);
  ctx.quadraticCurveTo(15 * u, -27 * u, 14 * u, -4 * u);
  ctx.quadraticCurveTo(8 * u, 8 * u, 0, 9 * u);
  ctx.quadraticCurveTo(-8 * u, 8 * u, -14 * u, -4 * u);
  ctx.quadraticCurveTo(-15 * u, -27 * u, 0, -36 * u);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath();
  ctx.ellipse(-6 * u, -20 * u, 4.4 * u, 10 * u, 0.35, 0, TAU);
  ctx.fill();
  // Pilot helmet.
  ctx.beginPath();
  ctx.arc(0, -8 * u, 6.4 * u, 0, TAU);
  ctx.fillStyle = '#ffb400';
  ctx.fill();
  ctx.fillStyle = '#17324a';
  ctx.fillRect(-6.4 * u, -10.5 * u, 12.8 * u, 3.4 * u);
  // Propeller blur at the nose.
  ctx.save();
  ctx.translate(0, -42 * u);
  ctx.rotate(S.prop);
  ctx.fillStyle = 'rgba(30,45,60,0.30)';
  ctx.beginPath();
  ctx.ellipse(0, 0, 44 * u, 5.5 * u, 0, 0, TAU);
  ctx.fill();
  ctx.rotate(Math.PI / 2);
  ctx.beginPath();
  ctx.ellipse(0, 0, 44 * u, 5.5 * u, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(0, -42 * u, 6 * u, 0, TAU);
  ctx.fillStyle = '#d63b2f';
  ctx.fill();
  // Landing gear and blinking nav lights (red left, green right).
  ctx.strokeStyle = '#33475c';
  ctx.lineWidth = 4;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 13 * u, 30 * u);
    ctx.lineTo(side * 22 * u, 52 * u);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(side * 23 * u, 55 * u, 7 * u, 0, TAU);
    ctx.fillStyle = '#22303e';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(side * 23 * u, 55 * u, 3 * u, 0, TAU);
    ctx.fillStyle = '#dbe7f0';
    ctx.fill();
  }
  const blink = Math.sin(S.time * 6) > 0 ? 1 : 0.25;
  for (const [side, colour] of [[-1, `rgba(255,60,50,${blink})`], [1, `rgba(60,255,130,${blink})`]]) {
    ctx.beginPath();
    ctx.arc(side * 116 * u, 1 * u, 5.5 * u, 0, TAU);
    ctx.fillStyle = colour;
    ctx.fill();
  }
  ctx.restore();
  // Ground shadow: helps judge height on approach.
  const ground = terrainHeight(p.x, p.z);
  const sq = project(p.x, ground + 0.8, p.z);
  if (sq && p.y - ground < 260) {
    const a = clamp(0.34 - (p.y - ground) / 900, 0.05, 0.34);
    ctx.beginPath();
    ctx.ellipse(sq.x, sq.y, clamp(46 * sq.scale, 8, 120), clamp(13 * sq.scale, 3, 34), 0, 0, TAU);
    ctx.fillStyle = `rgba(10,40,25,${a})`;
    ctx.fill();
  }
}

// Cockpit view: windshield frame, nose and prop, and a lit instrument panel
// with airspeed, artificial horizon, altimeter and heading gauges.
function drawCockpit() {
  const p = S.plane;
  // Nose and propeller.
  ctx.fillStyle = '#d63b2f';
  ctx.beginPath();
  ctx.moveTo(W / 2 - 120, H);
  ctx.quadraticCurveTo(W / 2 - 52, H - 300, W / 2, H - 318);
  ctx.quadraticCurveTo(W / 2 + 52, H - 300, W / 2 + 120, H);
  ctx.closePath(); ctx.fill();
  ctx.save();
  ctx.translate(W / 2, H - 322);
  ctx.rotate(S.prop);
  ctx.fillStyle = 'rgba(25,40,55,0.16)';
  ctx.beginPath(); ctx.ellipse(0, 0, 215, 12, 0, 0, TAU); ctx.fill();
  ctx.rotate(Math.PI / 2);
  ctx.beginPath(); ctx.ellipse(0, 0, 215, 12, 0, 0, TAU); ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(W / 2, H - 322, 21, 0, TAU);
  ctx.fillStyle = '#8e1f16';
  ctx.fill();
  // Panel.
  const panelY = H - 218;
  ctx.fillStyle = '#14293d';
  ctx.beginPath();
  ctx.moveTo(0, H);
  ctx.lineTo(0, panelY + 54);
  ctx.quadraticCurveTo(W / 2, panelY - 42, W, panelY + 54);
  ctx.lineTo(W, H);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#ffb400';
  ctx.lineWidth = 3;
  ctx.stroke();
  const knots = p.speed * 1.944;
  const feet = p.y * 3.281;
  gauge(W / 2 - 288, H - 124, 66, 'AIRSPEED', 'kt', knots, 0, 170, '#57d7ff');
  gauge(W / 2 + 288, H - 124, 66, 'ALTITUDE', 'ft', feet % 1000, 0, 1000, '#ffd34d');
  horizonGauge(W / 2, H - 126, 76);
  // Digital readouts under the gauges.
  ctx.textAlign = 'center';
  ctx.font = '800 24px "Trebuchet MS", Verdana, sans-serif';
  ctx.fillStyle = '#aef3ff';
  ctx.fillText(`${Math.round(knots)} kt`, W / 2 - 288, H - 34);
  ctx.fillStyle = '#ffe9a3';
  ctx.fillText(`${Math.round(feet)} ft`, W / 2 + 288, H - 34);
  ctx.fillStyle = '#ffffff';
  const hdg = ((p.heading * 180 / Math.PI) % 360 + 360) % 360;
  ctx.fillText(`HDG ${String(Math.round(hdg)).padStart(3, '0')}°`, W / 2, H - 34);
  // Yoke.
  ctx.save();
  ctx.translate(W / 2, H - 54);
  ctx.rotate(-p.bank * 0.7);
  ctx.strokeStyle = '#0a1826';
  ctx.lineWidth = 15;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-96, -26); ctx.quadraticCurveTo(0, 20, 96, -26);
  ctx.stroke();
  ctx.strokeStyle = '#2c4a63';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(-96, -26); ctx.quadraticCurveTo(0, 20, 96, -26);
  ctx.stroke();
  ctx.restore();
  // Windshield pillars.
  ctx.fillStyle = 'rgba(16,36,54,0.92)';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    const x0 = side < 0 ? 0 : W;
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0 + side * -64, 0);
    ctx.lineTo(x0 + side * -190, panelY + 40);
    ctx.lineTo(x0, panelY + 90);
    ctx.closePath(); ctx.fill();
  }
  ctx.fillRect(0, 0, W, 34);
}
function gauge(cx, cy, r, name, unit, value, min, max, colour) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fillStyle = '#0a1c2c';
  ctx.fill();
  ctx.strokeStyle = '#d9e8f2';
  ctx.lineWidth = 4;
  ctx.stroke();
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI * 0.75 + (i / 10) * Math.PI * 1.5;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r - 13), cy + Math.sin(a) * (r - 13));
    ctx.lineTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = i % 5 === 0 ? 4 : 2;
    ctx.stroke();
    if (i % 2 === 0) {
      ctx.fillStyle = '#cfe9ff';
      ctx.font = '700 15px "Trebuchet MS", Verdana, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(min + (max - min) * i / 10)), cx + Math.cos(a) * (r - 28), cy + Math.sin(a) * (r - 28));
    }
  }
  const frac = clamp((value - min) / (max - min), 0, 1);
  const a = Math.PI * 0.75 + frac * Math.PI * 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * (r - 18), cy + Math.sin(a) * (r - 18));
  ctx.strokeStyle = colour;
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 8, 0, TAU);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 15px "Trebuchet MS", Verdana, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(name, cx, cy - r * 0.58);
  ctx.fillStyle = '#9fc6dd';
  ctx.font = '700 13px "Trebuchet MS", Verdana, sans-serif';
  ctx.fillText(unit, cx, cy - r * 0.58 + 17);
}
function horizonGauge(cx, cy, r) {
  const p = S.plane;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(-p.bank);
  const pitchPx = p.pitch * r * 1.5;
  ctx.fillStyle = '#3fa9e0';
  ctx.fillRect(-r * 1.5, -r * 1.5 + pitchPx, r * 3, r * 1.5);
  ctx.fillStyle = '#7a5a35';
  ctx.fillRect(-r * 1.5, pitchPx, r * 3, r * 1.5);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-r * 1.5, pitchPx - 2, r * 3, 4);
  for (const d of [-30, -15, 15, 30]) {
    ctx.fillRect(-26, pitchPx + d * 1.7 - 1.5, 52, 3);
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.strokeStyle = '#d9e8f2';
  ctx.lineWidth = 4;
  ctx.stroke();
  // Fixed aircraft symbol.
  ctx.strokeStyle = '#ffd34d';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 52, cy); ctx.lineTo(cx - 16, cy); ctx.lineTo(cx - 16, cy + 13);
  ctx.moveTo(cx + 52, cy); ctx.lineTo(cx + 16, cy); ctx.lineTo(cx + 16, cy + 13);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 5, 0, TAU);
  ctx.fillStyle = '#ffd34d';
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 15px "Trebuchet MS", Verdana, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('HORIZON', cx, cy - r * 0.72);
}

// ---------------------------------------------------------------------- HUD
function panel(x, y, w, h) {
  roundRect(x, y, w, h, 14);
  ctx.fillStyle = 'rgba(7,38,58,0.78)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(140,220,255,0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();
}
function hudText(text, x, y, size, colour, align = 'left', weight = 800) {
  ctx.font = `${weight} ${size}px "Trebuchet MS", Verdana, sans-serif`;
  ctx.fillStyle = colour;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}
function formatTime(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function drawHUD(project) {
  const p = S.plane;
  const knots = Math.round(p.speed * 1.944);
  const feet = Math.round(p.y * 3.281);
  const hdg = ((p.heading * 180 / Math.PI) % 360 + 360) % 360;
  // Left: the three numbers the brief asks for, big and lit.
  panel(18, 18, 252, 128);
  hudText('ALTITUDE', 36, 42, 16, '#8fd8ff');
  hudText(`${feet} ft`, 36, 70, 34, '#ffffff');
  hudText('SPEED', 36, 104, 16, '#8fd8ff');
  hudText(`${knots} kt`, 118, 104, 27, '#aef3ff');
  hudText('HEADING', 36, 132, 16, '#8fd8ff');
  hudText(`${String(Math.round(hdg)).padStart(3, '0')}°`, 140, 132, 27, '#ffe9a3');
  // Centre: compass strip.
  panel(W / 2 - 210, 18, 420, 52);
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  for (let d = -60; d <= 60; d += 15) {
    const deg = ((Math.round(hdg / 15) * 15 + d) % 360 + 360) % 360;
    const x = W / 2 + (wrapAngle((deg - hdg) * Math.PI / 180) * 180 / Math.PI) * 3.1;
    if (x < W / 2 - 196 || x > W / 2 + 196) continue;
    const major = deg % 45 === 0;
    ctx.fillStyle = major ? '#ffd34d' : '#cfe9ff';
    ctx.fillRect(x - 1.5, 26, 3, major ? 16 : 10);
    if (major) hudText(points[deg / 45], x, 58, 19, '#ffd34d', 'center');
    else if (deg % 30 === 0) hudText(String(deg / 10), x, 58, 14, '#cfe9ff', 'center');
  }
  ctx.fillStyle = '#ff5a4d';
  ctx.beginPath();
  ctx.moveTo(W / 2 - 9, 18); ctx.lineTo(W / 2 + 9, 18); ctx.lineTo(W / 2, 32);
  ctx.closePath(); ctx.fill();
  // Right: score, rings, clock.
  panel(W - 270, 18, 252, 128);
  hudText('SCORE', W - 252, 42, 16, '#8fd8ff');
  hudText(String(S.score), W - 252, 72, 36, '#ffd34d');
  hudText(`RINGS ${S.hit} / 12`, W - 252, 106, 23, '#ffffff');
  hudText(`TIME ${formatTime(S.time)}`, W - 252, 134, 21, '#aef3ff');
  // Ring pips.
  for (let i = 0; i < RING_COUNT; i++) {
    ctx.beginPath();
    ctx.arc(W - 252 + i * 19, 158, 7, 0, TAU);
    ctx.fillStyle = rings[i].state === 'hit' ? '#57e389'
      : rings[i].state === 'missed' ? '#7d8b96'
      : i === S.next ? '#ffb400' : 'rgba(255,255,255,0.35)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  // Bottom left: throttle and vertical speed.
  panel(18, H - 104, 252, 86);
  hudText('THROTTLE', 36, H - 82, 16, '#8fd8ff');
  roundRect(36, H - 66, 216, 18, 9);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fill();
  roundRect(36, H - 66, 216 * p.throttle, 18, 9);
  ctx.fillStyle = p.throttle > 0.85 ? '#ff8a5c' : '#57e389';
  ctx.fill();
  const vs = Math.round(p.vy * 196.85);
  hudText(`VERTICAL ${vs >= 0 ? '+' : ''}${vs} ft/min`, 36, H - 32, 19, vs < -700 ? '#ff9d8a' : '#ffffff');
  // Bottom right: next target, distance and a steering arrow.
  panel(W - 270, H - 104, 252, 86);
  const target = S.next < RING_COUNT ? rings[S.next] : { x: RUNWAY.x, y: 20, z: RUNWAY.z0 + 200 };
  const dist = Math.round(Math.hypot(target.x - p.x, target.y - p.y, target.z - p.z));
  hudText(S.next < RING_COUNT ? `NEXT: RING ${S.next + 1}` : 'NEXT: RUNWAY', W - 252, H - 82, 20, '#ffd34d');
  hudText(`${dist} m`, W - 252, H - 48, 30, '#ffffff');
  const want = Math.atan2(target.x - p.x, target.z - p.z);
  const err = wrapAngle(want - p.heading);
  ctx.save();
  ctx.translate(W - 66, H - 58);
  ctx.rotate(err);
  ctx.fillStyle = '#ffb400';
  ctx.beginPath();
  ctx.moveTo(0, -26); ctx.lineTo(15, 14); ctx.lineTo(0, 5); ctx.lineTo(-15, 14);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  // Centre reticle and flight-path marker.
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.46, 17, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(W / 2 - 34, H * 0.46); ctx.lineTo(W / 2 - 20, H * 0.46);
  ctx.moveTo(W / 2 + 20, H * 0.46); ctx.lineTo(W / 2 + 34, H * 0.46);
  ctx.stroke();
  // Warnings.
  const warnings = [];
  if (p.speed * 1.944 < 62 && p.pitch > 0.14) warnings.push('STALL — nose down, add power!');
  if (p.y - terrainHeight(p.x, p.z) < 42 && S.next < RING_COUNT) warnings.push('TOO LOW');
  if (S.assist) warnings.push('FLIGHT-ASSIST ON (F)');
  warnings.forEach((w, i) => label(W / 2, 162 + i * 44, w, w.includes('ASSIST') ? '#57e389' : '#ff8a5c', 20));
  if (S.message && S.time < S.messageUntil && S.mode === 'flying') {
    label(W / 2, 112, S.message, '#ffffff', 21);
  }
  if (S.showHelp) drawHelp();
}
function drawHelp() {
  panel(W / 2 - 330, 150, 660, 430);
  hudText('HOW TO FLY', W / 2, 192, 34, '#ffd34d', 'center', 900);
  const lines = [
    'Mouse — steer (move to bank and climb/dive)',
    'Mouse wheel — throttle        Click — start / respawn',
    'Arrows or WASD — bank and pitch',
    'Shift / + — more power       Ctrl / − — less power',
    'B — air brake                 C — chase / cockpit camera',
    'F — flight-assist             P — pause      R — restart',
    'M — mute                      H — this help',
    '',
    'Thread all 12 numbered rings in order. Centre hits',
    'score most. Then line up with the amber-lit runway,',
    'slow below 112 kt, flare gently and touch down.',
    'Fast, steep or off-runway arrivals bend the aeroplane —',
    'Enter puts you back in the air for −150 points.',
  ];
  lines.forEach((line, i) => hudText(line, W / 2 - 300, 238 + i * 27, 20, '#eaf6ff', 'left', 600));
}
function bigButton(y, text) {
  const w = 420;
  roundRect(W / 2 - w / 2, y, w, 66, 16);
  ctx.fillStyle = '#ffb400';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.stroke();
  hudText(text, W / 2, y + 34, 29, '#17324a', 'center', 900);
}
function drawTitle() {
  // Title plate over the live valley, plane in frame below it.
  panel(W / 2 - 470, 54, 940, 252);
  hudText('SKYLINE RINGS', W / 2, 126, 76, '#ffd34d', 'center', 900);
  hudText('12 target rings  ·  chase + cockpit views  ·  runway landing', W / 2, 182, 27, '#ffffff', 'center');
  hudText('Thread every numbered ring over the valley, then bring SR-12 home.', W / 2, 222, 22, '#cfe9ff', 'center', 600);
  hudText('Mouse steers · wheel throttle · Arrows/WASD fly · C camera · F assist', W / 2, 262, 21, '#aef3ff', 'center', 700);
  bigButton(498, '▶  TAKE OFF  (Enter / click)');
  hudText('H for full help · M mute · best score wins the valley cup', W / 2, 594, 19, '#ffffff', 'center', 700);
}
function drawOverlay() {
  if (S.mode === 'paused') {
    panel(W / 2 - 300, 250, 600, 230);
    hudText('PAUSED', W / 2, 318, 54, '#ffd34d', 'center', 900);
    hudText('P or click to keep flying · R to restart', W / 2, 382, 23, '#ffffff', 'center');
    hudText(`Rings ${S.hit}/12 · Score ${S.score} · ${formatTime(S.time)}`, W / 2, 428, 23, '#aef3ff', 'center');
  } else if (S.mode === 'crashed') {
    panel(W / 2 - 380, 230, 760, 270);
    hudText('✈  BENT AEROPLANE', W / 2, 300, 50, '#ff8a5c', 'center', 900);
    hudText(S.message || 'That arrival was not in the manual.', W / 2, 358, 24, '#ffffff', 'center');
    hudText(`Rings ${S.hit}/12 · Score ${S.score} · Time ${formatTime(S.time)}`, W / 2, 402, 23, '#aef3ff', 'center');
    bigButton(438, '↻  BACK IN THE AIR  (Enter)');
  } else if (S.mode === 'finished' && S.finish) {
    const f = S.finish;
    panel(W / 2 - 360, 120, 720, 470);
    hudText('🏆  COURSE COMPLETE!', W / 2, 182, 52, '#ffd34d', 'center', 900);
    hudText(`Grade ${f.grade} — ${f.rings}/12 rings threaded, landed safely`, W / 2, 238, 27, '#ffffff', 'center');
    const rows = [
      ['Ring points', String(f.score - f.timeBonus - f.landingBonus)],
      ['Time bonus', `+${f.timeBonus}  (${formatTime(f.time)})`],
      ['Landing bonus', `+${f.landingBonus}`],
      ['FINAL SCORE', String(f.score)],
    ];
    rows.forEach(([k, v], i) => {
      const y = 300 + i * 52;
      const last = i === rows.length - 1;
      hudText(k, W / 2 - 272, y, last ? 30 : 24, last ? '#ffd34d' : '#cfe9ff', 'left', last ? 900 : 700);
      hudText(v, W / 2 + 272, y, last ? 36 : 24, last ? '#ffd34d' : '#ffffff', 'right', last ? 900 : 700);
    });
    bigButton(512, '↻  FLY IT AGAIN  (Enter)');
  }
}
function render() {
  updateCamera(SHOT !== '');
  const project = projector();
  drawSky();
  drawMountains();
  drawGround(project);
  drawRunway(project);
  drawTownAndTrees(project);
  drawClouds(project);
  drawRings(project);
  drawParticles(project);
  if (S.view === 'cockpit' && S.mode !== 'title') drawCockpit();
  else drawPlane(project);
  if (S.mode === 'title') drawTitle();
  else {
    drawHUD(project);
    drawOverlay();
  }
}

// ------------------------------------------------------------- shot scenes
// Deterministic poses for the four screenshots: real renders of this code.
function poseShot(name) {
  newRun();
  const p = S.plane;
  if (name === 'cover') {
    // Banking toward ring 5 over the town, HUD lit, rings ahead.
    S.next = 4; S.hit = 4; S.score = 2860; S.time = 64;
    rings.forEach((r, i) => { r.state = i < 4 ? 'hit' : 'open'; });
    Object.assign(p, { x: rings[4].x - 78, y: rings[4].y + 20, z: rings[4].z - 320, heading: 0.17, pitch: 0.05, bank: 0.34, speed: 57, throttle: 0.8, vy: 3 });
    say('Ring 4 threaded! +720 — next is ring 5.', 99);
  } else if (name === 'cockpit') {
    S.view = 'cockpit';
    S.next = 7; S.hit = 7; S.score = 5120; S.time = 108;
    rings.forEach((r, i) => { r.state = i < 7 ? 'hit' : 'open'; });
    Object.assign(p, { x: rings[7].x - 18, y: rings[7].y + 8, z: rings[7].z - 300, heading: 0.04, pitch: 0.03, bank: -0.14, speed: 55, throttle: 0.76, vy: 1.6 });
    say('Ring 7 threaded! +690 — next is ring 8.', 99);
  } else if (name === 'title') {
    S.mode = 'title';
    Object.assign(p, { x: -30, y: 178, z: 120, heading: 0.06, pitch: 0.03, bank: 0.18, speed: 54, throttle: 0.74, vy: 2 });
  } else if (name === 'win') {
    S.next = RING_COUNT; S.hit = 12; S.score = 6910; S.time = 168;
    rings.forEach((r) => { r.state = 'hit'; });
    Object.assign(p, { x: 0, y: 9, z: RUNWAY.z0 + 330, heading: 0, pitch: -0.02, bank: 0, speed: 38, throttle: 0.3, vy: -2 });
    finishRun(true);
    S.finish.time = 168;
  }
  S.prop = 0.7;
  updateCamera(true);
  render();
}

// ---------------------------------------------------------------- self-test
// ?test=1 flies a whole run on flight-assist through the real physics,
// then checks keyboard, mouse, camera, pause, crash/respawn and restart.
function runTests() {
  const results = [];
  const check = (name, ok) => results.push({ name, ok: !!ok });
  newRun();
  S.assist = true;
  let steps = 0;
  while (S.mode === 'flying' && steps < 30000) { step(1 / 30); steps++; }
  check('autopilot threads all 12 rings', S.hit === 12);
  results.push({ name: `full run: ${S.time.toFixed(1)}s, score ${S.score}, grade ${S.finish ? S.finish.grade : '-'}`, ok: true });
  check('autopilot lands and finishes', S.mode === 'finished' && S.finish && S.finish.landed);
  check('finish has a grade and score', S.finish && S.finish.grade && S.finish.score > 5000);
  check('run takes a sane time', S.time > 60 && S.time < 420);
  // Keyboard steering.
  newRun();
  dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  for (let i = 0; i < 40; i++) step(1 / 30);
  check('ArrowRight banks right', S.plane.bank > 0.3);
  dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight' }));
  dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
  for (let i = 0; i < 40; i++) step(1 / 30);
  check('ArrowUp climbs', S.plane.pitch > 0.15 && S.plane.vy > 0);
  dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp' }));
  // Mouse steering: pointer right of centre banks right.
  newRun();
  const rect = canvas.getBoundingClientRect();
  canvas.dispatchEvent(new PointerEvent('pointermove', {
    clientX: rect.left + rect.width * 0.85,
    clientY: rect.top + rect.height * 0.5,
    bubbles: true,
  }));
  for (let i = 0; i < 40; i++) step(1 / 30);
  check('mouse right banks right', S.plane.bank > 0.25);
  // Wheel throttle, camera, pause, assist toggle.
  const before = S.plane.throttle;
  canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
  check('wheel raises throttle', S.plane.throttle > before);
  dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }));
  check('C switches to cockpit', S.view === 'cockpit');
  dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }));
  dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
  check('P pauses', S.mode === 'paused');
  dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
  check('P resumes', S.mode === 'flying');
  dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }));
  check('F toggles flight-assist', S.assist === true);
  // Crash and respawn, then restart resets everything.
  S.assist = false;
  S.plane.y = terrainHeight(S.plane.x, S.plane.z) + 2;
  S.plane.vy = -30;
  S.plane.pitch = -0.4;
  step(1 / 30);
  check('hard ground contact crashes', S.mode === 'crashed');
  dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  check('Enter respawns in the air', S.mode === 'flying' && S.plane.y > 100);
  dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
  check('R restarts at ring 1', S.mode === 'flying' && S.next === 0 && S.score === 0 && S.hit === 0);
  // HUD numbers are the brief's three: altitude, speed, heading.
  const p = S.plane;
  check('HUD altitude/speed/heading sane',
    p.y * 3.281 > 300 && p.speed * 1.944 > 60 &&
    ((p.heading * 180 / Math.PI) % 360 + 360) % 360 < 360);
  const passed = results.filter((r) => r.ok).length;
  window.__testResults = results;
  document.title = `TEST ${passed}/${results.length}`;
  document.body.dataset.test = `${passed}/${results.length}`;
  const pre = document.createElement('pre');
  pre.id = 'test-output';
  pre.textContent = results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}`).join('\n')
    + `\nTEST ${passed}/${results.length}`;
  document.body.appendChild(pre);
  poseShot('cover');
}

// --------------------------------------------------------------------- boot
window.__game = { S, rings, RUNWAY, step, newRun, poseShot };
if (SHOT || TEST) {
  // Screenshot/test framing: canvas at its native 1280x800, no page chrome.
  document.getElementById('wrap').style.cssText = 'width:1280px;padding:0';
  document.getElementById('hint').style.display = 'none';
  canvas.style.borderRadius = '0';
}
if (TEST) {
  runTests();
} else if (SHOT) {
  poseShot(SHOT);
} else {
  S.mode = 'title';
  render();
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (S.mode === 'title') {
      // Gentle idle: the valley drifts past behind the title plate.
      S.time += dt;
      S.prop += dt * 30;
      S.plane.z += dt * 26;
      S.plane.bank = Math.sin(S.time * 0.5) * 0.16;
      if (S.plane.z > 2400) { S.plane.z = 60; }
    } else {
      step(dt);
    }
    engineSound();
    render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
