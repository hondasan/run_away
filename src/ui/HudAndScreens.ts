import type { OnlineSessionSnapshot } from '../online/OnlineSessionManager';
import {
  ONLINE_AI_SURVIVOR_OPTIONS,
  QUICK_STAMPS,
  SURVIVAL_TIME_OPTIONS,
  buildInviteUrl,
  formatSurvivalTimeLabel,
  loadNickname,
  normalizeRoomCode,
  saveNickname,
  type MatchSeriesFormat,
  type OnlineRoomConfig,
  type QuickStampId,
  type RoleAssignment,
  type StageSize,
  type WeatherPreset,
} from '../online/OnlineTypes';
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
  type OnlineRule,
  type SpawnArea,
  type TouchUiScale,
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
  isOnlinePvP?: boolean;
}

export interface OnlineHudState {
  rule: OnlineRule;
  remainingSec: number;
  timeLimitSec: number;
  localRole: 'oni' | 'survivor';
  opponentName: string;
  pingMs: number | null;
  snareTimer: number;
  survivorsRemaining: number;
}

export interface HudExtraState {
  isExhausted?: boolean;
  hasDisguiseMask?: boolean;
  disguiseTimer?: number;
  stageRadius?: number | null;
  maskPositions?: { x: number; z: number }[];
  finalPhase?: boolean;
  activeWeatherEvent?: 'none' | 'blizzard' | 'blackout';
}

export interface UiHandlers {
  onStart: (mode: GameMode, difficulty: Difficulty, area: SpawnArea, count: number) => void;
  onResume: () => void;
  onRetry: () => void;
  onBackToTitle: () => void;
  onPauseRequest: () => void;
  onSettingsChange?: (settings: GameSettings) => void;
  onOnlineCreateRoom?: (nickname: string) => void;
  onOnlineJoinRoom?: (roomCode: string, nickname: string) => void;
  onOnlineConfigChange?: (patch: Partial<OnlineRoomConfig>) => void;
  onOnlineStartMatch?: () => void;
  onOnlineLeaveRoom?: () => void;
  onOnlineRematch?: (swapRoles: boolean) => void;
  onOnlineReturnLobby?: () => void;
  onOnlineSendStamp?: (stamp: QuickStampId) => void;
  onUiSound?: (kind: 'click' | 'confirm' | 'back') => void;
  onTouchMove: (x: number, y: number) => void;
  onTouchLook: (dx: number, dy: number) => void;
  onTouchSprintChange: (active: boolean) => void;
  onTouchSprintToggle: () => boolean;
  onTouchAutoSprintChange: (active: boolean) => void;
  onTouchQuickTurn: () => void;
  onTouchDisguise?: () => void;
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
  private pauseSubEl!: HTMLElement;
  private pauseRetryBtn!: HTMLButtonElement;
  private pauseTitleBtn!: HTMLButtonElement;
  private resultScreen!: HTMLElement;
  private hudLayer!: HTMLElement;

  // オンラインUI
  private onlineLobbyScreen!: HTMLElement;
  private onlineNickInput!: HTMLInputElement;
  private onlineCodeInput!: HTMLInputElement;
  private lobbyCodeEl!: HTMLElement;
  private lobbyConnBadgeEl!: HTMLElement;
  private lobbyErrorBoxEl!: HTMLElement;
  private lobbyHostNameEl!: HTMLElement;
  private lobbyGuestNameEl!: HTMLElement;
  private lobbyHostRoleEl!: HTMLElement;
  private lobbyGuestRoleEl!: HTMLElement;
  private lobbyScoreBarEl!: HTMLElement;
  private lobbySettingsEl!: HTMLElement;
  private lobbyTimeRowEl!: HTMLElement;
  private lobbyStartBtn!: HTMLButtonElement;
  private lobbyWaitHintEl!: HTMLElement;
  private lobbyCopyHintEl!: HTMLElement;
  private onlineMatchBarEl!: HTMLElement;
  private onlineDisconnectModal!: HTMLElement;
  private onlineDisconnectMsgEl!: HTMLElement;
  private soloResultActionsEl!: HTMLElement;
  private onlineResultActionsEl!: HTMLElement;
  private onlineRematchSwapBtn!: HTMLButtonElement;
  private onlineRematchSameBtn!: HTMLButtonElement;
  private onlineBackLobbyBtn!: HTMLButtonElement;
  private onlineGuestWaitEl!: HTMLElement;
  private onlineGuestLeaveBtn!: HTMLButtonElement;
  private latestLobbySnap: OnlineSessionSnapshot | null = null;
  private lastMapDrawAt = 0;
  private lastStatusHtml = '';
  private lastCompassHtml = '';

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
  private onlineSeriesBannerEl!: HTMLElement;
  private onlineHighlightsEl!: HTMLElement;

  private loadingBarFillEl!: HTMLElement;
  private loadingPctEl!: HTMLElement;
  private loadingTipEl!: HTMLElement;
  private countdownOverlayEl!: HTMLElement;
  private countdownRoleEl!: HTMLElement;
  private countdownSubEl!: HTMLElement;
  private countdownNumEl!: HTMLElement;
  private disguiseFrameEl!: HTMLElement;
  private disguisePillEl!: HTMLElement;
  private stampToastEl!: HTMLElement;
  private stampToastTimer: ReturnType<typeof setTimeout> | null = null;

  private touchControlsEl!: HTMLElement;
  private touchPauseBtn!: HTMLElement;
  private touchMapBtn!: HTMLElement;
  private joystickZoneEl!: HTMLElement;
  private joystickKnobEl!: HTMLElement;
  private touchSprintBtn!: HTMLElement;
  private touchCrouchBtn!: HTMLElement;
  private touchLightBtn!: HTMLElement;
  private touchFlashBtn!: HTMLElement;
  private touchDisguiseBtn!: HTMLElement;
  private touchTeleportBtn!: HTMLElement;
  private touchOniBeamBtn!: HTMLElement;
  private touchOniOrderBtn!: HTMLElement;
  private touchViewBtn!: HTMLElement;
  private touchHideBtn!: HTMLElement;
  private touchQuickTurnBtn!: HTMLElement;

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

    const stampButtonsHtml = QUICK_STAMPS.map(
      (s) =>
        `<button class="stamp-btn" data-stamp="${s.id}">${s.emoji} ${s.label}</button>`
    ).join('');

