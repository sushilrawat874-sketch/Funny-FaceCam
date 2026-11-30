import { FaceLandmarker, FilesetResolver } from './vendor/vision_bundle.mjs';

const $ = (id) => document.getElementById(id);
const video = $('cam');
const canvas = $('view');
const ctx = canvas.getContext('2d');
const lens = document.createElement('canvas');
const lctx = lens.getContext('2d');
const TAU = Math.PI * 2;

// Each funny face: the button picture, what flies out of an open mouth, and how to draw it.
const MASKS = [
  { id: 'clown',    icon: '🤡', spray: ['🎈', '🎉', '🍭'], draw: clown },
  { id: 'bunny',    icon: '🐰', spray: ['🥕', '🌸'],       draw: bunny },
  { id: 'cat',      icon: '🐱', spray: ['🐟', '🧶'],       draw: cat },
  { id: 'dog',      icon: '🐶', spray: ['🦴', '🎾'],       draw: dog },
  { id: 'crown',    icon: '👑', spray: ['💖', '⭐', '🦄'], draw: crown },
  { id: 'glasses',  icon: '🤓', spray: ['⭐', '💫'],       draw: glasses },
  { id: 'pirate',   icon: '☠️', spray: ['💰', '🦜'],       draw: pirate },
  { id: 'googly',   icon: '👀', spray: ['💫', '🌀'],       draw: googly },
  { id: 'bigeyes',  icon: '😳', spray: ['🌈', '✨'],       draw: bigEyes },
  { id: 'bigmouth', icon: '👄', spray: ['🍭', '🍩', '🍓'], draw: bigMouth },
];

let current = MASKS[0];
let landmarker = null;
let faces = [];
let particles = [];
let running = false;
let paused = false;
let lastVideoTime = -1;
let lastFrame = 0;
let lastSeen = 0;
let lastSpray = 0;
let shot = null;
let audio = null;

// Small status object, handy when checking the app from the browser console.
const status = (window.__funnyFace = { frames: 0, faces: 0, model: 'loading', error: null });

/* ------------------------------------------------------------------ */
/* Sounds                                                              */
/* ------------------------------------------------------------------ */

function beep(freq, dur = 0.12, type = 'sine', when = 0, gain = 0.18) {
  if (!audio) return;
  const t = audio.currentTime + when;
  const osc = audio.createOscillator();
  const g = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(freq * 1.5, t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g).connect(audio.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

/* ------------------------------------------------------------------ */
/* Face tracking model                                                 */
/* ------------------------------------------------------------------ */

async function loadModel() {
  const files = await FilesetResolver.forVisionTasks('./vendor/wasm');
  const make = (delegate) =>
    FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: './vendor/face_landmarker.task', delegate },
      runningMode: 'VIDEO',
      numFaces: 2,
    });
  try {
    landmarker = await make('GPU');
  } catch (err) {
    landmarker = await make('CPU');
  }
  status.model = 'ready';
  $('loading').hidden = true;
}

const modelReady = loadModel().catch((err) => {
  status.model = 'failed';
  status.error = String(err);
  $('loading').hidden = true;
  console.error(err);
});

/* ------------------------------------------------------------------ */
/* Start, camera                                                       */
/* ------------------------------------------------------------------ */

async function start() {
  const btn = $('startBtn');
  const msg = $('startMsg');
  btn.classList.add('busy');
  msg.textContent = '';
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
  } catch (err) { /* sound is optional */ }

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw Object.assign(new Error('insecure'), { name: 'InsecureError' });
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
  } catch (err) {
    btn.classList.remove('busy');
    status.error = String(err);
    msg.textContent =
      err.name === 'InsecureError'
        ? 'For grown-ups: the camera only works over https. Open this app from its https link.'
        : err.name === 'NotAllowedError'
        ? 'For grown-ups: the camera is blocked. Allow camera access for this page, then tap play again.'
        : 'For grown-ups: no camera was found on this device.';
    return;
  }

  $('start').hidden = true;
  $('controls').hidden = false;
  $('loading').hidden = status.model !== 'loading';
  running = true;
  lastSeen = performance.now();
  resize();
  beep(520, 0.1);
  beep(780, 0.16, 'sine', 0.1);
  try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch (err) { /* optional */ }
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

