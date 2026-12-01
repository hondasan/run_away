import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ChaserMesh } from '../ai/ChaserMesh';
import { SurvivorMesh } from '../ai/SurvivorMesh';
import type { BreathSystem } from '../effects/BreathSystem';
import type { FootprintSystem } from '../effects/FootprintSystem';
import type { PlayerRole } from '../player/PlayerController';
import type { MapData } from '../world/MapData';
import type { PBRTextureSet } from '../world/TextureFactory';
import type { AiChaserSnap, AiSurvivorSnap, PlayerNetState } from './OnlineTypes';

interface InterpState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  targetYaw: number;
  speed: number;
  stepAccum: number;
  initialized: boolean;
}

function normAngle(a: number): number {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v < -Math.PI) v += Math.PI * 2;
  return v;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + normAngle(b - a) * t;
}

function applySnapToInterp(interp: InterpState, x: number, y: number, z: number, yaw: number): void {
  const jumpDist = Math.hypot(x - interp.x, z - interp.z);
  if (!interp.initialized || jumpDist > 18) {
    interp.x = x;
    interp.y = y;
    interp.z = z;
    interp.yaw = yaw;
    interp.initialized = true;
  }
  interp.targetX = x;
  interp.targetY = y;
  interp.targetZ = z;
  interp.targetYaw = yaw;
}

function stepInterp(interp: InterpState, dt: number): void {
  const alpha = 1 - Math.exp(-16 * dt);
  interp.x += (interp.targetX - interp.x) * alpha;
  interp.y += (interp.targetY - interp.y) * alpha;
  interp.z += (interp.targetZ - interp.z) * alpha;
  interp.yaw = lerpAngle(interp.yaw, interp.targetYaw, alpha);
}

/**
 * 20Hzで受信した相手プレイヤー・AI逃走者・仲間AI鬼の状態を60fpsで滑らかに補間描画する。
 */
