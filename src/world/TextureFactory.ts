import * as THREE from 'three';
import type { BuildingCategory } from '../types/map';

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
}

export class TextureFactory {
  private readonly cache = new Map<string, THREE.CanvasTexture>();
  private readonly photorealBuildings = new Map<string, PBRTextureSet>();
  private readonly photorealRoads = new Map<'arterial' | 'residential', PBRTextureSet>();

  public async loadPhotorealBuildingTextures(baseUrl: string): Promise<void> {
    if (typeof Image === 'undefined') return;
    const buildingSources: [string, string][] = [
      ['house:0', `${baseUrl}textures/facade-house.jpg`],
      ['house:1', `${baseUrl}textures/facade-house-2.jpg`],
      ['house:2', `${baseUrl}textures/facade-house-3.jpg`],
      ['apartments:0', `${baseUrl}textures/facade-apartments.jpg`],
      ['apartments:1', `${baseUrl}textures/facade-apartments-2.jpg`],
      ['commercial:0', `${baseUrl}textures/facade-commercial.jpg`],
      ['commercial:1', `${baseUrl}textures/facade-commercial-2.jpg`],
      ['school:0', `${baseUrl}textures/facade-school.jpg`],
    ];
    const roadSources: ['arterial' | 'residential', string][] = [
      ['arterial', `${baseUrl}textures/road-arterial-winter.jpg`],
      ['residential', `${baseUrl}textures/road-residential-winter.jpg`],
    ];

    const loader = new THREE.ImageLoader();
    await Promise.all([
      ...buildingSources.map(async ([key, url]) => {
        try {
          const img = await loader.loadAsync(url);
          const colorSize = 1024;
          const mapSize = 512;
          const [canvas, ctx] = this.makeCanvas(colorSize, colorSize);
          ctx.drawImage(img, 0, 0, colorSize, colorSize);

          const [, sampleCtx] = this.makeCanvas(mapSize, mapSize);
          sampleCtx.drawImage(img, 0, 0, mapSize, mapSize);
          const [rCanvas, rCtx] = this.makeCanvas(mapSize, mapSize);
          const [emCanvas, emCtx] = this.makeCanvas(mapSize, mapSize);

          const srcData = sampleCtx.getImageData(0, 0, mapSize, mapSize).data;
          const rImg = rCtx.createImageData(mapSize, mapSize);
          const emImg = emCtx.createImageData(mapSize, mapSize);
          const heightData = new Float32Array(mapSize * mapSize);

          for (let i = 0; i < mapSize * mapSize; i++) {
            const p = i * 4;
            const r = srcData[p];
            const g = srcData[p + 1];
            const b = srcData[p + 2];
            const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            heightData[i] = lum;

            // ガラス窓（点灯域または暗ガラス）は滑らか、外壁材はマット
            const isWarmLit = (r > 145 && g > 100 && r - b > 28) || (r > 175 && g > 175 && b > 170 && lum > 0.72);
            const isDarkGlass = lum < 0.24 && b >= r * 0.88;
            const rough = isWarmLit || isDarkGlass ? 28 : Math.round(175 + lum * 52);
            rImg.data[p] = rough;
            rImg.data[p + 1] = rough;
            rImg.data[p + 2] = rough;
            rImg.data[p + 3] = 255;

            if (isWarmLit) {
              emImg.data[p] = Math.round(r * 0.68);
              emImg.data[p + 1] = Math.round(g * 0.62);
              emImg.data[p + 2] = Math.round(b * 0.52);
            } else {
              emImg.data[p] = 0;
              emImg.data[p + 1] = 0;
              emImg.data[p + 2] = 0;
            }
            emImg.data[p + 3] = 255;
          }

          rCtx.putImageData(rImg, 0, 0);
          emCtx.putImageData(emImg, 0, 0);

          this.photorealBuildings.set(key, {
            map: this.toTexture(`photo_map_${key}`, canvas, 1, 1, true),
            normalMap: this.heightToNormalTexture(`photo_norm_${key}`, heightData, mapSize, mapSize, 1.55, 1, 1),
            roughnessMap: this.toTexture(`photo_rough_${key}`, rCanvas, 1, 1, false),
            emissiveMap: this.toTexture(`photo_em_${key}`, emCanvas, 1, 1, true),
          });
        } catch (err) {
          console.warn(`実写建物テクスチャ (${url}) の読み込みをスキップしました:`, err);
        }
      }),
      ...roadSources.map(async ([key, url]) => {
        try {
          const img = await loader.loadAsync(url);
          const colorSize = 1024;
          const mapSize = 512;
          const [canvas, ctx] = this.makeCanvas(colorSize, colorSize);
          ctx.drawImage(img, 0, 0, colorSize, colorSize);

          const [, sampleCtx] = this.makeCanvas(mapSize, mapSize);
          sampleCtx.drawImage(img, 0, 0, mapSize, mapSize);
          const [rCanvas, rCtx] = this.makeCanvas(mapSize, mapSize);

          const srcData = sampleCtx.getImageData(0, 0, mapSize, mapSize).data;
          const rImg = rCtx.createImageData(mapSize, mapSize);
          const heightData = new Float32Array(mapSize * mapSize);

          for (let i = 0; i < mapSize * mapSize; i++) {
            const p = i * 4;
            const r = srcData[p];
            const g = srcData[p + 1];
            const b = srcData[p + 2];
            const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            heightData[i] = lum * 0.85;

            // 濡れた轍や黒アスファルトは濡れ艶、積雪域は粗め
            const isSnow = lum > 0.52 && b >= r * 0.96;
            const rough = isSnow ? Math.round(195 + lum * 45) : Math.round(38 + lum * 120);
            rImg.data[p] = rough;
            rImg.data[p + 1] = rough;
            rImg.data[p + 2] = rough;
            rImg.data[p + 3] = 255;
          }

          rCtx.putImageData(rImg, 0, 0);
          this.photorealRoads.set(key, {
            map: this.toTexture(`photo_road_map_${key}`, canvas, 1, 1, true),
            normalMap: this.heightToNormalTexture(`photo_road_norm_${key}`, heightData, mapSize, mapSize, 2.1, 1, 1),
            roughnessMap: this.toTexture(`photo_road_rough_${key}`, rCanvas, 1, 1, false),
          });
        } catch (err) {
          console.warn(`実写路面テクスチャ (${url}) の読み込みをスキップしました:`, err);
        }
      }),
    ]);
  }

