import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { DISGUISE_MASK_DURATION_SEC } from '../online/OnlineTypes';
import type { CollisionSystem } from '../physics/CollisionSystem';
import type { HidingSpotData, SprintMode } from '../types/map';
import type { MapData } from '../world/MapData';
import { createWornDisguiseGroup } from '../core/DisguiseMaskBuilder';

export type ViewMode = 'fps' | 'tps';
export type PlayerRole = 'survivor' | 'oni';

/**
 * タッチスワイプの速度に応じた動的感度カーブ（ゆっくり精密・素早く大きく旋回）。
 */
export function computeTouchLookAccel(dx: number, dy: number): number {
  const mag = Math.hypot(dx, dy);
  return 0.72 + Math.min(1.13, mag * 0.055);
}

export interface PlayerCallbacks {
  onFootstep?: (isSprinting: boolean, isCrouching: boolean) => void;
  onFlashlightToggle?: (on: boolean) => void;
  onFlashStrobe?: () => void;
  onOniTeleport?: () => void;
  onOniPulse?: () => void;
  onOniBeam?: () => void;
  onOniOrderCycle?: () => void;
  onDisguiseActivate?: () => void;
  onEnterHide?: (spot: HidingSpotData) => void;
  onExitHide?: () => void;
  onViewModeChange?: (mode: ViewMode) => void;
}

export class PlayerController {
  public role: PlayerRole = 'survivor';
  public x = 0;
  public y = 0;
  public z = 0;
  public yaw = 0;
  public pitch = 0;
  public stamina = 100;
  public isCrouching = false;
  public isSprinting = false;
  public flashlightOn = true;
  public viewMode: ViewMode = 'fps';
  public hidingSpot: HidingSpotData | null = null;
  public noiseLevel = 0;
  public speed = 0;
  public adrenalineTimer = 0;
  public flashCooldown = 0;
  public readonly flashMaxCooldown = 25;
  public oniStunTimer = 0;
  public warpLockTimer = 0;
  public snareTimer = 0;
  public hasDisguiseMask = false;
  public disguiseTimer = 0;
  public disguisedTotalSec = 0;
  public staminaRegenMultiplier = 1.0;
  private oniSpeedMult = 1.0;
  private shadowEnabled = true;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly mapData: MapData;
  private readonly collision: CollisionSystem;
  private readonly hidingSpots: HidingSpotData[];
  private readonly callbacks: PlayerCallbacks;

  private readonly keys = new Set<string>();
  private readonly playerGroup: THREE.Group;
  private readonly oniGroup: THREE.Group;
  private readonly wornDisguiseGroup: THREE.Group;
  private leftArm?: THREE.Group;
  private rightArm?: THREE.Group;
  private leftLeg?: THREE.Group;
  private rightLeg?: THREE.Group;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private activeActionName = '';
  private oniMixer: THREE.AnimationMixer | null = null;
  private readonly oniActions = new Map<string, THREE.AnimationAction>();
  private oniActiveActionName = '';
  private oniModelLoaded = false;
  private readonly spotLight: THREE.SpotLight;
  private readonly spotTarget: THREE.Object3D;
  private readonly beamCone: THREE.Mesh;
  private readonly breathPuff: THREE.Mesh;
  private readonly tpsRimLight: THREE.PointLight;
  private readonly oniVisionLight: THREE.PointLight;

  private pointerLocked = false;
  private exhausted = false;
  private bobPhase = 0;
  private idleBreathTime = 0;
  private lastStepCycle = 0;
  private hideBaseYaw = 0;
  private walkAnimTime = 0;
  private flickerTimer = 0;
  private breathTimer = 0;
  private flashBurstTimer = 0;
  private sensitivityMult = 1.0;
  private shakeTimer = 0;
  private shakeDuration = 0.001;
  private shakeIntensity = 0;
  private cameraShakeEnabled = true;
  private virtualMoveX = 0;
  private virtualMoveY = 0;
  private touchSprintActive = false;
  private touchCrouchActive = false;
  private sprintMode: SprintMode = 'hold';
  private pcSprintToggled = false;
  private quickTurnRemaining = 0;
  private oniTauntCrouchEnabled = false;

