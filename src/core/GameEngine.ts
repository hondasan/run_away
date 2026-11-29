import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ChaserAI } from '../ai/ChaserAI';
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
import { PlayerController } from '../player/PlayerController';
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
  type SpawnArea,
  type SumikawaMapData,
  type TrailPoint,
} from '../types/map';
import { HudAndScreens, type OniHudState } from '../ui/HudAndScreens';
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

type EnginePhase = 'loading' | 'title' | 'playing' | 'paused' | 'jumpscare' | 'result';

export class GameEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly horrorPass: ShaderPass;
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

  private phase: EnginePhase = 'loading';
  private mode: GameMode = 'escape';
  private difficulty: Difficulty = 'normal';
  private spawnArea: SpawnArea = 'random';
  private activeChaserCount = 1;
  private activeSurvivorCount = 5;
  private settings: GameSettings = loadGameSettings();
  private chasers: { ai: ChaserAI; mesh: ChaserMesh; stepAccum: number }[] = [];
  private survivors: { ai: SurvivorAI; mesh: SurvivorMesh; stepAccum: number }[] = [];
  private chaserGltfAsset: GLTF | null = null;
  private playerGltfAsset: GLTF | null = null;
  private footprints: FootprintSystem | null = null;
  private breaths: BreathSystem | null = null;
  private oniBeamEffect: OniBeamEffect | null = null;
  private survivorLightPool: THREE.PointLight[] = [];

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
          this.phase = 'paused';
          this.ui.showPause(true);
        }
      },
      onSettingsChange: (s) => this.applySettings(s),
      onTouchMove: (x, y) => this.player?.setVirtualMove(x, y),
      onTouchLook: (dx, dy) => this.player?.applyLookDelta(dx, dy),
      onTouchSprintChange: (active) => this.player?.setTouchSprint(active),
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

    this.bindEvents();
  }

  public async init(): Promise<void> {
    this.ui.setLoadingStatus('澄川（1〜6条・澄川5条含む）実測データを読み込み中...');
    const res = await fetch(`${import.meta.env.BASE_URL}data/sumikawa-map.json`);
    if (!res.ok) {
      throw new Error(`マップデータの読み込みに失敗しました: HTTP ${res.status}`);
    }
    const raw = (await res.json()) as SumikawaMapData;

    this.ui.setLoadingStatus('Blender 3Dモデルと実写建物テクスチャを読み込み中...');
    const [assets] = await Promise.all([
      loadGameAssets(import.meta.env.BASE_URL),
      this.textures.loadPhotorealBuildingTextures(import.meta.env.BASE_URL),
    ]);
    this.chaserGltfAsset = assets.chaser;
    this.playerGltfAsset = assets.player;

    this.ui.setLoadingStatus('札幌市南区澄川の3D地形と街並みを構築中...');
    this.mapData = new MapData(raw);
    this.collision = new CollisionSystem(this.mapData);
    this.navGraph = new NavGraph(raw.navNodes);

    this.setupWinterNightSkyAndEnv();

    // 真冬の深夜ホラーライティング（冷たい月明かり＋深い青闇）
    const hemi = new THREE.HemisphereLight(0x3d5c8a, 0x111a29, 0.48);
    const moon = new THREE.DirectionalLight(0x8ab4eb, 0.32);
    moon.position.set(-95, 130, -70);
    this.scene.add(hemi, moon);

    buildTerrain(this.scene, this.mapData, this.textures);
    buildBuildings(this.scene, this.mapData, this.textures, assets.buildingParts);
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
    this.applySettings(this.settings);

    this.ui.initMapData(this.mapData);
    this.snow = new SnowSystem(this.scene, this.textures.getSnowParticleTexture(), 3800);
    this.footprints = new FootprintSystem(this.scene);
    this.breaths = new BreathSystem(this.scene);
    this.oniBeamEffect = new OniBeamEffect(this.scene);
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffeacc, 0, 13.5, 1.7);
      this.scene.add(l);
      this.survivorLightPool.push(l);
    }

    this.phase = 'title';
    this.ui.showTitle();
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

  private applySettings(settings: GameSettings): void {
    this.settings = settings;
    this.sound.setMasterVolume(settings.masterVolume);
    this.player?.setSensitivityMultiplier(settings.mouseSensitivity);
    this.player?.setCameraShakeEnabled(settings.cameraShake === 'mild');
    const maxDpr = settings.quality === 'high' ? (this.isTouchCapable ? 1.35 : 1.75) : 1.0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxDpr));
    this.bloomPass.strength = settings.quality === 'high' ? 0.3 : 0.14;
    this.horrorPass.enabled = settings.quality === 'high';
  }

  private startGame(mode: GameMode, diff: Difficulty, area: SpawnArea, count: number): void {
    this.sound.init();
    this.sound.setMasterVolume(this.settings.masterVolume);
    this.mode = mode;
    this.difficulty = diff;
    this.spawnArea = area;
    const cfg = DIFFICULTY_CONFIG[diff];

    (this.scene.fog as THREE.FogExp2).density = (mode === 'oni' ? 0.017 : cfg.fogDensity) * 1.06;
    this.snow?.dispose(this.scene);
    this.snow = new SnowSystem(this.scene, this.textures.getSnowParticleTexture(), cfg.snowCount);
    this.footprints?.clear();
    this.breaths?.clear();
    this.sound.setWindIntensity(diff === 'nightmare' ? 1.0 : diff === 'hard' ? 0.6 : 0.3);

    for (const c of this.chasers) {
      this.scene.remove(c.mesh.group);
    }
    this.chasers = [];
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
        this.chasers.push({ ai, mesh, stepAccum: 0 });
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

    this.phase = 'playing';
    this.ui.showPlaying(this.startAddress, mode);
    this.requestPointerLock();
  }

  private resumeFromPause(): void {
    if (this.phase !== 'paused') return;
    this.phase = 'playing';
    this.ui.showPause(false);
    this.requestPointerLock();
  }

  private returnToTitle(): void {
    this.phase = 'title';
    for (const c of this.chasers) {
      this.scene.remove(c.mesh.group);
    }
    this.chasers = [];
    for (const s of this.survivors) {
      this.scene.remove(s.mesh.group);
    }
    this.survivors = [];
    this.footprints?.clear();
    this.breaths?.clear();
    for (const l of this.survivorLightPool) l.intensity = 0;
    this.sound.updateProximity(0.016, false, 999, 0, false);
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
        this.phase = 'paused';
        this.ui.showPause(true);
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (this.phase === 'playing') {
        this.player.handleMouseMove(e.movementX, e.movementY, this.isDraggingLook);
      }
    });

    this.renderer.domElement.addEventListener('mousedown', () => {
      if (this.phase === 'playing' && document.pointerLockElement !== this.renderer.domElement) {
        this.isDraggingLook = true;
      }
    });

    window.addEventListener('mouseup', () => {
      this.isDraggingLook = false;
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (this.phase === 'playing') {
          this.phase = 'paused';
          this.ui.showPause(true);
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
      if (this.phase === 'playing') {
        if (e.code === 'KeyM') {
          this.ui.cycleMapMode();
        }
        this.player.handleKeyDown(e.code);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (this.phase === 'playing') {
        this.player.handleKeyUp(e.code);
      }
    });

    this.renderer.domElement.addEventListener('click', () => {
      if (this.phase === 'playing' || this.phase === 'paused') {
        if (this.phase === 'paused') this.resumeFromPause();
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

  private loop(now: number): void {
    requestAnimationFrame((t) => this.loop(t));
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    if (this.phase === 'title') {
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
      this.composer.render();
      return;
    }

    if (this.phase === 'playing') {
      this.updatePlaying(dt);
    } else if (this.phase === 'jumpscare') {
      this.updateJumpscare(dt);
    }

    this.skyDome?.position.copy(this.camera.position);
    this.composer.render();
  }

  private handleFlashStrobe(): void {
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
    if (this.mode !== 'oni' || this.phase !== 'playing') return;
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
    if (this.mode !== 'oni' || this.phase !== 'playing') return;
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
    if (this.mode !== 'oni' || this.phase !== 'playing') return;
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
    if (this.mode !== 'oni' || this.phase !== 'playing') return;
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

    const skinPbr = this.textures.getChaserSkinPBR();
    const oniCfg = {
      ...DIFFICULTY_CONFIG.hard,
      chaserWalkSpeed: 3.9,
      chaserChaseSpeed: 6.35,
      visionRange: 30,
      hearingRunRange: 32,
    };
    const ai = new ChaserAI(s.x, s.z, this.mapData, this.navGraph, this.collision, oniCfg);
    const mesh = new ChaserMesh(skinPbr, this.chaserGltfAsset);
    this.scene.add(mesh.group);
    this.chasers.push({ ai, mesh, stepAccum: 0 });
    this.chaserTrails.push([{ x: s.x, z: s.z }]);
    this.sound.playInfectionConvert();

    const prevLevel = this.oniLevel;
    this.oniLevel = 1 + this.infectedCount;
    this.player.setOniSpeedMultiplier(Math.min(1.18, 1 + (this.oniLevel - 1) * 0.045));
    if (this.oniLevel > prevLevel) {
      this.sound.playOniLevelUp();
      if (this.oniLevel === 2) {
        this.ui.showChaseToast('感染Lv.2 到達！[F] 呪縛ビーム解放！', 'danger', 2.9);
        return;
      }
      if (this.oniLevel === 4) {
        this.ui.showChaseToast('感染Lv.4 覚醒！[F] ビームが直撃即感染に進化！', 'danger', 3.1);
        return;
      }
    }
    this.ui.showChaseToast(toastMsg, 'safe', 2.6);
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

    if (!this.player.hidingSpot && stepDelta > 0.001) {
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

    const nearbyHide = this.mode === 'escape' && !this.player.hidingSpot ? this.player.getNearestHidingSpot(3.0) : null;
    const location = this.mapData.getLocationContext(this.player.x, this.player.z);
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
      oniHud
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

  private updateJumpscare(dt: number): void {
    this.jumpscareTimer -= dt;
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
}
