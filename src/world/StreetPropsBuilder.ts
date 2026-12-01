import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { NavGraph } from '../ai/NavGraph';
import type { HidingSpotData, HidingSpotKind } from '../types/map';
import type { MapData } from './MapData';
import type { TextureFactory } from './TextureFactory';

export interface StreetPropsController {
  hidingSpots: HidingSpotData[];
  setMaxDynamicLights(maxLights: number): void;
  updateLights(playerX: number, playerY: number, playerZ: number): void;
  updateAnimatedProps(elapsedSec: number): void;
  getNearestCrossingSignal(playerX: number, playerZ: number): { x: number; z: number } | null;
}

interface StreetLightPos {
  x: number;
  y: number;
  z: number;
  isMain: boolean;
  faulty: boolean;
  seed: number;
  instIdx: number;
}

export function buildStreetProps(
  scene: THREE.Scene,
  mapData: MapData,
  navGraph: NavGraph,
  textures: TextureFactory,
  trafficSignalGltf?: GLTF | null
): StreetPropsController {
  const goal = mapData.getGoalPosition();
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const inSafeBounds = (x: number, z: number, pad = 22) =>
    x >= minX + pad && x <= maxX - pad && z >= minZ + pad && z <= maxZ - pad;

  const streetLights: StreetLightPos[] = [];
  const hidingSpots: HidingSpotData[] = [];

  // 1. 街灯（ポール＋アーム＋発光ヘッド＋ソフトハロー＋8基の動的PointLightプール）
  const lightPositions: { x: number; y: number; z: number; yaw: number; isMain: boolean }[] = [];
  const placedLightCells = new Set<string>();

  for (const road of mapData.raw.roads) {
    if (road.type === 'footway') continue;
    const isMain = road.type === 'primary' || road.type === 'secondary';
    const spacing = isMain ? 34 : 44;

    for (let i = 0; i < road.points.length - 1; i++) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 8) continue;
      const steps = Math.max(1, Math.floor(segLen / spacing));
      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = -(bz - az) / segLen;
      const nz = (bx - ax) / segLen;

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const side = (i + s) % 2 === 0 ? 1 : -1;
        const lightOffset = road.width * 0.5 + (isMain ? 1.85 : 0.75);
        const px = ax + (bx - ax) * t + nx * lightOffset * side;
        const pz = az + (bz - az) * t + nz * lightOffset * side;
        if (!inSafeBounds(px, pz, 24)) continue;
        if (mapData.isPointOnCarriageway(px, pz, 0.25) || mapData.isPointInAnyBuilding(px, pz, 0.25)) continue;

        const cellKey = `${Math.round(px / 28)},${Math.round(pz / 28)}`;
        if (placedLightCells.has(cellKey)) continue;
        placedLightCells.add(cellKey);

        const py = mapData.getElevation(px, pz);
        const instIdx = lightPositions.length;
        const faulty = instIdx % 8 === 3;
        lightPositions.push({ x: px, y: py, z: pz, yaw, isMain });
        streetLights.push({ x: px, y: py + 5.65, z: pz, isMain, faulty, seed: instIdx * 1.73, instIdx });
        if (lightPositions.length >= 380) break;
      }
      if (lightPositions.length >= 380) break;
    }
    if (lightPositions.length >= 380) break;
  }

  let lampInst: THREE.InstancedMesh | null = null;
  let haloInst: THREE.InstancedMesh | null = null;
  const faultyLights = streetLights.filter((sl) => sl.faulty);

  if (lightPositions.length > 0) {
    const poleGeo = new THREE.CylinderGeometry(0.075, 0.11, 5.9, 6);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x353d49, roughness: 0.65, metalness: 0.4 });
    const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, lightPositions.length);

    const lampGeo = new THREE.BoxGeometry(0.75, 0.16, 0.36);
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe8bf });
    lampInst = new THREE.InstancedMesh(lampGeo, lampMat, lightPositions.length);

    const haloGeo = new THREE.PlaneGeometry(3.8, 3.8);
    const haloMat = new THREE.MeshBasicMaterial({
      map: textures.getHaloTexture(),
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    haloInst = new THREE.InstancedMesh(haloGeo, haloMat, lightPositions.length);

    const dummy = new THREE.Object3D();
    const whiteCol = new THREE.Color(0xffffff);
    lightPositions.forEach((lp, idx) => {
      dummy.position.set(lp.x, lp.y + 2.95, lp.z);
      dummy.rotation.set(0, lp.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(lp.x, lp.y + 5.8, lp.z);
      dummy.updateMatrix();
      lampInst!.setMatrixAt(idx, dummy.matrix);
      lampInst!.setColorAt(idx, whiteCol);

      dummy.position.set(lp.x, lp.y + 5.75, lp.z);
      dummy.rotation.set(0, lp.yaw, 0);
      dummy.updateMatrix();
      haloInst!.setMatrixAt(idx, dummy.matrix);
      haloInst!.setColorAt(idx, whiteCol);
    });
    if (lampInst.instanceColor) lampInst.instanceColor.needsUpdate = true;
    if (haloInst.instanceColor) haloInst.instanceColor.needsUpdate = true;
    scene.add(poleInst, lampInst, haloInst);
  }

  const MAX_DYNAMIC_LIGHTS = 5;
  let activeDynamicLightLimit = MAX_DYNAMIC_LIGHTS;
  const lightPool: THREE.PointLight[] = [];
  for (let i = 0; i < MAX_DYNAMIC_LIGHTS; i++) {
    const pl = new THREE.PointLight(0xffddb0, 26, 36, 1.45);
    pl.position.set(0, -100, 0);
    scene.add(pl);
    lightPool.push(pl);
  }

  // 2. 北海道名物：赤白の矢羽根（固定式視線誘導柱）
  buildArrowFeathers(scene, mapData, textures, inSafeBounds);

  // 3. 電柱＋街区表示板＋架空電線＋交差点青看板
  const intersectionNodes = mapData.raw.navNodes.filter((n) => n.neighbors.length >= 3);
  const placedPlateCells = new Set<string>();
  const placedGuideCells = new Set<string>();
  const poleCoords: { x: number; y: number; z: number }[] = [];
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x3b3530, roughness: 0.88 });
  const plateGeo = new THREE.BoxGeometry(0.28, 0.86, 0.08);

  let plateCount = 0;
  let guideCount = 0;

  for (const node of intersectionNodes) {
    if (!inSafeBounds(node.x, node.z, 26)) continue;
    const distToStation = Math.hypot(node.x - goal.x, node.z - goal.z);

    const cornerPad =
      node.roadType === 'primary' || node.roadType === 'secondary'
        ? mapData.getRoadHalfWidthAt(node.x, node.z, node.roadType) + 1.85
        : mapData.getRoadHalfWidthAt(node.x, node.z, node.roadType) + 0.85;

    // 街区表示板（澄川5条含む全域約110本）
    const pCell = `${Math.round(node.x / 72)},${Math.round(node.z / 72)}`;
    if (!placedPlateCells.has(pCell) && plateCount < 110) {
      const px = node.x + cornerPad * 0.78;
      const pz = node.z + cornerPad * 0.78;
      if (!mapData.isPointOnCarriageway(px, pz, 0.35) && !mapData.isPointInAnyBuilding(px, pz, 0.3)) {
        placedPlateCells.add(pCell);
        const py = mapData.getElevation(px, pz);
        const addr = mapData.getAddressLabel(px, pz);
        poleCoords.push({ x: px, y: py, z: pz });

        const plateTex = textures.getAddressPlateTexture(addr);
        const plateMat = new THREE.MeshStandardMaterial({
          map: plateTex,
          emissiveMap: plateTex,
          emissive: new THREE.Color(0xffffff),
          emissiveIntensity: 0.5,
          roughness: 0.35,
        });
        const plate = new THREE.Mesh(plateGeo, plateMat);
        plate.position.set(px, py + 2.35, pz + 0.18);
        scene.add(plate);

        const plateBack = new THREE.Mesh(plateGeo, plateMat);
        plateBack.position.set(px, py + 2.35, pz - 0.18);
        plateBack.rotation.y = Math.PI;
        scene.add(plateBack);
        plateCount++;
      }
    }

    // 交差点青看板（澄川5条含む主要交差点 約48箇所）
    const gCell = `${Math.round(node.x / 110)},${Math.round(node.z / 110)}`;
    if (distToStation > 45 && !placedGuideCells.has(gCell) && guideCount < 48) {
      const gx = node.x - cornerPad * 0.82;
      const gz = node.z + cornerPad * 0.74;
      if (mapData.isPointOnCarriageway(gx, gz, 0.35) || mapData.isPointInAnyBuilding(gx, gz, 0.3)) continue;
      placedGuideCells.add(gCell);
      const gy = mapData.getElevation(gx, gz);

      const roadDist = navGraph.getRoadDistance(node.x, node.z, goal.x, goal.z);
      const dirToGoalX = goal.x - node.x;
      const dirToGoalZ = goal.z - node.z;
      const yawToPlayerFacing = Math.atan2(dirToGoalX, dirToGoalZ);

      const boardYaw = Math.round(yawToPlayerFacing / (Math.PI / 2)) * (Math.PI / 2);
      const localRightX = Math.cos(boardYaw);
      const localRightZ = -Math.sin(boardYaw);
      const dotRight = dirToGoalX * localRightX + dirToGoalZ * localRightZ;
      const dotForward = -dirToGoalX * Math.sin(boardYaw) - dirToGoalZ * Math.cos(boardYaw);

      let arrow = '↑';
      if (Math.abs(dotRight) > Math.abs(dotForward) * 0.6) {
        arrow = dotRight > 0 ? '→' : '←';
      }

      const addrSub = mapData.getAddressLabel(node.x, node.z);
      const guideTex = textures.getRoadGuideSignTexture(arrow, roadDist, addrSub);

      const gGroup = new THREE.Group();
      gGroup.position.set(gx, gy, gz);
      gGroup.rotation.y = boardYaw;

      const gPole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.13, 4.6, 6),
        new THREE.MeshStandardMaterial({ color: 0x5c6673 })
      );
      gPole.position.y = 2.3;
      gGroup.add(gPole);

      const gMat = new THREE.MeshStandardMaterial({
        map: guideTex,
        emissiveMap: guideTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.48,
        roughness: 0.35,
      });
      const board = new THREE.Mesh(new THREE.BoxGeometry(2.5, 1.25, 0.14), gMat);
      board.position.y = 3.9;
      gGroup.add(board);

      scene.add(gGroup);
      guideCount++;
    }
  }

  // 電柱本体＆腕金を InstancedMesh 2本へ統合（約220ドローコール削減）
  if (poleCoords.length > 0) {
    const poleInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.14, 0.17, 7.6, 6), woodMat, poleCoords.length);
    const armInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.5, 0.12, 0.12), woodMat, poleCoords.length);
    const dummyPole = new THREE.Object3D();
    poleCoords.forEach((pc, idx) => {
      dummyPole.rotation.set(0, 0, 0);
      dummyPole.scale.set(1, 1, 1);
      dummyPole.position.set(pc.x, pc.y + 3.8, pc.z);
      dummyPole.updateMatrix();
      poleInst.setMatrixAt(idx, dummyPole.matrix);
      dummyPole.position.set(pc.x, pc.y + 7.1, pc.z);
      dummyPole.updateMatrix();
      armInst.setMatrixAt(idx, dummyPole.matrix);
    });
    scene.add(poleInst, armInst);
  }

  // 電柱間の架空電線（たわみカテナリー曲線）
  buildPowerLines(scene, poleCoords);

  // 4. 雪が積もったトドマツ風針葉樹＋路上駐車車両（公園固有設備は LandmarkBuilder で構築）
  buildWinterTrees(scene, mapData, inSafeBounds);
  buildParkedSnowCars(scene, mapData, inSafeBounds);

  // 5. 光る自動販売機（InstancedMesh へ統合）
  const vendingTex = textures.getVendingTexture();
  const vendingMat = new THREE.MeshStandardMaterial({
    map: vendingTex,
    emissiveMap: vendingTex,
    emissive: new THREE.Color(0xdcf0ff),
    emissiveIntensity: 0.92,
    roughness: 0.25,
  });
  const placedVendCells = new Set<string>();
  const vendPlacements: { x: number; y: number; z: number; yaw: number }[] = [];
  for (let i = 0; i < mapData.raw.navNodes.length && vendPlacements.length < 36; i += 19) {
    const n = mapData.raw.navNodes[i];
    if (!inSafeBounds(n.x, n.z, 26)) continue;
    const vCell = `${Math.round(n.x / 120)},${Math.round(n.z / 120)}`;
    if (placedVendCells.has(vCell)) continue;

    const nb = n.neighbors.length > 0 ? mapData.raw.navNodes[n.neighbors[0]] : null;
    const roadYaw = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const sideAngle = roadYaw + Math.PI / 2;
    const vDist = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType) + 1.2;
    const vx = n.x + Math.sin(sideAngle) * vDist;
    const vz = n.z + Math.cos(sideAngle) * vDist;
    if (mapData.isPointOnCarriageway(vx, vz, 0.4) || mapData.isPointInAnyBuilding(vx, vz, 0.5)) continue;
    placedVendCells.add(vCell);
    const vy = mapData.getElevation(vx, vz);
    vendPlacements.push({ x: vx, y: vy + 0.92, z: vz, yaw: roadYaw - Math.PI / 2 });
  }
  if (vendPlacements.length > 0) {
    const vendInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.15, 1.85, 0.8), vendingMat, vendPlacements.length);
    const dummyVend = new THREE.Object3D();
    vendPlacements.forEach((vp, idx) => {
      dummyVend.position.set(vp.x, vp.y, vp.z);
      dummyVend.rotation.set(0, vp.yaw, 0);
      dummyVend.scale.set(1, 1, 1);
      dummyVend.updateMatrix();
      vendInst.setMatrixAt(idx, dummyVend.matrix);
    });
    scene.add(vendInst);
  }

  // 6. 隠れ場所（ゴミステーション・公衆電話ボックス・除雪シェルター）
  const placedHideCells = new Set<string>();
  const cageMat = new THREE.MeshStandardMaterial({ color: 0x3b4958, roughness: 0.6, metalness: 0.4 });
  const blueNetMat = new THREE.MeshStandardMaterial({
    color: 0x1e66b8,
    roughness: 0.7,
    transparent: true,
    opacity: 0.78,
  });
  const phoneGlassMat = new THREE.MeshStandardMaterial({
    color: 0x9cd1b8,
    emissive: new THREE.Color(0x1f4f38),
    emissiveIntensity: 0.65,
    transparent: true,
    opacity: 0.72,
  });
  const shelterSnowMat = new THREE.MeshStandardMaterial({ color: 0xcfe0f5, roughness: 0.9 });

  for (let i = 3; i < mapData.raw.navNodes.length && hidingSpots.length < 185; i += 5) {
    const n = mapData.raw.navNodes[i];
    if (!inSafeBounds(n.x, n.z, 26)) continue;
    if (Math.hypot(n.x - goal.x, n.z - goal.z) < 28) continue;

    const hCell = `${Math.round(n.x / 46)},${Math.round(n.z / 46)}`;
    if (placedHideCells.has(hCell)) continue;
    placedHideCells.add(hCell);

    const nb = n.neighbors.length > 0 ? mapData.raw.navNodes[n.neighbors[0]] : null;
    const dirAngle = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const sideAngle = dirAngle + Math.PI / 2;
    const roadHalf = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType);
    const offsetDist = roadHalf + (n.roadType === 'primary' || n.roadType === 'secondary' ? 2.15 : 1.05);

    const hx = n.x + Math.sin(sideAngle) * offsetDist;
    const hz = n.z + Math.cos(sideAngle) * offsetDist;
    if (mapData.isPointOnCarriageway(hx, hz, 0.4) || mapData.isPointInAnyBuilding(hx, hz, 0.5)) continue;
    const hy = mapData.getElevation(hx, hz);
    const facingRoadYaw = Math.atan2(n.x - hx, n.z - hz);

    const mod = hidingSpots.length % 5;
    let kind: HidingSpotKind = 'garbage';
    let label = 'ゴミステーション';
    if (mod === 1) {
      kind = 'phonebox';
      label = '公衆電話ボックス';
    } else if (mod === 3) {
      kind = 'shelter';
      label = '除雪シェルター陰';
    }

    const spotGroup = new THREE.Group();
    spotGroup.position.set(hx, hy, hz);
    spotGroup.rotation.y = facingRoadYaw;

    if (kind === 'garbage') {
      const back = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.55, 0.1), cageMat);
      back.position.set(0, 0.78, -0.75);
      const left = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.55, 1.5), cageMat);
      left.position.set(-1.0, 0.78, 0);
      const right = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.55, 1.5), cageMat);
      right.position.set(1.0, 0.78, 0);
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.12, 1.55), blueNetMat);
      top.position.set(0, 1.58, 0);
      const frontNet = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.25, 0.06), blueNetMat);
      frontNet.position.set(0, 0.65, 0.72);
      spotGroup.add(back, left, right, top, frontNet);
    } else if (kind === 'phonebox') {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.35, 1.25), phoneGlassMat);
      frame.position.y = 1.18;
      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.25, 1.35), cageMat);
      cap.position.y = 2.4;
      spotGroup.add(frame, cap);
    } else {
      const wallBack = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.85, 0.14), cageMat);
      wallBack.position.set(0, 0.92, -0.8);
      const wallL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.85, 1.65), cageMat);
      wallL.position.set(-1.08, 0.92, 0);
      const wallR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.85, 1.65), cageMat);
      wallR.position.set(1.08, 0.92, 0);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.28, 1.9), shelterSnowMat);
      roof.position.set(0, 1.92, 0);
      spotGroup.add(wallBack, wallL, wallR, roof);
    }

    scene.add(spotGroup);
    hidingSpots.push({
      id: `hide_${hidingSpots.length}`,
      x: hx,
      y: hy,
      z: hz,
      yaw: facingRoadYaw,
      kind,
      label,
    });
  }

  // 7. 札幌仕様・Blender縦型LED信号機（約45箇所）＋横断歩道＋通り名＋バス停＋ガードレール
  const signalSys = buildTrafficLightsAndCrosswalks(scene, mapData, textures, inSafeBounds, trafficSignalGltf);
  buildBusStops(scene, mapData, textures, inSafeBounds);
  buildGuardrailsAndSnowbanks(scene, mapData, inSafeBounds);

  let latestElapsed = 0;
  let lastLightUpdateX = Infinity;
  let lastLightUpdateZ = Infinity;
  let lastLightUpdateElapsed = -1;
  let lastAnimUpdateElapsed = -1;
  let cachedNearestLightIdx: number[] = [];
  const flickerCol = new THREE.Color();

  const getFaultFactor = (sl: StreetLightPos, t: number): number => {
    if (!sl.faulty) return 1.0;
    const wave = Math.sin(t * 17.3 + sl.seed) * Math.sin(t * 5.7 + sl.seed * 1.9);
    const burst = Math.sin(t * 2.1 + sl.seed * 0.7);
    if (burst > 0.35 && wave > 0.1) return 0.1;
    if (wave > 0.62) return 0.25;
    return 1.0;
  };

  return {
    hidingSpots,
    setMaxDynamicLights(maxLights: number) {
      activeDynamicLightLimit = Math.max(0, Math.min(lightPool.length, Math.floor(maxLights)));
      for (let k = activeDynamicLightLimit; k < lightPool.length; k++) {
        lightPool[k].intensity = 0;
      }
      lastLightUpdateElapsed = -1;
    },
    updateLights(playerX: number, _playerY: number, playerZ: number) {
      if (streetLights.length === 0) return;
      const movedSq = (playerX - lastLightUpdateX) ** 2 + (playerZ - lastLightUpdateZ) ** 2;
      const elapsedDelta = Math.abs(latestElapsed - lastLightUpdateElapsed);
      if (movedSq >= 2.5 * 2.5 || elapsedDelta >= 0.25 || lastLightUpdateElapsed < 0) {
        lastLightUpdateX = playerX;
        lastLightUpdateZ = playerZ;
        lastLightUpdateElapsed = latestElapsed;
        const nearest: { idx: number; dSq: number }[] = [];
        for (let i = 0; i < streetLights.length; i++) {
          const sl = streetLights[i];
          const dSq = (sl.x - playerX) ** 2 + (sl.z - playerZ) ** 2;
          if (dSq > 105 * 105) continue;
          nearest.push({ idx: i, dSq });
        }
        nearest.sort((a, b) => a.dSq - b.dSq);
        cachedNearestLightIdx = nearest.slice(0, activeDynamicLightLimit).map((n) => n.idx);
      }

      for (let k = 0; k < lightPool.length; k++) {
        const pl = lightPool[k];
        if (k < activeDynamicLightLimit && k < cachedNearestLightIdx.length) {
          const sl = streetLights[cachedNearestLightIdx[k]];
          const flicker = getFaultFactor(sl, latestElapsed);
          pl.position.set(sl.x, sl.y, sl.z);
          pl.color.setHex(sl.isMain ? 0xffe4bd : 0xd0e4ff);
          pl.intensity = (sl.isMain ? 32 : 20) * flicker;
        } else {
          pl.intensity = 0;
        }
      }
    },
    updateAnimatedProps(elapsedSec: number) {
      latestElapsed = elapsedSec;
      if (Math.abs(elapsedSec - lastAnimUpdateElapsed) < 0.065 && lastAnimUpdateElapsed >= 0) {
        return;
      }
      lastAnimUpdateElapsed = elapsedSec;
      signalSys.update(elapsedSec);
      if (lampInst && haloInst && faultyLights.length > 0) {
        for (const sl of faultyLights) {
          const f = getFaultFactor(sl, elapsedSec);
          flickerCol.setRGB(f, f, f);
          lampInst.setColorAt(sl.instIdx, flickerCol);
          haloInst.setColorAt(sl.instIdx, flickerCol);
        }
        if (lampInst.instanceColor) lampInst.instanceColor.needsUpdate = true;
        if (haloInst.instanceColor) haloInst.instanceColor.needsUpdate = true;
      }
    },
    getNearestCrossingSignal(playerX: number, playerZ: number) {
      let best: { x: number; z: number } | null = null;
      let bestDist = 44;
      for (const s of signalSys.cuckooSpots) {
        const d = Math.hypot(s.x - playerX, s.z - playerZ);
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      return best;
    },
  };
}

