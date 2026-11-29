import {
  ACHIEVEMENTS,
  DIFFICULTY_CONFIG,
  loadBestRecord,
  loadGameSettings,
  saveGameSettings,
  type Difficulty,
  type GameMode,
  type GameResult,
  type GameSettings,
  type LocationContext,
  type SpawnArea,
} from '../types/map';
import type { MapData } from '../world/MapData';

export type MapViewMode = 'mini' | 'full' | 'hidden';

export interface OniHudState {
  survivorsRemaining: number;
  allyCount: number;
  escapedCount: number;
  totalSurvivors: number;
  teleportCooldown: number;
  pulseCooldown: number;
  pulseActiveTimer: number;
  stunTimer: number;
  oniLevel: number;
  oniOrder: 'hunt' | 'defend_station' | 'regroup';
  beamUnlocked: boolean;
  beamAwakened: boolean;
  beamCooldown: number;
  warpLockTimer: number;
  nearestStationSurvivorDist: number;
  survivorPositions: { x: number; z: number }[];
  allyPositions: { x: number; z: number }[];
}

export interface UiHandlers {
  onStart: (mode: GameMode, difficulty: Difficulty, area: SpawnArea, count: number) => void;
  onResume: () => void;
  onRetry: () => void;
  onBackToTitle: () => void;
  onPauseRequest: () => void;
  onSettingsChange?: (settings: GameSettings) => void;
  onTouchMove: (x: number, y: number) => void;
  onTouchLook: (dx: number, dy: number) => void;
  onTouchSprintChange: (active: boolean) => void;
  onTouchCrouchToggle: () => boolean;
  onTouchFlashlightToggle: () => void;
  onTouchFlashStrobe: () => void;
  onTouchOniTeleport: () => void;
  onTouchOniPulse: () => void;
  onTouchOniBeam: () => void;
  onTouchOniOrder: () => void;
  onTouchViewToggle: () => void;
  onTouchHideToggle: () => void;
}

export class HudAndScreens {
  private readonly root: HTMLElement;
  private selectedMode: GameMode = 'escape';
  private activeMode: GameMode = 'escape';
  private selectedDifficulty: Difficulty = 'normal';
  private selectedArea: SpawnArea = 'random';
  private selectedChaserCount = 1;
  private selectedSurvivorCount = 5;
  private settings: GameSettings = loadGameSettings();
  private mapViewMode: MapViewMode = 'mini';

  private loadingScreen!: HTMLElement;
  private loadingText!: HTMLElement;
  private titleScreen!: HTMLElement;
  private bestSummaryEl!: HTMLElement;
  private achievementsStripEl!: HTMLElement;
  private settingsModalEl!: HTMLElement;
  private pauseScreen!: HTMLElement;
  private resultScreen!: HTMLElement;
  private hudLayer!: HTMLElement;

  private vignetteEl!: HTMLElement;
  private hideFrameEl!: HTMLElement;
  private flashOverlayEl!: HTMLElement;
  private chaseStatusEl!: HTMLElement;
  private cinematicIntroEl!: HTMLElement;
  private introTimeEl!: HTMLElement;
  private introLineEl!: HTMLElement;
  private spawnBannerEl!: HTMLElement;
  private spawnAddrEl!: HTMLElement;
  private spawnGoalHintEl!: HTMLElement;
  private promptEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private staminaWrapEl!: HTMLElement;
  private staminaFillEl!: HTMLElement;

  // 現在地ナビUI
  private locAddrEl!: HTMLElement;
  private locSubEl!: HTMLElement;
  private locGoalEl!: HTMLElement;
  private compassTrackEl!: HTMLElement;
  private minimapWrapEl!: HTMLElement;
  private minimapCanvas!: HTMLCanvasElement;
  private minimapCaptionEl!: HTMLElement;
  private fullmapWrapEl!: HTMLElement;
  private fullmapCanvas!: HTMLCanvasElement;

  private resultTitleEl!: HTMLElement;
  private resultSubEl!: HTMLElement;
  private resultRankEl!: HTMLElement;
  private resultStatsEl!: HTMLElement;
  private resultAchEl!: HTMLElement;
  private resultLegendEl!: HTMLElement;
  private resultCanvas!: HTMLCanvasElement;

  private touchControlsEl!: HTMLElement;
  private touchPauseBtn!: HTMLElement;
  private touchMapBtn!: HTMLElement;
  private joystickZoneEl!: HTMLElement;
  private joystickKnobEl!: HTMLElement;
  private touchSprintBtn!: HTMLElement;
  private touchCrouchBtn!: HTMLElement;
  private touchLightBtn!: HTMLElement;
  private touchFlashBtn!: HTMLElement;
  private touchTeleportBtn!: HTMLElement;
  private touchOniBeamBtn!: HTMLElement;
  private touchOniOrderBtn!: HTMLElement;
  private touchViewBtn!: HTMLElement;
  private touchHideBtn!: HTMLElement;

  private baseMapCanvas: HTMLCanvasElement | null = null;
  private mapDataRef: MapData | null = null;
  private bannerTimer = 0;
  private introTimer = 0;
  private chaseToastTimer = 0;
  private chaseToastText = '';
  private chaseToastTone: 'danger' | 'safe' | 'flash' = 'danger';
  private flashOverlayAlpha = 0;
  private touchModeEnabled = false;
  private isPlayingActive = false;

  constructor(root: HTMLElement, handlers: UiHandlers) {
    this.root = root;
    this.renderBaseDom(handlers);
  }

