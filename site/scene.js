// The opening picture: a planet (your business) with agents in orbit around it. It is drawn
// around the .planet-slot element, so the page layout alone decides where it sits.
import { createPlanet } from './planet.js';

const TAU = Math.PI * 2;
const TILT = -0.32;
const OPEN = 0.36; // how open the orbits look, from edge-on (0) to face-on (1)
const SPEED = 0.09;
const INK = '246,243,255';

// One speed and evenly spaced starting points, so the names never run into each other.
const agents = [
  { name: 'John, sales', color: '178,250,255', angle: 0.5, orbit: 1 },
  { name: 'Sarah, support', color: '169,192,255', angle: 0.5 + TAU / 4, orbit: 0.86 },
  { name: 'Maya, introductions', color: '213,185,255', angle: 0.5 + TAU / 2, orbit: 1 },
  { name: 'Nora, social', color: '243,166,255', angle: 0.5 + (TAU * 3) / 4, orbit: 0.86 },
];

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
let paused = false;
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

function draw() {
  ctx.clearRect(0, 0, width, height);
  for (const star of stars) {
    ctx.fillStyle = `rgba(214,206,255,${star.light})`;
    ctx.fillRect(star.x * width, star.y * height, star.size, star.size);
  }
  planet?.render(view.x, view.y, view.radius, clock);

  // Cut the planet's disc out of what passes behind it.
  drawOrbits(false);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(view.x, view.y, view.radius, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  drawOrbits(true);

  const text = view.small ? 13 : 15;
  label('Your business', view.x, view.y - view.radius * 0.25, text);
  const dot = view.small ? 6 : 8;
  for (const agent of agents) {
    const { x, y, front } = place(agent);
    if (!front && Math.hypot(x - view.x, y - view.y) < view.radius + dot) continue;
    ctx.fillStyle = `rgba(${agent.color},0.2)`;
    ctx.beginPath();
    ctx.arc(x, y, dot * 2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = `rgb(${agent.color})`;
    ctx.beginPath();
    ctx.arc(x, y, dot, 0, TAU);
    ctx.fill();
    label(agent.name, x, y + dot + text + 6, text);
  }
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
  const moving = visible && !paused && !reducedMotion.matches;
  if (moving) {
    clock += seconds;
    for (const agent of agents) agent.angle += SPEED * seconds;
    easeLoad(seconds);
    requestFrame();
  }
  draw();
}

export function setPaused(value) {
  paused = value;
  requestFrame();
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
  document.fonts.load("500 1em 'Mona Sans'").finally(requestFrame);
}