function buildArrowFeathers(
  scene: THREE.Scene,
  mapData: MapData,
  textures: TextureFactory,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean
): void {
  const spots: { x: number; y: number; z: number; yaw: number }[] = [];
  const used = new Set<string>();

  for (const road of mapData.raw.roads) {
    if (road.type !== 'primary' && road.type !== 'secondary' && road.type !== 'tertiary') continue;
    for (let i = 0; i < road.points.length - 1; i++) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 15) continue;
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (!inSafeBounds(mx, mz, 25)) continue;
      const key = `${Math.round(mx / 48)},${Math.round(mz / 48)}`;
      if (used.has(key)) continue;
      used.add(key);

      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = -(bz - az) / len;
      const nz = (bx - ax) / len;
      const px = mx + nx * (road.width * 0.5 + 0.9);
      const pz = mz + nz * (road.width * 0.5 + 0.9);
      spots.push({ x: px, y: mapData.getElevation(px, pz), z: pz, yaw });
      if (spots.length >= 60) break;
    }
    if (spots.length >= 60) break;
  }

  if (spots.length === 0) return;

  const poleInst = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.06, 0.08, 4.9, 6),
    new THREE.MeshStandardMaterial({ color: 0xe6edf5, roughness: 0.5 }),
    spots.length
  );
  const armInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.4, 0.08, 0.08),
    new THREE.MeshStandardMaterial({ color: 0xe6edf5, roughness: 0.5 }),
    spots.length
  );
  const arrowTex = textures.getArrowFeatherTexture();
  const signInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.45, 0.9, 0.08),
    new THREE.MeshStandardMaterial({
      map: arrowTex,
      emissiveMap: arrowTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.25,
      roughness: 0.35,
    }),
    spots.length
  );

  const dummy = new THREE.Object3D();
  spots.forEach((s, idx) => {
    dummy.position.set(s.x, s.y + 2.45, s.z);
    dummy.rotation.set(0, s.yaw, 0);
    dummy.updateMatrix();
    poleInst.setMatrixAt(idx, dummy.matrix);

    const inRoadX = -Math.cos(s.yaw) * 0.65;
    const inRoadZ = Math.sin(s.yaw) * 0.65;
    dummy.position.set(s.x + inRoadX, s.y + 4.82, s.z + inRoadZ);
    dummy.updateMatrix();
    armInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(s.x + inRoadX * 1.45, s.y + 4.32, s.z + inRoadZ * 1.45);
    dummy.updateMatrix();
    signInst.setMatrixAt(idx, dummy.matrix);
  });

  scene.add(poleInst, armInst, signInst);
}