    this.root.innerHTML = `
      <div id="loading-screen" class="screen-overlay">
        <div class="loading-box">
          <div class="loading-badge">SUMIKAWA ESCAPE</div>
          <div style="font-size: 20px; font-weight: 700; margin-bottom: 10px;">札幌市南区・澄川 地形データ読込中...</div>
          <div class="loading-bar-wrap">
            <div id="loading-bar-fill" class="loading-bar-fill" style="width: 6%;"></div>
          </div>
          <div class="loading-meta-row">
            <div id="loading-text">国土地理院標高・道路網・建物を構築しています</div>
            <div id="loading-pct" class="loading-pct">6%</div>
          </div>
          <div id="loading-tip" class="loading-tip">TIPS: しゃがみ移動中は雪の上に足跡が残らない。気配パルス対策に有効。</div>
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
            <button class="mode-btn active" data-mode="escape">逃走モード（対AI）</button>
            <button class="mode-btn oni" data-mode="oni">鬼モード（対AI）</button>
            <button class="mode-btn online" data-mode="online">オンライン対戦（1vs1）</button>
          </div>

          <div id="solo-config-wrap">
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
              <div class="ctrl-item"><kbd>F</kbd> 懐中電灯 / <kbd>E</kbd> 隠れる / <kbd>X</kbd>・中クリック 180°反転</div>
              <div class="ctrl-item"><kbd>Q</kbd> 閃光目くらまし（25秒CT） / <kbd>1</kbd> 鬼変装マスク</div>
              <div class="ctrl-item"><kbd>V</kbd> FPS/TPS / <kbd>M</kbd> 地図切替</div>
              <div class="ctrl-item"><kbd>iPad</kbd> 左スティック(歩き専用)・右ボタン長押しダッシュ</div>
            </div>

            <div id="controls-box-oni" class="controls-box hidden">
              <div class="ctrl-item"><kbd>WASD</kbd> 追跡移動 / <kbd>Shift</kbd> 捕獲ダッシュ</div>
              <div class="ctrl-item"><kbd>T</kbd> 空間跳躍 / <kbd>X</kbd>・中クリック 180°反転</div>
              <div class="ctrl-item"><kbd>Q</kbd> 気配パルス（物陰の完全隠密は非感知）</div>
              <div class="ctrl-item"><kbd>F</kbd> 呪縛ビーム（Lv.2解放） / 覚醒即感染（Lv.4）</div>
              <div class="ctrl-item"><kbd>G</kbd> 仲間指示（自由包囲／駅封鎖／集結）</div>
              <div class="ctrl-item"><kbd>増え鬼</kbd> 捕獲で速度＆能力強化・過半数捕獲で勝利</div>
            </div>

            <button id="start-btn" class="primary-btn">澄川の深夜へ出る（スタート）</button>
          </div>

          <div id="online-entry-wrap" class="online-entry-wrap hidden">
            <p class="online-note">
              完全無料・登録不要のサーバーレスP2P対戦（鬼1人 vs 逃走者1人 ＋ 増え鬼AI）。<br>
              合言葉または招待URLを友達に送って対戦できます（通信環境によっては一部Wi-Fiで繋がらない場合があります）。
            </p>
            <div class="online-form-row">
              <label for="online-nick-input">ニックネーム（12文字まで）</label>
              <input id="online-nick-input" type="text" maxlength="12" value="${loadNickname()}" placeholder="プレイヤー" />
            </div>
            <div class="online-entry-grid">
              <div class="online-entry-box">
                <div class="online-box-title">ホストとして部屋を作る</div>
                <p class="online-box-desc">合言葉を発行し、ルール・制限時間を決めて友達を待ちます。</p>
                <button id="online-create-btn" class="primary-btn" style="margin-top: 10px;">ルームを作成</button>
              </div>
              <div class="online-entry-box">
                <div class="online-box-title">友達の部屋に参加する</div>
                <input id="online-code-input" type="text" maxlength="8" placeholder="合言葉（例: K7M4XP）" style="text-transform: uppercase;" />
                <button id="online-join-btn" class="secondary-btn" style="margin-top: 8px; width: 100%;">合言葉で参加</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div id="online-lobby-screen" class="screen-overlay hidden">
        <div class="title-card online-lobby-card">
          <div class="title-top-row">
            <div>
              <div class="title-badge">ONLINE P2P MATCH LOBBY (1vs1 + AI)</div>
              <h2 style="font-size: 22px; margin-top: 2px;">澄川深夜 オンライン対戦ロビー</h2>
            </div>
            <div id="lobby-conn-badge" class="lobby-conn-badge">待機中</div>
          </div>

          <div class="lobby-code-bar">
            <div>
              <div style="font-size: 11px; color: #93c5fd;">合言葉（ルームコード）</div>
              <div id="lobby-room-code" class="lobby-room-code">------</div>
            </div>
            <div class="lobby-copy-btns">
              <button id="lobby-copy-code-btn" class="icon-btn">合言葉をコピー</button>
              <button id="lobby-copy-url-btn" class="icon-btn">招待URLをコピー</button>
            </div>
          </div>
          <div id="lobby-copy-hint" class="lobby-copy-hint"></div>
          <div id="lobby-error-box" class="lobby-error-box hidden"></div>

          <div class="lobby-players-grid">
            <div class="lobby-player-card">
              <div class="lobby-player-tag">HOST</div>
              <div id="lobby-host-name" class="lobby-player-name">ホスト</div>
              <div id="lobby-host-role" class="lobby-player-role">鬼</div>
            </div>
            <div class="lobby-player-card">
              <div class="lobby-player-tag guest">GUEST</div>
              <div id="lobby-guest-name" class="lobby-player-name">参加待機中...</div>
              <div id="lobby-guest-role" class="lobby-player-role">逃走者</div>
            </div>
          </div>
          <div id="lobby-score-bar" class="lobby-score-bar hidden"></div>

          <div id="lobby-settings" class="lobby-settings">
            <div class="chaser-count-row">
              <span class="chaser-count-label">対戦ルール</span>
              <div class="chaser-count-btns">
                <button class="count-btn" data-online-rule="station">澄川駅脱出</button>
                <button class="count-btn" data-online-rule="survival">時間制限サバイバル</button>
              </div>
            </div>

            <div id="lobby-time-row" class="chaser-count-row hidden">
              <span class="chaser-count-label">制限時間（逃げ切り勝利）</span>
              <div class="chaser-count-btns">
                ${SURVIVAL_TIME_OPTIONS.map(
                  (sec) => `<button class="count-btn" data-online-time="${sec}">${formatSurvivalTimeLabel(sec)}</button>`
                ).join('')}
              </div>
            </div>

            <div class="chaser-count-row">
              <span class="chaser-count-label">エリア</span>
              <div class="chaser-count-btns">
                <button class="count-btn" data-online-area="random">澄川全域</button>
                <button class="count-btn" data-online-area="sumikawa5">澄川5条</button>
                <button class="count-btn" data-online-area="hiragishi">平岸通</button>
              </div>
            </div>

            <div class="chaser-count-row">
              <span class="chaser-count-label">街のAI逃走者（増え鬼エサ）</span>
              <div class="chaser-count-btns">
                ${ONLINE_AI_SURVIVOR_OPTIONS.map(
                  (cnt) => `<button class="count-btn" data-online-ai="${cnt}">${cnt}人</button>`
                ).join('')}
              </div>
            </div>

            <div class="chaser-count-row">
              <span class="chaser-count-label">役職割り当て</span>
              <div class="chaser-count-btns">
                <button class="count-btn" data-online-role="host_oni">ホストが鬼</button>
                <button class="count-btn" data-online-role="host_survivor">ホストが逃走者</button>
                <button class="count-btn" data-online-role="random">ランダム</button>
              </div>
            </div>

            <div class="chaser-count-row">
              <span class="chaser-count-label">ステージ広さ</span>
              <div class="chaser-count-btns">
                <button class="count-btn" data-online-stage="compact">狭い（300m）</button>
                <button class="count-btn" data-online-stage="medium">標準（500m）</button>
                <button class="count-btn" data-online-stage="full">広い（澄川全域）</button>
              </div>
            </div>

            <div class="chaser-count-row">
              <span class="chaser-count-label">天候・ハプニング</span>
              <div class="chaser-count-btns">
                <button class="count-btn" data-online-weather="normal">通常（雪夜）</button>
                <button class="count-btn" data-online-weather="blizzard">猛吹雪</button>
                <button class="count-btn" data-online-weather="blackout">停電ナイト</button>
                <button class="count-btn" data-online-weather="random">ランダム事件</button>
              </div>
            </div>

            <div class="chaser-count-row">
              <span class="chaser-count-label">連戦形式 ＆ 鬼変装マスク（40秒AI騙し）</span>
              <div class="chaser-count-btns">
                <button class="count-btn" data-online-series="free">フリー</button>
                <button class="count-btn" data-online-series="bo3">3本先取</button>
                <button class="count-btn" data-online-series="bo5">5本先取</button>
                <button class="count-btn" data-online-mask="on">マスクON</button>
                <button class="count-btn" data-online-mask="off">マスクOFF</button>
              </div>
            </div>
          </div>

          <div id="lobby-stamp-bar" class="stamp-bar">${stampButtonsHtml}</div>

          <div class="lobby-footer">
            <button id="lobby-leave-btn" class="secondary-btn">退出してタイトルへ</button>
            <button id="lobby-start-btn" class="primary-btn" style="margin-top: 0; flex: 1;" disabled>対戦スタート</button>
          </div>
          <div id="lobby-wait-hint" class="lobby-wait-hint">相手の参加を待っています...</div>
        </div>
      </div>

      <div id="hud-layer" class="hud-layer hidden">
        <div class="film-grain"></div>
        <div id="danger-vignette" class="danger-vignette"></div>
        <div id="flash-overlay" class="flash-overlay"></div>
        <div id="hide-frame" class="hide-frame hidden"></div>
        <div id="disguise-frame" class="disguise-frame hidden">
          <div id="disguise-pill" class="disguise-pill">鬼変装マスク装着中 40s（AI鬼無効・人間にはバレバレ）</div>
        </div>
        <div class="crosshair"></div>
        <div id="chase-status" class="chase-status hidden"></div>

        <div id="countdown-overlay" class="countdown-overlay hidden">
          <div id="countdown-role" class="countdown-role">あなたは 逃走者</div>
          <div id="countdown-sub" class="countdown-sub">澄川駅を目指せ！</div>
          <div id="countdown-num" class="countdown-num">3</div>
        </div>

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
        <div id="online-match-bar" class="online-match-bar hidden"></div>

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
            <button id="touch-sprint-btn" class="touch-btn sprint-btn">ダッシュ</button>
            <button id="touch-crouch-btn" class="touch-btn">しゃがみ</button>
            <button id="touch-light-btn" class="touch-btn active">ライト</button>
            <button id="touch-quickturn-btn" class="touch-btn">180°反転</button>
            <button id="touch-disguise-btn" class="touch-btn disguise-btn hidden">変装 [1]</button>
            <button id="touch-flash-btn" class="touch-btn flash-btn cd-btn">閃光Q</button>
            <button id="touch-teleport-btn" class="touch-btn oni-warp-btn cd-btn hidden">空間跳躍T</button>
            <button id="touch-oni-beam-btn" class="touch-btn oni-beam-btn cd-btn hidden">ビームF</button>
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
          <p id="pause-sub-text" style="margin-top: 8px; font-size: 13px; color: #9cb2ce;">画面クリックでマウス操作に戻ります</p>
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
              <button id="set-qual-low" class="count-btn ${this.settings.quality === 'low' ? 'active' : ''}">超軽量（対戦推奨）</button>
              <button id="set-qual-med" class="count-btn ${this.settings.quality === 'medium' ? 'active' : ''}">標準（軽量）</button>
              <button id="set-qual-high" class="count-btn ${this.settings.quality === 'high' ? 'active' : ''}">高（ポスト処理ON）</button>
            </div>
          </div>
          <div class="setting-row">
            <span>カメラ揺れ（酔い防止）</span>
            <div class="qual-btns">
              <button id="set-shake-mild" class="count-btn ${this.settings.cameraShake === 'mild' ? 'active' : ''}">弱（標準）</button>
              <button id="set-shake-off" class="count-btn ${this.settings.cameraShake === 'off' ? 'active' : ''}">OFF（固定）</button>
            </div>
          </div>
          <div class="setting-row">
            <span>ダッシュ操作（PC Shift）</span>
            <div class="qual-btns">
              <button id="set-sprint-hold" class="count-btn ${this.settings.sprintMode === 'hold' ? 'active' : ''}">長押し（標準）</button>
              <button id="set-sprint-toggle" class="count-btn ${this.settings.sprintMode === 'toggle' ? 'active' : ''}">1回押し切替</button>
            </div>
          </div>
          <div class="setting-row">
            <span>タッチUIサイズ（iPad / スマホ）</span>
            <div class="qual-btns">
              <button id="set-touch-small" class="count-btn ${this.settings.touchUiScale === 'small' ? 'active' : ''}">小</button>
              <button id="set-touch-normal" class="count-btn ${this.settings.touchUiScale === 'normal' ? 'active' : ''}">標準</button>
              <button id="set-touch-large" class="count-btn ${this.settings.touchUiScale === 'large' ? 'active' : ''}">大</button>
            </div>
          </div>
          <button id="close-settings-btn" class="primary-btn" style="margin-top: 16px;">閉じる</button>
        </div>
      </div>

      <div id="result-screen" class="screen-overlay hidden">
        <div class="result-card">
          <div>
            <div id="online-series-banner" class="online-series-banner hidden"></div>
            <div class="result-head-row">
              <div>
                <div id="result-title" class="result-title"></div>
                <div id="result-sub" style="margin-top: 6px; font-size: 13px; color: #9cb2ce;"></div>
              </div>
              <div id="result-rank" class="result-rank-badge">A</div>
            </div>
            <div id="online-highlights-strip" class="highlights-strip hidden"></div>
            <div id="result-stats" class="result-stats"></div>
            <div id="result-achievements" class="achievements-strip" style="margin-top: 12px;"></div>
            <div id="solo-result-actions" class="result-actions">
              <button id="retry-btn" class="primary-btn" style="margin-top: 0; flex: 1;">もう一度プレイ</button>
              <button id="title-btn" class="secondary-btn">タイトルへ</button>
            </div>
            <div id="online-result-actions" class="online-result-actions hidden">
              <div id="result-stamp-bar" class="stamp-bar" style="margin-bottom: 10px;">${stampButtonsHtml}</div>
              <div class="result-actions">
                <button id="online-rematch-swap-btn" class="primary-btn" style="margin-top: 0; flex: 1;">攻守交代して再戦</button>
                <button id="online-rematch-same-btn" class="secondary-btn">同じ役職で再戦</button>
              </div>
              <div class="result-actions" style="margin-top: 8px;">
                <button id="online-back-lobby-btn" class="secondary-btn" style="flex: 1;">ロビー設定へ戻る</button>
                <button id="online-leave-result-btn" class="secondary-btn">タイトルへ</button>
              </div>
              <div id="online-guest-wait" class="lobby-wait-hint hidden" style="margin-top: 8px;">
                ホストの再戦選択を待っています...
              </div>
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

      <div id="stamp-toast" class="stamp-toast hidden"></div>

      <div id="online-disconnect-modal" class="screen-overlay hidden" style="z-index: 45;">
        <div class="settings-card" style="text-align: center;">
          <h2 style="font-size: 20px; color: #fca5a5;">通信切断</h2>
          <p id="online-disconnect-msg" style="margin-top: 12px; font-size: 13px; color: #dbe7f6; line-height: 1.6;"></p>
          <button id="online-disconnect-ok-btn" class="primary-btn" style="margin-top: 18px;">OK</button>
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
    this.pauseSubEl = this.root.querySelector('#pause-sub-text')!;
    this.pauseRetryBtn = this.root.querySelector('#pause-retry-btn') as HTMLButtonElement;
    this.pauseTitleBtn = this.root.querySelector('#pause-title-btn') as HTMLButtonElement;
    this.resultScreen = this.root.querySelector('#result-screen')!;
    this.hudLayer = this.root.querySelector('#hud-layer')!;

    this.onlineLobbyScreen = this.root.querySelector('#online-lobby-screen')!;
    this.onlineNickInput = this.root.querySelector('#online-nick-input') as HTMLInputElement;
    this.onlineCodeInput = this.root.querySelector('#online-code-input') as HTMLInputElement;
    this.lobbyCodeEl = this.root.querySelector('#lobby-room-code')!;
    this.lobbyConnBadgeEl = this.root.querySelector('#lobby-conn-badge')!;
    this.lobbyErrorBoxEl = this.root.querySelector('#lobby-error-box')!;
    this.lobbyHostNameEl = this.root.querySelector('#lobby-host-name')!;
    this.lobbyGuestNameEl = this.root.querySelector('#lobby-guest-name')!;
    this.lobbyHostRoleEl = this.root.querySelector('#lobby-host-role')!;
    this.lobbyGuestRoleEl = this.root.querySelector('#lobby-guest-role')!;
    this.lobbyScoreBarEl = this.root.querySelector('#lobby-score-bar')!;
    this.lobbySettingsEl = this.root.querySelector('#lobby-settings')!;
    this.lobbyTimeRowEl = this.root.querySelector('#lobby-time-row')!;
    this.lobbyStartBtn = this.root.querySelector('#lobby-start-btn') as HTMLButtonElement;
    this.lobbyWaitHintEl = this.root.querySelector('#lobby-wait-hint')!;
    this.lobbyCopyHintEl = this.root.querySelector('#lobby-copy-hint')!;
    this.onlineMatchBarEl = this.root.querySelector('#online-match-bar')!;
    this.onlineDisconnectModal = this.root.querySelector('#online-disconnect-modal')!;
    this.onlineDisconnectMsgEl = this.root.querySelector('#online-disconnect-msg')!;
    this.soloResultActionsEl = this.root.querySelector('#solo-result-actions')!;
    this.onlineResultActionsEl = this.root.querySelector('#online-result-actions')!;
    this.onlineRematchSwapBtn = this.root.querySelector('#online-rematch-swap-btn') as HTMLButtonElement;
    this.onlineRematchSameBtn = this.root.querySelector('#online-rematch-same-btn') as HTMLButtonElement;
    this.onlineBackLobbyBtn = this.root.querySelector('#online-back-lobby-btn') as HTMLButtonElement;
    this.onlineGuestWaitEl = this.root.querySelector('#online-guest-wait')!;
    this.onlineGuestLeaveBtn = this.root.querySelector('#online-leave-result-btn') as HTMLButtonElement;

    this.vignetteEl = this.root.querySelector('#danger-vignette')!;
    this.hideFrameEl = this.root.querySelector('#hide-frame')!;
    this.disguiseFrameEl = this.root.querySelector('#disguise-frame')!;
    this.disguisePillEl = this.root.querySelector('#disguise-pill')!;
    this.flashOverlayEl = this.root.querySelector('#flash-overlay')!;
    this.chaseStatusEl = this.root.querySelector('#chase-status')!;
    this.countdownOverlayEl = this.root.querySelector('#countdown-overlay')!;
    this.countdownRoleEl = this.root.querySelector('#countdown-role')!;
    this.countdownSubEl = this.root.querySelector('#countdown-sub')!;
    this.countdownNumEl = this.root.querySelector('#countdown-num')!;
    this.loadingBarFillEl = this.root.querySelector('#loading-bar-fill')!;
    this.loadingPctEl = this.root.querySelector('#loading-pct')!;
    this.loadingTipEl = this.root.querySelector('#loading-tip')!;
    this.stampToastEl = this.root.querySelector('#stamp-toast')!;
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
    this.onlineSeriesBannerEl = this.root.querySelector('#online-series-banner')!;
    this.onlineHighlightsEl = this.root.querySelector('#online-highlights-strip')!;

    this.touchControlsEl = this.root.querySelector('#touch-controls')!;
    this.touchPauseBtn = this.root.querySelector('#touch-pause-btn')!;
    this.touchMapBtn = this.root.querySelector('#touch-map-btn')!;
    this.joystickZoneEl = this.root.querySelector('#joystick-zone')!;
    this.joystickKnobEl = this.root.querySelector('#joystick-knob')!;
    this.touchSprintBtn = this.root.querySelector('#touch-sprint-btn')!;
    this.touchCrouchBtn = this.root.querySelector('#touch-crouch-btn')!;
    this.touchLightBtn = this.root.querySelector('#touch-light-btn')!;
    this.touchFlashBtn = this.root.querySelector('#touch-flash-btn')!;
    this.touchDisguiseBtn = this.root.querySelector('#touch-disguise-btn')!;
    this.touchTeleportBtn = this.root.querySelector('#touch-teleport-btn')!;
    this.touchOniBeamBtn = this.root.querySelector('#touch-oni-beam-btn')!;
    this.touchOniOrderBtn = this.root.querySelector('#touch-oni-order-btn')!;
    this.touchViewBtn = this.root.querySelector('#touch-view-btn')!;
    this.touchHideBtn = this.root.querySelector('#touch-hide-btn')!;
    this.touchQuickTurnBtn = this.root.querySelector('#touch-quickturn-btn')!;
    this.applyTouchUiScale(this.settings.touchUiScale);

    this.minimapWrapEl.addEventListener('click', () => this.cycleMapMode());
    this.fullmapWrapEl.addEventListener('click', () => this.cycleMapMode());
    this.touchPauseBtn.addEventListener('click', () => handlers.onPauseRequest());
    this.touchMapBtn.addEventListener('click', () => this.cycleMapMode());

    this.setupTouchInputs(handlers);

    const soloConfigWrapEl = this.root.querySelector('#solo-config-wrap')!;
    const onlineEntryWrapEl = this.root.querySelector('#online-entry-wrap')!;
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
        const isOnline = mode === 'online';
        const isOni = mode === 'oni';
        soloConfigWrapEl.classList.toggle('hidden', isOnline);
        onlineEntryWrapEl.classList.toggle('hidden', !isOnline);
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

    // オンライン入室・ロビーイベント
    this.root.querySelector('#online-create-btn')!.addEventListener('click', () => {
      const nick = saveNickname(this.onlineNickInput.value);
      this.onlineNickInput.value = nick;
      handlers.onOnlineCreateRoom?.(nick);
    });
    const triggerJoin = () => {
      const nick = saveNickname(this.onlineNickInput.value);
      this.onlineNickInput.value = nick;
      const code = normalizeRoomCode(this.onlineCodeInput.value);
      this.onlineCodeInput.value = code;
      handlers.onOnlineJoinRoom?.(code, nick);
    };
    this.root.querySelector('#online-join-btn')!.addEventListener('click', triggerJoin);
    this.onlineCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') triggerJoin();
    });

    const showCopyFeedback = (msg: string) => {
      this.lobbyCopyHintEl.textContent = msg;
      setTimeout(() => {
        if (this.lobbyCopyHintEl.textContent === msg) {
          this.lobbyCopyHintEl.textContent = '';
        }
      }, 2400);
    };
    this.root.querySelector('#lobby-copy-code-btn')!.addEventListener('click', () => {
      const code = this.lobbyCodeEl.textContent || '';
      if (!code || code === '------') return;
      void navigator.clipboard?.writeText(code).then(() => showCopyFeedback(`合言葉「${code}」をコピーしました！`));
    });
    this.root.querySelector('#lobby-copy-url-btn')!.addEventListener('click', () => {
      const code = this.lobbyCodeEl.textContent || '';
      if (!code || code === '------') return;
      const url = buildInviteUrl(code);
      void navigator.clipboard?.writeText(url).then(() => showCopyFeedback('招待URLをコピーしました！友達に送ってください'));
    });

    this.root.querySelectorAll('[data-online-rule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const rule = (btn as HTMLElement).dataset.onlineRule as OnlineRule;
        handlers.onOnlineConfigChange?.({ rule });
      });
    });
    this.root.querySelectorAll('[data-online-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const sec = Number((btn as HTMLElement).dataset.onlineTime || 180);
        handlers.onOnlineConfigChange?.({ timeLimitSec: sec });
      });
    });
    this.root.querySelectorAll('[data-online-area]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const area = (btn as HTMLElement).dataset.onlineArea as SpawnArea;
        handlers.onOnlineConfigChange?.({ area });
      });
    });
    this.root.querySelectorAll('[data-online-ai]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const cnt = Number((btn as HTMLElement).dataset.onlineAi || 5);
        handlers.onOnlineConfigChange?.({ aiSurvivorCount: cnt });
      });
    });
    this.root.querySelectorAll('[data-online-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const roleAssignment = (btn as HTMLElement).dataset.onlineRole as RoleAssignment;
        handlers.onUiSound?.('click');
        handlers.onOnlineConfigChange?.({ roleAssignment });
      });
    });
    this.root.querySelectorAll('[data-online-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const stageSize = (btn as HTMLElement).dataset.onlineStage as StageSize;
        handlers.onUiSound?.('click');
        handlers.onOnlineConfigChange?.({ stageSize });
      });
    });
    this.root.querySelectorAll('[data-online-weather]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const weather = (btn as HTMLElement).dataset.onlineWeather as WeatherPreset;
        handlers.onUiSound?.('click');
        handlers.onOnlineConfigChange?.({ weather });
      });
    });
    this.root.querySelectorAll('[data-online-series]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const seriesFormat = (btn as HTMLElement).dataset.onlineSeries as MatchSeriesFormat;
        handlers.onUiSound?.('click');
        handlers.onOnlineConfigChange?.({ seriesFormat });
      });
    });
    this.root.querySelectorAll('[data-online-mask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.latestLobbySnap?.isHost) return;
        const disguiseMaskEnabled = (btn as HTMLElement).dataset.onlineMask === 'on';
        handlers.onUiSound?.('click');
        handlers.onOnlineConfigChange?.({ disguiseMaskEnabled });
      });
    });
    this.root.querySelectorAll('.stamp-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stamp = (btn as HTMLElement).dataset.stamp as QuickStampId;
        handlers.onUiSound?.('click');
        this.showStampPopup('あなた', stamp);
        handlers.onOnlineSendStamp?.(stamp);
      });
    });

    this.root.querySelector('#lobby-leave-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      handlers.onOnlineLeaveRoom?.();
    });
    this.lobbyStartBtn.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      handlers.onOnlineStartMatch?.();
    });

    this.onlineRematchSwapBtn.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      handlers.onOnlineRematch?.(true);
    });
    this.onlineRematchSameBtn.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      handlers.onOnlineRematch?.(false);
    });
    this.onlineBackLobbyBtn.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      handlers.onOnlineReturnLobby?.();
    });
    this.onlineGuestLeaveBtn.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      handlers.onOnlineLeaveRoom?.();
    });
    this.root.querySelector('#online-disconnect-ok-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      this.onlineDisconnectModal.classList.add('hidden');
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
    const qualLowBtn = this.root.querySelector('#set-qual-low')!;
    const qualMedBtn = this.root.querySelector('#set-qual-med')!;
    const qualHighBtn = this.root.querySelector('#set-qual-high')!;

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
    const syncQualBtns = () => {
      qualLowBtn.classList.toggle('active', this.settings.quality === 'low');
      qualMedBtn.classList.toggle('active', this.settings.quality === 'medium');
      qualHighBtn.classList.toggle('active', this.settings.quality === 'high');
    };
    qualLowBtn.addEventListener('click', () => {
      this.settings.quality = 'low';
      syncQualBtns();
      emitSettings();
    });
    qualMedBtn.addEventListener('click', () => {
      this.settings.quality = 'medium';
      syncQualBtns();
      emitSettings();
    });
    qualHighBtn.addEventListener('click', () => {
      this.settings.quality = 'high';
      syncQualBtns();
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

    const sprintHoldBtn = this.root.querySelector('#set-sprint-hold')!;
    const sprintToggleBtn = this.root.querySelector('#set-sprint-toggle')!;
    sprintHoldBtn.addEventListener('click', () => {
      handlers.onUiSound?.('click');
      this.settings.sprintMode = 'hold';
      sprintHoldBtn.classList.add('active');
      sprintToggleBtn.classList.remove('active');
      emitSettings();
    });
    sprintToggleBtn.addEventListener('click', () => {
      handlers.onUiSound?.('click');
      this.settings.sprintMode = 'toggle';
      sprintToggleBtn.classList.add('active');
      sprintHoldBtn.classList.remove('active');
      emitSettings();
    });

    const touchSmallBtn = this.root.querySelector('#set-touch-small')!;
    const touchNormalBtn = this.root.querySelector('#set-touch-normal')!;
    const touchLargeBtn = this.root.querySelector('#set-touch-large')!;
    const setTouchScale = (scale: TouchUiScale) => {
      handlers.onUiSound?.('click');
      this.settings.touchUiScale = scale;
      touchSmallBtn.classList.toggle('active', scale === 'small');
      touchNormalBtn.classList.toggle('active', scale === 'normal');
      touchLargeBtn.classList.toggle('active', scale === 'large');
      this.applyTouchUiScale(scale);
      emitSettings();
    };
    touchSmallBtn.addEventListener('click', () => setTouchScale('small'));
    touchNormalBtn.addEventListener('click', () => setTouchScale('normal'));
    touchLargeBtn.addEventListener('click', () => setTouchScale('large'));

    this.root.querySelector('#open-settings-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('click');
      this.settingsModalEl.classList.remove('hidden');
    });
    this.root.querySelector('#pause-settings-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('click');
      this.settingsModalEl.classList.remove('hidden');
    });
    this.root.querySelector('#close-settings-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      this.settingsModalEl.classList.add('hidden');
    });

    this.root.querySelector('#start-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      const count = this.selectedMode === 'oni' ? this.selectedSurvivorCount : this.selectedChaserCount;
      handlers.onStart(this.selectedMode, this.selectedDifficulty, this.selectedArea, count);
    });
    this.root.querySelector('#resume-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      handlers.onResume();
    });
    this.root.querySelector('#pause-retry-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      handlers.onRetry();
    });
    this.root.querySelector('#pause-title-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      handlers.onBackToTitle();
    });
    this.root.querySelector('#retry-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('confirm');
      handlers.onRetry();
    });
    this.root.querySelector('#title-btn')!.addEventListener('click', () => {
      handlers.onUiSound?.('back');
      handlers.onBackToTitle();
    });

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

  private static readonly LOADING_TIPS = [
    'TIPS: しゃがみ移動中は雪の上に足跡が残らない。気配パルス対策に有効。',
    'TIPS: 物陰 [E] は気配パルスに反応しない完全隠密スポットだ。',
    'TIPS: オンラインの鬼変装マスクは40秒間、仲間AI鬼を完全に騙せる。',
    'TIPS: [X] キーやマウス中クリック、右下の180°反転ボタンで即座に背後を確認！',
    'TIPS: 閃光 [Q] を正面視線が通った瞬間に当てるとスタミナ+45＆一時加速！',
  ];

  public setLoadingStatus(text: string): void {
    this.loadingText.textContent = text;
  }

  public setLoadingProgress(percent: number, text: string): void {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    this.loadingText.textContent = text;
    this.loadingBarFillEl.style.width = `${pct}%`;
    this.loadingPctEl.textContent = `${pct}%`;
    const tipIdx = Math.min(
      HudAndScreens.LOADING_TIPS.length - 1,
      Math.floor((pct / 100) * HudAndScreens.LOADING_TIPS.length)
    );
    this.loadingTipEl.textContent = HudAndScreens.LOADING_TIPS[tipIdx];
  }

  public showCountdown(visible: boolean, secondsLeft = 3, roleTitle = '', roleSub = ''): void {
    this.countdownOverlayEl.classList.toggle('hidden', !visible);
    if (!visible) return;
    this.countdownRoleEl.textContent = roleTitle;
    this.countdownSubEl.textContent = roleSub;
    const n = Math.max(0, Math.ceil(secondsLeft));
    this.countdownNumEl.textContent = n >= 1 ? String(n) : 'START!';
    this.countdownNumEl.classList.toggle('go', n < 1);
  }

  public showStampPopup(senderName: string, stamp: QuickStampId): void {
    const def = QUICK_STAMPS.find((s) => s.id === stamp);
    if (!def) return;
    this.stampToastEl.textContent = `${def.emoji} ${senderName}:「${def.label}」`;
    this.stampToastEl.classList.remove('hidden');
    if (this.stampToastTimer) clearTimeout(this.stampToastTimer);
    this.stampToastTimer = setTimeout(() => {
      this.stampToastEl.classList.add('hidden');
    }, 2600);
  }

  public applyTouchUiScale(scale: TouchUiScale): void {
    document.body.classList.remove('touch-scale-small', 'touch-scale-large');
    if (scale === 'small') document.body.classList.add('touch-scale-small');
    else if (scale === 'large') document.body.classList.add('touch-scale-large');
  }

  private renderPingBars(pingMs: number | null): string {
    if (pingMs === null) return '';
    const cls = pingMs < 80 ? 'good' : pingMs < 160 ? 'mid' : 'low';
    return `<span class="ping-antenna ${cls}" title="Ping ${pingMs}ms"><i></i><i></i><i></i><span>${pingMs}ms</span></span>`;
  }

  private activeIsOni = false;

  public showTitle(): void {
    this.isPlayingActive = false;
    this.countdownOverlayEl.classList.add('hidden');
    this.disguiseFrameEl.classList.add('hidden');
    this.loadingScreen.classList.add('hidden');
    this.onlineLobbyScreen.classList.add('hidden');
    this.pauseScreen.classList.add('hidden');
    this.resultScreen.classList.add('hidden');
    this.settingsModalEl.classList.add('hidden');
    this.hudLayer.classList.add('hidden');
    this.refreshBestSummary();
    this.titleScreen.classList.remove('hidden');
  }

  public setInitialInviteCode(code: string): void {
    const clean = normalizeRoomCode(code);
    if (!clean) return;
    this.onlineCodeInput.value = clean;
    const onlineTab = this.root.querySelector('.mode-btn[data-mode="online"]') as HTMLElement | null;
    onlineTab?.click();
  }

  public showOnlineLobby(snap: OnlineSessionSnapshot): void {
    this.isPlayingActive = false;
    this.loadingScreen.classList.add('hidden');
    this.titleScreen.classList.add('hidden');
    this.pauseScreen.classList.add('hidden');
    this.resultScreen.classList.add('hidden');
    this.settingsModalEl.classList.add('hidden');
    this.hudLayer.classList.add('hidden');
    this.onlineLobbyScreen.classList.remove('hidden');
    this.updateOnlineLobby(snap);
  }

  public updateOnlineLobby(snap: OnlineSessionSnapshot): void {
    this.latestLobbySnap = snap;
    this.lobbyCodeEl.textContent = snap.roomCode || '------';

    if (snap.status === 'error') {
      this.lobbyConnBadgeEl.textContent = '接続エラー';
      this.lobbyConnBadgeEl.className = 'lobby-conn-badge error';
      this.lobbyErrorBoxEl.textContent = snap.errorMessage;
      this.lobbyErrorBoxEl.classList.remove('hidden');
    } else if (snap.peerConnected) {
      this.lobbyConnBadgeEl.innerHTML = `接続完了 ${this.renderPingBars(snap.pingMs)}`;
      this.lobbyConnBadgeEl.className = 'lobby-conn-badge connected';
      this.lobbyErrorBoxEl.classList.add('hidden');
    } else if (snap.status === 'connecting') {
      this.lobbyConnBadgeEl.textContent = '接続中...';
      this.lobbyConnBadgeEl.className = 'lobby-conn-badge connecting';
      this.lobbyErrorBoxEl.classList.add('hidden');
    } else {
      this.lobbyConnBadgeEl.textContent = '参加者待機中';
      this.lobbyConnBadgeEl.className = 'lobby-conn-badge';
      this.lobbyErrorBoxEl.classList.add('hidden');
    }

    const hostName = snap.isHost ? snap.localName : snap.remoteName || 'ホスト';
    const guestName = snap.isHost
      ? snap.peerConnected
        ? snap.remoteName || 'ゲスト'
        : '参加待機中...'
      : snap.localName;
    this.lobbyHostNameEl.textContent = `${hostName}${snap.isHost ? '（あなた）' : ''}`;
    this.lobbyGuestNameEl.textContent = `${guestName}${!snap.isHost ? '（あなた）' : ''}`;

    const roleHostLabel =
      snap.config.roleAssignment === 'host_oni'
        ? '鬼（ハンター）'
        : snap.config.roleAssignment === 'host_survivor'
          ? '逃走者'
          : 'ランダム';
    const roleGuestLabel =
      snap.config.roleAssignment === 'host_oni'
        ? '逃走者'
        : snap.config.roleAssignment === 'host_survivor'
          ? '鬼（ハンター）'
          : 'ランダム';
    this.lobbyHostRoleEl.textContent = roleHostLabel;
    this.lobbyGuestRoleEl.textContent = roleGuestLabel;
    if (snap.hostWins + snap.guestWins > 0) {
      const seriesLabel =
        snap.config.seriesFormat === 'bo3'
          ? '【3本先取】'
          : snap.config.seriesFormat === 'bo5'
            ? '【5本先取】'
            : '';
      const hStreak = snap.hostStreak >= 2 ? ` 🔥${snap.hostStreak}連勝` : '';
      const gStreak = snap.guestStreak >= 2 ? ` 🔥${snap.guestStreak}連勝` : '';
      this.lobbyScoreBarEl.innerHTML = `${seriesLabel}ルーム戦績：${hostName}${hStreak} <strong>${snap.hostWins}勝</strong> － <strong>${snap.guestWins}勝</strong> ${guestName}${gStreak}`;
      this.lobbyScoreBarEl.classList.remove('hidden');
    } else {
      this.lobbyScoreBarEl.innerHTML = '';
      this.lobbyScoreBarEl.classList.add('hidden');
    }

    this.lobbySettingsEl.classList.toggle('readonly', !snap.isHost);
    this.lobbyTimeRowEl.classList.toggle('hidden', snap.config.rule !== 'survival');

    this.root.querySelectorAll('[data-online-rule]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.onlineRule === snap.config.rule);
    });
    this.root.querySelectorAll('[data-online-time]').forEach((el) => {
      el.classList.toggle('active', Number((el as HTMLElement).dataset.onlineTime) === snap.config.timeLimitSec);
    });
    this.root.querySelectorAll('[data-online-area]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.onlineArea === snap.config.area);
    });
    this.root.querySelectorAll('[data-online-ai]').forEach((el) => {
      el.classList.toggle('active', Number((el as HTMLElement).dataset.onlineAi) === snap.config.aiSurvivorCount);
    });
    this.root.querySelectorAll('[data-online-role]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.onlineRole === snap.config.roleAssignment);
    });
    this.root.querySelectorAll('[data-online-stage]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.onlineStage === (snap.config.stageSize ?? 'medium'));
    });
    this.root.querySelectorAll('[data-online-weather]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.onlineWeather === (snap.config.weather ?? 'normal'));
    });
    this.root.querySelectorAll('[data-online-series]').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.onlineSeries === (snap.config.seriesFormat ?? 'free'));
    });
    this.root.querySelectorAll('[data-online-mask]').forEach((el) => {
      const val = (el as HTMLElement).dataset.onlineMask === 'on';
      el.classList.toggle('active', val === (snap.config.disguiseMaskEnabled ?? true));
    });

    this.lobbyStartBtn.classList.toggle('hidden', !snap.isHost);
    this.lobbyStartBtn.disabled = !snap.isHost || !snap.peerConnected;
    if (snap.status === 'error') {
      this.lobbyWaitHintEl.textContent = '一度タイトルへ戻ってやり直すか、回線を切り替えてみてください。';
    } else if (snap.isHost) {
      this.lobbyWaitHintEl.textContent = snap.peerConnected
        ? '相手が接続されました！「対戦スタート」を押せます。'
        : '友達に合言葉または招待URLを共有して参加を待っています...';
    } else {
      this.lobbyWaitHintEl.textContent = snap.peerConnected
        ? 'ホストが設定を確認中です。開始までお待ちください...'
        : 'P2P回線でホストを探しています...';
    }
  }

  public showOnlineDisconnect(message: string): void {
    this.onlineDisconnectMsgEl.textContent = message;
    this.onlineDisconnectModal.classList.remove('hidden');
  }

  public showPlaying(
    startAddress: string,
    mode: GameMode = 'escape',
    onlineRole?: 'oni' | 'survivor',
    onlineConfig?: OnlineRoomConfig
  ): void {
    const isOni = mode === 'oni' || (mode === 'online' && onlineRole === 'oni');
    this.activeIsOni = isOni;
    this.isPlayingActive = true;
    this.lastStatusHtml = '';
    this.lastCompassHtml = '';
    this.lastMapDrawAt = 0;

    this.loadingScreen.classList.add('hidden');
    this.titleScreen.classList.add('hidden');
    this.onlineLobbyScreen.classList.add('hidden');
    this.pauseScreen.classList.add('hidden');
    this.resultScreen.classList.add('hidden');
    this.settingsModalEl.classList.add('hidden');
    this.onlineDisconnectModal.classList.add('hidden');
    this.hudLayer.classList.remove('hidden');
    this.onlineMatchBarEl.classList.toggle('hidden', mode !== 'online');
    this.mapViewMode = 'mini';
    this.syncMapVisibility();
    this.syncTouchUiVisibility();

    this.touchHideBtn.classList.toggle('hidden', isOni);
    this.touchCrouchBtn.classList.toggle('hidden', isOni);
    this.touchLightBtn.classList.toggle('hidden', isOni);
    this.touchDisguiseBtn.classList.add('hidden');
    this.touchTeleportBtn.classList.toggle('hidden', !isOni);
    this.touchOniBeamBtn.classList.toggle('hidden', !isOni);
    this.touchOniOrderBtn.classList.toggle('hidden', !isOni);
    this.touchSprintBtn.classList.remove('active');
    this.touchSprintBtn.textContent = 'ダッシュ';
    this.disguiseFrameEl.classList.add('hidden');

    this.introTimeEl.textContent =
      mode === 'online' ? 'ONLINE P2P MATCH ― 札幌市南区 澄川' : '202X年1月 午前 02:14 ― 札幌市南区 澄川';
    if (mode === 'online' && onlineConfig) {
      if (isOni) {
        this.introLineEl.textContent =
          onlineConfig.rule === 'survival'
            ? `制限時間 ${formatSurvivalTimeLabel(onlineConfig.timeLimitSec)} 以内に、街に紛れた人間逃走者を捕らえろ！`
            : '逃走者が澄川駅へ辿り着く前に、街の中から狩り出せ！';
        this.spawnGoalHintEl.textContent =
          'AI逃走者を捕獲して仲間を増やし、人間逃走者を追い詰めろ！';
      } else {
        this.introLineEl.textContent =
          onlineConfig.rule === 'survival'
            ? `AI逃走者に紛れ込み、${formatSurvivalTimeLabel(onlineConfig.timeLimitSec)} 間 鬼から逃げ切れ！`
            : 'AI逃走者に紛れ込み、鬼の追跡をかわして澄川駅へ脱出せよ！';
        this.spawnGoalHintEl.textContent =
          onlineConfig.rule === 'survival'
            ? `制限時間（${formatSurvivalTimeLabel(onlineConfig.timeLimitSec)}）逃げ切れば勝利！物陰 [E]・閃光 [Q] を駆使せよ`
            : '澄川駅を目指せ！（[Q] 閃光 / [E] 隠れる で鬼を欺け）';
      }
    } else {
      this.introLineEl.textContent = isOni
        ? '終電へ急ぐ逃走者たちを、雪の闇からすべて狩り尽くせ……'
        : '終電を逃した。雪の夜道で、誰かがこちらを見ている……';
      this.spawnGoalHintEl.textContent = isOni
        ? '逃走者が澄川駅へ入る前に捕獲せよ（[T] 跳躍 / [Q] パルス / [F] ビーム / [G] 指示）'
        : '澄川駅を目指せ（右上の澄川マップ・上部コンパスで方角確認）';
    }

    this.cinematicIntroEl.classList.remove('hidden');
    this.cinematicIntroEl.style.opacity = '1';
    this.introTimer = 3.5;

    this.spawnAddrEl.textContent = `現在地：札幌市${startAddress}`;
    this.spawnBannerEl.classList.remove('hidden');
    this.spawnBannerEl.style.opacity = '1';
    this.bannerTimer = 4.6;
  }

  public setOniTauntUi(active: boolean): void {
    this.touchCrouchBtn.classList.toggle('hidden', !active && this.activeIsOni);
    if (!active) {
      this.touchCrouchBtn.classList.remove('active');
    }
  }

  public showPause(visible: boolean, isOnline = false): void {
    this.isPlayingActive = isOnline ? true : !visible;
    this.pauseScreen.classList.toggle('hidden', !visible);
    this.pauseRetryBtn.classList.toggle('hidden', isOnline);
    this.pauseSubEl.textContent = isOnline
      ? 'オンライン対戦中（裏で試合は進行しています）'
      : '画面クリックでマウス操作に戻ります';
    this.pauseTitleBtn.textContent = isOnline ? '対戦を退出してタイトルへ' : 'タイトルへ戻る';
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
    let sprintTouchId: number | null = null;
    let lookTouchId: number | null = null;
    let lastLookX = 0;
    let lastLookY = 0;

    const STICK_HALF = 74;
    const resetJoystick = () => {
      joystickTouchId = null;
      this.joystickZoneEl.style.left = '';
      this.joystickZoneEl.style.top = '';
      this.joystickZoneEl.style.bottom = '';
      this.joystickZoneEl.classList.remove('floating');
      this.joystickKnobEl.style.transform = 'translate(0px, 0px)';
      handlers.onTouchMove(0, 0);
    };

    const resetSprint = () => {
      sprintTouchId = null;
      this.touchSprintBtn.classList.remove('active');
      handlers.onTouchSprintChange(false);
    };

    const placeJoystickAt = (clientX: number, clientY: number) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const cx = Math.max(STICK_HALF + 8, Math.min(w * 0.48 - STICK_HALF * 0.4, clientX));
      const cy = Math.max(STICK_HALF + 60, Math.min(h - STICK_HALF - 12, clientY));
      this.joystickZoneEl.style.left = `${(cx - STICK_HALF).toFixed(1)}px`;
      this.joystickZoneEl.style.top = `${(cy - STICK_HALF).toFixed(1)}px`;
      this.joystickZoneEl.style.bottom = 'auto';
      this.joystickZoneEl.classList.add('floating');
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
      const nx = dx / maxR;
      const ny = -dy / maxR;
      this.joystickKnobEl.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      handlers.onTouchMove(nx, ny);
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

    // アクションボタン群（ダッシュは長押し中のみON、離したら即歩き）
    this.touchSprintBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        if (e.changedTouches.length > 0) {
          sprintTouchId = e.changedTouches[0].identifier;
          this.touchSprintBtn.classList.add('active');
          handlers.onTouchSprintChange(true);
        }
      },
      { passive: false }
    );
    const handleSprintBtnEnd = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === sprintTouchId) {
          resetSprint();
          break;
        }
      }
    };
    this.touchSprintBtn.addEventListener('touchend', handleSprintBtnEnd, { passive: true });
    this.touchSprintBtn.addEventListener('touchcancel', handleSprintBtnEnd, { passive: true });

    this.touchDisguiseBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchDisguise?.();
      },
      { passive: false }
    );

    this.touchQuickTurnBtn.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        handlers.onTouchQuickTurn();
      },
      { passive: false }
    );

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
        if (this.activeIsOni) handlers.onTouchOniPulse();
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

    // 左半分＝どこでもフローティング移動スティック / 右半分＝空き領域ドラッグで視点回転（マルチタッチ対応）
    window.addEventListener(
      'touchstart',
      (e) => {
        this.enableTouchMode();
        if (!this.isPlayingActive) return;
        const target = e.target as HTMLElement | null;
        if (
          target?.closest(
            '#joystick-zone, .touch-btn, #minimap-wrap, #fullmap-wrap, #touch-pause-btn, #touch-map-btn, .screen-overlay'
          )
        ) {
          return;
        }
        const halfW = window.innerWidth * 0.5;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.clientX < halfW) {
            if (joystickTouchId === null) {
              joystickTouchId = t.identifier;
              placeJoystickAt(t.clientX, t.clientY);
              updateJoystickFromTouch(t);
            }
          } else if (lookTouchId === null) {
            lookTouchId = t.identifier;
            lastLookX = t.clientX;
            lastLookY = t.clientY;
          }
        }
      },
      { passive: true }
    );

    window.addEventListener(
      'touchmove',
      (e) => {
        if (!this.isPlayingActive) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === joystickTouchId) {
            updateJoystickFromTouch(t);
          } else if (t.identifier === lookTouchId) {
            const dx = t.clientX - lastLookX;
            const dy = t.clientY - lastLookY;
            lastLookX = t.clientX;
            lastLookY = t.clientY;
            handlers.onTouchLook(dx, dy);
          }
        }
      },
      { passive: true }
    );

    const endTouch = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const id = e.changedTouches[i].identifier;
        if (id === joystickTouchId) {
          resetJoystick();
        }
        if (id === sprintTouchId) {
          resetSprint();
        }
        if (id === lookTouchId) {
          lookTouchId = null;
        }
      }
    };
    window.addEventListener('touchend', endTouch);
    window.addEventListener('touchcancel', endTouch);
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
    oniState?: OniHudState,
    onlineState?: OnlineHudState,
    extra?: HudExtraState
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

    // オンライン試合ステータスバー更新
    if (onlineState) {
      const roleLabel = onlineState.localRole === 'oni' ? 'あなた：鬼' : 'あなた：逃走者';
      let timerHtml = '<span class="online-rule-tag">澄川駅脱出ルール</span>';
      if (onlineState.rule === 'survival') {
        const remCeil = Math.max(0, Math.ceil(onlineState.remainingSec));
        const rm = Math.floor(remCeil / 60);
        const rs = String(remCeil % 60).padStart(2, '0');
        const urgent = remCeil <= 30 ? 'urgent' : '';
        timerHtml = `<span class="online-timer-tag ${urgent}">残り ${rm}:${rs}</span>`;
      }
      const aliveHtml =
        onlineState.localRole === 'survivor'
          ? `<span class="online-alive-tag">残り生存 ${onlineState.survivorsRemaining}人</span>`
          : '';
      const finalHtml = extra?.finalPhase ? `<span class="online-final-tag">🔥 終盤</span>` : '';
      const evtHtml =
        extra?.activeWeatherEvent && extra.activeWeatherEvent !== 'none'
          ? `<span class="online-evt-tag">${extra.activeWeatherEvent === 'blizzard' ? '❄ 猛吹雪' : '⚡ 停電'}</span>`
          : '';
      const nextBar = `${timerHtml}${finalHtml}${evtHtml}${aliveHtml}<span>${roleLabel}</span><span>vs ${onlineState.opponentName} ${this.renderPingBars(onlineState.pingMs)}</span>`;
      if (this.onlineMatchBarEl.innerHTML !== nextBar) {
        this.onlineMatchBarEl.innerHTML = nextBar;
      }
    }

    // 逃走ステータス＆戦術ヒントバナー更新
    let statusMsg = '';
    let statusTone: 'danger' | 'safe' | 'flash' = 'danger';
    if (this.chaseToastTimer > 0 && this.chaseToastText) {
      statusMsg = this.chaseToastText;
      statusTone = this.chaseToastTone;
    } else if (onlineState && onlineState.snareTimer > 0.05) {
      statusMsg = `呪縛ビーム被弾中！あと ${onlineState.snareTimer.toFixed(1)}s 足止め（隠れ不可）`;
      statusTone = 'danger';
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
    if (onlineState && onlineState.rule === 'survival' && !oniState) {
      const remCeil = Math.max(0, Math.ceil(onlineState.remainingSec));
      const rm = Math.floor(remCeil / 60);
      const rs = String(remCeil % 60).padStart(2, '0');
      this.locGoalEl.textContent = `目標：残り ${rm}:${rs} 逃げ切れ！（時間制限サバイバル）`;
    } else {
      this.locGoalEl.textContent = oniState
        ? `狩り：残り ${oniState.survivorsRemaining}人 ／ 仲間鬼 ${oniState.allyCount}体 ／ 駅脱出 ${oniState.escapedCount}人`
        : `目標：澄川駅（${location.stationDirectionLabel}へ 約 ${location.stationDist}m）`;
    }

    // 2. 上部中央・方位コンパス更新
    this.updateCompass(playerX, playerZ, playerYaw, oniState);

    // 3. 右上ミニマップ／全体マップ更新（約15fpsへスロットル）
    const nowMs = performance.now();
    const maskPosForMap = !oniState ? extra?.maskPositions : undefined;
    if (this.mapDataRef && this.baseMapCanvas && nowMs - this.lastMapDrawAt >= 66) {
      this.lastMapDrawAt = nowMs;
      if (this.mapViewMode === 'mini') {
        this.drawMiniMap(playerX, playerZ, playerYaw, oniState, extra?.stageRadius, maskPosForMap);
        this.minimapCaptionEl.textContent = `${location.address} [M] 拡大`;
      } else if (this.mapViewMode === 'full') {
        this.drawFullMap(playerX, playerZ, playerYaw, oniState, extra?.stageRadius, maskPosForMap);
      }
    }

    this.staminaFillEl.style.width = `${Math.max(0, Math.min(100, stamina))}%`;
    this.staminaWrapEl.classList.toggle('exhausted', Boolean(extra?.isExhausted));
    this.staminaWrapEl.style.opacity = stamina < 99 || extra?.isExhausted ? '1' : '0';

    const disguiseRem = !oniState ? (extra?.disguiseTimer ?? 0) : 0;
    this.disguiseFrameEl.classList.toggle('hidden', disguiseRem <= 0);
    this.disguisePillEl.classList.toggle('hidden', disguiseRem <= 0);
    if (disguiseRem > 0) {
      this.disguisePillEl.textContent = `🎭 鬼変装中 ${Math.ceil(disguiseRem)}s（AI鬼を欺ける！）`;
    }

    this.hideFrameEl.classList.toggle('hidden', !hidingLabel);
    if (!oniState && hidingLabel) {
      this.promptEl.textContent = `[E] ${hidingLabel} から出る`;
      this.promptEl.classList.remove('hidden');
    } else if (!oniState && nearbyHideLabel && (!onlineState || onlineState.snareTimer <= 0)) {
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
            ? oniState.isOnlinePvP
              ? '4s拘束OK'
              : '即感染OK'
            : '準備完了';
      const beamReady = oniState.beamUnlocked && oniState.beamCooldown <= 0.2;
      const orderTxt =
        oniState.oniOrder === 'defend_station' ? '駅封鎖' : oniState.oniOrder === 'regroup' ? '集結' : '自由包囲';

      const nextStatusHtml = [
        `<span class="hud-pill ready">感染Lv.${oniState.oniLevel}</span>`,
        `<span class="hud-pill ${oniState.teleportCooldown <= 0.2 ? 'ready' : ''}">[T] 空間跳躍: ${warpTxt}</span>`,
        `<span class="hud-pill ${oniState.pulseCooldown <= 0.2 ? 'ready' : ''}">[Q] 気配パルス: ${pulseTxt}</span>`,
        `<span class="hud-pill ${beamReady ? 'ready' : ''}">[F] ${beamName}: ${beamTxt}</span>`,
        `<span class="hud-pill">[G] 仲間指示: ${orderTxt}</span>`,
        `<span class="hud-pill">[V] ${viewMode.toUpperCase()}</span>`,
        `<span class="hud-pill">[M] 地図: ${mapLabel}</span>`,
      ].join('');
      if (nextStatusHtml !== this.lastStatusHtml) {
        this.lastStatusHtml = nextStatusHtml;
        this.statusEl.innerHTML = nextStatusHtml;
      }

      if (this.touchModeEnabled) {
        this.touchViewBtn.textContent = `視点${viewMode.toUpperCase()}`;
        this.touchCrouchBtn.classList.toggle('active', isCrouching);
        const pulseReady = oniState.pulseCooldown <= 0.2;
        const pulseMax = onlineState ? 22 : 10;
        this.touchFlashBtn.style.setProperty(
          '--cd-pct',
          `${Math.min(100, Math.max(0, (oniState.pulseCooldown / pulseMax) * 100)).toFixed(1)}%`
        );
        this.touchFlashBtn.classList.toggle('ready', pulseReady);
        this.touchFlashBtn.classList.toggle('cooldown', !pulseReady);
        this.touchFlashBtn.textContent =
          oniState.pulseCooldown > 0.2 ? `気配 ${Math.ceil(oniState.pulseCooldown)}s` : '気配Q';
        const warpReady = oniState.teleportCooldown <= 0.2;
        this.touchTeleportBtn.style.setProperty(
          '--cd-pct',
          `${Math.min(100, Math.max(0, (oniState.teleportCooldown / 35) * 100)).toFixed(1)}%`
        );
        this.touchTeleportBtn.classList.toggle('cooldown', !warpReady);
        this.touchTeleportBtn.textContent =
          oniState.teleportCooldown > 0.2 ? `跳躍 ${Math.ceil(oniState.teleportCooldown)}s` : '空間跳躍T';
        const beamMax = oniState.beamAwakened ? 12 : 14;
        const beamPct = !oniState.beamUnlocked ? 0 : Math.min(100, Math.max(0, (oniState.beamCooldown / beamMax) * 100));
        this.touchOniBeamBtn.style.setProperty('--cd-pct', `${beamPct.toFixed(1)}%`);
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
    if (disguiseRem > 0) {
      pills.push(`<span class="hud-pill ready">🎭 変装中 ${Math.ceil(disguiseRem)}s</span>`);
    } else if (extra?.hasDisguiseMask) {
      pills.push(`<span class="hud-pill ready">[1] 鬼変装マスク準備OK</span>`);
    }
    if (isCrouching) pills.push(`<span class="hud-pill">しゃがみ</span>`);
    if (adrenalineActive) pills.push(`<span class="hud-pill adrenaline">アドレナリン</span>`);
    if (onlineState && onlineState.snareTimer > 0.05) {
      pills.push(`<span class="hud-pill snare">呪縛足止め ${onlineState.snareTimer.toFixed(1)}s</span>`);
    }
    const nextSurvStatusHtml = pills.join('');
    if (nextSurvStatusHtml !== this.lastStatusHtml) {
      this.lastStatusHtml = nextSurvStatusHtml;
      this.statusEl.innerHTML = nextSurvStatusHtml;
    }

    // タッチUI状態同期
    if (this.touchModeEnabled) {
      this.touchLightBtn.classList.toggle('active', flashlightOn);
      this.touchViewBtn.textContent = `視点${viewMode.toUpperCase()}`;
      this.touchCrouchBtn.classList.toggle('active', isCrouching);
      const flashReady = flashCooldown <= 0.2 && !hidingLabel;
      this.touchFlashBtn.style.setProperty(
        '--cd-pct',
        `${Math.min(100, Math.max(0, (flashCooldown / 13) * 100)).toFixed(1)}%`
      );
      this.touchFlashBtn.classList.toggle('ready', flashReady);
      this.touchFlashBtn.classList.toggle('cooldown', !flashReady);
      this.touchFlashBtn.textContent = flashCooldown > 0.2 ? `閃光 ${Math.ceil(flashCooldown)}s` : '閃光Q';
      const canHide = Boolean(hidingLabel || nearbyHideLabel);
      this.touchHideBtn.classList.toggle('available', canHide);
      this.touchHideBtn.textContent = hidingLabel ? '外へ出る' : nearbyHideLabel ? '隠れる' : '隠れる';

      if (disguiseRem > 0) {
        this.touchDisguiseBtn.classList.remove('hidden', 'available');
        this.touchDisguiseBtn.classList.add('active');
        this.touchDisguiseBtn.textContent = `変装 ${Math.ceil(disguiseRem)}s`;
      } else if (extra?.hasDisguiseMask) {
        this.touchDisguiseBtn.classList.remove('hidden', 'active');
        this.touchDisguiseBtn.classList.add('available');
        this.touchDisguiseBtn.textContent = '変装 [1]';
      } else {
        this.touchDisguiseBtn.classList.add('hidden');
        this.touchDisguiseBtn.classList.remove('active', 'available');
      }
    }

    if (onlineState && onlineState.snareTimer > 0.05) {
      this.vignetteEl.style.boxShadow = 'inset 0 0 130px rgba(192, 38, 211, 0.52)';
      return;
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

    const nextCompassHtml = items.join('');
    if (nextCompassHtml !== this.lastCompassHtml) {
      this.lastCompassHtml = nextCompassHtml;
      this.compassTrackEl.innerHTML = nextCompassHtml;
    }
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

  private drawMiniMap(
    playerX: number,
    playerZ: number,
    playerYaw: number,
    oniState?: OniHudState,
    stageRadius?: number | null,
    maskPositions?: { x: number; z: number }[]
  ): void {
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

    const worldToMini = (wx: number, wz: number): [number, number] => [
      W * 0.5 + ((wx - playerX) * baseScale * W) / (cropHalf * 2),
      H * 0.5 + ((wz - playerZ) * baseScale * H) / (cropHalf * 2),
    ];

    // 澄川駅方向ガイド点線
    const goal = this.mapDataRef.getGoalPosition();
    const [gx, gy] = worldToMini(goal.x, goal.z);
    ctx.save();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(W * 0.5, H * 0.5);
    ctx.lineTo(gx, gy);
    ctx.stroke();

    if (stageRadius && stageRadius > 0) {
      const rPx = (stageRadius * baseScale * W) / (cropHalf * 2);
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.78)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(gx, gy, rPx, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    if (maskPositions && maskPositions.length > 0) {
      for (const mp of maskPositions) {
        const [mx, my] = worldToMini(mp.x, mp.z);
        ctx.save();
        ctx.fillStyle = '#22d3ee';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(mx, my - 5.5);
        ctx.lineTo(mx + 5.5, my);
        ctx.lineTo(mx, my + 5.5);
        ctx.lineTo(mx - 5.5, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    if (oniState) {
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

  private drawFullMap(
    playerX: number,
    playerZ: number,
    playerYaw: number,
    oniState?: OniHudState,
    stageRadius?: number | null,
    maskPositions?: { x: number; z: number }[]
  ): void {
    if (!this.baseMapCanvas || !this.mapDataRef) return;
    const ctx = this.fullmapCanvas.getContext('2d')!;
    const W = this.fullmapCanvas.width;
    const H = this.fullmapCanvas.height;
    const { minX, maxX, minZ, maxZ } = this.mapDataRef.bounds;
    const toFull = (wx: number, wz: number): [number, number] => [
      ((wx - minX) / (maxX - minX)) * W,
      ((wz - minZ) / (maxZ - minZ)) * H,
    ];

    ctx.drawImage(this.baseMapCanvas, 0, 0, W, H);

    if (stageRadius && stageRadius > 0) {
      const goal = this.mapDataRef.getGoalPosition();
      const [gx, gy] = toFull(goal.x, goal.z);
      const rx = (stageRadius / (maxX - minX)) * W;
      const ry = (stageRadius / (maxZ - minZ)) * H;
      ctx.save();
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.85)';
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(gx, gy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (maskPositions && maskPositions.length > 0) {
      for (const mp of maskPositions) {
        const [mx, my] = toFull(mp.x, mp.z);
        ctx.save();
        ctx.fillStyle = '#22d3ee';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(mx, my - 6);
        ctx.lineTo(mx + 6, my);
        ctx.lineTo(mx, my + 6);
        ctx.lineTo(mx - 6, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    if (oniState) {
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
    const [px, py] = toFull(playerX, playerZ);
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
    this.onlineLobbyScreen.classList.add('hidden');
    this.resultScreen.classList.remove('hidden');

    const mins = Math.floor(result.elapsedSec / 60);
    const secs = (result.elapsedSec % 60).toFixed(1).padStart(4, '0');
    const newBadge = result.isNewBest ? `<span class="new-best-pill">NEW RECORD!</span>` : '';

    if (result.online) {
      const on = result.online;
      const localWon = on.winner === on.localRole;
      const winnerName = localWon ? on.localName : on.opponentName;
      const ruleText =
        on.rule === 'survival'
          ? `時間制限サバイバル（${formatSurvivalTimeLabel(on.timeLimitSec)}）`
          : '澄川駅脱出ルール';
      const reasonText =
        on.reason === 'caught_by_oni'
          ? '鬼プレイヤーが逃走者を捕獲！'
          : on.reason === 'caught_by_ally'
            ? '感染した仲間AI鬼が逃走者を捕獲！'
            : on.reason === 'escaped_station'
              ? '逃走者が地下鉄澄川駅へ脱出！'
              : `逃走者が制限時間（${formatSurvivalTimeLabel(on.timeLimitSec)}）を逃げ切った！`;

      this.resultTitleEl.textContent = localWon
        ? `VICTORY ― ${on.localRole === 'oni' ? '鬼の勝利！' : '逃走成功！'}`
        : `DEFEAT ― ${winnerName} の勝利`;
      this.resultTitleEl.className = `result-title ${localWon ? 'escaped' : 'caught'}`;
      this.resultSubEl.textContent = reasonText;
      this.resultRankEl.textContent = localWon ? 'WIN' : 'LOSE';
      this.resultRankEl.className = `result-rank-badge ${localWon ? 'rank-S' : ''}`;

      const myRoleJa = on.localRole === 'oni' ? '鬼（ハンター）' : '逃走者';
      const opRoleJa = on.opponentRole === 'oni' ? '鬼（ハンター）' : '逃走者';
      const hostWins = on.hostWins ?? 0;
      const guestWins = on.guestWins ?? 0;
      const localWins = on.isHost ? hostWins : guestWins;
      const opponentWins = on.isHost ? guestWins : hostWins;
      const localStreak = on.isHost ? (on.hostStreak ?? 0) : (on.guestStreak ?? 0);
      const opponentStreak = on.isHost ? (on.guestStreak ?? 0) : (on.hostStreak ?? 0);
      const nearMissCount = on.nearMissCount ?? 0;
      const minDistTxt =
        on.minHumanDist !== undefined && Number.isFinite(on.minHumanDist) ? `${on.minHumanDist.toFixed(1)}m` : '--';

      if (on.seriesWinner) {
        const champName = (on.seriesWinner === 'host') === on.isHost ? on.localName : on.opponentName;
        const fmtLabel = on.seriesFormat === 'bo3' ? '2本先取' : '3本先取';
        this.onlineSeriesBannerEl.textContent = `🏆 シリーズ制覇：${champName}！（${fmtLabel}）`;
        this.onlineSeriesBannerEl.classList.remove('hidden');
      } else {
        this.onlineSeriesBannerEl.classList.add('hidden');
      }

      if (on.highlights && on.highlights.length > 0) {
        this.onlineHighlightsEl.innerHTML = on.highlights
          .map((h) => `<span class="highlight-badge">${h}</span>`)
          .join('');
        this.onlineHighlightsEl.classList.remove('hidden');
      } else {
        this.onlineHighlightsEl.innerHTML = '';
        this.onlineHighlightsEl.classList.add('hidden');
      }

      this.resultStatsEl.innerHTML = `
        <div>ルール：<strong>${ruleText}</strong> ／ 試合時間：<strong>${mins}:${secs}</strong></div>
        <div>あなた：<strong>${on.localName}（${myRoleJa}）</strong> ／ 相手：<strong>${on.opponentName}（${opRoleJa}）</strong></div>
        <div>ルーム戦績：<strong>${on.localName} ${localWins}勝 － ${opponentWins}勝 ${on.opponentName}</strong>（連勝: ${localStreak} / ${opponentStreak}）</div>
        <div>最短接近：<strong>${minDistTxt}</strong> ／ ニアミス：<strong>${nearMissCount}回</strong> ／ 移動距離：<strong>${Math.round(result.distanceMeters)}m</strong></div>
        <div>AI感染数：<strong>${result.infectedCount ?? 0}人</strong> ／ AI駅脱出：<strong>${result.escapedCount ?? 0}人</strong> ／ 開始：<strong>札幌市${result.startAddress}</strong></div>
      `;
      this.resultLegendEl.innerHTML = `
        <span style="color: #38bdf8;">■ あなた</span> ／
        <span style="color: #f472b6;">■ 相手(${opRoleJa})</span> ／
        <span style="color: #f87171;">■ 仲間AI鬼</span> ／
        <span style="color: #facc15;">⚡ ニアミス</span> ／
        <span style="color: #34d399;">● 澄川駅</span>
      `;
      this.resultAchEl.innerHTML = '';

      this.soloResultActionsEl.classList.add('hidden');
      this.onlineResultActionsEl.classList.remove('hidden');
      this.onlineRematchSwapBtn.classList.toggle('hidden', !on.isHost);
      this.onlineRematchSameBtn.classList.toggle('hidden', !on.isHost);
      this.onlineBackLobbyBtn.classList.toggle('hidden', !on.isHost);
      this.onlineGuestWaitEl.classList.toggle('hidden', on.isHost);

      this.drawResultTrailMap(result, mapData);
      return;
    }

    this.onlineSeriesBannerEl.classList.add('hidden');
    this.onlineHighlightsEl.innerHTML = '';
    this.onlineHighlightsEl.classList.add('hidden');
    this.soloResultActionsEl.classList.remove('hidden');
    this.onlineResultActionsEl.classList.add('hidden');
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

    // 逃走者AIの軌跡（ソロ鬼モードのみ。オンライン答え合わせでは雑音を減らすため非表示）
    if (!result.online && result.survivorTrails) {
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

    // 対戦相手プレイヤーの軌跡（オンライン答え合わせ用・ピンク太線）
    if (result.opponentTrail && result.opponentTrail.length >= 2) {
      ctx.strokeStyle = '#f472b6';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      result.opponentTrail.forEach((pt, idx) => {
        const [px, py] = toPx(pt.x, pt.z);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      const [ox, oy] = toPx(result.opponentTrail[0].x, result.opponentTrail[0].z);
      ctx.fillStyle = '#f472b6';
      ctx.beginPath();
      ctx.arc(ox, oy, 4, 0, Math.PI * 2);
      ctx.fill();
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

    // 捕獲(✕) / 脱出(★) / ニアミス(⚡) イベントマーカー
    for (const ev of result.eventMarkers ?? []) {
      const [ex, ey] = toPx(ev.x, ev.z);
      ctx.font = 'bold 12px sans-serif';
      if (ev.kind === 'near_miss') {
        ctx.fillStyle = '#facc15';
        ctx.fillText('⚡', ex - 6, ey + 4);
      } else if (ev.kind === 'infect') {
        ctx.fillStyle = '#f87171';
        ctx.fillText('✕', ex - 5, ey + 4);
      } else {
        ctx.fillStyle = '#fde047';
        ctx.fillText('★', ex - 5, ey + 4);
      }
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
