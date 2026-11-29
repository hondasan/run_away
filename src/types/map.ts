export type Difficulty = 'normal' | 'hard' | 'nightmare';
export type SpawnArea = 'random' | 'sumikawa5' | 'hiragishi';

export interface DifficultySettings {
  label: string;
  subtitle: string;
  chaserCount: number;
  chaserWalkSpeed: number;
  chaserChaseSpeed: number;
  visionRange: number;
  hearingRunRange: number;
  fogDensity: number;
  snowCount: number;
  flickerOnNear: boolean;
}

export const DIFFICULTY_CONFIG: Record<Difficulty, DifficultySettings> = {
  normal: {
    label: 'NORMAL',
    subtitle: '1体徘徊・標準速度・雪夜',
    chaserCount: 1,
    chaserWalkSpeed: 3.05,
    chaserChaseSpeed: 5.35,
    visionRange: 25,
    hearingRunRange: 28,
    fogDensity: 0.021,
    snowCount: 3800,
    flickerOnNear: false,
  },
  hard: {
    label: 'HARD',
    subtitle: '1体徘徊・高速追跡・先回り強化',
    chaserCount: 1,
    chaserWalkSpeed: 3.45,
    chaserChaseSpeed: 5.95,
    visionRange: 33,
    hearingRunRange: 38,
    fogDensity: 0.026,
    snowCount: 4800,
    flickerOnNear: true,
  },
  nightmare: {
    label: 'NIGHTMARE',
    subtitle: '2体徘徊・猛吹雪・懐中電灯明滅',
    chaserCount: 2,
    chaserWalkSpeed: 3.7,
    chaserChaseSpeed: 6.45,
    visionRange: 37,
    hearingRunRange: 44,
    fogDensity: 0.033,
    snowCount: 6200,
    flickerOnNear: true,
  },
};

export interface MapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface ElevationGrid {
  gridX: number;
  gridZ: number;
  bounds: MapBounds;
  baseElevation: number;
  heights: number[];
}

export type BuildingCategory =
  | 'house'
  | 'low_apt'
  | 'apartments'
  | 'commercial'
  | 'public'
  | 'school'
  | 'gas_station'
  | 'station';

export interface BuildingData {
  polygon: [number, number][];
  height: number;
  category: BuildingCategory;
  name?: string;
  brand?: string;
  roofType?: 'gable' | 'flat';
}

export type RoadType = 'primary' | 'secondary' | 'tertiary' | 'residential' | 'footway';

export interface RoadData {
  points: [number, number][];
  type: RoadType;
  width: number;
  name?: string;
}

export interface NavNode {
  id: number;
  x: number;
  z: number;
  neighbors: number[];
  roadType: RoadType;
}

export interface SubwayLineData {
  points: [number, number][];
  name?: string;
}

export interface WaterwayData {
  points: [number, number][];
  width: number;
  name?: string;
}

export interface ParkData {
  polygon: [number, number][];
  name?: string;
}

export interface SchoolData {
  polygon: [number, number][];
  cx: number;
  cz: number;
  name: string;
}

export interface LandmarkData {
  x: number;
  z: number;
  name: string;
  kind: string;
}

export interface SumikawaMapData {
  meta: {
    originLat: number;
    originLon: number;
    bounds: MapBounds;
    generatedAt: string;
    source: string;
  };
  elevation: ElevationGrid;
  stationPos: { x: number; z: number };
  buildings: BuildingData[];
  roads: RoadData[];
  navNodes: NavNode[];
  subwayLines: SubwayLineData[];
  waterways: WaterwayData[];
  parks: ParkData[];
  schools: SchoolData[];
  landmarks: LandmarkData[];
}

export type HidingSpotKind = 'garbage' | 'phonebox' | 'shelter';

export interface HidingSpotData {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  kind: HidingSpotKind;
  label: string;
}

export interface TrailPoint {
  x: number;
  z: number;
}

