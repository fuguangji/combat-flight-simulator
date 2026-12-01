import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { createAircraftPart, type AircraftVisualPart } from './modularAircraft';

export type VisualBooleanOperation = 'union' | 'subtract' | 'intersect';

function disposeBrush(brush: Brush): void {
  brush.geometry.dispose();
  const materials: THREE.Material[] = Array.isArray(brush.material)
    ? brush.material as THREE.Material[]
    : [brush.material as THREE.Material];
  materials.forEach((material) => material.dispose());
}

function makeBrush(part: AircraftVisualPart): Brush {
  const group = createAircraftPart(part);
  group.updateMatrix();
  const mesh = group.children.find((child): child is THREE.Mesh => (child as THREE.Mesh).isMesh);
  if (!mesh) throw new Error(`零件「${part.name ?? part.id}」沒有可運算的網格`);

  let geometry = mesh.geometry.clone();
  geometry.applyMatrix4(group.matrix);
  mesh.geometry.dispose();
  if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
  else mesh.material.dispose();
  // CSG must process the complete geometry, not stale material groups or draw ranges
  // left by primitives / an earlier CSG result.
  geometry.clearGroups();
  geometry.setDrawRange(0, Infinity);
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position') geometry.deleteAttribute(name);
  }
  const indexedGeometry = mergeVertices(geometry, 1e-6);
  geometry.dispose();
  geometry = indexedGeometry;
  geometry.clearGroups();
  geometry.setDrawRange(0, Infinity);
  if (geometry.index && geometry.index.count < 3) {
    geometry.dispose();
    throw new Error(`零件「${part.name ?? part.id}」沒有足夠的三角面`);
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const material = new THREE.MeshStandardMaterial({ color: part.color ?? '#8795a8', side: THREE.DoubleSide });
  const brush = new Brush(geometry, material);
  brush.position.set(0, 0, 0);
  brush.rotation.set(0, 0, 0);
  brush.scale.set(1, 1, 1);
  brush.updateMatrix();
  brush.updateMatrixWorld(true);
  return brush;
}

/** Runs a pure appearance CSG operation in component-local coordinates. */
export function evaluateVisualBoolean(
  firstPart: AircraftVisualPart,
  secondPart: AircraftVisualPart,
  operation: VisualBooleanOperation,
): THREE.BufferGeometry {
  const first = makeBrush(firstPart);
  const second = makeBrush(secondPart);
  const evaluator = new Evaluator();
  evaluator.useGroups = false;
  evaluator.attributes = ['position', 'normal'];
  let result: Brush | null = null;
  let normalizedGeometry: THREE.BufferGeometry | null = null;
  try {
    const op = operation === 'union' ? ADDITION : operation === 'subtract' ? SUBTRACTION : INTERSECTION;
    result = evaluator.evaluate(first, second, op);
    let geometry = result.geometry;
    geometry.clearGroups();
    geometry.setDrawRange(0, Infinity);
    if (!geometry.index) {
      const indexed = mergeVertices(geometry, 1e-6);
      normalizedGeometry = indexed;
      geometry = indexed;
    }
    geometry.clearGroups();
    geometry.setDrawRange(0, Infinity);
    const position = geometry.getAttribute('position');
    if (!position || position.count < 3) throw new Error('運算結果為空；請確認兩個物件確實相交');
    if (!geometry.index || geometry.index.count < 3) throw new Error('運算結果沒有有效的三角面');
    for (const value of position.array) if (!Number.isFinite(value)) throw new Error('運算結果含有無效頂點');
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry.clone();
  } finally {
    if (normalizedGeometry && normalizedGeometry !== result?.geometry) normalizedGeometry.dispose();
    if (result) {
      result.geometry.dispose();
      const resultMaterials = Array.isArray(result.material) ? result.material : [result.material];
      resultMaterials.forEach((material) => material.dispose());
    }
    disposeBrush(first);
    disposeBrush(second);
  }
}
