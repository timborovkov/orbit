// The fixed scene behind the page: a planet (your business), satellites (agents) and warm
// figures (people). Scrolling moves the camera between one shot per section, and sections
// can borrow an agent by marking where it should go with a data-anchor element.
import { createPlanet } from './planet.js';

const TAU = Math.PI * 2;
export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const canvas = document.getElementById('scene');
const ctx = canvas.getContext('2d');
const planet = createPlanet(document.getElementById('planet'));
const sections = [...document.querySelectorAll('main section')];
const arc = document.getElementById('arc');
const parts = [...document.querySelectorAll('#parts li')];
const anchors = Object.fromEntries(
  [...document.querySelectorAll('[data-anchor]')].map((el) => [el.dataset.anchor, el]),
);

const PERSON = '255,201,174';
const agents = [
  { name: 'Maya', job: 'introductions', color: '213,185,255', phase: 3.4, speed: 0.2, size: 8 },
  { name: 'John', job: 'sales', color: '178,250,255', phase: 0.35, speed: 0.145, size: 9 },
  { name: 'Sarah', job: 'support', color: '169,192,255', phase: 1.75, speed: 0.11, size: 9 },
  { name: 'Nora', job: 'social', color: '243,166,255', phase: 5.5, speed: 0.17, size: 8 },
].map((agent) => ({ ...agent, angle: agent.phase, link: null, rest: 1, working: 0 }));

// What the page is showing. The interface writes this and the scene reads it.
export const stage = {
  paused: false,
  job: 1, // index of the agent whose story is playing
  step: 0, // where that agent is heading along the arc, 0 to 4
  mode: 'ask',
  written: 0,
  sent: 0,
  held: 0,
  onTally: () => {},
  onFrame: () => {},
};

const needs = [
  ['Needs a designer', 'Asking about pricing', 'Can’t log in', 'Has a question'],
  ['Wants to meet founders', 'Comparing tools', 'Invoice question', 'Mentioned you'],
  ['Looking for a co-founder', 'Needs a quote', 'How do I export?', 'Loves the update'],
];
// Golden-angle spread, so people surround the planet evenly without a visible grid.
const people = Array.from({ length: 28 }, (_, i) => ({
  angle: i * 2.39996 + 0.4,
  reach: 0.66 + 0.62 * ((i * 0.618) % 1),
  need: needs[Math.floor(i / 4) % 3][i % 4],
  agent: i % 4,
  met: 0,
  x: 0,
  y: 0,
}));

const stars = Array.from({ length: 170 }, (_, i) => ({
  x: (i * 0.754877) % 1,
  y: (i * 0.56984) % 1,
  size: 0.4 + ((i * 0.331) % 1) * 0.9,
  depth: 0.02 + ((i * 0.417) % 1) * 0.1,
}));

// x: planet centre and t: planet top, as shares of the viewport. r: radius as a share of `unit`.
// spread: how far orbits sit from the surface. k: how open the ellipse is.
const base = { spread: 1, k: 0.34, tilt: -0.38, people: 0, names: 0, rings: 1 };
const shot = (values) => ({ ...base, ...values });
const wideShots = [
  shot({ x: 0.74, t: 0.27, r: 0.23, spread: 0.92, people: 0.8, names: 1 }),
  shot({ x: 0.5, t: 0.87, r: 1.5, spread: 0.1, k: 1, tilt: 0, rings: 0 }),
  shot({ x: 0.1, t: 0.42, r: 0.36, spread: 1.3, k: 0.3, tilt: -0.3 }),
  shot({ x: 0.05, t: 0.15, r: 0.045 }),
  shot({ x: 0.5, t: 1.12, r: 1.2, spread: 0.1, k: 1, tilt: 0, rings: 0 }),
  shot({ x: 0.5, t: 0.76, r: 1.02, spread: 0.1, k: 1, tilt: 0, rings: 0 }),
];
const narrowShots = [
  shot({ x: 0.5, t: 0.2, r: 0.18, spread: 0.95, k: 0.42, people: 0.8, names: 1 }),
  shot({ x: 0.5, t: 0.93, r: 1.9, spread: 0.1, k: 1, tilt: 0, rings: 0 }),
  shot({ x: 1.3, t: 0.3, r: 0.45, spread: 0.8 }),
  shot({ x: 1.4, t: 0.2, r: 0.16 }),
  shot({ x: 0.5, t: 1.05, r: 1.9, spread: 0.1, k: 1, tilt: 0, rings: 0 }),
  shot({ x: 0.5, t: 0.84, r: 2.3, spread: 0.06, k: 1, tilt: 0, rings: 0 }),
];

