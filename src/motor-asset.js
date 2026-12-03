import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const BEARING_ASSET_NODES = ['bearing-inner-race', 'bearing-outer-race', 'bearing-cage', 'bearing-ball', 'bearing-bar'];

async function download(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`Motor bench asset HTTP ${response.status}`);
  return response.arrayBuffer();
}

export async function loadMotorAsset(names) {
  const url = new URL('models/motor-bench.glb', document.baseURI);
  const bytes = await download(url).catch(error => {
    if (error.name !== 'TimeoutError' && error.name !== 'TypeError') throw error;
    return download(url);
  });
  const { scene } = await new GLTFLoader().parseAsync(bytes, new URL('.', url).href);
  const nodes = new Map();
  for (const name of names) {
    const node = scene.getObjectByName(name);
    if (!node || !node.children.some(child => child.name === `${name}--surface`)) {
      throw new Error(`Motor bench asset is missing ${name}`);
    }
    nodes.set(name, node);
  }
  return nodes;
}
