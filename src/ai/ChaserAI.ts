import type { CollisionSystem } from '../physics/CollisionSystem';
import type { DifficultySettings, HidingSpotData } from '../types/map';
import type { MapData } from '../world/MapData';
import type { NavGraph } from './NavGraph';

export type ChaserState = 'PATROL' | 'INVESTIGATE' | 'CHASE' | 'BREACH_HIDE';

export interface PlayerPerceptionSnapshot {
  x: number;
  y: number;
  z: number;
  isCrouching: boolean;
  flashlightOn: boolean;
  noiseLevel: number;
  hidingSpot: HidingSpotData | null;
}

export interface ChaserTacticalHint {
  targetVx?: number;
  targetVz?: number;
  role?: 'direct' | 'flank';
  goalPos?: { x: number; z: number } | null;
  stickyHuman?: boolean;
}

export class ChaserAI {
  public x: number;
  public y: number;
  public z: number;
  public yaw = 0;
  public speed = 0;
  public state: ChaserState = 'PATROL';
  public breachSpot: HidingSpotData | null = null;
  public caughtTriggered = false;
  public justSpotted = false;
  public justLostSight = false;
  public hasDirectSight = false;
  public stunTimer = 0;
  public alertPauseTimer = 0;

  private readonly mapData: MapData;
  private readonly navGraph: NavGraph;
  private readonly collision: CollisionSystem;
  private readonly settings: DifficultySettings;
  private readonly smartMode: boolean;

  private path: number[] = [];
  private pathIndex = 0;
  private repathTimer = 0;
  private lastSeenPos: { x: number; z: number } | null = null;
  private investigatePos: { x: number; z: number } | null = null;
  private investigateWaitTimer = 0;
  private timeSinceSeenPlayer = 999;
  private chaseDuration = 0;
  private stuckTimer = 0;
  private lastCheckX: number;
  private lastCheckZ: number;
  private lastTargetVelX = 0;
  private lastTargetVelZ = 0;

  constructor(
    spawnX: number,
    spawnZ: number,
    mapData: MapData,
    navGraph: NavGraph,
    collision: CollisionSystem,
    settings: DifficultySettings,
    smartMode = false
  ) {
    this.x = spawnX;
    this.z = spawnZ;
    this.lastCheckX = spawnX;
    this.lastCheckZ = spawnZ;
    this.y = mapData.getElevation(spawnX, spawnZ);
    this.mapData = mapData;
    this.navGraph = navGraph;
    this.collision = collision;
    this.settings = settings;
    this.smartMode = smartMode;
    this.repathTimer = Math.random() * 0.45;
    this.pickRandomPatrolTarget();
  }

  /**
   * フラッシュ目くらまし等で鬼を一定時間ひるませる。
   */
  public applyStun(durationSec: number): void {
    this.stunTimer = Math.max(this.stunTimer, durationSec);
    this.speed = 0;
    this.hasDirectSight = false;
    if (this.state === 'BREACH_HIDE') {
      this.breachSpot = null;
      this.state = 'CHASE';
    }
  }

  /**
   * プレイヤーが隠れ場所へ入った瞬間に呼ばれ、青鬼ルール（見られていたら強制破り）を判定する。
   */
  public notifyPlayerEnteredHiding(spot: HidingSpotData, player: PlayerPerceptionSnapshot): void {
    if (this.stunTimer > 0) {
      this.state = 'INVESTIGATE';
      this.investigatePos = this.lastSeenPos ? { ...this.lastSeenPos } : { x: this.x, z: this.z };
      this.investigateWaitTimer = 3.0;
      this.repathTimer = 0;
      return;
    }

    const dist = Math.hypot(player.x - this.x, player.z - this.z);
    const los =
      dist < this.settings.visionRange + 8 &&
      this.collision.hasLineOfSight(this.x, this.y + 2.2, this.z, player.x, player.y + 1.3, player.z);

    if ((this.state === 'CHASE' && (los || dist < 6)) || (los && dist < 16)) {
      this.state = 'BREACH_HIDE';
      this.breachSpot = spot;
      this.investigatePos = { x: spot.x, z: spot.z };
      this.repathTimer = 0;
    } else if (this.state === 'CHASE') {
      // 視線を切って隠れた場合は最終目撃地点周辺を捜索するが見抜けない（プレイヤー現在地はリークしない）
      this.state = 'INVESTIGATE';
      this.investigatePos = this.lastSeenPos ? { ...this.lastSeenPos } : { x: this.x, z: this.z };
      this.investigateWaitTimer = 3.0;
      this.repathTimer = 0;
    }
  }

