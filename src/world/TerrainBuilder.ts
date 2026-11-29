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

  // 2. 実道路リボンメッシュ（濡れ轍反射 PBR）
  const mainRoadGeos: THREE.BufferGeometry[] = [];
  const subRoadGeos: THREE.BufferGeometry[] = [];

  for (const road of mapData.raw.roads) {
    if (road.points.length < 2) continue;
    const isMain = road.type === 'primary' || road.type === 'secondary' || road.type === 'tertiary';
    const halfW = road.width * 0.5;
    const roadGeo = buildPolylineRibbon(road.points, halfW, mapData, isMain ? 0.11 : 0.08, 12);
    if (roadGeo) {
      if (isMain) mainRoadGeos.push(normalizeGeometryForMerge(roadGeo));
      else subRoadGeos.push(normalizeGeometryForMerge(roadGeo));
    }
  }

  if (mainRoadGeos.length > 0) {
    const merged = mergeGeometries(mainRoadGeos, false);
    if (merged) {
      const roadPbr = textures.getRoadPBR(true);
      const mat = new THREE.MeshStandardMaterial({
        map: roadPbr.map,
        normalMap: roadPbr.normalMap,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughnessMap: roadPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.12,
        envMapIntensity: 1.4,
      });
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    mainRoadGeos.forEach((g) => g.dispose());
  }

  if (subRoadGeos.length > 0) {
    const merged = mergeGeometries(subRoadGeos, false);
    if (merged) {
      const roadPbr = textures.getRoadPBR(false);
      const mat = new THREE.MeshStandardMaterial({
        map: roadPbr.map,
        normalMap: roadPbr.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: roadPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.06,
        envMapIntensity: 1.1,
      });
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    subRoadGeos.forEach((g) => g.dispose());
  }

  // 3. 道路脇の除雪雪山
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

function buildSnowBanks(
  scene: THREE.Scene,
  mapData: MapData,
  snowPbr: ReturnType<TextureFactory['getSnowPBR']>
): void {
  const bankTransforms: { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number }[] = [];
  let seed = 101;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  for (let i = 0; i < mapData.raw.roads.length; i++) {
    const road = mapData.raw.roads[i];
    if (road.type === 'footway') continue;
    for (let j = 0; j < road.points.length - 1; j++) {
      const [ax, az] = road.points[j];
      const [bx, bz] = road.points[j + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 12) continue;
      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = -(bz - az) / len;
      const nz = (bx - ax) / len;
      const side = rand() < 0.5 ? 1 : -1;
      const offset = road.width * 0.5 + 1.05;
      const mx = (ax + bx) * 0.5 + nx * offset * side;
      const mz = (az + bz) * 0.5 + nz * offset * side;
      if (mx < minX + 18 || mx > maxX - 18 || mz < minZ + 18 || mz > maxZ - 18) continue;
      if (bankTransforms.length >= 950) break;
      bankTransforms.push({
        x: mx,
        y: mapData.getElevation(mx, mz) + 0.14,
        z: mz,
        yaw,
        sx: 1.45 + rand() * 0.85,
        sy: 0.72 + rand() * 0.75,
        sz: Math.min(len * 0.55, 5.5 + rand() * 4.5),
      });
    }
  }

  if (bankTransforms.length === 0) return;

  const geo = new THREE.SphereGeometry(0.65, 8, 6);
  const mat = new THREE.MeshStandardMaterial({
    map: snowPbr.map,
    normalMap: snowPbr.normalMap,
    color: 0xd8e5f5,
    roughness: 0.92,
  });
  const inst = new THREE.InstancedMesh(geo, mat, bankTransforms.length);
  const dummy = new THREE.Object3D();
  bankTransforms.forEach((b, idx) => {
    dummy.position.set(b.x, b.y, b.z);
    dummy.rotation.set(0, b.yaw, 0);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    inst.setMatrixAt(idx, dummy.matrix);
  });
  inst.receiveShadow = true;
  scene.add(inst);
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
