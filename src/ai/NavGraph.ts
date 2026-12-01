import type { NavNode } from '../types/map';

const GRID_CELL = 30;

export class NavGraph {
  public readonly nodes: NavNode[];
  private readonly grid = new Map<string, number[]>();

  constructor(nodes: NavNode[]) {
    this.nodes = nodes;
    for (const n of nodes) {
      const key = `${Math.floor(n.x / GRID_CELL)},${Math.floor(n.z / GRID_CELL)}`;
      let list = this.grid.get(key);
      if (!list) {
        list = [];
        this.grid.set(key, list);
      }
      list.push(n.id);
    }
  }

  public findNearestNode(x: number, z: number): number {
    const gx = Math.floor(x / GRID_CELL);
    const gz = Math.floor(z / GRID_CELL);

    let bestId = 0;
    let bestDistSq = Infinity;

    for (let ring = 0; ring <= 4; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.abs(dx) !== ring && Math.abs(dz) !== ring) continue;
          const list = this.grid.get(`${gx + dx},${gz + dz}`);
          if (!list) continue;
          for (const id of list) {
            const n = this.nodes[id];
            const dSq = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestId = id;
            }
          }
        }
      }
      if (bestDistSq < Infinity && ring >= 1) return bestId;
    }

    for (const n of this.nodes) {
      const dSq = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestId = n.id;
      }
    }
    return bestId;
  }

  /**
   * A* 経路探索で startId から goalId へのノード ID 列を返す。
   */
  public findPath(startId: number, goalId: number): number[] {
    if (startId === goalId) return [startId];
    if (startId < 0 || startId >= this.nodes.length || goalId < 0 || goalId >= this.nodes.length) {
      return [];
    }

    const nCount = this.nodes.length;
    const goal = this.nodes[goalId];
    const gScore = new Float64Array(nCount).fill(Infinity);
    const parent = new Int32Array(nCount).fill(-1);
    const closed = new Uint8Array(nCount);

    const heap = new MinHeap();
    gScore[startId] = 0;
    heap.push(startId, Math.hypot(this.nodes[startId].x - goal.x, this.nodes[startId].z - goal.z));

    while (!heap.isEmpty()) {
      const current = heap.pop();
      if (current === goalId) {
        const path: number[] = [];
        let cur = goalId;
        while (cur !== -1) {
          path.push(cur);
          cur = parent[cur];
        }
        path.reverse();
        return path;
      }
      if (closed[current]) continue;
      closed[current] = 1;

      const curNode = this.nodes[current];
      const curG = gScore[current];

      for (const nbId of curNode.neighbors) {
        if (closed[nbId]) continue;
        const nb = this.nodes[nbId];
        const step = Math.hypot(nb.x - curNode.x, nb.z - curNode.z);
        const tentativeG = curG + step;
        if (tentativeG < gScore[nbId]) {
          gScore[nbId] = tentativeG;
          parent[nbId] = current;
          const h = Math.hypot(nb.x - goal.x, nb.z - goal.z);
          heap.push(nbId, tentativeG + h);
        }
      }
    }

    return [];
  }

  /**
   * 危険座標（鬼の位置）の半径内を通るエッジにペナルティを課す安全回避 A* 経路探索。
   */
  public findSafePath(
    startId: number,
    goalId: number,
    hazards: { x: number; z: number }[],
    dangerRadius = 52,
    dangerWeight = 135
  ): number[] {
    if (hazards.length === 0) {
      return this.findPath(startId, goalId);
    }
    if (startId === goalId) return [startId];
    if (startId < 0 || startId >= this.nodes.length || goalId < 0 || goalId >= this.nodes.length) {
      return [];
    }

    const nCount = this.nodes.length;
    const goal = this.nodes[goalId];
    const gScore = new Float64Array(nCount).fill(Infinity);
    const parent = new Int32Array(nCount).fill(-1);
    const closed = new Uint8Array(nCount);

    const heap = new MinHeap();
    gScore[startId] = 0;
    heap.push(startId, Math.hypot(this.nodes[startId].x - goal.x, this.nodes[startId].z - goal.z));

    const dangerRadiusSq = dangerRadius * dangerRadius;

    while (!heap.isEmpty()) {
      const current = heap.pop();
      if (current === goalId) {
        const path: number[] = [];
        let cur = goalId;
        while (cur !== -1) {
          path.push(cur);
          cur = parent[cur];
        }
        path.reverse();
        return path;
      }
      if (closed[current]) continue;
      closed[current] = 1;

      const curNode = this.nodes[current];
      const curG = gScore[current];

      for (const nbId of curNode.neighbors) {
        if (closed[nbId]) continue;
        const nb = this.nodes[nbId];
        const step = Math.hypot(nb.x - curNode.x, nb.z - curNode.z);
        const midX = (curNode.x + nb.x) * 0.5;
        const midZ = (curNode.z + nb.z) * 0.5;

        let dangerPenalty = 0;
        for (const h of hazards) {
          const dEndSq = (nb.x - h.x) * (nb.x - h.x) + (nb.z - h.z) * (nb.z - h.z);
          if (dEndSq < dangerRadiusSq) {
            const ratio = 1 - Math.sqrt(dEndSq) / dangerRadius;
            dangerPenalty += ratio * ratio * dangerWeight;
          }
          const dMidSq = (midX - h.x) * (midX - h.x) + (midZ - h.z) * (midZ - h.z);
          if (dMidSq < dangerRadiusSq) {
            const ratioMid = 1 - Math.sqrt(dMidSq) / dangerRadius;
            dangerPenalty += ratioMid * ratioMid * dangerWeight * 0.85;
          }
        }

        const tentativeG = curG + step + dangerPenalty;
        if (tentativeG < gScore[nbId]) {
          gScore[nbId] = tentativeG;
          parent[nbId] = current;
          const hDist = Math.hypot(nb.x - goal.x, nb.z - goal.z);
          heap.push(nbId, tentativeG + hDist);
        }
      }
    }

    return [];
  }

  public isReachable(startId: number, goalId: number): boolean {
    return this.findPath(startId, goalId).length > 0;
  }

  /**
   * 道路網に沿った実際の道のり距離 (m) を計算する。
   */
  public getRoadDistance(fromX: number, fromZ: number, toX: number, toZ: number): number {
    const startId = this.findNearestNode(fromX, fromZ);
    const goalId = this.findNearestNode(toX, toZ);
    const path = this.findPath(startId, goalId);
    if (path.length === 0) {
      return Math.hypot(toX - fromX, toZ - fromZ);
    }
    let total = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const a = this.nodes[path[i]];
      const b = this.nodes[path[i + 1]];
      total += Math.hypot(b.x - a.x, b.z - a.z);
    }
    return total;
  }
}

