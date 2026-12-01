import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ChaserAI, type ChaserTacticalHint, type PlayerPerceptionSnapshot } from '../ai/ChaserAI';
import { ChaserMesh } from '../ai/ChaserMesh';
import { NavGraph } from '../ai/NavGraph';
import { SurvivorAI } from '../ai/SurvivorAI';
import { SurvivorMesh } from '../ai/SurvivorMesh';
import { SoundEngine } from '../audio/SoundEngine';
import { BreathSystem } from '../effects/BreathSystem';
import { FootprintSystem } from '../effects/FootprintSystem';
import { OniBeamEffect } from '../effects/OniBeamEffect';
import { SnowSystem } from '../effects/SnowSystem';
import { CollisionSystem } from '../physics/CollisionSystem';
import { PlayerController, type PlayerRole } from '../player/PlayerController';
import {
  OnlineSessionManager,
  computeMatchHighlights,
  computeOniBeamHumanSnareSec,
  computeOniFrontTauntCamera,
  evaluateOnlineMatchOutcome,
  getOnlinePulseParams,
  getStageRadiusMeters,
  isHumanOniChasingSurvivor,
  resolveMatchRoles,
} from '../online/OnlineSessionManager';
import {
  DEFAULT_ONLINE_CONFIG,
  MAX_ONLINE_ALLY_CHASERS,
  parseRoomCodeFromUrl,
  round2,
  type AiChaserSnap,
  type AiSurvivorSnap,
  type MaskSpawnInfo,
  type OnlineMessage,
  type OnlineRoomConfig,
  type PlayerNetState,
  type QuickStampId,
  type SkillFxMessage,
  type SkillReqMessage,
} from '../online/OnlineTypes';
import { createPickupDisguiseMesh } from './DisguiseMaskBuilder';
import { RemoteEntityInterpolator } from '../online/RemoteEntityInterpolator';
import {
  computeGameRank,
  computeOniRank,
  DIFFICULTY_CONFIG,
  evaluateAndSaveAchievements,
  loadGameSettings,
  recordGameOutcome,
  recordOniOutcome,
  type Difficulty,
  type GameEventMarker,
  type GameMode,
  type GameSettings,
  type LocationContext,
  type OnlineWinReason,
  type SpawnArea,
  type SumikawaMapData,
  type TrailPoint,
} from '../types/map';
import { HudAndScreens, type OniHudState, type OnlineHudState } from '../ui/HudAndScreens';
import { buildBuildings } from '../world/BuildingBuilder';
import { buildHorrorAtmosphere, type HorrorAtmosphereController } from '../world/HorrorAtmosphereBuilder';
import { buildLandmarks, type LandmarkController } from '../world/LandmarkBuilder';
import { MapData } from '../world/MapData';
import { loadGameAssets } from '../world/ModelAssets';
import { buildStationAndViaduct, type StationController } from '../world/StationBuilder';
import { buildStreetProps, type StreetPropsController } from '../world/StreetPropsBuilder';
import { buildTerrain } from '../world/TerrainBuilder';
import { TextureFactory } from '../world/TextureFactory';

const HorrorPostShader = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 0.36 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      float dist = length(vUv - vec2(0.5));
      float vig = smoothstep(0.98, 0.25, dist);
      vec3 col = texel.rgb * mix(1.0 - uVignette, 1.0, vig);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

type EnginePhase = 'loading' | 'title' | 'online_lobby' | 'countdown' | 'playing' | 'paused' | 'jumpscare' | 'result';

