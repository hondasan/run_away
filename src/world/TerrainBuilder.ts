import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapData } from './MapData';
import type { TextureFactory } from './TextureFactory';

function normalizeGeometryForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }
  if (!nonIndexed.getAttribute('uv')) {
    const count = nonIndexed.getAttribute('position').count;
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return nonIndexed;
}

export function buildTerrain(
  scene: THREE.Scene,
  mapData: MapData,
  textures: TextureFactory
): void {
  const { gridX, gridZ, bounds, heights } = mapData.raw.elevation;
  const width = bounds.maxX - bounds.minX;
  const depth = bounds.maxZ - bounds.minZ;
  const centerX = (bounds.minX + bounds.maxX) * 0.5;
  const centerZ = (bounds.minZ + bounds.maxZ) * 0.5;

  // 1. 実標高メッシュ（512px PBR 積雪サーフェス）
  const terrainGeo = new THREE.PlaneGeometry(width, depth, gridX - 1, gridZ - 1);
  terrainGeo.rotateX(-Math.PI / 2);
  terrainGeo.translate(centerX, 0, centerZ);

  const posAttr = terrainGeo.getAttribute('position');
  for (let iz = 0; iz < gridZ; iz++) {
    for (let ix = 0; ix < gridX; ix++) {
      const idx = iz * gridX + ix;
      posAttr.setY(idx, heights[idx]);
    }
  }
  terrainGeo.computeVertexNormals();

  const snowPbr = textures.getSnowPBR();
  const snowMat = new THREE.MeshStandardMaterial({
    map: snowPbr.map,
    normalMap: snowPbr.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: snowPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.04,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, snowMat);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);

  // 2. 実道路リボンメッシュ（幹線／生活道路／歩道＋幹線歩道縁石）
  const arterialRoadGeos: THREE.BufferGeometry[] = [];
  const residentialRoadGeos: THREE.BufferGeometry[] = [];
  const footwayRoadGeos: THREE.BufferGeometry[] = [];
  const sidewalkGeos: THREE.BufferGeometry[] = [];

  for (const road of mapData.raw.roads) {
    if (road.points.length < 2) continue;
    const halfW = road.width * 0.5;

    if (road.type === 'primary' || road.type === 'secondary' || road.type === 'tertiary') {
      const roadGeo = buildPolylineRibbon(road.points, halfW, mapData, 0.11, road.type === 'primary' ? 14 : 12);
      if (roadGeo) arterialRoadGeos.push(normalizeGeometryForMerge(roadGeo));
      if (road.type === 'primary' || road.type === 'secondary') {
        const swGeo = buildRaisedSidewalks(road.points, halfW, 2.2, mapData);
        if (swGeo) sidewalkGeos.push(normalizeGeometryForMerge(swGeo));
      }
    } else if (road.type === 'residential') {
      const roadGeo = buildPolylineRibbon(road.points, halfW, mapData, 0.08, 10);
      if (roadGeo) residentialRoadGeos.push(normalizeGeometryForMerge(roadGeo));
    } else {
      const roadGeo = buildPolylineRibbon(road.points, halfW, mapData, 0.07, 8);
      if (roadGeo) footwayRoadGeos.push(normalizeGeometryForMerge(roadGeo));
    }
  }

  const addRoadLayer = (
    geos: THREE.BufferGeometry[],
    kind: 'arterial' | 'residential' | 'footway',
    metalness: number,
    envMapIntensity: number
  ) => {
    if (geos.length === 0) return;
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const roadPbr = textures.getRoadPBR(kind);
      const mat = new THREE.MeshStandardMaterial({
        map: roadPbr.map,
        normalMap: roadPbr.normalMap,
        normalScale: new THREE.Vector2(0.95, 0.95),
        roughnessMap: roadPbr.roughnessMap,
        roughness: 1.0,
        metalness,
        envMapIntensity,
      });
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    geos.forEach((g) => g.dispose());
  };

  addRoadLayer(arterialRoadGeos, 'arterial', 0.14, 1.45);
  addRoadLayer(residentialRoadGeos, 'residential', 0.08, 1.15);
  addRoadLayer(footwayRoadGeos, 'footway', 0.05, 1.0);

  if (sidewalkGeos.length > 0) {
    const mergedSw = mergeGeometries(sidewalkGeos, false);
    if (mergedSw) {
      const swPbr = textures.getSidewalkPBR();
      const swMat = new THREE.MeshStandardMaterial({
        map: swPbr.map,
        normalMap: swPbr.normalMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughnessMap: swPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.05,
      });
      const swMesh = new THREE.Mesh(mergedSw, swMat);
      swMesh.receiveShadow = true;
      scene.add(swMesh);
    }
    sidewalkGeos.forEach((g) => g.dispose());
  }

  // 3. 道路脇の連続除雪雪堤（札幌の冬道排雪バンク）
  buildSnowBanks(scene, mapData, snowPbr);

  // 4. 精進川などの水系メッシュ
  const waterGeos: THREE.BufferGeometry[] = [];
  for (const w of mapData.raw.waterways) {
    if (w.points.length < 2) continue;
    const wGeo = buildPolylineRibbon(w.points, w.width * 0.5, mapData, 0.06, 10);
    if (wGeo) waterGeos.push(normalizeGeometryForMerge(wGeo));
  }
  if (waterGeos.length > 0) {
    const merged = mergeGeometries(waterGeos, false);
    if (merged) {
      const waterMat = new THREE.MeshStandardMaterial({
        color: 0x0a1928,
        roughness: 0.1,
        metalness: 0.55,
        envMapIntensity: 1.5,
      });
      scene.add(new THREE.Mesh(merged, waterMat));
    }
    waterGeos.forEach((g) => g.dispose());
  }

  // 5. マップ外周の雪壁
  buildBoundarySnowWalls(scene, mapData);
}

