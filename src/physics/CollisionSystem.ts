import type { BuildingData } from '../types/map';
import type { MapData } from '../world/MapData';

interface Segment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

export interface BoxCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BuildingCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  polygon: [number, number][];
  segments: Segment[];
}

const CELL_SIZE = 25;

export class CollisionSystem {
  private readonly mapData: MapData;
  private readonly buildings: BuildingCollider[] = [];
  private readonly boxes: BoxCollider[] = [];
  private readonly buildingGrid = new Map<string, number[]>();
  private readonly boxGrid = new Map<string, number[]>();
  private readonly minClampX: number;
  private readonly maxClampX: number;
  private readonly minClampZ: number;
  private readonly maxClampZ: number;
  private playAreaCircle: { cx: number; cz: number; radius: number } | null = null;

  constructor(mapData: MapData) {
    this.mapData = mapData;
    this.minClampX = mapData.bounds.minX + 12;
    this.maxClampX = mapData.bounds.maxX - 12;
    this.minClampZ = mapData.bounds.minZ + 12;
    this.maxClampZ = mapData.bounds.maxZ - 12;
    const goal = mapData.getGoalPosition();

    for (const b of mapData.raw.buildings) {
      if (b.polygon.length < 3) continue;
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      // 澄川駅エントランス付近の駅舎ポリゴンは StationBuilder 側で通行可能空間を作るため除外
      if (b.category === 'station' || Math.hypot(cx - goal.x, cz - goal.z) < 26) {
        continue;
      }
      this.addBuilding(b);
    }
  }

  public setPlayAreaCircle(cx: number, cz: number, radius: number): void {
    this.playAreaCircle = { cx, cz, radius: Math.max(20, radius) };
  }

  public clearPlayAreaCircle(): void {
    this.playAreaCircle = null;
  }

  public addBoxCollider(box: BoxCollider): void {
    const id = this.boxes.length;
    this.boxes.push(box);
    this.insertIntoGrid(this.boxGrid, id, box.minX, box.maxX, box.minZ, box.maxZ);
  }

  private addBuilding(b: BuildingData): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxGroundY = -Infinity;
    const segments: Segment[] = [];

    for (let i = 0; i < b.polygon.length; i++) {
      const [ax, az] = b.polygon[i];
      const [bx, bz] = b.polygon[(i + 1) % b.polygon.length];
      if (ax < minX) minX = ax;
      if (ax > maxX) maxX = ax;
      if (az < minZ) minZ = az;
      if (az > maxZ) maxZ = az;
      const gy = this.mapData.getElevation(ax, az);
      if (gy > maxGroundY) maxGroundY = gy;
      segments.push({ ax, az, bx, bz });
    }

