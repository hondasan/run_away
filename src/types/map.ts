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
  startAddress: string;
  encounters: number;
  hides: number;
  playerTrail: TrailPoint[];
  chaserTrails: TrailPoint[][];
}

export interface LocationContext {
  address: string;
  nearestRoad: string;
  nearestLandmark: string;
  stationDist: number;
  stationDirectionLabel: string;
}
