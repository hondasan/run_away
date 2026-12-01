import { describe, expect, it, vi } from 'vitest';
import { ChaserAI } from '../src/ai/ChaserAI';
import { NavGraph } from '../src/ai/NavGraph';
import { SurvivorAI } from '../src/ai/SurvivorAI';
import {
  OnlineSessionManager,
  computeMatchHighlights,
  computeOniBeamHumanSnareSec,
  computeOniFrontTauntCamera,
  evaluateOnlineMatchOutcome,
  getOnlinePulseParams,
  getSeriesWinTarget,
  getStageRadiusMeters,
  isHumanOniChasingSurvivor,
  resolveMatchRoles,
} from '../src/online/OnlineSessionManager';
import {
  MAX_ONLINE_ALLY_CHASERS,
  ONLINE_AI_SURVIVOR_OPTIONS,
  buildInviteUrl,
  generateRoomCode,
  normalizeRoomCode,
  parseRoomCodeFromUrl,
  type OnlineMessage,
} from '../src/online/OnlineTypes';
import { createMockTransportPair } from '../src/online/P2PTransport';
import { CollisionSystem } from '../src/physics/CollisionSystem';
import { computeTouchLookAccel } from '../src/player/PlayerController';
import { DIFFICULTY_CONFIG, loadGameSettings, type BuildingData, type SumikawaMapData } from '../src/types/map';
import { MapData } from '../src/world/MapData';

function createLargeSyntheticMap(houseCount: number): SumikawaMapData {
  const gridSize = 9;
  const bounds = { minX: -300, maxX: 300, minZ: -300, maxZ: 300 };
  const buildings: BuildingData[] = [
    {
      polygon: [
        [60, 60],
        [80, 60],
        [80, 80],
        [60, 80],
      ],
      height: 12,
      category: 'school',
      name: '澄川テスト小学校',
    },
    {
      polygon: [
        [-70, 50],
        [-58, 50],
        [-58, 62],
        [-70, 62],
      ],
      height: 8,
      category: 'commercial',
      brand: 'セイコーマート',
    },
  ];

  for (let i = 0; i < houseCount; i++) {
    const gx = (i % 25) * 18 - 220;
    const gz = Math.floor(i / 25) * 18 - 220;
    buildings.push({
      polygon: [
        [gx, gz],
        [gx + 9, gz],
        [gx + 9, gz + 9],
        [gx, gz + 9],
      ],
      height: 6,
      category: 'house',
    });
  }

  return {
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
    buildings,
    roads: [
      {
        points: [
          [-260, 260],
          [260, 260],
        ],
        type: 'tertiary',
        width: 7.5,
      },
    ],
    navNodes: [
      { id: 0, x: 0, z: 0, neighbors: [1], roadType: 'tertiary' },
      { id: 1, x: 100, z: 0, neighbors: [0, 2], roadType: 'tertiary' },
      { id: 2, x: 200, z: 0, neighbors: [1, 3], roadType: 'tertiary' },
      { id: 3, x: -160, z: 140, neighbors: [2], roadType: 'tertiary' },
    ],
    subwayLines: [],
    waterways: [],
    parks: [],
    schools: [],
    landmarks: [],
  };
}

