import fs from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';

const ORIGIN_LAT = 43.0169;
const ORIGIN_LON = 141.3673;
const BOUNDS = {
  minX: -550,
  maxX: 650,
  minZ: -500,
  maxZ: 1100,
};
const GRID_X = 129;
const GRID_Z = 161;
const DEM_ZOOM = 15;

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
];

function decodeGsiRgb(r, g, b) {
  if (r === 128 && g === 0 && b === 0) return null;
  const x = r * 65536 + g * 256 + b;
  const signed = x >= 8388608 ? x - 16777216 : x;
  return signed * 0.01;
}

function latLonToLocal(lat, lon) {
  const cosLat = Math.cos((ORIGIN_LAT * Math.PI) / 180);
  return {
    x: (lon - ORIGIN_LON) * 111320 * cosLat,
    z: -(lat - ORIGIN_LAT) * 110540,
  };
}

function localToLatLon(x, z) {
  const cosLat = Math.cos((ORIGIN_LAT * Math.PI) / 180);
  return {
    lat: ORIGIN_LAT - z / 110540,
    lon: ORIGIN_LON + x / (111320 * cosLat),
  };
}

function latLonToTilePixel(lat, lon, zoom) {
  const n = 2 ** zoom;
  const xFloat = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const yFloat =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tileX = Math.floor(xFloat);
  const tileY = Math.floor(yFloat);
  const px = Math.min(255, Math.max(0, Math.floor((xFloat - tileX) * 256)));
  const py = Math.min(255, Math.max(0, Math.floor((yFloat - tileY) * 256)));
  return { tileX, tileY, px, py };
}

async function fetchPngTile(layer, z, x, y) {
  const url = `https://cyberjapandata.gsi.go.jp/xyz/${layer}/${z}/${x}/${y}.png`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'sumikawa-escape-map-builder/1.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return PNG.sync.read(buf);
  } catch {
    return null;
  }
}

async function buildElevationGrid() {
  console.log('国土地理院 標高タイルを取得中（澄川5条拡張エリア）...');
  const corners = [
    localToLatLon(BOUNDS.minX, BOUNDS.minZ),
    localToLatLon(BOUNDS.maxX, BOUNDS.minZ),
    localToLatLon(BOUNDS.minX, BOUNDS.maxZ),
    localToLatLon(BOUNDS.maxX, BOUNDS.maxZ),
  ];

  let minTx = Infinity;
  let maxTx = -Infinity;
  let minTy = Infinity;
  let maxTy = -Infinity;
  for (const c of corners) {
    const { tileX, tileY } = latLonToTilePixel(c.lat, c.lon, DEM_ZOOM);
    if (tileX < minTx) minTx = tileX;
    if (tileX > maxTx) maxTx = tileX;
    if (tileY < minTy) minTy = tileY;
    if (tileY > maxTy) maxTy = tileY;
  }

  const tileKeys = new Set();
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      tileKeys.add(`${tx},${ty}`);
    }
  }

  const layers = ['dem5a_png', 'dem5b_png', 'dem_png'];
  const tileCache = new Map();

  for (const key of tileKeys) {
    const [tx, ty] = key.split(',').map(Number);
    const layerPngs = [];
    for (const layer of layers) {
      const png = await fetchPngTile(layer, DEM_ZOOM, tx, ty);
      if (png) {
        console.log(`  取得成功: ${layer}/${DEM_ZOOM}/${tx}/${ty}.png`);
        layerPngs.push(png);
      }
    }
    if (layerPngs.length === 0) {
      throw new Error(`標高タイル取得失敗: ${DEM_ZOOM}/${tx}/${ty}`);
    }
    tileCache.set(key, layerPngs);
  }

  const samplePoint = (x, z) => {
    const { lat, lon } = localToLatLon(x, z);
    const { tileX, tileY, px, py } = latLonToTilePixel(lat, lon, DEM_ZOOM);
    const pngs = tileCache.get(`${tileX},${tileY}`) ?? [];
    for (const png of pngs) {
      const idx = (py * png.width + px) * 4;
      const elev = decodeGsiRgb(png.data[idx], png.data[idx + 1], png.data[idx + 2]);
      if (elev !== null) return elev;
    }
    return null;
  };

  const spanX = BOUNDS.maxX - BOUNDS.minX;
  const spanZ = BOUNDS.maxZ - BOUNDS.minZ;
  const rawGrid = new Array(GRID_X * GRID_Z).fill(null);

  for (let iz = 0; iz < GRID_Z; iz++) {
    const z = BOUNDS.minZ + (iz / (GRID_Z - 1)) * spanZ;
    for (let ix = 0; ix < GRID_X; ix++) {
      const x = BOUNDS.minX + (ix / (GRID_X - 1)) * spanX;
      rawGrid[iz * GRID_X + ix] = samplePoint(x, z);
    }
  }

  // 欠損セルがあれば近傍補完
  let missingCount = 0;
  for (let i = 0; i < rawGrid.length; i++) {
    if (rawGrid[i] === null) missingCount++;
  }
  if (missingCount > 0) {
    console.log(`  欠損標高セル ${missingCount} 点を近傍補完中...`);
    for (let pass = 0; pass < 10; pass++) {
      let remaining = 0;
      for (let iz = 0; iz < GRID_Z; iz++) {
        for (let ix = 0; ix < GRID_X; ix++) {
          const idx = iz * GRID_X + ix;
          if (rawGrid[idx] !== null) continue;
          let sum = 0;
          let cnt = 0;
          for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = ix + dx;
              const nz = iz + dz;
              if (nx >= 0 && nx < GRID_X && nz >= 0 && nz < GRID_Z) {
                const v = rawGrid[nz * GRID_X + nx];
                if (v !== null) {
                  sum += v;
                  cnt++;
                }
              }
            }
          }
          if (cnt > 0) {
            rawGrid[idx] = sum / cnt;
          } else {
            remaining++;
          }
        }
      }
      if (remaining === 0) break;
    }
  }

  const baseRaw = samplePoint(0, 0) ?? 63.18;
  const baseElevation = Number(baseRaw.toFixed(2));
  const heights = rawGrid.map((h) => Number(((h ?? baseElevation) - baseElevation).toFixed(2)));
  const minH = Math.min(...heights);
  const maxH = Math.max(...heights);
  console.log(`標高グリッド完了: 基準標高=${baseElevation}m, 相対最小=${minH}m, 相対最大=${maxH}m`);

  return {
    gridX: GRID_X,
    gridZ: GRID_Z,
    bounds: BOUNDS,
    baseElevation,
    heights,
  };
}

