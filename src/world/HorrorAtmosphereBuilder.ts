import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { NavGraph } from '../ai/NavGraph';
import type { MapData } from './MapData';
import type { TextureFactory } from './TextureFactory';

export interface HorrorAtmosphereController {
  setEnabled(enabled: boolean): void;
  update(
    dt: number,
    elapsedSec: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    playerYaw: number,
    flashlightOn: boolean,
    onVanishCue?: (pan: number) => void
  ): void;
}

interface ParkWatcher {
  group: THREE.Group;
  headPivot: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  baseYaw: number;
  vanished: boolean;
  wasLookedAt: boolean;
  stareTimer: number;
  respawnCooldown: number;
}

interface WindowWatcher {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  stareTimer: number;
  gone: boolean;
  fade: number;
  respawnCooldown: number;
}

function pointInPolygon(x: number, z: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function createProceduralWatcherFallback(variant: number): { group: THREE.Group; headPivot: THREE.Object3D } {
  const group = new THREE.Group();
  const coatHex = variant === 0 ? 0x3b3834 : variant === 1 ? 0x101218 : 0x161c26;
  const coatMat = new THREE.MeshStandardMaterial({ color: coatHex, roughness: 0.85 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xb6a9a4, roughness: 0.7 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xdde8ff });

  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.92, 6, 10), coatMat);
  body.position.y = 0.82;
  group.add(body);

  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.48, 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 10), skinMat);
  head.position.y = 0.16;
  const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.014, 6, 6), eyeMat);
  eyeL.position.set(-0.036, 0.17, 0.102);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.036;
  headPivot.add(head, eyeL, eyeR);
  group.add(headPivot);

  return { group, headPivot };
}

function cloneBlenderNpc(
  eerieNpcsGltf: GLTF,
  variant: number
): { group: THREE.Group; headPivot: THREE.Object3D } | null {
  const idx = variant % 3;
  const bodyObj = eerieNpcsGltf.scene.getObjectByName(`NpcBody_${idx}`);
  if (!bodyObj) return null;

  const group = new THREE.Group();
  const cloned = bodyObj.clone(true);
  cloned.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = false;
      obj.receiveShadow = true;
    }
  });
  group.add(cloned);

  const headObj = cloned.getObjectByName(`NpcHead_${idx}`);
  if (headObj) {
    return { group, headPivot: headObj };
  }
  const dummyPivot = new THREE.Group();
  group.add(dummyPivot);
  return { group, headPivot: dummyPivot };
}

