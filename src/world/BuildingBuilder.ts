import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingCategory } from '../types/map';
import type { MapData } from './MapData';
import type { TextureFactory } from './TextureFactory';

function ensureCCW(poly: [number, number][]): [number, number][] {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    area += x1 * z2 - x2 * z1;
  }
  return area < 0 ? [...poly].reverse() : poly;
}

function normalizeGeoWithColor(
  geo: THREE.BufferGeometry,
  color: THREE.Color
): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }
  const count = nonIndexed.getAttribute('position').count;
  if (!nonIndexed.getAttribute('uv')) {
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return nonIndexed;
}

function normalizeGeo(geo: THREE.BufferGeometry): THREE.BufferGeometry {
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

const HOUSE_PALETTE = [0xe2e4e8, 0xd8cbb8, 0xc9b9a6, 0x9aa4b0, 0x737d8c, 0x8f7462, 0x5c6878];
const LOW_APT_PALETTE = [0xd4d8de, 0xcabaa8, 0xa8b0ba, 0x99877d];
const APT_PALETTE = [0xc6ccd4, 0xb8aca0, 0x9199a4, 0x798291];
const COMM_PALETTE = [0xd8dde4, 0xc2c8d2, 0xb5aba0];
const PUB_PALETTE = [0xd4d8de, 0xc8c2b4];
const SCHOOL_PALETTE = [0xe4dfd4, 0xd8d3c8];

type RenderCategory = Exclude<BuildingCategory, 'station' | 'gas_station'>;

export function buildBuildings(
  scene: THREE.Scene,
  mapData: MapData,
  textures: TextureFactory
): void {
  const goal = mapData.getGoalPosition();

  const wallBatches: Record<RenderCategory, THREE.BufferGeometry[]> = {
    house: [],
    low_apt: [],
    apartments: [],
    commercial: [],
    public: [],
    school: [],
  };
  const foundationGeos: THREE.BufferGeometry[] = [];
  const snowRoofGeos: THREE.BufferGeometry[] = [];
  const metalRoofGeos: THREE.BufferGeometry[] = [];

  for (let idx = 0; idx < mapData.raw.buildings.length; idx++) {
    const b = mapData.raw.buildings[idx];
    if (b.polygon.length < 3) continue;
    const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
    const cz = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;

    // 駅とガソリンスタンドは専用ビルダーに任せる
    if (
      b.category === 'station' ||
      b.category === 'gas_station' ||
      Math.hypot(cx - goal.x, cz - goal.z) < 26
    ) {
      continue;
    }

    const poly = ensureCCW(b.polygon);
    let minGround = Infinity;
    let maxGround = -Infinity;
    for (const [px, pz] of poly) {
      const gy = mapData.getElevation(px, pz);
      if (gy < minGround) minGround = gy;
      if (gy > maxGround) maxGround = gy;
    }

    const foundationBottom = minGround - 3.2;
    const bodyBottom = maxGround + 0.45;
    const topY = maxGround + b.height;

    foundationGeos.push(normalizeGeo(createWallGeometry(poly, foundationBottom, bodyBottom, 1, 1)));

    const cat: RenderCategory = b.category;
    const palette =
      cat === 'house'
        ? HOUSE_PALETTE
        : cat === 'low_apt'
          ? LOW_APT_PALETTE
          : cat === 'apartments'
            ? APT_PALETTE
            : cat === 'commercial'
              ? COMM_PALETTE
              : cat === 'school'
                ? SCHOOL_PALETTE
                : PUB_PALETTE;
    const color = new THREE.Color(palette[idx % palette.length]);

    const wallH = Math.max(2.0, topY - bodyBottom);
    let vRepeat = 1;
    if (cat === 'low_apt' || cat === 'apartments' || cat === 'public') {
      vRepeat = Math.max(1, Math.round(wallH / 6.2));
    }

    const wallGeo = createWallGeometry(poly, bodyBottom, topY, cat === 'school' ? 12.0 : 8.2, vRepeat);
    wallBatches[cat].push(normalizeGeoWithColor(wallGeo, color));

    if (b.roofType === 'gable' && cat === 'house' && b.height >= 4.5) {
      const gable = createGableRoofGeometries(poly, cx, cz, topY);
      metalRoofGeos.push(normalizeGeo(gable.trimGeo));
      snowRoofGeos.push(normalizeGeo(gable.snowGeo));
      wallBatches.house.push(normalizeGeoWithColor(gable.gableWallGeo, color));
    } else {
      const roofShape = new THREE.Shape();
      poly.forEach(([px, pz], pIdx) => {
        const rx = cx + (px - cx) * 1.02;
        const rz = cz + (pz - cz) * 1.02;
        if (pIdx === 0) roofShape.moveTo(rx, -rz);
        else roofShape.lineTo(rx, -rz);
      });
      roofShape.closePath();

      const parapetGeo = new THREE.ExtrudeGeometry(roofShape, {
        depth: 0.32,
        bevelEnabled: false,
      });
      parapetGeo.rotateX(-Math.PI / 2);
      parapetGeo.translate(0, topY, 0);
      metalRoofGeos.push(normalizeGeo(parapetGeo));

      const snowCapGeo = new THREE.ExtrudeGeometry(roofShape, {
        depth: 0.28,
        bevelEnabled: true,
        bevelThickness: 0.14,
        bevelSize: -0.1,
        bevelSegments: 1,
      });
      snowCapGeo.rotateX(-Math.PI / 2);
      snowCapGeo.translate(0, topY + 0.3, 0);
      snowRoofGeos.push(normalizeGeo(snowCapGeo));
    }

    if (b.brand) {
      attachBuildingFasciaSign(scene, poly, topY, b.brand, textures);
    }
  }

  if (foundationGeos.length > 0) {
    const mergedFound = mergeGeometries(foundationGeos, false);
    if (mergedFound) {
      const fPbr = textures.getFoundationPBR();
      const fMat = new THREE.MeshStandardMaterial({
        map: fPbr.map,
        normalMap: fPbr.normalMap,
        roughnessMap: fPbr.roughnessMap,
        roughness: 1.0,
      });
      const mesh = new THREE.Mesh(mergedFound, fMat);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    foundationGeos.forEach((g) => g.dispose());
  }

  (['house', 'low_apt', 'apartments', 'commercial', 'public', 'school'] as const).forEach((cat) => {
    const list = wallBatches[cat];
    if (list.length === 0) return;
    const merged = mergeGeometries(list, false);
    if (merged) {
      const pbr = textures.getBuildingPBR(cat);
      const mat = new THREE.MeshStandardMaterial({
        map: pbr.map,
        normalMap: pbr.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: pbr.roughnessMap,
        roughness: 1.0,
        emissiveMap: pbr.emissiveMap,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: cat === 'commercial' ? 1.15 : 0.88,
        vertexColors: true,
        metalness: 0.08,
        envMapIntensity: 1.2,
      });
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    list.forEach((g) => g.dispose());
  });

  if (metalRoofGeos.length > 0) {
    const mergedMetal = mergeGeometries(metalRoofGeos, false);
    if (mergedMetal) {
      const metalMat = new THREE.MeshStandardMaterial({
        color: 0x2f3640,
        roughness: 0.55,
        metalness: 0.35,
      });
      scene.add(new THREE.Mesh(mergedMetal, metalMat));
    }
    metalRoofGeos.forEach((g) => g.dispose());
  }

  if (snowRoofGeos.length > 0) {
    const mergedRoofs = mergeGeometries(snowRoofGeos, false);
    if (mergedRoofs) {
      const snowPbr = textures.getSnowPBR();
      const roofMat = new THREE.MeshStandardMaterial({
        map: snowPbr.map,
        normalMap: snowPbr.normalMap,
        color: 0xdce8f8,
        roughness: 0.9,
      });
      const roofMesh = new THREE.Mesh(mergedRoofs, roofMat);
      roofMesh.receiveShadow = true;
      scene.add(roofMesh);
    }
    snowRoofGeos.forEach((g) => g.dispose());
  }
}

function createWallGeometry(
  poly: [number, number][],
  bottomY: number,
  topY: number,
  uSpan: number,
  vRepeat: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  let vertOffset = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 0.1) continue;
    const uRepeat = Math.max(1, Math.round(segLen / uSpan));

    positions.push(ax, bottomY, az, bx, bottomY, bz, bx, topY, bz, ax, topY, az);
    uvs.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
    indices.push(
      vertOffset,
      vertOffset + 2,
      vertOffset + 1,
      vertOffset,
      vertOffset + 3,
      vertOffset + 2
    );
    vertOffset += 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createGableRoofGeometries(
  poly: [number, number][],
  cx: number,
  cz: number,
  topY: number
): {
  trimGeo: THREE.BufferGeometry;
  snowGeo: THREE.BufferGeometry;
  gableWallGeo: THREE.BufferGeometry;
} {
  let longestLen = 0;
  let ux = 1;
  let uz = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const d = Math.hypot(bx - ax, bz - az);
    if (d > longestLen) {
      longestLen = d;
      ux = (bx - ax) / d;
      uz = (bz - az) / d;
    }
  }
  const vx = -uz;
  const vz = ux;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [px, pz] of poly) {
    const du = (px - cx) * ux + (pz - cz) * uz;
    const dv = (px - cx) * vx + (pz - cz) * vz;
    if (du < minU) minU = du;
    if (du > maxU) maxU = du;
    if (dv < minV) minV = dv;
    if (dv > maxV) maxV = dv;
  }

  const pad = 0.35;
  minU -= pad;
  maxU += pad;
  minV -= pad;
  maxV += pad;
  const midV = (minV + maxV) * 0.5;
  const ridgeH = Math.min(2.3, Math.max(1.1, (maxV - minV) * 0.22));

  const pt = (u: number, v: number, y: number): [number, number, number] => [
    cx + ux * u + vx * v,
    y,
    cz + uz * u + vz * v,
  ];

  const p0 = pt(minU, minV, topY + 0.16);
  const p1 = pt(maxU, minV, topY + 0.16);
  const p2 = pt(maxU, midV, topY + ridgeH + 0.16);
  const p3 = pt(minU, midV, topY + ridgeH + 0.16);
  const p4 = pt(maxU, maxV, topY + 0.16);
  const p5 = pt(minU, maxV, topY + 0.16);

  const snowPos = [
    ...p0, ...p1, ...p2, ...p0, ...p2, ...p3,
    ...p3, ...p2, ...p4, ...p3, ...p4, ...p5,
  ];
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.Float32BufferAttribute(snowPos, 3));
  snowGeo.computeVertexNormals();

  const t0 = pt(minU, minV, topY - 0.02);
  const t1 = pt(maxU, minV, topY - 0.02);
  const t2 = pt(maxU, midV, topY + ridgeH - 0.02);
  const t3 = pt(minU, midV, topY + ridgeH - 0.02);
  const t4 = pt(maxU, maxV, topY - 0.02);
  const t5 = pt(minU, maxV, topY - 0.02);

  const trimPos = [
    ...t0, ...t2, ...t1, ...t0, ...t3, ...t2,
    ...t3, ...t4, ...t2, ...t3, ...t5, ...t4,
  ];
  const trimGeo = new THREE.BufferGeometry();
  trimGeo.setAttribute('position', new THREE.Float32BufferAttribute(trimPos, 3));
  trimGeo.computeVertexNormals();

  const gA0 = pt(minU + pad, minV + pad, topY);
  const gA1 = pt(minU + pad, maxV - pad, topY);
  const gA2 = pt(minU + pad, midV, topY + ridgeH);
  const gB0 = pt(maxU - pad, minV + pad, topY);
  const gB1 = pt(maxU - pad, maxV - pad, topY);
  const gB2 = pt(maxU - pad, midV, topY + ridgeH);

  const gwPos = [
    ...gA0, ...gA1, ...gA2, ...gA0, ...gA2, ...gA1,
    ...gB0, ...gB2, ...gB1, ...gB0, ...gB1, ...gB2,
  ];
  const gableWallGeo = new THREE.BufferGeometry();
  gableWallGeo.setAttribute('position', new THREE.Float32BufferAttribute(gwPos, 3));
  gableWallGeo.computeVertexNormals();

  return { trimGeo, snowGeo, gableWallGeo };
}