async function fetchOverpassData() {
  const sw = localToLatLon(BOUNDS.minX - 40, BOUNDS.maxZ + 40);
  const ne = localToLatLon(BOUNDS.maxX + 40, BOUNDS.minZ - 40);
  const bbox = `${sw.lat.toFixed(6)},${sw.lon.toFixed(6)},${ne.lat.toFixed(6)},${ne.lon.toFixed(6)}`;

  const query = `
[out:json][timeout:60];
(
  way["highway"](${bbox});
  way["building"](${bbox});
  way["railway"](${bbox});
  node["railway"="station"](${bbox});
  way["waterway"](${bbox});
  way["leisure"="park"](${bbox});
  node["shop"](${bbox});
  node["amenity"](${bbox});
  way["shop"](${bbox});
  way["amenity"](${bbox});
);
out body;
>;
out skel qt;
`.trim();

  for (const endpoint of OVERPASS_ENDPOINTS) {
    console.log(`Overpass API 問い合わせ中: ${endpoint}`);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': 'sumikawa-escape-map-builder/1.0',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(65000),
      });
      if (!res.ok) {
        console.warn(`  HTTP ${res.status} (${endpoint})`);
        continue;
      }
      const json = await res.json();
      if (json && Array.isArray(json.elements) && json.elements.length > 0) {
        console.log(`  Overpass 要素取得成功: ${json.elements.length} 件`);
        return json;
      }
    } catch (err) {
      console.warn(`  通信エラー (${endpoint}):`, err.message);
    }
  }
  throw new Error('すべての Overpass API エンドポイントからのデータ取得に失敗しました');
}