function buildPowerLines(scene: THREE.Scene, poles: { x: number; y: number; z: number }[]): void {
  if (poles.length < 2) return;
  const lineVerts: number[] = [];
  for (let i = 0; i < poles.length; i++) {
    const a = poles[i];
    let linked = 0;
    for (let j = i + 1; j < poles.length && linked < 2; j++) {
      const b = poles[j];
      const d = Math.hypot(b.x - a.x, b.z - a.z);
      if (d < 18 || d > 95) continue;
      linked++;
      const segs = 6;
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs;
        const t1 = (s + 1) / segs;
        const sag0 = Math.sin(t0 * Math.PI) * 1.15;
        const sag1 = Math.sin(t1 * Math.PI) * 1.15;
        lineVerts.push(
          a.x + (b.x - a.x) * t0,
          a.y + 7.05 + (b.y - a.y) * t0 - sag0,
          a.z + (b.z - a.z) * t0,
          a.x + (b.x - a.x) * t1,
          a.y + 7.05 + (b.y - a.y) * t1 - sag1,
          a.z + (b.z - a.z) * t1
        );
      }
    }
  }
  if (lineVerts.length === 0) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0x161d28, transparent: true, opacity: 0.78 });
  scene.add(new THREE.LineSegments(geo, mat));
}

