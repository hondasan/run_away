import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SumikawaMapData } from '../src/types/map';
import { MapData } from '../src/world/MapData';
import { decodeGsiRgb, latLonToLocal, latLonToTilePixel, localToLatLon } from '../src/world/gsiElevation';

describe('国土地理院標高変換・座標投影', () => {
  it('RGB 値から標高 (m) を正確にデコードできる', () => {
    expect(decodeGsiRgb(128, 0, 0)).toBeNull();
    expect(decodeGsiRgb(0, 0, 0)).toBe(0);
    expect(decodeGsiRgb(0, 24, 156)).toBeCloseTo(63.0, 2);
    expect(decodeGsiRgb(255, 255, 156)).toBeCloseTo(-1.0, 2);
  });

  it('緯度経度とローカル座標の往復変換ができる', () => {
    const local = latLonToLocal(43.0169, 141.3673);
    expect(local.x).toBeCloseTo(0, 5);
    expect(local.z).toBeCloseTo(0, 5);

    const moved = localToLatLon(350, -240);
    const back = latLonToLocal(moved.lat, moved.lon);
    expect(back.x).toBeCloseTo(350, 3);
    expect(back.z).toBeCloseTo(-240, 3);
  });

  it('Web メルカトルタイル座標が有効範囲に収まる', () => {
    const tp = latLonToTilePixel(43.0169, 141.3673, 15);
    expect(tp.tileX).toBeGreaterThan(29000);
    expect(tp.tileY).toBeGreaterThan(12000);
    expect(tp.px).toBeGreaterThanOrEqual(0);
    expect(tp.px).toBeLessThan(256);
    expect(tp.py).toBeGreaterThanOrEqual(0);
    expect(tp.py).toBeLessThan(256);
  });
});

describe('澄川全域＋澄川5条 実測マップデータ整合性', () => {
  const mapPath = path.resolve(process.cwd(), 'public/data/sumikawa-map.json');
  const raw = JSON.parse(fs.readFileSync(mapPath, 'utf8')) as SumikawaMapData;
  const mapData = new MapData(raw);

  it('129x161 の実測標高グリッドを持ち、澄川5条の高台起伏を含む', () => {
    expect(raw.elevation.gridX).toBe(129);
    expect(raw.elevation.gridZ).toBe(161);
    expect(raw.elevation.heights.length).toBe(129 * 161);
    expect(raw.elevation.bounds.maxZ).toBeGreaterThanOrEqual(1050);
    expect(raw.elevation.baseElevation).toBeGreaterThan(55);
    expect(raw.elevation.baseElevation).toBeLessThan(75);

    const minH = Math.min(...raw.elevation.heights);
    const maxH = Math.max(...raw.elevation.heights);
    expect(maxH - minH).toBeGreaterThan(25);
  });

  it('バイリニア補間標高と澄川4条・澄川5条の実座標住所ラベルが一致する', () => {
    const h0 = mapData.getElevation(0, 0);
    const h5 = mapData.getElevation(248, 739);
    expect(Number.isFinite(h0)).toBe(true);
    expect(Number.isFinite(h5)).toBe(true);
    expect(mapData.getAddressLabel(0, 0)).toBe('南区 澄川4条2丁目');
    expect(mapData.getAddressLabel(220, 240)).toBe('南区 澄川5条3丁目');
    expect(mapData.getAddressLabel(248, 739)).toBe('南区 澄川5条5丁目');
  });

  it('現在地コンテキスト（住所・通り名・最寄り施設・澄川駅距離）を取得できる', () => {
    const ctx = mapData.getLocationContext(220, 240);
    expect(ctx.address).toBe('南区 澄川5条3丁目');
    expect(ctx.stationDist).toBeGreaterThan(250);
    expect(ctx.stationDirectionLabel).toBe('北西');
    expect(ctx.nearestLandmark.length).toBeGreaterThan(2);
  });

  it('一般戸建住宅の高さが現実的な2階建てレンジにあり、実在店舗が分類されている', () => {
    const houses = raw.buildings.filter((b) => b.category === 'house');
    const sortedHeights = houses.map((h) => h.height).sort((a, b) => a - b);
    const median = sortedHeights[Math.floor(sortedHeights.length / 2)];
    expect(median).toBeGreaterThanOrEqual(5.0);
    expect(median).toBeLessThanOrEqual(7.0);

    const branded = raw.buildings.filter((b) => b.brand && (b.category === 'commercial' || b.category === 'gas_station'));
    expect(branded.length).toBeGreaterThan(10);
    expect(raw.schools.length).toBeGreaterThanOrEqual(2);
    expect(raw.schools.some((s) => s.name.includes('澄川小学校'))).toBe(true);
    expect(raw.buildings.some((b) => b.category === 'school')).toBe(true);
    expect(raw.buildings.some((b) => b.category === 'gas_station')).toBe(true);
  });

  it('拡張後の建物・道路・精進川・ナビノードが十分に含まれる', () => {
    expect(raw.buildings.length).toBeGreaterThan(2000);
    expect(raw.roads.length).toBeGreaterThan(400);
    expect(raw.navNodes.length).toBeGreaterThan(2500);
    expect(raw.waterways.length).toBeGreaterThan(0);
  });
});