  /**
   * ディレクター制御により、未遭遇が続いたときにプレイヤー前方の離れた道路へ巡回先を切り替える。
   */
  public steerPatrolNearPlayer(playerX: number, playerZ: number): void {
    this.steerPatrolToZone(playerX, playerZ, 95, 165);
  }

  /**
   * 戦術指示（澄川駅周辺封鎖／指定エリア周辺集結）に応じて巡回目標をゾーン内ノードへ切り替える。
   */
  public steerPatrolToZone(centerX: number, centerZ: number, minR = 10, maxR = 40): void {
    if (this.state === 'CHASE' || this.state === 'BREACH_HIDE') return;
    const candidates = this.navGraph.nodes.filter((n) => {
      const d = Math.hypot(n.x - centerX, n.z - centerZ);
      return d >= minR && d <= maxR;
    });
    const pool =
      candidates.length > 0
        ? candidates
        : this.navGraph.nodes.filter((n) => Math.hypot(n.x - centerX, n.z - centerZ) <= maxR + 40);
    if (pool.length === 0) return;
    const target = pool[Math.floor(Math.random() * pool.length)];
    const startId = this.navGraph.findNearestNode(this.x, this.z);
    this.path = this.navGraph.findPath(startId, target.id);
    this.pathIndex = 0;
  }

