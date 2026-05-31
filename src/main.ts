import './style.css';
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
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    loader.setStatus('entering the abyss');
    loader.finish();
  };
  window.addEventListener('abyss:startup-ready', finish, { once: true });
  window.setTimeout(() => {
    if (!finished) {
      loader.setStatus('warming up boids');
    }
  }, 700);
  window.setTimeout(finish, 2400);
  game.start();
}