describe('オンライン対戦コア仕様と軽量化ロジック', () => {
  it('ルームコード生成・正規化・招待URLパースが正しく動作する', () => {
    const code = generateRoomCode(6);
    expect(code).toHaveLength(6);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);

    expect(normalizeRoomCode(' ab-12_cd ')).toBe('AB12CD');
    expect(parseRoomCodeFromUrl('?foo=1&room=k7m4xp')).toBe('K7M4XP');
    expect(parseRoomCodeFromUrl('')).toBe('');

    const url = buildInviteUrl('k7m4xp', 'https://hondasan.github.io/run_away/');
    expect(url).toBe('https://hondasan.github.io/run_away/?room=K7M4XP');
  });

  it('MockTransportペアでホスト作成・ゲスト参加・設定同期・切断通知が機能する', async () => {
    const [hostTr, guestTr] = createMockTransportPair();
    const hostDisconnect = vi.fn();
    const guestDisconnect = vi.fn();

    const hostSess = new OnlineSessionManager(
      { onDisconnectedDuringMatch: hostDisconnect },
      () => hostTr
    );
    const guestSess = new OnlineSessionManager(
      { onDisconnectedDuringMatch: guestDisconnect },
      () => guestTr
    );

    const code = await hostSess.createRoom('ホスト太郎', { rule: 'survival', timeLimitSec: 300 });
    await guestSess.joinRoom(code, 'ゲスト花子');

    expect(hostSess.getSnapshot().peerConnected).toBe(true);
    expect(hostSess.getSnapshot().remoteName).toBe('ゲスト花子');
    expect(guestSess.getSnapshot().status).toBe('lobby');
    expect(guestSess.getSnapshot().remoteName).toBe('ホスト太郎');
    expect(guestSess.getSnapshot().config.rule).toBe('survival');
    expect(guestSess.getSnapshot().config.timeLimitSec).toBe(300);

    hostSess.updateConfig({ timeLimitSec: 600, aiSurvivorCount: 8 });
    expect(guestSess.getSnapshot().config.timeLimitSec).toBe(600);
    expect(guestSess.getSnapshot().config.aiSurvivorCount).toBe(8);

    hostSess.setPhase('playing');
    guestSess.setPhase('playing');
    guestSess.leaveRoom();
    expect(hostDisconnect).toHaveBeenCalledTimes(1);
  });

  it('役職決定と攻守交代が正しく切り替わる', () => {
    expect(resolveMatchRoles('host_oni')).toEqual({ hostRole: 'oni', guestRole: 'survivor' });
    expect(resolveMatchRoles('host_survivor')).toEqual({ hostRole: 'survivor', guestRole: 'oni' });
    expect(resolveMatchRoles('host_oni', 'oni', true)).toEqual({ hostRole: 'survivor', guestRole: 'oni' });
    expect(resolveMatchRoles('host_oni', 'survivor', true)).toEqual({ hostRole: 'oni', guestRole: 'survivor' });
  });

  it('オンライン勝敗判定が駅脱出・時間制限サバイバル双方で仕様通りに動く', () => {
    // 1) 駅脱出：駅到達で逃走者勝利（ただし隠密中は脱出にならない）
    expect(
      evaluateOnlineMatchOutcome({
        rule: 'station',
        timeLimitSec: 180,
        elapsedSec: 45,
        survivorCaughtBy: null,
        survivorAtStation: true,
        survivorHidden: true,
      })
    ).toBeNull();

    expect(
      evaluateOnlineMatchOutcome({
        rule: 'station',
        timeLimitSec: 180,
        elapsedSec: 45,
        survivorCaughtBy: null,
        survivorAtStation: true,
        survivorHidden: false,
      })
    ).toEqual({ winner: 'survivor', reason: 'escaped_station' });

    // 2) 人間逃走者が捕まったら即座に鬼の勝利
    expect(
      evaluateOnlineMatchOutcome({
        rule: 'survival',
        timeLimitSec: 60,
        elapsedSec: 59,
        survivorCaughtBy: 'ally',
        survivorAtStation: false,
        survivorHidden: false,
      })
    ).toEqual({ winner: 'oni', reason: 'caught_by_ally' });

    // 3) 時間制限サバイバル：駅に入っても終了せず、制限時間到達で逃走者勝利
    expect(
      evaluateOnlineMatchOutcome({
        rule: 'survival',
        timeLimitSec: 60,
        elapsedSec: 50,
        survivorCaughtBy: null,
        survivorAtStation: true,
        survivorHidden: false,
      })
    ).toBeNull();

    expect(
      evaluateOnlineMatchOutcome({
        rule: 'survival',
        timeLimitSec: 60,
        elapsedSec: 60.1,
        survivorCaughtBy: null,
        survivorAtStation: false,
        survivorHidden: false,
      })
    ).toEqual({ winner: 'survivor', reason: 'survived_time' });
  });

  it('対人戦の呪縛ビームはLv.4覚醒でも即死せず4.0秒足止めに緩和される', () => {
    expect(computeOniBeamHumanSnareSec(2)).toBe(3.5);
    expect(computeOniBeamHumanSnareSec(3)).toBe(3.5);
    expect(computeOniBeamHumanSnareSec(4)).toBe(4.0);
  });

  it('サバイバルモード時のSurvivorAIは駅半径に入ってもESCAPEDにならず逃げ続ける', () => {
    const raw = createLargeSyntheticMap(2);
    const mapData = new MapData(raw);
    const collision = new CollisionSystem(mapData);
    const navGraph = new NavGraph(raw.navNodes);
    const surv = new SurvivorAI(0, 2, 0, mapData, navGraph, collision, []);

    for (let i = 0; i < 15; i++) {
      surv.update(0.1, [{ x: -200, y: 0, z: -200 }], { x: 0, z: 0 }, 7, false);
    }
    expect(surv.state).not.toBe('ESCAPED');
    expect(surv.isActive()).toBe(true);
  });

  it('大規模実測マップでは無名住宅が決定論的に約半減し、学校・店舗は100%保持される', () => {
    const rawA = createLargeSyntheticMap(600);
    const rawB = createLargeSyntheticMap(600);
    const mapA = new MapData(rawA);
    const mapB = new MapData(rawB);

    expect(mapA.raw.buildings.length).toBeLessThan(400);
    expect(mapA.raw.buildings.length).toBeGreaterThan(200);
    expect(mapA.raw.buildings.some((b) => b.name === '澄川テスト小学校')).toBe(true);
    expect(mapA.raw.buildings.some((b) => b.brand === 'セイコーマート')).toBe(true);
    // ホスト・ゲストで100%同一の結果になること
    expect(mapA.raw.buildings.length).toBe(mapB.raw.buildings.length);
  });

  it('気配パルスバランス・チェイス誤爆防止・勝敗スコア・タッチ加速・AI上限が仕様通り動く', async () => {
    expect(getOnlinePulseParams()).toEqual({ cooldownSec: 28, durationSec: 5.0 });
    expect(ONLINE_AI_SURVIVOR_OPTIONS).toEqual([0, 4, 8, 12, 20, 30]);
    expect(MAX_ONLINE_ALLY_CHASERS).toBe(12);
    expect(loadGameSettings().sprintMode).toBe('hold');

    // 遠距離ダッシュはチェイスにならない
    expect(
      isHumanOniChasingSurvivor({
        oniX: 0,
        oniZ: 0,
        oniModelYaw: 0,
        oniSpeed: 6.5,
        survX: 0,
        survZ: 45,
        hasLineOfSight: true,
      })
    ).toBe(false);

    // 20m・視線あり・正面方向ならチェイス扱い
    expect(
      isHumanOniChasingSurvivor({
        oniX: 0,
        oniZ: 0,
        oniModelYaw: 0,
        oniSpeed: 3.0,
        survX: 0,
        survZ: 20,
        hasLineOfSight: true,
      })
    ).toBe(true);

    // 20m・視線あっても後ろ向きならチェイスにならない
    expect(
      isHumanOniChasingSurvivor({
        oniX: 0,
        oniZ: 0,
        oniModelYaw: Math.PI,
        oniSpeed: 6.0,
        survX: 0,
        survZ: 20,
        hasLineOfSight: true,
      })
    ).toBe(false);

    // 12m・視線切れでも正面へ走って接近中ならチェイス扱い
    expect(
      isHumanOniChasingSurvivor({
        oniX: 0,
        oniZ: 0,
        oniModelYaw: 0,
        oniSpeed: 5.5,
        survX: 0,
        survZ: 12,
        hasLineOfSight: false,
      })
    ).toBe(true);

    // タッチ視点加速：小さな微調整と素早い振り返りで倍率が変わる
    expect(computeTouchLookAccel(1, 0)).toBeLessThan(computeTouchLookAccel(24, 0));

    // ルーム連戦スコア同期＆退出時リセット
    const [hostTr, guestTr] = createMockTransportPair();
    const hostSess = new OnlineSessionManager({}, () => hostTr);
    const guestSess = new OnlineSessionManager({}, () => guestTr);
    const code = await hostSess.createRoom('ホスト', {});
    await guestSess.joinRoom(code, 'ゲスト');

    expect(hostSess.recordMatchWinner(true)).toEqual({
      hostWins: 1,
      guestWins: 0,
      hostStreak: 1,
      guestStreak: 0,
      seriesWinner: null,
    });
    expect(hostSess.recordMatchWinner(false)).toEqual({
      hostWins: 1,
      guestWins: 1,
      hostStreak: 0,
      guestStreak: 1,
      seriesWinner: null,
    });
    hostSess.send({
      t: 'match_end',
      winner: 'oni',
      reason: 'caught_by_oni',
      elapsedSec: 50,
      infectedCount: 2,
      escapedCount: 0,
      nearMissCount: 1,
      hostWins: 1,
      guestWins: 1,
      hostTrail: [],
      guestTrail: [],
      chaserTrails: [],
      survivorTrails: [],
      eventMarkers: [],
    });
    expect(guestSess.getSnapshot().hostWins).toBe(1);
    expect(guestSess.getSnapshot().guestWins).toBe(1);

    hostSess.leaveRoom();
    expect(hostSess.getSnapshot().hostWins).toBe(0);
    expect(hostSess.getSnapshot().guestWins).toBe(0);
  });

  it('最善AI用の安全回避経路・閃光判定・先回り追跡・あおりカメラ計算が正しく動作する', () => {
    // 1) NavGraph.findSafePath: ノード1に鬼がいる場合は迂回ノード3を通る
    const safeGraph = new NavGraph([
      { id: 0, x: 0, z: 0, neighbors: [1, 3], roadType: 'tertiary' },
      { id: 1, x: 50, z: 0, neighbors: [0, 2], roadType: 'tertiary' },
      { id: 2, x: 100, z: 0, neighbors: [1, 3], roadType: 'tertiary' },
      { id: 3, x: 50, z: 75, neighbors: [0, 2], roadType: 'tertiary' },
    ]);
    expect(safeGraph.findPath(0, 2)).toEqual([0, 1, 2]);
    expect(safeGraph.findSafePath(0, 2, [{ x: 50, z: 0 }])).toEqual([0, 3, 2]);

    // 2) smartMode の SurvivorAI は壁越しでは閃光を無駄撃ちせず、視線が通る近距離のみ発動する
    const rawWallMap = createLargeSyntheticMap(0);
    rawWallMap.buildings.push({
      polygon: [
        [96, 3],
        [104, 3],
        [104, 6],
        [96, 6],
      ],
      height: 8,
      category: 'commercial',
    });
    const wallMap = new MapData(rawWallMap);
    const wallCollision = new CollisionSystem(wallMap);
    const wallGraph = new NavGraph(rawWallMap.navNodes);
    const smartSurv = new SurvivorAI(
      1,
      100,
      0,
      wallMap,
      wallGraph,
      wallCollision,
      [],
      undefined,
      undefined,
      undefined,
      1.0,
      true
    );
    // 壁の向こう (100, 8) の鬼には閃光を発動しない
    smartSurv.update(0.1, [{ x: 100, y: 0, z: 8 }], { x: 200, z: 0 }, 7, true);
    expect(smartSurv.justFlashedOni).toBe(false);
    expect(smartSurv.flashCharges).toBe(2);

    // 壁なしの位置 (108, 0) に鬼がいる場合は閃光を発動する
    smartSurv.update(0.1, [{ x: 108, y: 0, z: 0 }], { x: 200, z: 0 }, 7, true);
    expect(smartSurv.justFlashedOni).toBe(true);
    expect(smartSurv.flashCharges).toBe(1);

    // 3) smartMode の ChaserAI: flank ヒント＆視線切れ延長捜索が破綻なく機能する
    const smartChaser = new ChaserAI(100, -20, wallMap, wallGraph, wallCollision, DIFFICULTY_CONFIG.hard, true);
    smartChaser.yaw = 0; // +Z 向きで正面の逃走者を視認
    smartChaser.update(
      0.1,
      { x: 100, y: 0, z: 2, isCrouching: false, flashlightOn: true, noiseLevel: 0.9, hidingSpot: null },
      { targetVx: 0, targetVz: 5, role: 'flank', goalPos: { x: 200, z: 0 }, stickyHuman: true }
    );
    expect(smartChaser.state).toBe('CHASE');
    // 壁 (z=3..6) の向こうへ隠れて 2.95秒視線切れ（通常2.8秒で捜索落ちするが stickyHuman で CHASE 維持）
    for (let i = 0; i < 36; i++) {
      smartChaser.update(
        0.1,
        { x: 100, y: 0, z: 12, isCrouching: false, flashlightOn: true, noiseLevel: 0.1, hidingSpot: null },
        { targetVx: 0, targetVz: 5, role: 'flank', goalPos: { x: 200, z: 0 }, stickyHuman: true }
      );
    }
    expect(smartChaser.state).toBe('CHASE');

    // 4) computeOniFrontTauntCamera: 鬼の正面 2.8m と壁クランプ
    const camOpen = computeOniFrontTauntCamera({ oniX: 10, oniY: 2, oniZ: 20, oniModelYaw: 0 });
    expect(camOpen.camX).toBeCloseTo(10, 5);
    expect(camOpen.camY).toBeCloseTo(3.65, 5);
    expect(camOpen.camZ).toBeCloseTo(22.8, 5);
    expect(camOpen.lookY).toBeCloseTo(3.48, 5);

    const camWall = computeOniFrontTauntCamera({
      oniX: 10,
      oniY: 2,
      oniZ: 20,
      oniModelYaw: 0,
      desiredDist: 2.8,
      safeDist: 1.2,
    });
    expect(camWall.camZ).toBeCloseTo(21.2, 5);
  });

  it('ステージサイズ・円形境界クランプ・BO3/BO5シリーズ・スタンプ・ハイライト・タッチUI設定が動作する', async () => {
    // 1) ステージサイズ半径
    expect(getStageRadiusMeters('compact')).toBe(300);
    expect(getStageRadiusMeters('medium')).toBe(500);
    expect(getStageRadiusMeters('full')).toBeNull();

    // 2) CollisionSystem 円形エリア境界クランプ
    const rawMap = createLargeSyntheticMap(0);
    const mapData = new MapData(rawMap);
    const collision = new CollisionSystem(mapData);
    collision.setPlayAreaCircle(0, 0, 120);
    const clamped = collision.resolveMovement(119, 0, 145, 0, 0.35);
    expect(Math.hypot(clamped.x, clamped.z)).toBeLessThanOrEqual(120.01);
    collision.clearPlayAreaCircle();
    const free = collision.resolveMovement(119, 0, 145, 0, 0.35);
    expect(free.x).toBeGreaterThan(140);

    // 3) BO3/BO5 シリーズ制・連勝・リセット＆新コンフィグ・スタンプ同期
    expect(getSeriesWinTarget('free')).toBeNull();
    expect(getSeriesWinTarget('bo3')).toBe(2);
    expect(getSeriesWinTarget('bo5')).toBe(3);

    const [hostTr, guestTr] = createMockTransportPair();
    const guestReceived: OnlineMessage[] = [];
    const hostSess = new OnlineSessionManager({}, () => hostTr);
    const guestSess = new OnlineSessionManager({ onMessage: (m) => guestReceived.push(m) }, () => guestTr);

    const code = await hostSess.createRoom('ホスト', {
      stageSize: 'compact',
      weather: 'random',
      seriesFormat: 'bo3',
      disguiseMaskEnabled: true,
    });
    await guestSess.joinRoom(code, 'ゲスト');

    expect(guestSess.getSnapshot().config.stageSize).toBe('compact');
    expect(guestSess.getSnapshot().config.weather).toBe('random');
    expect(guestSess.getSnapshot().config.seriesFormat).toBe('bo3');
    expect(guestSess.getSnapshot().config.disguiseMaskEnabled).toBe(true);

    hostSess.sendStamp('nice');
    expect(guestReceived.some((m) => m.t === 'stamp' && m.stamp === 'nice' && m.from === 'ホスト')).toBe(true);

    const r1 = hostSess.recordMatchWinner(true);
    expect(r1).toEqual({ hostWins: 1, guestWins: 0, hostStreak: 1, guestStreak: 0, seriesWinner: null });
    const r2 = hostSess.recordMatchWinner(true);
    expect(r2).toEqual({ hostWins: 2, guestWins: 0, hostStreak: 2, guestStreak: 0, seriesWinner: 'host' });
    hostSess.resetSeriesIfCompleted();
    expect(hostSess.getSnapshot().hostWins).toBe(0);
    expect(hostSess.getSnapshot().guestWins).toBe(0);

    // 4) ハイライトバッジ＆デフォルト設定
    const badges = computeMatchHighlights({
      winner: 'survivor',
      localRole: 'survivor',
      reason: 'escaped_station',
      elapsedSec: 68,
      minHumanDist: 2.5,
      flashHits: 2,
      sightBreaks: 1,
      disguisedSec: 25,
      infectedCount: 1,
      nearMissCount: 3,
    });
    expect(badges).toEqual(['最短接近 2.5m の奇跡', '名優・偽青鬼', '閃光スナイパー']);
    expect(loadGameSettings().touchUiScale).toBe('normal');
  });
});