function estimateBuildingHeight(tags, area) {
  if (tags.height) {
    const parsed = parseFloat(String(tags.height).replace(/[^\d.]/g, ''));
    if (Number.isFinite(parsed) && parsed >= 2.5 && parsed <= 120) {
      return Number(parsed.toFixed(1));
    }
  }
  if (tags['building:levels']) {
    const lv = parseFloat(String(tags['building:levels']));
    if (Number.isFinite(lv) && lv >= 1 && lv <= 40) {
      return Number((lv * 3.0 + 0.5).toFixed(1));
    }
  }
  const b = tags.building || 'yes';
  const name = tags.name || '';
  if (b === 'train_station' || name.includes('澄川駅')) {
    return 9.5;
  }
  if (
    b === 'school' ||
    b === 'public' ||
    b === 'hospital' ||
    /図書館|病院|学園|センター|小学校|中学校|幼稚園|保育園/.test(name)
  ) {
    return area > 500 ? 11.5 : 9.2;
  }
  if (b === 'apartments' || b === 'dormitory') {
    return area > 340 ? 14.5 : 8.5;
  }
  if (b === 'commercial' || b === 'retail' || b === 'supermarket' || b === 'office') {
    return area > 550 ? 7.8 : 5.4;
  }
  if (b === 'garage' || b === 'shed' || b === 'carport' || b === 'hut' || area < 38) {
    return 3.1;
  }
  if (area >= 340) return 12.2;
  if (area >= 165) return 7.6; // 澄川に多い2〜3階建てアパート・ハイツ
  return 5.8 + ((Math.round(area) % 7) * 0.12); // 標準的な2階建て一戸建て (5.8〜6.5m)
}

function categorizeBuilding(tags, height, area) {
  const b = tags.building || 'yes';
  const name = tags.name || '';
  if (b === 'train_station' || name.includes('澄川駅')) return 'station';
  if (tags.amenity === 'fuel' || /ENEOS|出光|シェル|コスモ|ガソリン/i.test(name)) {
    return 'gas_station';
  }
  if (
    b === 'school' ||
    /小学校|中学校|高校|幼稚園|保育園|学園/.test(name)
  ) {
    return 'school';
  }
  if (
    b === 'public' ||
    b === 'hospital' ||
    /図書館|病院|センター/.test(name)
  ) {
    return 'public';
  }
  if (
    b === 'commercial' ||
    b === 'retail' ||
    b === 'supermarket' ||
    tags.shop ||
    tags.amenity === 'convenience'
  ) {
    return 'commercial';
  }
  if (b === 'apartments' || height >= 10.5) return 'apartments';
  if (area >= 165 || height >= 7.0) return 'low_apt';
  return 'house';
}

function polygonArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) * 0.5;
}

function classifyRoad(hw) {
  if (hw === 'primary' || hw === 'primary_link') return { type: 'primary', width: 12.0 };
  if (hw === 'secondary' || hw === 'secondary_link') return { type: 'secondary', width: 9.5 };
  if (hw === 'tertiary' || hw === 'tertiary_link') return { type: 'tertiary', width: 7.5 };
  if (hw === 'residential' || hw === 'unclassified' || hw === 'living_street') {
    return { type: 'residential', width: 5.2 };
  }
  return { type: 'footway', width: 2.8 };
}

function roundPt(v) {
  return Number(v.toFixed(2));
}

function clampX(x, pad = 2) {
  return Math.max(BOUNDS.minX + pad, Math.min(BOUNDS.maxX - pad, x));
}

function clampZ(z, pad = 2) {
  return Math.max(BOUNDS.minZ + pad, Math.min(BOUNDS.maxZ - pad, z));
}

function inBoundsPt(x, z, margin = 5) {
  return (
    x >= BOUNDS.minX - margin &&
    x <= BOUNDS.maxX + margin &&
    z >= BOUNDS.minZ - margin &&
    z <= BOUNDS.maxZ + margin
  );
}