function buildWinterTrees(
  scene: THREE.Scene,
  mapData: MapData,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean
): void {
  const goal = mapData.getGoalPosition();
  const trees: { x: number; y: number; z: number; scale: number }[] = [];
  const used = new Set<string>();
  let seed = 77;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const tryPlaceTree = (tx: number, tz: number, scaleBase = 0.8): boolean => {
    if (!inSafeBounds(tx, tz, 24)) return false;
    if (Math.hypot(tx - goal.x, tz - goal.z) < 28) return false;
    if (mapData.isPointOnAnyRoad(tx, tz, 2.0)) return false;
    if (mapData.isPointInAnyBuilding(tx, tz, 1.4)) return false;
    if (mapData.isNearAnyIntersection(tx, tz, 11)) return false;
    const key = `${Math.round(tx / 18)},${Math.round(tz / 18)}`;
    if (used.has(key)) return false;
    used.add(key);
    trees.push({ x: tx, y: mapData.getElevation(tx, tz), z: tz, scale: scaleBase + rand() * 0.65 });
    return true;
  };

  // 1) 公園ポリゴン内の空きスペースへ優先的に配置
  for (const park of mapData.raw.parks) {
    if (park.polygon.length < 3 || trees.length >= 165) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [px, pz] of park.polygon) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    for (let t = 0; t < 10 && trees.length < 165; t++) {
      const tx = minX + rand() * (maxX - minX);
      const tz = minZ + rand() * (maxZ - minZ);
      tryPlaceTree(tx, tz, 0.85);
    }
  }

  // 2) 宅地裏や敷地空き地へ配置（全道路・歩道・建物内を完全除外）
  for (let i = 5; i < mapData.raw.navNodes.length && trees.length < 165; i += 11) {
    const n = mapData.raw.navNodes[i];
    for (let attempt = 0; attempt < 5; attempt++) {
      const ang = rand() * Math.PI * 2;
      const dist = 12 + rand() * 18;
      if (tryPlaceTree(n.x + Math.cos(ang) * dist, n.z + Math.sin(ang) * dist, 0.78)) {
        break;
      }
    }
  }

  if (trees.length === 0) return;
  const trunkInst = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.16, 0.22, 2.2, 6),
    new THREE.MeshStandardMaterial({ color: 0x3b2c23, roughness: 0.9 }),
    trees.length
  );
  const pineInst = new THREE.InstancedMesh(
    new THREE.ConeGeometry(1.5, 4.4, 7),
    new THREE.MeshStandardMaterial({ color: 0x1c382c, roughness: 0.88 }),
    trees.length
  );
  const snowCapInst = new THREE.InstancedMesh(
    new THREE.ConeGeometry(1.38, 1.9, 7),
    new THREE.MeshStandardMaterial({ color: 0xdbe6f6, roughness: 0.92 }),
    trees.length
  );

  const dummy = new THREE.Object3D();
  trees.forEach((t, idx) => {
    dummy.position.set(t.x, t.y + 1.0 * t.scale, t.z);
    dummy.rotation.set(0, idx * 1.1, 0);
    dummy.scale.setScalar(t.scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(t.x, t.y + 3.4 * t.scale, t.z);
    dummy.updateMatrix();
    pineInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(t.x, t.y + 4.7 * t.scale, t.z);
    dummy.updateMatrix();
    snowCapInst.setMatrixAt(idx, dummy.matrix);
  });
  scene.add(trunkInst, pineInst, snowCapInst);
}