  public update(dt: number, player: PlayerPerceptionSnapshot, tactical?: ChaserTacticalHint): void {
    this.justSpotted = false;
    this.justLostSight = false;
    if (this.caughtTriggered) return;

    if (this.smartMode && tactical?.targetVx !== undefined && tactical?.targetVz !== undefined) {
      this.lastTargetVelX = tactical.targetVx;
      this.lastTargetVelZ = tactical.targetVz;
    }

    if (this.stunTimer > 0) {
      this.stunTimer = Math.max(0, this.stunTimer - dt);
      this.speed = 0;
      this.hasDirectSight = false;
      return;
    }

    if (this.alertPauseTimer > 0) {
      this.alertPauseTimer = Math.max(0, this.alertPauseTimer - dt);
      const desiredYaw = Math.atan2(player.x - this.x, player.z - this.z);
      this.yaw = lerpAngle(this.yaw, desiredYaw, Math.min(1, dt * 12));
      this.speed = 0;
      this.hasDirectSight = true;
      return;
    }

    const dist = Math.hypot(player.x - this.x, player.z - this.z);

    // 隠れている状態の処理
    if (player.hidingSpot) {
      this.hasDirectSight = false;
      this.chaseDuration = 0;
      if (this.state === 'BREACH_HIDE' && this.breachSpot) {
        const distToSpot = Math.hypot(this.breachSpot.x - this.x, this.breachSpot.z - this.z);
        if (distToSpot < 2.2) {
          this.caughtTriggered = true;
          return;
        }
        this.moveTowardsPoint(dt, this.breachSpot.x, this.breachSpot.z, this.settings.chaserChaseSpeed);
        return;
      }
      // 隠れてバレていない場合：追跡中なら捜索に落ち、徘徊中ならそのまま通り過ぎる
      if (this.state === 'CHASE') {
        const base = this.lastSeenPos ?? { x: this.x, z: this.z };
        this.enterInvestigate(base.x, base.z, 3.2);
        this.justLostSight = true;
      }
    } else {
      if (this.state === 'BREACH_HIDE') {
        // プレイヤーが隠れ場所から飛び出したので通常の追跡に戻る
        this.state = 'CHASE';
        this.breachSpot = null;
      }

      // 視認判定
      const spotted = this.canSeePlayer(player, dist);
      this.hasDirectSight = spotted;
      if (spotted) {
        if (this.state !== 'CHASE') {
          this.justSpotted = true;
          this.alertPauseTimer = 0.65;
          this.chaseDuration = 0;
        }
        this.state = 'CHASE';
        if (this.smartMode && tactical?.targetVx === undefined && this.lastSeenPos && dt > 0.001) {
          const dvx = (player.x - this.lastSeenPos.x) / Math.max(dt, 0.05);
          const dvz = (player.z - this.lastSeenPos.z) / Math.max(dt, 0.05);
          if (Math.hypot(dvx, dvz) < 12) {
            this.lastTargetVelX = dvx;
            this.lastTargetVelZ = dvz;
          }
        }
        this.lastSeenPos = { x: player.x, z: player.z };
        this.investigatePos = { x: player.x, z: player.z };
        this.timeSinceSeenPlayer = 0;
      } else {
        const prevSeen = this.timeSinceSeenPlayer;
        this.timeSinceSeenPlayer += dt;
        if (this.state === 'CHASE' && prevSeen === 0) {
          this.justLostSight = true;
        }

        // 聴覚判定（ダッシュ等）
        const hearRange = this.settings.hearingRunRange * player.noiseLevel;
        if (dist < hearRange && this.state === 'PATROL') {
          this.state = 'INVESTIGATE';
          this.investigatePos = { x: player.x, z: player.z };
          this.investigateWaitTimer = 3.5;
          this.repathTimer = 0;
        } else if (
          this.state === 'CHASE' &&
          player.noiseLevel >= 0.85 &&
          dist < hearRange * 0.7
        ) {
          // 視線切り直後に至近距離で全力ダッシュしている場合はおおよその方向だけ捕捉
          this.lastSeenPos = { x: player.x, z: player.z };
        }

        const baseLoseSight = player.flashlightOn ? 2.8 : 1.8;
        const loseSightSec = this.smartMode && tactical?.stickyHuman ? baseLoseSight + 1.6 : baseLoseSight;
        if (this.state === 'CHASE' && this.timeSinceSeenPlayer > loseSightSec) {
          const base = this.lastSeenPos ?? { x: this.x, z: this.z };
          this.enterInvestigate(base.x, base.z, 3.2);
          this.justLostSight = true;
        }
      }

      // 非潜伏時の捕獲判定
      if (dist < 1.45) {
        this.caughtTriggered = true;
        return;
      }
    }

    // ステート別移動
    if (this.state === 'CHASE') {
      this.chaseDuration += dt;
      const fatigueMul = this.chaseDuration > 12 && this.chaseDuration % 14 > 12 ? 0.88 : 1.0;
      const chaseSpeed = this.settings.chaserChaseSpeed * fatigueMul;

      this.repathTimer -= dt;
      if (this.hasDirectSight && dist < (this.smartMode ? 16 : 24)) {
        this.moveDirect(dt, player.x, player.z, chaseSpeed);
      } else if (this.smartMode && this.hasDirectSight) {
        const aim = this.computeInterceptPoint(player.x, player.z, dist, tactical);
        this.moveTowardsPoint(dt, aim.x, aim.z, chaseSpeed);
      } else {
        const target = this.lastSeenPos ?? { x: this.x, z: this.z };
        const aim =
          this.smartMode && tactical?.role === 'flank'
            ? this.computeInterceptPoint(target.x, target.z, dist, tactical)
            : target;
        const distToLast = Math.hypot(target.x - this.x, target.z - this.z);
        if (distToLast < 2.0) {
          this.enterInvestigate(target.x, target.z, 3.2);
          this.chaseDuration = 0;
          this.justLostSight = true;
          this.speed = 0;
        } else {
          this.moveTowardsPoint(dt, aim.x, aim.z, chaseSpeed);
        }
      }
    } else if (this.state === 'INVESTIGATE' && this.investigatePos) {
      this.chaseDuration = 0;
      const distToTarget = Math.hypot(this.investigatePos.x - this.x, this.investigatePos.z - this.z);
      if (distToTarget < 2.2) {
        this.speed = 0;
        this.investigateWaitTimer -= dt;
        this.yaw += dt * 1.4; // キョロキョロ見回す
        if (this.investigateWaitTimer <= 0) {
          this.state = 'PATROL';
          this.investigatePos = null;
          this.pickRandomPatrolTarget(tactical?.goalPos);
        }
      } else {
        this.moveTowardsPoint(dt, this.investigatePos.x, this.investigatePos.z, this.settings.chaserWalkSpeed * 1.35);
      }
    } else {
      // PATROL
      this.chaseDuration = 0;
      if (this.path.length === 0 || this.pathIndex >= this.path.length) {
        this.pickRandomPatrolTarget(tactical?.goalPos);
      }
      this.followPath(dt, this.settings.chaserWalkSpeed);
    }

    // オンライン最善AI用スタック検知＆回避
    if (this.smartMode && !(this.state === 'INVESTIGATE' && this.speed === 0)) {
      this.stuckTimer += dt;
      if (this.stuckTimer >= 1.4) {
        const moved = Math.hypot(this.x - this.lastCheckX, this.z - this.lastCheckZ);
        this.lastCheckX = this.x;
        this.lastCheckZ = this.z;
        this.stuckTimer = 0;
        if (moved < 0.45) {
          this.repathTimer = 0;
          this.path = [];
          if (this.state === 'PATROL') {
            this.pickRandomPatrolTarget(tactical?.goalPos);
          }
        }
      }
    }
  }

