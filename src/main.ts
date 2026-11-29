import './styles/main.css';
import { GameEngine } from './core/GameEngine';

async function bootstrap() {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root');
  if (!canvas || !uiRoot) {
    throw new Error('初期化に必要な DOM 要素が見つかりません');
  }

  const engine = new GameEngine(canvas, uiRoot);
  await engine.init();
}

bootstrap().catch((err) => {
  console.error(err);
  const uiRoot = document.getElementById('ui-root');
  if (uiRoot) {
    uiRoot.innerHTML = `<div class="screen-overlay"><div class="pause-card"><h2>エラー</h2><p style="margin-top:10px;">${String(err)}</p></div></div>`;
  }
});
