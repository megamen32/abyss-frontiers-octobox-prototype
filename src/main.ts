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
const webglCheck = probeWebGL();

if (!webglCheck.ok) {
  showGraphicsFallback(root, webglCheck.reason);
} else if (params.get('benchmark') === '1') {
  try {
    const benchmark = new BoidsBenchmark(root);
    benchmark.start();
    if (params.get('autorun') === '1') {
      void benchmark.runAutorun({
        sessionLabel: params.get('label') || 'iphone-benchmark',
        submit: params.get('submit') !== '0',
      });
    }
  } catch (error) {
    showGraphicsFallback(root, errorReason(error));
  }
} else {
  const loader = new StartupLoader(root);
  try {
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
  } catch (error) {
    loader.finish();
    showGraphicsFallback(root, errorReason(error));
  }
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


function probeWebGL(): { ok: true } | { ok: false; reason: string } {
  try {
    const canvas = document.createElement('canvas');
    const options: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: true,
      failIfMajorPerformanceCaveat: false,
      powerPreference: 'high-performance',
      stencil: false,
    };
    const gl = canvas.getContext('webgl2', options) || canvas.getContext('webgl', options);
    if (!gl) {
      return { ok: false, reason: 'Browser returned no WebGL context. Graphics acceleration may be disabled or blocked by sandbox/browser settings.' };
    }
    const loseContext = gl.getExtension('WEBGL_lose_context');
    loseContext?.loseContext();
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: errorReason(error) };
  }
}

function showGraphicsFallback(parent: HTMLElement, reason: string): void {
  console.error('[abyss] graphics unavailable:', reason);
  parent.replaceChildren();
  const card = document.createElement('section');
  card.className = 'graphics-fallback';
  const userAgent = navigator.userAgent || 'unknown browser';
  card.innerHTML = `
    <div class="graphics-fallback__card">
      <div class="graphics-fallback__eyebrow">ABYSS FRONTIERS</div>
      <h1>Графика недоступна</h1>
      <p>Игра требует WebGL/WebGPU. Этот браузер не смог создать графический контекст, поэтому раньше страница падала с пустым экраном.</p>
      <pre>${escapeHtml(reason)}</pre>
      <p class="graphics-fallback__hint">Проверь аппаратное ускорение, режим sandbox/remote browser, блокировки GPU в браузере или открой страницу в обычном Safari/Chrome на устройстве.</p>
      <details>
        <summary>Debug</summary>
        <pre>${escapeHtml(userAgent)}</pre>
      </details>
    </div>
  `;
  parent.append(card);
}

function errorReason(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  })[char] ?? char);
}