/* ------------------------------------------------------------------ */
/* Face geometry                                                       */
/* ------------------------------------------------------------------ */

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// Turns the tracker's landmarks into screen positions (mirrored like a selfie).
function toFace(lm, v) {
  const P = (i) => ({ x: v.cw - (v.ox + lm[i].x * v.dw), y: v.oy + lm[i].y * v.dh });
  const eyeA = mid(P(33), P(133));   // shows on the right of the screen
  const eyeB = mid(P(362), P(263));  // shows on the left of the screen
  const w = dist(P(234), P(454));
  const lipTop = P(13);
  const lipBot = P(14);
  return {
    w,
    ang: Math.atan2(eyeA.y - eyeB.y, eyeA.x - eyeB.x),
    ed: dist(eyeA, eyeB) / w,
    eyeA, eyeB,
    eyeMid: mid(eyeA, eyeB),
    nose: P(1),
    top: P(10),
    chin: P(152),
    lipTop, lipBot,
    mouth: mid(lipTop, lipBot),
    upperLip: mid(P(2), P(0)),
    open: dist(lipTop, lipBot) / w,
  };
}

/* ------------------------------------------------------------------ */
/* Drawing helpers. Inside local(), 1 unit = one face width.           */
/* ------------------------------------------------------------------ */

function local(f, anchor, fn) {
  ctx.save();
  ctx.translate(anchor.x, anchor.y);
  ctx.rotate(f.ang);
  ctx.scale(f.w, f.w);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  fn();
  ctx.restore();
}

function dot(x, y, r, fill) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
}

function oval(x, y, rx, ry, rot, fill, stroke, lw) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rot, 0, TAU);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function poly(points, fill, stroke, lw) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function shiny(x, y, r, color) {
  dot(x, y, r, color);
  dot(x - r * 0.35, y - r * 0.35, r * 0.26, 'rgba(255,255,255,.75)');
}

function whiskers(color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.014;
  for (const s of [-1, 1]) {
    for (const dy of [-0.07, 0, 0.07]) {
      ctx.beginPath();
      ctx.moveTo(s * 0.11, 0.04 + dy * 0.4);
      ctx.lineTo(s * 0.44, 0.04 + dy * 1.7);
      ctx.stroke();
    }
  }
}

