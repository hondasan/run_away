import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { CollisionSystem } from '../physics/CollisionSystem';
import type { MapData } from './MapData';
import type { TextureFactory } from './TextureFactory';

export interface StationController {
  goalPosition: THREE.Vector3;
  goalRadius: number;
  update(dt: number, onTrainPass?: (distRatio: number) => void): void;
}

export function buildStationAndViaduct(
  scene: THREE.Scene,
  mapData: MapData,
  collision: CollisionSystem,
  textures: TextureFactory,
  sumikawaStationGltf?: GLTF | null
): StationController {
  const goal = mapData.getGoalPosition();
  const goalPosition = new THREE.Vector3(goal.x, goal.y, goal.z);

  // 1. 札幌市営地下鉄南北線の高架シェルター（OSMラインまたは実測通り南北軸）
  const lines =
    mapData.raw.subwayLines.length > 0
      ? mapData.raw.subwayLines
      : [{ points: [[goal.x - 14, -495], [goal.x, goal.z], [goal.x + 14, 495]] as [number, number][] }];

  const shellMat = new THREE.MeshStandardMaterial({
    color: 0x7b8999,
    roughness: 0.45,
    metalness: 0.55,
  });
  const roofShellMat = new THREE.MeshStandardMaterial({
    color: 0xd0dfef,
    roughness: 0.88,
  });
  const pierMat = new THREE.MeshStandardMaterial({
    color: 0x454d59,
    roughness: 0.85,
  });
  const slitMat = new THREE.MeshBasicMaterial({
    color: 0x2a3b4e,
  });

  // 通過電車（札幌市営地下鉄南北線 5000形イメージ・緑帯＆光る窓＆ヘッドライト）
  const trainLightGroup = new THREE.Group();
  const trainHullMat = new THREE.MeshStandardMaterial({ color: 0xc8d2de, metalness: 0.65, roughness: 0.35 });
  const trainStripeMat = new THREE.MeshBasicMaterial({ color: 0x00a650 });
  const trainWindowMat = new THREE.MeshBasicMaterial({ color: 0xffe9b3 });
  const trainHeadMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const trainBody = new THREE.Mesh(new THREE.BoxGeometry(3.1, 2.35, 24), trainHullMat);
  trainBody.position.y = 0.55;
  const stripeL = new THREE.Mesh(new THREE.BoxGeometry(3.14, 0.24, 24.02), trainStripeMat);
  stripeL.position.y = 0.3;
  const winBand = new THREE.Mesh(new THREE.BoxGeometry(3.15, 0.62, 22.4), trainWindowMat);
  winBand.position.y = 0.85;
  const headL = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.3, 0.12), trainHeadMat);
  headL.position.set(-0.75, 0.2, 12.02);
  const headR = headL.clone();
  headR.position.x = 0.75;
  trainLightGroup.add(trainBody, stripeL, winBand, headL, headR);
  const trainPoint = new THREE.PointLight(0xffebb0, 0, 34, 1.5);
  trainLightGroup.add(trainPoint);
  scene.add(trainLightGroup);

  const viaductSegments: { ax: number; az: number; bx: number; bz: number; y: number }[] = [];

  for (const line of lines) {
    const pts = line.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const dist = Math.hypot(bx - ax, bz - az);
      if (dist < 4) continue;
      const yaw = Math.atan2(bx - ax, bz - az);
      const midX = (ax + bx) * 0.5;
      const midZ = (az + bz) * 0.5;
      const avgGroundY =
        (mapData.getElevation(ax, az) + mapData.getElevation(bx, bz)) * 0.5;
      const deckY = Math.max(avgGroundY + 7.2, goal.y + 7.8);

      viaductSegments.push({ ax, az, bx, bz, y: deckY + 2.2 });

      const segGroup = new THREE.Group();
      segGroup.position.set(midX, deckY, midZ);
      segGroup.rotation.y = yaw;

      // 高架床桁
      const deck = new THREE.Mesh(new THREE.BoxGeometry(8.4, 1.2, dist + 0.5), pierMat);
      segGroup.add(deck);

      // 南北線名物アルミ製シェルター外壁＋丸屋根
      const body = new THREE.Mesh(new THREE.BoxGeometry(7.8, 3.6, dist + 0.4), shellMat);
      body.position.y = 2.4;
      segGroup.add(body);

      const arch = new THREE.Mesh(
        new THREE.CylinderGeometry(3.9, 3.9, dist + 0.4, 12, 1, false, 0, Math.PI),
        roofShellMat
      );
      arch.rotation.z = Math.PI / 2;
      arch.rotation.y = Math.PI / 2;
      arch.position.y = 4.2;
      segGroup.add(arch);

      // 側面の窓スリット
      const slitL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.75, dist), slitMat);
      slitL.position.set(-3.92, 2.7, 0);
      const slitR = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.75, dist), slitMat);
      slitR.position.set(3.92, 2.7, 0);
      segGroup.add(slitL, slitR);

      scene.add(segGroup);

      // 24m ごとにコンクリート橋脚を配置（駅中心から18m以内はエントランス空間確保のため除外）
      const pierCount = Math.max(1, Math.floor(dist / 24));
      for (let p = 0; p < pierCount; p++) {
        const t = (p + 0.5) / pierCount;
        const px = ax + (bx - ax) * t;
        const pz = az + (bz - az) * t;
        if (Math.hypot(px - goal.x, pz - goal.z) < 18) continue;
        const gy = mapData.getElevation(px, pz);
        const pierH = Math.max(4, deckY - gy);
        const pier = new THREE.Mesh(new THREE.BoxGeometry(2.1, pierH, 2.1), pierMat);
        pier.position.set(px, gy + pierH * 0.5, pz);
        pier.castShadow = true;
        pier.receiveShadow = true;
        scene.add(pier);

        collision.addBoxCollider({
          minX: px - 1.15,
          maxX: px + 1.15,
          minZ: pz - 1.15,
          maxZ: pz + 1.15,
        });
      }
    }
  }

  // 2. 澄川駅エントランス（高架下・光り輝くゴール地点）
  const stationGroup = new THREE.Group();
  stationGroup.position.set(goal.x, goal.y, goal.z);

  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x3b414a,
    roughness: 0.45,
  });
  const gateMat = new THREE.MeshStandardMaterial({
    color: 0xc2cbd6,
    metalness: 0.5,
    roughness: 0.35,
  });

  // 4隅の太い支柱のコライダー（中央は開放してどこからでも駆け込めるようにする）
  const colOffsets: [number, number][] = [
    [-7.7, -7.7],
    [7.7, -7.7],
    [-7.7, 7.7],
    [7.7, 7.7],
  ];
  for (const [cx, cz] of colOffsets) {
    collision.addBoxCollider({
      minX: goal.x + cx - 0.55,
      maxX: goal.x + cx + 0.55,
      minZ: goal.z + cz - 0.55,
      maxZ: goal.z + cz + 0.55,
    });
  }

  if (sumikawaStationGltf) {
    const model = sumikawaStationGltf.scene.clone(true);
    model.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const m = child as THREE.Mesh;
        m.receiveShadow = true;
        if (!m.name.includes('Glass')) m.castShadow = true;
      }
    });
    stationGroup.add(model);
  } else {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(16, 0.35, 16), floorMat);
    floor.position.y = 0.15;
    floor.receiveShadow = true;
    stationGroup.add(floor);

    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0x26323d,
      roughness: 0.5,
    });
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(16.5, 0.5, 16.5), canopyMat);
    canopy.position.y = 4.6;
    stationGroup.add(canopy);

    for (const [cx, cz] of colOffsets) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.9, 4.6, 0.9), pierMat);
      col.position.set(cx, 2.3, cz);
      stationGroup.add(col);
    }

    const gateLedMat = new THREE.MeshBasicMaterial({ color: 0x27e87a });
    for (let gx = -3.0; gx <= 3.0; gx += 1.5) {
      const gate = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.05, 1.6), gateMat);
      gate.position.set(gx, 0.7, 0);
      stationGroup.add(gate);
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.25), gateLedMat);
      led.position.set(gx, 1.24, 0);
      stationGroup.add(led);
    }

    const tactileMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.6 });
    for (const tz of [-4.2, 4.2]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.04, 0.42), tactileMat);
      strip.position.set(0, 0.34, tz);
      stationGroup.add(strip);
    }
    const centerGuide = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 8.4), tactileMat);
    centerGuide.position.set(-1.5, 0.34, 0);
    stationGroup.add(centerGuide);

    const ticketBodyMat = new THREE.MeshStandardMaterial({ color: 0x2b3646, metalness: 0.45, roughness: 0.4 });
    const ticketScreenMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
    for (let i = 0; i < 3; i++) {
      const tm = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.65, 0.95), ticketBodyMat);
      tm.position.set(-6.4, 1.05, -2.4 + i * 1.15);
      const scr = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.45, 0.65), ticketScreenMat);
      scr.position.set(-6.05, 1.28, -2.4 + i * 1.15);
      stationGroup.add(tm, scr);
    }

    // 澄川駅前バス乗り場・屋根付き待合シェルター（駅東側広場）
    const shelterX = goal.x + 11.2;
    const shelterZ = goal.z + 4.8;
    const shelterGroundY = mapData.getElevation(shelterX, shelterZ);
    const busShelter = new THREE.Group();
    busShelter.position.set(shelterX, shelterGroundY, shelterZ);
    const shelterSteelMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.45 });
    const shelterGlassMat = new THREE.MeshStandardMaterial({
      color: 0x93c5fd,
      transparent: true,
      opacity: 0.35,
      roughness: 0.2,
    });
    const shelterRoof = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.18, 5.2), roofShellMat);
    shelterRoof.position.set(0, 2.55, 0);
    const backPanel = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.3, 4.8), shelterGlassMat);
    backPanel.position.set(-0.95, 1.25, 0);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.48, 3.6), gateMat);
    bench.position.set(-0.45, 0.28, 0);
    for (const pz of [-2.2, 2.2]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.55, 0.14), shelterSteelMat);
      post.position.set(-0.95, 1.28, pz);
      busShelter.add(post);
    }
    busShelter.add(shelterRoof, backPanel, bench);
    scene.add(busShelter);
  }

  // 東側ロータリー バス停標識（CanvasTexture で時刻・事業者名入り）
  const busStopGroundY = mapData.getElevation(goal.x + 11.95, goal.z + 7.55);
  const busTex = textures.getBusStopSignTexture('澄川駅前', 'jotetsu');
  const busPoleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.45 });
  const busPole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.4, 8), busPoleMat);
  busPole.position.set(goal.x + 11.95, busStopGroundY + 1.2, goal.z + 7.55);
  const busHead = new THREE.Mesh(
    new THREE.BoxGeometry(0.66, 0.66, 0.08),
    new THREE.MeshStandardMaterial({
      map: busTex,
      emissiveMap: busTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.65,
    })
  );
  busHead.rotation.y = Math.PI / 2;
  busHead.position.set(goal.x + 11.95, busStopGroundY + 2.35, goal.z + 7.55);
  scene.add(busPole, busHead);

  // 南北線路線図パネル（西側エッジ沿い）
  const routeTex = textures.getStationRouteMapTexture();
  const routeBoard = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 1.15, 3.3),
    new THREE.MeshStandardMaterial({
      map: routeTex,
      emissiveMap: routeTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.85,
      roughness: 0.25,
    })
  );
  routeBoard.position.set(-6.35, 2.75, -1.25);
  stationGroup.add(routeBoard);

  // 北口 / 南口 / 西口 出口案内サイン
  const exitConfigs: [string, number, number, number, number][] = [
    ['澄川駅 北口', 0, 3.75, -8.35, Math.PI],
    ['澄川駅 南口', 0, 3.75, 8.35, 0],
    ['澄川駅 西口', -8.35, 3.75, 2.8, -Math.PI / 2],
  ];
  for (const [label, ex, ey, ez, rotY] of exitConfigs) {
    const exitTex = textures.getStationExitSignTexture(label);
    const exMesh = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 0.65, 0.12),
      new THREE.MeshStandardMaterial({
        map: exitTex,
        emissiveMap: exitTex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.8,
        roughness: 0.28,
      })
    );
    exMesh.position.set(ex, ey, ez);
    exMesh.rotation.y = rotY;
    stationGroup.add(exMesh);
  }

  // 駅東西南北の 4 面に「N 澄川駅」電照看板を掲げ、どの方向から逃げても見えるようにする
  const signTex = textures.getStationSignTexture();
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    emissiveMap: signTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.15,
    roughness: 0.25,
  });
  const signPlacements: [number, number, number, number][] = [
    [0, 5.25, -8.85, Math.PI],
    [0, 5.25, 8.85, 0],
    [-8.85, 5.25, 0, -Math.PI / 2],
    [8.85, 5.25, 0, Math.PI / 2],
  ];
  for (const [sx, sy, sz, rotY] of signPlacements) {
    const sign = new THREE.Mesh(new THREE.BoxGeometry(6.8, 2.0, 0.28), signMat);
    sign.position.set(sx, sy, sz);
    sign.rotation.y = rotY;
    stationGroup.add(sign);
  }

  // 高架上に大きく光る地下鉄「N」ランドマークタワーサイン（雪霧の中で微かに方角の手がかりになる）
  const beaconPole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 6, 8), pierMat);
  beaconPole.position.set(0, 12.6, 0);
  stationGroup.add(beaconPole);
  const beaconBox = new THREE.Mesh(
    new THREE.BoxGeometry(3.2, 3.2, 3.2),
    new THREE.MeshBasicMaterial({ color: 0x20a85a })
  );
  beaconBox.position.set(0, 15.6, 0);
  stationGroup.add(beaconBox);

  // 駅の暖かい室内光（コンコース照明＆ロータリー照明）
  const stationLight = new THREE.PointLight(0xeef7ff, 68, 48, 1.4);
  stationLight.position.set(0, 4.3, 0);
  stationGroup.add(stationLight);

  const warmEntryLight = new THREE.PointLight(0x8ff5b8, 32, 38, 1.5);
  warmEntryLight.position.set(0, 5.5, 0);
  stationGroup.add(warmEntryLight);

  scene.add(stationGroup);

  // 通過電車アニメーション状態
  let trainTimer = 18;
  let trainActive = false;
  let trainProgress = 0;

  return {
    goalPosition,
    goalRadius: 7.0,
    update(dt: number, onTrainPass?: (distRatio: number) => void) {
      if (viaductSegments.length === 0) {
        trainLightGroup.visible = false;
        return;
      }

      if (!trainActive) {
        trainTimer -= dt;
        trainLightGroup.visible = false;
        trainPoint.intensity = 0;
        if (trainTimer <= 0) {
          trainActive = true;
          trainProgress = 0;
          trainTimer = 32 + Math.random() * 24;
        }
        return;
      }

      trainProgress += dt * 0.14;
      if (trainProgress >= 1) {
        trainActive = false;
        trainLightGroup.visible = false;
        trainPoint.intensity = 0;
        return;
      }

      trainLightGroup.visible = true;
      trainPoint.intensity = 18;
      const totalSegs = viaductSegments.length;
      const segFloat = trainProgress * totalSegs;
      const idx = Math.min(totalSegs - 1, Math.floor(segFloat));
      const localT = segFloat - idx;
      const seg = viaductSegments[idx];

      const tx = seg.ax + (seg.bx - seg.ax) * localT;
      const tz = seg.az + (seg.bz - seg.az) * localT;
      trainLightGroup.position.set(tx, seg.y, tz);
      trainLightGroup.rotation.y = Math.atan2(seg.bx - seg.ax, seg.bz - seg.az);

      if (onTrainPass) {
        onTrainPass(Math.sin(trainProgress * Math.PI));
      }
    },
  };
}
