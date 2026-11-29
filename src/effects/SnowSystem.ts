import * as THREE from 'three';

/**
 * プレイヤー周囲のボックス空間を循環する真冬の降雪パーティクルシステム。
 */
export class SnowSystem {
  private readonly points: THREE.Points;
  private readonly count: number;
  private readonly positions: Float32Array;
  private readonly speeds: Float32Array;
  private readonly boxW = 44;
  private readonly boxH = 26;
  private time = 0;

  constructor(scene: THREE.Scene, texture: THREE.Texture, count: number) {
    this.count = count;
    this.positions = new Float32Array(count * 3);
    this.speeds = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      this.positions[i * 3] = (Math.random() - 0.5) * this.boxW;
      this.positions[i * 3 + 1] = Math.random() * this.boxH - 4;
      this.positions[i * 3 + 2] = (Math.random() - 0.5) * this.boxW;
      this.speeds[i] = 2.2 + Math.random() * 2.4;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));

    const mat = new THREE.PointsMaterial({
      map: texture,
      size: 0.24,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      color: 0xe6f0ff,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  public update(dt: number, centerX: number, centerY: number, centerZ: number, windFactor = 1.0): void {
    this.time += dt;
    const halfW = this.boxW * 0.5;
    const minY = centerY - 3;
    const maxY = centerY + this.boxH - 3;

    for (let i = 0; i < this.count; i++) {
      const idx = i * 3;
      let px = this.positions[idx] + Math.sin(this.time * 1.4 + i) * 0.65 * windFactor * dt + 0.9 * windFactor * dt;
      let py = this.positions[idx + 1] - this.speeds[i] * dt;
      let pz = this.positions[idx + 2] + Math.cos(this.time * 1.1 + i * 0.7) * 0.45 * windFactor * dt;

      if (py < minY) py = maxY - Math.random() * 2;
      if (py > maxY) py = minY + Math.random() * 2;

      // プレイヤー中心のトーラスラップ
      while (px - centerX > halfW) px -= this.boxW;
      while (px - centerX < -halfW) px += this.boxW;
      while (pz - centerZ > halfW) pz -= this.boxW;
      while (pz - centerZ < -halfW) pz += this.boxW;

      this.positions[idx] = px;
      this.positions[idx + 1] = py;
      this.positions[idx + 2] = pz;
    }

    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.points);
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}
