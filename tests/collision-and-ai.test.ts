import { describe, expect, it } from 'vitest';
import { ChaserAI } from '../src/ai/ChaserAI';
import { NavGraph } from '../src/ai/NavGraph';
import { CollisionSystem } from '../src/physics/CollisionSystem';
import { computeGameRank, DIFFICULTY_CONFIG, type HidingSpotData, type SumikawaMapData } from '../src/types/map';
import { MapData } from '../src/world/MapData';

function createSyntheticWorld(): {
  mapData: MapData;
  collision: CollisionSystem;
  navGraph: NavGraph;
} {
  const gridSize = 9;
  const bounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
  const raw: SumikawaMapData = {
    meta: {
      originLat: 43.0169,
      originLon: 141.3673,
      bounds,
      generatedAt: '',
      source: 'test',
    },
    elevation: {
      gridX: gridSize,
      gridZ: gridSize,
      bounds,
      baseElevation: 60,
      heights: new Array(gridSize * gridSize).fill(0),
    },
    stationPos: { x: 0, z: 0 },
    buildings: [
      {
        polygon: [
          [40, -10],
          [50, -10],
          [50, 10],
          [40, 10],
        ],
        height: 8,
        category: 'house',
      },
    ],
    roads: [],
    navNodes: [
      { id: 0, x: 20, z: 0, neighbors: [1], roadType: 'residential' },
      { id: 1, x: 32, z: 0, neighbors: [0, 2], roadType: 'residential' },
      { id: 2, x: 32, z: 18, neighbors: [1, 3], roadType: 'residential' },
      { id: 3, x: 58, z: 18, neighbors: [2, 4], roadType: 'residential' },
      { id: 4, x: 58, z: 0, neighbors: [3], roadType: 'residential' },
    ],
    subwayLines: [],
    waterways: [],
    parks: [],
    schools: [],
    landmarks: [],
  };

  const mapData = new MapData(raw);
  const collision = new CollisionSystem(mapData);
  const navGraph = new NavGraph(raw.navNodes);
  return { mapData, collision, navGraph };
}

describe('衝突判定と青鬼 AI 隠れルール', () => {
  it('建物ポリゴンへ侵入せず壁沿いにスライドする', () => {
    const { collision } = createSyntheticWorld();
    const res = collision.resolveMovement(39.4, 0, 42.0, 2.0, 0.45);
    expect(res.hit).toBe(true);
    expect(res.x).toBeLessThanOrEqual(39.56);
    expect(res.z).toBeCloseTo(2.0, 2);
  });

  it('建物の裏側では視線が遮蔽される', () => {
    const { collision } = createSyntheticWorld();
    expect(collision.hasLineOfSight(35, 1.5, 0, 55, 1.5, 0)).toBe(false);
    expect(collision.hasLineOfSight(35, 1.5, 16, 55, 1.5, 16)).toBe(true);
  });

  it('青鬼ルール：見られて隠れると BREACH_HIDE、視線を切って隠れると捜索止まり', () => {
    const { mapData, collision, navGraph } = createSyntheticWorld();
    const spot: HidingSpotData = {
      id: 'h1',
      x: 58,
      y: 0,
      z: 0,
      yaw: 0,
      kind: 'garbage',
      label: 'ゴミステーション',
    };

    const aiHidden = new ChaserAI(32, 0, mapData, navGraph, collision, DIFFICULTY_CONFIG.normal);
    aiHidden.state = 'CHASE';
    aiHidden.notifyPlayerEnteredHiding(spot, {
      x: 58,
      y: 0,
      z: 0,
      isCrouching: false,
      flashlightOn: false,
      noiseLevel: 0.2,
      hidingSpot: spot,
    });
    expect(aiHidden.state).toBe('INVESTIGATE');

    const aiSeen = new ChaserAI(54, 0, mapData, navGraph, collision, DIFFICULTY_CONFIG.normal);
    aiSeen.state = 'CHASE';
    aiSeen.notifyPlayerEnteredHiding(spot, {
      x: 58,
      y: 0,
      z: 0,
      isCrouching: false,
      flashlightOn: false,
      noiseLevel: 0.2,
      hidingSpot: spot,
    });
    expect(aiSeen.state).toBe('BREACH_HIDE');
  });

  it('視線を切ってライトを消すと約1.8秒で見失い、リアルタイム位置を透視追跡しない', () => {
    const { mapData, collision, navGraph } = createSyntheticWorld();
    const ai = new ChaserAI(32, 0, mapData, navGraph, collision, DIFFICULTY_CONFIG.normal);
    ai.yaw = Math.PI / 2; // +X 方向（x=36側）を向かせる

    // 1. まず建物手前で直接視認される
    ai.update(0.05, {
      x: 36,
      y: 0,
      z: 0,
      isCrouching: false,
      flashlightOn: true,
      noiseLevel: 0.4,
      hidingSpot: null,
    });
    expect(ai.state).toBe('CHASE');
    expect(ai.justSpotted).toBe(true);
    expect(ai.alertPauseTimer).toBeGreaterThan(0.5);

    // 2. 発見硬直を消化しつつ、プレイヤーは建物裏 (58, 0) へ逃げ込みライトを消す
    const hiddenSnap = {
      x: 58,
      y: 0,
      z: 0,
      isCrouching: true,
      flashlightOn: false,
      noiseLevel: 0.15,
      hidingSpot: null,
    };
    for (let i = 0; i < 12; i++) {
      ai.update(0.25, hiddenSnap);
    }
    expect(ai.hasDirectSight).toBe(false);
    expect(ai.state).not.toBe('CHASE');
  });

  it('閃光スタン中は至近距離でも捕獲できず停止する（逃走バランス検証）', () => {
    const { mapData, collision, navGraph } = createSyntheticWorld();
    const ai = new ChaserAI(32, 0, mapData, navGraph, collision, DIFFICULTY_CONFIG.normal);
    ai.state = 'CHASE';
    ai.applyStun(2.6);

    ai.update(0.2, {
      x: 32.8,
      y: 0,
      z: 0,
      isCrouching: false,
      flashlightOn: true,
      noiseLevel: 1.0,
      hidingSpot: null,
    });

    expect(ai.stunTimer).toBeGreaterThan(2.0);
    expect(ai.speed).toBe(0);
    expect(ai.caughtTriggered).toBe(false);
    expect(DIFFICULTY_CONFIG.normal.chaserChaseSpeed).toBeLessThan(6.0);
  });

  it('追跡者数・難易度・クリアタイムに応じたランク評価が正しく算出される', () => {
    expect(computeGameRank('escaped', 140, 'hard', 3, 1)).toBe('S');
    expect(computeGameRank('escaped', 280, 'normal', 1, 4)).toBe('B');
    expect(computeGameRank('caught', 90, 'nightmare', 5, 2)).toBe('C');
  });
});