    const id = this.buildings.length;
    this.buildings.push({
      minX,
      maxX,
      minZ,
      maxZ,
      maxY: maxGroundY + b.height,
      polygon: b.polygon,
      segments,
    });
    this.insertIntoGrid(this.buildingGrid, id, minX, maxX, minZ, maxZ);
  }

  private insertIntoGrid(
    grid: Map<string, number[]>,
    id: number,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number
  ): void {
    const gx0 = Math.floor(minX / CELL_SIZE);
    const gx1 = Math.floor(maxX / CELL_SIZE);
    const gz0 = Math.floor(minZ / CELL_SIZE);
    const gz1 = Math.floor(maxZ / CELL_SIZE);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const key = `${gx},${gz}`;
        let list = grid.get(key);
        if (!list) {
          list = [];
          grid.set(key, list);
        }
        list.push(id);
      }
    }
  }

  private queryGrid(grid: Map<string, number[]>, minX: number, maxX: number, minZ: number, maxZ: number): number[] {
    const gx0 = Math.floor(minX / CELL_SIZE);
    const gx1 = Math.floor(maxX / CELL_SIZE);
    const gz0 = Math.floor(minZ / CELL_SIZE);
    const gz1 = Math.floor(maxZ / CELL_SIZE);
    const seen = new Set<number>();
    const out: number[] = [];
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const list = grid.get(`${gx},${gz}`);
        if (!list) continue;
        for (const id of list) {
          if (!seen.has(id)) {
            seen.add(id);
            out.push(id);
          }
        }
      }
    }
    return out;
  }

  /**
   * 移動目標座標に対し、建物・橋脚・マップ外周との円形スライド衝突解決を行う。
   */
  public resolveMovement(
    _prevX: number,
    _prevZ: number,
    targetX: number,
    targetZ: number,
    radius: number
  ): { x: number; z: number; hit: boolean } {
    let x = Math.max(this.minClampX, Math.min(this.maxClampX, targetX));
    let z = Math.max(this.minClampZ, Math.min(this.maxClampZ, targetZ));
    let hit = x !== targetX || z !== targetZ;

    const pad = radius + 2;
    const bIds = this.queryGrid(this.buildingGrid, x - pad, x + pad, z - pad, z + pad);
    const boxIds = this.queryGrid(this.boxGrid, x - pad, x + pad, z - pad, z + pad);

    for (let iter = 0; iter < 3; iter++) {
      for (const bid of bIds) {
        const b = this.buildings[bid];
        if (x + radius < b.minX || x - radius > b.maxX || z + radius < b.minZ || z - radius > b.maxZ) {
          continue;
        }
        // 各辺との最短距離で押し出し
        let closestDistSq = Infinity;
        let pushX = 0;
        let pushZ = 0;

        for (const seg of b.segments) {
          const abx = seg.bx - seg.ax;
          const abz = seg.bz - seg.az;
          const abLenSq = abx * abx + abz * abz;
          if (abLenSq < 1e-6) continue;
          const t = Math.max(0, Math.min(1, ((x - seg.ax) * abx + (z - seg.az) * abz) / abLenSq));
          const cx = seg.ax + abx * t;
          const cz = seg.az + abz * t;
          const dx = x - cx;
          const dz = z - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq < closestDistSq) {
            closestDistSq = dSq;
            pushX = dx;
            pushZ = dz;
          }
          if (dSq < radius * radius && dSq > 1e-8) {
            const d = Math.sqrt(dSq);
            const overlap = radius - d;
            x += (dx / d) * overlap;
            z += (dz / d) * overlap;
            hit = true;
          }
        }

        // 万が一ポリゴン内に入り込んだ場合は最近傍辺外へ押し出す
        if (this.pointInPolygon(x, z, b.polygon)) {
          const d = Math.sqrt(closestDistSq);
          if (d > 1e-6) {
            x -= (pushX / d) * (d + radius);
            z -= (pushZ / d) * (d + radius);
            hit = true;
          }
        }
      }

      for (const boxId of boxIds) {
        const box = this.boxes[boxId];
        const cx = Math.max(box.minX, Math.min(box.maxX, x));
        const cz = Math.max(box.minZ, Math.min(box.maxZ, z));
        const dx = x - cx;
        const dz = z - cz;
        const dSq = dx * dx + dz * dz;
        if (dSq < radius * radius) {
          if (dSq > 1e-8) {
            const d = Math.sqrt(dSq);
            const overlap = radius - d;
            x += (dx / d) * overlap;
            z += (dz / d) * overlap;
          } else {
            x += radius;
          }
          hit = true;
        }
      }
    }

    x = Math.max(this.minClampX, Math.min(this.maxClampX, x));
    z = Math.max(this.minClampZ, Math.min(this.maxClampZ, z));
    if (this.playAreaCircle) {
      const dx = x - this.playAreaCircle.cx;
      const dz = z - this.playAreaCircle.cz;
      const maxR = Math.max(12, this.playAreaCircle.radius - radius);
      const dSq = dx * dx + dz * dz;
      if (dSq > maxR * maxR && dSq > 1e-8) {
        const d = Math.sqrt(dSq);
        x = this.playAreaCircle.cx + (dx / d) * maxR;
        z = this.playAreaCircle.cz + (dz / d) * maxR;
        hit = true;
      }
    }
    return { x, z, hit };
  }

  /**
   * 2点間に建物または地形の遮蔽がないかを判定する。
   */
  public hasLineOfSight(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): boolean {
    const dist = Math.hypot(x2 - x1, z2 - z1);
    if (dist < 0.5) return true;

    // 地形の丘陵による遮蔽チェック
    const samples = Math.min(18, Math.max(6, Math.ceil(dist / 6)));
    for (let i = 1; i < samples; i++) {
      const t = i / samples;
      const sx = x1 + (x2 - x1) * t;
      const sz = z1 + (z2 - z1) * t;
      const sy = y1 + (y2 - y1) * t;
      const groundY = this.mapData.getElevation(sx, sz);
      if (groundY > sy + 0.15) {
        return false;
      }
    }

    // 建物ポリゴン交差チェック
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minZ = Math.min(z1, z2);
    const maxZ = Math.max(z1, z2);
    const bIds = this.queryGrid(this.buildingGrid, minX, maxX, minZ, maxZ);

    for (const bid of bIds) {
      const b = this.buildings[bid];
      if (maxX < b.minX || minX > b.maxX || maxZ < b.minZ || minZ > b.maxZ) continue;
      if (Math.min(y1, y2) > b.maxY) continue;
      for (const seg of b.segments) {
        if (segmentsIntersect(x1, z1, x2, z2, seg.ax, seg.az, seg.bx, seg.bz)) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * TPS カメラ用のレイキャスト最短衝突距離を返す（地形・建物）。
   */
  public raycastDistance(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number
  ): number {
    let bestT = maxDist;

    // 地形との交差ステップチェック
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const t = (i / steps) * maxDist;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const pz = oz + dz * t;
      const gy = this.mapData.getElevation(px, pz) + 0.28;
      if (py < gy) {
        bestT = Math.min(bestT, Math.max(0.5, ((i - 0.5) / steps) * maxDist));
        break;
      }
    }

    const ex = ox + dx * maxDist;
    const ez = oz + dz * maxDist;
    const bIds = this.queryGrid(
      this.buildingGrid,
      Math.min(ox, ex),
      Math.max(ox, ex),
      Math.min(oz, ez),
      Math.max(oz, ez)
    );
    for (const bid of bIds) {
      const b = this.buildings[bid];
      if (oy > b.maxY && oy + dy * maxDist > b.maxY) continue;
      for (const seg of b.segments) {
        const hitT = raySegmentIntersect2D(ox, oz, dx, dz, maxDist, seg.ax, seg.az, seg.bx, seg.bz);
        if (hitT !== null && hitT < bestT) {
          bestT = hitT;
        }
      }
    }
    return bestT;
  }

  private pointInPolygon(x: number, z: number, poly: [number, number][]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i];
      const [xj, zj] = poly[j];
      const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }
}

function segmentsIntersect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): boolean {
  const denom = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
  if (Math.abs(denom) < 1e-9) return false;
  const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / denom;
  const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function raySegmentIntersect2D(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  maxDist: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number | null {
  const rx = dx * maxDist;
  const rz = dz * maxDist;
  const sx = bx - ax;
  const sz = bz - az;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((ax - ox) * sz - (az - oz) * sx) / denom;
  const u = ((ax - ox) * rz - (az - oz) * rx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return t * maxDist;
  }
  return null;
}