function processOverpass(osm) {
  const nodeMap = new Map();
  for (const el of osm.elements) {
    if (el.type === 'node') {
      const local = latLonToLocal(el.lat, el.lon);
      nodeMap.set(el.id, {
        id: el.id,
        x: local.x,
        z: local.z,
        tags: el.tags || {},
      });
    }
  }

  const ALLOWED_HIGHWAYS = new Set([
    'primary',
    'primary_link',
    'secondary',
    'secondary_link',
    'tertiary',
    'tertiary_link',
    'unclassified',
    'residential',
    'living_street',
    'service',
    'pedestrian',
    'footway',
    'path',
    'steps',
    'cycleway',
    'track',
  ]);

  let stationPos = { x: 0, z: 0 };
  for (const el of osm.elements) {
    if (el.type === 'node' && el.tags?.railway === 'station' && el.tags?.name?.includes('澄川')) {
      const n = nodeMap.get(el.id);
      if (n) {
        stationPos = { x: roundPt(n.x), z: roundPt(n.z) };
        break;
      }
    }
  }

  const roads = [];
  const buildings = [];
  const subwayLines = [];
  const waterways = [];
  const parks = [];
  const schools = [];
  const landmarks = [];
  const seenLandmarkNames = new Set();

  for (const el of osm.elements) {
    if (el.type !== 'node' || !el.tags) continue;
    const n = nodeMap.get(el.id);
    if (!n || !inBoundsPt(n.x, n.z, -15)) continue;
    const name = el.tags.name || el.tags['name:ja'];
    const shop = el.tags.shop;
    const amenity = el.tags.amenity;
    if (
      name &&
      (shop ||
        amenity === 'bank' ||
        amenity === 'post_office' ||
        amenity === 'pharmacy' ||
        amenity === 'restaurant' ||
        amenity === 'cafe')
    ) {
      const key = `${name}:${Math.round(n.x / 10)}:${Math.round(n.z / 10)}`;
      if (!seenLandmarkNames.has(key)) {
        seenLandmarkNames.add(key);
        landmarks.push({
          x: roundPt(n.x),
          z: roundPt(n.z),
          name,
          kind: shop || amenity || 'shop',
        });
      }
    }
  }

  const rawRoadWays = [];
  for (const el of osm.elements) {
    if (el.type !== 'way' || !Array.isArray(el.nodes) || el.nodes.length < 2) continue;
    const tags = el.tags || {};
    const pts = [];
    for (const nid of el.nodes) {
      const n = nodeMap.get(nid);
      if (n) pts.push({ nid, x: n.x, z: n.z });
    }
    if (pts.length < 2) continue;

    if (!pts.some((p) => inBoundsPt(p.x, p.z, 8))) continue;

    if (tags.highway && ALLOWED_HIGHWAYS.has(tags.highway)) {
      const { type, width } = classifyRoad(tags.highway);
      const clipped = pts.map((p) => [roundPt(clampX(p.x, 2)), roundPt(clampZ(p.z, 2))]);
      roads.push({
        points: clipped,
        type,
        width,
        name: tags.name || undefined,
      });
      rawRoadWays.push({ pts, type });
    } else if (tags.building) {
      const poly = pts.map((p) => [roundPt(p.x), roundPt(p.z)]);
      if (
        poly.length >= 4 &&
        poly[0][0] === poly[poly.length - 1][0] &&
        poly[0][1] === poly[poly.length - 1][1]
      ) {
        poly.pop();
      }
      if (poly.length < 3) continue;
      const dedup = [];
      for (const pt of poly) {
        const prev = dedup[dedup.length - 1];
        if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.2) {
          dedup.push(pt);
        }
      }
      if (dedup.length < 3) continue;
      const area = polygonArea(dedup);
      if (area < 6) continue;

      const cx = dedup.reduce((s, p) => s + p[0], 0) / dedup.length;
      const cz = dedup.reduce((s, p) => s + p[1], 0) / dedup.length;
      if (!inBoundsPt(cx, cz, -5)) continue;

      const height = estimateBuildingHeight(tags, area);
      const category = categorizeBuilding(tags, height, area);
      const roofType =
        category === 'house' && area >= 40 && Math.abs(Math.round(cx + cz)) % 10 < 6
          ? 'gable'
          : 'flat';
      const brand =
        tags.name && (category === 'commercial' || category === 'gas_station' || category === 'public')
          ? tags.name
          : undefined;
      buildings.push({
        polygon: dedup,
        height: category === 'gas_station' ? 5.4 : roundPt(height),
        category,
        name: tags.name || undefined,
        brand,
        roofType,
        _cx: cx,
        _cz: cz,
        _area: area,
      });

      if (tags.name && (tags.shop || category === 'commercial')) {
        const key = `${tags.name}:${Math.round(cx / 10)}:${Math.round(cz / 10)}`;
        if (!seenLandmarkNames.has(key)) {
          seenLandmarkNames.add(key);
          landmarks.push({
            x: roundPt(cx),
            z: roundPt(cz),
            name: tags.name,
            kind: tags.shop || tags.amenity || 'commercial',
          });
        }
      }
    } else if (tags.railway === 'subway' || tags.railway === 'rail') {
      subwayLines.push({
        points: pts.map((p) => [roundPt(clampX(p.x, 0)), roundPt(clampZ(p.z, 0))]),
        name: tags.name || '札幌市営地下鉄南北線',
      });
    } else if (tags.waterway === 'river' || tags.waterway === 'stream' || tags.waterway === 'canal') {
      waterways.push({
        points: pts.map((p) => [roundPt(clampX(p.x, 0)), roundPt(clampZ(p.z, 0))]),
        width: tags.waterway === 'river' ? 8.0 : 4.5,
        name: tags.name || '精進川',
      });
    } else if (tags.leisure === 'park') {
      const poly = pts.map((p) => [roundPt(p.x), roundPt(p.z)]);
      if (poly.length >= 3) {
        parks.push({ polygon: poly, name: tags.name || undefined });
      }
    } else if (tags.amenity === 'school' || tags.amenity === 'kindergarten') {
      const poly = pts.map((p) => [roundPt(p.x), roundPt(p.z)]);
      if (poly.length >= 3) {
        const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
        const cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
        if (inBoundsPt(cx, cz, 20)) {
          schools.push({
            polygon: poly,
            cx: roundPt(cx),
            cz: roundPt(cz),
            name: tags.name || '澄川の学校',
          });
        }
      }
    }
  }

  const navNodes = [];
  const spatialMerge = new Map();
  const CELL = 2.5;

  function getOrCreateNode(x, z, roadType) {
    const cx = clampX(x, 14);
    const cz = clampZ(z, 14);
    const gx = Math.round(cx / CELL);
    const gz = Math.round(cz / CELL);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = spatialMerge.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (const nid of list) {
          const nd = navNodes[nid];
          if (Math.hypot(nd.x - cx, nd.z - cz) <= 2.2) {
            return nid;
          }
        }
      }
    }
    const id = navNodes.length;
    navNodes.push({
      id,
      x: roundPt(cx),
      z: roundPt(cz),
      neighbors: [],
      roadType,
    });
    const key = `${gx},${gz}`;
    if (!spatialMerge.has(key)) spatialMerge.set(key, []);
    spatialMerge.get(key).push(id);
    return id;
  }

  function addEdge(a, b) {
    if (a === b) return;
    if (!navNodes[a].neighbors.includes(b)) navNodes[a].neighbors.push(b);
    if (!navNodes[b].neighbors.includes(a)) navNodes[b].neighbors.push(a);
  }

  for (const rw of rawRoadWays) {
    const pts = rw.pts.filter((p) => inBoundsPt(p.x, p.z, -10));
    if (pts.length < 2) continue;
    for (let i = 0; i < pts.length - 1; i++) {
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const dist = Math.hypot(p2.x - p1.x, p2.z - p1.z);
      if (dist < 0.5) continue;
      const steps = Math.max(1, Math.ceil(dist / 16));
      let prevId = getOrCreateNode(p1.x, p1.z, rw.type);
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const nx = p1.x + (p2.x - p1.x) * t;
        const nz = p1.z + (p2.z - p1.z) * t;
        const curId = getOrCreateNode(nx, nz, rw.type);
        addEdge(prevId, curId);
        prevId = curId;
      }
    }
  }

  let bestStationNode = 0;
  let bestStationDist = Infinity;
  for (const n of navNodes) {
    const d = Math.hypot(n.x - stationPos.x, n.z - stationPos.z);
    if (d < bestStationDist) {
      bestStationDist = d;
      bestStationNode = n.id;
    }
  }

  const visited = new Set([bestStationNode]);
  const queue = [bestStationNode];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    for (const nb of navNodes[cur].neighbors) {
      if (!visited.has(nb)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }

  const oldToNew = new Map();
  const connectedNodes = [];
  for (const oldId of visited) {
    const newId = connectedNodes.length;
    oldToNew.set(oldId, newId);
    const src = navNodes[oldId];
    connectedNodes.push({
      id: newId,
      x: src.x,
      z: src.z,
      neighbors: [],
      roadType: src.roadType,
    });
  }
  for (const oldId of visited) {
    const newId = oldToNew.get(oldId);
    for (const nb of navNodes[oldId].neighbors) {
      const mapped = oldToNew.get(nb);
      if (mapped !== undefined && mapped !== newId) {
        connectedNodes[newId].neighbors.push(mapped);
      }
    }
  }

  // 澄川小学校・澄川中学校の実測座標フォールバック補完（OSMに敷地wayが無い場合用）
  const requiredSchools = [
    { name: '札幌市立澄川小学校', lat: 43.01301, lon: 141.370853 },
    { name: '札幌市立澄川中学校', lat: 43.007889, lon: 141.372917 },
  ];
  for (const rs of requiredSchools) {
    if (!schools.some((s) => s.name.includes(rs.name.replace('札幌市立', '')))) {
      const loc = latLonToLocal(rs.lat, rs.lon);
      if (inBoundsPt(loc.x, loc.z, 10)) {
        const cx = roundPt(loc.x);
        const cz = roundPt(loc.z);
        schools.push({
          polygon: [
            [cx - 48, cz - 42],
            [cx + 48, cz - 42],
            [cx + 48, cz + 42],
            [cx - 48, cz + 42],
          ],
          cx,
          cz,
          name: rs.name,
        });
      }
    }
  }

  function ptInPoly(px, pz, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i];
      const [xj, zj] = poly[j];
      const hit = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
      if (hit) inside = !inside;
    }
    return inside;
  }

  // 学校敷地内の建物を school カテゴリへ昇格
  for (const sc of schools) {
    for (const b of buildings) {
      if (b.category === 'station') continue;
      const inside = ptInPoly(b._cx, b._cz, sc.polygon);
      const near = Math.hypot(b._cx - sc.cx, b._cz - sc.cz) < 65;
      if (inside || (near && b._area > 220)) {
        b.category = 'school';
        b.name = sc.name;
        b.roofType = 'flat';
        b.height = b._area > 450 ? 10.8 : 9.2;
      }
    }
  }

  // 実在店舗ランドマーク（セイコーマート、マックスバリュ、東光ストア、コープ等）を最寄り建物へ紐付け
  for (const lm of landmarks) {
    let bestIdx = -1;
    let bestDist = 24;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.category === 'station' || b.category === 'school') continue;
      const d = Math.hypot(b._cx - lm.x, b._cz - lm.z);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      const target = buildings[bestIdx];
      target.brand = target.brand || lm.name;
      if (lm.kind === 'fuel' || /ENEOS/i.test(lm.name)) {
        target.category = 'gas_station';
        target.height = 5.4;
        target.roofType = 'flat';
      } else if (target.category === 'house' || target.category === 'low_apt') {
        target.category = 'commercial';
        target.roofType = 'flat';
        target.height = target._area > 400 ? 7.2 : 5.4;
      }
    }
  }

  // 一時フィールドを削除
  for (const b of buildings) {
    delete b._cx;
    delete b._cz;
    delete b._area;
  }

  console.log(
    `OSM処理完了: 建物=${buildings.length}, 道路=${roads.length}, ナビノード=${connectedNodes.length}/${navNodes.length}, 南北線=${subwayLines.length}, 河川=${waterways.length}, 学校=${schools.length}, 公園=${parks.length}, 店舗ランドマーク=${landmarks.length}`
  );

  return {
    stationPos,
    buildings,
    roads,
    navNodes: connectedNodes,
    subwayLines,
    waterways,
    parks,
    schools,
    landmarks,
  };
}

async function main() {
  const elevation = await buildElevationGrid();
  const osmRaw = await fetchOverpassData();
  const mapVectors = processOverpass(osmRaw);

  const output = {
    meta: {
      originLat: ORIGIN_LAT,
      originLon: ORIGIN_LON,
      bounds: BOUNDS,
      generatedAt: new Date().toISOString(),
      source: 'GSI DEM (dem5a/dem5b/dem) + OpenStreetMap',
    },
    elevation,
    ...mapVectors,
  };

  const outPath = path.resolve(process.cwd(), 'public/data/sumikawa-map.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(output), 'utf8');
  const stat = await fs.stat(outPath);
  console.log(`出力完了: ${outPath} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
}

main().catch((err) => {
  console.error('マップデータ生成エラー:', err);
  process.exit(1);
});