  private enterInvestigate(baseX: number, baseZ: number, waitSec: number): void {
    this.state = 'INVESTIGATE';
    this.investigateWaitTimer = waitSec;
    this.repathTimer = 0;
    if (this.smartMode) {
      const vMag = Math.hypot(this.lastTargetVelX, this.lastTargetVelZ);
      if (vMag > 0.6 && this.navGraph.nodes.length > 0) {
        const projX = baseX + (this.lastTargetVelX / vMag) * 14;
        const projZ = baseZ + (this.lastTargetVelZ / vMag) * 14;
        const n = this.navGraph.nodes[this.navGraph.findNearestNode(projX, projZ)];
        this.investigatePos = { x: n.x, z: n.z };
        return;
      }
    }
    this.investigatePos = { x: baseX, z: baseZ };
  }

  private computeInterceptPoint(
    baseX: number,
    baseZ: number,
    dist: number,
    tactical?: ChaserTacticalHint
  ): { x: number; z: number } {
    const isFlank = tactical?.role === 'flank' && dist > 8;
    const vMag = Math.hypot(this.lastTargetVelX, this.lastTargetVelZ);
    const leadSec = isFlank ? 2.2 : dist > 10 ? 0.7 : 0;
    const maxLead = isFlank ? 22 : 8;
    let tx = baseX;
    let tz = baseZ;
    if (vMag > 0.35 && leadSec > 0) {
      const lead = Math.min(maxLead, vMag * leadSec);
      tx += (this.lastTargetVelX / vMag) * lead;
      tz += (this.lastTargetVelZ / vMag) * lead;
    }
    if (isFlank && tactical?.goalPos) {
      const gx = tactical.goalPos.x - baseX;
      const gz = tactical.goalPos.z - baseZ;
      const gd = Math.hypot(gx, gz);
      if (gd > 8) {
        tx += (gx / gd) * 8;
        tz += (gz / gd) * 8;
      }
    }
    if (this.navGraph.nodes.length > 0) {
      const n = this.navGraph.nodes[this.navGraph.findNearestNode(tx, tz)];
      return { x: n.x, z: n.z };
    }
    return { x: tx, z: tz };
  }