function buildPolylineRibbon(
  points: [number, number][],
  halfWidth: number,
  mapData: MapData,
  yOffset: number,
  uvScale: number
): THREE.BufferGeometry | null {
  const sampled: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i === 0) {
      sampled.push(p);
    } else {
      const prev = points[i - 1];
      const dist = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      const steps = Math.max(1, Math.ceil(dist / 12));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        sampled.push([prev[0] + (p[0] - prev[0]) * t, prev[1] + (p[1] - prev[1]) * t]);
      }
    }
  }

  if (sampled.length < 2) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let accDist = 0;

  for (let i = 0; i < sampled.length; i++) {
    const [x, z] = sampled[i];
    const prev = sampled[Math.max(0, i - 1)];
    const next = sampled[Math.min(sampled.length - 1, i + 1)];
    if (i > 0) {
      accDist += Math.hypot(x - prev[0], z - prev[1]);
    }
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const nx = -tz;
    const nz = tx;

    const lx = x + nx * halfWidth;
    const lz = z + nz * halfWidth;
    const rx = x - nx * halfWidth;
    const rz = z - nz * halfWidth;

    const ly = mapData.getElevation(lx, lz) + yOffset;
    const ry = mapData.getElevation(rx, rz) + yOffset;

    positions.push(lx, ly, lz, rx, ry, rz);
    const v = accDist / uvScale;
    uvs.push(0, v, 1, v);

    if (i > 0) {
      const base = (i - 1) * 2;
      indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildRaisedSidewalks(
  points: [number, number][],
  roadHalfW: number,
  swWidth: number,
  mapData: MapData
): THREE.BufferGeometry | null {
  const sampled: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i === 0) {
      sampled.push(p);
    } else {
      const prev = points[i - 1];
      const dist = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      const steps = Math.max(1, Math.ceil(dist / 12));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        sampled.push([prev[0] + (p[0] - prev[0]) * t, prev[1] + (p[1] - prev[1]) * t]);
      }
    }
  }
  if (sampled.length < 2) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const emitRibbonStrip = (ptsL: [number, number, number][], ptsR: [number, number, number][], vArr: number[]) => {
    const startBase = positions.length / 3;
    for (let i = 0; i < ptsL.length; i++) {
      positions.push(ptsL[i][0], ptsL[i][1], ptsL[i][2], ptsR[i][0], ptsR[i][1], ptsR[i][2]);
      uvs.push(0, vArr[i], 1, vArr[i]);
      if (i > 0) {
        const base = startBase + (i - 1) * 2;
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    }
  };

  const leftTopOuter: [number, number, number][] = [];
  const leftTopInner: [number, number, number][] = [];
  const leftCurbBot: [number, number, number][] = [];
  const rightTopInner: [number, number, number][] = [];
  const rightTopOuter: [number, number, number][] = [];
  const rightCurbBot: [number, number, number][] = [];
  const vCoords: number[] = [];

  let accDist = 0;
  for (let i = 0; i < sampled.length; i++) {
    const [x, z] = sampled[i];
    const prev = sampled[Math.max(0, i - 1)];
    const next = sampled[Math.min(sampled.length - 1, i + 1)];
    if (i > 0) accDist += Math.hypot(x - prev[0], z - prev[1]);
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const nx = -tz;
    const nz = tx;

    const lOutX = x + nx * (roadHalfW + swWidth);
    const lOutZ = z + nz * (roadHalfW + swWidth);
    const lInX = x + nx * roadHalfW;
    const lInZ = z + nz * roadHalfW;

    const rInX = x - nx * roadHalfW;
    const rInZ = z - nz * roadHalfW;
    const rOutX = x - nx * (roadHalfW + swWidth);
    const rOutZ = z - nz * (roadHalfW + swWidth);

    leftTopOuter.push([lOutX, mapData.getElevation(lOutX, lOutZ) + 0.25, lOutZ]);
    const lInY = mapData.getElevation(lInX, lInZ);
    leftTopInner.push([lInX, lInY + 0.25, lInZ]);
    leftCurbBot.push([lInX, lInY + 0.06, lInZ]);

    const rInY = mapData.getElevation(rInX, rInZ);
    rightTopInner.push([rInX, rInY + 0.25, rInZ]);
    rightCurbBot.push([rInX, rInY + 0.06, rInZ]);
    rightTopOuter.push([rOutX, mapData.getElevation(rOutX, rOutZ) + 0.25, rOutZ]);

    vCoords.push(accDist / 4.0);
  }

  emitRibbonStrip(leftTopOuter, leftTopInner, vCoords);
  emitRibbonStrip(leftTopInner, leftCurbBot, vCoords);
  emitRibbonStrip(rightTopInner, rightTopOuter, vCoords);
  emitRibbonStrip(rightCurbBot, rightTopInner, vCoords);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildSnowBanks(
  scene: THREE.Scene,
  mapData: MapData,
  snowPbr: ReturnType<TextureFactory['getSnowPBR']>
): void {
  const goal = mapData.getGoalPosition();
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const intersections = mapData.raw.navNodes
    .filter((n) => n.neighbors.length >= 3)
    .map((n) => ({ x: n.x, z: n.z }));

  const isNearJunction = (x: number, z: number): boolean => {
    if (Math.hypot(x - goal.x, z - goal.z) < 28) return true;
    for (const j of intersections) {
      if (Math.abs(j.x - x) < 12 && Math.abs(j.z - z) < 12 && Math.hypot(j.x - x, j.z - z) < 11.5) {
        return true;
      }
    }
    return false;
  };

  let seed = 101;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    u0: number,
    u1: number,
    v0: number,
    v1: number
  ) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  let bankCount = 0;
  for (const road of mapData.raw.roads) {
    if (road.type === 'footway' || road.points.length < 2) continue;
    const isArterial = road.type === 'primary' || road.type === 'secondary';
    const shoulderOffset = road.width * 0.5 + (isArterial ? 2.1 : 0.42);
    const halfBankW = isArterial ? 0.85 : 0.68;

    for (let j = 0; j < road.points.length - 1; j++) {
      const [ax, az] = road.points[j];
      const [bx, bz] = road.points[j + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 10) continue;

      const tx = (bx - ax) / len;
      const tz = (bz - az) / len;
      const nx = -tz;
      const nz = tx;

      // 長い線分は 14m ごとに分割して起伏のある除雪堤を連続生成
      const chunks = Math.min(8, Math.max(1, Math.floor(len / 14)));
      for (let c = 0; c < chunks; c++) {
        if (bankCount >= 1400) break;
        const t0 = c / chunks + 0.04;
        const t1 = (c + 1) / chunks - 0.04;
        if (t1 <= t0) continue;
        const midT = (t0 + t1) * 0.5;
        const midCenterX = ax + (bx - ax) * midT;
        const midCenterZ = az + (bz - az) * midT;
        if (
          midCenterX < minX + 18 ||
          midCenterX > maxX - 18 ||
          midCenterZ < minZ + 18 ||
          midCenterZ > maxZ - 18 ||
          isNearJunction(midCenterX, midCenterZ)
        ) {
          continue;
        }

        for (const side of [1, -1]) {
          // 車線入口を少し空けつつ左右に雪堤を作る
          if (rand() < 0.24) continue;
          const bankH = (isArterial ? 0.72 : 0.62) + rand() * 0.48;
          const sx0 = ax + (bx - ax) * t0 + nx * shoulderOffset * side;
          const sz0 = az + (bz - az) * t0 + nz * shoulderOffset * side;
          const sx1 = ax + (bx - ax) * t1 + nx * shoulderOffset * side;
          const sz1 = az + (bz - az) * t1 + nz * shoulderOffset * side;

          const gy0 = mapData.getElevation(sx0, sz0);
          const gy1 = mapData.getElevation(sx1, sz1);
          const inDir = side * -1; // 道側へ向く法線
          const outDir = side;

          const p0In: [number, number, number] = [sx0 + nx * inDir * halfBankW, gy0 + 0.02, sz0 + nz * inDir * halfBankW];
          const p0TopIn: [number, number, number] = [sx0 + nx * inDir * (halfBankW * 0.36), gy0 + bankH, sz0 + nz * inDir * (halfBankW * 0.36)];
          const p0TopOut: [number, number, number] = [sx0 + nx * outDir * (halfBankW * 0.36), gy0 + bankH * 0.94, sz0 + nz * outDir * (halfBankW * 0.36)];
          const p0Out: [number, number, number] = [sx0 + nx * outDir * halfBankW, gy0 - 0.05, sz0 + nz * outDir * halfBankW];

          const p1In: [number, number, number] = [sx1 + nx * inDir * halfBankW, gy1 + 0.02, sz1 + nz * inDir * halfBankW];
          const p1TopIn: [number, number, number] = [sx1 + nx * inDir * (halfBankW * 0.36), gy1 + bankH * 0.98, sz1 + nz * inDir * (halfBankW * 0.36)];
          const p1TopOut: [number, number, number] = [sx1 + nx * outDir * (halfBankW * 0.36), gy1 + bankH * 0.92, sz1 + nz * outDir * (halfBankW * 0.36)];
          const p1Out: [number, number, number] = [sx1 + nx * outDir * halfBankW, gy1 - 0.05, sz1 + nz * outDir * halfBankW];

          const segV = Math.max(1, (t1 - t0) * len / 4);
          if (side > 0) {
            pushQuad(p0In, p1In, p1TopIn, p0TopIn, 0, 0.35, 0, segV);
            pushQuad(p0TopIn, p1TopIn, p1TopOut, p0TopOut, 0.35, 0.65, 0, segV);
            pushQuad(p0TopOut, p1TopOut, p1Out, p0Out, 0.65, 1, 0, segV);
          } else {
            pushQuad(p1In, p0In, p0TopIn, p1TopIn, 0, 0.35, 0, segV);
            pushQuad(p1TopIn, p0TopIn, p0TopOut, p1TopOut, 0.35, 0.65, 0, segV);
            pushQuad(p1TopOut, p0TopOut, p0Out, p1Out, 0.65, 1, 0, segV);
          }
          bankCount++;
        }
      }
      if (bankCount >= 1400) break;
    }
    if (bankCount >= 1400) break;
  }

  if (positions.length === 0) return;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    map: snowPbr.map,
    normalMap: snowPbr.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    color: 0xd3e1f2,
    roughness: 0.93,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  scene.add(mesh);
}

function buildBoundarySnowWalls(scene: THREE.Scene, mapData: MapData): void {
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const mat = new THREE.MeshStandardMaterial({
    color: 0xb9cce3,
    roughness: 0.95,
  });
  const wallHeight = 5.5;
  const spanX = maxX - minX - 16;
  const spanZ = maxZ - minZ - 16;
  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;
  const edges: [number, number, number, number][] = [
    [centerX, minZ + 8, spanX, 4],
    [centerX, maxZ - 8, spanX, 4],
    [minX + 8, centerZ, 4, spanZ],
    [maxX - 8, centerZ, 4, spanZ],
  ];
  for (const [cx, cz, w, d] of edges) {
    const geo = new THREE.BoxGeometry(w, wallHeight, d, w > d ? 32 : 1, 1, d > w ? 32 : 1);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i) + cx;
      const vz = pos.getZ(i) + cz;
      const gy = mapData.getElevation(vx, vz);
      const localY = pos.getY(i);
      pos.setY(i, gy + localY + wallHeight * 0.35);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, 0, cz);
    scene.add(mesh);
  }
}
