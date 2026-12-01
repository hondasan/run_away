import type { CollisionSystem } from '../physics/CollisionSystem';
import type { HidingSpotData } from '../types/map';
import type { MapData } from '../world/MapData';
import type { PlayerPerceptionSnapshot } from './ChaserAI';
import type { NavGraph } from './NavGraph';

export type SurvivorState = 'RUN_TO_STATION' | 'EVADE' | 'HIDE' | 'INFECTED' | 'ESCAPED';
export type SurvivorRole = 'stealth' | 'runner' | 'defender' | 'sprinter';

export interface OniAgentPos {
  x: number;
  y: number;
  z: number;
}

const ROLE_CYCLE: SurvivorRole[] = ['stealth', 'runner', 'defender', 'sprinter'];

export class SurvivorAI {
  public readonly id: number;
  public readonly role: SurvivorRole;
  public x: number;
  public y: number;
  public z: number;
  public yaw = 0; // +Z 基準: 前方ベクトル = (sin(yaw), cos(yaw))
  public speed = 0;
  public state: SurvivorState = 'RUN_TO_STATION';
  public stamina = 100;
  public flashCharges: number;
  public flashCooldown = 0;
  public snareTimer = 0;
  public hidingSpot: HidingSpotData | null = null;
  public flashlightOn = true;

  public justFlashedOni = false;
  public justStartedHide = false;
  public justExitedHide = false;
  public nearestOniDist = 999;

  private readonly mapData: MapData;
  private readonly navGraph: NavGraph;
  private readonly collision: CollisionSystem;
  private readonly hidingSpots: HidingSpotData[];
  private readonly walkSpeed: number;
  private readonly sprintSpeed: number;
  private readonly flashMaxCd: number;
  private readonly goalNodeId: number;
  private readonly repathScale: number;

  private path: number[] = [];
  private pathIndex = 0;
  private repathTimer = 0;
  private hideTimer = 0;
  private hideCooldown = 0;
  private warpAlertTimer = 0;
  private stuckTimer = 0;
  private lastCheckX: number;
  private lastCheckZ: number;
  private seekSpot: HidingSpotData | null = null;

  constructor(
    id: number,
    spawnX: number,
    spawnZ: number,
    mapData: MapData,
    navGraph: NavGraph,
    collision: CollisionSystem,
    hidingSpots: HidingSpotData[],
    walkSpeed = 3.65,
    sprintSpeed = 6.15,
    roleOverride?: SurvivorRole,
    repathScale = 1.0
  ) {
    this.id = id;
    this.repathScale = Math.max(1.0, repathScale);
    this.role = roleOverride ?? ROLE_CYCLE[id % ROLE_CYCLE.length];
    this.x = spawnX;
    this.z = spawnZ;
    this.lastCheckX = spawnX;
    this.lastCheckZ = spawnZ;
    this.y = mapData.getElevation(spawnX, spawnZ);
    this.mapData = mapData;
    this.navGraph = navGraph;
    this.collision = collision;
    this.hidingSpots = hidingSpots;

    this.walkSpeed = this.role === 'sprinter' ? Math.max(walkSpeed, 4.15) : walkSpeed;
    this.sprintSpeed =
      this.role === 'runner'
        ? Math.max(sprintSpeed, 6.65)
        : this.role === 'stealth'
          ? Math.min(sprintSpeed, 5.85)
          : sprintSpeed;
    this.flashCharges = this.role === 'defender' ? 3 : this.role === 'stealth' ? 1 : 2;
    this.flashMaxCd = this.role === 'defender' ? 11 : 14;

    const goal = mapData.getGoalPosition();
    this.goalNodeId = navGraph.findNearestNode(goal.x, goal.z);
    // 同フレームでの A* 集中を防ぐジッター初期化（最大30人分散）
    this.repathTimer = (id % 12) * 0.28;
    this.repathToStation();
  }

  public isActive(): boolean {
    return this.state !== 'INFECTED' && this.state !== 'ESCAPED';
  }

  public isHidden(): boolean {
    return this.state === 'HIDE';
  }

  public markInfected(): void {
    this.state = 'INFECTED';
    this.speed = 0;
    this.hidingSpot = null;
    this.seekSpot = null;
    this.flashlightOn = false;
  }

  public applySnare(durationSec: number): void {
    this.snareTimer = Math.max(this.snareTimer, durationSec);
    if (this.state === 'HIDE') {
      this.hidingSpot = null;
      this.seekSpot = null;
      this.state = 'EVADE';
      this.flashlightOn = true;
      this.repathTimer = 0;
    }
  }

