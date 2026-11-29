import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NavGraph } from '../src/ai/NavGraph';
import type { SumikawaMapData } from '../src/types/map';
import { MapData } from '../src/world/MapData';

describe('NavGraph と澄川駅到達可能性（澄川5条含む）', () => {
  const mapPath = path.resolve(process.cwd(), 'public/data/sumikawa-map.json');
  const raw = JSON.parse(fs.readFileSync(mapPath, 'utf8')) as SumikawaMapData;
  const mapData = new MapData(raw);
  const navGraph = new NavGraph(raw.navNodes);

  it('簡易グラフで最短経路を返す', () => {
    const g = new NavGraph([
      { id: 0, x: 0, z: 0, neighbors: [1, 2], roadType: 'residential' },
      { id: 1, x: 10, z: 0, neighbors: [0, 3], roadType: 'residential' },
      { id: 2, x: 0, z: 50, neighbors: [0, 3], roadType: 'residential' },
      { id: 3, x: 10, z: 10, neighbors: [1, 2], roadType: 'residential' },
    ]);
    expect(g.findPath(0, 3)).toEqual([0, 1, 3]);
  });

  it('澄川全域および澄川5条エリアのスポーン地点から澄川駅へ必ず到達可能である', () => {
    const goal = mapData.getGoalPosition();
    const goalId = navGraph.findNearestNode(goal.x, goal.z);

    for (const area of ['random', 'sumikawa5', 'hiragishi'] as const) {
      const candidates = mapData.getSpawnCandidates(320, 920, area);
      expect(candidates.length).toBeGreaterThan(20);

      const step = Math.max(1, Math.floor(candidates.length / 25));
      for (let i = 0; i < candidates.length; i += step) {
        const sp = candidates[i];
        if (area === 'sumikawa5') {
          expect(mapData.getAddressLabel(sp.x, sp.z)).toContain('澄川5条');
        }
        const pathNodes = navGraph.findPath(sp.id, goalId);
        expect(pathNodes.length).toBeGreaterThan(2);
        expect(pathNodes[0]).toBe(sp.id);
        expect(pathNodes[pathNodes.length - 1]).toBe(goalId);
      }
    }
  });
});