export interface GameResult {
  outcome: 'escaped' | 'caught';
  elapsedSec: number;
  difficulty: Difficulty;
  chaserCount: number;
  startAddress: string;
  encounters: number;
  hides: number;
  flashHits: number;
  sightBreaks: number;
  distanceMeters: number;
  rank: 'S' | 'A' | 'B' | 'C';
  isNewBest: boolean;
  playerTrail: TrailPoint[];
  chaserTrails: TrailPoint[][];
}

export interface GameSettings {
  masterVolume: number;
  mouseSensitivity: number;
  quality: 'high' | 'medium';
  cameraShake: 'mild' | 'off';
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  masterVolume: 0.85,
  mouseSensitivity: 1.0,
  quality: 'high',
  cameraShake: 'mild',
};

export interface BestRecord {
  bestTimes: Partial<Record<Difficulty, number>>;
  totalClears: number;
}

const SETTINGS_KEY = 'sumikawa_settings_v1';
const BEST_KEY = 'sumikawa_best_v1';

export function loadGameSettings(): GameSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_GAME_SETTINGS };
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_GAME_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      masterVolume: typeof parsed.masterVolume === 'number' ? Math.max(0, Math.min(1, parsed.masterVolume)) : 0.85,
      mouseSensitivity:
        typeof parsed.mouseSensitivity === 'number' ? Math.max(0.4, Math.min(2.2, parsed.mouseSensitivity)) : 1.0,
      quality: parsed.quality === 'medium' ? 'medium' : 'high',
      cameraShake: parsed.cameraShake === 'off' ? 'off' : 'mild',
    };
  } catch {
    return { ...DEFAULT_GAME_SETTINGS };
  }
}

export function saveGameSettings(settings: GameSettings): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

export function loadBestRecord(): BestRecord {
  try {
    if (typeof localStorage === 'undefined') return { bestTimes: {}, totalClears: 0 };
    const raw = localStorage.getItem(BEST_KEY);
    if (!raw) return { bestTimes: {}, totalClears: 0 };
    const parsed = JSON.parse(raw) as Partial<BestRecord>;
    return {
      bestTimes: parsed.bestTimes ?? {},
      totalClears: typeof parsed.totalClears === 'number' ? parsed.totalClears : 0,
    };
  } catch {
    return { bestTimes: {}, totalClears: 0 };
  }
}

export function recordGameOutcome(
  difficulty: Difficulty,
  elapsedSec: number,
  outcome: 'escaped' | 'caught'
): boolean {
  if (outcome !== 'escaped') return false;
  const cur = loadBestRecord();
  cur.totalClears += 1;
  const prevBest = cur.bestTimes[difficulty];
  const isNewBest = prevBest === undefined || elapsedSec < prevBest;
  if (isNewBest) {
    cur.bestTimes[difficulty] = elapsedSec;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BEST_KEY, JSON.stringify(cur));
    }
  } catch {
    // ignore
  }
  return isNewBest;
}

export function computeGameRank(
  outcome: 'escaped' | 'caught',
  elapsedSec: number,
  difficulty: Difficulty,
  chaserCount: number,
  encounters: number
): 'S' | 'A' | 'B' | 'C' {
  if (outcome !== 'escaped') return 'C';
  let score = 0;
  if (elapsedSec <= 150) score += 4;
  else if (elapsedSec <= 240) score += 3;
  else if (elapsedSec <= 360) score += 2;
  else score += 1;

  if (difficulty === 'nightmare') score += 3;
  else if (difficulty === 'hard') score += 2;
  else score += 1;

  score += Math.min(3, Math.max(0, chaserCount - 1));
  if (encounters <= 2) score += 1;

  if (score >= 7) return 'S';
  if (score >= 5) return 'A';
  if (score >= 3) return 'B';
  return 'C';
}

export interface LocationContext {
  address: string;
  nearestRoad: string;
  nearestLandmark: string;
  stationDist: number;
  stationDirectionLabel: string;
}
