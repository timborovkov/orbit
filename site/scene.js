// The opening picture: a planet (your business) with personas in orbit around it. It is drawn
// around the .planet-slot element, so the page layout alone decides where it sits.
import { createPlanet } from './planet.js';

const TAU = Math.PI * 2;
const TILT = -0.32;
const OPEN = 0.36; // how open the orbits look, from edge-on (0) to face-on (1)
const SPEED = 0.09;
const INK = '246,243,255';

// One speed and evenly spaced starting points, so the names never run into each other.
const personas = [
  { id: 'john', label: 'John, sales', color: '178,250,255', angle: 0.85, orbit: 1 },
  {
    id: 'sarah',
    label: 'Sarah, support',
    color: '169,192,255',
    angle: 0.85 + TAU / 4,
    orbit: 0.86,
  },
  { id: 'maya', label: 'Maya, connector', color: '213,185,255', angle: 0.85 + TAU / 2, orbit: 1 },
  {
    id: 'nora',
    label: 'Nora, devrel',
    color: '243,166,255',
    angle: 0.85 + (TAU * 3) / 4,
    orbit: 0.86,
  },
];
for (const persona of personas) {
  persona.face = new Image();
  persona.face.src = `assets/personas/${persona.id}.svg`;
}

const stars = Array.from({ length: 90 }, (_, i) => ({
  x: (i * 0.754877) % 1,
  y: (i * 0.56984) % 1,
  size: 0.6 + ((i * 0.331) % 1) * 1.1,
  light: 0.2 + ((i * 0.417) % 1) * 0.4,
}));

const hero = document.querySelector('.hero');
const slot = document.querySelector('.planet-slot');
const canvas = document.getElementById('scene');
const ctx = canvas.getContext('2d');
const planet = createPlanet(document.getElementById('planet'));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let width = 0;
let height = 0;
let view = null;
let clock = 0;
let last = 0;
let visible = true;
let queued = false;

function resize() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  width = hero.clientWidth;
  height = hero.clientHeight;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  planet?.resize(width, height);
  const box = slot.getBoundingClientRect();
  const origin = hero.getBoundingClientRect();
  const size = Math.min(box.width, box.height * 1.25);
  view = {
    x: box.left - origin.left + box.width / 2,
    y: box.top - origin.top + box.height / 2,
    radius: size * 0.27,
    reach: size * 0.5,
    small: box.width < 480,
  };
}

function place({ angle, orbit }) {
  const x = Math.cos(angle) * view.reach * orbit;
  const y = Math.sin(angle) * view.reach * orbit * OPEN;
  return {
    x: view.x + x * Math.cos(TILT) - y * Math.sin(TILT),
    y: view.y + x * Math.sin(TILT) + y * Math.cos(TILT),
    front: Math.sin(angle) > 0,
  };
}

function drawOrbits(front) {
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(189,183,235,0.34)';
  for (const orbit of [0.86, 1]) {
    const a = view.reach * orbit;
    ctx.beginPath();
    ctx.ellipse(view.x, view.y, a, a * OPEN, TILT, front ? 0 : Math.PI, front ? Math.PI : TAU);
    ctx.stroke();
  }
}

function label(text, x, y, size) {
  ctx.font = `500 ${size}px 'Mona Sans', Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(5,5,20,0.75)';
  ctx.fillStyle = `rgb(${INK})`;
  const half = ctx.measureText(text).width / 2 + 12;
  const tx = Math.min(width - half, Math.max(half, x));
  ctx.strokeText(text, tx, y);
  ctx.fillText(text, tx, y);
}

function drawPersonas(front) {
  const size = view.small ? 17 : 24;
  for (const persona of personas) {
    const spot = place(persona);
    if (spot.front !== front) continue;
    const { x, y } = spot;
    ctx.fillStyle = `rgba(${persona.color},0.22)`;
    ctx.beginPath();
    ctx.arc(x, y, size + 5, 0, TAU);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.clip();
    ctx.fillStyle = `rgb(${persona.color})`;
    ctx.fill();
    if (persona.face.naturalWidth)
      ctx.drawImage(persona.face, x - size, y - size, size * 2, size * 2);
    ctx.restore();
  }
}

// Names go on top of everything, and fade as their persona slips behind the planet.
function drawNames() {
  const text = view.small ? 13 : 15;
  const size = view.small ? 17 : 24;
  for (const persona of personas) {
    const { x, y, front } = place(persona);
    const clear = Math.hypot(x - view.x, y - view.y) - view.radius;
    ctx.globalAlpha = front ? 1 : Math.min(1, Math.max(0, clear / size));
    label(persona.label, x, y + size + text + 9, text);
  }
  ctx.globalAlpha = 1;
}

function draw() {
  ctx.clearRect(0, 0, width, height);
  for (const star of stars) {
    ctx.fillStyle = `rgba(214,206,255,${star.light})`;
    ctx.fillRect(star.x * width, star.y * height, star.size, star.size);
  }
  planet?.render(view.x, view.y, view.radius, clock);

  // Cut the planet's disc out of what passes behind it.
  drawOrbits(false);
  drawPersonas(false);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.arc(view.x, view.y, view.radius, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  drawOrbits(true);

  const text = view.small ? 13 : 15;
  label('Your business', view.x, view.y - view.radius * 0.25, text);
  drawPersonas(true);
  drawNames();
}

// Slower graphics chips get a softer planet instead of a stuttering page.
let load = 1 / 60;
function easeLoad(seconds) {
  load += (seconds - load) * 0.04;
  if (load < 1 / 38) return;
  planet?.soften();
  load = 1 / 60;
}

function requestFrame() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(frame);
}

function frame(now) {
  queued = false;
  const seconds = Math.min(0.05, (now - last) / 1000 || 0);
  last = now;
  const moving = visible && !reducedMotion.matches;
  if (moving) {
    clock += seconds;
    for (const persona of personas) persona.angle += SPEED * seconds;
    easeLoad(seconds);
    requestFrame();
  }
  draw();
}

export function start() {
  resize();
  new ResizeObserver(() => {
    resize();
    requestFrame();
  }).observe(hero);
  // Nothing is drawn once the opening has scrolled away.
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) requestFrame();
  }).observe(hero);
  reducedMotion.addEventListener('change', requestFrame);
  for (const { face } of personas) face.addEventListener('load', requestFrame);
  document.fonts.load("500 1em 'Mona Sans'").finally(requestFrame);
}