function buildParkedSnowCars(
  scene: THREE.Scene,
  mapData: MapData,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean
): void {
  const cars: { x: number; y: number; z: number; yaw: number }[] = [];
  const used = new Set<string>();

  for (let i = 15; i < mapData.raw.navNodes.length && cars.length < 48; i += 37) {
    const n = mapData.raw.navNodes[i];
    if (n.roadType === 'footway') continue;
    if (!inSafeBounds(n.x, n.z, 30) || mapData.isNearAnyIntersection(n.x, n.z, 12)) continue;
    const key = `${Math.round(n.x / 75)},${Math.round(n.z / 75)}`;
    if (used.has(key)) continue;

    const nb = n.neighbors.length > 0 ? mapData.raw.navNodes[n.neighbors[0]] : null;
    const yaw = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const roadHalf = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType);
    const carOffset = Math.max(2.3, roadHalf - 1.35);
    const sideX = Math.cos(yaw) * carOffset;
    const sideZ = -Math.sin(yaw) * carOffset;
    const cx = n.x + sideX;
    const cz = n.z + sideZ;
    if (mapData.isPointInAnyBuilding(cx, cz, 1.0)) continue;
    used.add(key);
    cars.push({ x: cx, y: mapData.getElevation(cx, cz), z: cz, yaw });
  }

  if (cars.length === 0) return;

  const bodyInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.75, 0.72, 4.1),
    new THREE.MeshStandardMaterial({ color: 0x384352, roughness: 0.35, metalness: 0.45 }),
    cars.length
  );
  const cabinInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.52, 0.56, 2.15),
    new THREE.MeshStandardMaterial({ color: 0x1b232e, roughness: 0.15, metalness: 0.3 }),
    cars.length
  );
  const snowInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.48, 0.18, 2.05),
    new THREE.MeshStandardMaterial({ color: 0xdbe7f6, roughness: 0.92 }),
    cars.length
  );

  const dummy = new THREE.Object3D();
  cars.forEach((c, idx) => {
    dummy.position.set(c.x, c.y + 0.45, c.z);
    dummy.rotation.set(0, c.yaw, 0);
    dummy.updateMatrix();
    bodyInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(c.x, c.y + 1.05, c.z);
    dummy.updateMatrix();
    cabinInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(c.x, c.y + 1.38, c.z);
    dummy.updateMatrix();
    snowInst.setMatrixAt(idx, dummy.matrix);
  });
  scene.add(bodyInst, cabinInst, snowInst);
}

