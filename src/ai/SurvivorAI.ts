import type { CollisionSystem } from '../physics/CollisionSystem';
import type { HidingSpotData } from '../types/map';
import type { MapData } from '../world/MapData';
import type { PlayerPerceptionSnapshot } from './ChaserAI';
import type { NavGraph } from './NavGraph';

export type SurvivorState = 'RUN_TO_STATION' | 'EVADE' | 'HIDE' | 'INFECTED' | 'ESCAPED';

export interface OniAgentPos {
  x: number;
  y: number;
  z: number;
}

export class SurvivorAI {
  public readonly id: number;
  public x: number;
  public y: number;
  public z: number;
  public yaw = 0; // +Z 基準: 前方ベクトル = (sin(yaw), cos(yaw))
  public speed = 0;
  public state: SurvivorState = 'RUN_TO_STATION';
  public stamina = 100;
  public flashCharges = 2;
  public flashCooldown = 0;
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
  private readonly goalNodeId: number;

  private path: number[] = [];
  private pathIndex = 0;
  private repathTimer = 0;
  private hideTimer = 0;

  constructor(
    id: number,
    spawnX: number,
    spawnZ: number,
    mapData: MapData,
    navGraph: NavGraph,
    collision: CollisionSystem,
    hidingSpots: HidingSpotData[],
    walkSpeed = 3.65,
    sprintSpeed = 6.15
  ) {
    this.id = id;
    this.x = spawnX;
    this.z = spawnZ;
    this.y = mapData.getElevation(spawnX, spawnZ);
    this.mapData = mapData;
    this.navGraph = navGraph;
    this.collision = collision;
    this.hidingSpots = hidingSpots;
    this.walkSpeed = walkSpeed;
    this.sprintSpeed = sprintSpeed;

    const goal = mapData.getGoalPosition();
    this.goalNodeId = navGraph.findNearestNode(goal.x, goal.z);
    this.repathToStation();
  }

  public isActive(): boolean {
    return this.state !== 'INFECTED' && this.state !== 'ESCAPED';
  }

  public markInfected(): void {
    this.state = 'INFECTED';
    this.speed = 0;
    this.hidingSpot = null;
    this.flashlightOn = false;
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
    goalRadius: number
  ): void {
    this.justFlashedOni = false;
    this.justStartedHide = false;
    this.justExitedHide = false;
    if (!this.isActive()) return;

    this.flashCooldown = Math.max(0, this.flashCooldown - dt);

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

    // 澄川駅へ到達したら脱出完了
    const distGoal = Math.hypot(goalPos.x - this.x, goalPos.z - this.z);
    if (distGoal <= goalRadius && this.state !== 'HIDE') {
      this.state = 'ESCAPED';
      this.speed = 0;
      this.hidingSpot = null;
      this.flashlightOn = false;
      return;
    }

    // 潜伏中の処理
    if (this.state === 'HIDE') {
      this.hideTimer -= dt;
      this.speed = 0;
      this.stamina = Math.min(100, this.stamina + 28 * dt);
      if (minOniDist < 3.1 || this.hideTimer <= 0) {
        this.hidingSpot = null;
        this.flashlightOn = true;
        this.state = minOniDist < 26 ? 'EVADE' : 'RUN_TO_STATION';
        this.justExitedHide = true;
        this.repathTimer = 0;
      }
      return;
    }

    // 至近距離の鬼に対して閃光反撃
    if (minOniDist < 8.6 && this.flashCharges > 0 && this.flashCooldown <= 0) {
      this.flashCharges -= 1;
      this.flashCooldown = 14;
      this.justFlashedOni = true;
    }

    // 鬼接近時の回避・潜伏判定
    if (minOniDist < 28 && nearestOni) {
      if (this.state !== 'EVADE') {
        this.state = 'EVADE';
        this.repathTimer = 0;
      }
      // 追い詰められたりスタミナが苦しい時は近くの隠れ場所へ飛び込む
      if (minOniDist < 17 && (this.stamina < 24 || Math.random() < 0.08 * dt * 8)) {
        const spot = this.findNearbyHidingSpot(nearestOni);
        if (spot) {
          const sd = Math.hypot(spot.x - this.x, spot.z - this.z);
          if (sd < 2.2) {
            this.state = 'HIDE';
            this.hidingSpot = spot;
            this.hideTimer = 3.8 + Math.random() * 2.5;
            this.flashlightOn = false;
            this.speed = 0;
            this.justStartedHide = true;
            return;
          }
          this.moveDirect(dt, spot.x, spot.z, this.sprintSpeed);
          this.stamina = Math.max(0, this.stamina - 14 * dt);
          return;
        }
      }
    } else if (this.state === 'EVADE' && minOniDist > 38) {
      this.state = 'RUN_TO_STATION';
      this.repathTimer = 0;
    }

    // 移動目標計算＆A*追従
    this.repathTimer -= dt;
    let targetSpeed = this.walkSpeed;

    if (this.state === 'EVADE' && nearestOni) {
      const canSprint = this.stamina > 6;
      if (canSprint) {
        targetSpeed = this.sprintSpeed;
        this.stamina = Math.max(0, this.stamina - 16 * dt);
      } else {
        targetSpeed = this.walkSpeed;
        this.stamina = Math.min(100, this.stamina + 14 * dt);
      }
      if (this.repathTimer <= 0 || this.pathIndex >= this.path.length) {
        this.repathTimer = 1.25;
        this.repathEvade(nearestOni, goalPos);
      }
    } else {
      // 通常は軽いジョグ〜徒歩（鬼側が追いつける余地を作るバランス）
      const jog = this.stamina > 35;
      targetSpeed = jog ? this.walkSpeed * 1.18 : this.walkSpeed;
      this.stamina = Math.min(100, this.stamina + 12 * dt);
      if (this.repathTimer <= 0 || this.pathIndex >= this.path.length) {
        this.repathTimer = 2.5;
        this.repathToStation();
      }
    }

    this.followPath(dt, targetSpeed, goalPos.x, goalPos.z);
  }

  private findNearbyHidingSpot(nearestOni: OniAgentPos): HidingSpotData | null {
    let best: HidingSpotData | null = null;
    let bestDist = 16;
    const oniToMe = Math.hypot(nearestOni.x - this.x, nearestOni.z - this.z);
    for (const s of this.hidingSpots) {
      const d = Math.hypot(s.x - this.x, s.z - this.z);
      if (d > bestDist) continue;
      const dOni = Math.hypot(s.x - nearestOni.x, s.z - nearestOni.z);
      if (dOni + 1.5 < oniToMe) continue;
      bestDist = d;
      best = s;
    }
    return best;
  }

  private repathToStation(): void {
    const startId = this.navGraph.findNearestNode(this.x, this.z);
    this.path = this.navGraph.findPath(startId, this.goalNodeId);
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
      const score = dOni * 1.4 - dGoal * 0.4;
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
      if (Math.hypot(node.x - this.x, node.z - this.z) < 1.8) {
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