export class GameEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly horrorPass: ShaderPass;
  private usePostProcessing = false;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly ui: HudAndScreens;
  private readonly sound = new SoundEngine();
  private readonly textures = new TextureFactory();

  private mapData!: MapData;
  private collision!: CollisionSystem;
  private navGraph!: NavGraph;
  private stationCtrl!: StationController;
  private propsCtrl!: StreetPropsController;
  private landmarkCtrl!: LandmarkController;
  private horrorCtrl!: HorrorAtmosphereController;
  private player!: PlayerController;
  private snow: SnowSystem | null = null;
  private skyDome: THREE.Mesh | null = null;
  private hemiLight!: THREE.HemisphereLight;
  private moonLight!: THREE.DirectionalLight;
  private playAreaWallMesh: THREE.Mesh | null = null;
  private maskPickups: { id: number; x: number; z: number; mesh: THREE.Group; active: boolean }[] = [];

  private phase: EnginePhase = 'loading';
  private mode: GameMode = 'escape';
  private difficulty: Difficulty = 'normal';
  private spawnArea: SpawnArea = 'random';
  private activeChaserCount = 1;
  private activeSurvivorCount = 5;
  private settings: GameSettings = loadGameSettings();
  private chasers: {
    id: number;
    ai: ChaserAI;
    mesh: ChaserMesh;
    stepAccum: number;
    targetingHuman: boolean;
    stickyHuman: boolean;
  }[] = [];
  private nextChaserId = 1;
  private survivors: { ai: SurvivorAI; mesh: SurvivorMesh; stepAccum: number }[] = [];
  private chaserGltfAsset: GLTF | null = null;
  private playerGltfAsset: GLTF | null = null;
  private footprints: FootprintSystem | null = null;
  private breaths: BreathSystem | null = null;
  private oniBeamEffect: OniBeamEffect | null = null;
  private survivorLightPool: THREE.PointLight[] = [];

  private onlineSession!: OnlineSessionManager;
  private remoteInterp!: RemoteEntityInterpolator;
  private onlineConfig: OnlineRoomConfig = { ...DEFAULT_ONLINE_CONFIG };
  private onlineLocalRole: PlayerRole = 'survivor';
  private onlineHostRole: PlayerRole = 'oni';
  private onlineOpponentName = '相手';
  private onlineMenuOpen = false;
  private onlineNetSyncAccum = 0;
  private onlineGuestNetState: PlayerNetState | null = null;
  private onlineGuestTrail: TrailPoint[] = [];
  private onlineGuestStunPending = 0;
  private onlineGuestSnarePending = 0;
  private onlineGuestWarpPending = 0;
  private onlineGuestHasMask = false;
  private onlineMatchEnded = false;
  private onlineChaseGraceTimer = 0;
  private wasOnlineChasing = false;
  private onlineNearMissCount = 0;
  private nearMissCooldown = 0;
  private worldSnapSeq = 0;
  private onlineAliveCount = 1;
  private onlineHumanSurvPrevPos: { x: number; z: number } | null = null;
  private onlineHumanSurvVel = { vx: 0, vz: 0 };
  private aiSurvPrevPos = new Map<number, { x: number; z: number }>();
  private activeStageRadius: number | null = null;
  private activeWeather: 'normal' | 'blizzard' | 'blackout' = 'normal';
  private weatherEventCooldown = 0;
  private weatherEventRemaining = 0;
  private weatherEventKind: 'none' | 'blizzard' | 'blackout' = 'none';
  private onlineFinalPhase = false;
  private onlineMinHumanDist = Infinity;
  private countdownTimer = 0;
  private countdownLastInt = 0;
  private countdownRoleTitle = '';
  private countdownRoleSub = '';
  private prevFlashCd = 0;
  private prevTpCd = 0;
  private prevPulseCd = 0;
  private prevBeamCd = 0;
  private pendingOnlineResult: {
    winner: 'oni' | 'survivor';
    reason: OnlineWinReason;
    elapsedSec: number;
    infectedCount: number;
    escapedCount: number;
    nearMissCount: number;
    hostWins: number;
    guestWins: number;
    minHumanDist?: number;
    hostStreak?: number;
    guestStreak?: number;
    seriesWinner?: 'host' | 'guest' | null;
    hostTrail: TrailPoint[];
    guestTrail: TrailPoint[];
    chaserTrails: TrailPoint[][];
    survivorTrails: TrailPoint[][];
    eventMarkers: GameEventMarker[];
  } | null = null;
  private cachedLocation: LocationContext | null = null;
  private locationCacheTimer = 0;

  private elapsedSec = 0;
  private startAddress = '';
  private encounters = 0;
  private hides = 0;
  private flashHits = 0;
  private sightBreaks = 0;
  private distanceMeters = 0;
  private prevPlayerX = 0;
  private prevPlayerZ = 0;
  private cuckooTimer = 0;
  private directorCalmTimer = 0;
  private trailSampleTimer = 0;
  private playerStepAccum = 0;
  private npcBreathTimer = 0;
  private oniTeleportCooldown = 0;
  private oniPulseCooldown = 0;
  private oniPulseActiveTimer = 0;
  private oniBeamCooldown = 0;
  private oniLevel = 1;
  private oniOrder: 'hunt' | 'defend_station' | 'regroup' = 'hunt';
  private allyOrderTimer = 0;
  private stationWarnCooldown = 0;
  private infectedCount = 0;
  private escapedCount = 0;
  private playerTrail: TrailPoint[] = [];
  private chaserTrails: TrailPoint[][] = [];
  private survivorTrails: TrailPoint[][] = [];
  private eventMarkers: GameEventMarker[] = [];
  private jumpscareTimer = 0;
  private jumpscareTarget: ChaserAI | null = null;
  private titleAngle = 0;
  private lastTime = 0;
  private isDraggingLook = false;
  private readonly isTouchCapable: boolean;

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.isTouchCapable = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.isTouchCapable ? 1.35 : 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x040811);
    this.scene.fog = new THREE.FogExp2(0x060b14, DIFFICULTY_CONFIG.normal.fogDensity * 1.06);

    this.camera = new THREE.PerspectiveCamera(71, window.innerWidth / window.innerHeight, 0.12, 320);

    // シネマティック・ポストプロセス（Render -> UnrealBloom -> HorrorPostShader -> Output）
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.3,
      0.55,
      0.94
    );
    this.composer.addPass(this.bloomPass);
    this.horrorPass = new ShaderPass(HorrorPostShader);
    this.composer.addPass(this.horrorPass);
    this.composer.addPass(new OutputPass());

    this.ui = new HudAndScreens(uiRoot, {
      onStart: (mode, diff, area, count) => this.startGame(mode, diff, area, count),
      onResume: () => this.resumeFromPause(),
      onRetry: () =>
        this.startGame(
          this.mode,
          this.difficulty,
          this.spawnArea,
          this.mode === 'oni' ? this.activeSurvivorCount : this.activeChaserCount
        ),
      onBackToTitle: () => this.returnToTitle(),
      onPauseRequest: () => {
        if (this.phase === 'playing') {
          if (this.mode === 'online') {
            this.onlineMenuOpen = true;
            this.ui.showPause(true, true);
          } else {
            this.phase = 'paused';
            this.ui.showPause(true, false);
          }
        }
      },
      onSettingsChange: (s) => this.applySettings(s),
      onOnlineCreateRoom: (nickname) => this.handleOnlineCreateRoom(nickname),
      onOnlineJoinRoom: (roomCode, nickname) => this.handleOnlineJoinRoom(roomCode, nickname),
      onOnlineConfigChange: (patch) => this.onlineSession.updateConfig(patch),
      onOnlineStartMatch: () => {
        this.onlineSession.resetSeriesIfCompleted();
        this.startOnlineMatchAsHost(false);
      },
      onOnlineLeaveRoom: () => this.handleOnlineLeaveRoom(),
      onOnlineRematch: (swapRoles) => {
        this.onlineSession.resetSeriesIfCompleted();
        this.startOnlineMatchAsHost(swapRoles);
      },
      onOnlineReturnLobby: () => this.handleOnlineReturnLobby(),
      onOnlineSendStamp: (stampId) => this.handleSendStamp(stampId),
      onUiSound: (kind) => {
        if (kind === 'confirm') this.sound.playUiConfirm();
        else if (kind === 'back') this.sound.playUiBack();
        else this.sound.playUiClick();
      },
      onTouchMove: (x, y) => this.player?.setVirtualMove(x, y),
      onTouchLook: (dx, dy) => this.player?.applyLookDelta(dx, dy),
      onTouchSprintChange: (active) => this.player?.setTouchSprint(active),
      onTouchSprintToggle: () => this.player?.toggleTouchSprint() ?? false,
      onTouchAutoSprintChange: (active) => this.player?.setTouchAutoSprint(active),
      onTouchQuickTurn: () => this.player?.triggerQuickTurn(),
      onTouchDisguise: () => this.player?.activateDisguiseMask(),
      onTouchCrouchToggle: () => this.player?.toggleTouchCrouch() ?? false,
      onTouchFlashlightToggle: () => this.player?.toggleFlashlight(),
      onTouchFlashStrobe: () => this.player?.triggerFlashStrobe(),
      onTouchOniTeleport: () => this.handleOniTeleport(),
      onTouchOniPulse: () => this.handleOniSensePulse(),
      onTouchOniBeam: () => this.handleOniBeam(),
      onTouchOniOrder: () => this.handleOniOrderCycle(),
      onTouchViewToggle: () => this.player?.toggleViewMode(),
      onTouchHideToggle: () => this.player?.toggleHide(),
    });

    this.remoteInterp = new RemoteEntityInterpolator(this.scene);
    this.onlineSession = new OnlineSessionManager({
      onSnapshot: (snap) => {
        this.onlineConfig = { ...snap.config };
        if (snap.remoteName) this.onlineOpponentName = snap.remoteName;
        if (this.phase === 'online_lobby' || snap.status === 'connecting' || snap.status === 'error' || snap.status === 'lobby') {
          if (
            snap.status !== 'idle' &&
            this.phase !== 'countdown' &&
            this.phase !== 'playing' &&
            this.phase !== 'jumpscare' &&
            this.phase !== 'result'
          ) {
            this.phase = 'online_lobby';
            this.ui.showOnlineLobby(snap);
          } else {
            this.ui.updateOnlineLobby(snap);
          }
        }
      },
      onMessage: (msg) => this.handleOnlineMessage(msg),
      onDisconnectedDuringMatch: (reason) => this.handleOnlineDisconnect(reason),
    });

    this.bindEvents();
  }

  public async init(): Promise<void> {
    this.ui.setLoadingProgress(15, '澄川（1〜6条・澄川5条含む）実測データを読み込み中...');
    const res = await fetch(`${import.meta.env.BASE_URL}data/sumikawa-map.json`);
    if (!res.ok) {
      throw new Error(`マップデータの読み込みに失敗しました: HTTP ${res.status}`);
    }
    const raw = (await res.json()) as SumikawaMapData;

    this.ui.setLoadingProgress(40, 'Blender 3Dモデルと実写建物テクスチャを読み込み中...');
    const [assets] = await Promise.all([
      loadGameAssets(import.meta.env.BASE_URL),
      this.textures.loadPhotorealBuildingTextures(import.meta.env.BASE_URL),
    ]);
    this.chaserGltfAsset = assets.chaser;
    this.playerGltfAsset = assets.player;

    this.ui.setLoadingProgress(62, '札幌市南区澄川の3D地形と街並みを構築中...');
    this.mapData = new MapData(raw);
    this.collision = new CollisionSystem(this.mapData);
    this.navGraph = new NavGraph(raw.navNodes);

    this.setupWinterNightSkyAndEnv();

    // 真冬の深夜ホラーライティング（冷たい月明かり＋深い青闇）
    const hemi = new THREE.HemisphereLight(0x3d5c8a, 0x111a29, 0.48);
    const moon = new THREE.DirectionalLight(0x8ab4eb, 0.32);
    moon.position.set(-95, 130, -70);
    this.hemiLight = hemi;
    this.moonLight = moon;
    this.scene.add(hemi, moon);

    buildTerrain(this.scene, this.mapData, this.textures);
    buildBuildings(this.scene, this.mapData, this.textures, assets.buildingParts);
    this.ui.setLoadingProgress(82, '澄川駅高架・街灯・隠れポイントを配置中...');
    this.stationCtrl = buildStationAndViaduct(
      this.scene,
      this.mapData,
      this.collision,
      this.textures,
      assets.sumikawaStation
    );
    this.propsCtrl = buildStreetProps(this.scene, this.mapData, this.navGraph, this.textures, assets.trafficSignal);
    this.landmarkCtrl = buildLandmarks(this.scene, this.mapData, this.navGraph, this.collision, this.textures);
    this.horrorCtrl = buildHorrorAtmosphere(this.scene, this.mapData, this.navGraph, this.textures, assets.eerieNpcs);

    this.player = new PlayerController(
      this.camera,
      this.scene,
      this.mapData,
      this.collision,
      this.propsCtrl.hidingSpots,
      {
        onFootstep: (sprinting, crouching) => this.sound.playSnowFootstep(sprinting, crouching),
        onFlashlightToggle: () => this.sound.playFlashlightClick(),
        onFlashStrobe: () => this.handleFlashStrobe(),
        onDisguiseActivate: () => {
          this.sound.playDisguiseActivate();
          this.ui.showChaseToast('🎭 鬼変装マスクを装着！（40秒間 仲間AI鬼を欺ける！※人間鬼にはバレバレ）', 'flash', 3.2);
          if (this.mode === 'online') {
            if (this.onlineSession.getSnapshot().isHost) {
              this.sendSkillFx({ t: 'skill_fx', kind: 'disguise_activate' });
            } else {
              this.onlineSession.send({ t: 'skill_req', kind: 'disguise' });
            }
          }
        },
        onOniTeleport: () => this.handleOniTeleport(),
        onOniPulse: () => this.handleOniSensePulse(),
        onOniBeam: () => this.handleOniBeam(),
        onOniOrderCycle: () => this.handleOniOrderCycle(),
        onEnterHide: (spot) => {
          this.hides++;
          this.sound.playHideToggle();
          const snap = this.getPlayerSnapshot();
          for (const c of this.chasers) {
            c.ai.notifyPlayerEnteredHiding(spot, snap);
          }
        },
        onExitHide: () => this.sound.playHideToggle(),
      },
      assets.player
    );
    this.player.setFlashlightCookie(this.textures.getFlashlightCookieTexture());
    this.remoteInterp.setAssets(this.textures.getChaserSkinPBR(), this.chaserGltfAsset, this.playerGltfAsset);
    this.applySettings(this.settings);

    this.ui.initMapData(this.mapData);
    this.snow = new SnowSystem(this.scene, this.textures.getSnowParticleTexture(), this.getEffectiveSnowCount(3800));
    this.footprints = new FootprintSystem(this.scene);
    this.breaths = new BreathSystem(this.scene);
    this.oniBeamEffect = new OniBeamEffect(this.scene);
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffeacc, 0, 13.5, 1.7);
      this.scene.add(l);
      this.survivorLightPool.push(l);
    }

    this.ui.setLoadingProgress(100, '澄川の雪夜へ準備完了！');
    this.phase = 'title';
    this.ui.showTitle();
    const inviteCode = parseRoomCodeFromUrl(window.location.search);
    if (inviteCode) {
      this.ui.setInitialInviteCode(inviteCode);
    }
    this.lastTime = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  private setupWinterNightSkyAndEnv(): void {
    const skyGeo = new THREE.SphereGeometry(280, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x040710) },
        uMidColor: { value: new THREE.Color(0x0e192d) },
        uHorizonColor: { value: new THREE.Color(0x28364a) }, // 札幌市街の街明かりが雪雲に反射
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        varying vec3 vWorldPos;
        void main() {
          vec3 dir = normalize(vWorldPos - cameraPosition);
          float h = clamp(dir.y, 0.0, 1.0);
          float northGlow = smoothstep(0.2, -0.95, dir.z) * (1.0 - smoothstep(0.0, 0.34, h));
          vec3 sapporoGlow = vec3(0.32, 0.25, 0.20) * northGlow * 0.55;
          vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.28, h));
          col = mix(col, uTopColor, smoothstep(0.22, 0.85, h)) + sapporoGlow;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyDome);

    // 夜空環境から濡れた路面・窓・金属への IBL 反射マップを生成
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(40, 16, 12), skyMat.clone()));
    const envLight = new THREE.PointLight(0xffdcb0, 40, 80);
    envLight.position.set(10, 8, 10);
    envScene.add(envLight);
    const envRt = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = envRt.texture;
    pmrem.dispose();
  }

  private getEffectiveSnowCount(desiredCount: number): number {
    const cap = this.settings.quality === 'low' ? 900 : this.settings.quality === 'medium' ? 1600 : 2600;
    return Math.min(desiredCount, cap);
  }

  private applySettings(settings: GameSettings): void {
    this.settings = settings;
    this.sound.setMasterVolume(settings.masterVolume);
    this.player?.setSensitivityMultiplier(settings.mouseSensitivity);
    this.player?.setCameraShakeEnabled(settings.cameraShake === 'mild');
    this.player?.setSprintMode(settings.sprintMode);
    this.ui.applyTouchUiScale(settings.touchUiScale);

    if (settings.quality === 'low') {
      this.usePostProcessing = false;
      this.renderer.shadowMap.enabled = false;
      this.player?.setShadowConfig(false);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.0));
      this.camera.far = 165;
      this.propsCtrl?.setMaxDynamicLights(3);
    } else if (settings.quality === 'medium') {
      this.usePostProcessing = false;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.player?.setShadowConfig(true, 512, 38);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.isTouchCapable ? 1.0 : 1.25));
      this.camera.far = 200;
      this.propsCtrl?.setMaxDynamicLights(4);
    } else {
      this.usePostProcessing = true;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.player?.setShadowConfig(true, 1024, 62);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.isTouchCapable ? 1.25 : 1.5));
      this.camera.far = 240;
      this.propsCtrl?.setMaxDynamicLights(5);
    }
    if (this.activeWeather === 'blackout') {
      this.propsCtrl?.setMaxDynamicLights(0);
    }
    this.camera.updateProjectionMatrix();
    this.bloomPass.strength = settings.quality === 'high' ? 0.3 : 0.14;
    this.horrorPass.enabled = settings.quality === 'high';
  }

  private setupPlayAreaBoundary(radius: number | null): void {
    if (this.playAreaWallMesh) {
      this.scene.remove(this.playAreaWallMesh);
      this.playAreaWallMesh.geometry.dispose();
      (this.playAreaWallMesh.material as THREE.Material).dispose();
      this.playAreaWallMesh = null;
    }
    this.activeStageRadius = radius;
    if (radius === null) {
      this.collision.clearPlayAreaCircle();
      return;
    }
    const goal = this.mapData.getGoalPosition();
    this.collision.setPlayAreaCircle(goal.x, goal.z, radius);
    const wallGeo = new THREE.CylinderGeometry(radius, radius, 42, 64, 1, true);
    const wallMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.14,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.position.set(goal.x, goal.y + 18, goal.z);
    this.scene.add(wall);
    this.playAreaWallMesh = wall;
  }

  private applyWeatherState(weather: 'normal' | 'blizzard' | 'blackout'): void {
    this.activeWeather = weather;
    const baseDensity =
      this.mode === 'online'
        ? (this.onlineLocalRole === 'oni' ? 0.017 : 0.02) * 1.06
        : (this.mode === 'oni' ? 0.017 : DIFFICULTY_CONFIG[this.difficulty].fogDensity) * 1.06;
    const qualityLights = this.settings.quality === 'low' ? 3 : this.settings.quality === 'medium' ? 4 : 5;
    const fog = this.scene.fog as THREE.FogExp2;

    if (weather === 'blizzard') {
      fog.density = baseDensity * 1.55;
      this.sound.setWindIntensity(0.95);
      if (this.hemiLight) this.hemiLight.intensity = 0.48;
      if (this.moonLight) this.moonLight.intensity = 0.32;
      this.propsCtrl?.setMaxDynamicLights(qualityLights);
    } else if (weather === 'blackout') {
      fog.density = baseDensity * 1.25;
      this.sound.setWindIntensity(0.45);
      if (this.hemiLight) this.hemiLight.intensity = 0.14;
      if (this.moonLight) this.moonLight.intensity = 0.09;
      this.propsCtrl?.setMaxDynamicLights(0);
    } else {
      fog.density = baseDensity;
      this.sound.setWindIntensity(this.mode === 'online' ? 0.45 : this.difficulty === 'nightmare' ? 1.0 : this.difficulty === 'hard' ? 0.6 : 0.3);
      if (this.hemiLight) this.hemiLight.intensity = 0.48;
      if (this.moonLight) this.moonLight.intensity = 0.32;
      this.propsCtrl?.setMaxDynamicLights(qualityLights);
    }
  }

  private checkSkillReadyAudio(): void {
    const isOni = this.mode === 'oni' || (this.mode === 'online' && this.onlineLocalRole === 'oni');
    if (isOni) {
      if (this.prevTpCd > 0.05 && this.oniTeleportCooldown <= 0.05) this.sound.playSkillReady();
      if (this.prevPulseCd > 0.05 && this.oniPulseCooldown <= 0.05) this.sound.playSkillReady();
      if (this.oniLevel >= 2 && this.prevBeamCd > 0.05 && this.oniBeamCooldown <= 0.05) this.sound.playSkillReady();
      this.prevTpCd = this.oniTeleportCooldown;
      this.prevPulseCd = this.oniPulseCooldown;
      this.prevBeamCd = this.oniBeamCooldown;
    } else {
      if (this.prevFlashCd > 0.05 && this.player.flashCooldown <= 0.05) this.sound.playSkillReady();
      this.prevFlashCd = this.player.flashCooldown;
    }
  }

  private handleSendStamp(stampId: QuickStampId): void {
    if (!this.onlineSession.getSnapshot().peerConnected) return;
    this.onlineSession.sendStamp(stampId);
    this.sound.playStampCue();
    this.ui.showStampPopup(this.onlineSession.getSnapshot().localName, stampId);
  }

  private beginMatchCountdown(roleTitle: string, roleSub: string): void {
    this.phase = 'countdown';
    this.countdownTimer = 3.0;
    this.countdownLastInt = 4;
    this.countdownRoleTitle = roleTitle;
    this.countdownRoleSub = roleSub;
    this.player.update(0.001, 999, false);
    this.ui.showCountdown(true, 3, roleTitle, roleSub);
    this.sound.playCountdownTick();
  }

  private startGame(mode: GameMode, diff: Difficulty, area: SpawnArea, count: number): void {
    this.sound.init();
    this.sound.setMasterVolume(this.settings.masterVolume);
    this.mode = mode;
    this.difficulty = diff;
    this.spawnArea = area;
    this.onlineMenuOpen = false;
    this.remoteInterp.clearAll();
    this.horrorCtrl?.setEnabled(true);
    const cfg = DIFFICULTY_CONFIG[diff];

    (this.scene.fog as THREE.FogExp2).density = (mode === 'oni' ? 0.017 : cfg.fogDensity) * 1.06;
    this.snow?.dispose(this.scene);
    this.snow = new SnowSystem(
      this.scene,
      this.textures.getSnowParticleTexture(),
      this.getEffectiveSnowCount(cfg.snowCount)
    );
    this.footprints?.clear();
    this.breaths?.clear();
    this.sound.setWindIntensity(diff === 'nightmare' ? 1.0 : diff === 'hard' ? 0.6 : 0.3);

    for (const c of this.chasers) {
      this.scene.remove(c.mesh.group);
    }
    this.chasers = [];
    this.nextChaserId = 1;
    for (const s of this.survivors) {
      this.scene.remove(s.mesh.group);
    }
    this.survivors = [];

    this.player.setRole(mode === 'oni' ? 'oni' : 'survivor', this.chaserGltfAsset);
    const goal = this.mapData.getGoalPosition();

    if (mode === 'escape') {
      this.activeChaserCount = Math.max(1, Math.min(5, count));
      const candidates = this.mapData.getSpawnCandidates(320, 920, area);
      const spawnNode = candidates[Math.floor(Math.random() * candidates.length)];

      const nb = spawnNode.neighbors.length > 0 ? this.navGraph.nodes[spawnNode.neighbors[0]] : null;
      const initialYaw = nb ? Math.atan2(-(nb.x - spawnNode.x), -(nb.z - spawnNode.z)) : Math.random() * Math.PI * 2;
      this.player.spawn(spawnNode.x, spawnNode.z, initialYaw);
      this.prevPlayerX = spawnNode.x;
      this.prevPlayerZ = spawnNode.z;
      this.startAddress = this.mapData.getAddressLabel(spawnNode.x, spawnNode.z);

      const enemyNodes = this.navGraph.nodes.filter((n) => {
        const dp = Math.hypot(n.x - spawnNode.x, n.z - spawnNode.z);
        const dg = Math.hypot(n.x - goal.x, n.z - goal.z);
        return dp >= 118 && dp <= 320 && dg >= 35;
      });

      const skinPbr = this.textures.getChaserSkinPBR();
      const spawnedPositions: { x: number; z: number }[] = [];
      for (let i = 0; i < this.activeChaserCount; i++) {
        const basePool = enemyNodes.length > 0 ? enemyNodes : this.navGraph.nodes;
        const spreadPool = basePool.filter((n) =>
          spawnedPositions.every((p) => Math.hypot(n.x - p.x, n.z - p.z) >= 75)
        );
        const pool = spreadPool.length > 0 ? spreadPool : basePool;
        const en = pool[Math.floor(Math.random() * pool.length)];
        spawnedPositions.push({ x: en.x, z: en.z });

        const ai = new ChaserAI(en.x, en.z, this.mapData, this.navGraph, this.collision, cfg);
        const mesh = new ChaserMesh(skinPbr, this.chaserGltfAsset);
        this.scene.add(mesh.group);
        this.chasers.push({ id: this.nextChaserId++, ai, mesh, stepAccum: 0, targetingHuman: false, stickyHuman: false });
      }
      this.playerTrail = [{ x: spawnNode.x, z: spawnNode.z }];
      this.chaserTrails = this.chasers.map((c) => [{ x: c.ai.x, z: c.ai.z }]);
      this.survivorTrails = [];
    } else {
      // 鬼モード（増え鬼ハンター）：鬼プレイヤーは駅近辺、逃走者は遠方エリアから散開スポーン
      this.activeSurvivorCount = Math.max(3, Math.min(8, count));
      const oniPool = this.mapData.getSpawnCandidates(120, 240, area === 'random' ? 'random' : area);
      const narrowOniPool = oniPool.filter((n) => {
        const dg = Math.hypot(n.x - goal.x, n.z - goal.z);
        return dg >= 110 && dg <= 260;
      });
      const finalOniPool = narrowOniPool.length > 0 ? narrowOniPool : oniPool;
      const oniSpawn = finalOniPool[Math.floor(Math.random() * finalOniPool.length)];
      const initialYaw = Math.atan2(-(goal.x - oniSpawn.x), -(goal.z - oniSpawn.z)) + Math.PI;
      this.player.spawn(oniSpawn.x, oniSpawn.z, initialYaw);
      this.prevPlayerX = oniSpawn.x;
      this.prevPlayerZ = oniSpawn.z;
      this.startAddress = this.mapData.getAddressLabel(oniSpawn.x, oniSpawn.z);

      const survPool = this.mapData.getSpawnCandidates(340, 840, area).filter((n) => {
        const dp = Math.hypot(n.x - oniSpawn.x, n.z - oniSpawn.z);
        return dp >= 150;
      });
      const basePool = survPool.length >= this.activeSurvivorCount ? survPool : this.mapData.getSpawnCandidates(280, 920, 'random');
      const usedPositions: { x: number; z: number }[] = [];

      for (let i = 0; i < this.activeSurvivorCount; i++) {
        const spread = basePool.filter((n) => usedPositions.every((p) => Math.hypot(n.x - p.x, n.z - p.z) >= 75));
        const pool = spread.length > 0 ? spread : basePool;
        const sn = pool[Math.floor(Math.random() * pool.length)];
        usedPositions.push({ x: sn.x, z: sn.z });

        const ai = new SurvivorAI(
          i,
          sn.x,
          sn.z,
          this.mapData,
          this.navGraph,
          this.collision,
          this.propsCtrl.hidingSpots
        );
        const mesh = new SurvivorMesh(i, this.playerGltfAsset);
        this.scene.add(mesh.group);
        this.survivors.push({ ai, mesh, stepAccum: 0 });
      }
      this.playerTrail = [{ x: oniSpawn.x, z: oniSpawn.z }];
      this.chaserTrails = [];
      this.survivorTrails = this.survivors.map((s) => [{ x: s.ai.x, z: s.ai.z }]);
    }

    this.elapsedSec = 0;
    this.encounters = 0;
    this.hides = 0;
    this.flashHits = 0;
    this.sightBreaks = 0;
    this.distanceMeters = 0;
    this.cuckooTimer = 0;
    this.directorCalmTimer = 0;
    this.trailSampleTimer = 0;
    this.playerStepAccum = 0;
    this.npcBreathTimer = 0;
    this.oniTeleportCooldown = 0;
    this.oniPulseCooldown = 0;
    this.oniPulseActiveTimer = 0;
    this.oniBeamCooldown = 0;
    this.oniLevel = 1;
    this.oniOrder = 'hunt';
    this.allyOrderTimer = 0;
    this.stationWarnCooldown = 0;
    this.infectedCount = 0;
    this.escapedCount = 0;
    this.eventMarkers = [];
    this.jumpscareTarget = null;
    for (const l of this.survivorLightPool) l.intensity = 0;

    this.cachedLocation = null;
    this.locationCacheTimer = 0;
    this.prevFlashCd = 0;
    this.prevTpCd = 0;
    this.prevPulseCd = 0;
    this.prevBeamCd = 0;
    this.setupPlayAreaBoundary(null);
    this.applyWeatherState('normal');
    this.ui.showPlaying(this.startAddress, mode);
    this.beginMatchCountdown(
      mode === 'oni' ? 'あなた：鬼（ハンター）' : 'あなた：逃走者',
      mode === 'oni' ? '目標：澄川駅へ逃げられる前に逃走者を捕獲・感染せよ' : '目標：鬼から逃げ切り、地下鉄澄川駅を目指せ'
    );
    this.requestPointerLock();
  }

  private resumeFromPause(): void {
    if (this.mode === 'online' && this.phase === 'playing') {
      this.onlineMenuOpen = false;
      this.ui.showPause(false, true);
      this.requestPointerLock();
      return;
    }
    if (this.phase !== 'paused') return;
    this.phase = 'playing';
    this.ui.showPause(false, false);
    this.requestPointerLock();
  }

  private clearSceneEntities(): void {
    for (const c of this.chasers) {
      this.scene.remove(c.mesh.group);
    }
    this.chasers = [];
    this.nextChaserId = 1;
    for (const s of this.survivors) {
      this.scene.remove(s.mesh.group);
    }
    this.survivors = [];
    for (const mp of this.maskPickups) {
      this.scene.remove(mp.mesh);
    }
    this.maskPickups = [];
    this.setupPlayAreaBoundary(null);
    this.applyWeatherState('normal');
    this.ui.showCountdown(false);
    this.remoteInterp.clearAll();
    this.footprints?.clear();
    this.breaths?.clear();
    for (const l of this.survivorLightPool) l.intensity = 0;
    this.sound.updateProximity(0.016, false, 999, 0, false);
    this.player?.setOniTauntMode(false);
    this.ui.setOniTauntUi(false);
  }

  private returnToTitle(): void {
    if (this.mode === 'online') {
      this.onlineSession.leaveRoom();
    }
    this.onlineMenuOpen = false;
    this.phase = 'title';
    this.clearSceneEntities();
    this.horrorCtrl?.setEnabled(true);
    this.ui.showTitle();
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  private requestPointerLock(): void {
    if (this.isTouchCapable) return;
    const canvas = this.renderer.domElement;
    if (document.pointerLockElement !== canvas && typeof canvas.requestPointerLock === 'function') {
      try {
        Promise.resolve(canvas.requestPointerLock() as unknown).catch(() => {});
      } catch {
        // ignore
      }
    }
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.composer.setSize(w, h);
      this.bloomPass.setSize(w, h);
    });

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.renderer.domElement;
      this.player?.setPointerLocked(locked);
      if (!locked && this.phase === 'playing') {
        if (this.mode === 'online') {
          this.onlineMenuOpen = true;
          this.ui.showPause(true, true);
        } else {
          this.phase = 'paused';
          this.ui.showPause(true, false);
        }
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (this.phase === 'playing' && !this.onlineMenuOpen) {
        this.player.handleMouseMove(e.movementX, e.movementY, this.isDraggingLook);
      }
    });

    this.renderer.domElement.addEventListener('mousedown', (e) => {
      if (this.phase === 'playing' && !this.onlineMenuOpen) {
        if (e.button === 1) {
          e.preventDefault();
          this.player.triggerQuickTurn();
          return;
        }
        if (document.pointerLockElement !== this.renderer.domElement) {
          this.isDraggingLook = true;
        }
      }
    });

    window.addEventListener('mouseup', () => {
      this.isDraggingLook = false;
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (this.phase === 'playing') {
          if (this.mode === 'online') {
            this.onlineMenuOpen = !this.onlineMenuOpen;
            this.ui.showPause(this.onlineMenuOpen, true);
            if (this.onlineMenuOpen && document.pointerLockElement) {
              document.exitPointerLock();
            } else if (!this.onlineMenuOpen) {
              this.requestPointerLock();
            }
            return;
          }
          this.phase = 'paused';
          this.ui.showPause(true, false);
          if (document.pointerLockElement) {
            document.exitPointerLock();
          }
          return;
        }
        if (this.phase === 'paused') {
          this.resumeFromPause();
          return;
        }
      }
      if (this.phase === 'playing' && !this.onlineMenuOpen) {
        if (e.code === 'KeyM' && !e.repeat) {
          this.ui.cycleMapMode();
        }
        this.player.handleKeyDown(e.code, e.repeat);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (this.phase === 'playing') {
        this.player.handleKeyUp(e.code);
      }
    });

    this.renderer.domElement.addEventListener('click', () => {
      if (this.phase === 'playing' || this.phase === 'paused') {
        if (this.phase === 'paused' || this.onlineMenuOpen) this.resumeFromPause();
        else this.requestPointerLock();
      }
    });
  }

  private getPlayerSnapshot() {
    return {
      x: this.player.x,
      y: this.player.y,
      z: this.player.z,
      isCrouching: this.player.isCrouching,
      flashlightOn: this.player.flashlightOn,
      noiseLevel: this.player.noiseLevel,
      hidingSpot: this.player.hidingSpot,
    };
  }

  private renderScene(): void {
    if (this.usePostProcessing) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private loop(now: number): void {
    requestAnimationFrame((t) => this.loop(t));
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    if (this.phase === 'title' || this.phase === 'online_lobby') {
      this.titleAngle += dt * 0.12;
      const goal = this.mapData.getGoalPosition();
      const camX = goal.x + Math.cos(this.titleAngle) * 34;
      const camZ = goal.z + Math.sin(this.titleAngle) * 34;
      this.camera.position.set(camX, goal.y + 11, camZ);
      this.camera.lookAt(goal.x, goal.y + 4.5, goal.z);
      this.skyDome?.position.copy(this.camera.position);
      this.propsCtrl.updateLights(goal.x, goal.y, goal.z);
      this.propsCtrl.updateAnimatedProps(now * 0.001);
      this.stationCtrl.update(dt);
      this.snow?.update(dt, camX, goal.y + 6, camZ, 0.9);
      this.renderScene();
      return;
    }

    if (this.phase === 'countdown') {
      this.propsCtrl.updateLights(this.player.x, this.player.y, this.player.z);
      this.propsCtrl.updateAnimatedProps(now * 0.001);
      this.stationCtrl.update(dt);
      this.snow?.update(dt, this.player.x, this.player.y, this.player.z, this.activeWeather === 'blizzard' ? 2.1 : 1.0);
      if (this.mode === 'online') {
        this.remoteInterp.update(
          dt,
          this.player.x,
          this.player.z,
          false,
          this.onlineLocalRole === 'oni',
          false,
          null,
          null,
          this.mapData,
          []
        );
      }
      this.countdownTimer -= dt;
      const sec = Math.ceil(this.countdownTimer);
      if (sec > 0 && sec < this.countdownLastInt) {
        this.countdownLastInt = sec;
        this.sound.playCountdownTick();
        this.ui.showCountdown(true, sec, this.countdownRoleTitle, this.countdownRoleSub);
      }
      if (this.countdownTimer <= 0) {
        this.sound.playCountdownGo();
        this.ui.showCountdown(true, 0, this.countdownRoleTitle, this.countdownRoleSub);
        this.phase = 'playing';
        setTimeout(() => {
          if (this.phase === 'playing') this.ui.showCountdown(false);
        }, 550);
      }
      this.skyDome?.position.copy(this.camera.position);
      this.renderScene();
      return;
    }

    if (this.phase === 'playing') {
      if (this.mode === 'online') {
        this.updatePlayingOnline(dt);
      } else {
        this.updatePlaying(dt);
      }
    } else if (this.phase === 'jumpscare') {
      this.updateJumpscare(dt);
    }

    this.skyDome?.position.copy(this.camera.position);
    this.renderScene();
  }

  private getCachedLocation(dt: number): LocationContext {
    this.locationCacheTimer -= dt;
    if (!this.cachedLocation || this.locationCacheTimer <= 0) {
      this.locationCacheTimer = 0.25;
      this.cachedLocation = this.mapData.getLocationContext(this.player.x, this.player.z);
    }
    return this.cachedLocation;
  }

  private handleFlashStrobe(): void {
    if (this.mode === 'online') {
      if (this.onlineLocalRole !== 'survivor' || this.phase !== 'playing') return;
      this.sound.playFlashStrobe();
      this.ui.triggerScreenFlash();
      this.player.triggerCameraShake(0.028, 0.18);
      if (this.onlineSession.getSnapshot().isHost) {
        this.executeOnlineFlashStrobe(this.player.x, this.player.y, this.player.z, this.player.yaw, true);
      } else {
        this.onlineSession.send({ t: 'skill_req', kind: 'flash' });
      }
      return;
    }

    this.sound.playFlashStrobe();
    this.ui.triggerScreenFlash();
    this.player.triggerCameraShake(0.028, 0.18);

    const fwdX = -Math.sin(this.player.yaw);
    const fwdZ = -Math.cos(this.player.yaw);
    let hitCount = 0;

    for (const c of this.chasers) {
      const dx = c.ai.x - this.player.x;
      const dz = c.ai.z - this.player.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 19 || dist < 0.1) continue;
      const dot = (dx * fwdX + dz * fwdZ) / dist;
      if (dot < 0.3) continue;
      const hasLos = this.collision.hasLineOfSight(
        this.player.x,
        this.player.y + 1.5,
        this.player.z,
        c.ai.x,
        c.ai.y + 2.1,
        c.ai.z
      );
      if (hasLos) {
        c.ai.applyStun(2.6);
        hitCount++;
      }
    }

    if (hitCount > 0) {
      this.flashHits += hitCount;
      this.sound.playChaserStunned();
      this.ui.showChaseToast('閃光ヒット！鬼がひるんだ！今のうちに距離を取れ！', 'flash', 2.6);
    } else {
      this.ui.showChaseToast('閃光を発動！（鬼に届かなかった）', 'flash', 1.4);
    }
  }

  private handleOniTeleport(): void {
    if (this.phase !== 'playing') return;
    if (this.mode === 'online') {
      if (this.onlineLocalRole !== 'oni') return;
      if (this.oniTeleportCooldown > 0) {
        this.ui.showChaseToast(`空間跳躍準備中（あと${Math.ceil(this.oniTeleportCooldown)}秒）`, 'flash', 1.3);
        return;
      }
      if (this.onlineSession.getSnapshot().isHost) {
        this.executeOnlineTeleport(true);
      } else {
        this.onlineSession.send({ t: 'skill_req', kind: 'oni_teleport' });
      }
      return;
    }
    if (this.mode !== 'oni') return;
    if (this.oniTeleportCooldown > 0) {
      this.ui.showChaseToast(`空間跳躍準備中（あと${Math.ceil(this.oniTeleportCooldown)}秒）`, 'flash', 1.3);
      return;
    }
    const active = this.survivors.filter((s) => s.ai.isActive());
    if (active.length === 0) return;

    // 隠密中でない逃走者を優先し、その中で駅へ最も近い対象を選ぶ
    const nonHidden = active.filter((s) => !s.ai.isHidden());
    const targetPool = nonHidden.length > 0 ? nonHidden : active;
    const goal = this.stationCtrl.goalPosition;
    targetPool.sort(
      (a, b) =>
        Math.hypot(a.ai.x - goal.x, a.ai.z - goal.z) - Math.hypot(b.ai.x - goal.x, b.ai.z - goal.z)
    );
    const target = targetPool[0].ai;
    const targetFwdX = Math.sin(target.yaw);
    const targetFwdZ = Math.cos(target.yaw);

    let bestNode = this.navGraph.nodes[this.navGraph.findNearestNode(target.x, target.z)];
    let bestScore = -Infinity;
    for (const n of this.navGraph.nodes) {
      const d = Math.hypot(n.x - target.x, n.z - target.z);
      if (d < 55 || d > 80) continue;
      if (Math.hypot(n.x - goal.x, n.z - goal.z) < 24) continue;
      const dx = (n.x - target.x) / (d || 1);
      const dz = (n.z - target.z) / (d || 1);
      const inFrontDot = dx * targetFwdX + dz * targetFwdZ;
      const distScore = 1 - Math.abs(d - 66) / 30;
      const blindSpotScore = inFrontDot < 0.25 ? 1.5 : 0.2;
      const score = distScore + blindSpotScore;
      if (score > bestScore) {
        bestScore = score;
        bestNode = n;
      }
    }

    const facingYaw = Math.atan2(-(target.x - bestNode.x), -(target.z - bestNode.z));
    this.player.teleportTo(bestNode.x, bestNode.z, facingYaw);
    this.player.applyWarpLock(1.5);
    this.prevPlayerX = bestNode.x;
    this.prevPlayerZ = bestNode.z;
    this.oniTeleportCooldown = Math.max(29, 35 - (this.oniLevel - 1) * 1.2);

    for (const s of active) {
      if (Math.hypot(s.ai.x - bestNode.x, s.ai.z - bestNode.z) < 95) {
        s.ai.notifyWarpAlert(bestNode.x, bestNode.z);
      }
    }

    this.sound.playOniTeleport();
    this.ui.triggerScreenFlash();
    this.ui.showChaseToast('空間跳躍！1.5秒後に移動可能（付近の逃走者が気配に気づいた！）', 'flash', 2.4);
  }

  private handleOniSensePulse(): void {
    if (this.phase !== 'playing') return;
    if (this.mode === 'online') {
      if (this.onlineLocalRole !== 'oni') return;
      if (this.oniPulseCooldown > 0) {
        this.ui.showChaseToast(`気配パルス準備中（あと${Math.ceil(this.oniPulseCooldown)}秒）`, 'flash', 1.3);
        return;
      }
      if (this.onlineSession.getSnapshot().isHost) {
        this.executeOnlinePulse(true);
      } else {
        this.onlineSession.send({ t: 'skill_req', kind: 'oni_pulse' });
      }
      return;
    }
    if (this.mode !== 'oni') return;
    if (this.oniPulseCooldown > 0) {
      this.ui.showChaseToast(`気配パルス準備中（あと${Math.ceil(this.oniPulseCooldown)}秒）`, 'flash', 1.3);
      return;
    }
    this.oniPulseCooldown = Math.max(7.5, 10 - (this.oniLevel - 1) * 0.5);
    this.oniPulseActiveTimer = Math.min(8.5, 6.0 + (this.oniLevel - 1) * 0.5);
    this.sound.playOniPulse();
    this.ui.showChaseToast('気配パルス発動！（物陰の完全隠密は反応しない）', 'danger', 2.4);
  }

  private handleOniBeam(): void {
    if (this.phase !== 'playing') return;
    if (this.mode === 'online') {
      if (this.onlineLocalRole !== 'oni') return;
      if (this.oniLevel < 2) {
        this.ui.showChaseToast('呪縛ビームは 感染Lv.2（1人捕獲）で解放されます', 'flash', 2.0);
        return;
      }
      if (this.oniBeamCooldown > 0) {
        this.ui.showChaseToast(`ビーム再充填中（あと${Math.ceil(this.oniBeamCooldown)}秒）`, 'flash', 1.3);
        return;
      }
      const ox = this.player.x;
      const oy = this.player.y + 1.85;
      const oz = this.player.z;
      const dirX = -Math.sin(this.player.yaw) * Math.cos(this.player.pitch);
      const dirY = Math.sin(this.player.pitch);
      const dirZ = -Math.cos(this.player.yaw) * Math.cos(this.player.pitch);
      if (this.onlineSession.getSnapshot().isHost) {
        this.executeOnlineBeam(ox, oy, oz, dirX, dirY, dirZ, true);
      } else {
        this.onlineSession.send({
          t: 'skill_req',
          kind: 'oni_beam',
          ox: round2(ox),
          oy: round2(oy),
          oz: round2(oz),
          dx: round2(dirX),
          dy: round2(dirY),
          dz: round2(dirZ),
        });
      }
      return;
    }
    if (this.mode !== 'oni') return;
    if (this.oniLevel < 2) {
      this.ui.showChaseToast('呪縛ビームは 感染Lv.2（1人捕獲）で解放されます', 'flash', 2.0);
      return;
    }
    if (this.oniBeamCooldown > 0) {
      this.ui.showChaseToast(`ビーム再充填中（あと${Math.ceil(this.oniBeamCooldown)}秒）`, 'flash', 1.3);
      return;
    }

    const awakened = this.oniLevel >= 4;
    const beamRange = awakened ? 60 : 46;
    const ox = this.player.x;
    const oy = this.player.y + 1.85;
    const oz = this.player.z;
    const dirX = -Math.sin(this.player.yaw) * Math.cos(this.player.pitch);
    const dirY = Math.sin(this.player.pitch);
    const dirZ = -Math.cos(this.player.yaw) * Math.cos(this.player.pitch);
    const wallDist = this.collision.raycastDistance(ox, oy, oz, dirX, dirY, dirZ, beamRange);

    let hitEntry: { ai: SurvivorAI; mesh: SurvivorMesh; stepAccum: number } | null = null;
    let hitProj = wallDist;
    for (const entry of this.survivors) {
      if (!entry.ai.isActive()) continue;
      const vx = entry.ai.x - ox;
      const vy = entry.ai.y + 1.15 - oy;
      const vz = entry.ai.z - oz;
      const proj = vx * dirX + vy * dirY + vz * dirZ;
      if (proj <= 0.5 || proj > wallDist + 0.6) continue;
      const px = vx - dirX * proj;
      const py = vy - dirY * proj;
      const pz = vz - dirZ * proj;
      const perp = Math.hypot(px, py, pz);
      if (perp < 1.35 && proj < hitProj) {
        hitProj = proj;
        hitEntry = entry;
      }
    }

    const endPos = new THREE.Vector3(ox + dirX * hitProj, oy + dirY * hitProj, oz + dirZ * hitProj);
    this.oniBeamEffect?.fire(new THREE.Vector3(ox, oy, oz), endPos, awakened);
    this.sound.playOniBeam(awakened);
    this.oniBeamCooldown = awakened ? 12 : 14;

    if (!hitEntry) {
      this.ui.showChaseToast(awakened ? '覚醒ビーム発射！（外れた）' : '呪縛ビーム発射！（外れた）', 'flash', 1.5);
      return;
    }

    if (awakened) {
      this.infectSurvivorEntry(hitEntry, '覚醒ビーム直撃！！逃走者を即座に感染させた！');
    } else {
      hitEntry.ai.applySnare(3.5);
      this.ui.showChaseToast('呪縛ビーム命中！3.5秒間 足止め＆隠れ解除！', 'danger', 2.4);
    }
  }

  private handleOniOrderCycle(): void {
    if (this.phase !== 'playing') return;
    if (this.mode === 'online') {
      if (this.onlineLocalRole !== 'oni') return;
      if (this.onlineSession.getSnapshot().isHost) {
        this.executeOnlineOrderCycle(true);
      } else {
        this.onlineSession.send({ t: 'skill_req', kind: 'oni_order' });
      }
      return;
    }
    if (this.mode !== 'oni') return;
    this.oniOrder =
      this.oniOrder === 'hunt' ? 'defend_station' : this.oniOrder === 'defend_station' ? 'regroup' : 'hunt';
    this.allyOrderTimer = 0;

    if (this.oniOrder === 'defend_station') {
      const goal = this.stationCtrl.goalPosition;
      for (const c of this.chasers) {
        if (c.ai.state !== 'CHASE' && c.ai.state !== 'BREACH_HIDE') {
          c.ai.steerPatrolToZone(goal.x, goal.z, 12, 42);
        }
      }
      this.ui.showChaseToast('仲間鬼へ指示：澄川駅周辺を封鎖せよ！', 'flash', 2.2);
    } else if (this.oniOrder === 'regroup') {
      for (const c of this.chasers) {
        if (c.ai.state !== 'CHASE' && c.ai.state !== 'BREACH_HIDE') {
          c.ai.steerPatrolToZone(this.player.x, this.player.z, 8, 28);
        }
      }
      this.ui.showChaseToast('仲間鬼へ指示：自分周辺へ集結せよ！', 'flash', 2.2);
    } else {
      this.ui.showChaseToast('仲間鬼へ指示：自由包囲（索敵＆追跡）！', 'safe', 2.0);
    }
  }

  private infectSurvivorEntry(
    entry: { ai: SurvivorAI; mesh: SurvivorMesh; stepAccum: number },
    toastMsg: string
  ): void {
    const s = entry.ai;
    s.markInfected();
    this.infectedCount++;
    this.scene.remove(entry.mesh.group);
    this.eventMarkers.push({ x: s.x, z: s.z, kind: 'infect' });

    const canSpawnAlly = this.mode !== 'online' || this.chasers.length < MAX_ONLINE_ALLY_CHASERS;
    if (canSpawnAlly) {
      const skinPbr = this.textures.getChaserSkinPBR();
      const oniCfg = {
        ...DIFFICULTY_CONFIG.hard,
        chaserWalkSpeed: 3.9,
        chaserChaseSpeed: 6.35,
        visionRange: 30,
        hearingRunRange: 32,
      };
      const ai = new ChaserAI(s.x, s.z, this.mapData, this.navGraph, this.collision, oniCfg, this.mode === 'online');
      const mesh = new ChaserMesh(skinPbr, this.chaserGltfAsset);
      this.scene.add(mesh.group);
      this.chasers.push({ id: this.nextChaserId++, ai, mesh, stepAccum: 0, targetingHuman: false, stickyHuman: false });
      this.chaserTrails.push([{ x: s.x, z: s.z }]);
    }
    this.sound.playInfectionConvert();

    const prevLevel = this.oniLevel;
    this.oniLevel = 1 + this.infectedCount;
    if (this.mode !== 'online' || this.onlineLocalRole === 'oni') {
      this.player.setOniSpeedMultiplier(Math.min(1.13, 1 + (this.oniLevel - 1) * 0.032));
    }
    if (this.oniLevel > prevLevel) {
      this.sound.playOniLevelUp();
      if (this.oniLevel === 2) {
        const msg =
          this.mode === 'online'
            ? '感染Lv.2 到達！鬼の [F] 呪縛ビーム解放！'
            : '感染Lv.2 到達！[F] 呪縛ビーム解放！';
        if (this.mode !== 'online' || this.onlineLocalRole === 'oni') {
          this.ui.showChaseToast(msg, 'danger', 2.9);
        }
        if (this.mode === 'online' && this.onlineLocalRole === 'survivor') {
          this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'danger', msg });
        }
        return;
      }
      if (this.oniLevel === 4) {
        const msg =
          this.mode === 'online'
            ? '感染Lv.4 覚醒！[F] ビーム強化（AI即感染／人間4秒拘束）！'
            : '感染Lv.4 覚醒！[F] ビームが直撃即感染に進化！';
        if (this.mode !== 'online' || this.onlineLocalRole === 'oni') {
          this.ui.showChaseToast(msg, 'danger', 3.1);
        }
        if (this.mode === 'online' && this.onlineLocalRole === 'survivor') {
          this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'danger', msg });
        }
        return;
      }
    }
    const actualToastMsg =
      this.mode === 'online' && !canSpawnAlly
        ? `仲間鬼は上限(${MAX_ONLINE_ALLY_CHASERS}体)！捕獲で鬼Lv.${this.oniLevel}へ強化！`
        : toastMsg;
    if (this.mode !== 'online' || this.onlineLocalRole === 'oni') {
      this.ui.showChaseToast(actualToastMsg, 'safe', 2.6);
    }
    if (this.mode === 'online' && this.onlineLocalRole === 'survivor') {
      this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'safe', msg: actualToastMsg });
    }
  }

  private updatePlaying(dt: number): void {
    this.elapsedSec += dt;
    const cfg = DIFFICULTY_CONFIG[this.difficulty];
    if (this.oniTeleportCooldown > 0) this.oniTeleportCooldown = Math.max(0, this.oniTeleportCooldown - dt);
    if (this.oniPulseCooldown > 0) this.oniPulseCooldown = Math.max(0, this.oniPulseCooldown - dt);
    if (this.oniPulseActiveTimer > 0) this.oniPulseActiveTimer = Math.max(0, this.oniPulseActiveTimer - dt);
    if (this.oniBeamCooldown > 0) this.oniBeamCooldown = Math.max(0, this.oniBeamCooldown - dt);
    if (this.stationWarnCooldown > 0) this.stationWarnCooldown = Math.max(0, this.stationWarnCooldown - dt);

    let nearestDist = Infinity;
    let nearestChaser: ChaserAI | null = null;
    let anyChasing = false;
    let anyMoving = false;
    let anySeeing = false;
    let anyStunned = false;

    if (this.mode === 'escape') {
      for (const c of this.chasers) {
        const d = Math.hypot(c.ai.x - this.player.x, c.ai.z - this.player.z);
        if (d < nearestDist) {
          nearestDist = d;
          nearestChaser = c.ai;
        }
        if (c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE') anyChasing = true;
        if (c.ai.speed > 0.3) anyMoving = true;
        if (c.ai.hasDirectSight) anySeeing = true;
        if (c.ai.stunTimer > 0) anyStunned = true;
      }
    }

    this.player.update(dt, nearestDist, cfg.flickerOnNear);
    const stepDelta = Math.hypot(this.player.x - this.prevPlayerX, this.player.z - this.prevPlayerZ);
    this.distanceMeters += stepDelta;
    this.prevPlayerX = this.player.x;
    this.prevPlayerZ = this.player.z;

    if (!this.player.hidingSpot && !this.player.isCrouching && stepDelta > 0.001) {
      this.playerStepAccum += stepDelta;
      if (this.playerStepAccum >= 0.72) {
        this.playerStepAccum = 0;
        const moveYaw = this.player.yaw + Math.PI;
        const stepSurf = this.mapData.isPointOnCarriageway(this.player.x, this.player.z, 0) ? 0.145 : 0.275;
        this.footprints?.addStep(
          this.player.x,
          this.player.y,
          this.player.z,
          moveYaw,
          this.mode === 'escape',
          this.mode === 'oni' ? 1.3 : 1.0,
          stepSurf
        );
      }
    }

    this.npcBreathTimer += dt;
    const emitNpcBreath = this.npcBreathTimer >= 0.72;
    if (emitNpcBreath) {
      this.npcBreathTimer = 0;
      if (!this.player.hidingSpot && this.player.viewMode === 'tps') {
        this.breaths?.spawn(
          this.player.x,
          this.player.y + (this.mode === 'oni' ? 2.15 : this.player.isCrouching ? 1.0 : 1.54),
          this.player.z,
          -Math.sin(this.player.yaw),
          -Math.cos(this.player.yaw)
        );
      }
    }

    if (this.mode === 'escape') {
      this.sound.updateBreathPant(dt, this.player.stamina, this.player.isSprinting);

      const snap = this.getPlayerSnapshot();
      for (const c of this.chasers) {
        const prevX = c.ai.x;
        const prevZ = c.ai.z;
        c.ai.update(dt, snap);
        c.stepAccum += Math.hypot(c.ai.x - prevX, c.ai.z - prevZ);
        if (c.stepAccum >= 0.92) {
          c.stepAccum = 0;
          this.footprints?.addStep(c.ai.x, c.ai.y, c.ai.z, c.ai.yaw, false, 1.35);
        }
        if (emitNpcBreath && Math.hypot(c.ai.x - this.player.x, c.ai.z - this.player.z) < 42) {
          this.breaths?.spawn(c.ai.x, c.ai.y + 2.18, c.ai.z, Math.sin(c.ai.yaw), Math.cos(c.ai.yaw));
        }
        if (c.ai.justSpotted) {
          this.encounters++;
          this.player.triggerAdrenaline(2.0);
          this.player.triggerCameraShake(0.035, 0.2);
          this.sound.playEncounterStinger();
        }
        if (c.ai.justLostSight) {
          this.sightBreaks++;
          this.sound.playSightBreakCue();
        }
        c.mesh.update(
          dt,
          c.ai.x,
          c.ai.y,
          c.ai.z,
          c.ai.yaw,
          c.ai.speed,
          c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE',
          this.player.x,
          this.player.z,
          c.ai.stunTimer > 0,
          c.ai.alertPauseTimer > 0
        );

        if (c.ai.caughtTriggered) {
          this.triggerJumpscare(c.ai);
          return;
        }
      }

      if (!anyChasing && nearestDist > 75) {
        this.directorCalmTimer += dt;
        if (this.directorCalmTimer > 25 && this.chasers.length > 0) {
          this.directorCalmTimer = 0;
          this.chasers[0].ai.steerPatrolNearPlayer(this.player.x, this.player.z);
        }
      } else {
        this.directorCalmTimer = 0;
      }
    } else {
      // 鬼モード（増え鬼ハンター）更新
      this.updateOniModeEntities(dt, emitNpcBreath);
    }

    this.footprints?.update(dt, this.mode === 'oni', this.oniPulseActiveTimer > 0);
    this.breaths?.update(dt, this.camera.position.x, this.camera.position.y, this.camera.position.z);
    this.oniBeamEffect?.update(dt);

    this.trailSampleTimer += dt;
    if (this.trailSampleTimer >= 0.8) {
      this.trailSampleTimer = 0;
      this.playerTrail.push({ x: this.player.x, z: this.player.z });
      this.chasers.forEach((c, idx) => {
        this.chaserTrails[idx]?.push({ x: c.ai.x, z: c.ai.z });
      });
      this.survivors.forEach((s, idx) => {
        if (s.ai.isActive()) {
          this.survivorTrails[idx]?.push({ x: s.ai.x, z: s.ai.z });
        }
      });
    }

    this.propsCtrl.updateLights(this.player.x, this.player.y, this.player.z);
    this.propsCtrl.updateAnimatedProps(this.elapsedSec);
    this.landmarkCtrl.updateSwings(
      this.elapsedSec,
      dt,
      this.player.x,
      this.player.z,
      this.player.yaw,
      (vol, pan) => this.sound.playSwingCreak(vol, pan)
    );
    this.horrorCtrl.update(
      dt,
      this.elapsedSec,
      this.player.x,
      this.player.y,
      this.player.z,
      this.player.yaw,
      this.mode === 'escape' && this.player.flashlightOn,
      (pan) => this.sound.playEerieVanishCue(pan)
    );
    this.stationCtrl.update(dt, (lvl) => this.sound.playTrainRumble(lvl * 0.6));
    this.snow?.update(
      dt,
      this.player.x,
      this.player.y,
      this.player.z,
      this.difficulty === 'nightmare' ? 2.1 : 1.0
    );

    // 歩行者用音響信号「カッコー」3D音
    this.cuckooTimer -= dt;
    if (this.cuckooTimer <= 0) {
      this.cuckooTimer = 2.4;
      const sig = this.propsCtrl.getNearestCrossingSignal(this.player.x, this.player.z);
      if (sig) {
        const dx = sig.x - this.player.x;
        const dz = sig.z - this.player.z;
        const d = Math.hypot(dx, dz) || 1;
        const rx = Math.cos(this.player.yaw);
        const rz = -Math.sin(this.player.yaw);
        const vol = Math.max(0, 1 - d / 44);
        const pan = (dx * rx + dz * rz) / d;
        this.sound.playPedestrianCuckoo(vol, pan);
      }
    }

    if (this.mode === 'escape') {
      const terror = nearestDist < 34 ? Math.max(0, 1 - nearestDist / 34) : 0;
      this.horrorPass.uniforms.uVignette.value = 0.34 + terror * 0.22;

      let pan = 0;
      if (nearestChaser) {
        const rightX = Math.cos(this.player.yaw);
        const rightZ = -Math.sin(this.player.yaw);
        const dx = nearestChaser.x - this.player.x;
        const dz = nearestChaser.z - this.player.z;
        const d = Math.hypot(dx, dz) || 1;
        pan = (dx * rightX + dz * rightZ) / d;
      }
      this.sound.updateProximity(dt, anyChasing, nearestDist, pan, anyMoving);
    } else {
      this.horrorPass.uniforms.uVignette.value = 0.24;
      this.sound.updateProximity(dt, false, 999, 0, false);
    }

    const nearbyHide = this.mode === 'escape' && !this.player.hidingSpot ? this.player.getNearestHidingSpot(3.6) : null;
    const location = this.getCachedLocation(dt);
    const activeSurvivors = this.survivors.filter((s) => s.ai.isActive());
    let nearestStationDist = 999;
    if (this.mode === 'oni') {
      const g = this.stationCtrl.goalPosition;
      for (const s of activeSurvivors) {
        const dg = Math.hypot(s.ai.x - g.x, s.ai.z - g.z);
        if (dg < nearestStationDist) nearestStationDist = dg;
      }
    }
    const oniHud: OniHudState | undefined =
      this.mode === 'oni'
        ? {
            survivorsRemaining: activeSurvivors.length,
            allyCount: this.chasers.length,
            escapedCount: this.escapedCount,
            totalSurvivors: this.activeSurvivorCount,
            teleportCooldown: this.oniTeleportCooldown,
            pulseCooldown: this.oniPulseCooldown,
            pulseActiveTimer: this.oniPulseActiveTimer,
            stunTimer: this.player.oniStunTimer,
            oniLevel: this.oniLevel,
            oniOrder: this.oniOrder,
            beamUnlocked: this.oniLevel >= 2,
            beamAwakened: this.oniLevel >= 4,
            beamCooldown: this.oniBeamCooldown,
            warpLockTimer: this.player.warpLockTimer,
            nearestStationSurvivorDist: nearestStationDist,
            survivorPositions: activeSurvivors
              .filter((s) => !s.ai.isHidden())
              .map((s) => ({ x: s.ai.x, z: s.ai.z })),
            allyPositions: this.chasers.map((c) => ({ x: c.ai.x, z: c.ai.z })),
          }
        : undefined;

    this.checkSkillReadyAudio();
    this.ui.updateHud(
      dt,
      this.player.x,
      this.player.z,
      this.player.yaw,
      location,
      this.player.stamina,
      this.player.viewMode,
      this.player.flashlightOn,
      this.player.isCrouching,
      this.player.hidingSpot ? this.player.hidingSpot.label : null,
      nearbyHide ? nearbyHide.label : null,
      nearestDist,
      anyChasing,
      this.player.flashCooldown,
      this.player.adrenalineTimer > 0,
      anySeeing,
      anyStunned,
      oniHud,
      undefined,
      { isExhausted: this.player.isExhausted }
    );

    if (this.mode === 'escape') {
      const goal = this.stationCtrl.goalPosition;
      const distToGoal = Math.hypot(this.player.x - goal.x, this.player.z - goal.z);
      if (distToGoal <= this.stationCtrl.goalRadius && !this.player.hidingSpot) {
        this.finishGame('escaped');
      }
    } else if (this.infectedCount + this.escapedCount >= this.activeSurvivorCount) {
      const won = this.infectedCount * 2 >= this.activeSurvivorCount;
      this.finishGame(won ? 'oni_win' : 'oni_lose');
    }
  }

  private updateOniModeEntities(dt: number, emitNpcBreath: boolean): void {
    const goal = this.stationCtrl.goalPosition;
    const goalRadius = this.stationCtrl.goalRadius;
    const onis = [
      { x: this.player.x, y: this.player.y, z: this.player.z },
      ...this.chasers.map((c) => ({ x: c.ai.x, y: c.ai.y, z: c.ai.z })),
    ];

    // 1. 逃走者AIの更新と捕獲・駅到達判定
    const distSorted = this.survivors
      .filter((s) => s.ai.isActive())
      .map((s) => ({
        s,
        d: Math.hypot(s.ai.x - this.player.x, s.ai.z - this.player.z),
      }))
      .sort((a, b) => a.d - b.d);

    // 固定2灯のプールを最寄りのライトON逃走者に割り当て（PointLight増減によるシェーダー再コンパイルを防止）
    for (let i = 0; i < this.survivorLightPool.length; i++) {
      const light = this.survivorLightPool[i];
      const item = distSorted[i];
      if (item && item.s.ai.flashlightOn && item.d < 48) {
        light.intensity = 6.5;
        light.position.set(item.s.ai.x, item.s.ai.y + 1.48, item.s.ai.z);
      } else {
        light.intensity = 0;
      }
    }

    for (const entry of this.survivors) {
      const s = entry.ai;
      if (!s.isActive()) continue;
      const prevX = s.x;
      const prevZ = s.z;
      s.update(dt, onis, goal, goalRadius);

      entry.stepAccum += Math.hypot(s.x - prevX, s.z - prevZ);
      if (entry.stepAccum >= 0.75) {
        entry.stepAccum = 0;
        const surf = this.mapData.isPointOnCarriageway(s.x, s.z, 0) ? 0.145 : 0.275;
        this.footprints?.addStep(s.x, s.y, s.z, s.yaw, true, 1.0, surf);
      }
      if (emitNpcBreath && Math.hypot(s.x - this.player.x, s.z - this.player.z) < 42) {
        this.breaths?.spawn(s.x, s.y + 1.54, s.z, Math.sin(s.yaw), Math.cos(s.yaw));
      }

      if (s.justFlashedOni) {
        this.sound.playFlashStrobe();
        const pd = Math.hypot(s.x - this.player.x, s.z - this.player.z);
        if (pd < 12) {
          this.player.applyStun(1.8);
          this.ui.triggerScreenFlash();
          this.ui.showChaseToast('逃走者が閃光で反撃してきた！', 'flash', 2.0);
        }
        for (const c of this.chasers) {
          if (Math.hypot(c.ai.x - s.x, c.ai.z - s.z) < 14) {
            c.ai.applyStun(2.2);
          }
        }
      }

      if (s.state === 'ESCAPED') {
        this.escapedCount++;
        this.scene.remove(entry.mesh.group);
        this.eventMarkers.push({ x: goal.x, z: goal.z, kind: 'escape' });
        const remain = this.activeSurvivorCount - this.infectedCount - this.escapedCount;
        this.ui.showChaseToast(`逃走者が澄川駅へ逃げ込んだ！（残り ${remain}人）`, 'danger', 2.4);
        continue;
      }

      const dGoal = Math.hypot(s.x - goal.x, s.z - goal.z);
      if (dGoal < 72 && this.stationWarnCooldown <= 0) {
        this.stationWarnCooldown = 14;
        this.ui.showChaseToast('警告：逃走者が澄川駅（約70m圏内）に接近中！', 'danger', 2.4);
      }

      // 隠密中の逃走者は 3.0m 以内で引きずり出して強制感染
      const playerCatchDist = s.isHidden() ? 3.0 : 2.15;
      const caughtByPlayer = Math.hypot(s.x - this.player.x, s.z - this.player.z) < playerCatchDist;
      const caughtByAlly = this.chasers.some((c) => Math.hypot(s.x - c.ai.x, s.z - c.ai.z) < (s.isHidden() ? 2.4 : 1.9));
      if (caughtByPlayer || caughtByAlly) {
        const remain = this.activeSurvivorCount - (this.infectedCount + 1) - this.escapedCount;
        const msg = s.isHidden() && caughtByPlayer
          ? `物陰から引きずり出して感染させた！（残り ${remain}人）`
          : caughtByPlayer
            ? `捕獲成功！仲間鬼が増えた！（残り逃走 ${remain}人）`
            : `仲間鬼が1人捕獲して感染させた！（残り ${remain}人）`;
        this.infectSurvivorEntry(entry, msg);
        continue;
      }

      entry.mesh.update(
        dt,
        s.x,
        s.y,
        s.z,
        s.yaw,
        s.speed,
        s.state === 'HIDE',
        s.flashlightOn,
        this.oniPulseActiveTimer > 0 && !s.isHidden(),
        s.snareTimer > 0
      );
    }

    // 2. 増えた仲間AI鬼が最も近い生存逃走者を追跡（非追跡時は指示ゾーンへ巡回）
    const activeSurvivors = this.survivors.filter((e) => e.ai.isActive());
    if (activeSurvivors.length === 0) return;

    this.allyOrderTimer -= dt;
    const applyOrderSteering = this.allyOrderTimer <= 0;
    if (applyOrderSteering) {
      this.allyOrderTimer = 2.6;
    }

    for (const c of this.chasers) {
      let bestTarget = activeSurvivors[0].ai;
      let bestD = Infinity;
      for (const e of activeSurvivors) {
        const d = Math.hypot(e.ai.x - c.ai.x, e.ai.z - c.ai.z);
        if (d < bestD) {
          bestD = d;
          bestTarget = e.ai;
        }
      }

      if (applyOrderSteering && c.ai.state !== 'CHASE' && c.ai.state !== 'BREACH_HIDE') {
        if (this.oniOrder === 'defend_station') {
          c.ai.steerPatrolToZone(goal.x, goal.z, 12, 42);
        } else if (this.oniOrder === 'regroup') {
          c.ai.steerPatrolToZone(this.player.x, this.player.z, 8, 28);
        }
      }
      const prevX = c.ai.x;
      const prevZ = c.ai.z;
      c.ai.update(dt, bestTarget.toPerceptionSnapshot());
      c.ai.caughtTriggered = false;
      c.stepAccum += Math.hypot(c.ai.x - prevX, c.ai.z - prevZ);
      if (c.stepAccum >= 0.92) {
        c.stepAccum = 0;
        this.footprints?.addStep(c.ai.x, c.ai.y, c.ai.z, c.ai.yaw, false, 1.35);
      }
      if (emitNpcBreath && Math.hypot(c.ai.x - this.player.x, c.ai.z - this.player.z) < 42) {
        this.breaths?.spawn(c.ai.x, c.ai.y + 2.18, c.ai.z, Math.sin(c.ai.yaw), Math.cos(c.ai.yaw));
      }
      c.mesh.update(
        dt,
        c.ai.x,
        c.ai.y,
        c.ai.z,
        c.ai.yaw,
        c.ai.speed,
        c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE',
        bestTarget.x,
        bestTarget.z,
        c.ai.stunTimer > 0,
        c.ai.alertPauseTimer > 0
      );
    }
  }

  private triggerJumpscare(chaser: ChaserAI): void {
    this.phase = 'jumpscare';
    this.jumpscareTimer = 0.85;
    this.jumpscareTarget = chaser;
    this.sound.playJumpscare();
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  private enterOnlineTauntPhase(payload: {
    winner: 'oni' | 'survivor';
    reason: OnlineWinReason;
    elapsedSec: number;
    infectedCount: number;
    escapedCount: number;
    nearMissCount: number;
    hostWins: number;
    guestWins: number;
    minHumanDist?: number;
    hostStreak?: number;
    guestStreak?: number;
    seriesWinner?: 'host' | 'guest' | null;
    hostTrail: TrailPoint[];
    guestTrail: TrailPoint[];
    chaserTrails: TrailPoint[][];
    survivorTrails: TrailPoint[][];
    eventMarkers: GameEventMarker[];
  }): void {
    this.pendingOnlineResult = payload;
    this.phase = 'jumpscare';
    this.jumpscareTimer = 2.5;
    this.onlineNetSyncAccum = 0;

    if (this.onlineLocalRole === 'oni') {
      this.player.setOniTauntMode(true);
      this.ui.setOniTauntUi(true);
      this.ui.showChaseToast('捕獲成功！2.5秒間あおりタイム！（移動・回転・屈伸OK）', 'flash', 2.5);
    } else {
      this.sound.playJumpscare();
      this.ui.showChaseToast('捕まった！鬼にあおられている…', 'danger', 2.5);
      if (document.pointerLockElement) document.exitPointerLock();
    }
  }

  private updateJumpscare(dt: number): void {
    this.jumpscareTimer -= dt;
    if (this.mode === 'online' && this.pendingOnlineResult) {
      const isHost = this.onlineSession.getSnapshot().isHost;
      if (this.onlineLocalRole === 'oni') {
        this.player.update(dt, 999, false);
        this.remoteInterp.update(dt, this.player.x, this.player.z, false, true, false, null, null, this.mapData, []);
        this.onlineNetSyncAccum += dt;
        if (this.onlineNetSyncAccum >= 0.05) {
          this.onlineNetSyncAccum = 0;
          if (isHost) {
            this.onlineSession.send({
              t: 'world_snap',
              el: round2(this.elapsedSec),
              rem: round2(Math.max(0, this.onlineConfig.timeLimitSec - this.elapsedSec)),
              host: this.buildLocalNetState(),
              survs: [],
              fullSurvs: 0,
              chasers: [],
              oniLv: this.oniLevel,
              oniOrd: this.oniOrder,
              pulseRem: 0,
              tpCd: round2(this.oniTeleportCooldown),
              pulseCd: round2(this.oniPulseCooldown),
              beamCd: round2(this.oniBeamCooldown),
              inf: this.infectedCount,
              esc: this.escapedCount,
              alive: this.onlineAliveCount,
              gStun: 0,
              gSnare: 0,
              gWarp: 0,
            });
          } else {
            this.onlineSession.send({ t: 'guest_state', p: this.buildLocalNetState() });
          }
        }
      } else {
        this.sound.updateProximity(dt, false, 999, 0, false);
        this.remoteInterp.update(dt, this.player.x, this.player.z, false, false, false, null, null, this.mapData, []);
        const rp = this.remoteInterp.getRemotePosition();
        const fx = Math.sin(rp.yaw);
        const fz = Math.cos(rp.yaw);
        const hitDist = this.collision.raycastDistance(rp.x, rp.y + 1.65, rp.z, fx, 0, fz, 2.8);
        const safeDist = Math.max(0.95, hitDist - 0.3);
        const estCamX = rp.x + fx * safeDist;
        const estCamZ = rp.z + fz * safeDist;
        const camSpec = computeOniFrontTauntCamera({
          oniX: rp.x,
          oniY: rp.y,
          oniZ: rp.z,
          oniModelYaw: rp.yaw,
          desiredDist: 2.8,
          safeDist,
          groundAtCam: this.mapData.getElevation(estCamX, estCamZ),
        });
        this.camera.position.set(camSpec.camX, camSpec.camY, camSpec.camZ);
        this.camera.lookAt(camSpec.lookX, camSpec.lookY, camSpec.lookZ);
      }

      const loc = this.getCachedLocation(dt);
      const isLocalOni = this.onlineLocalRole === 'oni';
      this.ui.updateHud(
        dt,
        this.player.x,
        this.player.z,
        this.player.yaw,
        loc,
        this.player.stamina,
        this.player.viewMode,
        this.player.flashlightOn,
        this.player.isCrouching,
        null,
        null,
        999,
        false,
        this.player.flashCooldown,
        false,
        false,
        false,
        isLocalOni ? this.buildOnlineOniHudState(isHost) : undefined,
        {
          rule: this.onlineConfig.rule,
          remainingSec:
            this.onlineConfig.rule === 'survival' ? Math.max(0, this.onlineConfig.timeLimitSec - this.elapsedSec) : 0,
          timeLimitSec: this.onlineConfig.timeLimitSec,
          localRole: this.onlineLocalRole,
          opponentName: this.onlineOpponentName,
          pingMs: this.onlineSession.getSnapshot().pingMs,
          snareTimer: 0,
          survivorsRemaining: this.onlineAliveCount,
        }
      );

      if (this.jumpscareTimer <= 0 && this.pendingOnlineResult) {
        const res = this.pendingOnlineResult;
        this.pendingOnlineResult = null;
        this.player.setOniTauntMode(false);
        this.ui.setOniTauntUi(false);
        this.presentOnlineResult(res);
      }
      return;
    }

    if (this.jumpscareTarget) {
      const c = this.jumpscareTarget;
      const fx = Math.sin(c.yaw);
      const fz = Math.cos(c.yaw);
      const shakeX = (Math.random() - 0.5) * 0.14;
      const shakeY = (Math.random() - 0.5) * 0.14;
      this.camera.position.set(c.x + fx * 1.15 + shakeX, c.y + 2.4 + shakeY, c.z + fz * 1.15);
      this.camera.lookAt(c.x, c.y + 2.44, c.z);
    }
    if (this.jumpscareTimer <= 0) {
      this.finishGame('caught');
    }
  }

  private finishGame(outcome: 'escaped' | 'caught' | 'oni_win' | 'oni_lose'): void {
    this.phase = 'result';
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    if (outcome === 'escaped' || outcome === 'oni_win') {
      this.sound.playStationClearChime();
    }
    this.sound.updateProximity(0.016, false, 999, 0, false);

    const isEscape = this.mode === 'escape';
    const isNewBest = isEscape
      ? recordGameOutcome(this.difficulty, this.elapsedSec, outcome === 'escaped' ? 'escaped' : 'caught')
      : recordOniOutcome(this.elapsedSec, outcome === 'oni_win');

    const rank = isEscape
      ? computeGameRank(
          outcome === 'escaped' ? 'escaped' : 'caught',
          this.elapsedSec,
          this.difficulty,
          this.activeChaserCount,
          this.encounters
        )
      : computeOniRank(this.infectedCount, this.activeSurvivorCount, this.elapsedSec);

    const newlyUnlocked = evaluateAndSaveAchievements({
      mode: this.mode,
      outcome,
      elapsedSec: this.elapsedSec,
      chaserCount: this.activeChaserCount,
      encounters: this.encounters,
      survivorCount: this.activeSurvivorCount,
      infectedCount: this.infectedCount,
    });

    this.ui.showResult(
      {
        mode: this.mode,
        outcome,
        elapsedSec: this.elapsedSec,
        difficulty: this.difficulty,
        chaserCount: this.activeChaserCount,
        startAddress: this.startAddress,
        encounters: this.encounters,
        hides: this.hides,
        flashHits: this.flashHits,
        sightBreaks: this.sightBreaks,
        distanceMeters: this.distanceMeters,
        rank,
        isNewBest,
        playerTrail: this.playerTrail,
        chaserTrails: this.chaserTrails,
        survivorTrails: this.mode === 'oni' ? this.survivorTrails : undefined,
        survivorCount: this.mode === 'oni' ? this.activeSurvivorCount : undefined,
        infectedCount: this.mode === 'oni' ? this.infectedCount : undefined,
        escapedCount: this.mode === 'oni' ? this.escapedCount : undefined,
        eventMarkers: this.eventMarkers,
        newlyUnlocked,
      },
      this.mapData
    );
  }

  // =========================================================================
  // オンライン対戦（1vs1 + 増え鬼AI）
  // =========================================================================

  private async handleOnlineCreateRoom(nickname: string): Promise<void> {
    this.phase = 'online_lobby';
    await this.onlineSession.createRoom(nickname, this.onlineConfig);
  }

  private async handleOnlineJoinRoom(roomCode: string, nickname: string): Promise<void> {
    this.phase = 'online_lobby';
    await this.onlineSession.joinRoom(roomCode, nickname);
  }

  private handleOnlineLeaveRoom(): void {
    this.onlineSession.leaveRoom();
    this.onlineMenuOpen = false;
    this.phase = 'title';
    this.clearSceneEntities();
    this.horrorCtrl?.setEnabled(true);
    this.ui.showTitle();
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  private handleOnlineReturnLobby(): void {
    const snap = this.onlineSession.getSnapshot();
    if (snap.isHost) {
      this.onlineSession.send({ t: 'return_lobby' });
      this.onlineSession.setPhase('lobby');
    }
    this.onlineMenuOpen = false;
    this.phase = 'online_lobby';
    this.clearSceneEntities();
    this.horrorCtrl?.setEnabled(true);
    this.ui.showOnlineLobby(this.onlineSession.getSnapshot());
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  private handleOnlineDisconnect(reason: string): void {
    this.onlineMenuOpen = false;
    this.clearSceneEntities();
    this.horrorCtrl?.setEnabled(true);
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    if (this.onlineSession.getSnapshot().isHost) {
      this.phase = 'online_lobby';
      this.ui.showOnlineLobby(this.onlineSession.getSnapshot());
    } else {
      this.phase = 'title';
      this.ui.showTitle();
    }
    this.ui.showOnlineDisconnect(reason);
  }

  private startOnlineMatchAsHost(swapRoles: boolean): void {
    const snap = this.onlineSession.getSnapshot();
    if (!snap.isHost || !snap.peerConnected) return;

    const cfg = { ...snap.config };
    this.onlineConfig = cfg;
    const { hostRole, guestRole } = resolveMatchRoles(cfg.roleAssignment, this.onlineHostRole, swapRoles);
    this.onlineHostRole = hostRole;
    this.onlineLocalRole = hostRole;
    this.onlineOpponentName = snap.remoteName || 'ゲスト';

    const goal = this.mapData.getGoalPosition();
    const stageRadius = getStageRadiusMeters(cfg.stageSize);
    const inStage = (n: { x: number; z: number }, margin = 18) =>
      stageRadius === null || Math.hypot(n.x - goal.x, n.z - goal.z) <= stageRadius - margin;

    const oniMinD = cfg.stageSize === 'compact' ? 70 : cfg.stageSize === 'medium' ? 90 : 120;
    const oniMaxD = cfg.stageSize === 'compact' ? 160 : cfg.stageSize === 'medium' ? 210 : 240;
    const oniPool = this.mapData.getSpawnCandidates(oniMinD, oniMaxD, cfg.area).filter((n) => inStage(n));
    const narrowOniPool = oniPool.filter((n) => {
      const dg = Math.hypot(n.x - goal.x, n.z - goal.z);
      return dg >= Math.max(60, oniMinD - 10) && dg <= oniMaxD + 20;
    });
    const fallbackOniPool =
      narrowOniPool.length > 0
        ? narrowOniPool
        : oniPool.length > 0
          ? oniPool
          : this.mapData.getSpawnCandidates(80, Math.min(260, stageRadius ?? 260), 'random').filter((n) => inStage(n));
    const finalOniPool = fallbackOniPool.length > 0 ? fallbackOniPool : this.mapData.getSpawnCandidates(80, 260, 'random');
    const oniNode = finalOniPool[Math.floor(Math.random() * finalOniPool.length)];
    const oniYaw = Math.atan2(-(goal.x - oniNode.x), -(goal.z - oniNode.z)) + Math.PI;
    const oniSpawn = { x: oniNode.x, z: oniNode.z, yaw: oniYaw };

    const survMinD = cfg.stageSize === 'compact' ? 140 : cfg.stageSize === 'medium' ? 220 : 340;
    const survMaxD = cfg.stageSize === 'compact' ? 280 : cfg.stageSize === 'medium' ? 470 : 840;
    const minOniGap = cfg.stageSize === 'compact' ? 110 : cfg.stageSize === 'medium' ? 135 : 150;
    const survPool = this.mapData.getSpawnCandidates(survMinD, survMaxD, cfg.area).filter((n) => {
      return inStage(n) && Math.hypot(n.x - oniNode.x, n.z - oniNode.z) >= minOniGap;
    });
    const fallbackSurvPool =
      survPool.length >= cfg.aiSurvivorCount + 1
        ? survPool
        : this.mapData.getSpawnCandidates(Math.min(120, survMinD), Math.min(survMaxD + 40, stageRadius ? stageRadius - 20 : 920), 'random').filter(
            (n) => inStage(n) && Math.hypot(n.x - oniNode.x, n.z - oniNode.z) >= Math.min(minOniGap, 95)
          );
    const baseSurvPool =
      fallbackSurvPool.length > 0 ? fallbackSurvPool : this.mapData.getSpawnCandidates(180, 920, 'random');

    const usedPositions: { x: number; z: number }[] = [];
    const spreadDist = cfg.stageSize === 'compact' ? 28 : cfg.aiSurvivorCount > 12 ? 32 : 75;
    const pickSpreadNode = () => {
      const spread = baseSurvPool.filter((n) => usedPositions.every((p) => Math.hypot(n.x - p.x, n.z - p.z) >= spreadDist));
      const pool = spread.length > 0 ? spread : baseSurvPool;
      const picked = pool[Math.floor(Math.random() * pool.length)];
      usedPositions.push({ x: picked.x, z: picked.z });
      return picked;
    };

    const humanSurvNode = pickSpreadNode();
    const nb = humanSurvNode.neighbors.length > 0 ? this.navGraph.nodes[humanSurvNode.neighbors[0]] : null;
    const humanSurvYaw = nb
      ? Math.atan2(-(nb.x - humanSurvNode.x), -(nb.z - humanSurvNode.z))
      : Math.random() * Math.PI * 2;
    const survSpawn = { x: humanSurvNode.x, z: humanSurvNode.z, yaw: humanSurvYaw };

    const hostSpawn = hostRole === 'oni' ? oniSpawn : survSpawn;
    const guestSpawn = guestRole === 'oni' ? oniSpawn : survSpawn;
    const survivorVariant = Math.floor(Math.random() * 8);
    const startAddrHost = this.mapData.getAddressLabel(hostSpawn.x, hostSpawn.z);
    const startAddrGuest = this.mapData.getAddressLabel(guestSpawn.x, guestSpawn.z);

    const initialWeather: 'normal' | 'blizzard' | 'blackout' =
      cfg.weather === 'blizzard' ? 'blizzard' : cfg.weather === 'blackout' ? 'blackout' : 'normal';

    const maskSpawns: MaskSpawnInfo[] = [];
    if (cfg.disguiseMaskEnabled) {
      const maskCount = cfg.stageSize === 'compact' ? 2 : cfg.stageSize === 'medium' ? 3 : 4;
      const maskPool = this.navGraph.nodes.filter((n) => {
        const dg = Math.hypot(n.x - goal.x, n.z - goal.z);
        return (
          inStage(n, 24) &&
          dg >= 45 &&
          Math.hypot(n.x - oniSpawn.x, n.z - oniSpawn.z) >= 40 &&
          Math.hypot(n.x - survSpawn.x, n.z - survSpawn.z) >= 40
        );
      });
      const pickedMasks: { x: number; z: number }[] = [];
      for (let i = 0; i < maskCount && maskPool.length > 0; i++) {
        const spaced = maskPool.filter((n) => pickedMasks.every((p) => Math.hypot(n.x - p.x, n.z - p.z) >= 90));
        const pool = spaced.length > 0 ? spaced : maskPool;
        const mn = pool[Math.floor(Math.random() * pool.length)];
        pickedMasks.push({ x: mn.x, z: mn.z });
        maskSpawns.push({ id: i + 1, x: round2(mn.x), z: round2(mn.z) });
      }
    }

    this.prepareOnlineMatchCommon(
      cfg,
      hostRole,
      survivorVariant,
      hostSpawn,
      guestSpawn,
      startAddrHost,
      stageRadius,
      initialWeather,
      maskSpawns
    );

    // ホストのみ AI 逃走者を生成（最大30人対応＆人数に応じて探索頻度をスケーリング・オンライン最善AI有効）
    this.activeSurvivorCount = Math.max(0, Math.min(30, cfg.aiSurvivorCount));
    const repathScale = this.activeSurvivorCount >= 16 ? 1.55 : this.activeSurvivorCount >= 10 ? 1.25 : 1.0;
    for (let i = 0; i < this.activeSurvivorCount; i++) {
      const sn = pickSpreadNode();
      const ai = new SurvivorAI(
        i,
        sn.x,
        sn.z,
        this.mapData,
        this.navGraph,
        this.collision,
        this.propsCtrl.hidingSpots,
        undefined,
        undefined,
        undefined,
        repathScale,
        true
      );
      const mesh = new SurvivorMesh(i, this.playerGltfAsset);
      this.scene.add(mesh.group);
      this.survivors.push({ ai, mesh, stepAccum: 0 });
    }
    this.survivorTrails = this.survivors.map((s) => [{ x: s.ai.x, z: s.ai.z }]);

    this.onlineSession.setPhase('playing');
    this.onlineSession.send({
      t: 'start_match',
      hostRole,
      guestRole,
      config: cfg,
      hostSpawn,
      guestSpawn,
      survivorVariant,
      startAddrHost,
      startAddrGuest,
      stageRadius,
      initialWeather,
      maskSpawns,
    });
  }

  private prepareOnlineMatchCommon(
    cfg: OnlineRoomConfig,
    localRole: PlayerRole,
    survivorVariant: number,
    localSpawn: { x: number; z: number; yaw: number },
    remoteSpawn: { x: number; z: number; yaw: number },
    startAddress: string,
    stageRadius: number | null = null,
    initialWeather: 'normal' | 'blizzard' | 'blackout' = 'normal',
    maskSpawns: MaskSpawnInfo[] = []
  ): void {
    this.sound.init();
    this.sound.setMasterVolume(this.settings.masterVolume);
    this.mode = 'online';
    this.difficulty = 'normal';
    this.onlineConfig = { ...cfg };
    this.onlineLocalRole = localRole;
    this.onlineOpponentName = this.onlineSession.getSnapshot().remoteName || '相手';
    this.onlineMenuOpen = false;
    this.onlineMatchEnded = false;
    this.onlineNetSyncAccum = 0;
    this.onlineGuestNetState = null;
    this.onlineGuestTrail = [{ x: remoteSpawn.x, z: remoteSpawn.z }];
    this.onlineGuestStunPending = 0;
    this.onlineGuestSnarePending = 0;
    this.onlineGuestWarpPending = 0;
    this.onlineGuestHasMask = false;
    this.pendingOnlineResult = null;
    this.cachedLocation = null;
    this.locationCacheTimer = 0;

    this.clearSceneEntities();
    this.horrorCtrl?.setEnabled(false);

    this.snow?.dispose(this.scene);
    this.snow = new SnowSystem(
      this.scene,
      this.textures.getSnowParticleTexture(),
      this.getEffectiveSnowCount(initialWeather === 'blizzard' ? 3200 : 2400)
    );
    this.setupPlayAreaBoundary(stageRadius);
    this.applyWeatherState(initialWeather);

    this.player.setRole(localRole, this.chaserGltfAsset);
    this.player.spawn(localSpawn.x, localSpawn.z, localSpawn.yaw);
    this.prevPlayerX = localSpawn.x;
    this.prevPlayerZ = localSpawn.z;
    this.startAddress = startAddress;

    const remoteRole: PlayerRole = localRole === 'oni' ? 'survivor' : 'oni';
    const remoteY = this.mapData.getElevation(remoteSpawn.x, remoteSpawn.z);
    this.remoteInterp.setupRemotePlayer(
      remoteRole,
      survivorVariant,
      remoteSpawn.x,
      remoteY,
      remoteSpawn.z,
      remoteSpawn.yaw
    );

    for (const ms of maskSpawns) {
      const mesh = createPickupDisguiseMesh();
      const my = this.mapData.getElevation(ms.x, ms.z);
      mesh.position.set(ms.x, my, ms.z);
      mesh.visible = localRole === 'survivor';
      this.scene.add(mesh);
      this.maskPickups.push({ id: ms.id, x: ms.x, z: ms.z, mesh, active: true });
    }

    this.elapsedSec = 0;
    this.encounters = 0;
    this.hides = 0;
    this.flashHits = 0;
    this.sightBreaks = 0;
    this.distanceMeters = 0;
    this.cuckooTimer = 0;
    this.trailSampleTimer = 0;
    this.playerStepAccum = 0;
    this.npcBreathTimer = 0;
    this.oniTeleportCooldown = 0;
    this.oniPulseCooldown = 0;
    this.oniPulseActiveTimer = 0;
    this.oniBeamCooldown = 0;
    this.oniLevel = 1;
    this.oniOrder = 'hunt';
    this.allyOrderTimer = 0;
    this.stationWarnCooldown = 0;
    this.infectedCount = 0;
    this.escapedCount = 0;
    this.activeSurvivorCount = cfg.aiSurvivorCount;
    this.onlineAliveCount = 1 + cfg.aiSurvivorCount;
    this.onlineHumanSurvPrevPos = null;
    this.onlineHumanSurvVel = { vx: 0, vz: 0 };
    this.aiSurvPrevPos.clear();
    this.onlineChaseGraceTimer = 0;
    this.wasOnlineChasing = false;
    this.onlineNearMissCount = 0;
    this.nearMissCooldown = 0;
    this.worldSnapSeq = 0;
    this.onlineFinalPhase = false;
    this.onlineMinHumanDist = Infinity;
    this.weatherEventKind = 'none';
    this.weatherEventRemaining = 0;
    this.weatherEventCooldown = cfg.weather === 'random' ? 35 + Math.random() * 30 : 0;
    this.prevFlashCd = 0;
    this.prevTpCd = 0;
    this.prevPulseCd = 0;
    this.prevBeamCd = 0;
    this.playerTrail = [{ x: localSpawn.x, z: localSpawn.z }];
    this.chaserTrails = [];
    this.survivorTrails = [];
    this.eventMarkers = [];

    this.ui.showPlaying(this.startAddress, 'online', localRole, cfg);
    this.beginMatchCountdown(
      localRole === 'oni' ? 'あなた：鬼（ハンター）' : 'あなた：逃走者',
      localRole === 'oni'
        ? '目標：逃走者（相手プレイヤー含む）を捕獲せよ！'
        : cfg.rule === 'survival'
          ? '目標：制限時間まで逃げ切れ！（変装マスクでAIを欺ける）'
          : '目標：鬼から逃げ切り、澄川駅へ脱出せよ！'
    );
    this.requestPointerLock();
  }

  private handleOnlineMessage(msg: OnlineMessage): void {
    const isHost = this.onlineSession.getSnapshot().isHost;

    if (msg.t === 'start_match' && !isHost) {
      this.onlineHostRole = msg.hostRole;
      this.prepareOnlineMatchCommon(
        msg.config,
        msg.guestRole,
        msg.survivorVariant,
        msg.guestSpawn,
        msg.hostSpawn,
        msg.startAddrGuest,
        msg.stageRadius ?? null,
        msg.initialWeather ?? 'normal',
        msg.maskSpawns ?? []
      );
      return;
    }

    if (msg.t === 'stamp') {
      this.sound.playStampCue();
      this.ui.showStampPopup(msg.from, msg.stamp);
      return;
    }

    if (msg.t === 'return_lobby' && !isHost) {
      this.onlineMenuOpen = false;
      this.phase = 'online_lobby';
      this.clearSceneEntities();
      this.horrorCtrl?.setEnabled(true);
      this.ui.showOnlineLobby(this.onlineSession.getSnapshot());
      if (document.pointerLockElement) {
        document.exitPointerLock();
      }
      return;
    }

    if (
      msg.t === 'guest_state' &&
      isHost &&
      (this.phase === 'countdown' || this.phase === 'playing' || this.phase === 'jumpscare')
    ) {
      this.onlineGuestNetState = msg.p;
      this.remoteInterp.pushRemotePlayerState(msg.p);
      return;
    }

    if (
      msg.t === 'world_snap' &&
      !isHost &&
      (this.phase === 'countdown' || this.phase === 'playing' || this.phase === 'jumpscare')
    ) {
      this.elapsedSec = msg.el;
      this.oniLevel = msg.oniLv;
      this.oniOrder = msg.oniOrd;
      this.oniPulseActiveTimer = msg.pulseRem;
      this.oniTeleportCooldown = msg.tpCd;
      this.oniPulseCooldown = msg.pulseCd;
      this.oniBeamCooldown = msg.beamCd;
      this.infectedCount = msg.inf;
      this.escapedCount = msg.esc;
      this.onlineAliveCount = msg.alive ?? (1 + this.remoteInterp.getActiveAiSurvivorCount());

      if (msg.masks) {
        const activeIds = new Set(msg.masks);
        for (const mp of this.maskPickups) {
          mp.active = activeIds.has(mp.id);
          mp.mesh.visible = mp.active && this.onlineLocalRole === 'survivor';
        }
      }
      if (msg.wEvt && msg.wEvt !== this.weatherEventKind) {
        this.weatherEventKind = msg.wEvt;
        const baseW: 'normal' | 'blizzard' | 'blackout' =
          this.onlineConfig.weather === 'blizzard'
            ? 'blizzard'
            : this.onlineConfig.weather === 'blackout'
              ? 'blackout'
              : 'normal';
        this.applyWeatherState(msg.wEvt === 'none' ? baseW : msg.wEvt);
      }
      if (msg.fin === 1 && !this.onlineFinalPhase) {
        this.onlineFinalPhase = true;
      }

      if (this.phase === 'playing') {
        if (this.onlineLocalRole === 'oni') {
          this.player.setOniSpeedMultiplier(Math.min(1.13, 1 + (this.oniLevel - 1) * 0.032));
        }
        if (msg.gStun > 0) this.player.applyStun(msg.gStun);
        if (msg.gSnare > 0) this.player.applySnare(msg.gSnare);
        if (msg.gWarp > 0) this.player.applyWarpLock(msg.gWarp);
      }

      this.remoteInterp.pushRemotePlayerState(msg.host);
      if (this.phase === 'playing') {
        this.remoteInterp.pushAiSnapshots(msg.survs, msg.chasers, msg.fullSurvs !== 0);
      }
      return;
    }

    if (msg.t === 'skill_req' && isHost && this.phase === 'playing') {
      this.handleGuestSkillRequest(msg);
      return;
    }

    if (msg.t === 'skill_fx' && this.phase === 'playing') {
      this.applySkillFx(msg);
      return;
    }

    if (msg.t === 'match_end' && !isHost) {
      if (this.onlineMatchEnded) return;
      this.onlineMatchEnded = true;
      this.onlineMenuOpen = false;
      this.ui.showPause(false, true);

      if (msg.winner === 'oni') {
        this.enterOnlineTauntPhase(msg);
      } else {
        this.presentOnlineResult(msg);
      }
    }
  }

  private handleGuestSkillRequest(req: SkillReqMessage): void {
    const g = this.onlineGuestNetState;
    if (!g) return;

    if (req.kind === 'flash' && this.onlineHostRole === 'oni') {
      this.executeOnlineFlashStrobe(g.x, g.y, g.z, g.yaw, false);
    } else if (req.kind === 'disguise' && this.onlineHostRole === 'oni') {
      this.onlineGuestHasMask = false;
      this.sound.playDisguiseActivate();
    } else if (req.kind === 'oni_teleport' && this.onlineHostRole === 'survivor') {
      this.executeOnlineTeleport(false);
    } else if (req.kind === 'oni_pulse' && this.onlineHostRole === 'survivor') {
      this.executeOnlinePulse(false);
    } else if (req.kind === 'oni_beam' && this.onlineHostRole === 'survivor') {
      if (req.ox !== undefined && req.oy !== undefined && req.oz !== undefined && req.dx !== undefined && req.dy !== undefined && req.dz !== undefined) {
        this.executeOnlineBeam(req.ox, req.oy, req.oz, req.dx, req.dy, req.dz, false);
      }
    } else if (req.kind === 'oni_order' && this.onlineHostRole === 'survivor') {
      this.executeOnlineOrderCycle(false);
    }
  }

  private sendSkillFx(fx: SkillFxMessage): void {
    this.onlineSession.send(fx);
  }

  private applySkillFx(fx: SkillFxMessage): void {
    if (fx.kind === 'beam' && fx.ox !== undefined && fx.ex !== undefined) {
      this.oniBeamEffect?.fire(
        new THREE.Vector3(fx.ox, fx.oy ?? 0, fx.oz ?? 0),
        new THREE.Vector3(fx.ex, fx.ey ?? 0, fx.ez ?? 0),
        Boolean(fx.awakened)
      );
      this.sound.playOniBeam(Boolean(fx.awakened));
    } else if (fx.kind === 'flash') {
      this.sound.playFlashStrobe();
      this.ui.triggerScreenFlash();
    } else if (fx.kind === 'teleport_exec' && fx.ox !== undefined && fx.oz !== undefined) {
      if (this.onlineLocalRole === 'oni') {
        this.player.teleportTo(fx.ox, fx.oz, fx.yaw);
        this.player.applyWarpLock(fx.dur ?? 1.5);
        this.prevPlayerX = fx.ox;
        this.prevPlayerZ = fx.oz;
        this.sound.playOniTeleport();
        this.ui.triggerScreenFlash();
      }
    } else if (fx.kind === 'warp_alert') {
      if (this.onlineLocalRole === 'survivor') {
        this.sound.playOniTeleport();
        this.ui.showChaseToast('空間跳躍の気配！近くに鬼が現れた！', 'danger', 2.6);
      }
    } else if (fx.kind === 'stun') {
      if (this.onlineLocalRole === 'oni') {
        this.player.applyStun(fx.dur ?? 2.4);
        this.ui.triggerScreenFlash();
        this.sound.playChaserStunned();
        this.ui.showChaseToast('逃走者の閃光を浴びた！少しひるんでいる…', 'flash', 2.2);
      }
    } else if (fx.kind === 'snare') {
      if (this.onlineLocalRole === 'survivor') {
        this.player.applySnare(fx.dur ?? 3.5);
        this.ui.triggerScreenFlash();
        this.ui.showChaseToast(`呪縛ビーム直撃！${(fx.dur ?? 3.5).toFixed(1)}秒間 足止め＆隠れ解除！`, 'danger', 2.6);
      }
    } else if (fx.kind === 'infect_ai') {
      this.sound.playInfectionConvert();
    } else if (fx.kind === 'pulse_alert') {
      if (this.onlineLocalRole === 'survivor') {
        this.sound.playPulseWarningForSurvivor();
        this.ui.showChaseToast('鬼が気配パルスを発動！物陰 [E] に隠れろ！', 'danger', 3.0);
      }
    } else if (fx.kind === 'flash_hit_reward') {
      if (this.onlineLocalRole === 'survivor') {
        this.player.recoverStamina(45);
        this.player.triggerAdrenaline(2.5);
      }
    } else if (fx.kind === 'disguise_pickup') {
      if (this.onlineLocalRole === 'survivor') {
        this.player.giveDisguiseMask();
        this.sound.playUiConfirm();
        this.ui.showChaseToast('🎭 鬼変装マスクを拾った！[1]キー / 変装ボタンでいつでも40秒間発動！', 'flash', 3.2);
      }
    } else if (fx.kind === 'disguise_activate') {
      this.sound.playDisguiseActivate();
    } else if (fx.kind === 'weather_event') {
      const evt = fx.msg === 'blizzard' || fx.msg === 'blackout' ? fx.msg : null;
      if (evt) {
        this.weatherEventKind = evt;
        this.applyWeatherState(evt);
        this.sound.playFinalPhaseCue();
        this.ui.showChaseToast(
          evt === 'blizzard' ? '❄ 突発イベント：猛吹雪が発生！視界が悪化！' : '⚡ 突発イベント：澄川エリア大停電！街灯が消えた！',
          'danger',
          3.2
        );
      }
    } else if (fx.kind === 'final_phase') {
      this.onlineFinalPhase = true;
      this.sound.playFinalPhaseCue();
      if (this.onlineLocalRole === 'survivor') {
        this.player.staminaRegenMultiplier = 1.25;
        this.player.reduceFlashCooldown(4);
        this.ui.showChaseToast('🔥 終盤クライマックス！スタミナ回復UP＆閃光CT短縮！', 'flash', 3.2);
      } else {
        this.ui.showChaseToast('🔥 終盤クライマックス！逃走者を逃がすな！', 'danger', 3.0);
      }
    } else if (fx.kind === 'toast' && fx.msg) {
      if (
        fx.target === 'all' ||
        (fx.target === 'oni' && this.onlineLocalRole === 'oni') ||
        (fx.target === 'survivor' && this.onlineLocalRole === 'survivor')
      ) {
        this.ui.showChaseToast(fx.msg, fx.tone ?? 'safe', fx.dur ?? 2.4);
      }
    }
  }

  private getOnlineHumanPositions(): {
    oni: { x: number; y: number; z: number; yaw: number };
    survivor: {
      x: number;
      y: number;
      z: number;
      yaw: number;
      hidden: boolean;
      crouching: boolean;
      flashlightOn: boolean;
      noiseLevel: number;
      disguised: boolean;
    };
  } {
    const g = this.onlineGuestNetState;
    if (this.onlineHostRole === 'oni') {
      return {
        oni: { x: this.player.x, y: this.player.y, z: this.player.z, yaw: this.player.yaw },
        survivor: g
          ? {
              x: g.x,
              y: g.y,
              z: g.z,
              yaw: g.yaw,
              hidden: g.hd === 1,
              crouching: g.cr === 1,
              flashlightOn: g.fl === 1,
              noiseLevel: g.spd > 4.6 ? 1.0 : g.spd > 0.8 ? 0.45 : 0.05,
              disguised: g.dg === 1,
            }
          : {
              x: 9999,
              y: 0,
              z: 9999,
              yaw: 0,
              hidden: false,
              crouching: false,
              flashlightOn: false,
              noiseLevel: 0,
              disguised: false,
            },
      };
    }
    return {
      oni: g
        ? { x: g.x, y: g.y, z: g.z, yaw: g.yaw }
        : { x: 9999, y: 0, z: 9999, yaw: 0 },
      survivor: {
        x: this.player.x,
        y: this.player.y,
        z: this.player.z,
        yaw: this.player.yaw,
        hidden: Boolean(this.player.hidingSpot),
        crouching: this.player.isCrouching,
        flashlightOn: this.player.flashlightOn,
        noiseLevel: this.player.noiseLevel,
        disguised: this.player.disguiseTimer > 0,
      },
    };
  }

  private executeOnlineFlashStrobe(sx: number, sy: number, sz: number, syaw: number, byHost: boolean): void {
    const fwdX = -Math.sin(syaw);
    const fwdZ = -Math.cos(syaw);
    let hitAny = false;

    for (const c of this.chasers) {
      const dx = c.ai.x - sx;
      const dz = c.ai.z - sz;
      const dist = Math.hypot(dx, dz);
      if (dist > 19 || dist < 0.1) continue;
      const dot = (dx * fwdX + dz * fwdZ) / dist;
      if (dot < 0.3) continue;
      if (this.collision.hasLineOfSight(sx, sy + 1.5, sz, c.ai.x, c.ai.y + 2.1, c.ai.z)) {
        c.ai.applyStun(2.6);
        hitAny = true;
      }
    }

    const { oni } = this.getOnlineHumanPositions();
    const odx = oni.x - sx;
    const odz = oni.z - sz;
    const odist = Math.hypot(odx, odz);
    if (odist <= 19 && odist >= 0.1) {
      const dot = (odx * fwdX + odz * fwdZ) / odist;
      if (dot >= 0.3 && this.collision.hasLineOfSight(sx, sy + 1.5, sz, oni.x, oni.y + 2.1, oni.z)) {
        hitAny = true;
        if (this.onlineHostRole === 'oni') {
          this.player.applyStun(2.4);
          this.ui.triggerScreenFlash();
          this.sound.playChaserStunned();
          this.ui.showChaseToast('逃走者の閃光を浴びた！少しひるんでいる…', 'flash', 2.2);
        } else {
          this.onlineGuestStunPending = Math.max(this.onlineGuestStunPending, 2.4);
          this.sendSkillFx({ t: 'skill_fx', kind: 'stun', dur: 2.4 });
        }
      }
    }

    if (!byHost) {
      this.sendSkillFx({ t: 'skill_fx', kind: 'flash' });
    }
    if (hitAny) {
      this.flashHits++;
      this.sound.playChaserStunned();
      if (byHost) {
        this.player.recoverStamina(45);
        this.player.triggerAdrenaline(2.5);
      } else {
        this.sendSkillFx({ t: 'skill_fx', kind: 'flash_hit_reward' });
      }
      const msg = '閃光ヒット！スタミナ+45＆一時加速！今のうちに距離を取れ！';
      if (byHost) this.ui.showChaseToast(msg, 'flash', 2.4);
      else this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'survivor', tone: 'flash', msg });
    } else {
      const msg = '閃光を発動！（鬼に届かなかった）';
      if (byHost) this.ui.showChaseToast(msg, 'flash', 1.4);
      else this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'survivor', tone: 'flash', msg });
    }
  }

  private executeOnlineTeleport(byHost: boolean): void {
    if (this.oniTeleportCooldown > 0) return;
    const { survivor } = this.getOnlineHumanPositions();
    const goal = this.stationCtrl.goalPosition;

    const candidates: { x: number; z: number; yaw: number; hidden: boolean }[] = this.survivors
      .filter((s) => s.ai.isActive())
      .map((s) => ({ x: s.ai.x, z: s.ai.z, yaw: s.ai.yaw, hidden: s.ai.isHidden() }));
    candidates.push({
      x: survivor.x,
      z: survivor.z,
      yaw: survivor.yaw + Math.PI,
      hidden: survivor.hidden,
    });

    const nonHidden = candidates.filter((c) => !c.hidden);
    const pool = nonHidden.length > 0 ? nonHidden : candidates;
    if (pool.length === 0) return;

    pool.sort((a, b) => Math.hypot(a.x - goal.x, a.z - goal.z) - Math.hypot(b.x - goal.x, b.z - goal.z));
    const target = pool[0];
    const targetFwdX = Math.sin(target.yaw);
    const targetFwdZ = Math.cos(target.yaw);

    let bestNode = this.navGraph.nodes[this.navGraph.findNearestNode(target.x, target.z)];
    let bestScore = -Infinity;
    for (const n of this.navGraph.nodes) {
      const d = Math.hypot(n.x - target.x, n.z - target.z);
      if (d < 55 || d > 80) continue;
      if (Math.hypot(n.x - goal.x, n.z - goal.z) < 24) continue;
      const dx = (n.x - target.x) / (d || 1);
      const dz = (n.z - target.z) / (d || 1);
      const inFrontDot = dx * targetFwdX + dz * targetFwdZ;
      const distScore = 1 - Math.abs(d - 66) / 30;
      const blindSpotScore = inFrontDot < 0.25 ? 1.5 : 0.2;
      const score = distScore + blindSpotScore;
      if (score > bestScore) {
        bestScore = score;
        bestNode = n;
      }
    }

    const facingYaw = Math.atan2(-(target.x - bestNode.x), -(target.z - bestNode.z));
    this.oniTeleportCooldown = Math.max(29, 35 - (this.oniLevel - 1) * 1.2);

    if (byHost) {
      this.player.teleportTo(bestNode.x, bestNode.z, facingYaw);
      this.player.applyWarpLock(1.5);
      this.prevPlayerX = bestNode.x;
      this.prevPlayerZ = bestNode.z;
      this.sound.playOniTeleport();
      this.ui.triggerScreenFlash();
      this.ui.showChaseToast('空間跳躍！1.5秒後に移動可能！', 'flash', 2.4);
    } else {
      this.onlineGuestWarpPending = Math.max(this.onlineGuestWarpPending, 1.5);
      this.sendSkillFx({
        t: 'skill_fx',
        kind: 'teleport_exec',
        ox: round2(bestNode.x),
        oz: round2(bestNode.z),
        yaw: round2(facingYaw),
        dur: 1.5,
      });
      this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'flash', msg: '空間跳躍！1.5秒後に移動可能！' });
    }

    for (const s of this.survivors) {
      if (s.ai.isActive() && Math.hypot(s.ai.x - bestNode.x, s.ai.z - bestNode.z) < 95) {
        s.ai.notifyWarpAlert(bestNode.x, bestNode.z);
      }
    }
    if (Math.hypot(survivor.x - bestNode.x, survivor.z - bestNode.z) < 95) {
      if (this.onlineHostRole === 'survivor') {
        this.sound.playOniTeleport();
        this.ui.showChaseToast('空間跳躍の気配！近くに鬼が現れた！', 'danger', 2.6);
      } else {
        this.sendSkillFx({ t: 'skill_fx', kind: 'warp_alert' });
      }
    }
  }

  private executeOnlinePulse(byHost: boolean): void {
    if (this.oniPulseCooldown > 0) return;
    const { cooldownSec, durationSec } = getOnlinePulseParams();
    this.oniPulseCooldown = cooldownSec;
    this.oniPulseActiveTimer = durationSec;
    const msg = '気配パルス発動！（物陰の完全隠密は反応しない）';
    if (byHost) {
      this.sound.playOniPulse();
      this.ui.showChaseToast(msg, 'danger', 2.4);
    } else {
      this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'danger', msg });
    }
    if (this.onlineHostRole === 'survivor') {
      this.sound.playPulseWarningForSurvivor();
      this.ui.showChaseToast('鬼が気配パルスを発動！物陰 [E] に隠れろ！', 'danger', 3.0);
    } else {
      this.sendSkillFx({ t: 'skill_fx', kind: 'pulse_alert' });
    }
  }

  private executeOnlineBeam(
    ox: number,
    oy: number,
    oz: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    byHost: boolean
  ): void {
    if (this.oniLevel < 2 || this.oniBeamCooldown > 0) return;
    const awakened = this.oniLevel >= 4;
    const beamRange = awakened ? 60 : 46;
    const wallDist = this.collision.raycastDistance(ox, oy, oz, dirX, dirY, dirZ, beamRange);

    let hitAi: { ai: SurvivorAI; mesh: SurvivorMesh; stepAccum: number } | null = null;
    let hitHuman = false;
    let hitProj = wallDist;

    for (const entry of this.survivors) {
      if (!entry.ai.isActive()) continue;
      const vx = entry.ai.x - ox;
      const vy = entry.ai.y + 1.15 - oy;
      const vz = entry.ai.z - oz;
      const proj = vx * dirX + vy * dirY + vz * dirZ;
      if (proj <= 0.5 || proj > wallDist + 0.6) continue;
      const perp = Math.hypot(vx - dirX * proj, vy - dirY * proj, vz - dirZ * proj);
      if (perp < 1.35 && proj < hitProj) {
        hitProj = proj;
        hitAi = entry;
        hitHuman = false;
      }
    }

    const { survivor } = this.getOnlineHumanPositions();
    {
      const vx = survivor.x - ox;
      const vy = survivor.y + 1.15 - oy;
      const vz = survivor.z - oz;
      const proj = vx * dirX + vy * dirY + vz * dirZ;
      if (proj > 0.5 && proj <= wallDist + 0.6) {
        const perp = Math.hypot(vx - dirX * proj, vy - dirY * proj, vz - dirZ * proj);
        if (perp < 1.35 && proj < hitProj) {
          hitProj = proj;
          hitAi = null;
          hitHuman = true;
        }
      }
    }

    const ex = ox + dirX * hitProj;
    const ey = oy + dirY * hitProj;
    const ez = oz + dirZ * hitProj;
    this.oniBeamEffect?.fire(new THREE.Vector3(ox, oy, oz), new THREE.Vector3(ex, ey, ez), awakened);
    this.sound.playOniBeam(awakened);
    this.oniBeamCooldown = awakened ? 12 : 14;

    this.sendSkillFx({
      t: 'skill_fx',
      kind: 'beam',
      ox: round2(ox),
      oy: round2(oy),
      oz: round2(oz),
      ex: round2(ex),
      ey: round2(ey),
      ez: round2(ez),
      awakened,
    });

    if (hitHuman) {
      const snareSec = computeOniBeamHumanSnareSec(this.oniLevel);
      if (this.onlineHostRole === 'survivor') {
        this.player.applySnare(snareSec);
        this.ui.triggerScreenFlash();
        this.ui.showChaseToast(`呪縛ビーム直撃！${snareSec.toFixed(1)}秒間 足止め＆隠れ解除！`, 'danger', 2.6);
      } else {
        this.onlineGuestSnarePending = Math.max(this.onlineGuestSnarePending, snareSec);
        this.sendSkillFx({ t: 'skill_fx', kind: 'snare', dur: snareSec });
      }
      const oniMsg = awakened
        ? `覚醒ビームが逃走者に直撃！${snareSec.toFixed(1)}秒間 強足止め＆隠れ解除！`
        : `呪縛ビーム命中！${snareSec.toFixed(1)}秒間 足止め＆隠れ解除！`;
      if (byHost) this.ui.showChaseToast(oniMsg, 'danger', 2.5);
      else this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'danger', msg: oniMsg });
      return;
    }

    if (hitAi) {
      if (awakened) {
        this.infectSurvivorEntry(hitAi, '覚醒ビーム直撃！！逃走者を即座に感染させた！');
        this.sendSkillFx({ t: 'skill_fx', kind: 'infect_ai' });
      } else {
        hitAi.ai.applySnare(3.5);
        const msg = '呪縛ビーム命中！3.5秒間 足止め＆隠れ解除！';
        if (byHost) this.ui.showChaseToast(msg, 'danger', 2.4);
        else this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'danger', msg });
      }
      return;
    }

    const missMsg = awakened ? '覚醒ビーム発射！（外れた）' : '呪縛ビーム発射！（外れた）';
    if (byHost) this.ui.showChaseToast(missMsg, 'flash', 1.5);
    else this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'flash', msg: missMsg });
  }

  private executeOnlineOrderCycle(byHost: boolean): void {
    this.oniOrder =
      this.oniOrder === 'hunt' ? 'defend_station' : this.oniOrder === 'defend_station' ? 'regroup' : 'hunt';
    this.allyOrderTimer = 0;

    const { oni } = this.getOnlineHumanPositions();
    let msg = '仲間鬼へ指示：自由包囲（索敵＆追跡）！';
    let tone: 'safe' | 'flash' = 'safe';
    if (this.oniOrder === 'defend_station') {
      const goal = this.stationCtrl.goalPosition;
      for (const c of this.chasers) {
        if (c.ai.state !== 'CHASE' && c.ai.state !== 'BREACH_HIDE') {
          c.ai.steerPatrolToZone(goal.x, goal.z, 12, 42);
        }
      }
      msg = '仲間鬼へ指示：澄川駅周辺を封鎖せよ！';
      tone = 'flash';
    } else if (this.oniOrder === 'regroup') {
      for (const c of this.chasers) {
        if (c.ai.state !== 'CHASE' && c.ai.state !== 'BREACH_HIDE') {
          c.ai.steerPatrolToZone(oni.x, oni.z, 8, 28);
        }
      }
      msg = '仲間鬼へ指示：自分周辺へ集結せよ！';
      tone = 'flash';
    }
    if (byHost) this.ui.showChaseToast(msg, tone, 2.2);
    else this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone, msg });
  }

  private updatePlayingOnline(dt: number): void {
    this.elapsedSec += dt;
    if (this.oniTeleportCooldown > 0) this.oniTeleportCooldown = Math.max(0, this.oniTeleportCooldown - dt);
    if (this.oniPulseCooldown > 0) this.oniPulseCooldown = Math.max(0, this.oniPulseCooldown - dt);
    if (this.oniPulseActiveTimer > 0) this.oniPulseActiveTimer = Math.max(0, this.oniPulseActiveTimer - dt);
    if (this.oniBeamCooldown > 0) this.oniBeamCooldown = Math.max(0, this.oniBeamCooldown - dt);
    if (this.stationWarnCooldown > 0) this.stationWarnCooldown = Math.max(0, this.stationWarnCooldown - dt);
    if (this.nearMissCooldown > 0) this.nearMissCooldown = Math.max(0, this.nearMissCooldown - dt);

    const isHost = this.onlineSession.getSnapshot().isHost;
    const isLocalOni = this.onlineLocalRole === 'oni';

    // ローカルプレイヤー近接脅威（自分が逃走者のとき相手鬼＆仲間AI鬼から計算）
    let nearestDist = Infinity;
    let nearestThreat: { x: number; z: number } | null = null;
    let rawAnyChasing = false;
    let anyChasing = false;
    let anyMoving = false;
    let anyStunned = false;

    if (!isLocalOni) {
      const rp = this.remoteInterp.getRemotePosition();
      const dRemote = Math.hypot(rp.x - this.player.x, rp.z - this.player.z);
      if (dRemote < nearestDist) {
        nearestDist = dRemote;
        nearestThreat = rp;
      }
      if (dRemote <= 28) {
        const los = this.collision.hasLineOfSight(
          rp.x,
          rp.y + 1.8,
          rp.z,
          this.player.x,
          this.player.y + 1.4,
          this.player.z
        );
        if (
          isHumanOniChasingSurvivor({
            oniX: rp.x,
            oniZ: rp.z,
            oniModelYaw: rp.yaw,
            oniSpeed: rp.speed,
            survX: this.player.x,
            survZ: this.player.z,
            hasLineOfSight: los,
          })
        ) {
          rawAnyChasing = true;
        }
      }
      if (rp.speed > 0.3) anyMoving = true;

      if (isHost) {
        for (const c of this.chasers) {
          const d = Math.hypot(c.ai.x - this.player.x, c.ai.z - this.player.z);
          if (d < nearestDist) {
            nearestDist = d;
            nearestThreat = c.ai;
          }
          if ((c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE') && c.targetingHuman && d <= 40) {
            rawAnyChasing = true;
          }
          if (c.ai.speed > 0.3) anyMoving = true;
          if (c.ai.stunTimer > 0) anyStunned = true;
        }
      } else {
        for (const c of this.remoteInterp.getAiChaserPositions()) {
          const d = Math.hypot(c.x - this.player.x, c.z - this.player.z);
          if (d < nearestDist) {
            nearestDist = d;
            nearestThreat = c;
          }
          if (c.isChasing && c.isTargetingHuman && d <= 40) {
            rawAnyChasing = true;
          }
          if (c.speed > 0.3) anyMoving = true;
          if (c.isStunned) anyStunned = true;
        }
      }

      if (rawAnyChasing) {
        this.onlineChaseGraceTimer = 2.5;
        anyChasing = true;
      } else if (this.onlineChaseGraceTimer > 0) {
        this.onlineChaseGraceTimer = Math.max(0, this.onlineChaseGraceTimer - dt);
        anyChasing = true;
      }

      if (!this.wasOnlineChasing && anyChasing) {
        this.encounters++;
      } else if (this.wasOnlineChasing && !anyChasing) {
        this.sightBreaks++;
        this.sound.playSightBreakCue();
        this.player.recoverStamina(20);
        this.ui.showChaseToast('チェイスを振り切った！スタミナ+20回復', 'safe', 2.2);
      }
      this.wasOnlineChasing = anyChasing;
    }

    this.player.update(dt, nearestDist, !isLocalOni);
    const stepDelta = Math.hypot(this.player.x - this.prevPlayerX, this.player.z - this.prevPlayerZ);
    this.distanceMeters += stepDelta;
    this.prevPlayerX = this.player.x;
    this.prevPlayerZ = this.player.z;

    if (!this.player.hidingSpot && !this.player.isCrouching && stepDelta > 0.001) {
      this.playerStepAccum += stepDelta;
      if (this.playerStepAccum >= 0.72) {
        this.playerStepAccum = 0;
        const moveYaw = this.player.yaw + Math.PI;
        const stepSurf = this.mapData.isPointOnCarriageway(this.player.x, this.player.z, 0) ? 0.145 : 0.275;
        this.footprints?.addStep(
          this.player.x,
          this.player.y,
          this.player.z,
          moveYaw,
          !isLocalOni,
          isLocalOni ? 1.3 : 1.0,
          stepSurf
        );
      }
    }

    this.npcBreathTimer += dt;
    const emitNpcBreath = this.npcBreathTimer >= 0.72;
    if (emitNpcBreath) {
      this.npcBreathTimer = 0;
      if (!this.player.hidingSpot && this.player.viewMode === 'tps') {
        this.breaths?.spawn(
          this.player.x,
          this.player.y + (isLocalOni ? 2.15 : this.player.isCrouching ? 1.0 : 1.54),
          this.player.z,
          -Math.sin(this.player.yaw),
          -Math.cos(this.player.yaw)
        );
      }
    }

    if (isHost) {
      this.updateOnlineHostSimulation(dt, emitNpcBreath);
      if (this.onlineMatchEnded) return;
    } else {
      this.remoteInterp.update(
        dt,
        this.player.x,
        this.player.z,
        this.oniPulseActiveTimer > 0,
        isLocalOni,
        emitNpcBreath,
        this.footprints,
        this.breaths,
        this.mapData,
        this.survivorLightPool
      );
      this.onlineNetSyncAccum += dt;
      if (this.onlineNetSyncAccum >= 0.05) {
        this.onlineNetSyncAccum = 0;
        this.onlineSession.send({ t: 'guest_state', p: this.buildLocalNetState() });
      }
    }

    this.footprints?.update(dt, isLocalOni, this.oniPulseActiveTimer > 0);
    this.breaths?.update(dt, this.camera.position.x, this.camera.position.y, this.camera.position.z);
    this.oniBeamEffect?.update(dt);

    if (!isLocalOni) {
      this.sound.updateBreathPant(dt, this.player.stamina, this.player.isSprinting);
      const terror = nearestDist < 34 ? Math.max(0, 1 - nearestDist / 34) : 0;
      this.horrorPass.uniforms.uVignette.value = 0.34 + terror * 0.22;
      let pan = 0;
      if (nearestThreat) {
        const rightX = Math.cos(this.player.yaw);
        const rightZ = -Math.sin(this.player.yaw);
        const dx = nearestThreat.x - this.player.x;
        const dz = nearestThreat.z - this.player.z;
        const d = Math.hypot(dx, dz) || 1;
        pan = (dx * rightX + dz * rightZ) / d;
      }
      this.sound.updateProximity(dt, anyChasing, nearestDist, pan, anyMoving);
    } else {
      this.horrorPass.uniforms.uVignette.value = 0.24;
      this.sound.updateProximity(dt, false, 999, 0, false);
    }

    this.propsCtrl.updateLights(this.player.x, this.player.y, this.player.z);
    this.propsCtrl.updateAnimatedProps(this.elapsedSec);
    this.landmarkCtrl.updateSwings(
      this.elapsedSec,
      dt,
      this.player.x,
      this.player.z,
      this.player.yaw,
      (vol, pan) => this.sound.playSwingCreak(vol, pan)
    );
    this.stationCtrl.update(dt, (lvl) => this.sound.playTrainRumble(lvl * 0.6));
    this.snow?.update(dt, this.player.x, this.player.y, this.player.z, 1.0);

    const nearbyHide = !isLocalOni && !this.player.hidingSpot ? this.player.getNearestHidingSpot(3.6) : null;
    const location = this.getCachedLocation(dt);

    const oniHud: OniHudState | undefined = isLocalOni ? this.buildOnlineOniHudState(isHost) : undefined;
    const remainingSec =
      this.onlineConfig.rule === 'survival' ? Math.max(0, this.onlineConfig.timeLimitSec - this.elapsedSec) : 0;
    const onlineHud: OnlineHudState = {
      rule: this.onlineConfig.rule,
      remainingSec,
      timeLimitSec: this.onlineConfig.timeLimitSec,
      localRole: this.onlineLocalRole,
      opponentName: this.onlineOpponentName,
      pingMs: this.onlineSession.getSnapshot().pingMs,
      snareTimer: this.player.snareTimer,
      survivorsRemaining: this.onlineAliveCount,
    };

    if (!isHost) {
      for (const mp of this.maskPickups) {
        if (!mp.active) continue;
        mp.mesh.rotation.y += dt * 1.8;
        const baseY = this.mapData.getElevation(mp.x, mp.z);
        mp.mesh.position.y = baseY + Math.sin(this.elapsedSec * 2.6 + mp.id) * 0.14;
      }
    }

    this.checkSkillReadyAudio();
    this.ui.updateHud(
      dt,
      this.player.x,
      this.player.z,
      this.player.yaw,
      location,
      this.player.stamina,
      this.player.viewMode,
      this.player.flashlightOn,
      this.player.isCrouching,
      this.player.hidingSpot ? this.player.hidingSpot.label : null,
      nearbyHide ? nearbyHide.label : null,
      nearestDist,
      anyChasing,
      this.player.flashCooldown,
      this.player.adrenalineTimer > 0,
      rawAnyChasing,
      anyStunned,
      oniHud,
      onlineHud,
      {
        isExhausted: this.player.isExhausted,
        hasDisguiseMask: this.player.hasDisguiseMask,
        disguiseTimer: this.player.disguiseTimer,
        stageRadius: this.activeStageRadius,
        maskPositions: this.maskPickups.filter((m) => m.active).map((m) => ({ x: m.x, z: m.z })),
        finalPhase: this.onlineFinalPhase,
        activeWeatherEvent: this.weatherEventKind,
      }
    );
  }

  private buildLocalNetState(): PlayerNetState {
    return {
      x: round2(this.player.x),
      y: round2(this.player.y),
      z: round2(this.player.z),
      yaw: round2(this.player.yaw),
      spd: round2(this.player.speed),
      cr: this.player.isCrouching ? 1 : 0,
      fl: this.player.flashlightOn ? 1 : 0,
      hd: this.player.hidingSpot ? 1 : 0,
      hs: this.player.hidingSpot?.label,
      st: this.player.oniStunTimer > 0 ? 1 : 0,
      sn: this.player.snareTimer > 0 ? 1 : 0,
      wl: this.player.warpLockTimer > 0 ? 1 : 0,
      dg: this.player.disguiseTimer > 0 ? 1 : 0,
    };
  }

  private buildOnlineOniHudState(isHost: boolean): OniHudState {
    const goal = this.stationCtrl.goalPosition;
    const rp = this.remoteInterp.getRemotePosition();
    const survivorPositions: { x: number; z: number }[] = [];
    let nearestStationDist = 999;

    if (isHost) {
      for (const s of this.survivors) {
        if (!s.ai.isActive()) continue;
        if (!s.ai.isHidden()) survivorPositions.push({ x: s.ai.x, z: s.ai.z });
        const dg = Math.hypot(s.ai.x - goal.x, s.ai.z - goal.z);
        if (dg < nearestStationDist) nearestStationDist = dg;
      }
      const humanHidden = this.onlineGuestNetState?.hd === 1;
      if (!humanHidden) survivorPositions.push({ x: rp.x, z: rp.z });
      const dHumanGoal = Math.hypot(rp.x - goal.x, rp.z - goal.z);
      if (dHumanGoal < nearestStationDist) nearestStationDist = dHumanGoal;

      return {
        survivorsRemaining: this.survivors.filter((s) => s.ai.isActive()).length + 1,
        allyCount: this.chasers.length,
        escapedCount: this.escapedCount,
        totalSurvivors: this.activeSurvivorCount + 1,
        teleportCooldown: this.oniTeleportCooldown,
        pulseCooldown: this.oniPulseCooldown,
        pulseActiveTimer: this.oniPulseActiveTimer,
        stunTimer: this.player.oniStunTimer,
        oniLevel: this.oniLevel,
        oniOrder: this.oniOrder,
        beamUnlocked: this.oniLevel >= 2,
        beamAwakened: this.oniLevel >= 4,
        beamCooldown: this.oniBeamCooldown,
        warpLockTimer: this.player.warpLockTimer,
        nearestStationSurvivorDist: this.onlineConfig.rule === 'station' ? nearestStationDist : 999,
        survivorPositions,
        allyPositions: this.chasers.map((c) => ({ x: c.ai.x, z: c.ai.z })),
        isOnlinePvP: true,
      };
    }

    // ゲスト鬼側（スナップショットから復元した補間メッシュ群を使用）
    const visibleSurvs = this.remoteInterp.getVisibleSurvivorPositions();
    if (this.onlineConfig.rule === 'station') {
      for (const sp of visibleSurvs) {
        const dg = Math.hypot(sp.x - goal.x, sp.z - goal.z);
        if (dg < nearestStationDist) nearestStationDist = dg;
      }
    }
    const allyPos = this.remoteInterp.getAiChaserPositions().map((c) => ({ x: c.x, z: c.z }));
    return {
      survivorsRemaining: this.remoteInterp.getActiveAiSurvivorCount() + 1,
      allyCount: allyPos.length,
      escapedCount: this.escapedCount,
      totalSurvivors: this.activeSurvivorCount + 1,
      teleportCooldown: this.oniTeleportCooldown,
      pulseCooldown: this.oniPulseCooldown,
      pulseActiveTimer: this.oniPulseActiveTimer,
      stunTimer: this.player.oniStunTimer,
      oniLevel: this.oniLevel,
      oniOrder: this.oniOrder,
      beamUnlocked: this.oniLevel >= 2,
      beamAwakened: this.oniLevel >= 4,
      beamCooldown: this.oniBeamCooldown,
      warpLockTimer: this.player.warpLockTimer,
      nearestStationSurvivorDist: this.onlineConfig.rule === 'station' ? nearestStationDist : 999,
      survivorPositions: visibleSurvs,
      allyPositions: allyPos,
      isOnlinePvP: true,
    };
  }

  private updateOnlineHostSimulation(dt: number, emitNpcBreath: boolean): void {
    const allowStationEscape = this.onlineConfig.rule === 'station';
    const goal = this.stationCtrl.goalPosition;
    const goalRadius = this.stationCtrl.goalRadius;
    const { oni, survivor } = this.getOnlineHumanPositions();

    this.remoteInterp.update(
      dt,
      this.player.x,
      this.player.z,
      this.oniPulseActiveTimer > 0,
      this.onlineHostRole === 'oni',
      emitNpcBreath,
      this.footprints,
      this.breaths,
      this.mapData,
      []
    );

    const onis = [
      { x: oni.x, y: oni.y, z: oni.z },
      ...this.chasers.map((c) => ({ x: c.ai.x, y: c.ai.y, z: c.ai.z })),
    ];

    // 鬼変装マスクピックアップのアニメーション＆拾得判定（人間逃走者のみ拾得可）
    for (const mp of this.maskPickups) {
      if (!mp.active) continue;
      mp.mesh.rotation.y += dt * 1.8;
      const baseY = this.mapData.getElevation(mp.x, mp.z);
      mp.mesh.position.y = baseY + Math.sin(this.elapsedSec * 2.6 + mp.id) * 0.14;
      mp.mesh.visible = this.onlineLocalRole === 'survivor';

      const alreadyHasMask =
        this.onlineHostRole === 'survivor' ? this.player.hasDisguiseMask : this.onlineGuestHasMask;
      if (!alreadyHasMask && Math.hypot(survivor.x - mp.x, survivor.z - mp.z) < 2.6) {
        mp.active = false;
        mp.mesh.visible = false;
        if (this.onlineHostRole === 'survivor') {
          this.player.giveDisguiseMask();
          this.sound.playUiConfirm();
          this.ui.showChaseToast('🎭 鬼変装マスクを拾った！[1]キー / 変装ボタンでいつでも40秒間発動！', 'flash', 3.2);
        } else {
          this.onlineGuestHasMask = true;
          this.sendSkillFx({ t: 'skill_fx', kind: 'disguise_pickup' });
        }
      }
    }

    // 天候「random（突発ハプニング）」処理
    if (this.onlineConfig.weather === 'random') {
      if (this.weatherEventRemaining > 0) {
        this.weatherEventRemaining -= dt;
        if (this.weatherEventRemaining <= 0) {
          this.weatherEventKind = 'none';
          this.applyWeatherState('normal');
          this.weatherEventCooldown = 9999;
        }
      } else if (this.weatherEventCooldown > 0 && this.weatherEventCooldown < 9000) {
        this.weatherEventCooldown -= dt;
        if (this.weatherEventCooldown <= 0) {
          const evt: 'blizzard' | 'blackout' = Math.random() < 0.5 ? 'blizzard' : 'blackout';
          this.weatherEventKind = evt;
          this.weatherEventRemaining = 18;
          this.applyWeatherState(evt);
          this.sound.playFinalPhaseCue();
          this.ui.showChaseToast(
            evt === 'blizzard' ? '❄ 突発イベント：猛吹雪が発生！視界が悪化！' : '⚡ 突発イベント：澄川エリア大停電！街灯が消えた！',
            'danger',
            3.2
          );
          this.sendSkillFx({ t: 'skill_fx', kind: 'weather_event', msg: evt });
        }
      }
    }

    // 逃走者AIのライトプール（ホストが鬼のときのみ必要）
    const activeSurvivors = this.survivors.filter((s) => s.ai.isActive());
    if (this.onlineLocalRole === 'oni') {
      const distSorted = activeSurvivors
        .map((s) => ({ s, d: Math.hypot(s.ai.x - this.player.x, s.ai.z - this.player.z) }))
        .sort((a, b) => a.d - b.d);
      for (let i = 0; i < this.survivorLightPool.length; i++) {
        const l = this.survivorLightPool[i];
        const item = distSorted[i];
        if (item && item.s.ai.flashlightOn && item.d < 48) {
          l.intensity = 6.5;
          l.position.set(item.s.ai.x, item.s.ai.y + 1.48, item.s.ai.z);
        } else {
          l.intensity = 0;
        }
      }
    }

    for (const entry of this.survivors) {
      const s = entry.ai;
      if (!s.isActive()) continue;
      const prevX = s.x;
      const prevZ = s.z;
      s.update(dt, onis, goal, goalRadius, allowStationEscape);

      entry.stepAccum += Math.hypot(s.x - prevX, s.z - prevZ);
      if (entry.stepAccum >= 0.75) {
        entry.stepAccum = 0;
        const surf = this.mapData.isPointOnCarriageway(s.x, s.z, 0) ? 0.145 : 0.275;
        this.footprints?.addStep(s.x, s.y, s.z, s.yaw, true, 1.0, surf);
      }
      if (emitNpcBreath && Math.hypot(s.x - this.player.x, s.z - this.player.z) < 42) {
        this.breaths?.spawn(s.x, s.y + 1.54, s.z, Math.sin(s.yaw), Math.cos(s.yaw));
      }

      if (s.justFlashedOni) {
        this.sound.playFlashStrobe();
        const pd = Math.hypot(s.x - oni.x, s.z - oni.z);
        if (pd < 12) {
          if (this.onlineHostRole === 'oni') {
            this.player.applyStun(1.8);
            this.ui.triggerScreenFlash();
            this.ui.showChaseToast('逃走者が閃光で反撃してきた！', 'flash', 2.0);
          } else {
            this.onlineGuestStunPending = Math.max(this.onlineGuestStunPending, 1.8);
            this.sendSkillFx({ t: 'skill_fx', kind: 'stun', dur: 1.8 });
          }
        }
        for (const c of this.chasers) {
          if (Math.hypot(c.ai.x - s.x, c.ai.z - s.z) < 14) {
            c.ai.applyStun(2.2);
          }
        }
      }

      if (s.state === 'ESCAPED') {
        this.escapedCount++;
        this.scene.remove(entry.mesh.group);
        this.eventMarkers.push({ x: goal.x, z: goal.z, kind: 'escape' });
        const msg = `逃走者が澄川駅へ逃げ込んだ！（AI脱出 ${this.escapedCount}人）`;
        if (this.onlineHostRole === 'oni') {
          this.ui.showChaseToast(msg, 'danger', 2.4);
        } else {
          this.sendSkillFx({ t: 'skill_fx', kind: 'toast', target: 'oni', tone: 'danger', msg });
        }
        continue;
      }

      const catchDistOni = s.isHidden() ? 3.0 : 2.15;
      const caughtByOniPlayer = Math.hypot(s.x - oni.x, s.z - oni.z) < catchDistOni;
      const caughtByAlly = this.chasers.some(
        (c) => Math.hypot(s.x - c.ai.x, s.z - c.ai.z) < (s.isHidden() ? 2.4 : 1.9)
      );
      if (caughtByOniPlayer || caughtByAlly) {
        const msg = caughtByOniPlayer
          ? 'AI逃走者を捕獲！仲間鬼が増えた！'
          : '仲間鬼がAI逃走者を捕獲して感染させた！';
        this.infectSurvivorEntry(entry, msg);
        this.sendSkillFx({ t: 'skill_fx', kind: 'infect_ai' });
        continue;
      }

      const camDist = Math.hypot(s.x - this.player.x, s.z - this.player.z);
      entry.mesh.update(
        dt,
        s.x,
        s.y,
        s.z,
        s.yaw,
        s.speed,
        s.state === 'HIDE',
        s.flashlightOn,
        this.onlineLocalRole === 'oni' && this.oniPulseActiveTimer > 0 && !s.isHidden(),
        s.snareTimer > 0,
        camDist
      );
    }

    // 仲間AI鬼の更新（全アクティブAI逃走者 ＋ 人間逃走者から最寄り対象を追跡）
    this.allyOrderTimer -= dt;
    const applyOrderSteering = this.allyOrderTimer <= 0;
    if (applyOrderSteering) {
      this.allyOrderTimer = 2.6;
    }

    const humanSnap: PlayerPerceptionSnapshot = {
      x: survivor.x,
      y: survivor.y,
      z: survivor.z,
      isCrouching: survivor.crouching,
      flashlightOn: survivor.flashlightOn,
      noiseLevel: survivor.noiseLevel,
      hidingSpot: survivor.hidden
        ? {
            id: 'online_hide',
            x: survivor.x,
            y: survivor.y,
            z: survivor.z,
            yaw: 0,
            kind: 'garbage',
            label: '物陰',
          }
        : null,
    };

    const currentActiveAi = this.survivors.filter((e) => e.ai.isActive());
    this.onlineAliveCount = 1 + currentActiveAi.length;

    if (this.onlineHumanSurvPrevPos && dt > 0.001) {
      const hvx = (survivor.x - this.onlineHumanSurvPrevPos.x) / dt;
      const hvz = (survivor.z - this.onlineHumanSurvPrevPos.z) / dt;
      if (Math.hypot(hvx, hvz) < 15) {
        this.onlineHumanSurvVel.vx = hvx;
        this.onlineHumanSurvVel.vz = hvz;
      }
    }
    this.onlineHumanSurvPrevPos = { x: survivor.x, z: survivor.z };

    interface AiTargetCandidate {
      key: number;
      isHuman: boolean;
      snap: PlayerPerceptionSnapshot;
      vx: number;
      vz: number;
      maxAssign: number;
      assigned: number;
    }

    const candidates: AiTargetCandidate[] = [];
    if (!survivor.disguised) {
      candidates.push({
        key: -1,
        isHuman: true,
        snap: humanSnap,
        vx: this.onlineHumanSurvVel.vx,
        vz: this.onlineHumanSurvVel.vz,
        maxAssign: 3,
        assigned: 0,
      });
    } else {
      for (const c of this.chasers) {
        if (c.stickyHuman || c.targetingHuman) {
          c.stickyHuman = false;
          c.targetingHuman = false;
        }
      }
    }
    for (const e of currentActiveAi) {
      const prev = this.aiSurvPrevPos.get(e.ai.id);
      let avx = Math.sin(e.ai.yaw) * e.ai.speed;
      let avz = Math.cos(e.ai.yaw) * e.ai.speed;
      if (prev && dt > 0.001) {
        const vx = (e.ai.x - prev.x) / dt;
        const vz = (e.ai.z - prev.z) / dt;
        if (Math.hypot(vx, vz) < 15) {
          avx = vx;
          avz = vz;
        }
      }
      this.aiSurvPrevPos.set(e.ai.id, { x: e.ai.x, z: e.ai.z });
      candidates.push({
        key: e.ai.id,
        isHuman: false,
        snap: e.ai.toPerceptionSnapshot(),
        vx: avx,
        vz: avz,
        maxAssign: 2,
        assigned: 0,
      });
    }

    const dummyPatrolCandidate: AiTargetCandidate = {
      key: -99,
      isHuman: false,
      snap: {
        x: 9999,
        y: 0,
        z: 9999,
        isCrouching: true,
        flashlightOn: false,
        noiseLevel: 0,
        hidingSpot: null,
      },
      vx: 0,
      vz: 0,
      maxAssign: 99,
      assigned: 0,
    };

    const assignedTarget = new Map<number, AiTargetCandidate>();
    const humanCandidate = !survivor.disguised ? candidates[0] : null;
    if (humanCandidate) {
      for (const c of this.chasers) {
        if (
          c.stickyHuman &&
          (c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE') &&
          !humanSnap.hidingSpot &&
          humanCandidate.assigned < humanCandidate.maxAssign
        ) {
          humanCandidate.assigned++;
          assignedTarget.set(c.id, humanCandidate);
        }
      }
    }
    for (const c of this.chasers) {
      if (assignedTarget.has(c.id)) continue;
      let chosen: AiTargetCandidate | null = null;
      let bestOpenDist = Infinity;
      let fallback: AiTargetCandidate = candidates[0] ?? dummyPatrolCandidate;
      let bestAnyDist = Infinity;
      for (const cand of candidates) {
        const d = Math.hypot(cand.snap.x - c.ai.x, cand.snap.z - c.ai.z);
        if (d < bestAnyDist) {
          bestAnyDist = d;
          fallback = cand;
        }
        if (cand.assigned < cand.maxAssign && d < bestOpenDist) {
          bestOpenDist = d;
          chosen = cand;
        }
      }
      const target = chosen ?? fallback;
      target.assigned++;
      assignedTarget.set(c.id, target);
    }

    const roleRankByTarget = new Map<number, number>();
    for (const c of this.chasers) {
      const target = assignedTarget.get(c.id) ?? dummyPatrolCandidate;
      const usedRank = roleRankByTarget.get(target.key) ?? 0;
      roleRankByTarget.set(target.key, usedRank + 1);
      const role: 'direct' | 'flank' = usedRank === 0 ? 'direct' : 'flank';

      if (applyOrderSteering && c.ai.state !== 'CHASE' && c.ai.state !== 'BREACH_HIDE') {
        if (this.oniOrder === 'defend_station') {
          c.ai.steerPatrolToZone(goal.x, goal.z, 12, 42);
        } else if (this.oniOrder === 'regroup') {
          c.ai.steerPatrolToZone(oni.x, oni.z, 8, 28);
        }
      }

      const prevX = c.ai.x;
      const prevZ = c.ai.z;
      const tactical: ChaserTacticalHint = {
        targetVx: target.vx,
        targetVz: target.vz,
        role,
        goalPos: allowStationEscape ? goal : null,
        stickyHuman: target.isHuman,
      };
      c.ai.update(dt, target.snap, tactical);
      c.ai.caughtTriggered = false;
      c.stickyHuman = target.isHuman && (c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE');
      c.targetingHuman = c.stickyHuman;
      const camDist = Math.hypot(c.ai.x - this.player.x, c.ai.z - this.player.z);
      c.stepAccum += Math.hypot(c.ai.x - prevX, c.ai.z - prevZ);
      if (c.stepAccum >= 0.92) {
        c.stepAccum = 0;
        this.footprints?.addStep(c.ai.x, c.ai.y, c.ai.z, c.ai.yaw, false, 1.35);
      }
      if (emitNpcBreath && camDist < 42) {
        this.breaths?.spawn(c.ai.x, c.ai.y + 2.18, c.ai.z, Math.sin(c.ai.yaw), Math.cos(c.ai.yaw));
      }
      c.mesh.update(
        dt,
        c.ai.x,
        c.ai.y,
        c.ai.z,
        c.ai.yaw,
        c.ai.speed,
        c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE',
        target.snap.x,
        target.snap.z,
        c.ai.stunTimer > 0,
        c.ai.alertPauseTimer > 0,
        camDist
      );
    }

    // ニアミス判定（人間鬼 vs 人間逃走者 15m以内・12秒CT）＆最短接近記録
    const humanDist = Math.hypot(oni.x - survivor.x, oni.z - survivor.z);
    if (humanDist < this.onlineMinHumanDist) {
      this.onlineMinHumanDist = humanDist;
    }
    if (humanDist <= 15 && this.nearMissCooldown <= 0) {
      this.nearMissCooldown = 12;
      this.onlineNearMissCount++;
      this.eventMarkers.push({
        x: round2((oni.x + survivor.x) * 0.5),
        z: round2((oni.z + survivor.z) * 0.5),
        kind: 'near_miss',
      });
    }

    // 終盤クライマックス演出（サバイバル残り30秒 / 駅脱出ルールで駅まで70m圏内）
    const dSurvGoal = Math.hypot(survivor.x - goal.x, survivor.z - goal.z);
    const remainingTime = this.onlineConfig.timeLimitSec - this.elapsedSec;
    if (
      !this.onlineFinalPhase &&
      ((this.onlineConfig.rule === 'survival' && remainingTime <= 30) ||
        (this.onlineConfig.rule === 'station' && dSurvGoal <= 70))
    ) {
      this.onlineFinalPhase = true;
      this.sound.playFinalPhaseCue();
      if (this.onlineHostRole === 'survivor') {
        this.player.staminaRegenMultiplier = 1.25;
        this.player.reduceFlashCooldown(4);
        this.ui.showChaseToast('🔥 終盤クライマックス！スタミナ回復UP＆閃光CT短縮！', 'flash', 3.2);
      } else {
        this.ui.showChaseToast('🔥 終盤クライマックス！逃走者を逃がすな！', 'danger', 3.0);
      }
      this.sendSkillFx({ t: 'skill_fx', kind: 'final_phase' });
    }

    // 軌跡記録（0.8sごと）
    this.trailSampleTimer += dt;
    if (this.trailSampleTimer >= 0.8) {
      this.trailSampleTimer = 0;
      this.playerTrail.push({ x: this.player.x, z: this.player.z });
      if (this.onlineGuestNetState) {
        this.onlineGuestTrail.push({ x: this.onlineGuestNetState.x, z: this.onlineGuestNetState.z });
      }
      this.chasers.forEach((c, idx) => {
        this.chaserTrails[idx]?.push({ x: c.ai.x, z: c.ai.z });
      });
      this.survivors.forEach((s, idx) => {
        if (s.ai.isActive()) this.survivorTrails[idx]?.push({ x: s.ai.x, z: s.ai.z });
      });
    }

    // 人間逃走者の捕獲判定＆勝敗判定（鬼変装マスク発動中は仲間AI鬼から捕まらない）
    const humanCatchByOni = Math.hypot(survivor.x - oni.x, survivor.z - oni.z) < (survivor.hidden ? 3.0 : 2.15);
    const humanCatchByAlly =
      !survivor.disguised &&
      this.chasers.some((c) => Math.hypot(survivor.x - c.ai.x, survivor.z - c.ai.z) < (survivor.hidden ? 2.4 : 1.9));
    const survivorCaughtBy = humanCatchByOni ? 'oni' : humanCatchByAlly ? 'ally' : null;
    const survivorAtStation = dSurvGoal <= goalRadius;

    const outcome = evaluateOnlineMatchOutcome({
      rule: this.onlineConfig.rule,
      timeLimitSec: this.onlineConfig.timeLimitSec,
      elapsedSec: this.elapsedSec,
      survivorCaughtBy,
      survivorAtStation,
      survivorHidden: survivor.hidden,
    });
    if (outcome) {
      this.finishOnlineMatchAsHost(outcome.winner, outcome.reason);
      return;
    }

    // 20Hz スナップショット送信（AI逃走者は通常110m以内のみ送り、5Hzごとに全件同期）
    this.onlineNetSyncAccum += dt;
    if (this.onlineNetSyncAccum >= 0.05) {
      this.onlineNetSyncAccum = 0;
      this.worldSnapSeq++;
      const sendFullSurvs = this.worldSnapSeq % 4 === 1;
      const gx = this.onlineGuestNetState?.x ?? this.player.x;
      const gz = this.onlineGuestNetState?.z ?? this.player.z;

      const survSnaps: AiSurvivorSnap[] = this.survivors
        .filter((s) => s.ai.isActive() && (sendFullSurvs || Math.hypot(s.ai.x - gx, s.ai.z - gz) <= 110))
        .map((s) => ({
          id: s.ai.id,
          v: s.ai.id % 8,
          x: round2(s.ai.x),
          y: round2(s.ai.y),
          z: round2(s.ai.z),
          yaw: round2(s.ai.yaw),
          spd: round2(s.ai.speed),
          hd: s.ai.isHidden() ? 1 : 0,
          fl: s.ai.flashlightOn ? 1 : 0,
          sn: s.ai.snareTimer > 0 ? 1 : 0,
        }));
      const chaserSnaps: AiChaserSnap[] = this.chasers.map((c) => ({
        id: c.id,
        x: round2(c.ai.x),
        y: round2(c.ai.y),
        z: round2(c.ai.z),
        yaw: round2(c.ai.yaw),
        spd: round2(c.ai.speed),
        ch: c.ai.state === 'CHASE' || c.ai.state === 'BREACH_HIDE' ? 1 : 0,
        th: c.targetingHuman ? 1 : 0,
        st: c.ai.stunTimer > 0 ? 1 : 0,
        al: c.ai.alertPauseTimer > 0 ? 1 : 0,
      }));

      this.onlineSession.send({
        t: 'world_snap',
        el: round2(this.elapsedSec),
        rem: round2(Math.max(0, this.onlineConfig.timeLimitSec - this.elapsedSec)),
        host: this.buildLocalNetState(),
        survs: survSnaps,
        fullSurvs: sendFullSurvs ? 1 : 0,
        chasers: chaserSnaps,
        oniLv: this.oniLevel,
        oniOrd: this.oniOrder,
        pulseRem: round2(this.oniPulseActiveTimer),
        tpCd: round2(this.oniTeleportCooldown),
        pulseCd: round2(this.oniPulseCooldown),
        beamCd: round2(this.oniBeamCooldown),
        inf: this.infectedCount,
        esc: this.escapedCount,
        alive: this.onlineAliveCount,
        masks: this.maskPickups.filter((m) => m.active).map((m) => m.id),
        wEvt: this.weatherEventKind,
        fin: this.onlineFinalPhase ? 1 : 0,
        gStun: round2(this.onlineGuestStunPending),
        gSnare: round2(this.onlineGuestSnarePending),
        gWarp: round2(this.onlineGuestWarpPending),
      });
      this.onlineGuestStunPending = 0;
      this.onlineGuestSnarePending = 0;
      this.onlineGuestWarpPending = 0;
    }
  }

  private finishOnlineMatchAsHost(winner: 'oni' | 'survivor', reason: OnlineWinReason): void {
    if (this.onlineMatchEnded) return;
    this.onlineMatchEnded = true;
    this.onlineMenuOpen = false;
    this.ui.showPause(false, true);

    const winnerIsHost = winner === this.onlineHostRole;
    const score = this.onlineSession.recordMatchWinner(winnerIsHost);

    const payload = {
      t: 'match_end' as const,
      winner,
      reason,
      elapsedSec: round2(this.elapsedSec),
      infectedCount: this.infectedCount,
      escapedCount: this.escapedCount,
      nearMissCount: this.onlineNearMissCount,
      hostWins: score.hostWins,
      guestWins: score.guestWins,
      minHumanDist: Number.isFinite(this.onlineMinHumanDist) ? round2(this.onlineMinHumanDist) : undefined,
      hostStreak: score.hostStreak,
      guestStreak: score.guestStreak,
      seriesWinner: score.seriesWinner,
      hostTrail: this.playerTrail,
      guestTrail: this.onlineGuestTrail,
      chaserTrails: this.chaserTrails,
      survivorTrails: this.survivorTrails,
      eventMarkers: this.eventMarkers,
    };

    this.onlineSession.setPhase('result');
    this.onlineSession.send(payload);

    if (winner === 'oni') {
      this.enterOnlineTauntPhase(payload);
    } else {
      this.presentOnlineResult(payload);
    }
  }

  private presentOnlineResult(data: {
    winner: 'oni' | 'survivor';
    reason: OnlineWinReason;
    elapsedSec: number;
    infectedCount: number;
    escapedCount: number;
    nearMissCount: number;
    hostWins: number;
    guestWins: number;
    minHumanDist?: number;
    hostStreak?: number;
    guestStreak?: number;
    seriesWinner?: 'host' | 'guest' | null;
    hostTrail: TrailPoint[];
    guestTrail: TrailPoint[];
    chaserTrails: TrailPoint[][];
    survivorTrails: TrailPoint[][];
    eventMarkers: GameEventMarker[];
  }): void {
    this.phase = 'result';
    this.onlineMenuOpen = false;
    this.player?.setOniTauntMode(false);
    this.ui.setOniTauntUi(false);
    this.ui.showPause(false, true);
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    this.sound.updateProximity(0.016, false, 999, 0, false);

    const snap = this.onlineSession.getSnapshot();
    const localWon = data.winner === this.onlineLocalRole;
    if (localWon) {
      this.sound.playStationClearChime();
    } else {
      this.sound.playDefeatCue();
    }

    const highlights = computeMatchHighlights({
      winner: data.winner,
      localRole: this.onlineLocalRole,
      reason: data.reason,
      elapsedSec: data.elapsedSec,
      minHumanDist: data.minHumanDist ?? Infinity,
      flashHits: this.flashHits,
      sightBreaks: this.sightBreaks,
      disguisedSec: this.player.disguisedTotalSec,
      infectedCount: data.infectedCount,
      nearMissCount: data.nearMissCount,
    });

    const localTrail = snap.isHost ? data.hostTrail : data.guestTrail;
    const remoteTrail = snap.isHost ? data.guestTrail : data.hostTrail;
    const opponentRole: PlayerRole = this.onlineLocalRole === 'oni' ? 'survivor' : 'oni';

    this.ui.showResult(
      {
        mode: 'online',
        outcome: data.winner === 'oni' ? 'oni_win' : 'escaped',
        elapsedSec: data.elapsedSec,
        difficulty: 'normal',
        chaserCount: 1 + data.chaserTrails.length,
        startAddress: this.startAddress,
        encounters: this.encounters,
        hides: this.hides,
        flashHits: this.flashHits,
        sightBreaks: this.sightBreaks,
        distanceMeters: this.distanceMeters,
        rank: localWon ? 'S' : 'B',
        isNewBest: false,
        playerTrail: localTrail,
        opponentTrail: remoteTrail,
        chaserTrails: data.chaserTrails,
        survivorTrails: [],
        survivorCount: this.activeSurvivorCount,
        infectedCount: data.infectedCount,
        escapedCount: data.escapedCount,
        eventMarkers: data.eventMarkers,
        online: {
          rule: this.onlineConfig.rule,
          timeLimitSec: this.onlineConfig.timeLimitSec,
          winner: data.winner,
          reason: data.reason,
          localRole: this.onlineLocalRole,
          opponentRole,
          localName: snap.localName,
          opponentName: this.onlineOpponentName,
          isHost: snap.isHost,
          nearMissCount: data.nearMissCount,
          hostWins: data.hostWins,
          guestWins: data.guestWins,
          minHumanDist: data.minHumanDist,
          highlights,
          hostStreak: data.hostStreak,
          guestStreak: data.guestStreak,
          seriesFormat: this.onlineConfig.seriesFormat,
          seriesWinner: data.seriesWinner,
        },
      },
      this.mapData
    );
  }
}