  private canSeePlayer(player: PlayerPerceptionSnapshot, dist: number): boolean {
    if (player.hidingSpot) return false;
    let range = this.settings.visionRange;
    if (player.flashlightOn) range += 8;
    if (player.isCrouching) range -= 8;
    if (dist > range) return false;

    if (dist > 6.5) {
      const toPX = (player.x - this.x) / dist;
      const toPZ = (player.z - this.z) / dist;
      const fwdX = Math.sin(this.yaw);
      const fwdZ = Math.cos(this.yaw);
      const dot = toPX * fwdX + toPZ * fwdZ;
      if (dot < 0.35) return false; // 約 ±70° 視野角
    }

    return this.collision.hasLineOfSight(this.x, this.y + 2.2, this.z, player.x, player.y + 1.35, player.z);
  }

  private pickRandomPatrolTarget(goalPos?: { x: number; z: number } | null): void {
    if (this.navGraph.nodes.length === 0) return;
    const startId = this.navGraph.findNearestNode(this.x, this.z);
    let pool = this.navGraph.nodes;
    if (this.smartMode && goalPos && Math.random() < 0.45) {
      const stationRing = this.navGraph.nodes.filter((n) => {
        const d = Math.hypot(n.x - goalPos.x, n.z - goalPos.z);
        return d >= 25 && d <= 220;
      });
      if (stationRing.length > 0) {
        pool = stationRing;
      }
    }
    const target = pool[Math.floor(Math.random() * pool.length)];
    this.path = this.navGraph.findPath(startId, target.id);
    this.pathIndex = 0;
  }

  private computePathTo(tx: number, tz: number): void {
    const startId = this.navGraph.findNearestNode(this.x, this.z);
    const goalId = this.navGraph.findNearestNode(tx, tz);
    this.path = this.navGraph.findPath(startId, goalId);
    this.pathIndex = this.path.length > 1 ? 1 : 0;
  }

  private moveTowardsPoint(dt: number, tx: number, tz: number, targetSpeed: number): void {
    const dist = Math.hypot(tx - this.x, tz - this.z);
    if (
      dist < 18 &&
      this.collision.hasLineOfSight(this.x, this.y + 2.0, this.z, tx, this.mapData.getElevation(tx, tz) + 1.0, tz)
    ) {
      this.moveDirect(dt, tx, tz, targetSpeed);
      return;
    }
    this.repathTimer -= dt;
    if (this.repathTimer <= 0 || this.path.length === 0) {
      this.repathTimer = 0.7;
      this.computePathTo(tx, tz);
    }
    this.followPath(dt, targetSpeed, tx, tz);
  }

  private followPath(dt: number, targetSpeed: number, fallbackX?: number, fallbackZ?: number): void {
    if (this.pathIndex < this.path.length) {
      const node = this.navGraph.nodes[this.path[this.pathIndex]];
      const d = Math.hypot(node.x - this.x, node.z - this.z);
      if (d < 1.8) {
        this.pathIndex++;
      }
      if (this.pathIndex < this.path.length) {
        const next = this.navGraph.nodes[this.path[this.pathIndex]];
        this.moveDirect(dt, next.x, next.z, targetSpeed);
        return;
      }
    }
    if (fallbackX !== undefined && fallbackZ !== undefined) {
      this.moveDirect(dt, fallbackX, fallbackZ, targetSpeed);
    } else {
      this.speed = 0;
    }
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
    const normal = this.mapData.getSlopeNormal(this.x, this.z);
    const uphillDot = -(nx * normal.nx + nz * normal.nz);
    const slopeFactor = Math.max(0.84, Math.min(1.06, 1 - uphillDot * 0.42));
    const step = Math.min(dist, targetSpeed * slopeFactor * dt);
    const resolved = this.collision.resolveMovement(this.x, this.z, this.x + nx * step, this.z + nz * step, 0.45);
    this.speed = Math.hypot(resolved.x - this.x, resolved.z - this.z) / Math.max(dt, 1e-4);
    this.x = resolved.x;
    this.z = resolved.z;
    this.y = this.mapData.getElevation(this.x, this.z);

    const desiredYaw = Math.atan2(nx, nz);
    this.yaw = lerpAngle(this.yaw, desiredYaw, Math.min(1, dt * 10));
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