  public notifyWarpAlert(warpX: number, warpZ: number): void {
    if (!this.isActive()) return;
    const d = Math.hypot(warpX - this.x, warpZ - this.z);
    if (d <= 95) {
      this.warpAlertTimer = 6.5;
      this.repathTimer = 0;
    }
  }

  public toPerceptionSnapshot(): PlayerPerceptionSnapshot {
    return {
      x: this.x,
      y: this.y,
      z: this.z,
      isCrouching: this.state === 'HIDE',
      flashlightOn: this.flashlightOn,
      noiseLevel: this.speed > 4.6 ? 1.0 : this.speed > 0.8 ? 0.38 : 0.02,
      hidingSpot: this.hidingSpot,
    };
  }

  public update(
    dt: number,
    onis: OniAgentPos[],
    goalPos: { x: number; z: number },
    goalRadius: number,
    allowStationEscape = true
  ): void {
    this.justFlashedOni = false;
    this.justStartedHide = false;
    this.justExitedHide = false;
    if (!this.isActive()) return;

    this.flashCooldown = Math.max(0, this.flashCooldown - dt);
    this.snareTimer = Math.max(0, this.snareTimer - dt);
    this.hideCooldown = Math.max(0, this.hideCooldown - dt);
    this.warpAlertTimer = Math.max(0, this.warpAlertTimer - dt);

    let minOniDist = Infinity;
    let nearestOni: OniAgentPos | null = null;
    for (const o of onis) {
      const d = Math.hypot(o.x - this.x, o.z - this.z);
      if (d < minOniDist) {
        minOniDist = d;
        nearestOni = o;
      }
    }
    this.nearestOniDist = minOniDist;

    // 1. 澄川駅へ到達したら脱出完了（時間制限サバイバル時は無効）
    const distGoal = Math.hypot(goalPos.x - this.x, goalPos.z - this.z);
    if (allowStationEscape && distGoal <= goalRadius && this.state !== 'HIDE') {
      this.state = 'ESCAPED';
      this.speed = 0;
      this.hidingSpot = null;
      this.flashlightOn = false;
      return;
    }

    // 2. 本気潜伏中の処理（ライトを消して鬼が遠ざかるまでじっと隠れる）
    if (this.state === 'HIDE') {
      this.hideTimer -= dt;
      this.speed = 0;
      this.flashlightOn = false;
      this.stamina = Math.min(100, this.stamina + 30 * dt);
      const safeToLeave = this.hideTimer <= 0 && minOniDist > 34;
      const maxTimeReached = this.hideTimer <= -6.0;
      if (safeToLeave || maxTimeReached) {
        this.hidingSpot = null;
        this.flashlightOn = true;
        this.hideCooldown = 7.5;
        this.state = minOniDist < 26 ? 'EVADE' : 'RUN_TO_STATION';
        this.justExitedHide = true;
        this.repathTimer = 0;
      }
      return;
    }

    // 3. 至近距離の鬼に対して閃光反撃
    if (minOniDist < 8.8 && this.flashCharges > 0 && this.flashCooldown <= 0 && this.snareTimer <= 0) {
      this.flashCharges -= 1;
      this.flashCooldown = this.flashMaxCd;
      this.justFlashedOni = true;
    }

    // 4. 鬼接近・ワープ警戒時の本気潜伏／回避判定
    const hideSenseDist = this.role === 'stealth' ? 36 : this.warpAlertTimer > 0 ? 40 : 25;
    if (minOniDist < hideSenseDist && nearestOni && this.snareTimer <= 0 && this.hideCooldown <= 0) {
      if (!this.seekSpot) {
        const wantHide =
          this.role === 'stealth' ||
          this.warpAlertTimer > 0 ||
          this.stamina < 28 ||
          minOniDist < 22;
        if (wantHide) {
          this.seekSpot = this.findNearbyHidingSpot(nearestOni, this.role === 'stealth' ? 24 : 18);
        }
      }
      if (this.seekSpot) {
        const sd = Math.hypot(this.seekSpot.x - this.x, this.seekSpot.z - this.z);
        if (sd < 2.2) {
          this.state = 'HIDE';
          this.hidingSpot = this.seekSpot;
          this.seekSpot = null;
          this.hideTimer = this.role === 'stealth' ? 13 + Math.random() * 6 : 7.5 + Math.random() * 3.5;
          this.flashlightOn = false;
          this.speed = 0;
          this.justStartedHide = true;
          return;
        }
        // 潜伏場所へ向かう間は隠密のため懐中電灯を消して走る
        this.flashlightOn = minOniDist > 26;
        const hideMoveSpeed = this.stamina > 8 ? this.sprintSpeed : this.walkSpeed;
        this.moveDirect(dt, this.seekSpot.x, this.seekSpot.z, hideMoveSpeed);
        this.stamina = Math.max(0, this.stamina - 13 * dt);
        return;
      }
    } else if (this.seekSpot && (minOniDist >= hideSenseDist + 6 || this.snareTimer > 0)) {
      this.seekSpot = null;
    }

    this.flashlightOn = true;

    const evadeDist = this.role === 'sprinter' ? 22 : 29;
    if (minOniDist < evadeDist && nearestOni) {
      if (this.state !== 'EVADE') {
        this.state = 'EVADE';
        this.repathTimer = 0;
      }
    } else if (this.state === 'EVADE' && minOniDist > 38 && this.warpAlertTimer <= 0) {
      this.state = 'RUN_TO_STATION';
      this.repathTimer = 0;
    }

    // 5. 移動速度・経路選択
    this.repathTimer -= dt;
    let targetSpeed = this.walkSpeed;
    const drainMul = this.role === 'runner' ? 0.72 : 1.0;

    if (this.state === 'EVADE' && nearestOni) {
      const canSprint = this.stamina > 6;
      if (canSprint) {
        targetSpeed = this.sprintSpeed;
        this.stamina = Math.max(0, this.stamina - 15 * drainMul * dt);
      } else {
        targetSpeed = this.walkSpeed;
        this.stamina = Math.min(100, this.stamina + 14 * dt);
      }
      if (this.repathTimer <= 0) {
        this.repathTimer = 1.45 * this.repathScale;
        this.repathEvade(nearestOni, goalPos);
      }
    } else {
      const jog = this.stamina > 30;
      const jogMul = this.role === 'sprinter' ? 1.24 : 1.18;
      targetSpeed = jog ? this.walkSpeed * jogMul : this.walkSpeed;
      this.stamina = Math.min(100, this.stamina + 13 * dt);

      // 澄川駅広場（28m以内）に入ったら A* を卒業し、駅中央の開放口へ直進進入する（駅脱出ルール時のみ）
      if (allowStationEscape && distGoal <= 28) {
        const snareMul = this.snareTimer > 0 ? 0.22 : 1.0;
        const approachTarget = this.computeStationApproachPoint(goalPos);
        this.moveDirect(dt, approachTarget.x, approachTarget.z, targetSpeed * snareMul);
        return;
      }

      if (this.repathTimer <= 0 || (!allowStationEscape && this.pathIndex >= this.path.length)) {
        this.repathTimer = (allowStationEscape ? 3.2 : 4.2) * this.repathScale;
        if (allowStationEscape) {
          this.repathToStation();
        } else {
          this.repathWander(nearestOni);
        }
      }
    }

    if (this.snareTimer > 0) {
      targetSpeed *= 0.22;
    }

    if (allowStationEscape) {
      this.followPath(dt, targetSpeed, goalPos.x, goalPos.z);
    } else {
      const lastNode =
        this.path.length > 0 ? this.navGraph.nodes[this.path[this.path.length - 1]] : null;
      this.followPath(dt, targetSpeed, lastNode ? lastNode.x : this.x, lastNode ? lastNode.z : this.z);
    }

    // 6. スタック検知（建物の角等で 1.5s 以上進めない場合は道路ノードへ再経路）
    this.stuckTimer += dt;
    if (this.stuckTimer >= 1.5) {
      const moved = Math.hypot(this.x - this.lastCheckX, this.z - this.lastCheckZ);
      this.lastCheckX = this.x;
      this.lastCheckZ = this.z;
      this.stuckTimer = 0;
      if (moved < 0.45 && this.snareTimer <= 0) {
        if (this.state === 'EVADE' && nearestOni) {
          this.repathEvade(nearestOni, goalPos);
        } else if (allowStationEscape) {
          this.repathToStation();
        } else {
          this.repathWander(nearestOni);
        }
      }
    }
  }

