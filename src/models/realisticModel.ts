import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { realisticModelFor, type RealisticModelEntry, type RealisticModelKind } from './manifest';

/**
 * Async-swap realistic model loader (batch D1).
 *
 * Callers build their existing procedural model synchronously and hand it to
 * `withRealisticModel`, which returns a placeholder group showing the
 * procedural model immediately.  When the Blender-authored glTF finishes
 * loading, the placeholder's children are swapped for the realistic mesh
 * (scaled to the manifest display length, rotated into game body
 * coordinates +X forward / +Y up / +Z right).  Any failure — network,
 * parse, missing file — simply keeps the procedural model, so a broken
 * asset can never blank the hangar or encyclopedia.
 *
 * Parsed scenes are cached per entry; each placeholder gets its own cloned
 * geometry/materials so existing dispose paths stay safe.
 */

const cache = new Map<string, Promise<THREE.Group>>();
let loader: GLTFLoader | null = null;

function modelUrl(entry: RealisticModelEntry): string {
  const base = import.meta.env.BASE_URL ?? '/';
  // No location outside the browser (tests): fall back to a dummy origin so
  // the load simply fails async and callers keep the procedural model.
  const href = globalThis.location?.href ?? 'http://localhost/';
  return new URL(`${base}${entry.path}`, href).href;
}

/** Cached parsed template (body-frame oriented, display-length scaled). */
export function loadRealisticTemplate(entry: RealisticModelEntry): Promise<THREE.Group> {
  const key = `${entry.kind}:${entry.id}`;
  let pending = cache.get(key);
  if (!pending) {
    loader ??= new GLTFLoader();
    pending = Promise.resolve()
      .then(() => loader!.loadAsync(modelUrl(entry)))
      .then((gltf) => {
      const scene = gltf.scene;
      // glTF is Y-up with the nose toward -Z; rotate into body coordinates
      // (+X forward, +Y up, +Z right) used by every procedural model.
      const oriented = new THREE.Group();
      oriented.name = `realistic-${entry.id}`;
      scene.rotation.y = -Math.PI / 2;
      oriented.add(scene);
      // Scale so the longest axis matches the procedural display length.
      const box = new THREE.Box3().setFromObject(oriented);
      const size = box.getSize(new THREE.Vector3());
      const longest = Math.max(size.x, size.y, size.z, 1e-6);
      oriented.scale.setScalar(entry.displayLength / longest);
      // Centre on the origin like the procedural models.  The scene's
      // position is expressed in the oriented (pre-scale) parent space, so
      // negating the unscaled box centre centres the scaled model too.
      scene.position.copy(box.getCenter(new THREE.Vector3())).multiplyScalar(-1);
      return oriented;
    });
    // A failed load must not poison the cache for the whole session.
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return pending;
}

const sceneCache = new Map<string, Promise<THREE.Group>>();

/**
 * Cached parsed template for D5 scene assets, returned exactly as
 * authored: true world scale, Y-up, origin on the sites.ts judgement
 * anchor.  Unlike loadRealisticTemplate this applies no rotation, no
 * display-length scaling and no centring — the anchor contract is the
 * whole point.  Callers clone with cloneRealisticShared and place the
 * clone on the anchor; a rejected promise means "keep the shader block
 * scenery" and must never blank the world.
 */
export function loadSceneTemplate(entry: RealisticModelEntry): Promise<THREE.Group> {
  const key = `${entry.kind}:${entry.id}`;
  let pending = sceneCache.get(key);
  if (!pending) {
    loader ??= new GLTFLoader();
    pending = Promise.resolve()
      .then(() => loader!.loadAsync(modelUrl(entry)))
      .then((gltf) => {
        const scene = gltf.scene;
        scene.name = `scene-template-${entry.id}`;
        return scene;
      });
    // A failed load must not poison the cache for the whole session.
    pending.catch(() => sceneCache.delete(key));
    sceneCache.set(key, pending);
  }
  return pending;
}

const bodyCache = new Map<string, Promise<THREE.Group>>();

/**
 * Cached parsed template for the D7 cockpit asset, authored at true
 * body scale with the origin on the aircraft body origin.  The only
 * transform applied is the glTF -> body-frame rotation (scene.rotation.y
 * = -PI/2, nose -Z -> +X forward, +X right -> +Z right); NO display-length
 * scaling and NO centring — the cockpit must seat exactly around the
 * layout.ts eye point and physical buttons, which never move.  Callers
 * clone with cloneRealisticShared and add the clone to the body-frame
 * model root; a rejected promise means "keep the procedural cockpit".
 */
export function loadBodyTemplate(entry: RealisticModelEntry): Promise<THREE.Group> {
  const key = `${entry.kind}:${entry.id}`;
  let pending = bodyCache.get(key);
  if (!pending) {
    loader ??= new GLTFLoader();
    pending = Promise.resolve()
      .then(() => loader!.loadAsync(modelUrl(entry)))
      .then((gltf) => {
        const scene = gltf.scene;
        const oriented = new THREE.Group();
        oriented.name = `body-template-${entry.id}`;
        scene.rotation.y = -Math.PI / 2;
        oriented.add(scene);
        return oriented;
      });
    // A failed load must not poison the cache for the whole session.
    pending.catch(() => bodyCache.delete(key));
    bodyCache.set(key, pending);
  }
  return pending;
}

function cloneForUse(template: THREE.Group): THREE.Group {
  const clone = template.clone(true);
  clone.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry = mesh.geometry.clone();
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map((m) => m.clone())
      : mesh.material.clone();
  });
  return clone;
}

