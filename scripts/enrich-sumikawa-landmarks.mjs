import fs from 'node:fs/promises';
import path from 'node:path';

function polyArea(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) * 0.5;
}

function polyCenter(poly) {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  return { cx, cz };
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

async function main() {
  const mapPath = path.resolve(process.cwd(), 'public/data/sumikawa-map.json');
  const data = JSON.parse(await fs.readFile(mapPath, 'utf8'));

  const schools = [
    {
      name: '札幌市立澄川小学校',
      cx: 282,
      cz: 460,
      polygon: [
        [220, 395],
        [345, 395],
        [345, 525],
        [220, 525],
      ],
    },
    {
      name: '札幌市立澄川中学校',
      cx: 475,
      cz: 1010,
      polygon: [
        [415, 945],
        [535, 945],
        [535, 1075],
        [415, 1075],
      ],
    },
    {
      name: '札幌第二かしわ学園',
      cx: 355,
      cz: -257,
      polygon: [
        [320, -290],
        [390, -290],
        [390, -220],
        [320, -220],
      ],
    },
  ];

  let schoolCount = 0;
  let gasCount = 0;
  let publicBrandCount = 0;

  for (const b of data.buildings) {
    if (!b.polygon || b.polygon.length < 3 || b.category === 'station') continue;
    const { cx, cz } = polyCenter(b.polygon);
    const area = polyArea(b.polygon);
    const nameStr = `${b.name || ''} ${b.brand || ''}`;

    // 1. ENEOS / ガソリンスタンド分類
    if (/ENEOS|出光|シェル|コスモ|ガソリン/i.test(nameStr)) {
      b.category = 'gas_station';
      b.brand = b.name || b.brand || 'ENEOS';
      b.height = 5.4;
      b.roofType = 'flat';
      gasCount++;
      continue;
    }

    // 2. 学校敷地内の大型建物・校舎を school へ昇格
    let matchedSchool = null;
    for (const sc of schools) {
      const inside = ptInPoly(cx, cz, sc.polygon);
      const near = Math.hypot(cx - sc.cx, cz - sc.cz) < 62;
      if ((inside || near) && (area > 250 || b.category === 'public' || nameStr.includes('学園'))) {
        matchedSchool = sc;
        break;
      }
    }
    if (matchedSchool) {
      b.category = 'school';
      b.name = matchedSchool.name;
      b.roofType = 'flat';
      b.height = area > 1400 ? 11.2 : 9.4;
      schoolCount++;
      continue;
    }

    // 3. 公共施設（澄川図書館・林下病院・発達支援センター等）のブランド保持
    if (b.category === 'public' && b.name) {
      b.brand = b.brand || b.name;
      publicBrandCount++;
    }
  }

  // 4. ランドマーク一覧への図書館・病院・ENEOS補完
  const extraLandmarks = [
    { x: 110.3, z: 489.6, name: '澄川図書館', kind: 'library' },
    { x: 15.9, z: 628.0, name: '林下病院', kind: 'hospital' },
    { x: 539.5, z: 645.1, name: 'ENEOS', kind: 'fuel' },
  ];
  for (const lm of extraLandmarks) {
    if (!data.landmarks.some((x) => x.name && x.name.includes(lm.name))) {
      data.landmarks.push(lm);
    }
  }

  data.schools = schools;
  await fs.writeFile(mapPath, JSON.stringify(data), 'utf8');

  const commCount = data.buildings.filter((b) => b.category === 'commercial' && b.brand).length;
  console.log(
    `オフライン確定完了: schools=${schools.length}, school棟=${schoolCount}, gas_station=${gasCount}, publicBrand=${publicBrandCount}, commercialBrand=${commCount}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