/**
 * 札幌の冬仕様・Blender製縦型LED信号機（約45交差点）＆深夜点滅信号＆横断歩道＆通り名標識を配置する。
 */
function buildTrafficLightsAndCrosswalks(
  scene: THREE.Scene,
  mapData: MapData,
  textures: TextureFactory,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean,
  trafficSignalGltf?: GLTF | null
): { update: (elapsedSec: number) => void; cuckooSpots: { x: number; z: number }[] } {
  const majorIntersections = mapData.raw.navNodes.filter(
    (n) =>
      inSafeBounds(n.x, n.z, 30) &&
      (((n.roadType === 'primary' || n.roadType === 'secondary' || n.roadType === 'tertiary') &&
        n.neighbors.length >= 3) ||
        n.neighbors.length >= 4)
  );

  const selected: {
    x: number;
    z: number;
    yaw: number;
    roadName: string;
    isFlashing: boolean;
    isMain: boolean;
    roadHalf: number;
  }[] = [];
  for (const n of majorIntersections) {
    if (selected.some((s) => Math.hypot(s.x - n.x, s.z - n.z) < 52)) continue;
    const nb = mapData.raw.navNodes[n.neighbors[0]];
    const yaw = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const ctx = mapData.getLocationContext(n.x, n.z);
    const isMain = n.roadType === 'primary' || n.roadType === 'secondary';
    const isFlashing = !isMain && selected.length % 2 === 1;
    const roadHalf = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType);
    selected.push({ x: n.x, z: n.z, yaw, roadName: ctx.nearestRoad, isFlashing, isMain, roadHalf });
    if (selected.length >= 45) break;
  }

  if (selected.length === 0) return { update: () => {}, cuckooSpots: [] };

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, metalness: 0.55, roughness: 0.45 });
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.55 });

  const pedRedTex = textures.getPedSignalTexture('red');
  const pedGreenTex = textures.getPedSignalTexture('green');

  const makeLampMat = (hex: number, pedTex?: THREE.CanvasTexture) =>
    new THREE.MeshStandardMaterial({
      color: pedTex ? 0xffffff : hex,
      map: pedTex ?? null,
      emissiveMap: pedTex ?? null,
      emissive: new THREE.Color(pedTex ? 0xffffff : hex),
      emissiveIntensity: 0.08,
      roughness: 0.2,
    });

  const makeSignalGroup = () => ({
    red: makeLampMat(0xef4444),
    yellow: makeLampMat(0xfacc15),
    green: makeLampMat(0x10b981),
    pedRed: makeLampMat(0xef4444, pedRedTex),
    pedGreen: makeLampMat(0x10b981, pedGreenTex),
  });

  const lampMatA = makeSignalGroup();
  const lampMatB = makeSignalGroup();
  const flashMatA = makeSignalGroup();
  const flashMatB = makeSignalGroup();

  const poleGeo = new THREE.CylinderGeometry(0.11, 0.14, 6.2, 8);
  const armGeo = new THREE.BoxGeometry(0.14, 0.14, 4.4);
  const boxGeo = new THREE.BoxGeometry(0.42, 1.25, 0.32);
  const lensGeo = new THREE.SphereGeometry(0.12, 8, 8);
  const pedBoxGeo = new THREE.BoxGeometry(0.28, 0.56, 0.24);
  const stripeGeo = new THREE.BoxGeometry(0.55, 0.03, 2.5);
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xdbe4ef, roughness: 0.65 });

  const zebraTransforms: { x: number; y: number; z: number; yaw: number }[] = [];
  const cuckooSpots: { x: number; z: number }[] = [];

  for (const inter of selected) {
    if (inter.isMain && !inter.isFlashing) {
      cuckooSpots.push({ x: inter.x, z: inter.z });
    }

    const cornerConfigs: [number, number, boolean][] = [
      [inter.yaw + Math.PI * 0.25, inter.yaw, true],
      [inter.yaw - Math.PI * 0.75, inter.yaw + Math.PI, true],
      [inter.yaw - Math.PI * 0.25, inter.yaw + Math.PI * 0.5, false],
    ];

    for (const [cornerAngle, facingYaw, isGroupA] of cornerConfigs) {
      const dist = (inter.roadHalf + (inter.isMain ? 1.45 : 0.75)) * 1.18;
      const px = inter.x + Math.sin(cornerAngle) * dist;
      const pz = inter.z + Math.cos(cornerAngle) * dist;
      const py = mapData.getElevation(px, pz);

      const g = new THREE.Group();
      g.position.set(px, py, pz);
      g.rotation.y = facingYaw;

      const mats = inter.isFlashing
        ? isGroupA
          ? flashMatA
          : flashMatB
        : isGroupA
          ? lampMatA
          : lampMatB;

      if (trafficSignalGltf) {
        const cloned = trafficSignalGltf.scene.clone(true);
        const swapMat = (name: string, m: THREE.Material) => {
          const obj = cloned.getObjectByName(name) as THREE.Mesh | undefined;
          if (obj && obj.isMesh) obj.material = m;
        };
        swapMat('LensRed', mats.red);
        swapMat('LensYellow', mats.yellow);
        swapMat('LensGreen', mats.green);
        swapMat('PedLensRed', mats.pedRed);
        swapMat('PedLensGreen', mats.pedGreen);
        // Blender側は +X 腕伸ばしなので、交差点内側へ向くよう調整
        cloned.rotation.y = -Math.PI * 0.5;
        g.add(cloned);
      } else {
        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.position.y = 3.1;
        const arm = new THREE.Mesh(armGeo, poleMat);
        arm.position.set(0, 5.7, 2.0);
        const box = new THREE.Mesh(boxGeo, housingMat);
        box.position.set(0, 5.45, 3.6);
        g.add(pole, arm, box);

        const redLens = new THREE.Mesh(lensGeo, mats.red);
        redLens.position.set(0, 5.82, 3.74);
        const yellowLens = new THREE.Mesh(lensGeo, mats.yellow);
        yellowLens.position.set(0, 5.45, 3.74);
        const greenLens = new THREE.Mesh(lensGeo, mats.green);
        greenLens.position.set(0, 5.08, 3.74);
        g.add(redLens, yellowLens, greenLens);

        const pedBox = new THREE.Mesh(pedBoxGeo, housingMat);
        pedBox.position.set(0, 3.35, 0.24);
        const pedRed = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.06), mats.pedRed);
        pedRed.position.set(0, 3.48, 0.36);
        const pedGreen = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.06), mats.pedGreen);
        pedGreen.position.set(0, 3.22, 0.36);
        g.add(pedBox, pedRed, pedGreen);
      }

      // 主側ポール1基に通り名標識（「平岸通」「福住桑園通」「澄川通」等）を掲示
      if (isGroupA && cornerAngle > inter.yaw) {
        const signLabel =
          inter.roadName && inter.roadName !== '生活道路' && inter.roadName !== '住宅街路'
            ? inter.roadName
            : '澄川';
        const signTex = textures.getStreetNameSignTexture(signLabel);
        const nameBoard = new THREE.Mesh(
          new THREE.BoxGeometry(1.45, 0.42, 0.08),
          new THREE.MeshStandardMaterial({
            map: signTex,
            emissiveMap: signTex,
            emissive: new THREE.Color(0xffffff),
            emissiveIntensity: 0.42,
            roughness: 0.35,
          })
        );
        nameBoard.position.set(0, 4.9, 2.25);
        g.add(nameBoard);
      }

      scene.add(g);
    }

    // 4方向の横断歩道ゼブラ帯を道路幅に合わせて配置
    const crossDist = inter.roadHalf + 1.15;
    const stripeHalfCount = Math.min(5, Math.max(3, Math.floor(inter.roadHalf / 1.35)));
    for (let dir = 0; dir < 4; dir++) {
      const a = inter.yaw + dir * (Math.PI / 2);
      const cx = inter.x + Math.sin(a) * crossDist;
      const cz = inter.z + Math.cos(a) * crossDist;
      const perpX = Math.cos(a);
      const perpZ = -Math.sin(a);
      for (let s = -stripeHalfCount; s <= stripeHalfCount; s++) {
        const sx = cx + perpX * (s * 1.2);
        const sz = cz + perpZ * (s * 1.2);
        const sy = mapData.getElevation(sx, sz) + 0.09;
        zebraTransforms.push({ x: sx, y: sy, z: sz, yaw: a });
      }
    }
  }

  if (zebraTransforms.length > 0) {
    const zebraInst = new THREE.InstancedMesh(stripeGeo, stripeMat, zebraTransforms.length);
    const dummy = new THREE.Object3D();
    zebraTransforms.forEach((z, idx) => {
      dummy.position.set(z.x, z.y, z.z);
      dummy.rotation.set(0, z.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      zebraInst.setMatrixAt(idx, dummy.matrix);
    });
    scene.add(zebraInst);
  }

  return {
    cuckooSpots,
    update(elapsedSec: number) {
      const phase = ((elapsedSec % 16) + 16) % 16;
      const setGroup = (m: typeof lampMatA, state: 'G' | 'Y' | 'R') => {
        m.green.emissiveIntensity = state === 'G' ? 2.1 : 0.06;
        m.yellow.emissiveIntensity = state === 'Y' ? 2.1 : 0.06;
        m.red.emissiveIntensity = state === 'R' ? 2.1 : 0.06;
        m.pedGreen.emissiveIntensity = state === 'G' ? 1.85 : 0.05;
        m.pedRed.emissiveIntensity = state !== 'G' ? 1.85 : 0.05;
      };
      if (phase < 6) {
        setGroup(lampMatA, 'G');
        setGroup(lampMatB, 'R');
      } else if (phase < 8) {
        setGroup(lampMatA, 'Y');
        setGroup(lampMatB, 'R');
      } else if (phase < 14) {
        setGroup(lampMatA, 'R');
        setGroup(lampMatB, 'G');
      } else {
        setGroup(lampMatA, 'R');
        setGroup(lampMatB, 'Y');
      }

      // 深夜の住宅街点滅信号（0.7秒周期）
      const blinkOn = Math.floor(elapsedSec / 0.7) % 2 === 0;
      flashMatA.green.emissiveIntensity = 0.05;
      flashMatA.red.emissiveIntensity = 0.05;
      flashMatA.yellow.emissiveIntensity = blinkOn ? 2.1 : 0.06;
      flashMatA.pedGreen.emissiveIntensity = 0.04;
      flashMatA.pedRed.emissiveIntensity = blinkOn ? 1.5 : 0.08;

      flashMatB.green.emissiveIntensity = 0.05;
      flashMatB.yellow.emissiveIntensity = 0.05;
      flashMatB.red.emissiveIntensity = blinkOn ? 2.1 : 0.06;
      flashMatB.pedGreen.emissiveIntensity = 0.04;
      flashMatB.pedRed.emissiveIntensity = blinkOn ? 1.5 : 0.08;
    },
  };
}

