import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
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

const HOUSE_PALETTE = [0xf4f5f7, 0xeee8df, 0xe8e2d8, 0xd8dee6, 0xdedad4, 0xe6ddd4];
const LOW_APT_PALETTE = [0xf0f2f6, 0xe8e2da, 0xdbe0e8, 0xe3dcd6];
const APT_PALETTE = [0xedf0f5, 0xe4dfd6, 0xd8dee6, 0xcfd6e0];
const COMM_PALETTE = [0xf2f4f8, 0xe6e8ee, 0xe2dcd4];
const PUB_PALETTE = [0xedf0f4, 0xe6e0d4];
const SCHOOL_PALETTE = [0xf5f2ea, 0xece8de];

type RenderCategory = Exclude<BuildingCategory, 'station' | 'gas_station'>;

const VARIANT_COUNT: Record<RenderCategory, number> = {
  house: 3,
  low_apt: 2,
  apartments: 2,
  commercial: 2,
  public: 1,
  school: 1,
};

export function buildBuildings(
  scene: THREE.Scene,
  mapData: MapData,
  textures: TextureFactory,
  buildingPartsGltf?: GLTF | null
): void {
  const goal = mapData.getGoalPosition();
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  const CHUNKS = 4;

  const getChunkId = (cx: number, cz: number): number => {
    const ix = Math.max(0, Math.min(CHUNKS - 1, Math.floor(((cx - minX) / spanX) * CHUNKS)));
    const iz = Math.max(0, Math.min(CHUNKS - 1, Math.floor(((cz - minZ) / spanZ) * CHUNKS)));
    return iz * CHUNKS + ix;
  };

  const wallBatches = new Map<string, THREE.BufferGeometry[]>();
  const pushWallGeo = (chunkId: number, cat: RenderCategory, variant: number, geo: THREE.BufferGeometry) => {
    const key = `${chunkId}:${cat}:${variant}`;
    let arr = wallBatches.get(key);
    if (!arr) {
      arr = [];
      wallBatches.set(key, arr);
    }
    arr.push(geo);
  };
  const foundationChunks: THREE.BufferGeometry[][] = Array.from({ length: CHUNKS * CHUNKS }, () => []);
  const snowRoofChunks: THREE.BufferGeometry[][] = Array.from({ length: CHUNKS * CHUNKS }, () => []);
  const metalRoofChunks: THREE.BufferGeometry[][] = Array.from({ length: CHUNKS * CHUNKS }, () => []);
  const storeFrameGeos: THREE.BufferGeometry[] = [];
  const storeInteriorGeos: THREE.BufferGeometry[] = [];
  const storeGlassGeos: THREE.BufferGeometry[] = [];
  const storeCanopySnowGeos: THREE.BufferGeometry[] = [];
  const storeGroundGlowGeos: THREE.BufferGeometry[] = [];
  let heroShopCount = 0;

  const balconyMats: THREE.Matrix4[] = [];
  const porchMats: THREE.Matrix4[] = [];
  const tankMats: THREE.Matrix4[] = [];
  const acMats: THREE.Matrix4[] = [];
  const ventMats: THREE.Matrix4[] = [];
  const tempObj = new THREE.Object3D();
  const pushProp = (list: THREE.Matrix4[], x: number, y: number, z: number, yaw: number) => {
    tempObj.position.set(x, y, z);
    tempObj.rotation.set(0, yaw, 0);
    tempObj.scale.set(1, 1, 1);
    tempObj.updateMatrix();
    list.push(tempObj.matrix.clone());
  };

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

    const chunkId = getChunkId(cx, cz);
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

    foundationChunks[chunkId].push(normalizeGeo(createWallGeometry(poly, foundationBottom, bodyBottom, 1, 1)));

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

    const vCount = VARIANT_COUNT[cat];
    const variantIdx = idx % vCount;
    const wallGeo = createWallGeometry(poly, bodyBottom, topY, cat === 'school' ? 12.0 : 8.2, vRepeat);
    pushWallGeo(chunkId, cat, variantIdx, normalizeGeoWithColor(wallGeo, color));

    if (b.roofType === 'gable' && cat === 'house' && b.height >= 4.5) {
      const gable = createGableRoofGeometries(poly, cx, cz, topY);
      metalRoofChunks[chunkId].push(normalizeGeo(gable.trimGeo));
      snowRoofChunks[chunkId].push(normalizeGeo(gable.snowGeo));
      pushWallGeo(chunkId, 'house', variantIdx, normalizeGeoWithColor(gable.gableWallGeo, color));
    } else {
      const roofShape = new THREE.Shape();
      poly.forEach(([px, pz], pIdx) => {
        const rx = cx + (px - cx) * 1.02;
        const rz = cz + (pz - cz) * 1.02;
        if (pIdx === 0) roofShape.moveTo(rx, -rz);
        else roofShape.lineTo(rx, -rz);
      });
      roofShape.closePath();

      // フラット屋根はベベルなし単一押し出しにして頂点数・ポリゴン数を約70%削減
      const snowCapGeo = new THREE.ExtrudeGeometry(roofShape, {
        depth: 0.36,
        bevelEnabled: false,
      });
      snowCapGeo.rotateX(-Math.PI / 2);
      snowCapGeo.translate(0, topY, 0);
      snowRoofChunks[chunkId].push(normalizeGeo(snowCapGeo));

      if (buildingPartsGltf && ventMats.length < 110 && idx % 5 === 0) {
        pushProp(ventMats, cx + 0.4, topY + 0.42, cz - 0.3, (idx % 4) * (Math.PI / 2));
      }
    }

    if (buildingPartsGltf) {
      const edges: { ax: number; az: number; bx: number; bz: number; len: number; nx: number; nz: number; yaw: number }[] = [];
      for (let i = 0; i < poly.length; i++) {
        const [x1, z1] = poly[i];
        const [x2, z2] = poly[(i + 1) % poly.length];
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 3.4) continue;
        const nx = (z2 - z1) / len;
        const nz = -(x2 - x1) / len;
        edges.push({ ax: x1, az: z1, bx: x2, bz: z2, len, nx, nz, yaw: Math.atan2(nx, nz) });
      }
      edges.sort((a, b) => b.len - a.len);

      if (edges.length > 0 && (cat === 'house' || cat === 'low_apt') && porchMats.length < 100 && idx % 3 === 0) {
        const e = edges[0];
        if (e.len >= 4.2) {
          const mx = (e.ax + e.bx) * 0.5 + e.nx * 0.03;
          const mz = (e.az + e.bz) * 0.5 + e.nz * 0.03;
          const gy = mapData.getElevation(mx, mz);
          pushProp(porchMats, mx, gy, mz, e.yaw);
        }
      }

      if (edges.length > 1 && cat === 'house' && tankMats.length < 100 && idx % 3 === 1) {
        const e = edges[1];
        const mx = (e.ax + e.bx) * 0.5 + e.nx * 0.04;
        const mz = (e.az + e.bz) * 0.5 + e.nz * 0.04;
        const gy = mapData.getElevation(mx, mz);
        pushProp(tankMats, mx, gy, mz, e.yaw);
      }

      if (
        edges.length > 1 &&
        (cat === 'house' || cat === 'apartments' || cat === 'commercial') &&
        acMats.length < 120 &&
        idx % 4 === 0
      ) {
        const e = edges[edges.length > 2 ? 2 : 1];
        const mx = e.ax + (e.bx - e.ax) * 0.35 + e.nx * 0.03;
        const mz = e.az + (e.bz - e.az) * 0.35 + e.nz * 0.03;
        const gy = mapData.getElevation(mx, mz);
        pushProp(acMats, mx, gy, mz, e.yaw);
      }

      if ((cat === 'apartments' || cat === 'low_apt') && wallH >= 6.0 && balconyMats.length < 120) {
        const floors = Math.min(2, Math.floor((wallH - 2.6) / 3.0));
        for (const e of edges.slice(0, 1)) {
          if (e.len < 4.5) continue;
          const ts = e.len >= 9.0 ? [0.3, 0.7] : [0.5];
          for (const t of ts) {
            const mx = e.ax + (e.bx - e.ax) * t + e.nx * 0.02;
            const mz = e.az + (e.bz - e.az) * t + e.nz * 0.02;
            for (let fl = 0; fl < floors && balconyMats.length < 120; fl++) {
              pushProp(balconyMats, mx, bodyBottom + 2.8 + fl * 3.0, mz, e.yaw);
            }
          }
        }
      }
    }

    const isHiragishiShop = !b.brand && cat === 'commercial' && cx >= -185 && cx <= 25;
    if ((b.brand || (isHiragishiShop && heroShopCount < 16)) && wallH >= 3.0) {
      appendHeroStorefrontGeos(
        poly,
        maxGround,
        mapData,
        storeFrameGeos,
        storeInteriorGeos,
        storeGlassGeos,
        storeCanopySnowGeos,
        storeGroundGlowGeos
      );
      heroShopCount++;
    }

    if (b.brand) {
      attachBuildingFasciaSign(scene, poly, bodyBottom, topY, b.brand, textures);
    }
  }

  // マテリアルを全チャンクで共有し、4×4空間チャンクごとにメッシュ生成（フラスタムカリング有効化）
  const fPbr = textures.getFoundationPBR();
  const foundationMat = new THREE.MeshStandardMaterial({
    map: fPbr.map,
    normalMap: fPbr.normalMap,
    roughnessMap: fPbr.roughnessMap,
    roughness: 1.0,
  });
  for (const list of foundationChunks) {
    if (list.length === 0) continue;
    const mergedFound = mergeGeometries(list, false);
    if (mergedFound) {
      const mesh = new THREE.Mesh(mergedFound, foundationMat);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    list.forEach((g) => g.dispose());
  }

  const wallMatCache = new Map<string, THREE.MeshStandardMaterial>();
  for (const [key, list] of wallBatches.entries()) {
    if (list.length === 0) continue;
    const [, catStr, varStr] = key.split(':');
    const cat = catStr as RenderCategory;
    const variant = Number(varStr) || 0;
    const matKey = `${cat}:${variant}`;
    let mat = wallMatCache.get(matKey);
    if (!mat) {
      const pbr = textures.getBuildingPBR(cat, variant);
      mat = new THREE.MeshStandardMaterial({
        map: pbr.map,
        normalMap: pbr.normalMap,
        normalScale: new THREE.Vector2(0.92, 0.92),
        roughnessMap: pbr.roughnessMap,
        roughness: 1.0,
        emissiveMap: pbr.emissiveMap,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: cat === 'commercial' ? 1.24 : 0.96,
        vertexColors: true,
        metalness: 0.1,
        envMapIntensity: 1.5,
      });
      wallMatCache.set(matKey, mat);
    }
    const merged = mergeGeometries(list, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    list.forEach((g) => g.dispose());
  }

  if (storeFrameGeos.length > 0) {
    const mergedFrame = mergeGeometries(storeFrameGeos, false);
    if (mergedFrame) {
      scene.add(
        new THREE.Mesh(
          mergedFrame,
          new THREE.MeshStandardMaterial({ color: 0x1e252e, metalness: 0.72, roughness: 0.36 })
        )
      );
    }
    storeFrameGeos.forEach((g) => g.dispose());
  }
  if (storeInteriorGeos.length > 0) {
    const mergedInt = mergeGeometries(storeInteriorGeos, false);
    if (mergedInt) {
      scene.add(
        new THREE.Mesh(
          mergedInt,
          new THREE.MeshStandardMaterial({
            color: 0xffe4bd,
            emissive: new THREE.Color(0xffcf88),
            emissiveIntensity: 1.15,
            roughness: 0.5,
          })
        )
      );
    }
    storeInteriorGeos.forEach((g) => g.dispose());
  }
  if (storeGlassGeos.length > 0) {
    const mergedGlass = mergeGeometries(storeGlassGeos, false);
    if (mergedGlass) {
      scene.add(
        new THREE.Mesh(
          mergedGlass,
          new THREE.MeshStandardMaterial({
            color: 0x99bdd6,
            roughness: 0.08,
            metalness: 0.28,
            transparent: true,
            opacity: 0.44,
            envMapIntensity: 1.75,
          })
        )
      );
    }
    storeGlassGeos.forEach((g) => g.dispose());
  }
  if (storeCanopySnowGeos.length > 0) {
    const mergedSnow = mergeGeometries(storeCanopySnowGeos, false);
    if (mergedSnow) {
      scene.add(
        new THREE.Mesh(
          mergedSnow,
          new THREE.MeshStandardMaterial({ color: 0xdbe7f6, roughness: 0.92 })
        )
      );
    }
    storeCanopySnowGeos.forEach((g) => g.dispose());
  }
  if (storeGroundGlowGeos.length > 0) {
    const mergedGlow = mergeGeometries(storeGroundGlowGeos, false);
    if (mergedGlow) {
      scene.add(
        new THREE.Mesh(
          mergedGlow,
          new THREE.MeshBasicMaterial({
            color: 0xffd28e,
            transparent: true,
            opacity: 0.14,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          })
        )
      );
    }
    storeGroundGlowGeos.forEach((g) => g.dispose());
  }

  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x2f3640,
    roughness: 0.55,
    metalness: 0.35,
  });
  for (const list of metalRoofChunks) {
    if (list.length === 0) continue;
    const mergedMetal = mergeGeometries(list, false);
    if (mergedMetal) {
      scene.add(new THREE.Mesh(mergedMetal, metalMat));
    }
    list.forEach((g) => g.dispose());
  }

  const snowPbr = textures.getSnowPBR();
  const roofMat = new THREE.MeshStandardMaterial({
    map: snowPbr.map,
    normalMap: snowPbr.normalMap,
    color: 0xdce8f8,
    roughness: 0.9,
  });
  for (const list of snowRoofChunks) {
    if (list.length === 0) continue;
    const mergedRoofs = mergeGeometries(list, false);
    if (mergedRoofs) {
      const roofMesh = new THREE.Mesh(mergedRoofs, roofMat);
      roofMesh.receiveShadow = true;
      scene.add(roofMesh);
    }
    list.forEach((g) => g.dispose());
  }

  if (buildingPartsGltf) {
    const partSpecs: [string, THREE.Matrix4[]][] = [
      ['Balcony', balconyMats],
      ['PorchCanopy', porchMats],
      ['KeroseneTank', tankMats],
      ['AcUnit', acMats],
      ['RoofVent', ventMats],
    ];
    for (const [partName, matrices] of partSpecs) {
      if (matrices.length === 0) continue;
      const obj = buildingPartsGltf.scene.getObjectByName(partName);
      if (!obj || !(obj as THREE.Mesh).isMesh) continue;
      const meshObj = obj as THREE.Mesh;
      const inst = new THREE.InstancedMesh(meshObj.geometry, meshObj.material, matrices.length);
      matrices.forEach((m, i) => inst.setMatrixAt(i, m));
      inst.castShadow = false;
      inst.receiveShadow = true;
      scene.add(inst);
    }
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

function appendHeroStorefrontGeos(
  poly: [number, number][],
  baseY: number,
  mapData: MapData,
  frameGeos: THREE.BufferGeometry[],
  interiorGeos: THREE.BufferGeometry[],
  glassGeos: THREE.BufferGeometry[],
  canopySnowGeos: THREE.BufferGeometry[],
  groundGlowGeos: THREE.BufferGeometry[]
): void {
  let bestEdge: { mx: number; mz: number; len: number; nx: number; nz: number } | null = null;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 4.2) continue;
    if (!bestEdge || len > bestEdge.len) {
      const nx = (z2 - z1) / len;
      const nz = -(x2 - x1) / len;
      bestEdge = { mx: (x1 + x2) * 0.5, mz: (z1 + z2) * 0.5, len, nx, nz };
    }
  }
  if (!bestEdge) return;

  const frontY = Math.max(baseY, mapData.getElevation(bestEdge.mx, bestEdge.mz));
  const yaw = Math.atan2(bestEdge.nx, bestEdge.nz);
  const w = Math.min(bestEdge.len * 0.76, 8.6);
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const scaleOne = new THREE.Vector3(1, 1, 1);

  const pushBox = (
    target: THREE.BufferGeometry[],
    bw: number,
    bh: number,
    bd: number,
    lx: number,
    ly: number,
    lz: number
  ) => {
    const g = new THREE.BoxGeometry(bw, bh, bd);
    const wx = bestEdge.mx + Math.cos(yaw) * lx + Math.sin(yaw) * lz;
    const wz = bestEdge.mz - Math.sin(yaw) * lx + Math.cos(yaw) * lz;
    mat4.compose(new THREE.Vector3(wx, frontY + ly, wz), quat, scaleOne);
    g.applyMatrix4(mat4);
    target.push(normalizeGeo(g));
  };

  // 奥側の暖かい店内照明＋商品棚シルエット風バックボード
  pushBox(interiorGeos, w - 0.36, 2.35, 0.08, 0, 1.48, 0.08);
  // 外側ショーウィンドウガラス
  pushBox(glassGeos, w - 0.24, 2.42, 0.05, 0, 1.48, 0.16);
  // アルミサッシ上下枠＆左右柱＆自動ドア枠
  pushBox(frameGeos, w, 0.18, 0.22, 0, 0.18, 0.16);
  pushBox(frameGeos, w, 0.16, 0.24, 0, 2.74, 0.16);
  pushBox(frameGeos, 0.12, 2.65, 0.22, -w * 0.48, 1.45, 0.16);
  pushBox(frameGeos, 0.12, 2.65, 0.22, w * 0.48, 1.45, 0.16);
  pushBox(frameGeos, 0.1, 2.65, 0.22, -0.78, 1.45, 0.17);
  pushBox(frameGeos, 0.1, 2.65, 0.22, 0.78, 1.45, 0.17);
  // 庇（ひさし）本体＋庇上の積雪＋店先雪面への暖色光漏れ反射
  pushBox(frameGeos, w + 0.3, 0.16, 1.15, 0, 2.9, 0.58);
  pushBox(canopySnowGeos, w + 0.22, 0.12, 1.05, 0, 3.04, 0.56);
  pushBox(groundGlowGeos, w + 0.6, 0.04, 2.6, 0, 0.16, 1.45);
}

function attachBuildingFasciaSign(
  scene: THREE.Scene,
  poly: [number, number][],
  bodyBottom: number,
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

  const signY = Math.min(topY - 0.7, bodyBottom + 3.45);
  for (const edge of edges.slice(0, 2)) {
    const mx = (edge.ax + edge.bx) * 0.5;
    const mz = (edge.az + edge.bz) * 0.5;
    const yaw = Math.atan2(edge.bx - edge.ax, edge.bz - edge.az);
    const nx = (edge.bz - edge.az) / edge.len;
    const nz = -(edge.bx - edge.ax) / edge.len;

    const signW = Math.min(edge.len * 0.84, 9.5);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.1, signW), mat);
    board.position.set(mx + nx * 0.22, signY, mz + nz * 0.22);
    board.rotation.y = yaw;
    scene.add(board);
  }
}