export function buildHorrorAtmosphere(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  textures: TextureFactory,
  eerieNpcsGltf?: GLTF | null
): HorrorAtmosphereController {
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const goal = mapData.getGoalPosition();
  const inSafeBounds = (x: number, z: number, pad = 25) =>
    x >= minX + pad && x <= maxX - pad && z >= minZ + pad && z <= maxZ - pad;

  // 1. 公園＆路地の無言でこちらを見つめる人々（実害なしの心理ホラー）
  const watchers: ParkWatcher[] = [];
  const watcherTargets: { x: number; z: number; yaw: number }[] = [];

  for (let i = 0; i < mapData.raw.parks.length && watcherTargets.length < 20; i++) {
    const p = mapData.raw.parks[i];
    if (p.polygon.length < 3) continue;
    const cx = p.polygon.reduce((s, pt) => s + pt[0], 0) / p.polygon.length;
    const cz = p.polygon.reduce((s, pt) => s + pt[1], 0) / p.polygon.length;
    if (!inSafeBounds(cx, cz, 24)) continue;

    // ブランコ・すべり台の邪魔にならず不自然にポツンと立つ公園内の位置
    const ox = ((i % 3) - 1) * 4.5 + 1.8;
    const oz = ((i % 2) === 0 ? 5.6 : -5.4);
    const wx = cx + ox;
    const wz = cz + oz;
    if (!pointInPolygon(wx, wz, p.polygon)) {
      watcherTargets.push({ x: cx + 1.5, z: cz + 1.5, yaw: i * 1.3 });
    } else {
      watcherTargets.push({ x: wx, z: wz, yaw: i * 1.3 });
    }
  }

  // 暗い住宅街の路地角にも数体配置（車道・建物内を除外）
  for (let i = 13; i < navGraph.nodes.length && watcherTargets.length < 28; i += 97) {
    const n = navGraph.nodes[i];
    if (n.roadType !== 'residential' || !inSafeBounds(n.x, n.z, 30)) continue;
    if (Math.hypot(n.x - goal.x, n.z - goal.z) < 42) continue;
    const nb = n.neighbors.length > 0 ? navGraph.nodes[n.neighbors[0]] : null;
    const yaw = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const roadHalf = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType);
    const sx = n.x + Math.cos(yaw) * (roadHalf + 1.15);
    const sz = n.z - Math.sin(yaw) * (roadHalf + 1.15);
    if (mapData.isPointOnCarriageway(sx, sz, 0.5) || mapData.isPointInAnyBuilding(sx, sz, 0.6)) continue;
    if (watcherTargets.some((w) => Math.hypot(w.x - sx, w.z - sz) < 75)) continue;
    watcherTargets.push({ x: sx, z: sz, yaw: yaw + Math.PI * 0.5 });
  }

  watcherTargets.forEach((wt, idx) => {
    const wy = mapData.getElevation(wt.x, wt.z);
    const created =
      (eerieNpcsGltf ? cloneBlenderNpc(eerieNpcsGltf, idx) : null) ?? createProceduralWatcherFallback(idx % 3);
    created.group.position.set(wt.x, wy, wt.z);
    created.group.rotation.y = wt.yaw;
    scene.add(created.group);
    watchers.push({
      group: created.group,
      headPivot: created.headPivot,
      x: wt.x,
      y: wy,
      z: wt.z,
      baseYaw: wt.yaw,
      vanished: false,
      wasLookedAt: false,
      stareTimer: 0,
      respawnCooldown: 0,
    });
  });

  // 2. マンション・戸建て・学校の2F/3F窓辺から見下ろす人影（約55箇所）
  const windowWatchers: WindowWatcher[] = [];
  const winTex = textures.getWindowWatcherTexture();
  const winGeo = new THREE.PlaneGeometry(1.18, 1.48);

  for (let i = 0; i < mapData.raw.buildings.length && windowWatchers.length < 55; i += 19) {
    const b = mapData.raw.buildings[i];
    if (b.polygon.length < 3) continue;
    if (b.category !== 'apartments' && b.category !== 'low_apt' && b.category !== 'house' && b.category !== 'school') {
      continue;
    }
    const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
    const cz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
    if (!inSafeBounds(cx, cz, 28) || Math.hypot(cx - goal.x, cz - goal.z) < 32) continue;

    // 建物外周の最長辺に窓シルエットを配置
    let bestLen = 0;
    let bx = cx;
    let bz = cz;
    let nx = 0;
    let nz = 1;
    let yaw = 0;
    for (let e = 0; e < b.polygon.length; e++) {
      const [x1, z1] = b.polygon[e];
      const [x2, z2] = b.polygon[(e + 1) % b.polygon.length];
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len > bestLen) {
        bestLen = len;
        bx = x1 + (x2 - x1) * 0.55;
        bz = z1 + (z2 - z1) * 0.55;
        nx = (z2 - z1) / len;
        nz = -(x2 - x1) / len;
        yaw = Math.atan2(nx, nz);
      }
    }
    if (bestLen < 4.5) continue;

    const gy = mapData.getElevation(bx, bz);
    const wy = gy + Math.min(Math.max(3.6, b.height - 1.5), 7.8);
    const wx = bx + nx * 0.08;
    const wz = bz + nz * 0.08;

    const mat = new THREE.MeshBasicMaterial({
      map: winTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(winGeo, mat);
    mesh.position.set(wx, wy, wz);
    mesh.rotation.y = yaw;
    scene.add(mesh);

    windowWatchers.push({
      mesh,
      mat,
      x: wx,
      y: wy,
      z: wz,
      nx,
      nz,
      stareTimer: 0,
      gone: false,
      fade: 1,
      respawnCooldown: 0,
    });
  }

  // 3. 街角の不気味オブジェクト（途切れる足跡・壊れた黒い傘・不穏な張り紙）
  buildStreetHorrorProps(scene, mapData, navGraph, textures, inSafeBounds);

  let enabled = true;

  return {
    setEnabled(flag: boolean) {
      enabled = flag;
      for (const w of watchers) {
        w.group.visible = flag && !w.vanished;
      }
      for (const ww of windowWatchers) {
        ww.mesh.visible = flag && !ww.gone;
      }
    },
    update(dt, _elapsedSec, playerX, _playerY, playerZ, playerYaw, flashlightOn, onVanishCue) {
      if (!enabled) return;
      const fwdX = -Math.sin(playerYaw);
      const fwdZ = -Math.cos(playerYaw);
      const rightX = Math.cos(playerYaw);
      const rightZ = -Math.sin(playerYaw);

      // A) 公園＆路地の見つめる人物更新
      for (const w of watchers) {
        const dx = playerX - w.x;
        const dz = playerZ - w.z;
        const dist = Math.hypot(dx, dz);

        if (w.vanished) {
          w.respawnCooldown -= dt;
          if (w.respawnCooldown <= 0 && dist > 95) {
            w.vanished = false;
            w.wasLookedAt = false;
            w.stareTimer = 0;
            w.group.visible = true;
          }
          continue;
        }

        if (dist > 45) {
          w.wasLookedAt = false;
          w.stareTimer = 0;
          continue;
        }

        // 首だけゆっくりプレイヤーへ向けて凝視する
        const worldToPlayerYaw = Math.atan2(dx, dz);
        let relYaw = normAngle(worldToPlayerYaw - w.baseYaw);
        relYaw = Math.max(-1.45, Math.min(1.45, relYaw));
        w.headPivot.rotation.y = lerpAngle(w.headPivot.rotation.y, relYaw, Math.min(1, dt * 4.2));

        // プレイヤーからの視線方向
        const toWatcherX = (w.x - playerX) / (dist || 1);
        const toWatcherZ = (w.z - playerZ) / (dist || 1);
        const lookDot = toWatcherX * fwdX + toWatcherZ * fwdZ;

        if (dist < 26 && lookDot > 0.64) {
          w.wasLookedAt = true;
          w.stareTimer += dt * (flashlightOn ? 1.35 : 0.75);
        } else {
          w.stareTimer = Math.max(0, w.stareTimer - dt * 0.4);
        }

        // 消滅トリガー：至近5.2m / 直視2.6秒 / 一度見た後に視線を大きく外した瞬間
        const shouldVanish =
          dist < 5.2 || w.stareTimer > 2.6 || (w.wasLookedAt && dist < 21 && lookDot < 0.04);
        if (shouldVanish) {
          w.vanished = true;
          w.respawnCooldown = 55;
          w.group.visible = false;
          const pan = toWatcherX * rightX + toWatcherZ * rightZ;
          onVanishCue?.(pan);
        }
      }

      // B) 窓から覗く人影更新
      for (const ww of windowWatchers) {
        const dx = playerX - ww.x;
        const dz = playerZ - ww.z;
        const dist = Math.hypot(dx, dz);

        if (ww.gone) {
          if (ww.fade > 0) {
            ww.fade = Math.max(0, ww.fade - dt * 2.2);
            ww.mat.opacity = 0.92 * ww.fade;
            if (ww.fade <= 0.01) ww.mesh.visible = false;
          }
          ww.respawnCooldown -= dt;
          if (ww.respawnCooldown <= 0 && dist > 85) {
            ww.gone = false;
            ww.fade = 1;
            ww.stareTimer = 0;
            ww.mat.opacity = 0.92;
            ww.mesh.visible = true;
          }
          continue;
        }

        if (dist > 34) continue;
        // 建物の前面側にいるか
        if (dx * ww.nx + dz * ww.nz <= 0) continue;

        const toWinX = (ww.x - playerX) / (dist || 1);
        const toWinZ = (ww.z - playerZ) / (dist || 1);
        const lookDot = toWinX * fwdX + toWinZ * fwdZ;
        if (dist < 27 && lookDot > 0.7) {
          ww.stareTimer += dt * (flashlightOn ? 1.5 : 0.7);
        }
        if (dist < 9.5 || ww.stareTimer > 1.15) {
          ww.gone = true;
          ww.respawnCooldown = 60;
          const pan = toWinX * rightX + toWinZ * rightZ;
          onVanishCue?.(pan);
        }
      }
    },
  };
}

