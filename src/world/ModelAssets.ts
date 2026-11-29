import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface LoadedGameAssets {
  chaser: GLTF | null;
  player: GLTF | null;
  buildingParts: GLTF | null;
  eerieNpcs: GLTF | null;
  trafficSignal: GLTF | null;
  sumikawaStation: GLTF | null;
}

async function loadOptionalGltf(loader: GLTFLoader, url: string): Promise<GLTF | null> {
  try {
    return await loader.loadAsync(url);
  } catch (err) {
    console.warn(`3Dモデル (${url}) の読み込みをスキップしました:`, err);
    return null;
  }
}

export async function loadGameAssets(baseUrl: string): Promise<LoadedGameAssets> {
  const loader = new GLTFLoader();
  const [chaser, player, buildingParts, eerieNpcs, trafficSignal, sumikawaStation] = await Promise.all([
    loadOptionalGltf(loader, `${baseUrl}models/chaser.glb`),
    loadOptionalGltf(loader, `${baseUrl}models/player.glb`),
    loadOptionalGltf(loader, `${baseUrl}models/building-parts.glb`),
    loadOptionalGltf(loader, `${baseUrl}models/eerie-npcs.glb`),
    loadOptionalGltf(loader, `${baseUrl}models/traffic-signal.glb`),
    loadOptionalGltf(loader, `${baseUrl}models/sumikawa-station.glb`),
  ]);

  return { chaser, player, buildingParts, eerieNpcs, trafficSignal, sumikawaStation };
}