  constructor(
    camera: THREE.PerspectiveCamera,
    scene: THREE.Scene,
    mapData: MapData,
    collision: CollisionSystem,
    hidingSpots: HidingSpotData[],
    callbacks: PlayerCallbacks = {},
    playerGltf?: GLTF | null
  ) {
    this.camera = camera;
    this.mapData = mapData;
    this.collision = collision;
    this.hidingSpots = hidingSpots;
    this.callbacks = callbacks;

    this.camera.rotation.order = 'YXZ';

    // 懐中電灯（SpotLight + 柔らかなボリューメトリック光錐）
    this.spotLight = new THREE.SpotLight(0xfff4de, 44, 68, Math.PI / 5.0, 0.62, 1.85);
    this.spotLight.castShadow = true;
    this.spotLight.shadow.mapSize.set(1024, 1024);
    this.spotLight.shadow.camera.near = 0.4;
    this.spotLight.shadow.camera.far = 62;
    this.spotTarget = new THREE.Object3D();
    scene.add(this.spotLight, this.spotTarget);
    this.spotLight.target = this.spotTarget;

    const coneGeo = new THREE.ConeGeometry(1.75, 7.6, 24, 1, true);
    coneGeo.translate(0, -3.8, 0);
    coneGeo.rotateX(-Math.PI / 2); // Mesh.lookAt() は +Z をターゲットへ向けるため -PI/2 で底面を +Z 側へ配置
    const coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      uniforms: {
        uColor: { value: new THREE.Color(0xfff1d0) },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPos.xyz;
          vNormalView = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          float edge = pow(abs(dot(normalize(vNormalView), normalize(vViewPos))), 2.2);
          float axial = smoothstep(0.0, 0.25, 1.0 - vUv.y) * smoothstep(0.0, 0.85, vUv.y);
          float alpha = edge * axial * 0.075;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    this.beamCone = new THREE.Mesh(coneGeo, coneMat);
    scene.add(this.beamCone);

    // 寒い真冬の白い息は GameEngine 側のソフト霧パーティクル (BreathSystem) に統合し、ここは非表示にする
    const breathGeo = new THREE.BufferGeometry();
    const breathMat = new THREE.MeshBasicMaterial({ visible: false });
    this.breathPuff = new THREE.Mesh(breathGeo, breathMat);
    this.breathPuff.visible = false;

    // TPS プレイヤーモデル（Blender リグ付き GLB 優先 + 手続き型フォールバック）
    this.playerGroup = new THREE.Group();
    if (playerGltf) {
      const modelRoot = SkeletonUtils.clone(playerGltf.scene);
      modelRoot.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      this.playerGroup.add(modelRoot);
      this.mixer = new THREE.AnimationMixer(modelRoot);
      for (const clip of playerGltf.animations) {
        this.actions.set(clip.name, this.mixer.clipAction(clip));
      }
      const initial = this.actions.get('Idle') ?? this.actions.values().next().value;
      if (initial) {
        initial.play();
        this.activeActionName = initial.getClip().name;
      }
    } else {
      const jacketMat = new THREE.MeshStandardMaterial({ color: 0x2f4966, roughness: 0.62 });
      const stripeMat = new THREE.MeshStandardMaterial({
        color: 0xd8e4f2,
        emissive: new THREE.Color(0x283848),
        roughness: 0.3,
      });
      const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.8 });
      const bootMat = new THREE.MeshStandardMaterial({ color: 0x2e231c, roughness: 0.72 });
      const gloveMat = new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.85 });
      const skinMat = new THREE.MeshStandardMaterial({ color: 0xd9b39c, roughness: 0.65 });
      const hatMat = new THREE.MeshStandardMaterial({ color: 0x993038, roughness: 0.88 });
      const scarfMat = new THREE.MeshStandardMaterial({ color: 0xcfd9e6, roughness: 0.9 });

      const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.42, 8, 14), jacketMat);
      torso.scale.set(1.15, 1.0, 0.78);
      torso.position.y = 1.15;
      torso.castShadow = true;
      this.playerGroup.add(torso);

      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.255, 0.255, 0.055, 14), stripeMat);
      stripe.scale.set(1.02, 1, 0.72);
      stripe.position.y = 1.24;
      this.playerGroup.add(stripe);

      const scarfRing = new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.05, 8, 14), scarfMat);
      scarfRing.rotation.x = Math.PI / 2;
      scarfRing.position.y = 1.5;
      const scarfTail = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.26, 4, 8), scarfMat);
      scarfTail.rotation.x = 0.22;
      scarfTail.position.set(0.07, 1.34, 0.17);
      this.playerGroup.add(scarfRing, scarfTail);

      const head = new THREE.Mesh(new THREE.SphereGeometry(0.148, 16, 12), skinMat);
      head.position.y = 1.67;
      head.castShadow = true;
      this.playerGroup.add(head);

      const beanie = new THREE.Mesh(
        new THREE.SphereGeometry(0.158, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.62),
        hatMat
      );
      beanie.position.y = 1.69;
      const hatRim = new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.032, 8, 16), hatMat);
      hatRim.rotation.x = Math.PI / 2;
      hatRim.position.y = 1.7;
      const pom = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), scarfMat);
      pom.position.set(0, 1.86, 0.03);
      this.playerGroup.add(beanie, hatRim, pom);

      this.leftArm = new THREE.Group();
      this.leftArm.position.set(-0.29, 1.43, 0);
      const lArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.42, 6, 10), jacketMat);
      lArmMesh.position.y = -0.24;
      lArmMesh.castShadow = true;
      const lGlove = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), gloveMat);
      lGlove.position.y = -0.5;
      this.leftArm.add(lArmMesh, lGlove);
      this.playerGroup.add(this.leftArm);

      this.rightArm = new THREE.Group();
      this.rightArm.position.set(0.29, 1.43, 0);
      const rArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.42, 6, 10), jacketMat);
      rArmMesh.position.y = -0.24;
      rArmMesh.castShadow = true;
      const rGlove = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), gloveMat);
      rGlove.position.y = -0.5;
      const torch = new THREE.Mesh(
        new THREE.CylinderGeometry(0.028, 0.035, 0.22, 10),
        new THREE.MeshStandardMaterial({ color: 0x22262d, metalness: 0.7 })
      );
      torch.rotation.x = Math.PI / 2;
      torch.position.set(0, -0.52, -0.1);
      this.rightArm.add(rArmMesh, rGlove, torch);
      this.playerGroup.add(this.rightArm);

      this.leftLeg = new THREE.Group();
      this.leftLeg.position.set(-0.125, 0.82, 0);
      const lLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.56, 6, 10), pantsMat);
      lLegMesh.position.y = -0.34;
      lLegMesh.castShadow = true;
      const lBoot = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.24), bootMat);
      lBoot.position.set(0, -0.74, -0.03);
      this.leftLeg.add(lLegMesh, lBoot);
      this.playerGroup.add(this.leftLeg);

      this.rightLeg = new THREE.Group();
      this.rightLeg.position.set(0.125, 0.82, 0);
      const rLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.56, 6, 10), pantsMat);
      rLegMesh.position.y = -0.34;
      rLegMesh.castShadow = true;
      const rBoot = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.24), bootMat);
      rBoot.position.set(0, -0.74, -0.03);
      this.rightLeg.add(rLegMesh, rBoot);
      this.playerGroup.add(this.rightLeg);
    }

    this.wornDisguiseGroup = createWornDisguiseGroup();
    this.wornDisguiseGroup.rotation.y = Math.PI;
    this.playerGroup.add(this.wornDisguiseGroup);

    this.playerGroup.visible = false;
    scene.add(this.playerGroup);

    this.oniGroup = new THREE.Group();
    this.oniGroup.visible = false;
    scene.add(this.oniGroup);

    // TPS 時に人物・鬼の輪郭が暗い雪道で潰れないよう背面から照らす月光リムライト
    this.tpsRimLight = new THREE.PointLight(0xa2c4ff, 0, 4.2, 1.5);
    scene.add(this.tpsRimLight);

    // 鬼モード専用：夜目が効くわずかな寒色夜間視界ライト
    this.oniVisionLight = new THREE.PointLight(0x7ca2e6, 0, 26, 1.45);
    scene.add(this.oniVisionLight);
  }

  public setRole(role: PlayerRole, chaserGltf?: GLTF | null): void {
    this.role = role;
    this.oniStunTimer = 0;
    if (role === 'oni' && !this.oniModelLoaded) {
      this.oniModelLoaded = true;
      if (chaserGltf) {
        const root = SkeletonUtils.clone(chaserGltf.scene);
        root.rotation.y = Math.PI; // Blender +Y -> Three -Z のため -Z（player前進方向）へ合わせる
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            m.castShadow = true;
            m.receiveShadow = true;
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            for (const mat of mats) {
              if (mat instanceof THREE.MeshStandardMaterial) {
                mat.envMapIntensity = 1.65;
              }
            }
          }
        });
        this.oniGroup.add(root);
        this.oniMixer = new THREE.AnimationMixer(root);
        for (const clip of chaserGltf.animations) {
          this.oniActions.set(clip.name, this.oniMixer.clipAction(clip));
        }
        const initial = this.oniActions.get('Walk') ?? this.oniActions.values().next().value;
        if (initial) {
          initial.play();
          this.oniActiveActionName = initial.getClip().name;
        }
      } else {
        const body = new THREE.Mesh(
          new THREE.CapsuleGeometry(0.32, 1.15, 6, 10),
          new THREE.MeshStandardMaterial({ color: 0x262b4a, roughness: 0.6 })
        );
        body.position.y = 1.05;
        const head = new THREE.Mesh(
          new THREE.SphereGeometry(0.42, 16, 12),
          new THREE.MeshStandardMaterial({ color: 0x5c64a8, roughness: 0.35 })
        );
        head.position.y = 2.25;
        this.oniGroup.add(body, head);
      }
    }
  }

  public teleportTo(x: number, z: number, facingYaw?: number): void {
    this.x = x;
    this.z = z;
    this.y = this.mapData.getElevation(x, z);
    if (facingYaw !== undefined) this.yaw = facingYaw;
    this.pitch = 0;
    this.hidingSpot = null;
    this.triggerCameraShake(0.032, 0.2);
    this.syncVisuals(999, false, 0.016);
  }

  public applyWarpLock(durationSec: number): void {
    this.warpLockTimer = Math.max(this.warpLockTimer, durationSec);
    this.isSprinting = false;
    this.speed = 0;
  }

  public setOniSpeedMultiplier(mult: number): void {
    this.oniSpeedMult = Math.max(1.0, Math.min(1.4, mult));
  }

  public applyStun(durationSec: number): void {
    this.oniStunTimer = Math.max(this.oniStunTimer, durationSec);
    this.triggerCameraShake(0.04, 0.25);
  }

  public applySnare(durationSec: number): void {
    this.snareTimer = Math.max(this.snareTimer, durationSec);
    this.isSprinting = false;
    if (this.hidingSpot) {
      const spot = this.hidingSpot;
      this.hidingSpot = null;
      const outX = spot.x + Math.sin(spot.yaw) * 1.4;
      const outZ = spot.z + Math.cos(spot.yaw) * 1.4;
      const resolved = this.collision.resolveMovement(this.x, this.z, outX, outZ, 0.42);
      this.x = resolved.x;
      this.z = resolved.z;
      this.y = this.mapData.getElevation(this.x, this.z);
      this.flashlightOn = true;
      this.callbacks.onExitHide?.();
    }
    this.triggerCameraShake(0.042, 0.28);
  }

  public setShadowConfig(enabled: boolean, mapSize = 512, far = 40): void {
    this.shadowEnabled = enabled;
    if (!enabled) {
      this.spotLight.castShadow = false;
      return;
    }
    const curSize = this.spotLight.shadow.mapSize.width;
    if (curSize !== mapSize) {
      this.spotLight.shadow.mapSize.set(mapSize, mapSize);
      if (this.spotLight.shadow.map) {
        this.spotLight.shadow.map.dispose();
        this.spotLight.shadow.map = null;
      }
    }
    this.spotLight.shadow.camera.far = far;
    this.spotLight.shadow.camera.updateProjectionMatrix();
  }

  public spawn(x: number, z: number, facingYaw: number): void {
    this.x = x;
    this.z = z;
    this.y = this.mapData.getElevation(x, z);
    this.yaw = facingYaw;
    this.pitch = 0;
    this.stamina = 100;
    this.exhausted = false;
    this.isCrouching = false;
    this.isSprinting = false;
    this.flashlightOn = true;
    this.hidingSpot = null;
    this.noiseLevel = 0;
    this.speed = 0;
    this.adrenalineTimer = 0;
    this.flashCooldown = 0;
    this.flashBurstTimer = 0;
    this.oniStunTimer = 0;
    this.warpLockTimer = 0;
    this.snareTimer = 0;
    this.oniSpeedMult = 1.0;
    this.staminaRegenMultiplier = 1.0;
    this.hasDisguiseMask = false;
    this.disguiseTimer = 0;
    this.disguisedTotalSec = 0;
    this.wornDisguiseGroup.visible = false;
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.touchSprintActive = false;
    this.touchCrouchActive = false;
    this.pcSprintToggled = false;
    this.quickTurnRemaining = 0;
    this.oniTauntCrouchEnabled = false;
    this.keys.clear();
    this.syncVisuals(999, false, 0.016);
  }

  public get isExhausted(): boolean {
    return this.exhausted;
  }

  public giveDisguiseMask(): void {
    this.hasDisguiseMask = true;
  }

  public activateDisguiseMask(): boolean {
    if (this.role !== 'survivor' || !this.hasDisguiseMask || this.disguiseTimer > 0) return false;
    this.hasDisguiseMask = false;
    this.disguiseTimer = DISGUISE_MASK_DURATION_SEC;
    this.callbacks.onDisguiseActivate?.();
    return true;
  }

  public reduceFlashCooldown(sec: number): void {
    this.flashCooldown = Math.max(0, this.flashCooldown - Math.max(0, sec));
  }

  public setOniTauntMode(enabled: boolean): void {
    this.oniTauntCrouchEnabled = enabled;
    if (!enabled && this.role === 'oni') {
      this.isCrouching = false;
      this.touchCrouchActive = false;
      this.oniGroup.scale.y = 1.0;
    }
  }

  public setPointerLocked(locked: boolean): void {
    this.pointerLocked = locked;
    if (!locked) {
      this.keys.clear();
      this.pcSprintToggled = false;
    }
  }

  public setVirtualMove(x: number, y: number): void {
    this.virtualMoveX = Math.max(-1, Math.min(1, x));
    this.virtualMoveY = Math.max(-1, Math.min(1, y));
  }

  public setTouchSprint(active: boolean): void {
    this.touchSprintActive = active;
  }

  public setTouchAutoSprint(_active: boolean): void {
    // スティック自動ダッシュは廃止（歩き専用）
  }

  public toggleTouchSprint(): boolean {
    this.touchSprintActive = !this.touchSprintActive;
    return this.touchSprintActive;
  }

  public setSprintMode(mode: SprintMode): void {
    this.sprintMode = mode;
    this.pcSprintToggled = false;
  }

  public recoverStamina(amount: number): void {
    this.stamina = Math.min(100, this.stamina + Math.max(0, amount));
    this.exhausted = false;
  }

  public triggerQuickTurn(): void {
    if (this.hidingSpot || this.quickTurnRemaining > 0.02) return;
    this.quickTurnRemaining = Math.PI;
  }

  public toggleTouchCrouch(): boolean {
    this.touchCrouchActive = !this.touchCrouchActive;
    return this.touchCrouchActive;
  }

  public toggleFlashlight(): void {
    if (this.role === 'oni') return;
    if (!this.hidingSpot) {
      this.flashlightOn = !this.flashlightOn;
      this.callbacks.onFlashlightToggle?.(this.flashlightOn);
    }
  }

  public toggleViewMode(): void {
    if (!this.hidingSpot) {
      this.viewMode = this.viewMode === 'fps' ? 'tps' : 'fps';
      this.callbacks.onViewModeChange?.(this.viewMode);
    }
  }

  public triggerAdrenaline(durationSec = 2.0): void {
    this.adrenalineTimer = Math.max(this.adrenalineTimer, durationSec);
    this.exhausted = false;
  }

  public triggerFlashStrobe(): boolean {
    if (this.hidingSpot || this.flashCooldown > 0) return false;
    this.flashCooldown = this.flashMaxCooldown;
    this.flashBurstTimer = 0.42;
    this.flashlightOn = true;
    this.callbacks.onFlashStrobe?.();
    return true;
  }

  public setSensitivityMultiplier(mult: number): void {
    this.sensitivityMult = Math.max(0.4, Math.min(2.2, mult));
  }

  public setFlashlightCookie(tex: THREE.Texture): void {
    this.spotLight.map = tex;
  }

  public setCameraShakeEnabled(enabled: boolean): void {
    this.cameraShakeEnabled = enabled;
    if (!enabled) {
      this.shakeTimer = 0;
      this.shakeIntensity = 0;
    }
  }

  public triggerCameraShake(intensity: number, duration: number): void {
    if (!this.cameraShakeEnabled) return;
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
    this.shakeDuration = Math.max(0.05, duration);
    this.shakeTimer = Math.max(this.shakeTimer, duration);
  }

  public applyLookDelta(dx: number, dy: number): void {
    const accel = computeTouchLookAccel(dx, dy);
    const sens = 0.0042 * this.sensitivityMult * accel;
    this.yaw -= dx * sens;
    this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - dy * sens));
    if (this.hidingSpot) {
      const diff = normalizeAngle(this.yaw - this.hideBaseYaw);
      const clamped = Math.max(-0.78, Math.min(0.78, diff));
      this.yaw = this.hideBaseYaw + clamped;
      this.pitch = Math.max(-0.55, Math.min(0.55, this.pitch));
    }
  }

  public handleKeyDown(code: string, isRepeat = false): void {
    this.keys.add(code);
    if ((code === 'ShiftLeft' || code === 'ShiftRight') && this.sprintMode === 'toggle' && !isRepeat) {
      this.pcSprintToggled = !this.pcSprintToggled;
      return;
    }
    if (code === 'KeyX' && !isRepeat) {
      this.triggerQuickTurn();
      return;
    }
    if (code === 'Digit1' && !isRepeat) {
      this.activateDisguiseMask();
      return;
    }
    if (code === 'KeyF') {
      if (this.role === 'oni') {
        this.callbacks.onOniBeam?.();
      } else {
        this.toggleFlashlight();
      }
    } else if (code === 'KeyV') {
      this.toggleViewMode();
    } else if (code === 'KeyE') {
      this.toggleHide();
    } else if (code === 'KeyQ') {
      if (this.role === 'oni') {
        this.callbacks.onOniPulse?.();
      } else {
        this.triggerFlashStrobe();
      }
    } else if (code === 'KeyT' && this.role === 'oni') {
      this.callbacks.onOniTeleport?.();
    } else if (code === 'KeyG' && this.role === 'oni') {
      this.callbacks.onOniOrderCycle?.();
    }
  }

  public handleKeyUp(code: string): void {
    this.keys.delete(code);
  }

  public handleMouseMove(movementX: number, movementY: number, force = false): void {
    if (!this.pointerLocked && !force) return;
    const sens = 0.0022 * this.sensitivityMult;
    this.yaw -= movementX * sens;
    this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - movementY * sens));

    if (this.hidingSpot) {
      const diff = normalizeAngle(this.yaw - this.hideBaseYaw);
      const clamped = Math.max(-0.78, Math.min(0.78, diff));
      this.yaw = this.hideBaseYaw + clamped;
      this.pitch = Math.max(-0.55, Math.min(0.55, this.pitch));
    }
  }

  public getNearestHidingSpot(maxDist = 3.6): HidingSpotData | null {
    let best: HidingSpotData | null = null;
    let bestDist = maxDist;
    for (const spot of this.hidingSpots) {
      const d = Math.hypot(spot.x - this.x, spot.z - this.z);
      if (d < bestDist) {
        bestDist = d;
        best = spot;
      }
    }
    return best;
  }

  public toggleHide(): void {
    if (this.role === 'oni' || this.snareTimer > 0) return;
    if (this.hidingSpot) {
      const spot = this.hidingSpot;
      this.hidingSpot = null;
      const outX = spot.x + Math.sin(spot.yaw) * 1.4;
      const outZ = spot.z + Math.cos(spot.yaw) * 1.4;
      const resolved = this.collision.resolveMovement(this.x, this.z, outX, outZ, 0.42);
      this.x = resolved.x;
      this.z = resolved.z;
      this.y = this.mapData.getElevation(this.x, this.z);
      this.callbacks.onExitHide?.();
      return;
    }

    const spot = this.getNearestHidingSpot(3.6);
    if (!spot) return;
    this.hidingSpot = spot;
    this.flashlightOn = false;
    this.isSprinting = false;
    const roadDirX = Math.sin(spot.yaw);
    const roadDirZ = Math.cos(spot.yaw);
    this.hideBaseYaw = Math.atan2(-roadDirX, -roadDirZ);
    this.yaw = this.hideBaseYaw;
    this.pitch = 0;
    this.callbacks.onEnterHide?.(spot);
  }

  public update(dt: number, nearestChaserDist: number, flickerOnNear: boolean): void {
    if (this.adrenalineTimer > 0) this.adrenalineTimer = Math.max(0, this.adrenalineTimer - dt);
    if (this.flashCooldown > 0) this.flashCooldown = Math.max(0, this.flashCooldown - dt);
    if (this.flashBurstTimer > 0) this.flashBurstTimer = Math.max(0, this.flashBurstTimer - dt);
    if (this.oniStunTimer > 0) this.oniStunTimer = Math.max(0, this.oniStunTimer - dt);
    if (this.warpLockTimer > 0) this.warpLockTimer = Math.max(0, this.warpLockTimer - dt);
    if (this.snareTimer > 0) this.snareTimer = Math.max(0, this.snareTimer - dt);
    if (this.disguiseTimer > 0) {
      this.disguiseTimer = Math.max(0, this.disguiseTimer - dt);
      this.disguisedTotalSec += dt;
    }
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      if (this.shakeTimer === 0) this.shakeIntensity = 0;
    }
    if (this.quickTurnRemaining > 0) {
      const turnStep = Math.min(this.quickTurnRemaining, (Math.PI / 0.16) * dt);
      this.yaw += turnStep;
      this.quickTurnRemaining -= turnStep;
    }
    this.idleBreathTime += dt;

    if (this.hidingSpot) {
      this.speed = 0;
      this.pcSprintToggled = false;
      this.noiseLevel = 0.02;
      this.stamina = Math.min(100, this.stamina + 26 * dt);
      this.syncVisuals(nearestChaserDist, flickerOnNear, dt);
      return;
    }

    if (this.warpLockTimer > 0) {
      this.speed = 0;
      this.isSprinting = false;
      this.pcSprintToggled = false;
      this.noiseLevel = 0.05;
      this.stamina = Math.min(100, this.stamina + 18 * dt);
      this.syncVisuals(nearestChaserDist, flickerOnNear, dt);
      return;
    }

    const crouchPressed =
      (this.role === 'survivor' || this.oniTauntCrouchEnabled) &&
      (this.keys.has('ControlLeft') ||
        this.keys.has('ControlRight') ||
        this.keys.has('KeyC') ||
        this.touchCrouchActive);
    this.isCrouching = crouchPressed;

    let moveForward = this.virtualMoveY;
    let moveRight = this.virtualMoveX;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveForward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveForward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveRight += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveRight -= 1;

    moveForward = Math.max(-1, Math.min(1, moveForward));
    moveRight = Math.max(-1, Math.min(1, moveRight));

    const inputMag = Math.min(1, Math.hypot(moveForward, moveRight));
    const moving = inputMag > 0.08;
    if (!moving || this.isCrouching || this.exhausted || this.snareTimer > 0) {
      this.pcSprintToggled = false;
    }
    const shiftHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const pcWantSprint = this.sprintMode === 'toggle' ? this.pcSprintToggled : shiftHeld;
    const wantSprint =
      (pcWantSprint || this.touchSprintActive) &&
      !this.isCrouching &&
      this.snareTimer <= 0 &&
      inputMag > 0.25;

    if (wantSprint && !this.exhausted && this.stamina > 0) {
      this.isSprinting = true;
      if (this.adrenalineTimer <= 0) {
        const drain = this.role === 'oni' ? 10 : 16;
        this.stamina = Math.max(0, this.stamina - drain * dt);
        if (this.stamina <= 0.1) {
          this.exhausted = true;
          this.isSprinting = false;
        }
      }
    } else {
      this.isSprinting = false;
      const regen = this.role === 'oni' ? 28 : this.exhausted ? 20 : 24;
      this.stamina = Math.min(100, this.stamina + regen * this.staminaRegenMultiplier * dt);
      if (this.exhausted && this.stamina >= 18) {
        this.exhausted = false;
      }
    }

    if (moving) {
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);

      let dx = fx * moveForward + rx * moveRight;
      let dz = fz * moveForward + rz * moveRight;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;

      let baseSpeed =
        this.role === 'oni'
          ? (this.isSprinting ? 8.15 : 4.85) * this.oniSpeedMult * inputMag
          : (this.isCrouching ? 2.3 : this.isSprinting ? 7.6 : 4.4) * inputMag;
      if (this.adrenalineTimer > 0 && !this.isCrouching) {
        baseSpeed *= 1.07;
      }
      if (this.oniStunTimer > 0) {
        baseSpeed *= 0.18;
      }
      if (this.role === 'survivor' && this.snareTimer > 0) {
        baseSpeed *= 0.22;
      }

      const normal = this.mapData.getSlopeNormal(this.x, this.z);
      const uphillDot = -(dx * normal.nx + dz * normal.nz);
      const slopeFactor = Math.max(0.84, Math.min(1.08, 1 - uphillDot * 0.45));
      baseSpeed *= slopeFactor;

      const targetX = this.x + dx * baseSpeed * dt;
      const targetZ = this.z + dz * baseSpeed * dt;
      const resolved = this.collision.resolveMovement(this.x, this.z, targetX, targetZ, 0.42);

      this.speed = Math.hypot(resolved.x - this.x, resolved.z - this.z) / Math.max(dt, 1e-4);
      this.x = resolved.x;
      this.z = resolved.z;
      this.y = this.mapData.getElevation(this.x, this.z);

      this.noiseLevel = this.isCrouching ? 0.15 : this.isSprinting ? 1.0 : 0.45;

      const stepRate = this.isSprinting ? 13.5 : this.isCrouching ? 5.5 : 8.5;
      this.bobPhase += dt * stepRate;
      this.walkAnimTime += dt * stepRate;
      const cycle = Math.floor(this.bobPhase / Math.PI);
      if (cycle !== this.lastStepCycle && this.speed > 0.8) {
        this.lastStepCycle = cycle;
        this.callbacks.onFootstep?.(this.isSprinting, this.isCrouching);
      }
    } else {
      this.speed = 0;
      this.noiseLevel = 0.05;
    }

    this.syncVisuals(nearestChaserDist, flickerOnNear, dt);
  }

  private syncVisuals(nearestChaserDist: number, flickerOnNear = false, dt = 0.016): void {
    const forwardX = -Math.sin(this.yaw) * Math.cos(this.pitch);
    const forwardY = Math.sin(this.pitch);
    const forwardZ = -Math.cos(this.yaw) * Math.cos(this.pitch);

    if (this.hidingSpot) {
      this.playerGroup.visible = false;
      this.oniGroup.visible = false;
      this.tpsRimLight.intensity = 0;
      this.oniVisionLight.intensity = 0;
      this.camera.position.set(this.hidingSpot.x, this.hidingSpot.y + 1.15, this.hidingSpot.z);
      this.camera.rotation.set(this.pitch, this.yaw, 0);
      this.camera.fov = 68;
      this.camera.updateProjectionMatrix();
    } else if (this.viewMode === 'fps') {
      this.playerGroup.visible = false;
      this.oniGroup.visible = false;
      this.tpsRimLight.intensity = 0;
      const eyeH =
        this.role === 'oni'
          ? this.isCrouching
            ? 1.42
            : 2.18
          : this.isCrouching
            ? 1.02
            : 1.65;
      const bobAmp = this.cameraShakeEnabled ? (this.isSprinting ? 0.026 : 0.015) : 0;
      const bobY = this.speed > 0.5 ? Math.sin(this.bobPhase * 2) * bobAmp : 0;
      const shakeDecay =
        this.cameraShakeEnabled && this.shakeTimer > 0
          ? (this.shakeTimer / this.shakeDuration) * this.shakeIntensity
          : 0;
      const shakeX = shakeDecay > 0 ? (Math.random() - 0.5) * shakeDecay : 0;
      const shakeY = shakeDecay > 0 ? (Math.random() - 0.5) * shakeDecay : 0;
      this.camera.position.set(this.x + shakeX, this.y + eyeH + bobY + shakeY, this.z);
      this.camera.rotation.set(this.pitch, this.yaw, 0);

      if (Math.abs(this.camera.fov - 71) > 0.1) {
        this.camera.fov = 71;
        this.camera.updateProjectionMatrix();
      }
    } else {
      const isOni = this.role === 'oni';
      this.playerGroup.visible = !isOni;
      this.oniGroup.visible = isOni;
      this.tpsRimLight.intensity = 2.6;
      this.tpsRimLight.position.set(
        this.x - forwardX * 0.95,
        this.y + (isOni ? 2.45 : 1.85),
        this.z - forwardZ * 0.95
      );

      if (isOni) {
        this.oniGroup.position.set(this.x, this.y, this.z);
        this.oniGroup.rotation.y = this.yaw;
        this.oniGroup.scale.y = this.isCrouching ? 0.68 : 1.0;
        if (this.oniMixer) {
          const nextClip = this.oniStunTimer > 0 ? 'Stun' : this.isSprinting && this.speed > 0.4 ? 'Chase' : 'Walk';
          const nextAction = this.oniActions.get(nextClip);
          if (nextAction && this.oniActiveActionName !== nextClip) {
            const prev = this.oniActions.get(this.oniActiveActionName);
            nextAction.reset().fadeIn(0.16).play();
            if (prev) prev.fadeOut(0.16);
            this.oniActiveActionName = nextClip;
          }
          if (nextAction) {
            nextAction.timeScale =
              nextClip === 'Stun'
                ? 1.0
                : nextClip === 'Chase'
                  ? Math.max(0.85, this.speed / 5.5)
                  : this.speed > 0.35
                    ? Math.max(0.75, this.speed / 3.4)
                    : 0.12;
          }
          this.oniMixer.update(dt);
        }
      } else {
        this.playerGroup.position.set(this.x, this.y, this.z);
        this.playerGroup.rotation.y = this.yaw;
        this.wornDisguiseGroup.visible = this.disguiseTimer > 0;
        if (this.disguiseTimer > 0) {
          const tNow = performance.now();
          const pivot = this.wornDisguiseGroup.getObjectByName('disguise_mask_pivot');
          if (pivot) pivot.rotation.z = Math.sin(tNow * 0.009) * 0.14;
        }

        if (this.mixer) {
          this.playerGroup.scale.y = 1.0;
          const nextClip = this.isCrouching
            ? 'Crouch'
            : this.speed > 0.35
              ? this.isSprinting
                ? 'Sprint'
                : 'Walk'
              : 'Idle';
          const nextAction = this.actions.get(nextClip);
          if (nextAction && this.activeActionName !== nextClip) {
            const prevAction = this.actions.get(this.activeActionName);
            nextAction.reset().fadeIn(0.15).play();
            if (prevAction) prevAction.fadeOut(0.15);
            this.activeActionName = nextClip;
          }
          if (nextAction) {
            if (nextClip === 'Crouch') {
              nextAction.timeScale = this.speed > 0.2 ? 1.0 : 0.08;
            } else if (nextClip === 'Walk') {
              nextAction.timeScale = Math.max(0.75, this.speed / 4.2);
            } else if (nextClip === 'Sprint') {
              nextAction.timeScale = Math.max(0.9, this.speed / 6.8);
            } else {
              nextAction.timeScale = 1.0;
            }
          }
          this.mixer.update(dt);
        } else {
          this.playerGroup.scale.y = this.isCrouching ? 0.72 : 1.0;
          const swing = this.speed > 0.5 ? Math.sin(this.walkAnimTime) * (this.isSprinting ? 0.85 : 0.48) : 0;
          if (this.leftLeg) this.leftLeg.rotation.x = swing;
          if (this.rightLeg) this.rightLeg.rotation.x = -swing;
          if (this.leftArm) this.leftArm.rotation.x = -swing * 0.8;
          if (this.rightArm) this.rightArm.rotation.x = this.flashlightOn ? 0.95 + this.pitch * 0.5 : swing * 0.8;
        }
      }

      const pivotX = this.x;
      const pivotY = this.y + (isOni ? 2.15 : this.isCrouching ? 1.05 : 1.52);
      const pivotZ = this.z;

      const camDirX = Math.sin(this.yaw) * Math.cos(this.pitch);
      const camDirY = -Math.sin(this.pitch) + 0.16;
      const camDirZ = Math.cos(this.yaw) * Math.cos(this.pitch);
      const dirLen = Math.hypot(camDirX, camDirY, camDirZ) || 1;
      const ndx = camDirX / dirLen;
      const ndy = camDirY / dirLen;
      const ndz = camDirZ / dirLen;

      const maxCamDist = isOni ? 4.2 : 3.35;
      const hitDist = this.collision.raycastDistance(pivotX, pivotY, pivotZ, ndx, ndy, ndz, maxCamDist);
      const dist = Math.max(0.65, hitDist - 0.28);

      this.camera.position.set(pivotX + ndx * dist, pivotY + ndy * dist, pivotZ + ndz * dist);
      this.camera.lookAt(pivotX + forwardX * 4, pivotY + forwardY * 2, pivotZ + forwardZ * 4);
      if (Math.abs(this.camera.fov - 72) > 0.1) {
        this.camera.fov += (72 - this.camera.fov) * Math.min(1, dt * 8);
        this.camera.updateProjectionMatrix();
      }
    }

    // 単独息メッシュは非表示（BreathSystem のソフト粒子で描画）
    this.breathTimer = (this.breathTimer + dt) % 1;
    this.breathPuff.visible = false;

    if (this.role === 'oni') {
      this.spotLight.intensity = 0;
      this.spotLight.castShadow = false;
      this.beamCone.visible = false;
      this.oniVisionLight.intensity = this.oniStunTimer > 0 ? 4 : 15;
      this.oniVisionLight.position.set(this.x + forwardX * 2.5, this.y + 2.3, this.z + forwardZ * 2.5);
      return;
    }

    this.oniVisionLight.intensity = 0;
    let lightIntensity = this.flashlightOn && !this.hidingSpot ? 44 : 0;
    if (this.flashBurstTimer > 0 && !this.hidingSpot) {
      lightIntensity = Math.max(lightIntensity, 44 + (this.flashBurstTimer / 0.42) * 145);
    }
    if (lightIntensity > 0 && flickerOnNear && nearestChaserDist < 22) {
      this.flickerTimer += dt * 32;
      if (Math.sin(this.flickerTimer) + Math.sin(this.flickerTimer * 2.7) > 1.05) {
        lightIntensity *= 0.12;
      }
    }

    const lightOriginX = this.x + (this.viewMode === 'tps' ? Math.cos(this.yaw) * 0.28 : 0);
    const lightOriginY = this.y + (this.isCrouching ? 0.95 : 1.48);
    const lightOriginZ = this.z + (this.viewMode === 'tps' ? -Math.sin(this.yaw) * 0.28 : 0);

    this.spotLight.intensity = lightIntensity;
    this.spotLight.castShadow = this.shadowEnabled && lightIntensity > 0.5;
    this.spotLight.position.set(lightOriginX, lightOriginY, lightOriginZ);
    this.spotTarget.position.set(
      lightOriginX + forwardX * 12,
      lightOriginY + forwardY * 12,
      lightOriginZ + forwardZ * 12
    );

    this.beamCone.visible = lightIntensity > 10;
    this.beamCone.position.set(
      lightOriginX + forwardX * 0.45,
      lightOriginY + forwardY * 0.45,
      lightOriginZ + forwardZ * 0.45
    );
    this.beamCone.lookAt(this.spotTarget.position);
  }
}

function normalizeAngle(a: number): number {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v < -Math.PI) v += Math.PI * 2;
  return v;
}