function attachBuildingFasciaSign(
  scene: THREE.Scene,
  poly: [number, number][],
  topY: number,
  brand: string,
  textures: TextureFactory
): void {
  // 正面（長い2辺）に電照ファサード看板を取り付け、通りから見やすくする
  const edges: { ax: number; az: number; bx: number; bz: number; len: number }[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len >= 3.5) edges.push({ ax: x1, az: z1, bx: x2, bz: z2, len });
  }
  edges.sort((a, b) => b.len - a.len);

  const tex = textures.getShopFasciaTexture(brand);
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    emissiveMap: tex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.05,
    roughness: 0.28,
  });

  for (const edge of edges.slice(0, 2)) {
    const mx = (edge.ax + edge.bx) * 0.5;
    const mz = (edge.az + edge.bz) * 0.5;
    const yaw = Math.atan2(edge.bx - edge.ax, edge.bz - edge.az);
    const nx = (edge.bz - edge.az) / edge.len;
    const nz = -(edge.bx - edge.ax) / edge.len;

    const signW = Math.min(edge.len * 0.84, 9.5);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.1, signW), mat);
    board.position.set(mx + nx * 0.22, Math.min(topY - 0.7, mapYFloorCap(topY)), mz + nz * 0.22);
    board.rotation.y = yaw;
    scene.add(board);
  }
}

function mapYFloorCap(topY: number): number {
  return topY - 0.7;
}