export class RemoteEntityInterpolator {
  private readonly scene: THREE.Scene;
  private remoteRole: PlayerRole = 'survivor';
  private remoteChaserMesh: ChaserMesh | null = null;
  private remoteSurvivorMesh: SurvivorMesh | null = null;
  private remoteNetState: PlayerNetState | null = null;
  private readonly remoteInterp: InterpState = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    targetYaw: 0,
    speed: 0,
    stepAccum: 0,
    initialized: false,
  };

  private readonly aiSurvivors = new Map<
    number,
    { mesh: SurvivorMesh; interp: InterpState; snap: AiSurvivorSnap }
  >();
  private readonly aiChasers = new Map<
    number,
    { mesh: ChaserMesh; interp: InterpState; snap: AiChaserSnap }
  >();

  private skinPbr?: PBRTextureSet;
  private chaserGltf: GLTF | null = null;
  private playerGltf: GLTF | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  public setAssets(skinPbr: PBRTextureSet, chaserGltf: GLTF | null, playerGltf: GLTF | null): void {
    this.skinPbr = skinPbr;
    this.chaserGltf = chaserGltf;
    this.playerGltf = playerGltf;
  }

  public setupRemotePlayer(role: PlayerRole, survivorVariant: number, x: number, y: number, z: number, yaw: number): void {
    this.clearRemotePlayerMesh();
    this.remoteRole = role;
    this.remoteNetState = null;
    this.remoteInterp.initialized = false;
    this.remoteInterp.stepAccum = 0;

    // PlayerControllerのyawは-Z前方基準、SurvivorMeshは+Z前方基準、ChaserMeshは+Z前方基準のためモデル向きを補正
    const modelYaw = role === 'oni' ? yaw + Math.PI : yaw + Math.PI;
    applySnapToInterp(this.remoteInterp, x, y, z, modelYaw);

    if (role === 'oni') {
      this.remoteChaserMesh = new ChaserMesh(this.skinPbr, this.chaserGltf);
      this.scene.add(this.remoteChaserMesh.group);
    } else {
      this.remoteSurvivorMesh = new SurvivorMesh(survivorVariant, this.playerGltf);
      this.scene.add(this.remoteSurvivorMesh.group);
    }
  }

  public pushRemotePlayerState(state: PlayerNetState): void {
    this.remoteNetState = state;
    // PlayerControllerのyaw (-Z基準) を3Dメッシュ (+Z基準) へ変換
    const modelYaw = state.yaw + Math.PI;
    applySnapToInterp(this.remoteInterp, state.x, state.y, state.z, modelYaw);
    this.remoteInterp.speed = state.spd;
  }

  public pushAiSnapshots(survs: AiSurvivorSnap[], chasers: AiChaserSnap[], fullSurvs = true): void {
    const seenSurv = new Set<number>();
    for (const s of survs) {
      seenSurv.add(s.id);
      let entry = this.aiSurvivors.get(s.id);
      if (!entry) {
        const mesh = new SurvivorMesh(s.v, this.playerGltf);
        this.scene.add(mesh.group);
        entry = {
          mesh,
          snap: s,
          interp: {
            x: s.x,
            y: s.y,
            z: s.z,
            yaw: s.yaw,
            targetX: s.x,
            targetY: s.y,
            targetZ: s.z,
            targetYaw: s.yaw,
            speed: s.spd,
            stepAccum: 0,
            initialized: true,
          },
        };
        this.aiSurvivors.set(s.id, entry);
      }
      entry.snap = s;
      applySnapToInterp(entry.interp, s.x, s.y, s.z, s.yaw);
      entry.interp.speed = s.spd;
    }
    if (fullSurvs) {
      for (const [id, entry] of this.aiSurvivors.entries()) {
        if (!seenSurv.has(id)) {
          this.scene.remove(entry.mesh.group);
          this.aiSurvivors.delete(id);
        }
      }
    }

    const seenChaser = new Set<number>();
    for (const c of chasers) {
      seenChaser.add(c.id);
      let entry = this.aiChasers.get(c.id);
      if (!entry) {
        const mesh = new ChaserMesh(this.skinPbr, this.chaserGltf);
        this.scene.add(mesh.group);
        entry = {
          mesh,
          snap: c,
          interp: {
            x: c.x,
            y: c.y,
            z: c.z,
            yaw: c.yaw,
            targetX: c.x,
            targetY: c.y,
            targetZ: c.z,
            targetYaw: c.yaw,
            speed: c.spd,
            stepAccum: 0,
            initialized: true,
          },
        };
        this.aiChasers.set(c.id, entry);
      }
      entry.snap = c;
      applySnapToInterp(entry.interp, c.x, c.y, c.z, c.yaw);
      entry.interp.speed = c.spd;
    }
    for (const [id, entry] of this.aiChasers.entries()) {
      if (!seenChaser.has(id)) {
        this.scene.remove(entry.mesh.group);
        this.aiChasers.delete(id);
      }
    }
  }

  public getRemotePosition(): { x: number; y: number; z: number; yaw: number; speed: number; isCrouching: boolean } {
    return {
      x: this.remoteInterp.x,
      y: this.remoteInterp.y,
      z: this.remoteInterp.z,
      yaw: this.remoteInterp.yaw,
      speed: this.remoteInterp.speed,
      isCrouching: (this.remoteNetState?.cr ?? 0) === 1,
    };
  }

  public getAiChaserPositions(): {
    x: number;
    y: number;
    z: number;
    isChasing: boolean;
    isStunned: boolean;
    isTargetingHuman: boolean;
    speed: number;
  }[] {
    const out: {
      x: number;
      y: number;
      z: number;
      isChasing: boolean;
      isStunned: boolean;
      isTargetingHuman: boolean;
      speed: number;
    }[] = [];
    for (const e of this.aiChasers.values()) {
      out.push({
        x: e.interp.x,
        y: e.interp.y,
        z: e.interp.z,
        isChasing: e.snap.ch === 1,
        isStunned: e.snap.st === 1,
        isTargetingHuman: e.snap.th === 1,
        speed: e.interp.speed,
      });
    }
    return out;
  }

  public getVisibleSurvivorPositions(): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    if (this.remoteRole === 'survivor' && this.remoteNetState?.hd !== 1) {
      out.push({ x: this.remoteInterp.x, z: this.remoteInterp.z });
    }
    for (const e of this.aiSurvivors.values()) {
      if (e.snap.hd !== 1) {
        out.push({ x: e.interp.x, z: e.interp.z });
      }
    }
    return out;
  }

  public getActiveAiSurvivorCount(): number {
    return this.aiSurvivors.size;
  }

  public update(
    dt: number,
    localX: number,
    localZ: number,
    pulseActive: boolean,
    isLocalOni: boolean,
    emitBreath: boolean,
    footprints: FootprintSystem | null,
    breaths: BreathSystem | null,
    mapData: MapData,
    survivorLightPool: THREE.PointLight[]
  ): void {
    // 1. 相手プレイヤー更新
    const prevRx = this.remoteInterp.x;
    const prevRz = this.remoteInterp.z;
    stepInterp(this.remoteInterp, dt);

    if (this.remoteRole === 'oni' && this.remoteChaserMesh) {
      const st = this.remoteNetState;
      const isStunned = (st?.st ?? 0) > 0;
      const isAlerting = (st?.wl ?? 0) > 0;
      const isCrouching = (st?.cr ?? 0) === 1;
      const isChasing = this.remoteInterp.speed > 5.4;
      this.remoteChaserMesh.update(
        dt,
        this.remoteInterp.x,
        this.remoteInterp.y,
        this.remoteInterp.z,
        this.remoteInterp.yaw,
        this.remoteInterp.speed,
        isChasing,
        localX,
        localZ,
        isStunned,
        isAlerting,
        0,
        isCrouching
      );
      this.remoteInterp.stepAccum += Math.hypot(this.remoteInterp.x - prevRx, this.remoteInterp.z - prevRz);
      if (this.remoteInterp.stepAccum >= 0.92) {
        this.remoteInterp.stepAccum = 0;
        footprints?.addStep(
          this.remoteInterp.x,
          this.remoteInterp.y,
          this.remoteInterp.z,
          this.remoteInterp.yaw,
          false,
          1.35
        );
      }
      if (emitBreath && Math.hypot(this.remoteInterp.x - localX, this.remoteInterp.z - localZ) < 42) {
        breaths?.spawn(
          this.remoteInterp.x,
          this.remoteInterp.y + 2.18,
          this.remoteInterp.z,
          Math.sin(this.remoteInterp.yaw),
          Math.cos(this.remoteInterp.yaw)
        );
      }
    } else if (this.remoteRole === 'survivor' && this.remoteSurvivorMesh) {
      const st = this.remoteNetState;
      const hidden = st?.hd === 1;
      const crouching = st?.cr === 1 || hidden;
      const isDisguised = (st?.dg ?? 0) === 1;
      const flashlightOn = (st?.fl ?? 1) === 1 && !hidden && !isDisguised;
      const isSnared = (st?.sn ?? 0) > 0;
      this.remoteSurvivorMesh.group.visible = !hidden;
      if (!hidden) {
        this.remoteSurvivorMesh.update(
          dt,
          this.remoteInterp.x,
          this.remoteInterp.y,
          this.remoteInterp.z,
          this.remoteInterp.yaw,
          this.remoteInterp.speed,
          crouching,
          flashlightOn,
          isLocalOni && pulseActive && !hidden,
          isSnared,
          Math.hypot(this.remoteInterp.x - localX, this.remoteInterp.z - localZ),
          isDisguised
        );
        if (!crouching) {
          this.remoteInterp.stepAccum += Math.hypot(this.remoteInterp.x - prevRx, this.remoteInterp.z - prevRz);
          if (this.remoteInterp.stepAccum >= 0.75) {
            this.remoteInterp.stepAccum = 0;
            const surf = mapData.isPointOnCarriageway(this.remoteInterp.x, this.remoteInterp.z, 0) ? 0.145 : 0.275;
            footprints?.addStep(
              this.remoteInterp.x,
              this.remoteInterp.y,
              this.remoteInterp.z,
              this.remoteInterp.yaw,
              true,
              1.0,
              surf
            );
          }
        }
        if (emitBreath && Math.hypot(this.remoteInterp.x - localX, this.remoteInterp.z - localZ) < 42) {
          breaths?.spawn(
            this.remoteInterp.x,
            this.remoteInterp.y + (crouching ? 1.0 : 1.54),
            this.remoteInterp.z,
            Math.sin(this.remoteInterp.yaw),
            Math.cos(this.remoteInterp.yaw)
          );
        }
      }
    }

    // 2. ゲスト側：AI逃走者メッシュ更新 & 懐中電灯ライトプール割り当て
    const lightCandidates: { x: number; y: number; z: number; d: number }[] = [];
    if (this.remoteRole === 'survivor' && this.remoteNetState?.fl === 1 && this.remoteNetState?.hd !== 1) {
      const d = Math.hypot(this.remoteInterp.x - localX, this.remoteInterp.z - localZ);
      if (d < 48) {
        lightCandidates.push({ x: this.remoteInterp.x, y: this.remoteInterp.y, z: this.remoteInterp.z, d });
      }
    }

    for (const entry of this.aiSurvivors.values()) {
      const px = entry.interp.x;
      const pz = entry.interp.z;
      stepInterp(entry.interp, dt);
      const s = entry.snap;
      const camDist = Math.hypot(entry.interp.x - localX, entry.interp.z - localZ);
      entry.mesh.group.visible = s.hd !== 1 && camDist <= 95;
      entry.mesh.update(
        dt,
        entry.interp.x,
        entry.interp.y,
        entry.interp.z,
        entry.interp.yaw,
        entry.interp.speed,
        s.hd === 1,
        s.fl === 1,
        isLocalOni && pulseActive && s.hd !== 1,
        s.sn === 1,
        camDist
      );
      if (s.hd !== 1) {
        if (camDist < 70) {
          entry.interp.stepAccum += Math.hypot(entry.interp.x - px, entry.interp.z - pz);
          if (entry.interp.stepAccum >= 0.75) {
            entry.interp.stepAccum = 0;
            const surf = mapData.isPointOnCarriageway(entry.interp.x, entry.interp.z, 0) ? 0.145 : 0.275;
            footprints?.addStep(entry.interp.x, entry.interp.y, entry.interp.z, entry.interp.yaw, true, 1.0, surf);
          }
        }
        if (emitBreath && camDist < 42) {
          breaths?.spawn(
            entry.interp.x,
            entry.interp.y + 1.54,
            entry.interp.z,
            Math.sin(entry.interp.yaw),
            Math.cos(entry.interp.yaw)
          );
        }
        if (s.fl === 1 && camDist < 48) {
          lightCandidates.push({ x: entry.interp.x, y: entry.interp.y, z: entry.interp.z, d: camDist });
        }
      }
    }

    if (survivorLightPool.length > 0 && (this.aiSurvivors.size > 0 || this.remoteRole === 'survivor')) {
      lightCandidates.sort((a, b) => a.d - b.d);
      for (let i = 0; i < survivorLightPool.length; i++) {
        const l = survivorLightPool[i];
        const c = lightCandidates[i];
        if (c) {
          l.intensity = 6.5;
          l.position.set(c.x, c.y + 1.48, c.z);
        } else {
          l.intensity = 0;
        }
      }
    }

    // 3. ゲスト側：仲間AI鬼メッシュ更新
    for (const entry of this.aiChasers.values()) {
      const px = entry.interp.x;
      const pz = entry.interp.z;
      stepInterp(entry.interp, dt);
      const c = entry.snap;
      const camDist = Math.hypot(entry.interp.x - localX, entry.interp.z - localZ);
      entry.mesh.update(
        dt,
        entry.interp.x,
        entry.interp.y,
        entry.interp.z,
        entry.interp.yaw,
        entry.interp.speed,
        c.ch === 1,
        localX,
        localZ,
        c.st === 1,
        c.al === 1,
        camDist
      );
      if (camDist < 70) {
        entry.interp.stepAccum += Math.hypot(entry.interp.x - px, entry.interp.z - pz);
        if (entry.interp.stepAccum >= 0.92) {
          entry.interp.stepAccum = 0;
          footprints?.addStep(entry.interp.x, entry.interp.y, entry.interp.z, entry.interp.yaw, false, 1.35);
        }
      }
      if (emitBreath && camDist < 42) {
        breaths?.spawn(
          entry.interp.x,
          entry.interp.y + 2.18,
          entry.interp.z,
          Math.sin(entry.interp.yaw),
          Math.cos(entry.interp.yaw)
        );
      }
    }
  }

  public clearAll(): void {
    this.clearRemotePlayerMesh();
    for (const e of this.aiSurvivors.values()) {
      this.scene.remove(e.mesh.group);
    }
    this.aiSurvivors.clear();
    for (const e of this.aiChasers.values()) {
      this.scene.remove(e.mesh.group);
    }
    this.aiChasers.clear();
    this.remoteNetState = null;
    this.remoteInterp.initialized = false;
  }

  private clearRemotePlayerMesh(): void {
    if (this.remoteChaserMesh) {
      this.scene.remove(this.remoteChaserMesh.group);
      this.remoteChaserMesh = null;
    }
    if (this.remoteSurvivorMesh) {
      this.scene.remove(this.remoteSurvivorMesh.group);
      this.remoteSurvivorMesh = null;
    }
  }
}
