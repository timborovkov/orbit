// The page itself: stories, tabs, scroll-driven parts and the freedom switch.
// It tells the scene what to show through `stage`.
import {
  clamp,
  decide,
  reducedMotion,
  requestFrame,
  setMode,
  stage,
  start,
  waiting,
} from './scene.js';

const $ = (id) => document.getElementById(id);
document.documentElement.classList.add('js');

/* Headlines --------------------------------------------------------------- */

const seen = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      target.classList.add('in');
      seen.unobserve(target);
    }
  },
  { threshold: 0.6 },
);
// Wait for the font, or the opening headline would animate in the fallback face.
document.fonts.load("500 1em 'Mona Sans'").finally(() => {
  for (const heading of document.querySelectorAll('h1, h2')) seen.observe(heading);
});

/* Stories ----------------------------------------------------------------- */

const STEP_SECONDS = 4.2;
const TINTS = ['var(--lilac)', 'var(--cyan)', 'var(--blue)', 'var(--orchid)'];
const stories = [...document.querySelectorAll('#stories article')].map((el) => ({
  el,
  agent: Number(el.dataset.agent),
  steps: [...el.querySelectorAll('li')],
}));
let story = 0;
let elapsed = 0;

for (const text of document.querySelectorAll('[data-words]')) {
  const words = text.textContent.trim().split(/\s+/);
  text.replaceChildren(
    ...words.flatMap((word, i) => {
      const span = document.createElement('span');
      span.className = 'word';
      span.style.setProperty('--w', i);
      span.textContent = word;
      return [span, ' '];
    }),
  );
}

const jobButtons = stories.map(({ el, agent }, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = el.dataset.job;
  button.style.setProperty('--tint', TINTS[agent]);
  el.style.setProperty('--tint', TINTS[agent]);
  button.addEventListener('click', () => show(i, 0));
  return button;
});
$('jobs').append(...jobButtons);

const stepButtons = stories[0].steps.map((_, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.style.setProperty('--i', i);
  button.addEventListener('click', () => {
    show(story, i);
    elapsed = -6; // Someone is reading, so stay here a while longer.
  });
  return button;
});
$('arc').append(...stepButtons);

function show(nextStory, step) {
  story = nextStory;
  elapsed = 0;
  stage.job = stories[story].agent;
  stage.step = step;
  stories.forEach(({ el, steps }, i) => {
    el.classList.toggle('on', i === story);
    steps.forEach((item, j) => item.classList.toggle('on', i === story && j === step));
  });
  jobButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === story)));
  stepButtons.forEach((button, i) => {
    button.textContent = stories[story].steps[i].dataset.step;
    if (i === step) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  requestFrame();
}

function playStories(dt) {
  const box = $('stories').getBoundingClientRect();
  if (box.top > innerHeight * 0.8 || box.bottom < 0) return;
  if ($('stories').matches(':hover')) return;
  elapsed += dt;
  if (elapsed < STEP_SECONDS) return;
  if (stage.step < 4) show(story, stage.step + 1);
  else show((story + 1) % stories.length, 0);
}

/* Console ----------------------------------------------------------------- */

const views = [...$('views').children];
for (const button of views) {
  button.addEventListener('click', () => {
    for (const other of views) other.setAttribute('aria-pressed', String(other === button));
    for (const image of $('screen').children)
      image.classList.toggle('on', image.dataset.view === button.dataset.view);
  });
}

/* Scroll ------------------------------------------------------------------ */

const parts = [...$('parts').children];

function followScroll() {
  const still = reducedMotion.matches;
  // The console tips up to face you as its section arrives.
  const consoleTop = $('console').getBoundingClientRect().top / innerHeight;
  const away = still ? 0 : clamp((consoleTop + 0.35) / 1.1);
  $('screen').style.setProperty('--away', (away * away).toFixed(4));
  // Parts dock one by one while the section is pinned.
  const box = $('agent').getBoundingClientRect();
  const pinned = -box.top / (box.height - innerHeight);
  parts.forEach((part, i) => part.classList.toggle('on', still || pinned > 0.02 + i * 0.095));
}

/* Freedom ----------------------------------------------------------------- */

const modes = [...$('modes').children];
function chooseMode(mode) {
  for (const button of modes)
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  for (const text of $('mode-copy').children)
    text.classList.toggle('on', text.dataset.mode === mode);
  $('decide').classList.toggle('off', mode !== 'ask');
  setMode(mode);
}
for (const button of modes) button.addEventListener('click', () => chooseMode(button.dataset.mode));

stage.onTally = () => {
  const { written, sent, held, mode, paused } = stage;
  const queue = waiting();
  const outcome =
    mode === 'free'
      ? `${sent} sent`
      : mode === 'shadow'
        ? `${held} kept in the log, 0 sent`
        : `${sent}\u00a0sent, ${held}\u00a0rejected, ${queue}\u00a0waiting for you`;
  // Keep each count on one line with its number.
  $('tally').textContent = paused ? 'Paused. Nothing is sent.' : `${written} written, ${outcome}`;
  // aria-disabled keeps keyboard focus on the button between messages.
  for (const id of ['approve', 'reject'])
    $(id).setAttribute('aria-disabled', String(!queue || paused));
};
$('approve').addEventListener('click', () => decide(true));
$('reject').addEventListener('click', () => decide(false));

$('pause').addEventListener('click', () => {
  stage.paused = !stage.paused;
  $('pause').setAttribute('aria-pressed', String(stage.paused));
  document.documentElement.classList.toggle('paused', stage.paused);
  stage.onTally();
  requestFrame();
});

/* Clone command ----------------------------------------------------------- */

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('clone').textContent);
    $('copy').textContent = 'Copied';
  } catch {
    getSelection().selectAllChildren($('clone'));
    $('copy').textContent = 'Selected';
  }
  setTimeout(() => ($('copy').textContent = 'Copy'), 1800);
});

for (const id of ['pause', 'copy', 'jobs', 'arc', 'views', 'modes', 'decide', 'tally'])
  $(id).hidden = false;
addEventListener('scroll', followScroll, { passive: true });
addEventListener('resize', followScroll);
stage.onFrame = playStories;
followScroll();
show(0, 0);
chooseMode('ask');
start();
