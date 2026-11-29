import { describe, expect, it } from 'vitest';
import { ChaserAI } from '../src/ai/ChaserAI';
import { NavGraph } from '../src/ai/NavGraph';
import { SurvivorAI } from '../src/ai/SurvivorAI';
import { CollisionSystem } from '../src/physics/CollisionSystem';
import {
  computeOniRank,
  DIFFICULTY_CONFIG,
  evaluateAndSaveAchievements,
  type SumikawaMapData,
} from '../src/types/map';
import { MapData } from '../src/world/MapData';

function createOniTestWorld(): {
  mapData: MapData;
  collision: CollisionSystem;
  navGraph: NavGraph;
} {
  const gridSize = 9;
  const bounds = { minX: -120, maxX: 120, minZ: -120, maxZ: 120 };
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
      // 1) 面積 16m² の極小無名物置 -> 除外対象
      {
        polygon: [
          [20, 20],
          [24, 20],
          [24, 24],
          [20, 24],
        ],
        height: 3.0,
        category: 'house',
      },
      // 2) 面積 100m² の実在戸建 -> 保持対象
      {
        polygon: [
          [40, 25],
          [50, 25],
          [50, 35],
          [40, 35],
        ],
        height: 6.2,
        category: 'house',
      },
    ],
    roads: [
      {
        points: [
          [-80, 0],
          [80, 0],
        ],
        type: 'tertiary',
        width: 7.5,
        name: '平岸通',
      },
    ],
    navNodes: [
      { id: 0, x: 0, z: 0, neighbors: [1], roadType: 'tertiary' },
      { id: 1, x: 30, z: 0, neighbors: [0, 2], roadType: 'tertiary' },
      { id: 2, x: 60, z: 0, neighbors: [1, 3], roadType: 'tertiary' },
      { id: 3, x: 80, z: 0, neighbors: [2], roadType: 'tertiary' },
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

describe('道路/建物干渉整理と鬼モード（増え鬼）ロジック', () => {
  it('38m²未満の物置ポリゴンは除外し、道路上・建物上の重なりを判定できる', () => {
    const { mapData } = createOniTestWorld();
    expect(mapData.raw.buildings.length).toBe(1);
    expect(mapData.raw.roads[0].type).toBe('primary');
    expect(mapData.raw.roads[0].width).toBe(16);

    expect(mapData.isPointOnCarriageway(10, 0, 0)).toBe(true);
    expect(mapData.isPointOnAnyRoad(10, 9.2, 0)).toBe(true); // primary 歩道 (+2.2m) 含む
    expect(mapData.isPointOnAnyRoad(10, 25, 0)).toBe(false);
    expect(mapData.isPointInAnyBuilding(45, 30, 0)).toBe(true);
    expect(mapData.isPointInAnyBuilding(22, 22, 0)).toBe(false); // 物置は除外済み
  });

  it('逃走者AIは駅へ向かい、鬼接近で回避＆閃光反撃し、駅到達でESCAPEDになる', () => {
    const { mapData, collision, navGraph } = createOniTestWorld();
    const surv = new SurvivorAI(0, 60, 0, mapData, navGraph, collision, []);

    // 1) 鬼が遠方の時は駅(0,0)方向へ前進
    const startX = surv.x;
    for (let i = 0; i < 20; i++) {
      surv.update(0.1, [{ x: -100, y: 0, z: -100 }], { x: 0, z: 0 }, 7);
    }
    expect(surv.x).toBeLessThan(startX);
    expect(surv.state).toBe('RUN_TO_STATION');

    // 2) 至近距離(<8.6m)に鬼が出ると閃光反撃し EVADE 状態へ
    surv.update(0.1, [{ x: surv.x - 5, y: 0, z: surv.z }], { x: 0, z: 0 }, 7);
    expect(surv.justFlashedOni).toBe(true);
    expect(surv.state).toBe('EVADE');

    // 3) 駅ゴール半径内に入ると ESCAPED
    const s2 = new SurvivorAI(1, 3, 0, mapData, navGraph, collision, []);
    s2.update(0.1, [{ x: 90, y: 0, z: 0 }], { x: 0, z: 0 }, 7);
    expect(s2.state).toBe('ESCAPED');
  });

  it('感染した逃走者から仲間ChaserAIが別の生存者を追跡できる', () => {
    const { mapData, collision, navGraph } = createOniTestWorld();
    const surv = new SurvivorAI(0, 40, 14, mapData, navGraph, collision, []);
    const ally = new ChaserAI(40, 0, mapData, navGraph, collision, DIFFICULTY_CONFIG.hard);
    ally.update(0.1, surv.toPerceptionSnapshot());
    expect(ally.state).toBe('CHASE');
  });

  it('鬼モードランク・実績判定が正しく評価される', () => {
    expect(computeOniRank(5, 5, 110)).toBe('S');
    expect(computeOniRank(3, 5, 180)).toBe('A');
    expect(computeOniRank(2, 5, 180)).toBe('C');

    const unlocked = evaluateAndSaveAchievements({
      mode: 'oni',
      outcome: 'oni_win',
      elapsedSec: 75,
      chaserCount: 1,
      encounters: 0,
      survivorCount: 5,
      infectedCount: 5,
    });
    expect(unlocked).toContain('first_oni_win');
    expect(unlocked).toContain('full_infection');
    expect(unlocked).toContain('speed_hunter');
  });

  it('駅ゴールが最寄りnavNodeから21m離れていても直進進入してESCAPEDになれる', () => {
    const { mapData, collision, navGraph } = createOniTestWorld();
    const goalPos = { x: 0, z: -21 };
    const surv = new SurvivorAI(1, 20, -2, mapData, navGraph, collision, []);
    for (let i = 0; i < 120; i++) {
      surv.update(0.1, [{ x: -120, y: 0, z: 80 }], goalPos, 7);
      if (surv.state === 'ESCAPED') break;
    }
    expect(surv.state).toBe('ESCAPED');
  });

  it('stealth逃走者は物陰でライトOFF完全隠密になり、呪縛ビームで解除・ワープ警告で警戒する', () => {
    const { mapData, collision, navGraph } = createOniTestWorld();
    const spots = [
      { id: 'spot-1', x: 30, y: 60, z: 4, yaw: 0, kind: 'shelter' as const, label: 'ゴミ箱裏' },
    ];
    const surv = new SurvivorAI(0, 30, 0, mapData, navGraph, collision, spots);
    // 鬼が中距離に接近すると物陰へ移動し、到達後にHIDE（完全隠密）へ移行する
    for (let i = 0; i < 15; i++) {
      surv.update(0.1, [{ x: 52, y: 60, z: 0 }], { x: -100, z: 0 }, 7);
      if (surv.state === 'HIDE') break;
    }
    expect(surv.state).toBe('HIDE');
    expect(surv.isHidden()).toBe(true);
    expect(surv.flashlightOn).toBe(false);

    // 呪縛ビーム命中 -> 隠密強制解除＆大幅鈍足（足止め）
    surv.applySnare(3.5);
    expect(surv.isHidden()).toBe(false);
    expect(surv.snareTimer).toBeCloseTo(3.5, 2);
    expect(surv.flashlightOn).toBe(true);
    surv.update(0.1, [{ x: 52, y: 60, z: 0 }], { x: -100, z: 0 }, 7);
    expect(surv.speed).toBeLessThan(2.2);

    // ワープ警戒通知で感知距離が拡大し、物陰へ潜伏行動する
    const surv2 = new SurvivorAI(1, 60, 0, mapData, navGraph, collision, [
      { id: 'spot-2', x: 58, y: 60, z: 3, yaw: 0, kind: 'shelter', label: '物陰2' },
    ]);
    surv2.notifyWarpAlert(92, 0);
    for (let i = 0; i < 15; i++) {
      surv2.update(0.1, [{ x: 92, y: 60, z: 0 }], { x: -100, z: 0 }, 7);
      if (surv2.state === 'HIDE') break;
    }
    expect(surv2.state).toBe('HIDE');
    expect(surv2.isHidden()).toBe(true);
  });

  it('仲間ChaserAIがsteerPatrolToZoneで指定防衛ゾーン方向へ移動する', () => {
    const { mapData, collision, navGraph } = createOniTestWorld();
    const ally = new ChaserAI(80, 0, mapData, navGraph, collision, DIFFICULTY_CONFIG.hard);
    const farTarget = new SurvivorAI(1, -120, -120, mapData, navGraph, collision, []).toPerceptionSnapshot();
    const startDist = Math.hypot(ally.x, ally.z);
    ally.steerPatrolToZone(0, 0, 5, 20);
    for (let i = 0; i < 30; i++) {
      ally.update(0.1, farTarget);
    }
    expect(Math.hypot(ally.x, ally.z)).toBeLessThan(startDist);
  });
});