/**
 * 幹線道路沿いに「じょうてつバス」「北海道中央バス」の停留所を配置する。
 */
function buildBusStops(
  scene: THREE.Scene,
  mapData: MapData,
  textures: TextureFactory,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean
): void {
  const goal = mapData.getGoalPosition();
  const candidates = mapData.raw.navNodes.filter(
    (n) =>
      (n.roadType === 'primary' || n.roadType === 'secondary') &&
      inSafeBounds(n.x, n.z, 28) &&
      Math.hypot(n.x - goal.x, n.z - goal.z) > 35
  );

  const stops: { x: number; y: number; z: number; yaw: number; name: string; op: 'jotetsu' | 'chuo' }[] = [];
  for (let i = 0; i < candidates.length && stops.length < 14; i += 4) {
    const n = candidates[i];
    if (stops.some((s) => Math.hypot(s.x - n.x, s.z - n.z) < 115)) continue;
    const nb = n.neighbors.length > 0 ? mapData.raw.navNodes[n.neighbors[0]] : null;
    const roadYaw = nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : 0;
    const sideAngle = roadYaw + Math.PI / 2;
    const busOffset = mapData.getRoadHalfWidthAt(n.x, n.z, n.roadType) + 1.5;
    const bx = n.x + Math.sin(sideAngle) * busOffset;
    const bz = n.z + Math.cos(sideAngle) * busOffset;
    const by = mapData.getElevation(bx, bz);
    const addr = mapData.getAddressLabel(bx, bz).replace('南区 ', '');
    const op: 'jotetsu' | 'chuo' = stops.length % 3 === 1 ? 'chuo' : 'jotetsu';
    stops.push({ x: bx, y: by, z: bz, yaw: roadYaw, name: addr, op });
  }

  const poleMat = new THREE.MeshStandardMaterial({ color: 0xdbe4ef, metalness: 0.4, roughness: 0.45 });
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 });
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x6b4f3a, roughness: 0.85 });
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xdce8f6, roughness: 0.92 });

  for (const s of stops) {
    const g = new THREE.Group();
    g.position.set(s.x, s.y, s.z);
    g.rotation.y = s.yaw;

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.25, 10), baseMat);
    base.position.y = 0.12;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.3, 8), poleMat);
    pole.position.y = 1.25;

    const signTex = textures.getBusStopSignTexture(s.name, s.op);
    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.56, 0.08),
      new THREE.MeshStandardMaterial({
        map: signTex,
        emissiveMap: signTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.52,
        roughness: 0.3,
      })
    );
    head.position.set(0, 2.28, 0);

    const timeBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.52, 0.1),
      new THREE.MeshStandardMaterial({
        color: 0xeaf2fb,
        emissive: new THREE.Color(0x9ec5eb),
        emissiveIntensity: 0.35,
      })
    );
    timeBox.position.set(0, 1.38, 0);

    // バス待ちベンチ（雪のせ）
    const bench = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.42, 1.5), benchMat);
    bench.position.set(-0.55, 0.22, -1.25);
    const benchSnow = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.08, 1.42), snowMat);
    benchSnow.position.set(-0.55, 0.46, -1.25);

    g.add(base, pole, head, timeBox, bench, benchSnow);
    scene.add(g);
  }
}

