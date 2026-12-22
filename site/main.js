// Page controls. Without this script every example and one console screen are simply listed.
import { start } from './scene.js';

const $ = (id) => document.getElementById(id);
document.documentElement.classList.add('js');

// A row of buttons, each showing the panel with the same data-view.
function switcher(buttons, panels) {
  const choose = (chosen) => {
    for (const button of buttons.children)
      button.setAttribute('aria-pressed', String(button === chosen));
    for (const panel of panels.children)
      panel.classList.toggle('on', panel.dataset.view === chosen.dataset.view);
  };
  for (const button of buttons.children) button.addEventListener('click', () => choose(button));
  choose(buttons.children[0]);
  buttons.hidden = false;
}
switcher($('jobs'), $('stories'));
switcher($('views'), $('screens'));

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

$('copy').hidden = false;
start();
