import * as THREE from 'three';

const MAX_FOOTPRINTS = 700;
const LIFETIME_SEC = 35;

interface PrintSlot {
  active: boolean;
  age: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scaleFactor: number;
  isSurvivor: boolean;
}

/**
 * 雪上に靴底の足跡（左右交互・進行方向向き）を残し、鬼モードでは逃走者の新鮮な足跡を光らせる追跡システム。
 */
export class FootprintSystem {
  private readonly mesh: THREE.InstancedMesh;
  private readonly slots: PrintSlot[];
  private cursor = 0;
  private activeCount = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();
  private leftNext = true;

  constructor(scene: THREE.Scene) {
    const tex = createBootPrintTexture();
    const geo = new THREE.PlaneGeometry(0.28, 0.5);
    geo.rotateX(-Math.PI / 2);

    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_FOOTPRINTS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;

    this.slots = Array.from({ length: MAX_FOOTPRINTS }, () => ({
      active: false,
      age: 0,
      x: 0,
      y: -999,
      z: 0,
      yaw: 0,
      scaleFactor: 1,
      isSurvivor: false,
    }));

    for (let i = 0; i < MAX_FOOTPRINTS; i++) {
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.mesh.setColorAt(i, new THREE.Color(0x9fb2cb));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    scene.add(this.mesh);
  }

  public addStep(
    x: number,
    y: number,
    z: number,
    yaw: number,
    isSurvivor: boolean,
    scaleFactor = 1.0,
    surfaceOffset = 0.27
  ): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % MAX_FOOTPRINTS;
    if (!slot.active) this.activeCount++;

    const sideSign = this.leftNext ? -1 : 1;
    this.leftNext = !this.leftNext;
    const latOffset = 0.14 * scaleFactor * sideSign;
    const px = x + Math.cos(yaw) * latOffset;
    const pz = z - Math.sin(yaw) * latOffset;

    slot.active = true;
    slot.age = 0;
    slot.x = px;
    slot.y = y + surfaceOffset;
    slot.z = pz;
    slot.yaw = yaw;
    slot.scaleFactor = scaleFactor;
    slot.isSurvivor = isSurvivor;
  }

  public update(dt: number, highlightSurvivorPrints: boolean, pulseBoost: boolean): void {
    if (this.activeCount === 0) return;
    let anyChanged = false;
    for (let i = 0; i < MAX_FOOTPRINTS; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyChanged = true;
      s.age += dt;
      if (s.age >= LIFETIME_SEC) {
        s.active = false;
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.dummy.position.set(0, -999, 0);
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const lifeRatio = 1 - s.age / LIFETIME_SEC;
      const sc = s.scaleFactor * (0.45 + 0.55 * lifeRatio);
      this.dummy.position.set(s.x, s.y, s.z);
      this.dummy.rotation.set(0, s.yaw, 0);
      this.dummy.scale.set(sc, 1, sc);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);

      if (highlightSurvivorPrints && s.isSurvivor && s.age < 24) {
        const fresh = Math.max(0, 1 - s.age / 24);
        if (pulseBoost) {
          this.color.setRGB(1.0, 0.24 + 0.2 * (1 - fresh), 0.22);
        } else {
          this.color.setRGB(0.85 * fresh + 0.35, 0.32 + 0.22 * (1 - fresh), 0.36 + 0.22 * (1 - fresh));
        }
      } else {
        const cool = 0.58 + 0.34 * lifeRatio;
        this.color.setRGB(cool * 0.78, cool * 0.88, cool);
      }
      this.mesh.setColorAt(i, this.color);
    }

    if (anyChanged) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public clear(): void {
    this.activeCount = 0;
    for (let i = 0; i < MAX_FOOTPRINTS; i++) {
      this.slots[i].active = false;
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

function createBootPrintTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 64, 128);

  // 純白＋アルファグラデーションで描画し instanceColor で路面用明色／鬼パルス赤色を自在に発色させる
  const grad = ctx.createRadialGradient(32, 42, 4, 32, 42, 22);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.7, 'rgba(235, 244, 255, 0.65)');
  grad.addColorStop(1, 'rgba(220, 235, 255, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(32, 40, 17, 28, 0, 0, Math.PI * 2);
  ctx.fill();

  const heel = ctx.createRadialGradient(32, 96, 3, 32, 96, 17);
  heel.addColorStop(0, 'rgba(255, 255, 255, 0.88)');
  heel.addColorStop(0.75, 'rgba(235, 244, 255, 0.6)');
  heel.addColorStop(1, 'rgba(220, 235, 255, 0)');
  ctx.fillStyle = heel;
  ctx.beginPath();
  ctx.ellipse(32, 96, 14, 18, 0, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