export interface RealisticPlaceholder extends THREE.Group {
  userData: {
    realisticModelId?: string;
    realisticLoaded?: boolean;
    realisticError?: string;
    onRealisticSwap?: () => void;
    [key: string]: unknown;
  };
}

export interface WithRealisticOptions {
  /**
   * Share geometry/material buffers with the cached template instead of
   * cloning per instance (flight stores: many copies of one missile/pod).
   * Shared meshes are flagged `userData.shared`; dispose paths must skip
   * them (see disposeRealisticPlaceholder).
   */
  shared?: boolean;
}

/**
 * Wrap a procedural model with an async realistic replacement when the
 * manifest has one for (kind, id); otherwise return it unchanged.
 */
export function withRealisticModel(
  kind: RealisticModelKind,
  id: string,
  procedural: THREE.Group,
  options: WithRealisticOptions = {},
): THREE.Group {
  const entry = realisticModelFor(kind, id);
  if (!entry) return procedural;
  const placeholder = new THREE.Group() as RealisticPlaceholder;
  placeholder.name = `realistic-placeholder-${id}`;
  placeholder.userData.realisticModelId = id;
  placeholder.userData.realisticLoaded = false;
  placeholder.add(procedural);
  loadRealisticTemplate(entry)
    .then((template) => {
      if (placeholder.userData.realisticDisposed) return;
      const realistic = options.shared
        ? cloneRealisticShared(template)
        : cloneForUse(template);
      // Dispose the procedural stand-in we are replacing (shared kit
      // geometry/materials belong to the procedural cache and survive).
      disposeModelResources(procedural);
      placeholder.clear();
      placeholder.add(realistic);
      placeholder.userData.realisticLoaded = true;
      placeholder.userData.onRealisticSwap?.();
    })
    .catch((error: unknown) => {
      placeholder.userData.realisticError =
        error instanceof Error ? error.message : String(error);
      console.warn(`[RealisticModel] ${id} 載入失敗，保留程序模型：${placeholder.userData.realisticError}`);
    });
  return placeholder;
}

/**
 * Clone sharing geometry/material buffers with the template (flight use:
 * many AI aircraft of one type, one upload).  Meshes are flagged
 * `userData.shared`; dispose paths must skip them.
 */
export function cloneRealisticShared(template: THREE.Group): THREE.Group {
  const clone = template.clone(true);
  clone.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) mesh.userData.shared = true;
  });
  return clone;
}

/** Test hook: forget cached templates. */
export function clearRealisticModelCache(): void {
  cache.clear();
  sceneCache.clear();
  bodyCache.clear();
}

/**
 * Walk `root`, tracking whether each node sits inside a shared subtree.
 * `userData.shared` is set on kit groups (modelKit.instantiate) and on
 * shared-template meshes (cloneRealisticShared) — but a placeholder root
 * wrapping a shared kit child is NOT itself flagged, so checking only the
 * root (or only each mesh) misses the shared resources underneath.
 */
function walkShared(
  root: THREE.Object3D,
  visit: (object: THREE.Object3D, shared: boolean) => void,
): void {
  const recurse = (object: THREE.Object3D, inheritedShared: boolean): void => {
    const shared = inheritedShared || Boolean(object.userData.shared);
    visit(object, shared);
    for (const child of object.children) recurse(child, shared);
  };
  recurse(root, false);
}

/** True when any node in the subtree carries kit/template-shared resources. */
export function hasSharedResources(root: THREE.Object3D): boolean {
  let found = false;
  walkShared(root, (_object, shared) => { if (shared) found = true; });
  return found;
}

/**
 * Clone the materials of every mesh/line inside a shared subtree so a
 * viewer can mutate them (wireframe toggle) without polluting the kit
 * cache shared by other entries and flight stores. Clones are appended to
 * `sink` for later disposal; already-cloned meshes are left alone, so this
 * is safe to call again after an async realistic swap. Returns how many
 * materials were cloned.
 */
export function cloneSharedMaterials(
  root: THREE.Object3D,
  sink: THREE.Material[],
): number {
  let cloned = 0;
  walkShared(root, (object, shared) => {
    if (!shared || object.userData.materialCloned) return;
    const mesh = object as THREE.Mesh;
    if (!mesh.material) return;
    const cloneOne = (material: THREE.Material): THREE.Material => {
      const clone = material.clone();
      sink.push(clone);
      cloned += 1;
      return clone;
    };
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(cloneOne)
      : cloneOne(mesh.material);
    object.userData.materialCloned = true;
  });
  return cloned;
}

/** Dispose geometry/materials under root, skipping shared subtrees. */
export function disposeModelResources(root: THREE.Object3D): void {
  walkShared(root, (object, shared) => {
    if (shared) return;
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh && !(object as THREE.LineSegments).isLineSegments) return;
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
    else mesh.material?.dispose();
  });
}

/**
 * Tear down a withRealisticModel placeholder (or plain procedural group):
 * cancels a pending swap and disposes owned resources; shared template
 * buffers are left for the cache.
 */
export function disposeRealisticPlaceholder(root: THREE.Object3D): void {
  (root as RealisticPlaceholder).userData.realisticDisposed = true;
  disposeModelResources(root);
}
