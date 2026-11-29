import * as THREE from 'three';

const MAX_BREATH_PUFFS = 140;
const BREATH_LIFE = 1.25;

interface PuffSlot {
  active: boolean;
  age: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

/**
 * 寒冷地（札幌の真冬深夜）の柔らかい白い吐息パーティクルプール。
 * フェザー付きソフトテクスチャを用い、ポリゴン角が出ない霧状の呼気を描画。
 */
export class BreathSystem {
  private readonly points: THREE.Points;
  private readonly slots: PuffSlot[];
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private cursor = 0;

  constructor(scene: THREE.Scene) {
    const tex = createSoftVaporTexture();
    this.positions = new Float32Array(MAX_BREATH_PUFFS * 3);
    this.colors = new Float32Array(MAX_BREATH_PUFFS * 3);
    this.positions.fill(-999);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));

    const mat = new THREE.PointsMaterial({
      map: tex,
      size: 0.34,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      vertexColors: true,
      blending: THREE.NormalBlending,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;

    this.slots = Array.from({ length: MAX_BREATH_PUFFS }, () => ({
      active: false,
      age: 0,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
    }));

    scene.add(this.points);
  }

  public spawn(x: number, mouthY: number, z: number, dirX: number, dirZ: number): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % MAX_BREATH_PUFFS;
    s.active = true;
    s.age = 0;
    s.x = x + dirX * 0.24 + (Math.random() - 0.5) * 0.04;
    s.y = mouthY;
    s.z = z + dirZ * 0.24 + (Math.random() - 0.5) * 0.04;
    s.vx = dirX * 0.38 + (Math.random() - 0.5) * 0.1;
    s.vy = 0.22 + Math.random() * 0.1;
    s.vz = dirZ * 0.38 + (Math.random() - 0.5) * 0.1;
  }

  public update(dt: number, camX = 0, camY = 0, camZ = 0): void {
    let anyChanged = false;
    for (let i = 0; i < MAX_BREATH_PUFFS; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyChanged = true;
      s.age += dt;
      const p3 = i * 3;
      if (s.age >= BREATH_LIFE) {
        s.active = false;
        this.positions[p3 + 1] = -999;
        this.colors[p3] = 0;
        this.colors[p3 + 1] = 0;
        this.colors[p3 + 2] = 0;
        continue;
      }

      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;

      // カメラ直近（1.1m以内）の吐息は巨大円盤にならないよう非表示にする
      const camDistSq = (s.x - camX) ** 2 + (s.y - camY) ** 2 + (s.z - camZ) ** 2;
      if (camDistSq < 1.25) {
        this.positions[p3 + 1] = -999;
        continue;
      }

      const t = s.age / BREATH_LIFE;
      const alpha = Math.sin(Math.min(1, t) * Math.PI) * 0.85;
      this.positions[p3] = s.x;
      this.positions[p3 + 1] = s.y;
      this.positions[p3 + 2] = s.z;
      this.colors[p3] = 0.84 * alpha;
      this.colors[p3 + 1] = 0.91 * alpha;
      this.colors[p3 + 2] = 0.99 * alpha;
    }

    if (anyChanged) {
      (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.points.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public clear(): void {
    for (let i = 0; i < MAX_BREATH_PUFFS; i++) {
      this.slots[i].active = false;
      this.positions[i * 3 + 1] = -999;
    }
    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.points);
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

function createSoftVaporTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.45, 'rgba(235, 245, 255, 0.45)');
  grad.addColorStop(1, 'rgba(220, 235, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