let width = 0;
let height = 0;
let unit = 0;
let narrow = false;
let floor = 0; // where the opening copy starts on phones
let flow = 1; // eases to 0 while paused, so agents coast to a stop
let clock = 0;
let last = 0;
let intro = 0;
let travel = 0; // the working agent's place along the arc, chasing stage.step
let warp = 0; // scroll speed, which stretches the stars
let lastScroll = 0;
let gate = 0;
const pointer = { x: -1e4, y: -1e4, px: 0, py: 0, tx: 0, ty: 0 };

function resize() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  width = canvas.clientWidth;
  height = canvas.clientHeight;
  narrow = innerWidth <= 800;
  unit = narrow ? width : Math.min(height, width * 0.62);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  planet?.resize(width, height);
  // On phones the opening scene fills whatever room the copy leaves above it.
  const copy = document.querySelector('.hero .copy');
  floor = narrow ? copy.offsetTop : height;
  const room = floor - 84;
  narrowShots[0].r = Math.min(0.18, (room * 0.2) / width);
  narrowShots[0].t = (84 + room / 2) / height - (narrowShots[0].r * width) / height;
}

// 0 while the first section is pinned, 1 while the second is, easing in between.
function progress() {
  const view = innerHeight;
  let value = 0;
  for (let i = 1; i < sections.length; i++) {
    value += ease(clamp(1 - sections[i].getBoundingClientRect().top / view));
  }
  return reducedMotion.matches ? Math.round(value) : value;
}

function shotAt(p) {
  const shots = narrow ? narrowShots : wideShots;
  const i = Math.min(Math.floor(p), shots.length - 2);
  const out = {};
  for (const key in shots[i]) out[key] = mix(shots[i][key], shots[i + 1][key], p - i);
  out.cx = out.x * width + pointer.px * 14;
  out.radius = out.r * unit;
  out.cy = out.t * height + out.radius + pointer.py * 10;
  return out;
}

function onEllipse(shot, a, angle, k = shot.k) {
  const x = Math.cos(angle) * a;
  const y = Math.sin(angle) * a * k;
  const c = Math.cos(shot.tilt);
  const s = Math.sin(shot.tilt);
  return { x: shot.cx + x * c - y * s, y: shot.cy + x * s + y * c, front: Math.sin(angle) > 0 };
}

const orbitSize = (shot, i) => shot.radius * (1 + shot.spread * [0.45, 1.24, 1.6, 0.85][i]);
const near = (p, i) => ease(clamp(1 - Math.abs(p - i) * 1.5));

