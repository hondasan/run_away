export type Difficulty = 'normal' | 'hard' | 'nightmare';
export type GameMode = 'escape' | 'oni' | 'online';
export type SpawnArea = 'random' | 'sumikawa5' | 'hiragishi';
export type GraphicsQuality = 'low' | 'medium' | 'high';

export type OnlineRule = 'station' | 'survival';
export type OnlineWinReason = 'caught_by_oni' | 'caught_by_ally' | 'escaped_station' | 'survived_time';

export interface OnlineResultSummary {
  rule: OnlineRule;
  timeLimitSec: number;
  winner: 'oni' | 'survivor';
  reason: OnlineWinReason;
  localRole: 'oni' | 'survivor';
  opponentRole: 'oni' | 'survivor';
  localName: string;
  opponentName: string;
  isHost: boolean;
  nearMissCount: number;
  hostWins: number;
  guestWins: number;
  minHumanDist?: number;
  highlights?: string[];
  hostStreak?: number;
  guestStreak?: number;
  seriesFormat?: 'free' | 'bo3' | 'bo5';
  seriesWinner?: 'host' | 'guest' | null;
}

export type AchievementId =
  | 'first_escape'
  | 'ghost_escape'
  | 'multi_chaser_clear'
  | 'first_oni_win'
  | 'full_infection'
  | 'speed_hunter';

export interface AchievementDef {
  id: AchievementId;
  title: string;
  desc: string;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'first_escape', title: '生還者', desc: '逃走モードで澄川駅へ初めて脱出する' },
  { id: 'ghost_escape', title: '雪夜の影', desc: '逃走モードで一度も鬼に見つからず脱出する' },
  { id: 'multi_chaser_clear', title: '包囲網突破', desc: '追跡者3体以上で澄川駅へ脱出する' },
  { id: 'first_oni_win', title: '闇夜の狩人', desc: '鬼モードで過半数の逃走者を捕獲して勝利する' },
  { id: 'full_infection', title: '完全感染', desc: '鬼モードで逃走者を1人も逃さず全員捕獲する' },
  { id: 'speed_hunter', title: '電光石火', desc: '鬼モードを90秒以内に勝利する' },
];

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

export interface GameEventMarker {
  x: number;
  z: number;
  kind: 'infect' | 'escape' | 'near_miss';
}

export interface GameResult {
  mode: GameMode;
  outcome: 'escaped' | 'caught' | 'oni_win' | 'oni_lose';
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
  opponentTrail?: TrailPoint[];
  chaserTrails: TrailPoint[][];
  survivorTrails?: TrailPoint[][];
  survivorCount?: number;
  infectedCount?: number;
  escapedCount?: number;
  eventMarkers?: GameEventMarker[];
  newlyUnlocked?: AchievementId[];
  online?: OnlineResultSummary;
}

export type SprintMode = 'hold' | 'toggle';
export type TouchUiScale = 'small' | 'normal' | 'large';

export interface GameSettings {
  masterVolume: number;
  mouseSensitivity: number;
  quality: GraphicsQuality;
  cameraShake: 'mild' | 'off';
  sprintMode: SprintMode;
  touchUiScale: TouchUiScale;
}

function getDefaultQuality(): GraphicsQuality {
  if (typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)) {
    return 'low';
  }
  return 'medium';
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  masterVolume: 0.85,
  mouseSensitivity: 1.0,
  quality: getDefaultQuality(),
  cameraShake: 'mild',
  sprintMode: 'hold',
  touchUiScale: 'normal',
};

export interface BestRecord {
  bestTimes: Partial<Record<Difficulty, number>>;
  totalClears: number;
  oniWins: number;
  oniBestTime?: number;
  achievements: AchievementId[];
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
      quality:
        parsed.quality === 'low' || parsed.quality === 'medium' || parsed.quality === 'high'
          ? parsed.quality
          : DEFAULT_GAME_SETTINGS.quality,
      cameraShake: parsed.cameraShake === 'off' ? 'off' : 'mild',
      sprintMode: parsed.sprintMode === 'toggle' ? 'toggle' : 'hold',
      touchUiScale:
        parsed.touchUiScale === 'small' || parsed.touchUiScale === 'large' ? parsed.touchUiScale : 'normal',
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
    if (typeof localStorage === 'undefined') {
      return { bestTimes: {}, totalClears: 0, oniWins: 0, achievements: [] };
    }
    const raw = localStorage.getItem(BEST_KEY);
    if (!raw) return { bestTimes: {}, totalClears: 0, oniWins: 0, achievements: [] };
    const parsed = JSON.parse(raw) as Partial<BestRecord>;
    return {
      bestTimes: parsed.bestTimes ?? {},
      totalClears: typeof parsed.totalClears === 'number' ? parsed.totalClears : 0,
      oniWins: typeof parsed.oniWins === 'number' ? parsed.oniWins : 0,
      oniBestTime: typeof parsed.oniBestTime === 'number' ? parsed.oniBestTime : undefined,
      achievements: Array.isArray(parsed.achievements) ? parsed.achievements : [],
    };
  } catch {
    return { bestTimes: {}, totalClears: 0, oniWins: 0, achievements: [] };
  }
}

function saveBestRecord(rec: BestRecord): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BEST_KEY, JSON.stringify(rec));
    }
  } catch {
    // ignore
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
  saveBestRecord(cur);
  return isNewBest;
}

export function recordOniOutcome(elapsedSec: number, won: boolean): boolean {
  if (!won) return false;
  const cur = loadBestRecord();
  cur.oniWins += 1;
  const isNewBest = cur.oniBestTime === undefined || elapsedSec < cur.oniBestTime;
  if (isNewBest) {
    cur.oniBestTime = elapsedSec;
  }
  saveBestRecord(cur);
  return isNewBest;
}

export function evaluateAndSaveAchievements(params: {
  mode: GameMode;
  outcome: 'escaped' | 'caught' | 'oni_win' | 'oni_lose';
  elapsedSec: number;
  chaserCount: number;
  encounters: number;
  survivorCount?: number;
  infectedCount?: number;
}): AchievementId[] {
  const rec = loadBestRecord();
  const have = new Set<AchievementId>(rec.achievements);
  const unlockedNow: AchievementId[] = [];
  const grant = (id: AchievementId) => {
    if (!have.has(id)) {
      have.add(id);
      unlockedNow.push(id);
    }
  };

  if (params.mode === 'escape' && params.outcome === 'escaped') {
    grant('first_escape');
    if (params.encounters === 0) grant('ghost_escape');
    if (params.chaserCount >= 3) grant('multi_chaser_clear');
  } else if (params.mode === 'oni' && params.outcome === 'oni_win') {
    grant('first_oni_win');
    if (params.survivorCount && params.infectedCount === params.survivorCount) {
      grant('full_infection');
    }
    if (params.elapsedSec <= 90) {
      grant('speed_hunter');
    }
  }

  if (unlockedNow.length > 0) {
    rec.achievements = Array.from(have);
    saveBestRecord(rec);
  }
  return unlockedNow;
}

export function computeOniRank(
  infectedCount: number,
  survivorCount: number,
  elapsedSec: number
): 'S' | 'A' | 'B' | 'C' {
  if (survivorCount <= 0 || infectedCount * 2 < survivorCount) return 'C';
  if (infectedCount === survivorCount) return 'S';
  const ratio = infectedCount / survivorCount;
  if (ratio >= 0.75 && elapsedSec <= 165) return 'A';
  if (ratio >= 0.6) return 'A';
  return 'B';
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