  /**
   * 澄川駅の4隅支柱（±7.7m）を避けて、東西南北の広い開放口を通って中心ゴールへ向かう誘導点を返す。
   */
  private computeStationApproachPoint(goalPos: { x: number; z: number }): { x: number; z: number } {
    const dx = this.x - goalPos.x;
    const dz = this.z - goalPos.z;
    if (Math.abs(dx) > 5.0 && Math.abs(dz) > 5.0) {
      if (Math.abs(dz) >= Math.abs(dx)) {
        return { x: goalPos.x, z: goalPos.z + (dz > 0 ? 9.5 : -9.5) };
      }
      return { x: goalPos.x + (dx > 0 ? 9.5 : -9.5), z: goalPos.z };
    }
    return { x: goalPos.x, z: goalPos.z };
  }

  private findNearbyHidingSpot(nearestOni: OniAgentPos, maxDist: number): HidingSpotData | null {
    let best: HidingSpotData | null = null;
    let bestScore = -Infinity;
    const oniToMe = Math.hypot(nearestOni.x - this.x, nearestOni.z - this.z);
    for (const s of this.hidingSpots) {
      const d = Math.hypot(s.x - this.x, s.z - this.z);
      if (d > maxDist) continue;
      const dOni = Math.hypot(s.x - nearestOni.x, s.z - nearestOni.z);
      if (dOni + 1.0 < oniToMe) continue;
      const score = dOni - d * 1.15;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return best;
  }

  private repathToStation(): void {
    const startId = this.navGraph.findNearestNode(this.x, this.z);
    this.path = this.navGraph.findPath(startId, this.goalNodeId);
    this.pathIndex = this.path.length > 1 ? 1 : 0;
  }

  private repathWander(nearestOni: OniAgentPos | null): void {
    const nodes = this.navGraph.nodes;
    if (nodes.length === 0) return;
    let bestId = -1;
    let bestScore = -Infinity;
    for (let k = 0; k < 24; k++) {
      const n = nodes[Math.floor(Math.random() * nodes.length)];
      const dSelf = Math.hypot(n.x - this.x, n.z - this.z);
      if (dSelf < 80 || dSelf > 360) continue;
      const dOni = nearestOni ? Math.hypot(n.x - nearestOni.x, n.z - nearestOni.z) : 120;
      const score = dOni * 1.1 + Math.random() * 45;
      if (score > bestScore) {
        bestScore = score;
        bestId = n.id;
      }
    }
    if (bestId < 0) {
      bestId = nodes[Math.floor(Math.random() * nodes.length)].id;
    }
    const startId = this.navGraph.findNearestNode(this.x, this.z);
    this.path = this.navGraph.findPath(startId, bestId);
    this.pathIndex = this.path.length > 1 ? 1 : 0;
  }

  private repathEvade(oni: OniAgentPos, goalPos: { x: number; z: number }): void {
    let bestNode = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < this.navGraph.nodes.length; i += 3) {
      const n = this.navGraph.nodes[i];
      const dSelf = Math.hypot(n.x - this.x, n.z - this.z);
      if (dSelf < 35 || dSelf > 95) continue;
      const dOni = Math.hypot(n.x - oni.x, n.z - oni.z);
      const dGoal = Math.hypot(n.x - goalPos.x, n.z - goalPos.z);
      const stationWeight = this.role === 'sprinter' ? 0.65 : 0.4;
      const score = dOni * 1.4 - dGoal * stationWeight;
      if (score > bestScore) {
        bestScore = score;
        bestNode = n.id;
      }
    }
    if (bestNode >= 0) {
      const startId = this.navGraph.findNearestNode(this.x, this.z);
      this.path = this.navGraph.findPath(startId, bestNode);
      this.pathIndex = this.path.length > 1 ? 1 : 0;
    }
  }

