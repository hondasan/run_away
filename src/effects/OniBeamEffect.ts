import * as THREE from 'three';

/**
 * 鬼の感染レベル2以上で発動できる「呪縛ビーム／覚醒一撃ビーム」の軽量ビジュアルプール。
 */
export class OniBeamEffect {
  private readonly coreMesh: THREE.Mesh;
  private readonly auraMesh: THREE.Mesh;
  private readonly impactRing: THREE.Mesh;
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly auraMat: THREE.MeshBasicMaterial;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private timer = 0;
  private readonly duration = 0.36;

  constructor(scene: THREE.Scene) {
    const coreGeo = new THREE.CylinderGeometry(0.06, 0.08, 1, 8, 1, true);
    coreGeo.rotateX(Math.PI / 2);
    this.coreMat = new THREE.MeshBasicMaterial({
      color: 0xfef2ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.coreMesh = new THREE.Mesh(coreGeo, this.coreMat);
    this.coreMesh.visible = false;

    const auraGeo = new THREE.CylinderGeometry(0.22, 0.28, 1, 10, 1, true);
    auraGeo.rotateX(Math.PI / 2);
    this.auraMat = new THREE.MeshBasicMaterial({
      color: 0xd946ef,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.auraMesh = new THREE.Mesh(auraGeo, this.auraMat);
    this.auraMesh.visible = false;

    const ringGeo = new THREE.RingGeometry(0.3, 0.9, 20);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xf43f5e,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.impactRing = new THREE.Mesh(ringGeo, this.ringMat);
    this.impactRing.visible = false;

    scene.add(this.coreMesh, this.auraMesh, this.impactRing);
  }

  public fire(start: THREE.Vector3, end: THREE.Vector3, awakened: boolean): void {
    const mid = start.clone().add(end).multiplyScalar(0.5);
    const len = Math.max(0.5, start.distanceTo(end));

    this.coreMesh.position.copy(mid);
    this.coreMesh.lookAt(end);
    this.coreMesh.scale.set(awakened ? 1.5 : 1.0, awakened ? 1.5 : 1.0, len);

    this.auraMesh.position.copy(mid);
    this.auraMesh.lookAt(end);
    this.auraMesh.scale.set(awakened ? 1.8 : 1.15, awakened ? 1.8 : 1.15, len);
    this.auraMat.color.setHex(awakened ? 0xf43f5e : 0xc026d3);

    this.impactRing.position.copy(end);
    this.impactRing.lookAt(start);
    this.impactRing.scale.setScalar(awakened ? 1.6 : 1.0);
    this.ringMat.color.setHex(awakened ? 0xfb7185 : 0xe879f9);

    this.timer = this.duration;
    this.coreMesh.visible = true;
    this.auraMesh.visible = true;
    this.impactRing.visible = true;
  }

  public update(dt: number): void {
    if (this.timer <= 0) return;
    this.timer = Math.max(0, this.timer - dt);
    const ratio = this.timer / this.duration;
    if (ratio <= 0) {
      this.coreMesh.visible = false;
      this.auraMesh.visible = false;
      this.impactRing.visible = false;
      return;
    }
    this.coreMat.opacity = ratio * 0.95;
    this.auraMat.opacity = ratio * 0.58;
    this.ringMat.opacity = ratio * 0.85;
    const expand = 1 + (1 - ratio) * 1.9;
    this.impactRing.scale.setScalar(expand);
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.coreMesh, this.auraMesh, this.impactRing);
    this.coreMesh.geometry.dispose();
    this.auraMesh.geometry.dispose();
    this.impactRing.geometry.dispose();
    this.coreMat.dispose();
    this.auraMat.dispose();
    this.ringMat.dispose();
  }
}
