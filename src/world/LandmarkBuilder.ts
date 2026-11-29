import * as THREE from 'three';
import type { NavGraph } from '../ai/NavGraph';
import type { CollisionSystem } from '../physics/CollisionSystem';
import type { MapData } from './MapData';
import type { TextureFactory } from './TextureFactory';

export interface LandmarkController {
  updateSwings(
    elapsedSec: number,
    dt: number,
    playerX: number,
    playerZ: number,
    playerYaw: number,
    onCreak?: (vol: number, pan: number) => void
  ): void;
}

interface SwingState {
  pivot: THREE.Group;
  x: number;
  z: number;
  phase: number;
  freq: number;
  amp: number;
  creakCooldown: number;
}

/**
 * 澄川の実在する学校（校舎大時計・校門・フェンス・遊具/グラウンド）、
 * 公園（22箇所すべて：遊具・フェンス・札幌市公園看板・街灯・深夜に勝手に揺れるブランコ）、
 * 有名店舗（ENEOSキャノピー・セコマ/セブン等ポールサイン・純連暖簾/提灯・郵便局ポスト・図書館・病院）を専用3D再現する。
 */
export function buildLandmarks(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  collision: CollisionSystem,
  textures: TextureFactory
): LandmarkController {
  const swings: SwingState[] = [];
  buildSchools(scene, mapData, navGraph, textures);
  buildParks(scene, mapData, navGraph, textures, swings);
  buildRealShopsAndFacilities(scene, mapData, navGraph, collision, textures);
  buildRiverBridges(scene, mapData);

  return {
    updateSwings(elapsedSec, dt, playerX, playerZ, playerYaw, onCreak) {
      const rightX = Math.cos(playerYaw);
      const rightZ = -Math.sin(playerYaw);
      for (const s of swings) {
        const angle = Math.sin(elapsedSec * s.freq + s.phase) * s.amp;
        s.pivot.rotation.x = angle;

        s.creakCooldown = Math.max(0, s.creakCooldown - dt);
        if (onCreak && s.creakCooldown <= 0 && Math.abs(angle) > s.amp * 0.92) {
          const dx = s.x - playerX;
          const dz = s.z - playerZ;
          const d = Math.hypot(dx, dz);
          if (d < 26) {
            s.creakCooldown = 2.4 + Math.random() * 1.4;
            const vol = Math.max(0, 1 - d / 26);
            const pan = (dx * rightX + dz * rightZ) / (d || 1);
            onCreak(vol, pan);
          }
        }
      }
    },
  };
}