  private makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    return [canvas, ctx];
  }

  private toTexture(
    key: string,
    canvas: HTMLCanvasElement,
    repeatX = 1,
    repeatY = 1,
    srgb = true
  ): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 8;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    this.cache.set(key, tex);
    return tex;
  }

  private heightToNormalTexture(
    key: string,
    heightData: Float32Array,
    w: number,
    h: number,
    strength: number,
    repeatX = 1,
    repeatY = 1
  ): THREE.CanvasTexture {
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(w, h);
    const img = ctx.createImageData(w, h);
    const data = img.data;

    const sample = (x: number, y: number) => {
      const wx = ((x % w) + w) % w;
      const wy = ((y % h) + h) % h;
      return heightData[wy * w + wx];
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tl = sample(x - 1, y - 1);
        const t = sample(x, y - 1);
        const tr = sample(x + 1, y - 1);
        const l = sample(x - 1, y);
        const r = sample(x + 1, y);
        const bl = sample(x - 1, y + 1);
        const b = sample(x, y + 1);
        const br = sample(x + 1, y + 1);

        const dX = tr + 2 * r + br - (tl + 2 * l + bl);
        const dY = bl + 2 * b + br - (tl + 2 * t + tr);
        let nx = -dX * strength;
        let ny = -dY * strength;
        let nz = 1.0;
        const len = Math.hypot(nx, ny, nz);
        nx /= len;
        ny /= len;
        nz /= len;

        const idx = (y * w + x) * 4;
        data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return this.toTexture(key, canvas, repeatX, repeatY, false);
  }

  public getSnowPBR(): PBRTextureSet {
    const mapKey = 'snow_pbr_map';
    const normKey = 'snow_pbr_norm';
    const roughKey = 'snow_pbr_rough';
    if (this.cache.has(mapKey)) {
      return {
        map: this.cache.get(mapKey)!,
        normalMap: this.cache.get(normKey)!,
        roughnessMap: this.cache.get(roughKey)!,
      };
    }

    const S = 512;
    const [canvas, ctx] = this.makeCanvas(S, S);
    const [rCanvas, rCtx] = this.makeCanvas(S, S);
    const heightData = new Float32Array(S * S);

    const img = ctx.createImageData(S, S);
    const rImg = rCtx.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = (x / S) * Math.PI * 2;
        const v = (y / S) * Math.PI * 2;
        const drift =
          Math.sin(u * 2 + Math.cos(v * 2) * 0.8) * 0.5 +
          Math.sin(v * 5 + u * 2) * 0.25 +
          Math.cos(u * 9 - v * 7) * 0.12;
        const grain = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
        const n = 0.5 + drift * 0.35 + (grain - 0.5) * 0.14;
        heightData[y * S + x] = n;

        const base = Math.max(175, Math.min(242, Math.round(205 + drift * 18 + (grain - 0.5) * 14)));
        const idx = (y * S + x) * 4;
        img.data[idx] = Math.min(255, base - 6);
        img.data[idx + 1] = Math.min(255, base + 2);
        img.data[idx + 2] = Math.min(255, base + 14);
        img.data[idx + 3] = 255;

        const sparkle = Math.abs(grain) > 0.96 ? 65 : Math.round(215 + drift * 22);
        rImg.data[idx] = sparkle;
        rImg.data[idx + 1] = sparkle;
        rImg.data[idx + 2] = sparkle;
        rImg.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return {
      map: this.toTexture(mapKey, canvas, 95, 125, true),
      normalMap: this.heightToNormalTexture(normKey, heightData, S, S, 1.8, 95, 125),
      roughnessMap: this.toTexture(roughKey, rCanvas, 95, 125, false),
    };
  }

  public getRoadPBR(kind: 'arterial' | 'residential' | 'footway' | boolean): PBRTextureSet {
    const norm: 'arterial' | 'residential' | 'footway' =
      kind === true ? 'arterial' : kind === false ? 'residential' : kind;
    if ((norm === 'arterial' || norm === 'residential') && this.photorealRoads.has(norm)) {
      return this.photorealRoads.get(norm)!;
    }

    const isMain = norm === 'arterial';
    const suffix = norm;
    const mapKey = `road_pbr_map_${suffix}`;
    const normKey = `road_pbr_norm_${suffix}`;
    const roughKey = `road_pbr_rough_${suffix}`;
    if (this.cache.has(mapKey)) {
      return {
        map: this.cache.get(mapKey)!,
        normalMap: this.cache.get(normKey)!,
        roughnessMap: this.cache.get(roughKey)!,
      };
    }

    const S = 512;
    const [canvas, ctx] = this.makeCanvas(S, S);
    const [rCanvas, rCtx] = this.makeCanvas(S, S);
    const heightData = new Float32Array(S * S);

    const img = ctx.createImageData(S, S);
    const rImg = rCtx.createImageData(S, S);

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const nx = x / S;
        const ny = y / S;
        const hash = Math.abs(Math.sin(x * 19.31 + y * 91.73) * 14375.54) % 1;
        const fine = (hash - 0.5) * 16;

        const rutDistL = Math.abs(nx - 0.31);
        const rutDistR = Math.abs(nx - 0.69);
        const inRut = Math.exp(-Math.pow(Math.min(rutDistL, rutDistR) / 0.085, 2));

        const edgeNoise = Math.sin(ny * Math.PI * 6) * 0.025 + Math.cos(ny * Math.PI * 14) * 0.012;
        const shoulderDist = Math.min(nx, 1 - nx) + edgeNoise;
        const snowMask = Math.max(0, Math.min(1, (0.17 - shoulderDist) / 0.07));

        let r = isMain ? 30 + fine : 54 + fine;
        let g = isMain ? 34 + fine : 62 + fine;
        let b = isMain ? 41 + fine : 74 + fine;
        let rough = isMain ? 145 - inRut * 108 : 195 - inRut * 120;
        let h = hash * 0.35 + (1 - inRut) * 0.2;

        if (!isMain) {
          const centerSnow = Math.max(0, 1 - Math.abs(nx - 0.5) / 0.14) * (0.45 + 0.3 * Math.sin(ny * 20));
          const mix = Math.min(0.75, centerSnow);
          r = r * (1 - mix) + 178 * mix;
          g = g * (1 - mix) + 192 * mix;
          b = b * (1 - mix) + 212 * mix;
          rough = rough * (1 - mix) + 225 * mix;
          h += mix * 0.35;
        }

        if (snowMask > 0) {
          r = r * (1 - snowMask) + 205 * snowMask;
          g = g * (1 - snowMask) + 218 * snowMask;
          b = b * (1 - snowMask) + 236 * snowMask;
          rough = rough * (1 - snowMask) + 235 * snowMask;
          h += snowMask * 0.55;
        }

        const idx = (y * S + x) * 4;
        img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
        img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
        img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
        img.data[idx + 3] = 255;

        const rv = Math.max(24, Math.min(250, Math.round(rough)));
        rImg.data[idx] = rv;
        rImg.data[idx + 1] = rv;
        rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;

        heightData[y * S + x] = h;
      }
    }
    ctx.putImageData(img, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    if (isMain) {
      ctx.fillStyle = 'rgba(218, 168, 58, 0.78)';
      for (let y = 18; y < S; y += 128) {
        ctx.fillRect(S / 2 - 5, y, 10, 74);
      }
      ctx.fillStyle = 'rgba(215, 224, 236, 0.52)';
      ctx.fillRect(88, 0, 6, S);
      ctx.fillRect(S - 94, 0, 6, S);
    }

    return {
      map: this.toTexture(mapKey, canvas, 1, 1, true),
      normalMap: this.heightToNormalTexture(normKey, heightData, S, S, 2.6, 1, 1),
      roughnessMap: this.toTexture(roughKey, rCanvas, 1, 1, false),
    };
  }

  public getSidewalkPBR(): PBRTextureSet {
    const mapKey = 'sidewalk_map';
    const normKey = 'sidewalk_norm';
    const roughKey = 'sidewalk_rough';
    if (this.cache.has(mapKey)) {
      return {
        map: this.cache.get(mapKey)!,
        normalMap: this.cache.get(normKey)!,
        roughnessMap: this.cache.get(roughKey)!,
      };
    }
    const S = 256;
    const [canvas, ctx] = this.makeCanvas(S, S);
    const [rCanvas, rCtx] = this.makeCanvas(S, S);
    const heightData = new Float32Array(S * S);

    ctx.fillStyle = '#525b68';
    ctx.fillRect(0, 0, S, S);
    rCtx.fillStyle = '#b4b4b4';
    rCtx.fillRect(0, 0, S, S);

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const g = Math.abs(Math.sin(x * 17.3 + y * 53.7) * 9143.2) % 1;
        heightData[y * S + x] = 0.55 + (g - 0.5) * 0.14;
      }
    }

    // インターロッキング／歩道ブロック目地＋薄い凍結光沢
    ctx.strokeStyle = 'rgba(22, 28, 36, 0.36)';
    ctx.lineWidth = 2;
    for (let y = 0; y < S; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(S, y);
      ctx.stroke();
    }
    for (let x = 0; x < S; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, S);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(205, 222, 240, 0.22)';
    ctx.fillRect(0, 0, 24, S);
    ctx.fillRect(S - 24, 0, 24, S);

    return {
      map: this.toTexture(mapKey, canvas, 1, 1, true),
      normalMap: this.heightToNormalTexture(normKey, heightData, S, S, 1.5, 1, 1),
      roughnessMap: this.toTexture(roughKey, rCanvas, 1, 1, false),
    };
  }

  public getFoundationPBR(): PBRTextureSet {
    const mapKey = 'foundation_map';
    const normKey = 'foundation_norm';
    const roughKey = 'foundation_rough';
    if (this.cache.has(mapKey)) {
      return {
        map: this.cache.get(mapKey)!,
        normalMap: this.cache.get(normKey)!,
        roughnessMap: this.cache.get(roughKey)!,
      };
    }
    const S = 256;
    const [canvas, ctx] = this.makeCanvas(S, S);
    const [rCanvas, rCtx] = this.makeCanvas(S, S);
    const heightData = new Float32Array(S * S);

    ctx.fillStyle = '#5c636e';
    ctx.fillRect(0, 0, S, S);
    rCtx.fillStyle = '#dcdcdc';
    rCtx.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const noise = ((Math.sin(x * 13.7 + y * 43.1) * 8191.3) % 1) * 0.14;
        heightData[y * S + x] = 0.5 + noise + (y % 64 < 3 ? -0.25 : 0);
      }
    }
    ctx.strokeStyle = 'rgba(25, 30, 38, 0.35)';
    for (let y = 0; y < S; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(S, y);
      ctx.stroke();
    }

    return {
      map: this.toTexture(mapKey, canvas, 1, 1, true),
      normalMap: this.heightToNormalTexture(normKey, heightData, S, S, 1.5, 1, 1),
      roughnessMap: this.toTexture(roughKey, rCanvas, 1, 1, false),
    };
  }

  /**
   * リアルな日本・札幌の住宅／アパート／マンション／店舗／公共施設 PBR テクスチャ。
   * v=0（下）が canvas y=S、v=1（上）が canvas y=0 に対応。
   */
  public getBuildingPBR(
    kind: Exclude<BuildingCategory, 'station' | 'gas_station'>,
    variant = 0
  ): PBRTextureSet {
    let photoKey: 'house' | 'apartments' | 'commercial' | 'school' = 'house';
    let variantCount = 3;
    if (kind === 'house') {
      photoKey = 'house';
      variantCount = 3;
    } else if (kind === 'low_apt' || kind === 'apartments') {
      photoKey = 'apartments';
      variantCount = 2;
    } else if (kind === 'commercial') {
      photoKey = 'commercial';
      variantCount = 2;
    } else {
      photoKey = 'school';
      variantCount = 1;
    }

    const vIdx = ((variant % variantCount) + variantCount) % variantCount;
    const photoSet =
      this.photorealBuildings.get(`${photoKey}:${vIdx}`) ?? this.photorealBuildings.get(`${photoKey}:0`);
    if (photoSet) {
      return photoSet;
    }

    const mapKey = `real_bldg_map_${kind}`;
    const normKey = `real_bldg_norm_${kind}`;
    const roughKey = `real_bldg_rough_${kind}`;
    const emKey = `real_bldg_em_${kind}`;
    if (this.cache.has(mapKey)) {
      return {
        map: this.cache.get(mapKey)!,
        normalMap: this.cache.get(normKey)!,
        roughnessMap: this.cache.get(roughKey)!,
        emissiveMap: this.cache.get(emKey)!,
      };
    }

    const S = 512;
    const [canvas, ctx] = this.makeCanvas(S, S);
    const [rCanvas, rCtx] = this.makeCanvas(S, S);
    const [emCanvas, emCtx] = this.makeCanvas(S, S);
    const heightData = new Float32Array(S * S);

    ctx.fillStyle =
      kind === 'house'
        ? '#d4d8de'
        : kind === 'low_apt'
          ? '#c8ced6'
          : kind === 'commercial'
            ? '#ccd2da'
            : kind === 'school'
              ? '#dbd6ca'
              : kind === 'public'
                ? '#c5ccd4'
                : '#bec4ce';
    ctx.fillRect(0, 0, S, S);

    rCtx.fillStyle = '#dcdcdc';
    rCtx.fillRect(0, 0, S, S);
    emCtx.fillStyle = '#000000';
    emCtx.fillRect(0, 0, S, S);

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const grain = ((Math.sin(x * 23.7 + y * 57.1) * 9123.4) % 1) * 0.05;
        let h = 0.65 + grain;
        if (kind === 'house' && y % 14 < 2) h = 0.25;
        else if (kind === 'low_apt' && y % 20 < 2) h = 0.24;
        else if (kind === 'apartments' && (y % 32 < 2 || x % 48 < 2)) h = 0.2;
        else if ((kind === 'commercial' || kind === 'public' || kind === 'school') && (y % 64 < 3 || x % 64 < 3)) h = 0.22;
        heightData[y * S + x] = h;
      }
    }

    ctx.strokeStyle = 'rgba(20, 26, 36, 0.16)';
    ctx.lineWidth = 1.5;
    const stepY = kind === 'house' ? 14 : kind === 'low_apt' ? 20 : 32;
    for (let y = 0; y < S; y += stepY) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(S, y);
      ctx.stroke();
    }

    const drawWindow = (
      wx: number,
      wy: number,
      ww: number,
      wh: number,
      lit: boolean,
      warm = true,
      mullion = true
    ) => {
      for (let py = Math.max(0, Math.floor(wy)); py < Math.min(S, Math.ceil(wy + wh)); py++) {
        for (let px = Math.max(0, Math.floor(wx)); px < Math.min(S, Math.ceil(wx + ww)); px++) {
          heightData[py * S + px] = 0.12;
        }
      }
      ctx.fillStyle = '#141a24';
      ctx.fillRect(wx, wy, ww, wh);
      ctx.strokeStyle = '#758294';
      ctx.lineWidth = 3;
      ctx.strokeRect(wx, wy, ww, wh);
      if (mullion) {
        ctx.fillStyle = '#4f5b6b';
        ctx.fillRect(wx + ww * 0.5 - 1.5, wy, 3, wh);
      }
      rCtx.fillStyle = '#141414';
      rCtx.fillRect(wx + 3, wy + 3, ww - 6, wh - 6);

      if (lit) {
        ctx.fillStyle = warm ? '#f7cf92' : '#bddfff';
        ctx.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
        // カーテン・室内の陰影
        ctx.fillStyle = 'rgba(22, 24, 34, 0.34)';
        ctx.fillRect(wx + 4, wy + 4, (ww - 8) * 0.35, wh - 8);
        emCtx.fillStyle = warm ? '#916734' : '#4a7096';
        emCtx.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
      }
    };

    if (kind === 'house') {
      // 札幌の標準的な2階建て一戸建て住宅（1F=下半分, 2F=上半分、壁面余白が広い）
      // 1階・2階境界の水切りモール
      ctx.fillStyle = 'rgba(35, 42, 52, 0.35)';
      ctx.fillRect(0, 252, S, 6);

      // 1階左：玄関ドア + 庇 + 玄関ポーチ灯
      ctx.fillStyle = '#2d1e18';
      ctx.fillRect(58, 326, 62, 182);
      ctx.strokeStyle = '#6f7987';
      ctx.lineWidth = 3;
      ctx.strokeRect(58, 326, 62, 182);
      // ドアの小窓スリット
      ctx.fillStyle = '#e8c284';
      ctx.fillRect(85, 344, 10, 88);
      emCtx.fillStyle = '#6b522c';
      emCtx.fillRect(85, 344, 10, 88);
      // 玄関の庇と小さなポーチ灯
      ctx.fillStyle = '#333b48';
      ctx.fillRect(46, 304, 86, 12);
      ctx.fillStyle = '#ffe5b0';
      ctx.fillRect(132, 336, 12, 16);
      emCtx.fillStyle = '#cc9f5a';
      emCtx.fillRect(132, 336, 12, 16);

      // 1階右：リビング掃き出し窓（大きめ1つ）
      drawWindow(210, 326, 164, 134, true, true, true);
      // 1階右端：勝手口・縦すべり小窓
      drawWindow(428, 340, 34, 82, false, true, false);

      // 2階：適度な間隔を空けた寝室窓 2〜3個（ビル格子に見せない）
      drawWindow(64, 78, 96, 102, false, true, true);
      drawWindow(224, 78, 96, 102, true, false, true);
      drawWindow(392, 86, 60, 94, false, true, false);
    } else if (kind === 'low_apt') {
      // 2〜3階建ての木造／軽量鉄骨アパート（1タイル=2階分、各階2部屋）
      for (let row = 0; row < 2; row++) {
        const floorBaseY = row === 0 ? 256 : 512;
        // 廊下スラブ＋手すり
        ctx.fillStyle = '#394250';
        ctx.fillRect(0, floorBaseY - 22, S, 18);
        ctx.fillStyle = '#737f91';
        ctx.fillRect(0, floorBaseY - 72, S, 4);

        for (let col = 0; col < 2; col++) {
          const ox = col * 256;
          // 玄関ドア
          ctx.fillStyle = '#353e4a';
          ctx.fillRect(ox + 34, floorBaseY - 178, 48, 156);
          // 玄関灯
          ctx.fillStyle = '#ffe5b8';
          ctx.fillRect(ox + 88, floorBaseY - 152, 10, 12);
          emCtx.fillStyle = '#997744';
          emCtx.fillRect(ox + 88, floorBaseY - 152, 10, 12);
          // 部屋窓
          drawWindow(ox + 124, floorBaseY - 166, 98, 96, (row + col) % 2 === 0, true, true);
        }
      }
    } else if (kind === 'apartments') {
      // 中高層マンション（1タイル=2階分、バルコニー手すり付き）
      const cols = 4;
      const rows = 2;
      const cellW = S / cols;
      const cellH = S / rows;
      let seed = 73;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
      };
      for (let r = 0; r < rows; r++) {
        const floorY = (r + 1) * cellH;
        // スラブ線
        ctx.fillStyle = '#343c48';
        ctx.fillRect(0, floorY - 18, S, 18);
        for (let c = 0; c < cols; c++) {
          const wx = c * cellW + 18;
          const wy = r * cellH + 46;
          const ww = cellW - 36;
          const wh = cellH - 96;
          drawWindow(wx, wy, ww, wh, rand() < 0.28, rand() < 0.72, true);
          // バルコニー手すり＋ガラスパネル
          ctx.fillStyle = 'rgba(20, 26, 36, 0.55)';
          ctx.fillRect(wx - 8, floorY - 64, ww + 16, 46);
          ctx.fillStyle = '#8b96a8';
          ctx.fillRect(wx - 8, floorY - 66, ww + 16, 5);
        }
      }
    } else if (kind === 'commercial') {
      // 1階全面ガラスショーウィンドウ店舗（コンビニ・スーパー）
      // 上半分：スッキリした店壁＋上部軒帯
      ctx.fillStyle = '#8892a0';
      ctx.fillRect(0, 210, S, 36);
      // 1階大ガラス面
      const glassY = 264;
      const glassH = 240;
      ctx.fillStyle = '#dfefff';
      ctx.fillRect(20, glassY, S - 40, glassH);
      rCtx.fillStyle = '#121212';
      rCtx.fillRect(20, glassY, S - 40, glassH);
      emCtx.fillStyle = '#8ea8bf';
      emCtx.fillRect(20, glassY, S - 40, glassH);
      // 店内陳列棚シルエット
      ctx.fillStyle = 'rgba(40, 56, 76, 0.35)';
      ctx.fillRect(36, glassY + 95, 130, 125);
      ctx.fillRect(346, glassY + 95, 130, 125);
      // 中央自動ドア枠
      ctx.strokeStyle = '#3d4756';
      ctx.lineWidth = 6;
      ctx.strokeRect(200, glassY + 12, 112, glassH - 12);
      ctx.beginPath();
      ctx.moveTo(256, glassY + 12);
      ctx.lineTo(256, glassY + glassH);
      ctx.stroke();
    } else if (kind === 'school') {
      // 日本の公立小中学校校舎（3階分：横長の連窓＋白いアルミサッシ＋一部の職員室/廊下灯）
      const rows = 3;
      const rowH = S / rows;
      for (let r = 0; r < rows; r++) {
        const y0 = r * rowH;
        // 階のスパンドレル帯
        ctx.fillStyle = '#c5bfb2';
        ctx.fillRect(0, y0 + rowH - 36, S, 36);
        for (let c = 0; c < 4; c++) {
          const wx = c * 128 + 10;
          const wy = y0 + 26;
          const ww = 108;
          const wh = rowH - 72;
          const isLit = r === 2 && c === 1; // 1F 職員室のみ薄明かり
          drawWindow(wx, wy, ww, wh, isLit, true, true);
          // 教室横サッシの追加縦桟
          ctx.fillStyle = '#adb8c7';
          ctx.fillRect(wx + ww * 0.25, wy, 2, wh);
          ctx.fillRect(wx + ww * 0.75, wy, 2, wh);
        }
      }
    } else {
      // 公共施設（図書館・病院）
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 4; c++) {
          drawWindow(c * 128 + 16, r * 256 + 64, 96, 112, r === 1 || (r === 0 && c % 2 === 0), true, true);
        }
      }
    }

    return {
      map: this.toTexture(mapKey, canvas, 1, 1, true),
      normalMap: this.heightToNormalTexture(normKey, heightData, S, S, 2.0, 1, 1),
      roughnessMap: this.toTexture(roughKey, rCanvas, 1, 1, false),
      emissiveMap: this.toTexture(emKey, emCanvas, 1, 1, true),
    };
  }

  public getShopFasciaTexture(brand: string): THREE.CanvasTexture {
    const key = `fascia_v2_${brand}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(512, 96);

    let bg = '#1e3c68';
    let band = '#ffffff';
    let textCol = '#ffffff';
    let display = brand.length > 16 ? brand.slice(0, 16) : brand;

    if (/セイコー|Seico/i.test(brand)) {
      bg = '#eb5e16';
      band = '#ffffff';
      display = 'Seicomart  セイコーマート';
    } else if (/セブン|7-Eleven/i.test(brand)) {
      bg = '#f8fafc';
      textCol = '#d92818';
      band = '#138a4b';
      display = '7-ELEVEN';
    } else if (/ファミマ|ファミリーマート|FamilyMart/i.test(brand)) {
      bg = '#ffffff';
      textCol = '#0068b7';
      band = '#00a040';
      display = 'FamilyMart';
    } else if (/ローソン|LAWSON/i.test(brand)) {
      bg = '#0c6ebd';
      band = '#ffffff';
      display = 'LAWSON';
    } else if (/マックスバリュ|MaxValu/i.test(brand)) {
      bg = '#a41b5d';
      band = '#f8d249';
      display = 'MaxValu  マックスバリュ';
    } else if (/コープ|COOP|coop/i.test(brand)) {
      bg = '#1a7d48';
      band = '#ffffff';
      display = 'coop さっぽろ';
    } else if (/東光/i.test(brand)) {
      bg = '#0f4c92';
      band = '#e63b2e';
      display = '東光ストア';
    } else if (/ツルハ|ドラッグ|サツドラ/i.test(brand)) {
      bg = '#c92626';
      band = '#ffffff';
    } else if (/純連/i.test(brand)) {
      bg = '#1b1410';
      band = '#d9a441';
      display = 'さっぽろ 純連';
    } else if (/ENEOS/i.test(brand)) {
      bg = '#f36b1c';
      band = '#ffffff';
      display = 'ENEOS';
    } else if (/郵便局/.test(brand)) {
      bg = '#f8fafc';
      textCol = '#d62828';
      band = '#d62828';
      display = `〒 ${brand}`;
    } else if (/銀行|信用/.test(brand)) {
      bg = '#124e3b';
      band = '#6ee7b7';
    } else if (/図書館/.test(brand)) {
      bg = '#594233';
      band = '#e8dcc8';
      display = '札幌市 澄川図書館';
    } else if (/病院/.test(brand)) {
      bg = '#f4f7fb';
      textCol = '#1e293b';
      band = '#dc2626';
      display = `✚ ${brand}`;
    }

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 96);
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, 512, 12);
    ctx.fillRect(0, 84, 512, 12);

    if (/セブン|7-Eleven/i.test(brand)) {
      ctx.fillStyle = '#f26522';
      ctx.fillRect(0, 0, 512, 10);
      ctx.fillStyle = '#138a4b';
      ctx.fillRect(0, 12, 512, 10);
      ctx.fillStyle = '#d92818';
      ctx.fillRect(0, 84, 512, 12);
    }

    ctx.fillStyle = textCol;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${display.length > 13 ? 30 : 38}px sans-serif`;
    ctx.fillText(display, 256, 48);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getSchoolGatePlateTexture(name: string): THREE.CanvasTexture {
    const key = `school_gate_${name}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 384);
    ctx.fillStyle = '#cbd2da';
    ctx.fillRect(0, 0, 128, 384);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 6;
    ctx.strokeRect(4, 4, 120, 376);
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.font = 'bold 26px serif';
    const chars = Array.from(name.slice(0, 11));
    const step = Math.min(32, 340 / Math.max(1, chars.length));
    chars.forEach((ch, idx) => {
      ctx.fillText(ch, 64, 34 + idx * step);
    });
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getSchoolClockTexture(): THREE.CanvasTexture {
    const key = 'school_clock';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 256);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(128, 128, 112, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 8;
    ctx.stroke();

    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = i % 3 === 0 ? 6 : 3;
      ctx.beginPath();
      ctx.moveTo(128 + Math.sin(ang) * 84, 128 - Math.cos(ang) * 84);
      ctx.lineTo(128 + Math.sin(ang) * 102, 128 - Math.cos(ang) * 102);
      ctx.stroke();
    }
    // 深夜 23:45 の針
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(128, 128);
    ctx.lineTo(116, 70);
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(128, 128);
    ctx.lineTo(52, 128);
    ctx.stroke();

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getParkSignTexture(name: string): THREE.CanvasTexture {
    const key = `park_sign_${name}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(384, 160);
    ctx.fillStyle = '#204e38';
    ctx.fillRect(0, 0, 384, 160);
    ctx.strokeStyle = '#a3825c';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 374, 150);
    ctx.fillStyle = '#d1fae5';
    ctx.textAlign = 'center';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText('札幌市 都市公園', 192, 42);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${name.length > 9 ? 30 : 36}px sans-serif`;
    ctx.fillText(name, 192, 102);
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getEneosPriceSignTexture(): THREE.CanvasTexture {
    const key = 'eneos_price';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 384);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 384);
    ctx.fillStyle = '#f36b1c';
    ctx.fillRect(0, 0, 256, 92);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText('ENEOS', 128, 62);

    const rows: [string, string, string][] = [
      ['レギュラー', '172', '#dc2626'],
      ['ハイオク', '183', '#d97706'],
      ['軽油', '150', '#16a34a'],
    ];
    rows.forEach(([label, price, col], idx) => {
      const y = 115 + idx * 84;
      ctx.fillStyle = col;
      ctx.fillRect(14, y, 228, 68);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(label, 24, y + 40);
      ctx.textAlign = 'right';
      ctx.font = 'bold 36px monospace';
      ctx.fillText(price, 232, y + 46);
    });

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getJunrenNorenTexture(): THREE.CanvasTexture {
    const key = 'junren_noren';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 128);
    ctx.fillStyle = '#991b1b';
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#1e1b18';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(85, 36);
    ctx.lineTo(85, 128);
    ctx.moveTo(171, 36);
    ctx.lineTo(171, 128);
    ctx.stroke();
    ctx.fillStyle = '#fef2f2';
    ctx.textAlign = 'center';
    ctx.font = 'bold 34px serif';
    ctx.fillText('純連', 128, 74);
    ctx.font = 'bold 16px serif';
    ctx.fillText('さっぽろ味噌らーめん', 128, 108);
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getChaserSkinPBR(): PBRTextureSet {
    const mapKey = 'chaser_skin_map';
    const normKey = 'chaser_skin_norm';
    const roughKey = 'chaser_skin_rough';
    if (this.cache.has(mapKey)) {
      return {
        map: this.cache.get(mapKey)!,
        normalMap: this.cache.get(normKey)!,
        roughnessMap: this.cache.get(roughKey)!,
      };
    }

    const S = 256;
    const [canvas, ctx] = this.makeCanvas(S, S);
    const [rCanvas, rCtx] = this.makeCanvas(S, S);
    const heightData = new Float32Array(S * S);

    const img = ctx.createImageData(S, S);
    const rImg = rCtx.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = (x / S) * Math.PI * 4;
        const v = (y / S) * Math.PI * 4;
        const vein = Math.sin(u * 2 + Math.sin(v * 3)) * Math.cos(v * 2 - Math.cos(u * 2));
        const pore = (Math.sin(x * 41.2 + y * 83.7) * 9817.1) % 1;
        heightData[y * S + x] = 0.5 + vein * 0.2 + (pore - 0.5) * 0.2;

        const idx = (y * S + x) * 4;
        img.data[idx] = Math.round(78 + vein * 12);
        img.data[idx + 1] = Math.round(82 + vein * 10);
        img.data[idx + 2] = Math.round(154 + vein * 18);
        img.data[idx + 3] = 255;

        const rv = Math.round(62 + (pore - 0.5) * 28 + vein * 16);
        rImg.data[idx] = rv;
        rImg.data[idx + 1] = rv;
        rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return {
      map: this.toTexture(mapKey, canvas, 1, 1, true),
      normalMap: this.heightToNormalTexture(normKey, heightData, S, S, 1.8, 1, 1),
      roughnessMap: this.toTexture(roughKey, rCanvas, 1, 1, false),
    };
  }

  public getHaloTexture(): THREE.CanvasTexture {
    const key = 'light_halo';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 128);
    const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255, 240, 210, 0.95)');
    grad.addColorStop(0.28, 'rgba(255, 216, 155, 0.42)');
    grad.addColorStop(0.65, 'rgba(220, 195, 165, 0.1)');
    grad.addColorStop(1, 'rgba(200, 180, 160, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getArrowFeatherTexture(): THREE.CanvasTexture {
    const key = 'arrow_feather';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 256);
    ctx.fillStyle = '#e8edf2';
    ctx.fillRect(0, 0, 128, 256);
    ctx.fillStyle = '#cc2424';
    for (let y = -128; y < 320; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(64, y + 36);
      ctx.lineTo(128, y);
      ctx.lineTo(128, y + 30);
      ctx.lineTo(64, y + 66);
      ctx.lineTo(0, y + 30);
      ctx.closePath();
      ctx.fill();
    }
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getAddressPlateTexture(address: string): THREE.CanvasTexture {
    const key = `addr_${address}`;
    if (this.cache.has(key)) return this.cache.get(key)!;

    const [canvas, ctx] = this.makeCanvas(128, 384);
    ctx.fillStyle = '#0d4a8a';
    ctx.fillRect(0, 0, 128, 384);
    ctx.strokeStyle = '#e8f1fb';
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, 116, 372);

    const parts = address.replace('南区 ', '').trim();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText('南区', 64, 48);

    ctx.fillStyle = '#e8f1fb';
    ctx.fillRect(22, 62, 84, 2);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px sans-serif';
    const chars = Array.from(parts);
    const startY = 104;
    const step = Math.min(40, 260 / Math.max(1, chars.length));
    chars.forEach((ch, idx) => {
      ctx.fillText(ch, 64, startY + idx * step);
    });

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getRoadGuideSignTexture(
    arrowChar: string,
    distanceMeters: number,
    subLabel: string
  ): THREE.CanvasTexture {
    const roundedDist = Math.max(20, Math.round(distanceMeters / 10) * 10);
    const key = `guide_${arrowChar}_${roundedDist}_${subLabel}`;
    if (this.cache.has(key)) return this.cache.get(key)!;

    const [canvas, ctx] = this.makeCanvas(512, 256);
    ctx.fillStyle = '#0b4d8c';
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = '#f2f6fc';
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, 492, 236);

    ctx.fillStyle = '#18864b';
    ctx.fillRect(32, 36, 66, 66);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 46px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', 65, 86);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText('澄川駅', 118, 86);

    ctx.fillStyle = '#dceeff';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(`${roundedDist}m`, 292, 86);

    ctx.fillStyle = '#ffd966';
    ctx.font = 'bold 68px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(arrowChar, 438, 96);

    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.fillRect(30, 128, 452, 3);

    ctx.fillStyle = '#e8f1fb';
    ctx.textAlign = 'left';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(subLabel, 34, 180);
    ctx.font = '22px sans-serif';
    ctx.fillStyle = '#b9d8f5';
    ctx.fillText('Sumikawa Sta.  南区澄川', 34, 218);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getStationSignTexture(): THREE.CanvasTexture {
    const key = 'station_sign';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(512, 160);
    ctx.fillStyle = '#10211c';
    ctx.fillRect(0, 0, 512, 160);
    ctx.strokeStyle = '#32b86d';
    ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, 500, 148);

    ctx.fillStyle = '#1fa35a';
    ctx.fillRect(24, 26, 108, 108);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 74px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', 78, 106);

    ctx.textAlign = 'left';
    ctx.font = 'bold 54px sans-serif';
    ctx.fillText('澄川駅', 154, 86);
    ctx.fillStyle = '#a8f0c6';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('SUMIKAWA STATION  出口', 156, 126);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getShopSignTexture(name: string): THREE.CanvasTexture {
    const key = `shop_${name}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 96);

    let bg = '#244b7a';
    const accent = '#ffffff';
    if (/セイコー|Seico/i.test(name)) {
      bg = '#e8611a';
    } else if (/マックスバリュ|MaxValu|イオン/i.test(name)) {
      bg = '#a61c5c';
    } else if (/コープ|COOP|coop/i.test(name)) {
      bg = '#1b7a46';
    } else if (/セブン|7-Eleven/i.test(name)) {
      bg = '#d94814';
    } else if (/ローソン|LAWSON/i.test(name)) {
      bg = '#0c6ebd';
    } else if (/ツルハ|ドラッグ|薬|サツドラ/i.test(name)) {
      bg = '#c72a2a';
    }

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 96);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 248, 88);

    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = name.length > 12 ? name.slice(0, 12) : name;
    ctx.font = `bold ${label.length > 7 ? 24 : 30}px sans-serif`;
    ctx.fillText(label, 128, 48);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getVendingTexture(): THREE.CanvasTexture {
    const key = 'vending';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 256);
    ctx.fillStyle = '#e2edf8';
    ctx.fillRect(0, 0, 128, 256);
    ctx.fillStyle = '#cbe7ff';
    ctx.fillRect(10, 14, 108, 128);
    const colors = ['#d64545', '#2c82c9', '#3fc380', '#f5ab35', '#22a7f0'];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 5; col++) {
        ctx.fillStyle = colors[(row + col) % colors.length];
        ctx.fillRect(16 + col * 20, 24 + row * 38, 14, 26);
      }
    }
    ctx.fillStyle = '#1b2838';
    ctx.fillRect(14, 186, 100, 38);
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getSnowParticleTexture(): THREE.CanvasTexture {
    const key = 'snow_particle';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(64, 64);
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.5, 'rgba(225, 238, 255, 0.72)');
    grad.addColorStop(1, 'rgba(200, 220, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getStreetNameSignTexture(roadName: string): THREE.CanvasTexture {
    const key = `street_name_${roadName}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 72);
    ctx.fillStyle = '#0d549c';
    ctx.fillRect(0, 0, 256, 72);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 4;
    ctx.strokeRect(3, 3, 250, 66);

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = roadName.length > 9 ? roadName.slice(0, 9) : roadName;
    ctx.font = `bold ${label.length > 6 ? 24 : 30}px sans-serif`;
    ctx.fillText(label, 128, 36);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getBusStopSignTexture(stopName: string, operator: 'jotetsu' | 'chuo'): THREE.CanvasTexture {
    const key = `busstop_${operator}_${stopName}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 256);

    ctx.fillStyle = '#e8eef5';
    ctx.fillRect(0, 0, 256, 256);

    const accent = operator === 'jotetsu' ? '#c81e2b' : '#14478c';
    const opLabel = operator === 'jotetsu' ? 'じょうてつバス' : '北海道中央バス';

    // 円形バス停ヘッド風デザイン
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(128, 128, 114, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 14;
    ctx.strokeStyle = accent;
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(28, 102, 200, 52);

    ctx.fillStyle = '#1e293b';
    ctx.textAlign = 'center';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText('BUS STOP', 128, 78);

    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${stopName.length > 6 ? 24 : 30}px sans-serif`;
    ctx.fillText(stopName.slice(0, 8), 128, 138);

    ctx.fillStyle = accent;
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(opLabel, 128, 194);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getStationRouteMapTexture(): THREE.CanvasTexture {
    const key = 'station_route_map';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(512, 192);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 512, 192);
    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 6;
    ctx.strokeRect(4, 4, 504, 184);

    ctx.fillStyle = '#16a34a';
    ctx.fillRect(16, 16, 480, 38);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('札幌市営地下鉄 南北線  きっぷうりば・運賃表', 26, 42);

    // 路線ライン
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(36, 106, 440, 10);

    const stations: [string, number, boolean][] = [
      ['麻生', 48, false],
      ['さっぽろ', 134, false],
      ['大通', 216, false],
      ['平岸', 298, false],
      ['澄川', 382, true],
      ['真駒内', 462, false],
    ];
    ctx.textAlign = 'center';
    for (const [name, sx, isHere] of stations) {
      ctx.fillStyle = isHere ? '#fde047' : '#ffffff';
      ctx.beginPath();
      ctx.arc(sx, 111, isHere ? 12 : 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isHere ? '#fde047' : '#cbd5e1';
      ctx.font = isHere ? 'bold 22px sans-serif' : '16px sans-serif';
      ctx.fillText(name, sx, isHere ? 156 : 152);
    }

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getStationExitSignTexture(exitLabel: string): THREE.CanvasTexture {
    const key = `station_exit_${exitLabel}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(384, 96);
    ctx.fillStyle = '#134e3a';
    ctx.fillRect(0, 0, 384, 96);
    ctx.strokeStyle = '#86efac';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 376, 88);

    ctx.fillStyle = '#fde047';
    ctx.fillRect(16, 18, 60, 60);
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('N14', 46, 60);

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(exitLabel, 92, 58);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getWindowWatcherTexture(): THREE.CanvasTexture {
    const key = 'window_watcher';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 160);

    // 淡く暖色灯りが透ける窓ガラス越しシルエット
    const bg = ctx.createRadialGradient(64, 72, 10, 64, 80, 90);
    bg.addColorStop(0, 'rgba(255, 204, 130, 0.72)');
    bg.addColorStop(0.6, 'rgba(130, 92, 48, 0.55)');
    bg.addColorStop(1, 'rgba(20, 26, 36, 0.78)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 128, 160);

    // じっと外を見つめるリアル人影（肩・首・頭部）
    ctx.fillStyle = 'rgba(8, 10, 16, 0.94)';
    ctx.beginPath();
    ctx.ellipse(64, 152, 46, 44, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(54, 86, 20, 32);
    ctx.beginPath();
    ctx.ellipse(64, 66, 20, 26, 0, 0, Math.PI * 2);
    ctx.fill();

    // カーテンの縁
    ctx.fillStyle = 'rgba(14, 18, 28, 0.65)';
    ctx.fillRect(0, 0, 16, 160);
    ctx.fillRect(112, 0, 16, 160);

    // かすかに光を反射する双眸
    ctx.fillStyle = 'rgba(220, 232, 255, 0.85)';
    ctx.fillRect(55, 62, 4, 2);
    ctx.fillRect(69, 62, 4, 2);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getPedSignalTexture(kind: 'red' | 'green'): THREE.CanvasTexture {
    const key = `ped_signal_${kind}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 128);
    ctx.fillStyle = '#0a0d12';
    ctx.fillRect(0, 0, 128, 128);

    ctx.fillStyle = kind === 'red' ? '#ff3b30' : '#10e898';
    // 頭部
    ctx.beginPath();
    ctx.arc(64, 30, 11, 0, Math.PI * 2);
    ctx.fill();

    if (kind === 'red') {
      ctx.fillRect(52, 44, 24, 36);
      ctx.fillRect(42, 46, 8, 30);
      ctx.fillRect(78, 46, 8, 30);
      ctx.fillRect(53, 80, 9, 34);
      ctx.fillRect(66, 80, 9, 34);
    } else {
      ctx.fillRect(54, 44, 20, 34);
      ctx.save();
      ctx.translate(64, 54);
      ctx.rotate(-0.45);
      ctx.fillRect(-20, -4, 18, 7);
      ctx.restore();
      ctx.save();
      ctx.translate(64, 54);
      ctx.rotate(0.5);
      ctx.fillRect(4, -4, 18, 7);
      ctx.restore();
      ctx.save();
      ctx.translate(60, 78);
      ctx.rotate(0.38);
      ctx.fillRect(-5, 0, 9, 36);
      ctx.restore();
      ctx.save();
      ctx.translate(68, 78);
      ctx.rotate(-0.45);
      ctx.fillRect(-4, 0, 9, 36);
      ctx.restore();
    }

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getEeriePosterTexture(variant: number): THREE.CanvasTexture {
    const idx = ((variant % 4) + 4) % 4;
    const key = `eerie_poster_${idx}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 192);

    ctx.fillStyle = '#c8c3b4';
    ctx.fillRect(0, 0, 128, 192);
    // 雨染み＆古い紙汚れ
    ctx.fillStyle = 'rgba(40, 34, 28, 0.24)';
    ctx.fillRect(0, 0, 128, 22);
    ctx.fillRect(0, 158, 128, 34);
    ctx.strokeStyle = '#2b2520';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, 116, 180);

    const linesList = [
      ['見ないで', '振り返るな'],
      ['夜中に', '出歩くな'],
      ['後ろに', 'いる'],
      ['澄川駅には', '戻れない'],
    ];
    const lines = linesList[idx];
    ctx.fillStyle = idx === 2 ? '#7f1d1d' : '#18181b';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 26px serif';
    ctx.fillText(lines[0], 64, 72);
    ctx.font = 'bold 22px serif';
    ctx.fillText(lines[1], 64, 116);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getSnowFootprintTexture(): THREE.CanvasTexture {
    const key = 'snow_footprint';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(128, 256);
    ctx.clearRect(0, 0, 128, 256);

    const drawFoot = (cx: number, cy: number) => {
      const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 22);
      grad.addColorStop(0, 'rgba(18, 28, 46, 0.82)');
      grad.addColorStop(0.65, 'rgba(32, 46, 72, 0.55)');
      grad.addColorStop(1, 'rgba(40, 56, 84, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 12, 24, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    drawFoot(42, 64);
    drawFoot(86, 192);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public getFlashlightCookieTexture(): THREE.CanvasTexture {
    const key = 'flashlight_cookie';
    if (this.cache.has(key)) return this.cache.get(key)!;
    const [canvas, ctx] = this.makeCanvas(256, 256);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 256, 256);

    const grad = ctx.createRadialGradient(128, 128, 6, 128, 128, 124);
    grad.addColorStop(0.0, 'rgba(255, 252, 240, 1.0)');
    grad.addColorStop(0.28, 'rgba(248, 242, 220, 0.85)');
    grad.addColorStop(0.55, 'rgba(210, 220, 238, 0.42)');
    grad.addColorStop(0.76, 'rgba(235, 240, 255, 0.52)');
    grad.addColorStop(0.84, 'rgba(160, 180, 215, 0.16)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    const tex = this.toTexture(key, canvas, 1, 1);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }
}