function buildStreetHorrorProps(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  textures: TextureFactory,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean
): void {
  const goal = mapData.getGoalPosition();

  // 1. 雪道で急に途切れる不気味な足跡列（16箇所）
  const footTex = textures.getSnowFootprintTexture();
  const footMat = new THREE.MeshBasicMaterial({
    map: footTex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const footGeo = new THREE.PlaneGeometry(0.42, 1.35);
  let footTrials = 0;
  for (let i = 25; i < navGraph.nodes.length && footTrials < 16; i += 137) {
    const n = navGraph.nodes[i];
    if (n.roadType !== 'residential' || !inSafeBounds(n.x, n.z, 26)) continue;
    if (Math.hypot(n.x - goal.x, n.z - goal.z) < 35) continue;
    const nb = n.neighbors.length > 0 ? navGraph.nodes[n.neighbors[0]] : null;
    const yaw = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);

    for (let s = 0; s < 4; s++) {
      const fx = n.x + dirX * (s * 1.45);
      const fz = n.z + dirZ * (s * 1.45);
      const fy = mapData.getElevation(fx, fz) + 0.05;
      const decal = new THREE.Mesh(footGeo, footMat);
      decal.position.set(fx, fy, fz);
      decal.rotation.x = -Math.PI / 2;
      decal.rotation.z = yaw;
      scene.add(decal);
    }
    footTrials++;
  }

  // 2. 雪に突き刺さった壊れた黒い傘（18本・路肩のみ）
  const umbClothMat = new THREE.MeshStandardMaterial({ color: 0x0b0d12, roughness: 0.85, side: THREE.DoubleSide });
  const umbPoleMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, metalness: 0.6, roughness: 0.4 });
  let umbCount = 0;
  for (let i = 41; i < navGraph.nodes.length && umbCount < 18; i += 149) {
    const n = navGraph.nodes[i];
    if (!inSafeBounds(n.x, n.z, 26)) continue;
    const sidePad = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType) + 0.9;
    const ux = n.x + (umbCount % 2 === 0 ? 1 : -1) * sidePad;
    const uz = n.z + 1.0;
    if (mapData.isPointOnCarriageway(ux, uz, 0.4) || mapData.isPointInAnyBuilding(ux, uz, 0.5)) continue;
    const uy = mapData.getElevation(ux, uz);
    const ug = new THREE.Group();
    ug.position.set(ux, uy + 0.08, uz);
    ug.rotation.set(0.55, umbCount * 1.1, 0.35);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.9, 6), umbPoleMat);
    shaft.position.y = 0.45;
    const canopy = new THREE.Mesh(new THREE.ConeGeometry(0.48, 0.28, 7, 1, true), umbClothMat);
    canopy.position.y = 0.72;
    canopy.rotation.x = Math.PI;
    ug.add(shaft, canopy);
    scene.add(ug);
    umbCount++;
  }

  // 3. 不穏な張り紙（「見ないで」「夜中に出歩くな」等・24箇所）
  const postMatCache = [0, 1, 2, 3].map(
    (v) =>
      new THREE.MeshStandardMaterial({
        map: textures.getEeriePosterTexture(v),
        roughness: 0.82,
      })
  );
  const posterGeo = new THREE.BoxGeometry(0.32, 0.46, 0.03);
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x3b3530, roughness: 0.88 });
  let posterCount = 0;
  for (let i = 55; i < navGraph.nodes.length && posterCount < 24; i += 121) {
    const n = navGraph.nodes[i];
    if (!inSafeBounds(n.x, n.z, 28)) continue;
    const px = n.x - 3.0;
    const pz = n.z - 2.4;
    const py = mapData.getElevation(px, pz);
    const pg = new THREE.Group();
    pg.position.set(px, py, pz);
    pg.rotation.y = (posterCount % 4) * (Math.PI * 0.5);

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.2, 6), woodMat);
    post.position.y = 1.1;
    const paper = new THREE.Mesh(posterGeo, postMatCache[posterCount % 4]);
    paper.position.set(0, 1.48, 0.07);
    paper.rotation.z = (posterCount % 2 === 0 ? 1 : -1) * 0.08;
    pg.add(post, paper);
    scene.add(pg);
    posterCount++;
  }
}

function normAngle(a: number): number {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v < -Math.PI) v += Math.PI * 2;
  return v;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + normAngle(b - a) * t;
}
