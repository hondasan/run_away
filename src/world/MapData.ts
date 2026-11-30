import type { LocationContext, MapBounds, NavNode, SpawnArea, SumikawaMapData } from '../types/map';

interface NamedPoint {
  x: number;
  z: number;
  name: string;
}

interface RoadBBox {
  road: SumikawaMapData['roads'][number];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BuildingBBox {
  poly: [number, number][];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const SPATIAL_CELL = 40;

const ROAD_PRIORITY: Record<NavNode['roadType'], number> = {
  footway: 0,
  residential: 1,
  tertiary: 2,
  secondary: 3,
  primary: 4,
};

function pointToSegDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq)) : 0;
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

function polygonArea(poly: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) * 0.5;
}

function pointInPolygon(x: number, z: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

export class MapData {
  public readonly raw: SumikawaMapData;
  public readonly bounds: MapBounds;
  private readonly gridX: number;
  private readonly gridZ: number;
  private readonly heights: number[];
  private readonly goalPos: { x: number; y: number; z: number };
  private readonly namedPoints: NamedPoint[] = [];
  private readonly namedRoadSegments: { ax: number; az: number; bx: number; bz: number; name: string }[] = [];
  private readonly roadBBoxes: RoadBBox[] = [];
  private readonly roadGrid = new Map<string, RoadBBox[]>();
  private readonly buildingGrid = new Map<string, BuildingBBox[]>();
  private readonly intersectionGrid = new Map<string, { x: number; z: number }[]>();

  constructor(raw: SumikawaMapData) {
    this.raw = {
      ...raw,
      buildings: [...raw.buildings],
    };
    this.gridX = raw.elevation.gridX;
    this.gridZ = raw.elevation.gridZ;
    this.bounds = raw.elevation.bounds;
    this.heights = raw.elevation.heights;

    this.normalizeRoadsAndNodes(this.raw);

    const sx = raw.stationPos.x;
    const sz = raw.stationPos.z;
    const gy = this.getElevation(sx, sz);
    this.goalPos = { x: sx, y: gy, z: sz };

    for (const lm of raw.landmarks) {
      if (lm.name) {
        this.namedPoints.push({ x: lm.x, z: lm.z, name: lm.name });
      }
    }
    for (const s of raw.schools ?? []) {
      if (s.name) {
        this.namedPoints.push({ x: s.cx, z: s.cz, name: s.name });
      }
    }
    for (const p of raw.parks) {
      if (p.name && p.polygon.length >= 3) {
        const cx = p.polygon.reduce((sum, pt) => sum + pt[0], 0) / p.polygon.length;
        const cz = p.polygon.reduce((sum, pt) => sum + pt[1], 0) / p.polygon.length;
        this.namedPoints.push({ x: cx, z: cz, name: p.name });
      }
    }
    for (const r of raw.roads) {
      if (!r.name || r.points.length < 2) continue;
      for (let i = 0; i < r.points.length - 1; i++) {
        this.namedRoadSegments.push({
          ax: r.points[i][0],
          az: r.points[i][1],
          bx: r.points[i + 1][0],
          bz: r.points[i + 1][1],
          name: r.name,
        });
      }
    }
  }

  public getElevation(x: number, z: number): number {
    const { gridX, gridZ, bounds, heights } = this;
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    const fx = ((x - bounds.minX) / spanX) * (gridX - 1);
    const fz = ((z - bounds.minZ) / spanZ) * (gridZ - 1);

    const cx = Math.max(0, Math.min(gridX - 1, fx));
    const cz = Math.max(0, Math.min(gridZ - 1, fz));

    const ix = Math.min(gridX - 2, Math.floor(cx));
    const iz = Math.min(gridZ - 2, Math.floor(cz));
    const tx = cx - ix;
    const tz = cz - iz;

    const h00 = heights[iz * gridX + ix];
    const h10 = heights[iz * gridX + (ix + 1)];
    const h01 = heights[(iz + 1) * gridX + ix];
    const h11 = heights[(iz + 1) * gridX + (ix + 1)];

    const h0 = h00 + (h10 - h00) * tx;
    const h1 = h01 + (h11 - h01) * tx;
    return h0 + (h1 - h0) * tz;
  }

  public getSlopeNormal(x: number, z: number): { nx: number; ny: number; nz: number } {
    const eps = 1.5;
    const hL = this.getElevation(x - eps, z);
    const hR = this.getElevation(x + eps, z);
    const hU = this.getElevation(x, z - eps);
    const hD = this.getElevation(x, z + eps);

    const dx = (hR - hL) / (2 * eps);
    const dz = (hD - hU) / (2 * eps);
    const len = Math.hypot(-dx, 1, -dz);
    return {
      nx: -dx / len,
      ny: 1 / len,
      nz: -dz / len,
    };
  }

  public getAddressLabel(x: number, z: number): string {
    let jo = 4;
    if (x < -300) jo = 1;
    else if (x < -150) jo = 2;
    else if (x < -40) jo = 3;
    else if (x < 115) jo = 4;
    else if (x < 380) jo = 5;
    else jo = 6;

    let chome = 2;
    if (z < -260) chome = 1;
    else if (z < 90) chome = 2;
    else if (z < 310) chome = 3;
    else if (z < 530) chome = 4;
    else if (z < 760) chome = 5;
    else if (z < 960) chome = 6;
    else chome = 7;

    return `南区 澄川${jo}条${chome}丁目`;
  }

  public getLocationContext(x: number, z: number): LocationContext {
    const address = this.getAddressLabel(x, z);

    let nearestRoad = '住宅街';
    let bestRoadDist = 48;
    for (const seg of this.namedRoadSegments) {
      const abx = seg.bx - seg.ax;
      const abz = seg.bz - seg.az;
      const lenSq = abx * abx + abz * abz;
      const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((x - seg.ax) * abx + (z - seg.az) * abz) / lenSq)) : 0;
      const d = Math.hypot(x - (seg.ax + abx * t), z - (seg.az + abz * t));
      if (d < bestRoadDist) {
        bestRoadDist = d;
        nearestRoad = `${seg.name} 付近`;
      }
    }

    let nearestLandmark = '住宅街';
    let bestLmDist = Infinity;
    let bestLmPt: NamedPoint | null = null;
    for (const pt of this.namedPoints) {
      const d = Math.hypot(pt.x - x, pt.z - z);
      if (d < bestLmDist) {
        bestLmDist = d;
        bestLmPt = pt;
      }
    }
    if (bestLmPt) {
      const dir = getCompassDirLabel(bestLmPt.x - x, bestLmPt.z - z);
      nearestLandmark = `${bestLmPt.name}（${dir}へ ${Math.round(bestLmDist)}m）`;
    }

    const dxG = this.goalPos.x - x;
    const dzG = this.goalPos.z - z;
    const stationDist = Math.round(Math.hypot(dxG, dzG));
    const stationDirectionLabel = getCompassDirLabel(dxG, dzG);

    return {
      address,
      nearestRoad,
      nearestLandmark,
      stationDist,
      stationDirectionLabel,
    };
  }

  public getGoalPosition(): { x: number; y: number; z: number } {
    return this.goalPos;
  }

  public getRoadHalfWidthAt(x: number, z: number, fallbackType: NavNode['roadType'] = 'residential'): number {
    let bestDist = 14;
    let bestHalf = this.getDefaultHalfWidth(fallbackType);
    for (const rb of this.roadBBoxes) {
      if (x < rb.minX - 14 || x > rb.maxX + 14 || z < rb.minZ - 14 || z > rb.maxZ + 14) continue;
      const pts = rb.road.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = pointToSegDist(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
        if (d < bestDist) {
          bestDist = d;
          bestHalf = rb.road.width * 0.5;
        }
      }
    }
    return bestHalf;
  }

  private getDefaultHalfWidth(type: NavNode['roadType']): number {
    if (type === 'primary') return 8.0;
    if (type === 'secondary') return 7.0;
    if (type === 'tertiary') return 5.25;
    if (type === 'footway') return 1.0;
    return 3.6;
  }

  private normalizeRoadsAndNodes(raw: SumikawaMapData): void {
    const stationX = raw.stationPos.x;
    const stationZ = raw.stationPos.z;

    // 1. 面積38m²未満の物置・極小倉庫など（無名・非ブランド）を除外し、
    //    実測規模マップ(>500棟)では無名住宅を座標ハッシュで決定論的に間引いて描画・衝突判定を軽量化する
    const isLargeRealMap = raw.buildings.length > 500;
    raw.buildings = raw.buildings.filter((b) => {
      if (b.polygon.length < 3) return false;
      if (b.category === 'house' && !b.name && !b.brand) {
        const area = polygonArea(b.polygon);
        if (area < (isLargeRealMap ? 58 : 38)) return false;
        if (isLargeRealMap) {
          let cx = 0;
          let cz = 0;
          for (const [px, pz] of b.polygon) {
            cx += px;
            cz += pz;
          }
          cx /= b.polygon.length;
          cz /= b.polygon.length;
          const h = Math.abs(Math.imul(Math.round(cx * 2), 73856093) ^ Math.imul(Math.round(cz * 2), 19349663)) % 10;
          if (h >= 5) return false;
        }
      } else if (isLargeRealMap && b.category === 'low_apt' && !b.name && !b.brand) {
        if (polygonArea(b.polygon) < 55) return false;
      }
      return true;
    });

    const bBoxes: BuildingBBox[] = raw.buildings
      .filter((b) => {
        if (b.category === 'station' || b.polygon.length < 3) return false;
        const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
        const cz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
        return Math.hypot(cx - stationX, cz - stationZ) >= 26;
      })
      .map((b) => {
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const [px, pz] of b.polygon) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (pz < minZ) minZ = pz;
          if (pz > maxZ) maxZ = pz;
        }
        return { poly: b.polygon, minX, maxX, minZ, maxZ };
      });

    for (const road of raw.roads) {
      if (road.points.length < 2) continue;

      if (road.name?.includes('平岸')) {
        road.type = 'primary';
      } else if (road.name?.includes('福住')) {
        road.type = 'secondary';
      } else if (road.name?.includes('澄川') || road.type === 'tertiary') {
        road.type = 'tertiary';
      }

      let targetW = 7.2;
      let minW = 5.6;
      if (road.type === 'primary') {
        targetW = 16.0;
        minW = 11.5;
      } else if (road.type === 'secondary') {
        targetW = 14.0;
        minW = 10.0;
      } else if (road.type === 'tertiary') {
        targetW = 10.5;
        minW = 8.2;
      } else if (road.type === 'footway') {
        targetW = 2.0;
        minW = 2.0;
      }

      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [px, pz] of road.points) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }

      let clampedW = targetW;
      if (road.type !== 'footway') {
        const searchPad = targetW * 0.5 + 2.0;
        let minClearance = Infinity;
        for (const bb of bBoxes) {
          if (bb.maxX < minX - searchPad || bb.minX > maxX + searchPad || bb.maxZ < minZ - searchPad || bb.minZ > maxZ + searchPad) {
            continue;
          }
          for (const [bx, bz] of bb.poly) {
            for (let i = 0; i < road.points.length - 1; i++) {
              const d = pointToSegDist(bx, bz, road.points[i][0], road.points[i][1], road.points[i + 1][0], road.points[i + 1][1]);
              if (d >= 1.2 && d < minClearance) {
                minClearance = d;
              }
            }
          }
        }
        if (minClearance < targetW * 0.5 + 0.6) {
          clampedW = Math.max(minW, Math.min(targetW, (minClearance - 0.6) * 2));
        }
      }

      road.width = Number(clampedW.toFixed(2));
      this.roadBBoxes.push({ road, minX, maxX, minZ, maxZ });
    }

    // 道路種別の変更をナビゲーションノードへ反映（平岸通=primary, 福住桑園通=secondary）
    for (const node of raw.navNodes) {
      let bestDist = 8.5;
      let bestType: NavNode['roadType'] = node.roadType;
      let bestPrio = ROAD_PRIORITY[bestType];
      for (const rb of this.roadBBoxes) {
        if (node.x < rb.minX - 8.5 || node.x > rb.maxX + 8.5 || node.z < rb.minZ - 8.5 || node.z > rb.maxZ + 8.5) {
          continue;
        }
        const prio = ROAD_PRIORITY[rb.road.type];
        const pts = rb.road.points;
        for (let i = 0; i < pts.length - 1; i++) {
          const d = pointToSegDist(node.x, node.z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
          if (d < bestDist && (prio > bestPrio || d < 3.0)) {
            bestDist = d;
            bestType = rb.road.type;
            bestPrio = prio;
          }
        }
      }
      node.roadType = bestType;
    }

    // 3. 道路・建物・交差点の空間グリッドを構築（木や施設が道路中央に出ないよう判定）
    for (const rb of this.roadBBoxes) {
      const pad = rb.road.width * 0.5 + 4;
      const gx0 = Math.floor((rb.minX - pad) / SPATIAL_CELL);
      const gx1 = Math.floor((rb.maxX + pad) / SPATIAL_CELL);
      const gz0 = Math.floor((rb.minZ - pad) / SPATIAL_CELL);
      const gz1 = Math.floor((rb.maxZ + pad) / SPATIAL_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          let arr = this.roadGrid.get(key);
          if (!arr) {
            arr = [];
            this.roadGrid.set(key, arr);
          }
          arr.push(rb);
        }
      }
    }

    // 道路車線と完全に重なる無名家屋があれば除外してから建物グリッドに登録
    raw.buildings = raw.buildings.filter((b) => {
      if (b.category === 'station' || b.name || b.brand) return true;
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      return !this.isPointOnCarriageway(cx, cz, -0.4);
    });

    for (const b of raw.buildings) {
      if (b.polygon.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [px, pz] of b.polygon) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      const bb: BuildingBBox = { poly: b.polygon, minX, maxX, minZ, maxZ };
      const gx0 = Math.floor((minX - 4) / SPATIAL_CELL);
      const gx1 = Math.floor((maxX + 4) / SPATIAL_CELL);
      const gz0 = Math.floor((minZ - 4) / SPATIAL_CELL);
      const gz1 = Math.floor((maxZ + 4) / SPATIAL_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          let arr = this.buildingGrid.get(key);
          if (!arr) {
            arr = [];
            this.buildingGrid.set(key, arr);
          }
          arr.push(bb);
        }
      }
    }

    for (const node of raw.navNodes) {
      if (node.neighbors.length < 3) continue;
      const key = `${Math.floor(node.x / SPATIAL_CELL)},${Math.floor(node.z / SPATIAL_CELL)}`;
      let arr = this.intersectionGrid.get(key);
      if (!arr) {
        arr = [];
        this.intersectionGrid.set(key, arr);
      }
      arr.push({ x: node.x, z: node.z });
    }
  }

  private checkRoadOverlap(x: number, z: number, extraMargin: number, includeSidewalk: boolean): boolean {
    const gx = Math.floor(x / SPATIAL_CELL);
    const gz = Math.floor(z / SPATIAL_CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.roadGrid.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (const rb of list) {
          const swPad =
            includeSidewalk && (rb.road.type === 'primary' || rb.road.type === 'secondary') ? 2.2 : 0;
          const half = rb.road.width * 0.5 + swPad + extraMargin;
          if (half <= 0) continue;
          if (x < rb.minX - half || x > rb.maxX + half || z < rb.minZ - half || z > rb.maxZ + half) {
            continue;
          }
          const pts = rb.road.points;
          for (let i = 0; i < pts.length - 1; i++) {
            if (pointToSegDist(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= half) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  /**
   * 歩道を含めた全道路領域上にあるかを判定（街路樹・公園物などの路上配置防止用）。
   */
  public isPointOnAnyRoad(x: number, z: number, extraMargin = 0): boolean {
    return this.checkRoadOverlap(x, z, extraMargin, true);
  }

  /**
   * 車道本体上にあるかを判定（歩道上・路肩に置く街灯・自販機・隠れ場所の車道飛び出し防止用）。
   */
  public isPointOnCarriageway(x: number, z: number, extraMargin = 0): boolean {
    return this.checkRoadOverlap(x, z, extraMargin, false);
  }

  public isPointInAnyBuilding(x: number, z: number, extraMargin = 0): boolean {
    const gx = Math.floor(x / SPATIAL_CELL);
    const gz = Math.floor(z / SPATIAL_CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.buildingGrid.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (const bb of list) {
          if (
            x < bb.minX - extraMargin ||
            x > bb.maxX + extraMargin ||
            z < bb.minZ - extraMargin ||
            z > bb.maxZ + extraMargin
          ) {
            continue;
          }
          if (pointInPolygon(x, z, bb.poly)) return true;
          if (extraMargin > 0) {
            for (let i = 0; i < bb.poly.length; i++) {
              const [ax, az] = bb.poly[i];
              const [bx, bz] = bb.poly[(i + 1) % bb.poly.length];
              if (pointToSegDist(x, z, ax, az, bx, bz) <= extraMargin) {
                return true;
              }
            }
          }
        }
      }
    }
    return false;
  }

  public isNearAnyIntersection(x: number, z: number, radius = 9): boolean {
    const gx = Math.floor(x / SPATIAL_CELL);
    const gz = Math.floor(z / SPATIAL_CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.intersectionGrid.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (const pt of list) {
          if (Math.hypot(pt.x - x, pt.z - z) <= radius) return true;
        }
      }
    }
    return false;
  }

  public getSpawnCandidates(minDist = 320, maxDist = 920, area: SpawnArea = 'random'): NavNode[] {
    const goal = this.goalPos;
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const nodes = this.raw.navNodes;

    if (area === 'sumikawa5') {
      const s5Nodes = nodes.filter(
        (n) =>
          n.x >= 115 &&
          n.x <= 380 &&
          n.z >= 220 &&
          n.z <= maxZ - 35 &&
          Math.hypot(n.x - goal.x, n.z - goal.z) >= 260
      );
      if (s5Nodes.length > 0) return s5Nodes;
    } else if (area === 'hiragishi') {
      const hNodes = nodes.filter(
        (n) =>
          n.x >= -190 &&
          n.x <= 30 &&
          n.z >= -455 &&
          n.z <= 560 &&
          Math.hypot(n.x - goal.x, n.z - goal.z) >= 230
      );
      if (hNodes.length > 0) return hNodes;
    }

    for (const currentMin of [minDist, 240, 180, 100]) {
      const list = nodes.filter((n) => {
        if (n.x < minX + 35 || n.x > maxX - 35 || n.z < minZ + 35 || n.z > maxZ - 35) return false;
        const d = Math.hypot(n.x - goal.x, n.z - goal.z);
        return d >= currentMin && d <= maxDist;
      });
      if (list.length > 0) return list;
    }
    return nodes;
  }
}

function getCompassDirLabel(dx: number, dz: number): string {
  const deg = (Math.atan2(dx, -dz) * 180) / Math.PI;
  const norm = (deg + 360) % 360;
  const dirs = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
  return dirs[Math.round(norm / 45) % 8];
}