function anchorPoint(name) {
  const box = anchors[name].getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

function glow(x, y, radius, color, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, `rgba(${color},${alpha})`);
  g.addColorStop(0.18, `rgba(${color},${alpha * 0.46})`);
  g.addColorStop(0.4, `rgba(${color},${alpha * 0.14})`);
  g.addColorStop(0.7, `rgba(${color},${alpha * 0.025})`);
  g.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function drawPerson(x, y, size, alpha, met) {
  if (alpha < 0.01) return;
  if (met > 0.01) glow(x, y, size * 5, PERSON, 0.5 * met * alpha);
  ctx.fillStyle = `rgba(${PERSON},${alpha * mix(0.62, 1, met)})`;
  ctx.beginPath();
  ctx.arc(x, y - size * 0.55, size * 0.5, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y + size * 0.95, size * 0.85, Math.PI, TAU);
  ctx.fill();
}

function drawAgent(agent, x, y, size, alpha) {
  if (alpha < 0.01) return;
  const lively = mix(0.35, 1, flow);
  glow(x, y, size * 6, agent.color, 0.8 * alpha * lively);
  const body = ctx.createRadialGradient(x - size * 0.4, y - size * 0.45, size * 0.05, x, y, size);
  body.addColorStop(0, `rgba(255,255,255,${alpha})`);
  body.addColorStop(0.4, `rgba(${agent.color},${alpha})`);
  body.addColorStop(1, `rgba(${size > 16 ? '66,30,150' : agent.color},${alpha})`);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(x, y, size, 0, TAU);
  ctx.fill();
  // Up close an agent gets its own little orbit, echoing the logo.
  const close = clamp((size - 14) / 14);
  if (close > 0) {
    ctx.lineWidth = size * 0.07;
    ctx.strokeStyle = `rgba(${agent.color},${alpha * close})`;
    ctx.beginPath();
    ctx.ellipse(x, y, size * 1.7, size * 0.5, -0.38, -0.32, Math.PI + 0.32);
    ctx.stroke();
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.ellipse(x, y, size * 1.7, size * 0.5, -0.38, Math.PI + 0.62, TAU - 0.62);
    ctx.stroke();
    ctx.globalAlpha = 1;
    const t = clock * 1.3;
    const mx = Math.cos(t) * size * 1.7;
    const my = Math.sin(t) * size * 0.5;
    if (my > 0 || Math.abs(mx) > size) {
      ctx.fillStyle = `rgba(255,255,255,${alpha * close})`;
      ctx.beginPath();
      ctx.arc(x + mx * 0.929 + my * 0.371, y - mx * 0.371 + my * 0.929, size * 0.11, 0, TAU);
      ctx.fill();
    }
  }
}

function label(text, x, y, color, alpha, weight = 500) {
  if (alpha < 0.02) return;
  ctx.font = `${weight} ${narrow ? 13 : 15}px 'Mona Sans', Arial, sans-serif`;
  ctx.textAlign = 'center';
  const half = ctx.measureText(text).width / 2 + 10;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 5;
  ctx.strokeStyle = `rgba(3,3,19,${alpha * 0.8})`;
  ctx.fillStyle = `rgba(${color},${alpha})`;
  const tx = clamp(x, half, width - half);
  ctx.strokeText(text, tx, y);
  ctx.fillText(text, tx, y);
}

// A curved thread with a pulse running along it. `reach` grows the thread from a to b.
function thread(a, b, color, reach, alpha, pulse) {
  const bend = { x: (a.x + b.x) / 2 + (a.y - b.y) * 0.16, y: (a.y + b.y) / 2 + (b.x - a.x) * 0.16 };
  const at = (t) => ({
    x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * bend.x + t * t * b.x,
    y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * bend.y + t * t * b.y,
  });
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = `rgba(${color},${0.75 * alpha})`;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  for (let i = 1; i <= 24; i++) {
    const q = at((i / 24) * reach);
    ctx.lineTo(q.x, q.y);
  }
  ctx.stroke();
  if (pulse !== null) {
    const q = at(pulse);
    glow(q.x, q.y, 13, '255,255,255', alpha);
    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.beginPath();
    ctx.arc(q.x, q.y, 2.6, 0, TAU);
    ctx.fill();
  }
}

// The path behind an agent glows, then fades to a faint guide line. A conic gradient does
// this in one stroke; its stops are the screen angles of evenly spaced points on the ellipse.
function orbitPaint(shot, i, alpha, trailStrength) {
  const a = orbitSize(shot, i);
  const { color, angle } = agents[i];
  const stops = [];
  for (let s = 0; s <= 48; s++) {
    const back = s === 48 ? TAU - 0.001 : (s / 48) * TAU;
    const q = onEllipse(shot, a, angle - back);
    const turn = Math.atan2(q.y - shot.cy, q.x - shot.cx) / TAU;
    const trail = Math.max(0, 1 - back / 2.6) ** 2 * mix(0.3, 1, flow) * trailStrength;
    stops.push([((turn % 1) + 1) % 1, `rgba(${color},${alpha * (0.15 + trail * 0.8)})`]);
  }
  const paint = ctx.createConicGradient(0, shot.cx, shot.cy);
  stops.sort((m, n) => m[0] - n[0]).forEach(([at, tint]) => paint.addColorStop(at, tint));
  return paint;
}

function drawOrbit(shot, i, front, paint) {
  const a = orbitSize(shot, i);
  ctx.lineWidth = narrow ? 1.3 : 1.7;
  ctx.strokeStyle = paint;
  ctx.beginPath();
  ctx.ellipse(
    shot.cx,
    shot.cy,
    a,
    a * shot.k,
    shot.tilt,
    front ? 0 : Math.PI,
    front ? Math.PI : TAU,
  );
  ctx.stroke();
}

// Each agent reaches for a nearby person it can help, preferring one under the pointer.
function updateLinks(dt, points, active) {
  agents.forEach((agent, i) => {
    if (agent.link) {
      agent.link.age += dt;
      // Let go when the agent passes behind the planet.
      if (points[i].hidden) agent.link.age = Math.max(agent.link.age, 4.1);
      if (agent.link.age > 1) agent.link.person.met = Math.min(1, agent.link.person.met + dt * 2);
      if (agent.link.age > 4.6) {
        agent.link = null;
        agent.rest = 0.5 + i * 0.35;
      }
      return;
    }
    // Phones only have room for one conversation at a time.
    if (narrow && agents.some((other) => other.link)) return;
    agent.rest -= dt;
    if (agent.rest > 0 || !active || points[i].hidden) return;
    let best = null;
    let score = Infinity;
    for (const person of people) {
      if (person.agent !== i || person.met > 0.05 || !person.visible) continue;
      const toPointer = Math.hypot(person.x - pointer.x, person.y - pointer.y);
      const s =
        Math.hypot(person.x - points[i].x, person.y - points[i].y) - (toPointer < 130 ? 900 : 0);
      if (s < score) {
        score = s;
        best = person;
      }
    }
    if (best) agent.link = { person: best, age: 0 };
  });
  for (const person of people) {
    if (!agents.some((a) => a.link?.person === person))
      person.met = Math.max(0, person.met - dt * 0.09);
  }
}

// Stars stretch along the direction of travel: outward on arrival, vertically on scroll.
function drawStars(p, cx, cy, arrive) {
  const rush = (1 - arrive) * 0.9;
  for (const star of stars) {
    const x = star.x * width + pointer.px * star.depth * 60;
    const y = ((((star.y - p * star.depth) % 1) + 1) % 1) * height;
    const twinkle = 0.45 + 0.3 * Math.sin(clock * 1.4 + star.x * 60);
    const size = star.size * 1.5;
    const dx = (x - cx) * rush * star.size * 0.5;
    const dy = (y - cy) * rush * star.size * 0.5 + warp * star.depth * 9;
    if (Math.abs(dx) + Math.abs(dy) < 2) {
      ctx.fillStyle = `rgba(214,206,255,${twinkle})`;
      ctx.fillRect(x, y, size, size);
      continue;
    }
    ctx.strokeStyle = `rgba(214,206,255,${twinkle * 0.8})`;
    ctx.lineWidth = size;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
  }
}

/* What an agent can do ---------------------------------------------------- */

// Matches the arc the step buttons sit on in CSS.
function arcPoint(step) {
  const box = arc.getBoundingClientRect();
  const rise = narrow ? 34 : innerHeight <= 720 ? 40 : 58;
  const d = (step - 2) / 2;
  return {
    x: box.left + box.width * (narrow ? 0.06 + step * 0.22 : 0.08 + step * 0.21),
    y: box.top + d * d * rise,
  };
}

function drawArc(weight) {
  if (weight < 0.02) return;
  const { color } = agents[stage.job];
  const line = (from, to, style, size) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = size;
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const q = arcPoint(mix(from, to, i / 40));
      if (i) ctx.lineTo(q.x, q.y);
      else ctx.moveTo(q.x, q.y);
    }
    ctx.stroke();
  };
  line(-0.4, 4.4, `rgba(189,183,220,${0.28 * weight})`, 1.5);
  if (travel > 0) line(0, travel, `rgba(${color},${0.9 * weight})`, 3);
  for (let i = 0; i < 5; i++) {
    const q = arcPoint(i);
    const done = clamp(travel - i + 1);
    ctx.fillStyle = `rgba(3,3,19,${weight})`;
    ctx.strokeStyle = `rgba(${done > 0.95 ? color : '189,183,220'},${weight * mix(0.55, 1, done)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(q.x, q.y, 6, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }
}

// Light falls from the agent onto the page it is working on.
function drawBeam(from, weight) {
  const page = document.querySelector('#stories article.on li.on .sheet');
  if (!page || weight < 0.3) return;
  const target = page.matches('.chat') ? page.firstElementChild : page;
  const box = target.getBoundingClientRect();
  const { color } = agents[stage.job];
  const top = from.y + from.size;
  const beam = ctx.createLinearGradient(0, top, 0, box.top + 20);
  beam.addColorStop(0, `rgba(${color},${0.42 * weight})`);
  beam.addColorStop(1, `rgba(${color},${0.03 * weight})`);
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(from.x - 3, top);
  ctx.lineTo(from.x + 3, top);
  ctx.lineTo(box.right - 20, box.top + 8);
  ctx.lineTo(box.left + 20, box.top + 8);
  ctx.fill();
}

/* Inside an agent --------------------------------------------------------- */

// Every part that docks gets a line to the agent, and a moon in its orbit.
function drawParts(core, weight) {
  if (weight < 0.05) return;
  const { color } = agents[1];
  let docked = 0;
  parts.forEach((part, i) => {
    part.dock =
      (part.dock ?? 0) +
      ((part.classList.contains('on') ? 1 : 0) - (part.dock ?? 0)) *
        (reducedMotion.matches ? 1 : 0.09);
    docked += part.dock;
    if (part.dock < 0.02) return;
    const angle = clock * 0.5 + (i / 8) * TAU;
    const reach = core.size * (1.95 + (i % 3) * 0.24);
    const moon = {
      x: core.x + Math.cos(angle) * reach,
      y: core.y + Math.sin(angle) * reach,
    };
    glow(moon.x, moon.y, 18, PERSON, 0.6 * part.dock * weight);
    ctx.fillStyle = `rgba(${PERSON},${part.dock * weight})`;
    ctx.beginPath();
    ctx.arc(moon.x, moon.y, narrow ? 3 : 4.5, 0, TAU);
    ctx.fill();
    if (narrow) return;
    const icon = part.firstElementChild.getBoundingClientRect();
    const side = i < 4 ? 1 : -1;
    const start = { x: icon.left + icon.width / 2 + side * 42, y: icon.top + icon.height / 2 };
    const toward = Math.atan2(start.y - core.y, start.x - core.x);
    const end = {
      x: core.x + Math.cos(toward) * core.size * 2.7,
      y: core.y + Math.sin(toward) * core.size * 2.7,
    };
    const spark = (clock * 0.45 + i * 0.37) % 1;
    thread(start, end, color, part.dock, part.dock * weight * 0.8, part.dock > 0.9 ? spark : null);
  });
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = `rgba(${color},${0.22 * weight * clamp(docked / 3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(core.x, core.y, core.size * (1.95 + i * 0.24), 0, TAU);
    ctx.stroke();
  }
}

/* Control ----------------------------------------------------------------- */

const GATE = 0.5;
const STOP = GATE - 0.055;
let messages = [];
let sparks = [];
let nextMessage = 0;

function count(key) {
  stage[key]++;
  stage.onTally();
}

export function setMode(mode) {
  stage.mode = mode;
  stage.written = stage.sent = stage.held = 0;
  messages = [];
  nextMessage = 0;
  stage.onTally();
  requestFrame();
}

export const waiting = () => messages.filter((m) => m.state === 'waiting').length;

export function decide(approved) {
  const first = messages.find((m) => m.state === 'waiting');
  if (!first || stage.paused) return;
  first.state = approved ? 'approved' : 'rejected';
  stage.onTally();
  requestFrame();
}

function updateMessages(dt, active) {
  if (reducedMotion.matches) {
    // No stream to watch: settle each decision at once and keep one message in view.
    for (const m of messages) {
      if (m.state === 'approved') count('sent');
      if (m.state === 'rejected') count('held');
    }
    messages = messages.filter((m) => m.state === 'waiting');
    if (!messages.length) {
      messages.push({
        at: stage.mode === 'free' ? 0.8 : STOP,
        state: stage.mode === 'ask' ? 'waiting' : 'still',
        fade: 0,
        drop: 0,
      });
      count('written');
    }
    return;
  }
  if (!active) return;
  nextMessage -= dt;
  const queue = messages.filter((m) => m.at <= STOP + 0.001).length;
  if (nextMessage <= 0 && queue < (narrow ? 3 : 4)) {
    messages.push({ at: 0, state: 'moving', fade: 0, drop: 0 });
    nextMessage = stage.mode === 'ask' ? 1.5 : 1.05;
    count('written');
  }
  let ahead = Infinity;
  for (const m of messages) {
    if (m.state === 'rejected' || m.state === 'dissolved') {
      m.fade += dt * 1.8;
      m.drop += dt * 130 * (1 + m.fade);
      continue;
    }
    const passes = stage.mode === 'free' || m.state === 'approved' || m.at > STOP + 0.01;
    const limit = passes ? 1 : Math.min(STOP, ahead - (narrow ? 0.165 : 0.085));
    m.at = Math.min(Math.max(m.at, limit), m.at + dt * 0.3);
    if (!passes) ahead = m.at;
    if (m.state === 'moving' && !passes && m.at >= (stage.mode === 'ask' ? limit : STOP) - 0.001) {
      if (stage.mode === 'shadow') {
        m.state = 'dissolved';
        m.burst = true;
        count('held');
      } else {
        m.state = 'waiting';
        stage.onTally();
      }
    }
    if (m.at >= 1) {
      m.fade = 1;
      m.landed = true;
      count('sent');
    }
  }
  for (const m of messages)
    if (m.state === 'rejected' && !m.counted) ((m.counted = true), count('held'));
  landed = messages.some((m) => m.landed) ? 1 : Math.max(0, landed - dt * 1.2);
  messages = messages.filter((m) => m.fade < 1);
}

let landed = 0;

function drawMessages(from, weight, dt) {
  if (weight < 0.05) return;
  const to = anchorPoint('receiver');
  const y = to.y;
  drawPerson(to.x, y, narrow ? 17 : 32, weight, Math.max(0.25, landed));
  const start = from.x + from.size * 2.1;
  const end = to.x - (narrow ? 28 : 54);
  const wall = mix(start, end, GATE);
  const tall = narrow ? 34 : 62;

  ctx.setLineDash([2, 10]);
  ctx.lineCap = 'round';
  ctx.lineWidth = 2;
  ctx.strokeStyle = `rgba(189,183,220,${0.55 * weight})`;
  ctx.beginPath();
  ctx.moveTo(start, y);
  ctx.lineTo(end, y);
  ctx.stroke();
  ctx.setLineDash([]);

  // The gate: a wall in shadow, a narrow gap when you decide, wide open on its own.
  const passing = messages.some((m) => m.state === 'approved' && Math.abs(m.at - GATE) < 0.1);
  const want = stage.mode === 'free' ? 1 : passing ? 0.75 : stage.mode === 'ask' ? 0.16 : 0;
  gate += (want - gate) * (reducedMotion.matches ? 1 : 0.14);
  const tint =
    stage.mode === 'free' ? '178,250,255' : stage.mode === 'ask' ? '213,185,255' : PERSON;
  glow(wall, y, tall * 1.9, tint, 0.22 * weight);
  ctx.lineWidth = narrow ? 4 : 6;
  ctx.strokeStyle = `rgba(${tint},${weight})`;
  const gap = gate * tall * 0.72;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(wall, y + side * gap);
    ctx.lineTo(wall, y + side * (tall + gap * 0.5));
    ctx.stroke();
  }
  ctx.lineCap = 'butt';

  const w = narrow ? 11 : 19;
  for (const m of messages) {
    const x = mix(start, end, m.at);
    const alpha = weight * (1 - m.fade) * clamp(m.at * 12) * clamp((1 - m.at) * 14 + 0.1);
    if (m.burst) {
      m.burst = false;
      for (let i = 0; i < 22; i++)
        sparks.push({ x, y, vx: -30 - ((i * 53) % 90), vy: ((i * 97) % 200) - 100, life: 1 });
    }
    if (m.state === 'dissolved' || alpha < 0.02) continue;
    glow(x, y + m.drop, w * 2.6, agents[1].color, 0.5 * alpha);
    ctx.save();
    ctx.translate(x, y + m.drop);
    ctx.rotate(m.drop * 0.008);
    ctx.fillStyle = `rgba(246,243,255,${alpha})`;
    ctx.beginPath();
    ctx.roundRect(-w, -w * 0.7, w * 2, w * 1.4, w * 0.24);
    ctx.fill();
    ctx.strokeStyle = `rgba(66,30,150,${alpha})`;
    ctx.lineWidth = w * 0.13;
    ctx.beginPath();
    ctx.moveTo(-w * 0.82, -w * 0.46);
    ctx.lineTo(0, w * 0.16);
    ctx.lineTo(w * 0.82, -w * 0.46);
    ctx.stroke();
    ctx.restore();
  }
  for (const s of sparks) {
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.life -= dt * 1.3;
    ctx.fillStyle = `rgba(${agents[1].color},${clamp(s.life) * weight})`;
    ctx.fillRect(s.x, s.y, 3, 3);
  }
  sparks = sparks.filter((s) => s.life > 0);
}

/* Frame ------------------------------------------------------------------- */

function draw(dt, real) {
  const p = progress();
  const view = shotAt(p);
  const arrive = 1 - (1 - intro) ** 4;
  view.radius *= mix(0.05, 1, arrive);
  view.cy = mix(view.cy, view.t * height + view.r * unit, 1 - arrive);
  view.spread *= mix(5, 1, arrive);

  ctx.clearRect(0, 0, width, height);
  drawStars(p, view.cx, view.cy, arrive);
  planet?.render(view.cx, view.cy, view.radius, clock);

  const work = arc.hidden ? 0 : near(p, 1);
  const core = near(p, 3);
  const control = near(p, 4);
  const finale = near(p, 5);
  const step = 1 - Math.exp(-real * 5);
  travel += (stage.step - travel) * (reducedMotion.matches ? 1 : step);

  const points = agents.map((agent, i) => {
    const orbit = onEllipse(view, orbitSize(view, i), agent.angle);
    let size = agent.size * (narrow ? 0.85 : 1);
    if (finale > 0) {
      // Seen from the surface: satellites rise over the horizon and set again.
      const span = narrow ? 0.3 : 0.75;
      const sweep = (((agent.angle * 0.5 + i * 0.7) % 2) + 2) % 2;
      const a = -Math.PI / 2 + (sweep - 1) * span;
      const reach = view.radius * (1.035 + i * (narrow ? 0.022 : 0.04));
      orbit.x = mix(orbit.x, view.cx + Math.cos(a) * reach, finale);
      orbit.y = mix(orbit.y, view.cy + Math.sin(a) * reach, finale);
      orbit.front ||= finale > 0.5;
    }
    const go = (target, weight, grown) => {
      orbit.x = mix(orbit.x, target.x, weight);
      orbit.y = mix(orbit.y, target.y, weight);
      orbit.front ||= weight > 0.1;
      size = mix(size, grown, weight);
    };
    // The agent whose story is playing flies in to the arc; the previous one leaves.
    agent.working +=
      ((stage.job === i ? 1 : 0) - agent.working) * (reducedMotion.matches ? 1 : step);
    if (work > 0) {
      const spot = arcPoint(travel);
      const aside = { x: spot.x, y: spot.y - height * 0.7 };
      go(
        stage.job === i ? spot : aside,
        work * (stage.job === i ? agent.working : 1),
        narrow ? 13 : 19,
      );
    }
    const hover = Math.sin(clock * 0.9) * 5;
    if (i === 1 && core > 0) {
      const target = anchorPoint('core');
      go(
        { x: target.x, y: target.y + hover },
        core,
        narrow ? Math.min(34, anchors.core.offsetHeight / 5.4) : Math.min(64, height * 0.075),
      );
    }
    if (i === 1 && control > 0) go(anchorPoint('sender'), control, narrow ? 22 : 38);
    const behind = Math.hypot(orbit.x - view.cx, orbit.y - view.cy) < view.radius * 1.01;
    return { ...orbit, size, hidden: behind && !orbit.front };
  });

  const ringAlpha = arrive * view.rings;
  if (ringAlpha > 0.01) {
    const paints = agents.map((_, i) => orbitPaint(view, i, ringAlpha, i === 1 ? 1 - core : 1));
    for (let i = 0; i < agents.length; i++) drawOrbit(view, i, false, paints[i]);
    cutDisc(view);
    for (let i = 0; i < agents.length; i++) drawOrbit(view, i, true, paints[i]);
  } else cutDisc(view);

  if (view.people > 0.02) {
    const field = orbitSize(view, 2) * (narrow ? 0.98 : 1.12);
    for (const person of people) {
      const q = onEllipse(
        view,
        field * person.reach,
        person.angle + clock * 0.006,
        narrow ? 0.95 : 0.78,
      );
      person.x = q.x + pointer.px * 6;
      person.y = q.y + pointer.py * 6;
      const clear = Math.hypot(person.x - view.cx, person.y - view.cy) > view.radius * 1.35;
      const inside =
        person.x > (narrow ? 14 : width * 0.52) &&
        person.x < width - 14 &&
        person.y > (narrow ? 104 : 130);
      person.visible = clear && inside && person.y < (narrow ? floor - 18 : height * 0.96);
      if (person.visible)
        drawPerson(person.x, person.y, narrow ? 5.5 : 8, view.people * arrive, person.met);
    }
  }
  updateLinks(dt, points, view.people > 0.4 && arrive > 0.9);
  agents.forEach((agent, i) => {
    if (!agent.link || !agent.link.person.visible) return;
    const { person, age } = agent.link;
    const alpha = clamp((4.6 - age) / 0.5) * view.people * mix(0.4, 1, flow);
    const talk = age > 0.8 ? Math.abs((((age - 0.8) * 0.8 + 1) % 2) - 1) : null;
    thread(points[i], person, agent.color, ease(clamp(age / 0.8)), alpha, talk);
    label(person.need, person.x, person.y - 18, PERSON, alpha * clamp((age - 0.5) * 3), 600);
  });

  drawArc(work);
  drawBeam(points[stage.job], work * agents[stage.job].working);
  drawParts(points[1], core);
  updateMessages(dt, control > 0.7);
  drawMessages(points[1], control, dt);

  agents.forEach((agent, i) => {
    const q = points[i];
    if (q.hidden) return;
    const borrowed = i === 1 ? 1 : 1 - Math.max(core * 0.85, control);
    const alpha = arrive * borrowed;
    drawAgent(agent, q.x, q.y, q.size, alpha);
    label(
      `${agent.name}, ${agent.job}`,
      q.x,
      q.y + q.size + 22,
      '246,243,255',
      alpha * view.names * clamp(arrive * 40 - 39),
      600,
    );
  });
  label(
    'Your business',
    view.cx,
    view.cy + 5,
    '246,243,255',
    clamp(1 - p * 3) * arrive * 0.95,
    600,
  );
}

// Cut the planet's disc out of what was drawn so far: that part passes behind it.
function cutDisc(view) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.arc(view.cx, view.cy, view.radius, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// Slower graphics chips get a softer planet instead of a stuttering page.
let load = 1 / 60;
function easeLoad(real) {
  load += (real - load) * 0.04;
  if (load < 1 / 38 || intro < 1) return;
  planet?.soften();
  load = 1 / 60;
}

let queued = false;
export function requestFrame() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(frame);
}

function frame(now) {
  queued = false;
  const real = Math.min(0.05, (now - last) / 1000 || 0);
  last = now;
  const still = reducedMotion.matches;
  flow += ((stage.paused || still ? 0 : 1) - flow) * (still ? 1 : 1 - Math.exp(-real * 4));
  intro = still ? 1 : Math.min(1, intro + real / 2.4);
  const speed = clamp(scrollY - lastScroll, -120, 120);
  lastScroll = scrollY;
  warp = still ? 0 : warp + (speed - warp) * 0.18;
  pointer.px += (pointer.tx - pointer.px) * 0.06;
  pointer.py += (pointer.ty - pointer.py) * 0.06;
  const dt = real * flow;
  clock += dt;
  for (const agent of agents) agent.angle += agent.speed * dt;
  stage.onFrame(dt);
  draw(dt, real);
  if (!still) easeLoad(real);
  // With reduced motion the scene only redraws when something asks for it.
  if (!still) requestFrame();
}

addEventListener('resize', () => {
  resize();
  requestFrame();
});
addEventListener('scroll', requestFrame, { passive: true });
addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch' || reducedMotion.matches) return;
  pointer.x = event.clientX;
  pointer.y = event.clientY;
  pointer.tx = event.clientX / innerWidth - 0.5;
  pointer.ty = event.clientY / innerHeight - 0.5;
});
reducedMotion.addEventListener('change', requestFrame);

export function start() {
  lastScroll = scrollY;
  resize();
  document.fonts.ready.then(requestFrame);
  requestFrame();
}