class MinHeap {
  private readonly ids: number[] = [];
  private readonly priorities: number[] = [];

  public isEmpty(): boolean {
    return this.ids.length === 0;
  }

  public push(id: number, priority: number): void {
    this.ids.push(id);
    this.priorities.push(priority);
    this.bubbleUp(this.ids.length - 1);
  }

  public pop(): number {
    const top = this.ids[0];
    const lastId = this.ids.pop()!;
    const lastP = this.priorities.pop()!;
    if (this.ids.length > 0) {
      this.ids[0] = lastId;
      this.priorities[0] = lastP;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.priorities[idx] >= this.priorities[parent]) break;
      this.swap(idx, parent);
      idx = parent;
    }
  }

  private sinkDown(idx: number): void {
    const len = this.ids.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.priorities[left] < this.priorities[smallest]) smallest = left;
      if (right < len && this.priorities[right] < this.priorities[smallest]) smallest = right;
      if (smallest === idx) break;
      this.swap(idx, smallest);
      idx = smallest;
    }
  }

  private swap(i: number, j: number): void {
    const tid = this.ids[i];
    this.ids[i] = this.ids[j];
    this.ids[j] = tid;
    const tp = this.priorities[i];
    this.priorities[i] = this.priorities[j];
    this.priorities[j] = tp;
  }
}
