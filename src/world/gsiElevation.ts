export const ORIGIN_LAT = 43.0169;
export const ORIGIN_LON = 141.3673;

/**
 * 国土地理院 PNG 標高タイルの RGB 値から標高（m）をデコードする。
 * 無効値 (128, 0, 0) の場合は null を返す。
 */
export function decodeGsiRgb(r: number, g: number, b: number): number | null {
  if (r === 128 && g === 0 && b === 0) {
    return null;
  }
  const x = r * 65536 + g * 256 + b;
  const signed = x >= 8388608 ? x - 16777216 : x;
  return signed * 0.01;
}

/**
 * 緯度・経度を澄川駅原点のローカル平面座標 (m) に変換する。
 * +X = 東, +Z = 南 (-Z = 北)
 */
export function latLonToLocal(
  lat: number,
  lon: number,
  originLat = ORIGIN_LAT,
  originLon = ORIGIN_LON
): { x: number; z: number } {
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  const x = (lon - originLon) * 111320 * cosLat;
  const z = -(lat - originLat) * 110540;
  return { x, z };
}

/**
 * ローカル平面座標 (m) を緯度・経度に変換する。
 */
export function localToLatLon(
  x: number,
  z: number,
  originLat = ORIGIN_LAT,
  originLon = ORIGIN_LON
): { lat: number; lon: number } {
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  const lat = originLat - z / 110540;
  const lon = originLon + x / (111320 * cosLat);
  return { lat, lon };
}

/**
 * 緯度・経度を指定ズームレベルの Web メルカトルタイル番号とピクセル座標 (0..255) に変換する。
 */
export function latLonToTilePixel(
  lat: number,
  lon: number,
  zoom: number
): { tileX: number; tileY: number; px: number; py: number } {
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