// Emoji are drawn unscaled so they never come out mirrored or blurry.
function emoji(f, anchor, lx, ly, size, ch, rot = 0) {
  ctx.save();
  ctx.translate(anchor.x, anchor.y);
  ctx.rotate(f.ang);
  ctx.translate(lx * f.w, ly * f.w);
  ctx.rotate(rot);
  ctx.font = `${Math.max(4, size * f.w)}px serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(ch, 0, 0);
  ctx.restore();
}

// Fun-house mirror: blows up a round patch of the picture with soft edges.
function magnify(p, r, zoom) {
  const d = Math.ceil((r * 2) / 16) * 16;
  if (d < 16) return;
  if (lens.width !== d) { lens.width = d; lens.height = d; }
  const src = d / 2 / zoom;
  lctx.globalCompositeOperation = 'copy';
  lctx.drawImage(canvas, p.x - src, p.y - src, src * 2, src * 2, 0, 0, d, d);
  lctx.globalCompositeOperation = 'destination-in';
  const g = lctx.createRadialGradient(d / 2, d / 2, d * 0.3, d / 2, d / 2, d / 2);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  lctx.fillStyle = g;
  lctx.fillRect(0, 0, d, d);
  ctx.drawImage(lens, p.x - d / 2, p.y - d / 2);
}

/* ------------------------------------------------------------------ */
/* The funny faces                                                     */
/* ------------------------------------------------------------------ */

function clown(f) {
  const colors = ['#ff3b3b', '#ff9a1f', '#ffe14d', '#3ecf5a', '#35a7ff', '#8f5bff', '#ff5fa2'];
  local(f, f.top, () => {
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI + (i / 10) * Math.PI;
      const x = 0.56 * Math.cos(a);
      const y = 0.1 + 0.5 * Math.sin(a);
      shiny(x, y, 0.16, colors[i % colors.length]);
    }
  });
  local(f, f.nose, () => {
    dot(-0.3, 0.06, 0.09, 'rgba(255,90,140,.55)');
    dot(0.3, 0.06, 0.09, 'rgba(255,90,140,.55)');
    shiny(0, 0, 0.12, '#f4212e');
  });
}

function bunny(f) {
  local(f, f.top, () => {
    ctx.translate(0, -0.1);
    for (const s of [-1, 1]) {
      oval(s * 0.2, -0.36, 0.115, 0.4, s * 0.16, '#ffffff', '#d9d9d9', 0.014);
      oval(s * 0.2, -0.34, 0.055, 0.3, s * 0.16, '#ffb3c9');
    }
  });
  local(f, f.nose, () => {
    whiskers('#2b2b2b');
    oval(0, 0, 0.07, 0.05, 0, '#ff8fb3');
  });
  local(f, f.lipTop, () => {
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#c9c9c9';
    ctx.lineWidth = 0.008;
    for (const x of [-0.064, 0.004]) {
      ctx.beginPath();
      ctx.rect(x, -0.01, 0.06, 0.1);
      ctx.fill();
      ctx.stroke();
    }
  });
}

function cat(f) {
  local(f, f.top, () => {
    ctx.translate(0, -0.05);
    for (const s of [-1, 1]) {
      poly([[s * 0.48, 0.1], [s * 0.38, -0.38], [s * 0.1, -0.08]], '#f5a04a', '#c9762a', 0.014);
      poly([[s * 0.41, 0.0], [s * 0.36, -0.26], [s * 0.19, -0.07]], '#ffc2d4');
    }
  });
  local(f, f.nose, () => {
    whiskers('#2b2b2b');
    poly([[-0.055, -0.03], [0.055, -0.03], [0, 0.04]], '#ff7fa8', '#d85a85', 0.008);
    ctx.strokeStyle = '#2b2b2b';
    ctx.lineWidth = 0.012;
    ctx.beginPath();
    ctx.moveTo(0, 0.04);
    ctx.lineTo(0, 0.075);
    ctx.moveTo(-0.07, 0.07);
    ctx.quadraticCurveTo(-0.035, 0.115, 0, 0.075);
    ctx.quadraticCurveTo(0.035, 0.115, 0.07, 0.07);
    ctx.stroke();
  });
}

function dog(f) {
  local(f, f.top, () => {
    for (const s of [-1, 1]) {
      oval(s * 0.52, 0.2, 0.16, 0.38, -s * 0.28, '#8a5a2b', '#6b431d', 0.014);
      oval(s * 0.53, 0.24, 0.08, 0.26, -s * 0.28, '#a9743d');
    }
  });
  if (f.open > 0.05) {
    const len = Math.min(0.34, 0.1 + f.open * 1.4);
    local(f, f.lipBot, () => {
      oval(0, len * 0.45, 0.085, len * 0.6, 0, '#ff6f91', '#e04a70', 0.01);
      ctx.strokeStyle = '#e04a70';
      ctx.lineWidth = 0.01;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, len * 0.7);
      ctx.stroke();
    });
  }
  local(f, f.nose, () => {
    oval(0, 0, 0.105, 0.078, 0, '#1c1c1c');
    oval(-0.035, -0.03, 0.03, 0.018, -0.4, 'rgba(255,255,255,.7)');
  });
}

function crown(f, t) {
  local(f, f.top, () => {
    ctx.translate(0, -0.1);
    const g = ctx.createLinearGradient(0, -0.46, 0, 0);
    g.addColorStop(0, '#fff07a');
    g.addColorStop(1, '#ffb400');
    poly(
      [[-0.36, 0], [-0.42, -0.38], [-0.2, -0.2], [0, -0.48], [0.2, -0.2], [0.42, -0.38], [0.36, 0]],
      g, '#c98a00', 0.016
    );
    shiny(0, -0.12, 0.05, '#ff3b7f');
    shiny(-0.21, -0.09, 0.036, '#3bc9ff');
    shiny(0.21, -0.09, 0.036, '#7be04d');
    for (const [x, y] of [[-0.42, -0.38], [0, -0.48], [0.42, -0.38]]) shiny(x, y, 0.035, '#fff3b0');
  });
  const spots = [[-0.62, -0.25], [0.64, -0.1], [-0.55, 0.45], [0.58, 0.55], [0.1, -0.75]];
  spots.forEach(([x, y], i) => {
    const s = 0.5 + 0.5 * Math.sin(t * 4 + i * 1.7);
    emoji(f, f.top, x, y, 0.06 + 0.12 * s, '✨');
  });
}

function glasses(f) {
  local(f, f.eyeMid, () => {
    const x = f.ed / 2;
    const r = 0.17;
    ctx.strokeStyle = '#7a2cff';
    ctx.lineWidth = 0.04;
    ctx.beginPath();
    ctx.moveTo(-x + r, 0);
    ctx.quadraticCurveTo(0, -0.07, x - r, 0);
    ctx.moveTo(-x - r, -0.02);
    ctx.lineTo(-0.52, -0.06);
    ctx.moveTo(x + r, -0.02);
    ctx.lineTo(0.52, -0.06);
    ctx.stroke();
    for (const s of [-1, 1]) {
      oval(s * x, 0, r, r, 0, 'rgba(160,220,255,.28)', '#7a2cff', 0.04);
      ctx.strokeStyle = 'rgba(255,255,255,.8)';
      ctx.lineWidth = 0.02;
      ctx.beginPath();
      ctx.arc(s * x, 0, r * 0.68, Math.PI * 1.1, Math.PI * 1.4);
      ctx.stroke();
    }
  });
  local(f, f.upperLip, () => {
    ctx.fillStyle = '#3b2412';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, -0.035);
      ctx.bezierCurveTo(s * 0.12, -0.1, s * 0.26, -0.01, s * 0.33, -0.11);
      ctx.bezierCurveTo(s * 0.32, 0.07, s * 0.12, 0.08, 0, 0.03);
      ctx.fill();
    }
  });
}

function pirate(f) {
  local(f, f.eyeMid, () => {
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.moveTo(-0.52, 0.085);
    ctx.lineTo(0.5, -0.19);
    ctx.stroke();
    oval(-f.ed / 2, 0.01, 0.135, 0.115, 0, '#111');
  });
  local(f, f.top, () => {
    ctx.translate(0, -0.06);
    ctx.fillStyle = '#1b1b1f';
    ctx.beginPath();
    ctx.ellipse(0, 0, 0.44, 0.42, 0, Math.PI, TAU);
    ctx.fill();
    oval(0, 0, 0.68, 0.1, 0, '#1b1b1f', '#f2c230', 0.02);
  });
  emoji(f, f.top, 0, -0.27, 0.24, '☠️');
}

function googly(f, t) {
  local(f, f.eyeMid, () => {
    const gx = Math.sin(f.ang);
    const gy = Math.cos(f.ang);
    for (const s of [-1, 1]) {
      const x = (s * f.ed) / 2;
      oval(x, 0, 0.15, 0.15, 0, '#fff', '#222', 0.016);
      dot(
        x + gx * 0.07 + Math.sin(t * 9 + s) * 0.025,
        gy * 0.07 + Math.cos(t * 7 + s * 2) * 0.02,
        0.068,
        '#111'
      );
      dot(x + gx * 0.07 - 0.02, gy * 0.07 - 0.025, 0.018, '#fff');
    }
  });
}

function bigEyes(f) {
  magnify(f.eyeA, f.w * 0.21, 1.9);
  magnify(f.eyeB, f.w * 0.21, 1.9);
}

function bigMouth(f) {
  magnify(f.mouth, f.w * 0.32, 1.8);
}

/* ------------------------------------------------------------------ */
/* Things that fly out of an open mouth                                */
/* ------------------------------------------------------------------ */

function spray(f, now) {
  if (f.open < 0.13 || now - lastSpray < 70 || particles.length > 70) return;
  lastSpray = now;
  const list = current.spray;
  particles.push({
    x: f.mouth.x,
    y: f.mouth.y,
    vx: (Math.random() - 0.5) * f.w * 2.4,
    vy: -(0.5 + Math.random()) * f.w * 1.6,
    g: f.w * 3.2,
    size: f.w * (0.14 + Math.random() * 0.1),
    rot: Math.random() * TAU,
    vr: (Math.random() - 0.5) * 6,
    ch: list[Math.floor(Math.random() * list.length)],
    life: 1.7,
  });
}

function drawParticles(dt) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of particles) {
    p.life -= dt;
    p.vy += p.g * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rot += p.vr * dt;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 2));
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.font = `${p.size}px serif`;
    ctx.fillText(p.ch, 0, 0);
    ctx.restore();
  }
  particles = particles.filter((p) => p.life > 0 && p.y < canvas.height + 200);
}

/* ------------------------------------------------------------------ */
/* Main loop                                                           */
/* ------------------------------------------------------------------ */

function frame(now) {
  requestAnimationFrame(frame);
  if (!running || paused || video.readyState < 2 || !video.videoWidth) return;

  const dt = Math.min(0.05, (now - lastFrame) / 1000 || 0);
  lastFrame = now;
  const cw = canvas.width;
  const ch = canvas.height;
  const scale = Math.max(cw / video.videoWidth, ch / video.videoHeight);
  const dw = video.videoWidth * scale;
  const dh = video.videoHeight * scale;
  const v = { cw, ch, dw, dh, ox: (cw - dw) / 2, oy: (ch - dh) / 2 };

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.translate(cw, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, v.ox, v.oy, dw, dh);
  ctx.restore();

  if (landmarker && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    try {
      const res = landmarker.detectForVideo(video, now);
      faces = (res.faceLandmarks || []).map((lm) => toFace(lm, v));
    } catch (err) {
      status.error = String(err);
    }
  }

  const t = now / 1000;
  for (const f of faces) {
    current.draw(f, t);
    spray(f, now);
  }
  drawParticles(dt);

  if (faces.length) lastSeen = now;
  $('guide').hidden = !landmarker || now - lastSeen < 1500;
  status.frames++;
  status.faces = faces.length;
  status.mouthOpen = faces.length ? +faces[0].open.toFixed(3) : 0;
}

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

function buildMasks() {
  const row = $('masks');
  MASKS.forEach((m, i) => {
    const b = document.createElement('button');
    b.className = 'mask';
    b.textContent = m.icon;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-label', m.id);
    b.setAttribute('aria-selected', String(m === current));
    b.addEventListener('click', () => {
      current = m;
      particles = [];
      row.querySelectorAll('.mask').forEach((el) => el.setAttribute('aria-selected', String(el === b)));
      b.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      beep(420 + i * 55, 0.1, 'triangle');
    });
    row.appendChild(b);
  });
}

function snap() {
  if (!running || paused) return;
  beep(900, 0.07, 'square', 0, 0.1);
  beep(1300, 0.12, 'square', 0.08, 0.1);
  const flash = $('flash');
  flash.classList.remove('go');
  void flash.offsetWidth;
  flash.classList.add('go');
  canvas.toBlob((blob) => {
    if (!blob) return;
    shot = blob;
    $('photo').src = URL.createObjectURL(blob);
    $('preview').hidden = false;
    paused = true;
  }, 'image/jpeg', 0.92);
}

function closePreview() {
  $('preview').hidden = true;
  URL.revokeObjectURL($('photo').src);
  shot = null;
  paused = false;
  lastSeen = performance.now();
}

function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function save() {
  if (!shot) return;
  const file = new File([shot], `funny-face-${Date.now()}.jpg`, { type: 'image/jpeg' });
  beep(660, 0.1);
  beep(990, 0.18, 'sine', 0.1);
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] }); // on phones this offers "Save Image"
    } else {
      download(file);
    }
  } catch (err) {
    if (err.name === 'AbortError') return; // closed the share sheet, keep the photo up
    download(file);
  }
  closePreview();
}

buildMasks();
$('startBtn').addEventListener('click', start);
$('shutter').addEventListener('click', snap);
$('retake').addEventListener('click', () => { beep(380, 0.1, 'triangle'); closePreview(); });
$('save').addEventListener('click', save);
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', resize);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && running) {
    video.play().catch(() => {});
    if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
  }
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
requestAnimationFrame(frame);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

if (location.hash === '#auto') start(); // skips the play button, for testing on a computer
