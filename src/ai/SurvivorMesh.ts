import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { createWornDisguiseGroup } from '../core/DisguiseMaskBuilder';

const COAT_TINTS = [0x9eb8d8, 0x8fb8a0, 0xc29e82, 0xa8aebc, 0xc48b92, 0x8eb8c2, 0xb8b288, 0x9aa4c8];
const BEANIE_TINTS = [0x883038, 0x2a5448, 0x5c422c, 0x3b4458, 0x7a2a48, 0x265266, 0x625828, 0x463a68];

export class SurvivorMesh {
  public readonly group = new THREE.Group();
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private activeActionName = '';
  private readonly beamMesh: THREE.Mesh;
  private readonly pulseRing: THREE.Mesh;
  private readonly snareRing: THREE.Mesh;
  private readonly disguiseGroup: THREE.Group;
  private lodAnimAccum = 0;

  constructor(variant: number, playerGltf?: GLTF | null) {
    const coatTint = COAT_TINTS[variant % COAT_TINTS.length];
    const hatTint = BEANIE_TINTS[variant % BEANIE_TINTS.length];

    if (playerGltf) {
      const root = SkeletonUtils.clone(playerGltf.scene);
      root.rotation.y = Math.PI; // Blender +Y -> Three -Z のため +Z 前方へ反転
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((m) => this.tintMaterial(m, coatTint, hatTint));
          } else if (mesh.material) {
            mesh.material = this.tintMaterial(mesh.material, coatTint, hatTint);
          }
        }
      });
      this.group.add(root);

      this.mixer = new THREE.AnimationMixer(root);
      for (const clip of playerGltf.animations) {
        this.actions.set(clip.name, this.mixer.clipAction(clip));
      }
      const initial = this.actions.get('Walk') ?? this.actions.values().next().value;
      if (initial) {
        initial.play();
        this.activeActionName = initial.getClip().name;
      }
    } else {
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.24, 0.85, 6, 10),
        new THREE.MeshStandardMaterial({ color: coatTint, roughness: 0.72 })
      );
      body.position.y = 0.85;
      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0xd9b39c, roughness: 0.65 })
      );
      head.position.y = 1.56;
      this.group.add(body, head);
    }

    // 右手懐中電灯の前方光筋（+Z 方向へ伸びる）
    const coneGeo = new THREE.ConeGeometry(1.5, 8.5, 14, 1, true);
    coneGeo.translate(0, -4.25, 0);
    coneGeo.rotateX(-Math.PI / 2);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0xffeacc,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.beamMesh = new THREE.Mesh(coneGeo, coneMat);
    this.beamMesh.position.set(0.22, 0.95, 0.16);
    this.group.add(this.beamMesh);

    // 気配パルス感知時に足元へ浮かぶ赤いパルスリング
    const ringGeo = new THREE.RingGeometry(0.55, 0.85, 24);
    ringGeo.rotateX(-Math.PI / 2);
    this.pulseRing = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0xff3b52,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.pulseRing.position.y = 0.18;
    this.pulseRing.visible = false;
    this.group.add(this.pulseRing);

    // 鬼ビーム命中（足止め）時に足元へ光る紫呪縛リング
    const snareGeo = new THREE.RingGeometry(0.45, 0.9, 20);
    snareGeo.rotateX(-Math.PI / 2);
    this.snareRing = new THREE.Mesh(
      snareGeo,
      new THREE.MeshBasicMaterial({
        color: 0xd946ef,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.snareRing.position.y = 0.22;
    this.snareRing.visible = false;
    this.group.add(this.snareRing);

    this.disguiseGroup = createWornDisguiseGroup();
    this.group.add(this.disguiseGroup);
  }

  private tintMaterial(mat: THREE.Material, coatTint: number, hatTint: number): THREE.Material {
    if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
    const cloned = mat.clone();
    cloned.envMapIntensity = 1.5;
    if (cloned.name.includes('Parka')) {
      cloned.color.setHex(coatTint);
    } else if (cloned.name.includes('Beanie')) {
      cloned.color.setHex(hatTint);
    }
    return cloned;
  }

  public update(
    dt: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    speed: number,
    crouching: boolean,
    flashlightOn: boolean,
    pulseVisible: boolean,
    isSnared = false,
    camDist = 0,
    isDisguised = false
  ): void {
    if (camDist > 95) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    this.group.position.set(x, y, z);
    this.group.rotation.y = yaw;
    this.beamMesh.visible = flashlightOn && !crouching && !isDisguised;
    this.disguiseGroup.visible = isDisguised;
    if (isDisguised) {
      const tNow = performance.now();
      const maskPivot = this.disguiseGroup.getObjectByName('disguise_mask_pivot');
      if (maskPivot) {
        maskPivot.rotation.z = Math.sin(tNow * 0.009) * 0.14;
      }
      const aura = this.disguiseGroup.getObjectByName('disguise_aura_ring');
      if (aura) {
        const aScale = 0.92 + Math.sin(tNow * 0.008) * 0.12;
        aura.scale.set(aScale, 1, aScale);
      }
    }
    this.pulseRing.visible = pulseVisible;
    if (pulseVisible) {
      const s = 0.95 + Math.sin(performance.now() * 0.008) * 0.2;
      this.pulseRing.scale.set(s, 1, s);
    }
    this.snareRing.visible = isSnared;
    if (isSnared) {
      this.snareRing.rotation.y += dt * 4.5;
    }

    if (this.mixer) {
      if (camDist > 45) {
        this.lodAnimAccum += dt;
        if (this.lodAnimAccum < 0.066) return;
      }
      const animDt = camDist > 45 ? this.lodAnimAccum : dt;
      this.lodAnimAccum = 0;

      const nextClip = crouching
        ? 'Crouch'
        : speed > 0.35
          ? speed > 4.6
            ? 'Sprint'
            : 'Walk'
          : 'Idle';
      const nextAction = this.actions.get(nextClip);
      if (nextAction && this.activeActionName !== nextClip) {
        const prev = this.actions.get(this.activeActionName);
        nextAction.reset().fadeIn(0.14).play();
        if (prev) prev.fadeOut(0.14);
        this.activeActionName = nextClip;
      }
      if (nextAction) {
        if (nextClip === 'Sprint') nextAction.timeScale = Math.max(0.9, speed / 6.2);
        else if (nextClip === 'Walk') nextAction.timeScale = Math.max(0.75, speed / 3.9);
        else nextAction.timeScale = 1.0;
      }
      this.mixer.update(animDt);
    }
  }
}
