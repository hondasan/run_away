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
import { SoundEngine } from '../audio/SoundEngine';
import { SnowSystem } from '../effects/SnowSystem';
import { CollisionSystem } from '../physics/CollisionSystem';
import { PlayerController } from '../player/PlayerController';
import {
  computeGameRank,
  DIFFICULTY_CONFIG,
  loadGameSettings,
  recordGameOutcome,
  type Difficulty,
  type GameSettings,
  type SpawnArea,
  type SumikawaMapData,
  type TrailPoint,
} from '../types/map';
import { HudAndScreens } from '../ui/HudAndScreens';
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
    uTime: { value: 0 },
    uChromatic: { value: 0.0012 },
    uGlitch: { value: 0.0 },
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
    uniform float uTime;
    uniform float uChromatic;
    uniform float uGlitch;
    uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec2 uv = vUv;
      float band = sin(uv.y * 140.0 + uTime * 22.0) * sin(uv.y * 17.0 - uTime * 6.0);
      uv.x += band * uGlitch * 0.012;
      vec2 dir = uv - vec2(0.5);
      float dist = length(dir);
      vec2 shift = dir * uChromatic * (0.4 + dist * 1.4);
      float r = texture2D(tDiffuse, uv + shift).r;
      float g = texture2D(tDiffuse, uv).g;
      float b = texture2D(tDiffuse, uv - shift).b;
      vec3 col = vec3(r, g, b);
      float vig = smoothstep(0.98, 0.25, dist);
      col *= mix(1.0 - uVignette, 1.0, vig);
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
  private difficulty: Difficulty = 'normal';
  private spawnArea: SpawnArea = 'random';
  private activeChaserCount = 1;
  private settings: GameSettings = loadGameSettings();
  private chasers: { ai: ChaserAI; mesh: ChaserMesh }[] = [];
  private chaserGltfAsset: GLTF | null = null;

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
  private playerTrail: TrailPoint[] = [];
  private chaserTrails: TrailPoint[][] = [];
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
      onStart: (diff, area, count) => this.startGame(diff, area, count),
      onResume: () => this.resumeFromPause(),
      onRetry: () => this.startGame(this.difficulty, this.spawnArea, this.activeChaserCount),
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
    this.stationCtrl = buildStationAndViaduct(this.scene, this.mapData, this.collision, this.textures);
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
    const maxDpr = settings.quality === 'high' ? (this.isTouchCapable ? 1.35 : 1.75) : 1.0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxDpr));
    this.bloomPass.strength = settings.quality === 'high' ? 0.3 : 0.14;
    this.horrorPass.enabled = settings.quality === 'high';
  }

  private startGame(diff: Difficulty, area: SpawnArea, chaserCount: number): void {
    this.sound.init();
    this.sound.setMasterVolume(this.settings.masterVolume);
    this.difficulty = diff;
    this.spawnArea = area;
    this.activeChaserCount = Math.max(1, Math.min(5, chaserCount));
    const cfg = DIFFICULTY_CONFIG[diff];

    (this.scene.fog as THREE.FogExp2).density = cfg.fogDensity * 1.06;
    this.snow?.dispose(this.scene);
    this.snow = new SnowSystem(this.scene, this.textures.getSnowParticleTexture(), cfg.snowCount);
    this.sound.setWindIntensity(diff === 'nightmare' ? 1.0 : diff === 'hard' ? 0.6 : 0.3);

    for (const c of this.chasers) {
      this.scene.remove(c.mesh.group);
    }
    this.chasers = [];

    const candidates = this.mapData.getSpawnCandidates(320, 920, area);
    const spawnNode = candidates[Math.floor(Math.random() * candidates.length)];
    const goal = this.mapData.getGoalPosition();

    const nb = spawnNode.neighbors.length > 0 ? this.navGraph.nodes[spawnNode.neighbors[0]] : null;
    const initialYaw = nb ? Math.atan2(-(nb.x - spawnNode.x), -(nb.z - spawnNode.z)) : Math.random() * Math.PI * 2;
    this.player.spawn(spawnNode.x, spawnNode.z, initialYaw);
    this.prevPlayerX = spawnNode.x;
    this.prevPlayerZ = spawnNode.z;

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
      this.chasers.push({ ai, mesh });
    }

    this.elapsedSec = 0;
    this.startAddress = this.mapData.getAddressLabel(spawnNode.x, spawnNode.z);
    this.encounters = 0;
    this.hides = 0;
    this.flashHits = 0;
    this.sightBreaks = 0;
    this.distanceMeters = 0;
    this.cuckooTimer = 0;
    this.directorCalmTimer = 0;
    this.trailSampleTimer = 0;
    this.playerTrail = [{ x: spawnNode.x, z: spawnNode.z }];
    this.chaserTrails = this.chasers.map((c) => [{ x: c.ai.x, z: c.ai.z }]);
    this.jumpscareTarget = null;

    this.phase = 'playing';
    this.ui.showPlaying(this.startAddress);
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
    this.player.triggerCameraShake(0.05, 0.25);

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

  private updatePlaying(dt: number): void {
    this.elapsedSec += dt;
    const cfg = DIFFICULTY_CONFIG[this.difficulty];

    let nearestDist = Infinity;
    let nearestChaser: ChaserAI | null = null;
    let anyChasing = false;
    let anyMoving = false;
    let anySeeing = false;
    let anyStunned = false;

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

    this.player.update(dt, nearestDist, cfg.flickerOnNear);
    this.distanceMeters += Math.hypot(this.player.x - this.prevPlayerX, this.player.z - this.prevPlayerZ);
    this.prevPlayerX = this.player.x;
    this.prevPlayerZ = this.player.z;
    this.sound.updateBreathPant(dt, this.player.stamina, this.player.isSprinting);

    const snap = this.getPlayerSnapshot();

    for (const c of this.chasers) {
      c.ai.update(dt, snap);
      if (c.ai.justSpotted) {
        this.encounters++;
        this.player.triggerAdrenaline(2.0);
        this.player.triggerCameraShake(0.08, 0.35);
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

    this.trailSampleTimer += dt;
    if (this.trailSampleTimer >= 0.5) {
      this.trailSampleTimer = 0;
      this.playerTrail.push({ x: this.player.x, z: this.player.z });
      this.chasers.forEach((c, idx) => {
        this.chaserTrails[idx]?.push({ x: c.ai.x, z: c.ai.z });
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
      this.player.flashlightOn,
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

    // 恐怖度に応じたポストプロセス（色収差・VHS走査ジッター・周辺減光）
    const terror = nearestDist < 34 ? Math.max(0, 1 - nearestDist / 34) : 0;
    this.horrorPass.uniforms.uTime.value = this.elapsedSec;
    this.horrorPass.uniforms.uChromatic.value = 0.001 + terror * (anyChasing ? 0.0065 : 0.003);
    this.horrorPass.uniforms.uGlitch.value = anyChasing ? 0.25 + terror * 0.65 : terror * 0.15;
    this.horrorPass.uniforms.uVignette.value = 0.36 + terror * 0.28;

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

    const nearbyHide = this.player.hidingSpot ? null : this.player.getNearestHidingSpot(3.0);
    const location = this.mapData.getLocationContext(this.player.x, this.player.z);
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
      anyStunned
    );

    const goal = this.stationCtrl.goalPosition;
    const distToGoal = Math.hypot(this.player.x - goal.x, this.player.z - goal.z);
    if (distToGoal <= this.stationCtrl.goalRadius && !this.player.hidingSpot) {
      this.finishGame('escaped');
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

  private finishGame(outcome: 'escaped' | 'caught'): void {
    this.phase = 'result';
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    if (outcome === 'escaped') {
      this.sound.playStationClearChime();
    }
    this.sound.updateProximity(0.016, false, 999, 0, false);

    const isNewBest = recordGameOutcome(this.difficulty, this.elapsedSec, outcome);
    const rank = computeGameRank(
      outcome,
      this.elapsedSec,
      this.difficulty,
      this.activeChaserCount,
      this.encounters
    );

    this.ui.showResult(
      {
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
      },
      this.mapData
    );
  }
}
