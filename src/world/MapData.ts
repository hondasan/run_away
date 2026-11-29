import type { LocationContext, MapBounds, NavNode, SpawnArea, SumikawaMapData } from '../types/map';

interface NamedPoint {
  x: number;
  z: number;
  name: string;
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

  constructor(raw: SumikawaMapData) {
    this.raw = raw;
    this.gridX = raw.elevation.gridX;
    this.gridZ = raw.elevation.gridZ;
    this.bounds = raw.elevation.bounds;
    this.heights = raw.elevation.heights;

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
