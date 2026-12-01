import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { PBRTextureSet } from '../world/TextureFactory';

/**
 * 青鬼オマージュの巨大な青白い追跡者（全高約 2.8m）の 3D モデル（Blender リグ付き GLB 優先 + 手続き型フォールバック）。
 */
export class ChaserMesh {
  public readonly group = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private leftPupil?: THREE.Mesh;
  private rightPupil?: THREE.Mesh;
  private readonly leftArm = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly leftLeg = new THREE.Group();
  private readonly rightLeg = new THREE.Group();
  private animTime = 0;

  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private activeActionName = '';
  private lodAnimAccum = 0;
  private crouchScale = 1.0;

  constructor(skinPbr?: PBRTextureSet, chaserGltf?: GLTF | null) {
    if (chaserGltf) {
      const root = SkeletonUtils.clone(chaserGltf.scene);
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          const applyRim = (m: THREE.Material): THREE.Material => {
            if (!(m instanceof THREE.MeshStandardMaterial)) return m;
            const cloned = m.clone();
            cloned.envMapIntensity = 1.75;
            cloned.emissive.setHex(0x131d36);
            cloned.emissiveIntensity = 0.35;
            return cloned;
          };
          mesh.material = Array.isArray(mesh.material)
            ? mesh.material.map(applyRim)
            : applyRim(mesh.material);
        }
      });
      this.group.add(root);

      this.mixer = new THREE.AnimationMixer(root);
      for (const clip of chaserGltf.animations) {
        this.actions.set(clip.name, this.mixer.clipAction(clip));
      }
      const initial = this.actions.get('Walk') ?? this.actions.values().next().value;
      if (initial) {
        initial.play();
        this.activeActionName = initial.getClip().name;
      }
      return;
    }

    const skinMat = new THREE.MeshStandardMaterial({
      color: skinPbr ? 0xffffff : 0x52579c,
      map: skinPbr?.map ?? null,
      normalMap: skinPbr?.normalMap ?? null,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: skinPbr?.roughnessMap ?? null,
      roughness: skinPbr ? 1.0 : 0.26,
      metalness: 0.08,
      envMapIntensity: 1.4,
    });

    const suitMat = new THREE.MeshStandardMaterial({
      color: 0x191c30,
      roughness: 0.72,
    });
    const collarMat = new THREE.MeshStandardMaterial({
      color: 0xc8d0de,
      roughness: 0.65,
    });
    const socketMat = new THREE.MeshBasicMaterial({ color: 0x070712 });
    const scleraMat = new THREE.MeshStandardMaterial({
      color: 0xf4ecec,
      emissive: new THREE.Color(0x222638),
      emissiveIntensity: 0.55,
      roughness: 0.15,
    });
    const irisMat = new THREE.MeshBasicMaterial({ color: 0x05050a });
    const teethMat = new THREE.MeshStandardMaterial({ color: 0xd9d4c8, roughness: 0.4 });

    // 不自然に細長い胴体＋襟
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.31, 0.62, 6, 12), suitMat);
    torso.scale.set(1.12, 1.0, 0.68);
    torso.position.y = 1.46;
    torso.castShadow = true;
    this.group.add(torso);

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.14, 10), collarMat);
    collar.position.y = 1.98;
    this.group.add(collar);

    // 彫りの深い巨大な頭部グループ
    this.headGroup.position.set(0, 2.04, 0.04);

    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.56, 24, 18), skinMat);
    cranium.scale.set(0.92, 1.2, 0.94);
    cranium.position.y = 0.45;
    cranium.castShadow = true;
    this.headGroup.add(cranium);

    // 顎・頬骨のボリューム
    const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.36, 16, 12), skinMat);
    jaw.scale.set(0.85, 0.95, 0.88);
    jaw.position.set(0, 0.14, 0.12);
    this.headGroup.add(jaw);

    // 張り出した眉骨
    const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.48, 4, 8), skinMat);
    brow.rotation.z = Math.PI / 2;
    brow.position.set(0, 0.64, 0.45);
    this.headGroup.add(brow);

    // 高い鼻梁
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.34, 6), skinMat);
    nose.rotation.x = Math.PI * 0.12;
    nose.position.set(0, 0.4, 0.54);
    this.headGroup.add(nose);

    // 深く窪んだ眼窩と充血・見開いた目
    const eyeSocketL = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 12), socketMat);
    eyeSocketL.scale.set(1.0, 1.15, 0.5);
    eyeSocketL.position.set(-0.21, 0.49, 0.44);

    const eyeSocketR = eyeSocketL.clone();
    eyeSocketR.position.x = 0.21;

    const scleraL = new THREE.Mesh(new THREE.SphereGeometry(0.128, 14, 12), scleraMat);
    scleraL.scale.set(1.0, 1.12, 0.62);
    scleraL.position.set(-0.21, 0.49, 0.47);

    const scleraR = scleraL.clone();
    scleraR.position.x = 0.21;

    this.leftPupil = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), irisMat);
    this.leftPupil.position.set(-0.21, 0.49, 0.54);

    this.rightPupil = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), irisMat);
    this.rightPupil.position.set(0.21, 0.49, 0.54);

    // 歪んだ裂け口＋歯列
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.085, 0.12), socketMat);
    mouth.position.set(0, 0.12, 0.44);
    const teeth = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.032, 0.08), teethMat);
    teeth.position.set(0, 0.14, 0.45);

    this.headGroup.add(
      eyeSocketL,
      eyeSocketR,
      scleraL,
      scleraR,
      this.leftPupil,
      this.rightPupil,
      mouth,
      teeth
    );
    this.group.add(this.headGroup);

    // 節のある長い腕と指先
    this.leftArm.position.set(-0.44, 1.92, 0);
    const lArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.88, 6, 8), skinMat);
    lArm.position.y = -0.48;
    lArm.castShadow = true;
    const lHand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), skinMat);
    lHand.scale.set(0.8, 1.35, 0.6);
    lHand.position.y = -1.02;
    this.leftArm.add(lArm, lHand);
    this.group.add(this.leftArm);

    this.rightArm.position.set(0.44, 1.92, 0);
    const rArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.88, 6, 8), skinMat);
    rArm.position.y = -0.48;
    rArm.castShadow = true;
    const rHand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), skinMat);
    rHand.scale.set(0.8, 1.35, 0.6);
    rHand.position.y = -1.02;
    this.rightArm.add(rArm, rHand);
    this.group.add(this.rightArm);

    // 長い脚
    this.leftLeg.position.set(-0.18, 0.98, 0);
    const lLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.82, 6, 8), suitMat);
    lLeg.position.y = -0.46;
    lLeg.castShadow = true;
    this.leftLeg.add(lLeg);
    this.group.add(this.leftLeg);

    this.rightLeg.position.set(0.18, 0.98, 0);
    const rLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.82, 6, 8), suitMat);
    rLeg.position.y = -0.46;
    rLeg.castShadow = true;
    this.rightLeg.add(rLeg);
    this.group.add(this.rightLeg);
  }

  public update(
    dt: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    speed: number,
    isChasing: boolean,
    playerX: number,
    playerZ: number,
    isStunned = false,
    isAlerting = false,
    camDist = 0,
    isCrouching = false
  ): void {
    if (camDist > 95) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.group.position.set(x, y, z);
    this.group.rotation.y = yaw;
    const targetScaleY = isCrouching ? 0.68 : 1.0;
    this.crouchScale += (targetScaleY - this.crouchScale) * Math.min(1, dt * 16);
    this.group.scale.y = this.crouchScale;

    if (this.mixer) {
      if (camDist > 45) {
        this.lodAnimAccum += dt;
        if (this.lodAnimAccum < 0.066) return;
      }
      const animDt = camDist > 45 ? this.lodAnimAccum : dt;
      this.lodAnimAccum = 0;

      const nextClip = isStunned ? 'Stun' : isAlerting ? 'Alert' : isChasing ? 'Chase' : 'Walk';
      const nextAction = this.actions.get(nextClip);
      if (nextAction && this.activeActionName !== nextClip) {
        const prevAction = this.actions.get(this.activeActionName);
        nextAction.reset().fadeIn(0.18).play();
        if (prevAction) {
          prevAction.fadeOut(0.18);
        }
        this.activeActionName = nextClip;
      }
      if (nextAction) {
        if (nextClip === 'Walk') {
          nextAction.timeScale = speed > 0.3 ? Math.max(0.75, speed / 3.0) : 0.25;
        } else if (nextClip === 'Chase') {
          nextAction.timeScale = Math.max(0.85, speed / 5.2);
        } else {
          nextAction.timeScale = 1.0;
        }
      }
      this.mixer.update(animDt);
      return;
    }

    if (isStunned) {
      this.animTime += dt * 22;
      this.leftLeg.rotation.x = 0;
      this.rightLeg.rotation.x = 0;
      this.leftArm.rotation.x = -2.15;
      this.rightArm.rotation.x = -2.15;
      this.leftArm.rotation.z = 0.45;
      this.rightArm.rotation.z = -0.45;
      this.headGroup.rotation.x = 0.15;
      this.headGroup.rotation.y = Math.sin(this.animTime) * 0.28;
      this.headGroup.rotation.z = Math.cos(this.animTime * 1.3) * 0.18;
      return;
    }

    if (isAlerting) {
      this.animTime += dt * 8;
      this.leftLeg.rotation.x = 0;
      this.rightLeg.rotation.x = 0;
      this.leftArm.rotation.x = -0.35;
      this.rightArm.rotation.x = -0.35;
      this.leftArm.rotation.z = -0.55;
      this.rightArm.rotation.z = 0.55;
      this.headGroup.rotation.x = -0.25;
      this.headGroup.rotation.y = 0;
      this.headGroup.rotation.z = Math.sin(this.animTime) * 0.08;
      return;
    }

    this.leftArm.rotation.z = 0;
    this.rightArm.rotation.z = 0;
    this.headGroup.rotation.x = 0;

    const rate = isChasing ? 12.5 : 5.8;
    this.animTime += dt * (speed > 0.3 ? rate : 2.0);
    const amp = speed > 0.3 ? (isChasing ? 0.95 : 0.45) : 0.05;

    const swing = Math.sin(this.animTime) * amp;
    this.leftLeg.rotation.x = swing;
    this.rightLeg.rotation.x = -swing;

    if (isChasing) {
      this.leftArm.rotation.x = -swing * 1.15 - 0.38;
      this.rightArm.rotation.x = swing * 1.15 - 0.38;
      this.headGroup.rotation.z = Math.sin(this.animTime * 0.5) * 0.09;
    } else {
      this.leftArm.rotation.x = -swing * 0.7;
      this.rightArm.rotation.x = swing * 0.7;
      this.headGroup.rotation.z = Math.sin(this.animTime * 0.4) * 0.14;
    }

    const toPlayerYaw = Math.atan2(playerX - x, playerZ - z);
    let relYaw = toPlayerYaw - yaw;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    const headYaw = Math.max(-0.45, Math.min(0.45, relYaw));
    this.headGroup.rotation.y = headYaw * 0.55;

    const pupilShift = Math.max(-0.04, Math.min(0.04, relYaw * 0.05));
    if (this.leftPupil) this.leftPupil.position.x = -0.21 + pupilShift;
    if (this.rightPupil) this.rightPupil.position.x = 0.21 + pupilShift;
  }
}