function findNearestNavPoint(navGraph: NavGraph, x: number, z: number): { x: number; z: number } {
  const id = navGraph.findNearestNode(x, z);
  const n = navGraph.nodes[id];
  return n ? { x: n.x, z: n.z } : { x, z };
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

function buildSchools(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  textures: TextureFactory
): void {
  const fencePostMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6, metalness: 0.4 });
  const fenceMeshMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    transparent: true,
    opacity: 0.52,
    roughness: 0.7,
    side: THREE.DoubleSide,
  });
  const gatePillarMat = new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.85 });
  const whiteMetalMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45 });
  const clockTex = textures.getSchoolClockTexture();
  const clockMat = new THREE.MeshStandardMaterial({
    map: clockTex,
    emissiveMap: clockTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.75,
  });

  // 各学校建物の外壁上部に丸い大時計を取り付け
  for (const b of mapData.raw.buildings) {
    if (b.category !== 'school' || b.polygon.length < 3) continue;
    let bestLen = 0;
    let ax = 0;
    let az = 0;
    let bx = 0;
    let bz = 0;
    let maxGround = -Infinity;
    for (let i = 0; i < b.polygon.length; i++) {
      const [x1, z1] = b.polygon[i];
      const [x2, z2] = b.polygon[(i + 1) % b.polygon.length];
      const gy = mapData.getElevation(x1, z1);
      if (gy > maxGround) maxGround = gy;
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len > bestLen) {
        bestLen = len;
        ax = x1;
        az = z1;
        bx = x2;
        bz = z2;
      }
    }
    if (bestLen < 12) continue;
    const mx = (ax + bx) * 0.5;
    const mz = (az + bz) * 0.5;
    const yaw = Math.atan2(bx - ax, bz - az);
    const nx = (bz - az) / bestLen;
    const nz = -(bx - ax) / bestLen;
    const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.16, 20), clockMat);
    clock.rotation.z = Math.PI / 2;
    clock.rotation.y = yaw;
    clock.position.set(mx + nx * 0.25, maxGround + b.height - 1.5, mz + nz * 0.25);
    scene.add(clock);
  }

  for (const sc of mapData.raw.schools ?? []) {
    if (sc.polygon.length < 3) continue;
    const roadPt = findNearestNavPoint(navGraph, sc.cx, sc.cz);

    // 道路に最も近い境界辺を校門位置とする
    let gateEdgeIdx = 0;
    let gateEdgeDist = Infinity;
    for (let i = 0; i < sc.polygon.length; i++) {
      const [ax, az] = sc.polygon[i];
      const [bx, bz] = sc.polygon[(i + 1) % sc.polygon.length];
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const d = Math.hypot(mx - roadPt.x, mz - roadPt.z);
      if (d < gateEdgeDist) {
        gateEdgeDist = d;
        gateEdgeIdx = i;
      }
    }

    // 外周金網フェンス & 正門（校門柱＋校名プレート＋門灯）
    for (let i = 0; i < sc.polygon.length; i++) {
      const [ax, az] = sc.polygon[i];
      const [bx, bz] = sc.polygon[(i + 1) % sc.polygon.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 2) continue;
      const yaw = Math.atan2(bx - ax, bz - az);
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const gy = mapData.getElevation(mx, mz);

      if (i === gateEdgeIdx) {
        // 校門柱（左右 5m 間隔）
        const dirX = (bx - ax) / len;
        const dirZ = (bz - az) / len;
        const plateTex = textures.getSchoolGatePlateTexture(sc.name);
        const plateMat = new THREE.MeshStandardMaterial({
          map: plateTex,
          emissiveMap: plateTex,
          emissive: new THREE.Color(0xffffff),
          emissiveIntensity: 0.45,
        });
        const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe6b3 });

        for (const side of [-1, 1]) {
          const px = mx + dirX * side * 2.8;
          const pz = mz + dirZ * side * 2.8;
          const pgy = mapData.getElevation(px, pz);
          const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.65, 2.2, 0.65), gatePillarMat);
          pillar.position.set(px, pgy + 1.1, pz);
          const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), lampMat);
          lamp.position.set(px, pgy + 2.35, pz);
          scene.add(pillar, lamp);

          if (side === 1) {
            const plate = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.35, 0.08), plateMat);
            plate.position.set(px, pgy + 1.25, pz + 0.36);
            plate.rotation.y = yaw + Math.PI / 2;
            scene.add(plate);
          }
        }
        continue;
      }

      const fence = new THREE.Mesh(new THREE.PlaneGeometry(len, 2.1), fenceMeshMat);
      fence.position.set(mx, gy + 1.05, mz);
      fence.rotation.y = yaw + Math.PI / 2;
      scene.add(fence);

      const postCount = Math.max(1, Math.floor(len / 8));
      for (let p = 0; p <= postCount; p++) {
        const t = p / postCount;
        const px = ax + (bx - ax) * t;
        const pz = az + (bz - az) * t;
        const pgy = mapData.getElevation(px, pz);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.2, 6), fencePostMat);
        post.position.set(px, pgy + 1.1, pz);
        scene.add(post);
      }
    }

    // 校庭グラウンド設備（空きスペースにバックネット・サッカーゴール・朝礼台・照明塔を配置）
    const groundSpot = findFreePointInPolygon(sc.polygon, sc.cx, sc.cz, mapData);
    if (groundSpot) {
      const gx = groundSpot.x;
      const gz = groundSpot.z;
      const gy = mapData.getElevation(gx, gz);

      // 野球バックネット（3面フレーム）
      const backstop = new THREE.Group();
      backstop.position.set(gx - 10, gy, gz - 10);
      for (const [ox, oz, rot] of [
        [0, 0, 0],
        [-3.2, 1.8, Math.PI / 4],
        [3.2, 1.8, -Math.PI / 4],
      ] as [number, number, number][]) {
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.4), fenceMeshMat);
        panel.position.set(ox, 2.2, oz);
        panel.rotation.y = rot;
        backstop.add(panel);
      }
      scene.add(backstop);

      // サッカーゴール
      const goalGroup = new THREE.Group();
      goalGroup.position.set(gx + 10, gy, gz + 8);
      const postL = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 8), whiteMetalMat);
      postL.position.set(-2.5, 1.2, 0);
      const postR = postL.clone();
      postR.position.x = 2.5;
      const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 5.1, 8), whiteMetalMat);
      crossbar.rotation.z = Math.PI / 2;
      crossbar.position.set(0, 2.4, 0);
      const net = new THREE.Mesh(new THREE.BoxGeometry(5.0, 2.3, 1.4), fenceMeshMat);
      net.position.set(0, 1.15, -0.75);
      goalGroup.add(postL, postR, crossbar, net);
      scene.add(goalGroup);

      // 白い朝礼台＋グラウンド照明灯
      const podium = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.85, 1.4), whiteMetalMat);
      podium.position.set(gx, gy + 0.42, gz);
      const floodPole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 11.5, 8), fencePostMat);
      floodPole.position.set(gx + 14, gy + 5.75, gz - 12);
      const floodHead = new THREE.Mesh(
        new THREE.BoxGeometry(1.6, 0.5, 0.35),
        new THREE.MeshBasicMaterial({ color: 0xeaf4ff })
      );
      floodHead.position.set(gx + 14, gy + 11.6, gz - 12);
      scene.add(podium, floodPole, floodHead);
    }
  }
}