/**
 * 幹線道路の積雪ガードレールと住宅街路肩の除雪山（排雪バンク）を配置する。
 */
function buildGuardrailsAndSnowbanks(
  scene: THREE.Scene,
  mapData: MapData,
  inSafeBounds: (x: number, z: number, pad?: number) => boolean
): void {
  const goal = mapData.getGoalPosition();
  const rails: { x: number; y: number; z: number; yaw: number }[] = [];
  const usedRail = new Set<string>();

  for (const road of mapData.raw.roads) {
    const isMain = road.type === 'primary' || road.type === 'secondary';
    for (let i = 0; i < road.points.length - 1; i++) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 12) continue;
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (!inSafeBounds(mx, mz, 24)) continue;
      if (Math.hypot(mx - goal.x, mz - goal.z) < 26) continue;

      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = -(bz - az) / segLen;
      const nz = (bx - ax) / segLen;

      if (isMain && rails.length < 130) {
        const rKey = `${Math.round(mx / 22)},${Math.round(mz / 22)}`;
        if (!usedRail.has(rKey)) {
          usedRail.add(rKey);
          const side = i % 2 === 0 ? 1 : -1;
          const rx = mx + nx * (road.width * 0.5 + 0.35) * side;
          const rz = mz + nz * (road.width * 0.5 + 0.35) * side;
          rails.push({ x: rx, y: mapData.getElevation(rx, rz), z: rz, yaw });
        }
      }
    }
  }

  const dummy = new THREE.Object3D();
  if (rails.length > 0) {
    const railInst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.14, 0.32, 4.2),
      new THREE.MeshStandardMaterial({ color: 0xdde5ef, roughness: 0.55 }),
      rails.length
    );
    const railSnowInst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.16, 0.11, 4.2),
      new THREE.MeshStandardMaterial({ color: 0xeef5fc, roughness: 0.9 }),
      rails.length
    );
    const postInst = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.06, 0.06, 0.82, 6),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.6 }),
      rails.length
    );
    rails.forEach((r, idx) => {
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, r.yaw, 0);
      dummy.position.set(r.x, r.y + 0.68, r.z);
      dummy.updateMatrix();
      railInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(r.x, r.y + 0.88, r.z);
      dummy.updateMatrix();
      railSnowInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(r.x, r.y + 0.41, r.z);
      dummy.updateMatrix();
      postInst.setMatrixAt(idx, dummy.matrix);
    });
    scene.add(railInst, railSnowInst, postInst);
  }
}
