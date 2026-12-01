import * as THREE from 'three';

/**
 * 逃走者が装着する「手作り段ボール風・青鬼お面」コスチュームを生成する。
 * 仲間AI鬼は仲間の鬼と誤認するが、人間鬼が見ると背が低くお面でバレバレな面白い見た目。
 */
export function createWornDisguiseGroup(): THREE.Group {
  const root = new THREE.Group();
  root.visible = false;

  // お面本体グループ（頭高さ y = 1.56 付近に装着・+Z が前）
  const maskPivot = new THREE.Group();
  maskPivot.name = 'disguise_mask_pivot';
  maskPivot.position.set(0, 1.58, 0.16);
  maskPivot.rotation.z = 0.06;

  // 青く塗った少しデカめの段ボール板（角ばったフォルム）
  const blueFaceMat = new THREE.MeshStandardMaterial({
    color: 0x6478c4,
    roughness: 0.78,
    metalness: 0.04,
  });
  const cardboardEdgeMat = new THREE.MeshStandardMaterial({
    color: 0xb68b5a,
    roughness: 0.92,
  });
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.52, 0.045), [
    cardboardEdgeMat,
    cardboardEdgeMat,
    cardboardEdgeMat,
    cardboardEdgeMat,
    blueFaceMat,
    cardboardEdgeMat,
  ]);
  maskPivot.add(plate);

  // デカすぎる白目＋ちょっと寄り目の黒目（＋ガタついた口）
  const whiteMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
  const pupilMat = new THREE.MeshBasicMaterial({ color: 0x0b0f1c });

  const eyeL = new THREE.Mesh(new THREE.CircleGeometry(0.088, 14), whiteMat);
  eyeL.position.set(-0.105, 0.065, 0.026);
  eyeL.scale.set(0.9, 1.15, 1);

  const eyeR = new THREE.Mesh(new THREE.CircleGeometry(0.095, 14), whiteMat);
  eyeR.position.set(0.105, 0.055, 0.026);
  eyeR.scale.set(0.95, 1.1, 1);

  // 寄り目気味に内側へ配置した黒目
  const pupilL = new THREE.Mesh(new THREE.CircleGeometry(0.032, 12), pupilMat);
  pupilL.position.set(-0.075, 0.055, 0.029);
  const pupilR = new THREE.Mesh(new THREE.CircleGeometry(0.034, 12), pupilMat);
  pupilR.position.set(0.078, 0.048, 0.029);

  // マジックペンで描いたようなニヤリ歪んだ口
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.042, 0.01), pupilMat);
  mouth.position.set(0, -0.115, 0.024);
  mouth.rotation.z = -0.07;

  // おでこに「鬼」風の落書き線（3本）
  const browL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.022, 0.01), pupilMat);
  browL.position.set(-0.1, 0.19, 0.024);
  browL.rotation.z = -0.22;
  const browR = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.022, 0.01), pupilMat);
  browR.position.set(0.1, 0.19, 0.024);
  browR.rotation.z = 0.22;

  // 頭をぐるっと巻く黒いゴム紐
  const strapMat = new THREE.MeshStandardMaterial({ color: 0x181c28, roughness: 0.85 });
  const strap = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.014, 6, 16), strapMat);
  strap.rotation.x = Math.PI / 2;
  strap.position.set(0, 0.02, -0.15);

  maskPivot.add(eyeL, eyeR, pupilL, pupilR, mouth, browL, browR, strap);
  root.add(maskPivot);

  // 背中にも青い布マント風プレート（後ろ姿もコミカルに偽装）
  const cape = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.72, 0.03), blueFaceMat);
  cape.position.set(0, 1.04, -0.22);
  cape.rotation.x = 0.12;
  root.add(cape);

  // 足元のシアン色の偽装オーラリング
  const auraGeo = new THREE.RingGeometry(0.42, 0.62, 24);
  auraGeo.rotateX(-Math.PI / 2);
  const aura = new THREE.Mesh(
    auraGeo,
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  aura.name = 'disguise_aura_ring';
  aura.position.y = 0.15;
  root.add(aura);

  return root;
}

/**
 * 街中に設置される拾得用「鬼変装マスク」メッシュを生成する。
 */
export function createPickupDisguiseMesh(): THREE.Group {
  const root = new THREE.Group();

  const mask = createWornDisguiseGroup();
  mask.visible = true;
  // 着用時より下げて胸の高さで浮遊表示
  mask.position.y = -0.55;
  root.add(mask);

  // 遠目でも見つけやすい淡いシアン光柱
  const beamGeo = new THREE.CylinderGeometry(0.28, 0.42, 4.6, 14, 1, true);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.y = 2.3;
  root.add(beam);

  return root;
}