function findFreePointInPolygon(
  poly: [number, number][],
  cx: number,
  cz: number,
  mapData: MapData
): { x: number; z: number } | null {
  const offsets: [number, number][] = [
    [0, 0],
    [18, 18],
    [-18, 18],
    [18, -18],
    [-18, -18],
    [0, 24],
    [24, 0],
  ];
  for (const [ox, oz] of offsets) {
    const tx = cx + ox;
    const tz = cz + oz;
    if (!pointInPolygon(tx, tz, poly)) continue;
    let blocked = false;
    for (const b of mapData.raw.buildings) {
      if (b.polygon.length < 3) continue;
      const bcx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const bcz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      if (Math.hypot(bcx - tx, bcz - tz) < 15) {
        blocked = true;
        break;
      }
    }
    if (!blocked) return { x: tx, z: tz };
  }
  return { x: cx, z: cz };
}

function buildParks(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  textures: TextureFactory,
  swingsOut: SwingState[]
): void {
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b4730, roughness: 0.85 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0xdbe2ea, roughness: 0.45, metalness: 0.35 });
  const redPaintMat = new THREE.MeshStandardMaterial({ color: 0xc92e2e, roughness: 0.4 });
  const bluePaintMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.4 });
  const yellowPaintMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.45 });
  const fenceMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.65 });
  const globeMat = new THREE.MeshBasicMaterial({ color: 0xffe4b3 });
  const haloMat = new THREE.SpriteMaterial({
    map: textures.getHaloTexture(),
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  for (let idx = 0; idx < mapData.raw.parks.length; idx++) {
    const park = mapData.raw.parks[idx];
    if (park.polygon.length < 3) continue;
    const cx = park.polygon.reduce((s, p) => s + p[0], 0) / park.polygon.length;
    const cz = park.polygon.reduce((s, p) => s + p[1], 0) / park.polygon.length;
    if (cx < minX + 18 || cx > maxX - 18 || cz < minZ + 18 || cz > maxZ - 18) continue;

    const cy = mapData.getElevation(cx, cz);
    const roadPt = findNearestNavPoint(navGraph, cx, cz);

    // 公園ポリゴン外周に低い公園柵（入口1辺は開放）
    let entryIdx = 0;
    let entryDist = Infinity;
    for (let i = 0; i < park.polygon.length; i++) {
      const [ax, az] = park.polygon[i];
      const [bx, bz] = park.polygon[(i + 1) % park.polygon.length];
      const d = Math.hypot((ax + bx) * 0.5 - roadPt.x, (az + bz) * 0.5 - roadPt.z);
      if (d < entryDist) {
        entryDist = d;
        entryIdx = i;
      }
    }

    for (let i = 0; i < park.polygon.length; i++) {
      const [ax, az] = park.polygon[i];
      const [bx, bz] = park.polygon[(i + 1) % park.polygon.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 3) continue;
      if (i === entryIdx) {
        // 入口に札幌市公式風「〇〇公園」案内看板
        const mx = (ax + bx) * 0.5;
        const mz = (az + bz) * 0.5;
        const my = mapData.getElevation(mx, mz);
        const yaw = Math.atan2(roadPt.x - mx, roadPt.z - mz);
        const signTex = textures.getParkSignTexture(park.name || '澄川公園');
        const signGroup = new THREE.Group();
        signGroup.position.set(mx, my, mz);
        signGroup.rotation.y = yaw;
        const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 1.8, 6), woodMat);
        p1.position.set(-0.7, 0.9, 0);
        const p2 = p1.clone();
        p2.position.x = 0.7;
        const board = new THREE.Mesh(
          new THREE.BoxGeometry(1.75, 0.75, 0.1),
          new THREE.MeshStandardMaterial({
            map: signTex,
            emissiveMap: signTex,
            emissive: new THREE.Color(0xffffff),
            emissiveIntensity: 0.75,
          })
        );
        board.position.set(0, 1.5, 0);
        signGroup.add(p1, p2, board);
        scene.add(signGroup);
        continue;
      }

      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      const my = mapData.getElevation(mx, mz);
      const yaw = Math.atan2(bx - ax, bz - az);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, len), fenceMat);
      rail.position.set(mx, my + 0.78, mz);
      rail.rotation.y = yaw;
      scene.add(rail);
    }

    // 公園内遊具セット（ブランコ・すべり台・ジャングルジム・鉄棒・ベンチ・公園球体灯）
    const parkProps = new THREE.Group();
    parkProps.position.set(cx, cy, cz);

    // 1) 2連ブランコ
    const swing = new THREE.Group();
    swing.position.set(-4.2, 0, -2.5);
    const topBar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.2, 8), steelMat);
    topBar.rotation.z = Math.PI / 2;
    topBar.position.y = 2.4;
    swing.add(topBar);
    for (const sx of [-1.5, 1.5]) {
      for (const sz of [-0.7, 0.7]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 2.6, 6), steelMat);
        leg.position.set(sx, 1.2, sz);
        leg.rotation.x = sz > 0 ? -0.28 : 0.28;
        swing.add(leg);
      }
    }
    for (const [sIdx, seatX] of [-0.55, 0.55].entries()) {
      const pivot = new THREE.Group();
      pivot.position.set(seatX, 2.4, 0);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 0.22), redPaintMat);
      seat.position.set(0, -1.8, 0);
      const chainL = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.8, 4), steelMat);
      chainL.position.set(-0.16, -0.9, 0);
      const chainR = chainL.clone();
      chainR.position.x = 0.16;
      pivot.add(seat, chainL, chainR);
      swing.add(pivot);

      swingsOut.push({
        pivot,
        x: cx - 4.2 + seatX,
        z: cz - 2.5,
        phase: idx * 1.1 + sIdx * 0.85,
        freq: sIdx === 0 ? 1.45 : 1.18,
        amp: sIdx === 0 ? 0.24 : 0.14,
        creakCooldown: 1.0,
      });
    }
    parkProps.add(swing);

    // 2) すべり台
    const slide = new THREE.Group();
    slide.position.set(3.8, 0, -2.0);
    const plat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.1, 0.9), yellowPaintMat);
    plat.position.set(0, 1.65, 0);
    const ladder = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.85, 0.12), bluePaintMat);
    ladder.position.set(0, 0.85, -0.75);
    ladder.rotation.x = 0.35;
    const chute = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.08, 2.7), redPaintMat);
    chute.position.set(0, 0.9, 1.35);
    chute.rotation.x = 0.55;
    slide.add(plat, ladder, chute);
    parkProps.add(slide);

    // 3) ジャングルジム（キューブフレーム）
    const jg = new THREE.Group();
    jg.position.set(-2.5, 0, 3.8);
    for (let gx = -1; gx <= 1; gx++) {
      for (let gz = -1; gz <= 1; gz++) {
        const vBar = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.2, 6), yellowPaintMat);
        vBar.position.set(gx * 0.9, 1.1, gz * 0.9);
        jg.add(vBar);
      }
    }
    for (let gy = 1; gy <= 3; gy++) {
      const ring = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.05, 1.85), bluePaintMat);
      ring.position.y = gy * 0.72;
      jg.add(ring);
    }
    parkProps.add(jg);

    // 4) 鉄棒（3連）
    const bars = new THREE.Group();
    bars.position.set(4.0, 0, 3.5);
    const barHeights = [1.0, 1.35, 1.7];
    for (let b = 0; b < 4; b++) {
      const h = b < 3 ? barHeights[b] : barHeights[2];
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, h + 0.1, 6), steelMat);
      post.position.set((b - 1.5) * 1.1, h * 0.5, 0);
      bars.add(post);
      if (b < 3) {
        const hBar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.1, 6), steelMat);
        hBar.rotation.z = Math.PI / 2;
        hBar.position.set((b - 1.0) * 1.1, barHeights[b], 0);
        bars.add(hBar);
      }
    }
    parkProps.add(bars);

    // 5) 公園ベンチ × 2 ＋ 球体グローブ公園灯
    for (const bx of [-1.8, 1.8]) {
      const bench = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.45, 0.55), woodMat);
      bench.position.set(bx, 0.25, 0.5);
      parkProps.add(bench);
    }
    const lampPole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.8, 8), fenceMat);
    lampPole.position.set(0, 1.9, -4.5);
    const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), globeMat);
    globe.position.set(0, 3.9, -4.5);
    const halo = new THREE.Sprite(haloMat);
    halo.position.set(0, 3.9, -4.5);
    halo.scale.set(3.4, 3.4, 1);
    parkProps.add(lampPole, globe, halo);

    scene.add(parkProps);
  }
}