  private renderBaseDom(handlers: UiHandlers): void {
    const diffs = (['normal', 'hard', 'nightmare'] as Difficulty[])
      .map((key) => {
        const cfg = DIFFICULTY_CONFIG[key];
        return `
          <button class="diff-btn ${key === this.selectedDifficulty ? 'active' : ''}" data-diff="${key}">
            <span class="diff-name">${cfg.label}</span>
            <span class="diff-desc">${cfg.subtitle}</span>
          </button>
        `;
      })
      .join('');

    this.root.innerHTML = `
      <div id="loading-screen" class="screen-overlay">
        <div class="loading-box">
          <div style="font-size: 20px; font-weight: 700; margin-bottom: 10px;">札幌市南区・澄川 地形データ読込中...</div>
          <div id="loading-text">国土地理院標高・道路網・建物を構築しています</div>
        </div>
      </div>

      <div id="title-screen" class="screen-overlay hidden">
        <div class="title-card">
          <div class="title-top-row">
            <div class="title-badge">SAPPORO MINAMI-KU / SUMIKAWA 1-6 &amp; SUMIKAWA 5-JO</div>
            <button id="open-settings-btn" class="icon-btn">⚙ 設定</button>
          </div>
          <h1 class="title-heading">SUMIKAWA ESCAPE</h1>
          <p class="title-sub">
            真冬の深夜、雪の降る札幌市南区・澄川（澄川5条エリアまで実測再現）。<br>
            実測地図・方位コンパス・街の看板を頼りに、「青い追跡者」から逃げ切って<strong>澄川駅</strong>へ辿り着け。
          </p>
          <div id="best-summary" class="best-summary"></div>
          <div id="achievements-strip" class="achievements-strip"></div>

          <div class="mode-selector">
            <button class="mode-btn active" data-mode="escape">逃走モード（澄川駅へ脱出）</button>
            <button class="mode-btn oni" data-mode="oni">鬼モード（増え鬼ハンター）</button>
          </div>

          <div class="area-selector">
            <button class="area-btn active" data-area="random">澄川全域（ランダム）</button>
            <button class="area-btn" data-area="sumikawa5">澄川5条（澄川小・公園周辺）</button>
            <button class="area-btn" data-area="hiragishi">平岸通・商店街（純連・店舗街）</button>
          </div>

          <div id="escape-diff-grid" class="difficulty-grid">${diffs}</div>

          <div id="chaser-count-row" class="chaser-count-row">
            <span class="chaser-count-label">追跡者の数</span>
            <div class="chaser-count-btns">
              ${[1, 2, 3, 4, 5]
                .map(
                  (n) =>
                    `<button class="count-btn ${n === this.selectedChaserCount ? 'active' : ''}" data-count="${n}">${n}体</button>`
                )
                .join('')}
            </div>
          </div>

          <div id="survivor-count-row" class="chaser-count-row hidden">
            <span class="chaser-count-label">逃走者の数（捕まえると仲間鬼に感染）</span>
            <div class="survivor-count-btns chaser-count-btns">
              ${[3, 4, 5, 6, 7, 8]
                .map(
                  (n) =>
                    `<button class="count-btn ${n === this.selectedSurvivorCount ? 'active' : ''}" data-surv="${n}">${n}人</button>`
                )
                .join('')}
            </div>
          </div>

          <div id="controls-box-escape" class="controls-box">
            <div class="ctrl-item"><kbd>WASD</kbd> 移動 / マウスで視点</div>
            <div class="ctrl-item"><kbd>Shift</kbd> ダッシュ / <kbd>Ctrl</kbd> しゃがみ</div>
            <div class="ctrl-item"><kbd>F</kbd> 懐中電灯 / <kbd>E</kbd> 隠れる</div>
            <div class="ctrl-item"><kbd>Q</kbd> 閃光目くらまし（25秒CT）</div>
            <div class="ctrl-item"><kbd>V</kbd> FPS/TPS / <kbd>M</kbd> 地図切替</div>
            <div class="ctrl-item"><kbd>iPad</kbd> 左スティック移動・右スワイプ視点</div>
          </div>

          <div id="controls-box-oni" class="controls-box hidden">
            <div class="ctrl-item"><kbd>WASD</kbd> 追跡移動 / <kbd>Shift</kbd> 捕獲ダッシュ</div>
            <div class="ctrl-item"><kbd>T</kbd> 空間跳躍（55〜80m先 / 35秒CT・着地硬直）</div>
            <div class="ctrl-item"><kbd>Q</kbd> 気配パルス（物陰の完全隠密は非感知）</div>
            <div class="ctrl-item"><kbd>F</kbd> 呪縛ビーム（Lv.2解放） / 覚醒即感染（Lv.4）</div>
            <div class="ctrl-item"><kbd>G</kbd> 仲間指示（自由包囲／駅封鎖／集結）</div>
            <div class="ctrl-item"><kbd>増え鬼</kbd> 捕獲で速度＆能力強化・過半数捕獲で勝利</div>
          </div>

          <button id="start-btn" class="primary-btn">澄川の深夜へ出る（スタート）</button>
        </div>
      </div>

      <div id="hud-layer" class="hud-layer hidden">
        <div class="film-grain"></div>
        <div id="danger-vignette" class="danger-vignette"></div>
        <div id="flash-overlay" class="flash-overlay"></div>
        <div id="hide-frame" class="hide-frame hidden"></div>
        <div class="crosshair"></div>
        <div id="chase-status" class="chase-status hidden"></div>

        <!-- 左上：常時現在地パネル -->
        <div class="location-panel">
          <div id="loc-addr" class="loc-addr">札幌市南区 澄川</div>
          <div id="loc-sub" class="loc-sub">周辺情報を取得中...</div>
          <div id="loc-goal" class="loc-goal">目標：澄川駅</div>
        </div>

        <!-- 上部中央：方位コンパスバー -->
        <div class="compass-bar">
          <div id="compass-track" class="compass-track"></div>
          <div class="compass-needle">▼</div>
        </div>

        <!-- 右上：澄川実地図ミニマップ（追跡者は非表示） -->
        <div id="minimap-wrap" class="minimap-wrap">
          <canvas id="minimap-canvas" class="minimap-canvas" width="204" height="204"></canvas>
          <div id="minimap-caption" class="minimap-caption">澄川GPS [M] 拡大/非表示</div>
        </div>

        <!-- Mキー拡大全体マップ -->
        <div id="fullmap-wrap" class="fullmap-wrap hidden">
          <div class="fullmap-title">札幌市南区 澄川 実測マップ（タップ / [M] 閉じる）</div>
          <canvas id="fullmap-canvas" class="fullmap-canvas" width="390" height="520"></canvas>
        </div>

        <button id="touch-pause-btn" class="touch-pause-btn hidden">Ⅱ ポーズ</button>
        <button id="touch-map-btn" class="touch-map-btn hidden">地図</button>

        <div id="touch-controls" class="touch-controls hidden">
          <div id="joystick-zone" class="joystick-zone">
            <div id="joystick-knob" class="joystick-knob"></div>
          </div>
          <div class="touch-actions">
            <button id="touch-sprint-btn" class="touch-btn">ダッシュ</button>
            <button id="touch-crouch-btn" class="touch-btn">しゃがみ</button>
            <button id="touch-light-btn" class="touch-btn active">ライト</button>
            <button id="touch-flash-btn" class="touch-btn flash-btn">閃光Q</button>
            <button id="touch-teleport-btn" class="touch-btn oni-warp-btn hidden">空間跳躍T</button>
            <button id="touch-oni-beam-btn" class="touch-btn oni-beam-btn hidden">ビームF</button>
            <button id="touch-oni-order-btn" class="touch-btn hidden">指示G</button>
            <button id="touch-view-btn" class="touch-btn">視点FPS</button>
            <button id="touch-hide-btn" class="touch-btn hide-btn">隠れる</button>
          </div>
        </div>

        <div id="spawn-banner" class="spawn-banner hidden">
          <div id="spawn-addr" class="spawn-addr"></div>
          <div id="spawn-goal-hint" class="spawn-goal-hint">澄川駅を目指せ（右上の澄川マップ・上部コンパスで方角確認）</div>
        </div>

        <div id="cinematic-intro" class="cinematic-intro hidden">
          <div id="intro-time" class="intro-time">202X年1月 午前 02:14 ― 札幌市南区 澄川</div>
          <div id="intro-line" class="intro-line">終電を逃した。雪の夜道で、誰かがこちらを見ている……</div>
        </div>

        <div id="hud-prompt" class="hud-prompt hidden"></div>

        <div id="hud-bottom-left" class="hud-bottom-left"></div>
        <div id="stamina-wrap" class="stamina-wrap" style="opacity: 0;">
          <div id="stamina-fill" class="stamina-fill"></div>
        </div>
      </div>

      <div id="pause-screen" class="screen-overlay hidden">
        <div class="pause-card">
          <h2 style="font-size: 24px; letter-spacing: 0.1em;">PAUSED</h2>
          <p style="margin-top: 8px; font-size: 13px; color: #9cb2ce;">画面クリックでマウス操作に戻ります</p>
          <div class="pause-actions">
            <button id="resume-btn" class="primary-btn" style="margin-top: 8px;">逃走を再開する</button>
            <button id="pause-settings-btn" class="secondary-btn">⚙ 設定（音量・感度・画質）</button>
            <button id="pause-retry-btn" class="secondary-btn">別地点からリトライ</button>
            <button id="pause-title-btn" class="secondary-btn">タイトルへ戻る</button>
          </div>
        </div>
      </div>

      <div id="settings-modal" class="screen-overlay hidden" style="z-index: 40;">
        <div class="settings-card">
          <h2 style="font-size: 20px; letter-spacing: 0.08em;">設定</h2>
          <div class="setting-row">
            <label for="set-vol">マスター音量：<span id="set-vol-val">${Math.round(this.settings.masterVolume * 100)}%</span></label>
            <input id="set-vol" type="range" min="0" max="100" value="${Math.round(this.settings.masterVolume * 100)}" />
          </div>
          <div class="setting-row">
            <label for="set-sens">視点感度：<span id="set-sens-val">${this.settings.mouseSensitivity.toFixed(1)}x</span></label>
            <input id="set-sens" type="range" min="40" max="220" value="${Math.round(this.settings.mouseSensitivity * 100)}" />
          </div>
          <div class="setting-row">
            <span>グラフィック品質</span>
            <div class="qual-btns">
              <button id="set-qual-high" class="count-btn ${this.settings.quality === 'high' ? 'active' : ''}">高（ポスト処理ON）</button>
              <button id="set-qual-med" class="count-btn ${this.settings.quality === 'medium' ? 'active' : ''}">標準（軽量）</button>
            </div>
          </div>
          <div class="setting-row">
            <span>カメラ揺れ（酔い防止）</span>
            <div class="qual-btns">
              <button id="set-shake-mild" class="count-btn ${this.settings.cameraShake === 'mild' ? 'active' : ''}">弱（標準）</button>
              <button id="set-shake-off" class="count-btn ${this.settings.cameraShake === 'off' ? 'active' : ''}">OFF（固定）</button>
            </div>
          </div>
          <button id="close-settings-btn" class="primary-btn" style="margin-top: 16px;">閉じる</button>
        </div>
      </div>

      <div id="result-screen" class="screen-overlay hidden">
        <div class="result-card">
          <div>
            <div class="result-head-row">
              <div>
                <div id="result-title" class="result-title"></div>
                <div id="result-sub" style="margin-top: 6px; font-size: 13px; color: #9cb2ce;"></div>
              </div>
              <div id="result-rank" class="result-rank-badge">A</div>
            </div>
            <div id="result-stats" class="result-stats"></div>
            <div id="result-achievements" class="achievements-strip" style="margin-top: 12px;"></div>
            <div class="result-actions">
              <button id="retry-btn" class="primary-btn" style="margin-top: 0; flex: 1;">もう一度プレイ</button>
              <button id="title-btn" class="secondary-btn">タイトルへ</button>
            </div>
          </div>
          <div style="text-align: center;">
            <canvas id="result-map-canvas" class="result-map-canvas" width="270" height="360"></canvas>
            <div id="result-legend" style="margin-top: 6px; font-size: 11px; color: #8ea6c5;">
              <span style="color: #38bdf8;">■ あなた</span> ／
              <span style="color: #f87171;">■ 鬼</span> ／
              <span style="color: #34d399;">● 澄川駅</span>
            </div>
          </div>
        </div>
      </div>
    `;

    this.loadingScreen = this.root.querySelector('#loading-screen')!;
    this.loadingText = this.root.querySelector('#loading-text')!;
    this.titleScreen = this.root.querySelector('#title-screen')!;
    this.bestSummaryEl = this.root.querySelector('#best-summary')!;
    this.achievementsStripEl = this.root.querySelector('#achievements-strip')!;
    this.settingsModalEl = this.root.querySelector('#settings-modal')!;
    this.pauseScreen = this.root.querySelector('#pause-screen')!;
    this.resultScreen = this.root.querySelector('#result-screen')!;
    this.hudLayer = this.root.querySelector('#hud-layer')!;

    this.vignetteEl = this.root.querySelector('#danger-vignette')!;
    this.hideFrameEl = this.root.querySelector('#hide-frame')!;
    this.flashOverlayEl = this.root.querySelector('#flash-overlay')!;
    this.chaseStatusEl = this.root.querySelector('#chase-status')!;
    this.cinematicIntroEl = this.root.querySelector('#cinematic-intro')!;
    this.introTimeEl = this.root.querySelector('#intro-time')!;
    this.introLineEl = this.root.querySelector('#intro-line')!;
    this.spawnBannerEl = this.root.querySelector('#spawn-banner')!;
    this.spawnAddrEl = this.root.querySelector('#spawn-addr')!;
    this.spawnGoalHintEl = this.root.querySelector('#spawn-goal-hint')!;
    this.promptEl = this.root.querySelector('#hud-prompt')!;
    this.statusEl = this.root.querySelector('#hud-bottom-left')!;
    this.staminaWrapEl = this.root.querySelector('#stamina-wrap')!;
    this.staminaFillEl = this.root.querySelector('#stamina-fill')!;

    this.locAddrEl = this.root.querySelector('#loc-addr')!;
    this.locSubEl = this.root.querySelector('#loc-sub')!;
    this.locGoalEl = this.root.querySelector('#loc-goal')!;
    this.compassTrackEl = this.root.querySelector('#compass-track')!;
    this.minimapWrapEl = this.root.querySelector('#minimap-wrap')!;
    this.minimapCanvas = this.root.querySelector('#minimap-canvas')!;
    this.minimapCaptionEl = this.root.querySelector('#minimap-caption')!;
    this.fullmapWrapEl = this.root.querySelector('#fullmap-wrap')!;
    this.fullmapCanvas = this.root.querySelector('#fullmap-canvas')!;

    this.resultTitleEl = this.root.querySelector('#result-title')!;
    this.resultSubEl = this.root.querySelector('#result-sub')!;
    this.resultRankEl = this.root.querySelector('#result-rank')!;
    this.resultStatsEl = this.root.querySelector('#result-stats')!;
    this.resultAchEl = this.root.querySelector('#result-achievements')!;
    this.resultLegendEl = this.root.querySelector('#result-legend')!;
    this.resultCanvas = this.root.querySelector('#result-map-canvas')!;

    this.touchControlsEl = this.root.querySelector('#touch-controls')!;
    this.touchPauseBtn = this.root.querySelector('#touch-pause-btn')!;
    this.touchMapBtn = this.root.querySelector('#touch-map-btn')!;
    this.joystickZoneEl = this.root.querySelector('#joystick-zone')!;
    this.joystickKnobEl = this.root.querySelector('#joystick-knob')!;
    this.touchSprintBtn = this.root.querySelector('#touch-sprint-btn')!;
    this.touchCrouchBtn = this.root.querySelector('#touch-crouch-btn')!;
    this.touchLightBtn = this.root.querySelector('#touch-light-btn')!;
    this.touchFlashBtn = this.root.querySelector('#touch-flash-btn')!;
    this.touchTeleportBtn = this.root.querySelector('#touch-teleport-btn')!;
    this.touchOniBeamBtn = this.root.querySelector('#touch-oni-beam-btn')!;
    this.touchOniOrderBtn = this.root.querySelector('#touch-oni-order-btn')!;
    this.touchViewBtn = this.root.querySelector('#touch-view-btn')!;
    this.touchHideBtn = this.root.querySelector('#touch-hide-btn')!;

    this.minimapWrapEl.addEventListener('click', () => this.cycleMapMode());
    this.fullmapWrapEl.addEventListener('click', () => this.cycleMapMode());
    this.touchPauseBtn.addEventListener('click', () => handlers.onPauseRequest());
    this.touchMapBtn.addEventListener('click', () => this.cycleMapMode());

    this.setupTouchInputs(handlers);

    const diffGridEl = this.root.querySelector('#escape-diff-grid')!;
    const chaserRowEl = this.root.querySelector('#chaser-count-row')!;
    const survivorRowEl = this.root.querySelector('#survivor-count-row')!;
    const ctrlEscapeEl = this.root.querySelector('#controls-box-escape')!;
    const ctrlOniEl = this.root.querySelector('#controls-box-oni')!;
    const startBtnEl = this.root.querySelector('#start-btn')!;

    this.root.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.mode as GameMode;
        this.selectedMode = mode;
        this.root.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const isOni = mode === 'oni';
        diffGridEl.classList.toggle('hidden', isOni);
        chaserRowEl.classList.toggle('hidden', isOni);
        survivorRowEl.classList.toggle('hidden', !isOni);
        ctrlEscapeEl.classList.toggle('hidden', isOni);
        ctrlOniEl.classList.toggle('hidden', !isOni);
        startBtnEl.textContent = isOni
          ? '鬼として澄川の深夜へ出る（スタート）'
          : '澄川の深夜へ出る（スタート）';
      });
    });

    this.root.querySelectorAll('.area-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const area = (btn as HTMLElement).dataset.area as SpawnArea;
        this.selectedArea = area;
        this.root.querySelectorAll('.area-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    this.root.querySelectorAll('.diff-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const diff = (btn as HTMLElement).dataset.diff as Difficulty;
        this.selectedDifficulty = diff;
        this.root.querySelectorAll('.diff-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.selectedChaserCount = DIFFICULTY_CONFIG[diff].chaserCount;
        this.syncChaserCountButtons();
      });
    });

    this.root.querySelectorAll('#chaser-count-row .count-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cnt = Number((btn as HTMLElement).dataset.count || 1);
        this.selectedChaserCount = Math.max(1, Math.min(5, cnt));
        this.syncChaserCountButtons();
      });
    });

    this.root.querySelectorAll('#survivor-count-row .count-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cnt = Number((btn as HTMLElement).dataset.surv || 5);
        this.selectedSurvivorCount = Math.max(3, Math.min(8, cnt));
        this.root.querySelectorAll('#survivor-count-row .count-btn').forEach((b) => {
          b.classList.toggle('active', Number((b as HTMLElement).dataset.surv || 5) === this.selectedSurvivorCount);
        });
      });
    });

    const volInput = this.root.querySelector('#set-vol') as HTMLInputElement;
    const volLabel = this.root.querySelector('#set-vol-val')!;
    const sensInput = this.root.querySelector('#set-sens') as HTMLInputElement;
    const sensLabel = this.root.querySelector('#set-sens-val')!;
    const qualHighBtn = this.root.querySelector('#set-qual-high')!;
    const qualMedBtn = this.root.querySelector('#set-qual-med')!;

    const emitSettings = () => {
      saveGameSettings(this.settings);
      handlers.onSettingsChange?.({ ...this.settings });
    };

    volInput.addEventListener('input', () => {
      this.settings.masterVolume = Number(volInput.value) / 100;
      volLabel.textContent = `${volInput.value}%`;
      emitSettings();
    });
    sensInput.addEventListener('input', () => {
      this.settings.mouseSensitivity = Number(sensInput.value) / 100;
      sensLabel.textContent = `${this.settings.mouseSensitivity.toFixed(1)}x`;
      emitSettings();
    });
    qualHighBtn.addEventListener('click', () => {
      this.settings.quality = 'high';
      qualHighBtn.classList.add('active');
      qualMedBtn.classList.remove('active');
      emitSettings();
    });
    qualMedBtn.addEventListener('click', () => {
      this.settings.quality = 'medium';
      qualMedBtn.classList.add('active');
      qualHighBtn.classList.remove('active');
      emitSettings();
    });

    const shakeMildBtn = this.root.querySelector('#set-shake-mild')!;
    const shakeOffBtn = this.root.querySelector('#set-shake-off')!;
    shakeMildBtn.addEventListener('click', () => {
      this.settings.cameraShake = 'mild';
      shakeMildBtn.classList.add('active');
      shakeOffBtn.classList.remove('active');
      emitSettings();
    });
    shakeOffBtn.addEventListener('click', () => {
      this.settings.cameraShake = 'off';
      shakeOffBtn.classList.add('active');
      shakeMildBtn.classList.remove('active');
      emitSettings();
    });

    this.root.querySelector('#open-settings-btn')!.addEventListener('click', () => {
      this.settingsModalEl.classList.remove('hidden');
    });
    this.root.querySelector('#pause-settings-btn')!.addEventListener('click', () => {
      this.settingsModalEl.classList.remove('hidden');
    });
    this.root.querySelector('#close-settings-btn')!.addEventListener('click', () => {
      this.settingsModalEl.classList.add('hidden');
    });

    this.root.querySelector('#start-btn')!.addEventListener('click', () => {
      const count = this.selectedMode === 'oni' ? this.selectedSurvivorCount : this.selectedChaserCount;
      handlers.onStart(this.selectedMode, this.selectedDifficulty, this.selectedArea, count);
    });
    this.root.querySelector('#resume-btn')!.addEventListener('click', () => handlers.onResume());
    this.root.querySelector('#pause-retry-btn')!.addEventListener('click', () => handlers.onRetry());
    this.root.querySelector('#pause-title-btn')!.addEventListener('click', () => handlers.onBackToTitle());
    this.root.querySelector('#retry-btn')!.addEventListener('click', () => handlers.onRetry());
    this.root.querySelector('#title-btn')!.addEventListener('click', () => handlers.onBackToTitle());

    this.refreshBestSummary();
  }

  private syncChaserCountButtons(): void {
    this.root.querySelectorAll('#chaser-count-row .count-btn').forEach((btn) => {
      const cnt = Number((btn as HTMLElement).dataset.count || 1);
      btn.classList.toggle('active', cnt === this.selectedChaserCount);
    });
  }

  private refreshBestSummary(): void {
    const rec = loadBestRecord();
    const parts: string[] = [`逃走クリア: ${rec.totalClears}回`, `鬼勝利: ${rec.oniWins}回`];
    (['normal', 'hard', 'nightmare'] as Difficulty[]).forEach((d) => {
      const t = rec.bestTimes[d];
      if (t !== undefined) {
        const m = Math.floor(t / 60);
        const s = (t % 60).toFixed(1).padStart(4, '0');
        parts.push(`${DIFFICULTY_CONFIG[d].label}最速: ${m}:${s}`);
      }
    });
    if (rec.oniBestTime !== undefined) {
      const m = Math.floor(rec.oniBestTime / 60);
      const s = (rec.oniBestTime % 60).toFixed(1).padStart(4, '0');
      parts.push(`鬼最速: ${m}:${s}`);
    }
    this.bestSummaryEl.textContent = parts.join(' ／ ');

    const unlocked = new Set(rec.achievements);
    this.achievementsStripEl.innerHTML = ACHIEVEMENTS.map((a) => {
      const got = unlocked.has(a.id);
      return `<span class="ach-badge ${got ? 'unlocked' : ''}" title="${a.desc}">${got ? '★ ' : ''}${a.title}</span>`;
    }).join('');
  }

  public initMapData(mapData: MapData): void {
    this.mapDataRef = mapData;
    this.buildOffscreenBaseMap(mapData);
  }

  public cycleMapMode(): void {
    if (this.mapViewMode === 'mini') this.mapViewMode = 'full';
    else if (this.mapViewMode === 'full') this.mapViewMode = 'hidden';
    else this.mapViewMode = 'mini';
    this.syncMapVisibility();
  }

  private syncMapVisibility(): void {
    this.minimapWrapEl.classList.toggle('hidden', this.mapViewMode !== 'mini');
    this.fullmapWrapEl.classList.toggle('hidden', this.mapViewMode !== 'full');
  }

  public setLoadingStatus(text: string): void {
    this.loadingText.textContent = text;
  }

  public showTitle(): void {
    this.isPlayingActive = false;
    this.loadingScreen.classList.add('hidden');
    this.pauseScreen.classList.add('hidden');
    this.resultScreen.classList.add('hidden');
    this.settingsModalEl.classList.add('hidden');
    this.hudLayer.classList.add('hidden');
    this.refreshBestSummary();
    this.titleScreen.classList.remove('hidden');
  }

  public showPlaying(startAddress: string, mode: GameMode = 'escape'): void {
    this.activeMode = mode;
    const isOni = mode === 'oni';
    this.isPlayingActive = true;
    this.loadingScreen.classList.add('hidden');
    this.titleScreen.classList.add('hidden');
    this.pauseScreen.classList.add('hidden');
    this.resultScreen.classList.add('hidden');
    this.settingsModalEl.classList.add('hidden');
    this.hudLayer.classList.remove('hidden');
    this.mapViewMode = 'mini';
    this.syncMapVisibility();
    this.syncTouchUiVisibility();

    this.touchHideBtn.classList.toggle('hidden', isOni);
    this.touchCrouchBtn.classList.toggle('hidden', isOni);
    this.touchLightBtn.classList.toggle('hidden', isOni);
    this.touchTeleportBtn.classList.toggle('hidden', !isOni);
    this.touchOniBeamBtn.classList.toggle('hidden', !isOni);
    this.touchOniOrderBtn.classList.toggle('hidden', !isOni);

    this.introTimeEl.textContent = '202X年1月 午前 02:14 ― 札幌市南区 澄川';
    this.introLineEl.textContent = isOni
      ? '終電へ急ぐ逃走者たちを、雪の闇からすべて狩り尽くせ……'
      : '終電を逃した。雪の夜道で、誰かがこちらを見ている……';
    this.spawnGoalHintEl.textContent = isOni
      ? '逃走者が澄川駅へ入る前に捕獲せよ（[T] 跳躍 / [Q] パルス / [F] ビーム / [G] 指示）'
      : '澄川駅を目指せ（右上の澄川マップ・上部コンパスで方角確認）';

    this.cinematicIntroEl.classList.remove('hidden');
    this.cinematicIntroEl.style.opacity = '1';
    this.introTimer = 3.5;

    this.spawnAddrEl.textContent = `現在地：札幌市${startAddress}`;
    this.spawnBannerEl.classList.remove('hidden');
    this.spawnBannerEl.style.opacity = '1';
    this.bannerTimer = 4.6;
  }

  public showPause(visible: boolean): void {
    this.isPlayingActive = !visible;
    this.pauseScreen.classList.toggle('hidden', !visible);
  }

  private enableTouchMode(): void {
    if (this.touchModeEnabled) return;
    this.touchModeEnabled = true;
    document.body.classList.add('touch-mode');
    this.syncTouchUiVisibility();
  }

  private syncTouchUiVisibility(): void {
    this.touchControlsEl.classList.toggle('hidden', !this.touchModeEnabled);
    this.touchPauseBtn.classList.toggle('hidden', !this.touchModeEnabled);
    this.touchMapBtn.classList.toggle('hidden', !this.touchModeEnabled);
  }

  private setupTouchInputs(handlers: UiHandlers): void {
    if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
      this.enableTouchMode();
    }

    let joystickTouchId: number | null = null;
    let lookTouchId: number | null = null;
    let lastLookX = 0;
    let lastLookY = 0;

    const resetJoystick = () => {
      joystickTouchId = null;
      this.joystickKnobEl.style.transform = 'translate(0px, 0px)';
      handlers.onTouchMove(0, 0);
    };

    const updateJoystickFromTouch = (t: Touch) => {
      const rect = this.joystickZoneEl.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const maxR = rect.width * 0.38;
      let dx = t.clientX - cx;
      let dy = t.clientY - cy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) {
        dx = (dx / d) * maxR;
        dy = (dy / d) * maxR;
      }
      this.joystickKnobEl.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      handlers.onTouchMove(dx / maxR, -dy / maxR);
    };

    this.joystickZoneEl.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        this.enableTouchMode();
        if (joystickTouchId === null && e.changedTouches.length > 0) {
          const t = e.changedTouches[0];
          joystickTouchId = t.identifier;
          updateJoystickFromTouch(t);
        }
      },
      { passive: false }
    );

    this.joystickZoneEl.addEventListener(
      'touchmove',
      (e) => {
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === joystickTouchId) {
            updateJoystickFromTouch(t);
            break;
          }
        }
      },
      { passive: false }
    );

    const endJoystick = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === joystickTouchId) {
          resetJoystick();
          break;
        }
      }
    };
    this.joystickZoneEl.addEventListener('touchend', endJoystick);
    this.joystickZoneEl.addEventListener('touchcancel', endJoystick);

    // アクションボタン群
    this.touchSprintBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        this.touchSprintBtn.classList.add('active');
        handlers.onTouchSprintChange(true);
      },
      { passive: false }
    );
    const stopSprint = (e: TouchEvent) => {
      e.preventDefault();
      this.touchSprintBtn.classList.remove('active');
      handlers.onTouchSprintChange(false);
    };
    this.touchSprintBtn.addEventListener('touchend', stopSprint);
    this.touchSprintBtn.addEventListener('touchcancel', stopSprint);

    this.touchCrouchBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        const active = handlers.onTouchCrouchToggle();
        this.touchCrouchBtn.classList.toggle('active', active);
      },
      { passive: false }
    );

    this.touchLightBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchFlashlightToggle();
      },
      { passive: false }
    );

    this.touchFlashBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        if (this.activeMode === 'oni') handlers.onTouchOniPulse();
        else handlers.onTouchFlashStrobe();
      },
      { passive: false }
    );

    this.touchTeleportBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchOniTeleport();
      },
      { passive: false }
    );

    this.touchOniBeamBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchOniBeam();
      },
      { passive: false }
    );

    this.touchOniOrderBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchOniOrder();
      },
      { passive: false }
    );

    this.touchViewBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchViewToggle();
      },
      { passive: false }
    );

    this.touchHideBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchHideToggle();
      },
      { passive: false }
    );

    // 画面空き領域のドラッグで視点回転（左スティック・ボタンとマルチタッチ両立）
    window.addEventListener(
      'touchstart',
      (e) => {
        this.enableTouchMode();
        if (!this.isPlayingActive) return;
        const target = e.target as HTMLElement | null;
        if (
          target?.closest(
            '#joystick-zone, .touch-btn, #minimap-wrap, #fullmap-wrap, #touch-pause-btn, .screen-overlay'
          )
        ) {
          return;
        }
        if (lookTouchId === null && e.changedTouches.length > 0) {
          const t = e.changedTouches[0];
          lookTouchId = t.identifier;
          lastLookX = t.clientX;
          lastLookY = t.clientY;
        }
      },
      { passive: true }
    );

    window.addEventListener(
      'touchmove',
      (e) => {
        if (!this.isPlayingActive || lookTouchId === null) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === lookTouchId) {
            const dx = t.clientX - lastLookX;
            const dy = t.clientY - lastLookY;
            lastLookX = t.clientX;
            lastLookY = t.clientY;
            handlers.onTouchLook(dx, dy);
            break;
          }
        }
      },
      { passive: true }
    );

    const endLook = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === lookTouchId) {
          lookTouchId = null;
          break;
        }
      }
    };
    window.addEventListener('touchend', endLook);
    window.addEventListener('touchcancel', endLook);
  }

  public triggerScreenFlash(): void {
    this.flashOverlayAlpha = 0.85;
    this.flashOverlayEl.style.opacity = '0.85';
  }

  public showChaseToast(msg: string, tone: 'danger' | 'safe' | 'flash' = 'safe', duration = 2.4): void {
    this.chaseToastText = msg;
    this.chaseToastTone = tone;
    this.chaseToastTimer = duration;
  }

  public updateHud(
    dt: number,
    playerX: number,
    playerZ: number,
    playerYaw: number,
    location: LocationContext,
    stamina: number,
    viewMode: string,
    flashlightOn: boolean,
    isCrouching: boolean,
    hidingLabel: string | null,
    nearbyHideLabel: string | null,
    nearestChaserDist: number,
    isChasing: boolean,
    flashCooldown = 0,
    adrenalineActive = false,
    anyChaserSeeing = false,
    anyChaserStunned = false,
    oniState?: OniHudState
  ): void {
    if (this.flashOverlayAlpha > 0) {
      this.flashOverlayAlpha = Math.max(0, this.flashOverlayAlpha - dt * 2.4);
      this.flashOverlayEl.style.opacity = this.flashOverlayAlpha.toFixed(3);
    }

    if (this.chaseToastTimer > 0) {
      this.chaseToastTimer = Math.max(0, this.chaseToastTimer - dt);
    }

    if (this.introTimer > 0) {
      this.introTimer -= dt;
      if (this.introTimer <= 0.9) {
        this.cinematicIntroEl.style.opacity = String(Math.max(0, this.introTimer / 0.9));
      }
      if (this.introTimer <= 0) {
        this.cinematicIntroEl.classList.add('hidden');
      }
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0.8) {
        this.spawnBannerEl.style.opacity = String(Math.max(0, this.bannerTimer / 0.8));
      }
      if (this.bannerTimer <= 0) {
        this.spawnBannerEl.classList.add('hidden');
      }
    }

    // 逃走ステータス＆戦術ヒントバナー更新
    let statusMsg = '';
    let statusTone: 'danger' | 'safe' | 'flash' = 'danger';
    if (this.chaseToastTimer > 0 && this.chaseToastText) {
      statusMsg = this.chaseToastText;
      statusTone = this.chaseToastTone;
    } else if (oniState) {
      if (oniState.stunTimer > 0) {
        statusMsg = '逃走者の閃光を浴びた！少しひるんでいる…';
        statusTone = 'flash';
      } else if (oniState.warpLockTimer > 0.05) {
        statusMsg = `空間跳躍着地！（あと${oniState.warpLockTimer.toFixed(1)}sで移動可能）`;
        statusTone = 'flash';
      } else if (oniState.nearestStationSurvivorDist < 72) {
        statusMsg = `警告：逃走者が澄川駅へ接近中！（駅まで 約${Math.ceil(oniState.nearestStationSurvivorDist)}m）`;
        statusTone = 'danger';
      } else if (oniState.pulseActiveTimer > 0) {
        statusMsg = `気配パルス発動中（残り${Math.ceil(oniState.pulseActiveTimer)}s）：光る足跡と波紋を追え！`;
        statusTone = 'danger';
      }
    } else if (anyChaserStunned) {
      statusMsg = '鬼が閃光でひるんでいる！今のうちに距離を取れ';
      statusTone = 'flash';
    } else if (isChasing && anyChaserSeeing) {
      statusMsg = adrenalineActive
        ? '発見された！アドレナリン発動中 — 角を曲がって視線を切れ！'
        : '追跡されている！角を曲がるか [Q] 閃光で視線を切れ！';
      statusTone = 'danger';
    } else if (isChasing && !anyChaserSeeing) {
      statusMsg = nearbyHideLabel
        ? `視線を切った！今なら [E] ${nearbyHideLabel} に隠れられる`
        : '視線を切った！ライトを消して距離を取れば撒ける';
      statusTone = 'safe';
    }

    if (statusMsg) {
      this.chaseStatusEl.textContent = statusMsg;
      this.chaseStatusEl.className = `chase-status ${statusTone}`;
    } else {
      this.chaseStatusEl.className = 'chase-status hidden';
    }

    // 1. 左上・現在地パネル更新
    this.locAddrEl.textContent = `札幌市${location.address}`;
    this.locSubEl.textContent = `${location.nearestRoad} ／ 最寄: ${location.nearestLandmark}`;
    this.locGoalEl.textContent = oniState
      ? `狩り：残り ${oniState.survivorsRemaining}人 ／ 仲間鬼 ${oniState.allyCount}体 ／ 駅脱出 ${oniState.escapedCount}人`
      : `目標：澄川駅（${location.stationDirectionLabel}へ 約 ${location.stationDist}m）`;

    // 2. 上部中央・方位コンパス更新
    this.updateCompass(playerX, playerZ, playerYaw, oniState);

    // 3. 右上ミニマップ／全体マップ更新
    if (this.mapDataRef && this.baseMapCanvas) {
      if (this.mapViewMode === 'mini') {
        this.drawMiniMap(playerX, playerZ, playerYaw, oniState);
        this.minimapCaptionEl.textContent = `${location.address} [M] 拡大`;
      } else if (this.mapViewMode === 'full') {
        this.drawFullMap(playerX, playerZ, playerYaw, oniState);
      }
    }

    this.staminaFillEl.style.width = `${Math.max(0, Math.min(100, stamina))}%`;
    this.staminaWrapEl.style.opacity = stamina < 99 ? '1' : '0';

    this.hideFrameEl.classList.toggle('hidden', !hidingLabel);
    if (!oniState && hidingLabel) {
      this.promptEl.textContent = `[E] ${hidingLabel} から出る`;
      this.promptEl.classList.remove('hidden');
    } else if (!oniState && nearbyHideLabel) {
      this.promptEl.textContent = `[E] ${nearbyHideLabel} に隠れる`;
      this.promptEl.classList.remove('hidden');
    } else {
      this.promptEl.classList.add('hidden');
    }

    const mapLabel = this.mapViewMode === 'mini' ? 'ミニ' : this.mapViewMode === 'full' ? '全体' : 'OFF';
    if (oniState) {
      const warpTxt = oniState.teleportCooldown > 0.2 ? `${Math.ceil(oniState.teleportCooldown)}s` : '準備完了';
      const pulseTxt =
        oniState.pulseActiveTimer > 0.2
          ? `発動中`
          : oniState.pulseCooldown > 0.2
            ? `${Math.ceil(oniState.pulseCooldown)}s`
            : '準備完了';
      const beamName = oniState.beamAwakened ? '覚醒ビーム' : '呪縛ビーム';
      const beamTxt = !oniState.beamUnlocked
        ? 'Lv.2解放'
        : oniState.beamCooldown > 0.2
          ? `${Math.ceil(oniState.beamCooldown)}s`
          : oniState.beamAwakened
            ? '即感染OK'
            : '準備完了';
      const beamReady = oniState.beamUnlocked && oniState.beamCooldown <= 0.2;
      const orderTxt =
        oniState.oniOrder === 'defend_station' ? '駅封鎖' : oniState.oniOrder === 'regroup' ? '集結' : '自由包囲';

      this.statusEl.innerHTML = [
        `<span class="hud-pill ready">感染Lv.${oniState.oniLevel}</span>`,
        `<span class="hud-pill ${oniState.teleportCooldown <= 0.2 ? 'ready' : ''}">[T] 空間跳躍: ${warpTxt}</span>`,
        `<span class="hud-pill ${oniState.pulseCooldown <= 0.2 ? 'ready' : ''}">[Q] 気配パルス: ${pulseTxt}</span>`,
        `<span class="hud-pill ${beamReady ? 'ready' : ''}">[F] ${beamName}: ${beamTxt}</span>`,
        `<span class="hud-pill">[G] 仲間指示: ${orderTxt}</span>`,
        `<span class="hud-pill">[V] ${viewMode.toUpperCase()}</span>`,
        `<span class="hud-pill">[M] 地図: ${mapLabel}</span>`,
      ].join('');

      if (this.touchModeEnabled) {
        this.touchViewBtn.textContent = `視点${viewMode.toUpperCase()}`;
        const pulseReady = oniState.pulseCooldown <= 0.2;
        this.touchFlashBtn.classList.toggle('ready', pulseReady);
        this.touchFlashBtn.classList.toggle('cooldown', !pulseReady);
        this.touchFlashBtn.textContent =
          oniState.pulseCooldown > 0.2 ? `気配 ${Math.ceil(oniState.pulseCooldown)}s` : '気配Q';
        const warpReady = oniState.teleportCooldown <= 0.2;
        this.touchTeleportBtn.classList.toggle('cooldown', !warpReady);
        this.touchTeleportBtn.textContent =
          oniState.teleportCooldown > 0.2 ? `跳躍 ${Math.ceil(oniState.teleportCooldown)}s` : '空間跳躍T';
        this.touchOniBeamBtn.classList.toggle('ready', beamReady);
        this.touchOniBeamBtn.classList.toggle('cooldown', !beamReady);
        this.touchOniBeamBtn.textContent = !oniState.beamUnlocked
          ? 'ビームLv2'
          : oniState.beamCooldown > 0.2
            ? `ビーム ${Math.ceil(oniState.beamCooldown)}s`
            : oniState.beamAwakened
              ? '覚醒ビームF'
              : '呪縛ビームF';
        this.touchOniOrderBtn.textContent = `指示:${orderTxt}`;
      }
      this.vignetteEl.style.boxShadow =
        oniState.stunTimer > 0
          ? 'inset 0 0 130px rgba(255, 240, 190, 0.52)'
          : 'inset 0 0 110px rgba(45, 20, 95, 0.34)';
      return;
    }

    const flashLabel = flashCooldown > 0.2 ? `${Math.ceil(flashCooldown)}s` : '準備完了';
    const pills = [
      `<span class="hud-pill">[V] ${viewMode.toUpperCase()}</span>`,
      `<span class="hud-pill">[F] 懐中電灯: ${flashlightOn ? 'ON' : 'OFF'}</span>`,
      `<span class="hud-pill ${flashCooldown <= 0.2 ? 'ready' : ''}">[Q] 閃光: ${flashLabel}</span>`,
      `<span class="hud-pill">[M] 地図: ${mapLabel}</span>`,
    ];
    if (isCrouching) pills.push(`<span class="hud-pill">しゃがみ</span>`);
    if (adrenalineActive) pills.push(`<span class="hud-pill adrenaline">アドレナリン</span>`);
    this.statusEl.innerHTML = pills.join('');

    // タッチUI状態同期
    if (this.touchModeEnabled) {
      this.touchLightBtn.classList.toggle('active', flashlightOn);
      this.touchViewBtn.textContent = `視点${viewMode.toUpperCase()}`;
      this.touchCrouchBtn.classList.toggle('active', isCrouching);
      const flashReady = flashCooldown <= 0.2 && !hidingLabel;
      this.touchFlashBtn.classList.toggle('ready', flashReady);
      this.touchFlashBtn.classList.toggle('cooldown', !flashReady);
      this.touchFlashBtn.textContent = flashCooldown > 0.2 ? `閃光 ${Math.ceil(flashCooldown)}s` : '閃光Q';
      const canHide = Boolean(hidingLabel || nearbyHideLabel);
      this.touchHideBtn.classList.toggle('available', canHide);
      this.touchHideBtn.textContent = hidingLabel ? '外へ出る' : nearbyHideLabel ? '隠れる' : '隠れる';
    }

    let danger = 0;
    if (nearestChaserDist < 34) {
      danger = (1 - nearestChaserDist / 34) * (isChasing ? 0.72 : 0.35);
    }
    this.vignetteEl.style.boxShadow = `inset 0 0 130px rgba(175, 10, 22, ${danger.toFixed(3)})`;
  }

  private updateCompass(playerX: number, playerZ: number, playerYaw: number, oniState?: OniHudState): void {
    const heading = -playerYaw; // 0 = 北 (-Z), +PI/2 = 東 (+X)
    const fovHalf = (Math.PI * 105) / 180; // 表示幅 ±105°
    const items: string[] = [];

    const cardinals: [string, number][] = [
      ['北 N', 0],
      ['北東', Math.PI * 0.25],
      ['東 E', Math.PI * 0.5],
      ['南東', Math.PI * 0.75],
      ['南 S', Math.PI],
      ['南西', -Math.PI * 0.75],
      ['西 W', -Math.PI * 0.5],
      ['北西', -Math.PI * 0.25],
    ];

    for (const [label, angle] of cardinals) {
      const rel = normAngle(angle - heading);
      if (Math.abs(rel) <= fovHalf) {
        const pct = 50 + (rel / fovHalf) * 50;
        if (pct < 7.5 || pct > 92.5) continue;
        const isMain = label.length >= 3;
        items.push(
          `<span class="compass-mark ${isMain ? 'main' : ''}" style="left:${pct.toFixed(1)}%">${label}</span>`
        );
      }
    }

    if (this.mapDataRef) {
      const goal = this.mapDataRef.getGoalPosition();
      const stationBearing = Math.atan2(goal.x - playerX, -(goal.z - playerZ));
      const relStation = normAngle(stationBearing - heading);
      const clampedPct = Math.max(12, Math.min(88, 50 + (relStation / fovHalf) * 50));
      items.push(
        `<span class="compass-station" style="left:${clampedPct.toFixed(1)}%">[N]澄川駅</span>`
      );
    }

    if (oniState && oniState.pulseActiveTimer > 0) {
      for (const sp of oniState.survivorPositions) {
        const bearing = Math.atan2(sp.x - playerX, -(sp.z - playerZ));
        const rel = normAngle(bearing - heading);
        const clamped = Math.max(8, Math.min(92, 50 + (rel / fovHalf) * 50));
        items.push(`<span class="compass-ping" style="left:${clamped.toFixed(1)}%"></span>`);
      }
    }

    this.compassTrackEl.innerHTML = items.join('');
  }

  private buildOffscreenBaseMap(mapData: MapData): void {
    const { minX, maxX, minZ, maxZ } = mapData.bounds;
    const spanX = maxX - minX; // 1200
    const spanZ = maxZ - minZ; // 1600
    const scale = 0.6; // 720 x 960
    const W = Math.round(spanX * scale);
    const H = Math.round(spanZ * scale);

    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    const toPx = (x: number, z: number): [number, number] => [(x - minX) * scale, (z - minZ) * scale];

    ctx.fillStyle = '#08101c';
    ctx.fillRect(0, 0, W, H);

    // 学校敷地
    ctx.fillStyle = 'rgba(217, 119, 6, 0.28)';
    for (const sc of mapData.raw.schools ?? []) {
      if (sc.polygon.length < 3) continue;
      ctx.beginPath();
      sc.polygon.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
    }

    // 公園
    ctx.fillStyle = 'rgba(28, 92, 62, 0.52)';
    for (const p of mapData.raw.parks) {
      if (p.polygon.length < 3) continue;
      ctx.beginPath();
      p.polygon.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
    }

    // 精進川
    ctx.strokeStyle = '#1d4ed8';
    ctx.lineWidth = 4;
    for (const w of mapData.raw.waterways) {
      ctx.beginPath();
      w.points.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // 建物フットプリント
    for (const b of mapData.raw.buildings) {
      if (b.polygon.length < 3) continue;
      ctx.fillStyle = b.category === 'commercial' ? '#33445c' : b.category === 'apartments' ? '#253347' : '#182232';
      ctx.beginPath();
      b.polygon.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
    }

    // 道路網
    for (const r of mapData.raw.roads) {
      const isMain = r.type === 'primary' || r.type === 'secondary' || r.type === 'tertiary';
      ctx.strokeStyle = isMain ? '#94a3b8' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = isMain ? 4.2 : 1.6;
      ctx.beginPath();
      r.points.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // 地下鉄南北線
    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 3.8;
    for (const line of mapData.raw.subwayLines) {
      ctx.beginPath();
      line.points.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // 通り名・エリア名・主要店舗名
    ctx.font = 'bold 13px sans-serif';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    const seenRoads = new Set<string>();
    for (const r of mapData.raw.roads) {
      if (!r.name || seenRoads.has(r.name) || r.points.length < 2) continue;
      seenRoads.add(r.name);
      const mid = r.points[Math.floor(r.points.length / 2)];
      const [px, py] = toPx(mid[0], mid[1]);
      ctx.fillText(r.name, px + 4, py - 4);
    }

    ctx.font = 'bold 12px sans-serif';
    ctx.fillStyle = 'rgba(251, 191, 36, 0.9)';
    for (const lm of mapData.raw.landmarks) {
      if (!/セイコー|セブン|マックスバリュ|東光|コープ|純連|ツルハ|図書館|ENEOS|郵便局|病院/.test(lm.name)) {
        continue;
      }
      const [px, py] = toPx(lm.x, lm.z);
      ctx.fillRect(px - 2, py - 2, 4, 4);
      ctx.fillText(lm.name.slice(0, 7), px + 5, py + 4);
    }

    // 学校名ラベル
    ctx.font = 'bold 12px sans-serif';
    ctx.fillStyle = '#fdba74';
    for (const sc of mapData.raw.schools ?? []) {
      const [px, py] = toPx(sc.cx, sc.cz);
      ctx.fillText(sc.name.replace('札幌市立', '').slice(0, 8), px - 18, py + 4);
    }

    // 主要公園名ラベル
    ctx.font = '11px sans-serif';
    ctx.fillStyle = 'rgba(134, 239, 172, 0.85)';
    for (const p of mapData.raw.parks) {
      if (!p.name || p.polygon.length < 3) continue;
      if (!/精進川|さくら|トリム|きよすみ|すずらん|天神山緑地/.test(p.name)) continue;
      const cx = p.polygon.reduce((s, pt) => s + pt[0], 0) / p.polygon.length;
      const cz = p.polygon.reduce((s, pt) => s + pt[1], 0) / p.polygon.length;
      const [px, py] = toPx(cx, cz);
      ctx.fillText(p.name, px - 22, py + 3);
    }

    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = 'rgba(147, 197, 253, 0.55)';
    const areaLabels: [string, number, number][] = [
      ['澄川3条', -85, -120],
      ['澄川4条', 45, 220],
      ['澄川5条', 235, 580],
      ['澄川6条', 490, 420],
    ];
    for (const [label, ax, az] of areaLabels) {
      const [px, py] = toPx(ax, az);
      ctx.fillText(label, px - 25, py);
    }

    // 澄川駅マーカー
    const goal = mapData.getGoalPosition();
    const [gx, gy] = toPx(goal.x, goal.z);
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.arc(gx, gy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#bbf7d0';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('澄川駅', gx + 11, gy + 5);

    this.baseMapCanvas = c;
  }

  private drawMiniMap(playerX: number, playerZ: number, playerYaw: number, oniState?: OniHudState): void {
    if (!this.baseMapCanvas || !this.mapDataRef) return;
    const ctx = this.minimapCanvas.getContext('2d')!;
    const W = this.minimapCanvas.width;
    const H = this.minimapCanvas.height;
    const { minX, minZ } = this.mapDataRef.bounds;
    const baseScale = 0.6;

    const pxOnBase = (playerX - minX) * baseScale;
    const pzOnBase = (playerZ - minZ) * baseScale;
    const cropHalf = 115; // 約 ±190m を表示

    ctx.fillStyle = '#08101c';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(
      this.baseMapCanvas,
      pxOnBase - cropHalf,
      pzOnBase - cropHalf,
      cropHalf * 2,
      cropHalf * 2,
      0,
      0,
      W,
      H
    );

    // 澄川駅方向ガイド点線
    const goal = this.mapDataRef.getGoalPosition();
    const gx = W * 0.5 + ((goal.x - playerX) * baseScale * W) / (cropHalf * 2);
    const gy = H * 0.5 + ((goal.z - playerZ) * baseScale * H) / (cropHalf * 2);
    ctx.save();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(W * 0.5, H * 0.5);
    ctx.lineTo(gx, gy);
    ctx.stroke();
    ctx.restore();

    if (oniState) {
      const worldToMini = (wx: number, wz: number): [number, number] => [
        W * 0.5 + ((wx - playerX) * baseScale * W) / (cropHalf * 2),
        H * 0.5 + ((wz - playerZ) * baseScale * H) / (cropHalf * 2),
      ];
      ctx.fillStyle = '#f87171';
      for (const a of oniState.allyPositions) {
        const [ax, ay] = worldToMini(a.x, a.z);
        ctx.beginPath();
        ctx.arc(ax, ay, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      if (oniState.pulseActiveTimer > 0) {
        for (const s of oniState.survivorPositions) {
          const [sx, sy] = worldToMini(s.x, s.z);
          ctx.fillStyle = '#fbbf24';
          ctx.beginPath();
          ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(248, 113, 113, 0.9)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(sx, sy, 9 + ((performance.now() * 0.02) % 8), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // プレイヤー視界扇形 & 現在地ドット
    this.drawPlayerMarker(ctx, W * 0.5, H * 0.5, playerYaw);
  }

  private drawFullMap(playerX: number, playerZ: number, playerYaw: number, oniState?: OniHudState): void {
    if (!this.baseMapCanvas || !this.mapDataRef) return;
    const ctx = this.fullmapCanvas.getContext('2d')!;
    const W = this.fullmapCanvas.width;
    const H = this.fullmapCanvas.height;
    const { minX, maxX, minZ, maxZ } = this.mapDataRef.bounds;

    ctx.drawImage(this.baseMapCanvas, 0, 0, W, H);
    if (oniState) {
      const toFull = (wx: number, wz: number): [number, number] => [
        ((wx - minX) / (maxX - minX)) * W,
        ((wz - minZ) / (maxZ - minZ)) * H,
      ];
      ctx.fillStyle = '#f87171';
      for (const a of oniState.allyPositions) {
        const [ax, ay] = toFull(a.x, a.z);
        ctx.beginPath();
        ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      if (oniState.pulseActiveTimer > 0) {
        for (const s of oniState.survivorPositions) {
          const [sx, sy] = toFull(s.x, s.z);
          ctx.fillStyle = '#fbbf24';
          ctx.beginPath();
          ctx.arc(sx, sy, 5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    const px = ((playerX - minX) / (maxX - minX)) * W;
    const py = ((playerZ - minZ) / (maxZ - minZ)) * H;
    this.drawPlayerMarker(ctx, px, py, playerYaw);
  }

  private drawPlayerMarker(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    playerYaw: number
  ): void {
    // 視界方向：forward = (-sin(yaw), -cos(yaw))
    const canvasAngle = Math.atan2(-Math.cos(playerYaw), -Math.sin(playerYaw));
    ctx.fillStyle = 'rgba(56, 189, 248, 0.3)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, 24, canvasAngle - 0.48, canvasAngle + 0.48);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  public showResult(result: GameResult, mapData: MapData): void {
    this.isPlayingActive = false;
    this.hudLayer.classList.add('hidden');
    this.pauseScreen.classList.add('hidden');
    this.resultScreen.classList.remove('hidden');

    const mins = Math.floor(result.elapsedSec / 60);
    const secs = (result.elapsedSec % 60).toFixed(1).padStart(4, '0');
    const newBadge = result.isNewBest ? `<span class="new-best-pill">NEW RECORD!</span>` : '';
    const isVictory = result.outcome === 'escaped' || result.outcome === 'oni_win';

    if (result.outcome === 'escaped') {
      this.resultTitleEl.textContent = '澄川駅 到達 ― ESCAPED!';
      this.resultTitleEl.className = 'result-title escaped';
      this.resultSubEl.textContent = 'あなたは真冬の澄川を駆け抜け、地下鉄澄川駅へ逃げ切りました。';
    } else if (result.outcome === 'caught') {
      this.resultTitleEl.textContent = '捕獲 ― GAME OVER';
      this.resultTitleEl.className = 'result-title caught';
      this.resultSubEl.textContent = '澄川の雪闇の中で「それ」に追いつかれてしまった……。';
    } else if (result.outcome === 'oni_win') {
      this.resultTitleEl.textContent = '狩猟完了 ― HUNT VICTORY!';
      this.resultTitleEl.className = 'result-title escaped';
      this.resultSubEl.textContent = '仲間を増やしながら澄川の夜を支配し、逃走者たちを追い詰めました。';
    } else {
      this.resultTitleEl.textContent = '逃走許す ― HUNT FAILED';
      this.resultTitleEl.className = 'result-title caught';
      this.resultSubEl.textContent = '多くの逃走者に地下鉄澄川駅へ逃げ込まれてしまった……。';
    }

    this.resultRankEl.textContent = isVictory ? result.rank : 'F';
    this.resultRankEl.className = `result-rank-badge ${isVictory ? `rank-${result.rank}` : ''}`;

    if (result.mode === 'oni') {
      this.resultStatsEl.innerHTML = `
        <div>モード：<strong>鬼モード（増え鬼ハンター）</strong> ／ 対象：<strong>${result.survivorCount ?? 5}人</strong></div>
        <div>捕獲（感染）：<strong>${result.infectedCount ?? 0}人</strong> ／ 駅脱出許す：<strong>${result.escapedCount ?? 0}人</strong></div>
        <div>タイム：<strong>${mins}:${secs}</strong>${newBadge} ／ 移動距離：<strong>${Math.round(result.distanceMeters)}m</strong></div>
        <div>スタート地点：<strong>札幌市${result.startAddress}</strong></div>
      `;
      this.resultLegendEl.innerHTML = `
        <span style="color: #38bdf8;">■ あなた(鬼)</span> ／
        <span style="color: #f87171;">■ 仲間鬼</span> ／
        <span style="color: #fbbf24;">■ 逃走者</span> ／
        <span style="color: #34d399;">● 澄川駅</span>
      `;
    } else {
      this.resultStatsEl.innerHTML = `
        <div>難易度：<strong>${DIFFICULTY_CONFIG[result.difficulty].label}</strong> ／ 追跡者：<strong>${result.chaserCount}体</strong></div>
        <div>タイム：<strong>${mins}:${secs}</strong>${newBadge} ／ 移動距離：<strong>${Math.round(result.distanceMeters)}m</strong></div>
        <div>スタート地点：<strong>札幌市${result.startAddress}</strong></div>
        <div>遭遇：<strong>${result.encounters}回</strong> ／ 見失わせ：<strong>${result.sightBreaks}回</strong> ／ 閃光ヒット：<strong>${result.flashHits}回</strong> ／ 隠れた回数：<strong>${result.hides}回</strong></div>
      `;
      this.resultLegendEl.innerHTML = `
        <span style="color: #38bdf8;">■ あなた</span> ／
        <span style="color: #f87171;">■ 鬼</span> ／
        <span style="color: #34d399;">● 澄川駅</span>
      `;
    }

    const newly = new Set(result.newlyUnlocked ?? []);
    if (newly.size > 0) {
      this.resultAchEl.innerHTML = ACHIEVEMENTS.filter((a) => newly.has(a.id))
        .map((a) => `<span class="ach-badge unlocked">🏆 新規実績解除：${a.title}</span>`)
        .join('');
    } else {
      this.resultAchEl.innerHTML = '';
    }

    this.drawResultTrailMap(result, mapData);
  }

  private drawResultTrailMap(result: GameResult, mapData: MapData): void {
    const ctx = this.resultCanvas.getContext('2d')!;
    const W = this.resultCanvas.width;
    const H = this.resultCanvas.height;
    const { minX, maxX, minZ, maxZ } = mapData.bounds;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;

    const toPx = (x: number, z: number): [number, number] => [
      ((x - minX) / spanX) * W,
      ((z - minZ) / spanZ) * H,
    ];

    ctx.fillStyle = '#070d18';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(130, 160, 200, 0.28)';
    for (const r of mapData.raw.roads) {
      ctx.lineWidth = r.type === 'primary' || r.type === 'secondary' ? 1.8 : 0.8;
      ctx.beginPath();
      r.points.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
    ctx.lineWidth = 2.5;
    for (const line of mapData.raw.subwayLines) {
      ctx.beginPath();
      line.points.forEach(([x, z], idx) => {
        const [px, py] = toPx(x, z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    const [s5x, s5y] = toPx(240, 620);
    ctx.fillStyle = 'rgba(180, 205, 235, 0.45)';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText('澄川5条エリア', s5x - 36, s5y);

    // 逃走者AIの軌跡（鬼モード）
    if (result.survivorTrails) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.5;
      for (const trail of result.survivorTrails) {
        if (trail.length < 2) continue;
        ctx.beginPath();
        trail.forEach((pt, idx) => {
          const [px, py] = toPx(pt.x, pt.z);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }
    }

    // 鬼／仲間鬼の軌跡
    ctx.strokeStyle = 'rgba(248, 113, 113, 0.72)';
    ctx.lineWidth = 1.6;
    for (const trail of result.chaserTrails) {
      if (trail.length < 2) continue;
      ctx.beginPath();
      trail.forEach((pt, idx) => {
        const [px, py] = toPx(pt.x, pt.z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // プレイヤー軌跡
    if (result.playerTrail.length >= 2) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      result.playerTrail.forEach((pt, idx) => {
        const [px, py] = toPx(pt.x, pt.z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      const [sx, sy] = toPx(result.playerTrail[0].x, result.playerTrail[0].z);
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(sx, sy, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 捕獲(×) / 脱出(★) イベントマーカー
    for (const ev of result.eventMarkers ?? []) {
      const [ex, ey] = toPx(ev.x, ev.z);
      ctx.font = 'bold 12px sans-serif';
      ctx.fillStyle = ev.kind === 'infect' ? '#f87171' : '#fde047';
      ctx.fillText(ev.kind === 'infect' ? '✕' : '★', ex - 5, ey + 4);
    }

    const goal = mapData.getGoalPosition();
    const [gx, gy] = toPx(goal.x, goal.z);
    ctx.fillStyle = '#34d399';
    ctx.beginPath();
    ctx.arc(gx, gy, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function normAngle(a: number): number {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v < -Math.PI) v += Math.PI * 2;
  return v;
}
