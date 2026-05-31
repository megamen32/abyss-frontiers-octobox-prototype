import './style.css';
import './hud-overrides.css';
import { Game } from './game/simulation/game';
import { BoidsBenchmark } from './benchmark/BoidsBenchmark';
import { StartupLoader } from './ui/StartupLoader';

const root = document.querySelector<HTMLDivElement>('#app');

if (!root) {
  throw new Error('App root not found');
}

const params = new URLSearchParams(window.location.search);

if (params.get('benchmark') === '1') {
  const benchmark = new BoidsBenchmark(root);
  benchmark.start();
  if (params.get('autorun') === '1') {
    void benchmark.runAutorun({
      sessionLabel: params.get('label') || 'iphone-benchmark',
      submit: params.get('submit') !== '0',
    });
  }
} else {
  const loader = new StartupLoader(root);
  const game = new Game(root);
  installMobilePauseResume(root, () => {
    (game as unknown as { togglePause: () => void }).togglePause();
  });
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    loader.setStatus('entering the abyss');
    loader.finish();
  };
  window.addEventListener('abyss:startup-ready', finish, { once: true });
  watchStartupReadiness(root, loader, finish);
  game.start();
}

function watchStartupReadiness(parent: HTMLElement, loader: StartupLoader, finish: () => void): void {
  const startedAt = performance.now();
  let framesWithCanvas = 0;
  let framesWithHud = 0;
  const poll = () => {
    if (!parent.isConnected) return;
    const elapsed = performance.now() - startedAt;
    const canvas = parent.querySelector('canvas');
    if (canvas instanceof HTMLCanvasElement && canvas.width > 0 && canvas.height > 0) {
      framesWithCanvas += 1;
    }
    const depth = parent.querySelector('.depth-val');
    const hp = parent.querySelector('.hp-val');
    if (depth?.textContent && hp?.textContent) {
      framesWithHud += 1;
    }
    if (framesWithCanvas >= 3 && framesWithHud >= 2 && elapsed >= 700) {
      finish();
      return;
    }
    if (elapsed > 900 && framesWithCanvas > 0) {
      loader.setStatus('warming up boids');
    } else if (elapsed > 350) {
      loader.setStatus('building octree terrain');
    }
    if (elapsed >= 2600) {
      finish();
      return;
    }
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
}

function installMobilePauseResume(parent: HTMLElement, resume: () => void): void {
  const ensureButton = () => {
    const card = parent.querySelector('.pause-card');
    if (!(card instanceof HTMLElement)) return;
    if (card.querySelector('.pause-resume-btn')) return;
    const button = document.createElement('button');
    button.className = 'pause-resume-btn';
    button.type = 'button';
    button.textContent = 'Resume';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      resume();
    });
    card.append(button);
  };
  ensureButton();
  new MutationObserver(ensureButton).observe(parent, { childList: true, subtree: true });
}