function buildRealShopsAndFacilities(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  collision: CollisionSystem,
  textures: TextureFactory
): void {
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45, metalness: 0.4 });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x262d38, roughness: 0.65 });
  const eneosOrangeMat = new THREE.MeshStandardMaterial({
    color: 0xf36b1c,
    emissive: new THREE.Color(0xf36b1c),
    emissiveIntensity: 0.45,
    roughness: 0.35,
  });
  const redPostMat = new THREE.MeshStandardMaterial({ color: 0xd92626, roughness: 0.35, metalness: 0.2 });
  const blueBoxMat = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.4 });

  const placedPoles = new Set<string>();

  for (const b of mapData.raw.buildings) {
    if (b.polygon.length < 3) continue;
    const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
    const cz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
    const cy = mapData.getElevation(cx, cz);
    const roadPt = findNearestNavPoint(navGraph, cx, cz);
    const toRoadYaw = Math.atan2(roadPt.x - cx, roadPt.z - cz);
    const dirX = Math.sin(toRoadYaw);
    const dirZ = Math.cos(toRoadYaw);

    // 1) ENEOS ガソリンスタンド専用オープンキャノピー＋給油機＋電光価格ボード
    if (b.category === 'gas_station') {
      const gs = new THREE.Group();
      gs.position.set(cx, cy, cz);
      gs.rotation.y = toRoadYaw;

      const canopyRoof = new THREE.Mesh(
        new THREE.BoxGeometry(11.0, 0.9, 7.5),
        new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4 })
      );
      canopyRoof.position.y = 5.2;
      const orangeBand = new THREE.Mesh(new THREE.BoxGeometry(11.15, 0.45, 7.65), eneosOrangeMat);
      orangeBand.position.y = 5.25;
      const ceilingGlow = new THREE.Mesh(
        new THREE.PlaneGeometry(9.6, 6.2),
        new THREE.MeshBasicMaterial({ color: 0xf0f7ff, side: THREE.DoubleSide })
      );
      ceilingGlow.rotation.x = Math.PI / 2;
      ceilingGlow.position.y = 4.72;
      gs.add(canopyRoof, orangeBand, ceilingGlow);

      for (const px of [-4.2, 4.2]) {
        for (const pz of [-2.4, 2.4]) {
          const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.45, 4.8, 0.45), poleMat);
          pillar.position.set(px, 2.4, pz);
          gs.add(pillar);
        }
      }

      // 給油アイランド＆計量機 × 4
      for (const ix of [-2.5, 2.5]) {
        const island = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 4.4), darkMetalMat);
        island.position.set(ix, 0.11, 0);
        gs.add(island);
        for (const iz of [-1.2, 1.2]) {
          const pump = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.65, 0.55), eneosOrangeMat);
          pump.position.set(ix, 1.0, iz);
          gs.add(pump);
        }
      }

      // 事務所棟（後方）
      const office = new THREE.Mesh(
        new THREE.BoxGeometry(7.2, 3.2, 3.5),
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          emissive: new THREE.Color(0x3a4a5e),
          emissiveIntensity: 0.45,
        })
      );
      office.position.set(0, 1.6, -6.2);
      gs.add(office);

      // 道路際 ENEOS 電光価格ポールサイン
      const priceTex = textures.getEneosPriceSignTexture();
      const priceMat = new THREE.MeshStandardMaterial({
        map: priceTex,
        emissiveMap: priceTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 1.0,
      });
      const signPole = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 6.2, 8), poleMat);
      signPole.position.set(4.8, 3.1, 5.2);
      const priceBoard = new THREE.Mesh(new THREE.BoxGeometry(1.65, 2.5, 0.28), priceMat);
      priceBoard.position.set(4.8, 5.4, 5.2);
      gs.add(signPole, priceBoard);

      const gsLight = new THREE.PointLight(0xeef6ff, 48, 32, 1.4);
      gsLight.position.set(0, 4.4, 0);
      gs.add(gsLight);

      scene.add(gs);
      collision.addBoxCollider({
        minX: cx - 3.6,
        maxX: cx + 3.6,
        minZ: cz - 7.5,
        maxZ: cz - 4.0,
      });
      continue;
    }

    const brand = b.brand || '';
    if (!brand) continue;

    // 店舗正面（道路寄り）の位置を計算
    const frontX = cx + dirX * 5.5;
    const frontZ = cz + dirZ * 5.5;
    const fy = mapData.getElevation(frontX, frontZ);

    // 2) 自立電照ポールサイン（コンビニ・スーパー・ドラッグ・銀行・郵便局）
    const poleKey = `${brand}:${Math.round(cx / 30)}:${Math.round(cz / 30)}`;
    if (!placedPoles.has(poleKey)) {
      placedPoles.add(poleKey);
      const px = cx + dirX * 8.2 + Math.cos(toRoadYaw) * 3.0;
      const pz = cz + dirZ * 8.2 - Math.sin(toRoadYaw) * 3.0;
      const py = mapData.getElevation(px, pz);
      const isSuper = /マックスバリュ|東光|コープ|ツルハ/.test(brand);
      const poleH = isSuper ? 7.8 : 5.8;

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, poleH, 8), poleMat);
      pole.position.set(px, py + poleH * 0.5, pz);
      const fasciaTex = textures.getShopFasciaTexture(brand);
      const headMat = new THREE.MeshStandardMaterial({
        map: fasciaTex,
        emissiveMap: fasciaTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 1.05,
        roughness: 0.25,
      });
      const head = new THREE.Mesh(
        new THREE.BoxGeometry(isSuper ? 3.8 : 2.9, isSuper ? 1.4 : 1.05, 0.34),
        headMat
      );
      head.position.set(px, py + poleH - 0.3, pz);
      head.rotation.y = toRoadYaw;
      scene.add(pole, head);
    }

    // 3) コンビニ・スーパー店頭ののぼり旗
    if (/セイコー|セブン|ファミマ|ローソン|マックスバリュ|東光|コープ|ツルハ/.test(brand)) {
      const flagColor = /セイコー/.test(brand)
        ? 0xf97316
        : /セブン/.test(brand)
          ? 0xdc2626
          : /マックスバリュ/.test(brand)
            ? 0xc026d3
            : /コープ|ファミマ/.test(brand)
              ? 0x16a34a
              : 0x2563eb;
      const flagMat = new THREE.MeshStandardMaterial({
        color: flagColor,
        emissive: new THREE.Color(flagColor),
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide,
      });
      for (const offset of [-1.6, 1.6]) {
        const fx = frontX + Math.cos(toRoadYaw) * offset;
        const fz = frontZ - Math.sin(toRoadYaw) * offset;
        const nPole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.6, 6), poleMat);
        nPole.position.set(fx, fy + 1.3, fz);
        const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 1.55), flagMat);
        cloth.position.set(fx, fy + 1.7, fz);
        cloth.rotation.y = toRoadYaw + 0.35;
        scene.add(nPole, cloth);
      }
    }

    // 4) さっぽろ純連：赤い暖簾＆暖かい白提灯
    if (/純連/.test(brand)) {
      const norenTex = textures.getJunrenNorenTexture();
      const noren = new THREE.Mesh(
        new THREE.PlaneGeometry(3.2, 1.25),
        new THREE.MeshStandardMaterial({
          map: norenTex,
          emissiveMap: norenTex,
          emissive: new THREE.Color(0xffffff),
          emissiveIntensity: 0.75,
          side: THREE.DoubleSide,
        })
      );
      noren.position.set(frontX, fy + 2.2, frontZ);
      noren.rotation.y = toRoadYaw;
      scene.add(noren);

      const lanternMat = new THREE.MeshBasicMaterial({ color: 0xffebc2 });
      for (const side of [-2.0, 2.0]) {
        const lx = frontX + Math.cos(toRoadYaw) * side;
        const lz = frontZ - Math.sin(toRoadYaw) * side;
        const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), lanternMat);
        lantern.scale.set(0.85, 1.35, 0.85);
        lantern.position.set(lx, fy + 2.5, lz);
        scene.add(lantern);
      }
    }

    // 5) 郵便局：赤い郵便ポスト
    if (/郵便局/.test(brand)) {
      const postBox = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.25, 0.55), redPostMat);
      postBox.position.set(frontX, fy + 0.62, frontZ);
      const postHead = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.15, 12), redPostMat);
      postHead.position.set(frontX, fy + 1.28, frontZ);
      scene.add(postBox, postHead);
    }

    // 6) 澄川図書館：青い図書返却ポスト
    if (/図書館/.test(brand)) {
      const retBox = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.15, 0.65), blueBoxMat);
      retBox.position.set(frontX, fy + 0.58, frontZ);
      scene.add(retBox);
    }

    // 7) 林下病院：光る赤十字マーク
    if (/病院/.test(brand)) {
      const crossMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
      const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.8, 0.25), crossMat);
      vBar.position.set(frontX, fy + 6.5, frontZ);
      vBar.rotation.y = toRoadYaw;
      const hBar = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.45, 0.25), crossMat);
      hBar.position.set(frontX, fy + 6.5, frontZ);
      hBar.rotation.y = toRoadYaw;
      scene.add(vBar, hBar);
    }
  }
}