  private followPath(dt: number, targetSpeed: number, fallbackX: number, fallbackZ: number): void {
    if (this.pathIndex < this.path.length) {
      const node = this.navGraph.nodes[this.path[this.pathIndex]];
      if (Math.hypot(node.x - this.x, node.z - this.z) < 2.1) {
        this.pathIndex++;
      }
      if (this.pathIndex < this.path.length) {
        const next = this.navGraph.nodes[this.path[this.pathIndex]];
        this.moveDirect(dt, next.x, next.z, targetSpeed);
        return;
      }
    }
    this.moveDirect(dt, fallbackX, fallbackZ, targetSpeed);
  }

  private moveDirect(dt: number, tx: number, tz: number, targetSpeed: number): void {
    const dx = tx - this.x;
    const dz = tz - this.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) {
      this.speed = 0;
      return;
    }
    const nx = dx / dist;
    const nz = dz / dist;
    const step = Math.min(dist, targetSpeed * dt);
    const res = this.collision.resolveMovement(this.x, this.z, this.x + nx * step, this.z + nz * step, 0.36);
    this.x = res.x;
    this.z = res.z;
    this.y = this.mapData.getElevation(this.x, this.z);
    this.speed = dt > 0 ? Math.min(targetSpeed, step / dt) : targetSpeed;

    const desiredYaw = Math.atan2(nx, nz);
    let diff = desiredYaw - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.yaw += diff * Math.min(1, dt * 9);
  }
}