function buildRiverBridges(scene: THREE.Scene, mapData: MapData): void {
  const railMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.55, metalness: 0.35 });
  const postMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.8 });
  const placed = new Set<string>();

  for (const road of mapData.raw.roads) {
    if (road.type === 'footway') continue;
    for (let i = 0; i < road.points.length - 1; i++) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;

      for (const w of mapData.raw.waterways) {
        for (let j = 0; j < w.points.length - 1; j++) {
          const [wx1, wz1] = w.points[j];
          const [wx2, wz2] = w.points[j + 1];
          const wmx = (wx1 + wx2) * 0.5;
          const wmz = (wz1 + wz2) * 0.5;
          if (Math.hypot(mx - wmx, mz - wmz) > 16) continue;

          const key = `${Math.round(mx / 24)},${Math.round(mz / 24)}`;
          if (placed.has(key)) continue;
          placed.add(key);

          const my = mapData.getElevation(mx, mz);
          const yaw = Math.atan2(bx - ax, bz - az);
          const nx = Math.cos(yaw);
          const nz = -Math.sin(yaw);
          const halfW = road.width * 0.5 + 0.4;

          for (const side of [-1, 1]) {
            const rx = mx + nx * halfW * side;
            const rz = mz + nz * halfW * side;
            const rail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.95, 11.5), railMat);
            rail.position.set(rx, my + 0.5, rz);
            rail.rotation.y = yaw;
            const post = new THREE.Mesh(new THREE.BoxGeometry(0.36, 1.2, 0.36), postMat);
            post.position.set(rx, my + 0.6, rz);
            scene.add(rail, post);
          }
        }
      }
    }
  }
}
