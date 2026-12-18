import * as THREE from 'three';

export type Vec3Tuple = [number, number, number];
export type AircraftPartShape = 'box' | 'roundedBox' | 'cylinder' | 'hollowCylinder' | 'cone' | 'sphere' | 'capsule' | 'torus' | 'polygon' | 'lathe' | 'mesh';
export type AircraftAnimationChannel = 'pitch' | 'roll' | 'yaw' | 'gear' | 'flaps' | 'canopy';
export type AircraftAnimationAxis = 'x' | 'y' | 'z';
export interface AircraftComponentAnimation {
  channel: AircraftAnimationChannel;
  axis: AircraftAnimationAxis;
  /** Relative rotation limits in radians, added to the component's base rotation. */
  min?: number;
  max?: number;
}
export interface MissileVisualAnimation { channel: 'spin' | 'pulse' | 'vibration'; axis: 'x' | 'y' | 'z'; min?: number; max?: number; }
export interface AircraftVisualComponent {
  id: string;
  name: string;
  parent?: string;
  position?: Vec3Tuple;
  rotation?: Vec3Tuple;
  scale?: Vec3Tuple;
  animation?: AircraftComponentAnimation;
  /** Cosmetic preview only; never consumed by simulation systems. */
  visualAnimation?: MissileVisualAnimation;
}
export interface AircraftVisualPart {
  id: string;
  componentId: string;
  name?: string;
  shape: AircraftPartShape;
  position?: Vec3Tuple;
  rotation?: Vec3Tuple;
  scale?: Vec3Tuple;
  color?: string;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  visible?: boolean;
  width?: number;
  height?: number;
  depth?: number;
  radius?: number;
  innerRadius?: number;
  radiusTop?: number;
  radiusBottom?: number;
  radialSegments?: number;
  tube?: number;
  tubularSegments?: number;
  vertices?: [number, number][];
  plane?: 'xy' | 'xz';
  bevelSize?: number;
  bevelThickness?: number;
  bevelSegments?: number;
  profile?: [number, number][];
  meshVertices?: number[];
  meshIndices?: number[];
}
export interface AircraftVisualExhaust {
  /** Engine exit positions in model coordinates (+X forward, +Y up, +Z right), metres. */
  nozzles: Vec3Tuple[];
  flameColor: string;
  coreColor: string;
  smokeColor: string;
  length: number;
  width: number;
  afterburnerMultiplier: number;
  smokeDensity: number;
  smokeLifetimeSeconds?: number;
  smokeOpacity?: number;
  smokeSize?: number;
  smokeSpread?: number;
  smokeDriftDistance?: number;
  haloColor?: string;
  coreLengthRatio?: number;
  coreWidthRatio?: number;
  opacity?: number;
  pulseRate?: number;
  pulseAmplitude?: number;
  flameRadius?: number;
  flameTurbulence?: number;
  lightIntensity?: number;
  lightRange?: number;
  lightDecay?: number;
  powerThreshold: number;
}
export interface AircraftVisualConfig {
  version: 2 | 3;
  /** Present only in V3; V2 explicitly means no configured exhaust. */
  exhaust?: AircraftVisualExhaust;
  name?: string;
  /** Optional binding to the aircraft registry key; when present it must match the visual asset filename. */
  aircraftKey?: string;
  components: AircraftVisualComponent[];
  parts: AircraftVisualPart[];
}
export interface LegacyAircraftVisualPart extends Omit<AircraftVisualPart, 'componentId'> { parent?: string; }
export interface LegacyAircraftVisualConfig { version: 1; name?: string; aircraftKey?: string; parts: LegacyAircraftVisualPart[]; }
export type AircraftVisualInput = AircraftVisualConfig | LegacyAircraftVisualConfig;

export function validateAircraftVisualConfig(config: AircraftVisualConfig): void {
  if (![2, 3].includes(config.version) || !Array.isArray(config.components) || !Array.isArray(config.parts)) throw new Error('模型格式錯誤：需要 version 2/3、components 與 parts');
  if (config.version === 3 && !config.exhaust) throw new Error('V3 模型必須包含 exhaust 尾焰設定');
  if (config.version === 2 && config.exhaust) throw new Error('V2 模型不可包含 exhaust；有尾焰設定時請使用 V3');
  if (config.exhaust) {
    const exhaust = config.exhaust;
    if (!Array.isArray(exhaust.nozzles) || exhaust.nozzles.length < 1 || exhaust.nozzles.length > 8 ||
        !exhaust.nozzles.every((point) => Array.isArray(point) && point.length === 3 && point.every((value) => Number.isFinite(value)))) {
      throw new Error('尾焰噴口必須包含 1 到 8 組有限 [X, Y, Z] 座標');
    }
    for (const key of ['flameColor', 'coreColor', 'smokeColor'] as const) {
      if (!/^#[0-9a-fA-F]{6}$/.test(exhaust[key])) throw new Error(`尾焰 ${key} 必須是 #RRGGBB`);
    }
    if (exhaust.haloColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(exhaust.haloColor)) throw new Error('尾焰 haloColor 必須是 #RRGGBB');
    for (const key of ['length', 'width', 'afterburnerMultiplier', 'smokeDensity', 'powerThreshold'] as const) {
      if (!Number.isFinite(exhaust[key])) throw new Error(`尾焰 ${key} 必須是有限數值`);
    }
    if (exhaust.length < 0.2 || exhaust.length > 5) throw new Error('尾焰長度必須介於 0.2 到 5 公尺');
    if (exhaust.width < 0.05 || exhaust.width > 1.2) throw new Error('尾焰寬度必須介於 0.05 到 1.2 公尺');
    if (exhaust.afterburnerMultiplier < 1 || exhaust.afterburnerMultiplier > 4) throw new Error('尾焰視覺倍率必須介於 1 到 4');
    if (exhaust.smokeDensity < 0 || exhaust.smokeDensity > 1) throw new Error('煙霧密度必須介於 0 到 1');
    if (exhaust.smokeLifetimeSeconds !== undefined && (!Number.isFinite(exhaust.smokeLifetimeSeconds) || exhaust.smokeLifetimeSeconds < 3 || exhaust.smokeLifetimeSeconds > 30)) throw new Error('煙霧生命週期必須介於 3 到 30 秒');
    if (exhaust.smokeOpacity !== undefined && (!Number.isFinite(exhaust.smokeOpacity) || exhaust.smokeOpacity < 0 || exhaust.smokeOpacity > 0.8)) throw new Error('煙霧透明度必須介於 0 到 0.8');
    if (exhaust.smokeSize !== undefined && (!Number.isFinite(exhaust.smokeSize) || exhaust.smokeSize < 2 || exhaust.smokeSize > 48)) throw new Error('煙霧尺寸必須介於 2 到 48');
    if (exhaust.smokeSpread !== undefined && (!Number.isFinite(exhaust.smokeSpread) || exhaust.smokeSpread < 0.1 || exhaust.smokeSpread > 8)) throw new Error('煙霧擴散必須介於 0.1 到 8');
    if (exhaust.smokeDriftDistance !== undefined && (!Number.isFinite(exhaust.smokeDriftDistance) || exhaust.smokeDriftDistance < 2 || exhaust.smokeDriftDistance > 60)) throw new Error('煙霧延伸距離必須介於 2 到 60');
    if (exhaust.coreLengthRatio !== undefined && (!Number.isFinite(exhaust.coreLengthRatio) || exhaust.coreLengthRatio < 0.1 || exhaust.coreLengthRatio > 1)) throw new Error('焰心長度比例必須介於 0.1 到 1');
    if (exhaust.coreWidthRatio !== undefined && (!Number.isFinite(exhaust.coreWidthRatio) || exhaust.coreWidthRatio < 0.1 || exhaust.coreWidthRatio > 1)) throw new Error('焰心寬度比例必須介於 0.1 到 1');
    if (exhaust.opacity !== undefined && (!Number.isFinite(exhaust.opacity) || exhaust.opacity < 0 || exhaust.opacity > 1)) throw new Error('尾焰透明度必須介於 0 到 1');
    if (exhaust.pulseRate !== undefined && (!Number.isFinite(exhaust.pulseRate) || exhaust.pulseRate < 0 || exhaust.pulseRate > 30)) throw new Error('尾焰脈動頻率必須介於 0 到 30');
    if (exhaust.pulseAmplitude !== undefined && (!Number.isFinite(exhaust.pulseAmplitude) || exhaust.pulseAmplitude < 0 || exhaust.pulseAmplitude > 0.5)) throw new Error('尾焰脈動幅度必須介於 0 到 0.5');
    if (exhaust.flameRadius !== undefined && (!Number.isFinite(exhaust.flameRadius) || exhaust.flameRadius < 0.03 || exhaust.flameRadius > 1.5)) throw new Error('火焰半徑必須介於 0.03 到 1.5 公尺');
    if (exhaust.flameTurbulence !== undefined && (!Number.isFinite(exhaust.flameTurbulence) || exhaust.flameTurbulence < 0 || exhaust.flameTurbulence > 1)) throw new Error('火焰擾動必須介於 0 到 1');
    if (exhaust.lightIntensity !== undefined && (!Number.isFinite(exhaust.lightIntensity) || exhaust.lightIntensity < 0 || exhaust.lightIntensity > 20)) throw new Error('火焰光源強度必須介於 0 到 20');
    if (exhaust.lightRange !== undefined && (!Number.isFinite(exhaust.lightRange) || exhaust.lightRange < 1 || exhaust.lightRange > 100)) throw new Error('火焰照明距離必須介於 1 到 100 公尺');
    if (exhaust.lightDecay !== undefined && (!Number.isFinite(exhaust.lightDecay) || exhaust.lightDecay < 1 || exhaust.lightDecay > 3)) throw new Error('火焰光源衰減必須介於 1 到 3');
    if (exhaust.powerThreshold < 0 || exhaust.powerThreshold > 0.9) throw new Error('尾焰顯示門檻必須介於 0 到 0.9');
  }
  if (config.aircraftKey !== undefined && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(config.aircraftKey)) throw new Error('模型 aircraftKey 必須是 kebab-case 機型識別碼');
  const ids = new Set<string>();
  const components = new Map<string, AircraftVisualComponent>();
  for (const component of config.components) {
    if (!component.id?.trim() || ids.has(component.id)) throw new Error(`組件 ID 無效或重複：${component.id}`);
    ids.add(component.id); components.set(component.id, component);
  }
  const roots = config.components.filter((component) => !component.parent);
  if (roots.length !== 1) throw new Error(`模型必須且只能有一個根組件，目前找到 ${roots.length} 個`);
  for (const component of config.components) {
    if (component.parent && !components.has(component.parent)) throw new Error(`孤兒組件「${component.name}」：找不到父組件「${component.parent}」`);
    const visited = new Set([component.id]); let parent = component.parent;
    while (parent) { if (visited.has(parent)) throw new Error(`組件階層形成循環：${component.name}`); visited.add(parent); parent = components.get(parent)?.parent; }
  }
  const validVec3 = (value: unknown): value is Vec3Tuple =>
    Array.isArray(value) && value.length === 3 && value.every((entry) => typeof entry === 'number' && Number.isFinite(entry));
  for (const component of config.components) {
    for (const [label, value] of [['position', component.position], ['rotation', component.rotation], ['scale', component.scale]] as const) {
      if (value !== undefined && !validVec3(value)) throw new Error(`組件「${component.name}」的 ${label} 必須是三個有限數值`);
    }
    const animation = component.animation;
    if (component.visualAnimation) {
      if (!['spin', 'pulse', 'vibration'].includes(component.visualAnimation.channel) || !['x', 'y', 'z'].includes(component.visualAnimation.axis)) throw new Error(`組件「${component.name}」的外觀動畫設定無效`);
      if ((component.visualAnimation.min !== undefined && !Number.isFinite(component.visualAnimation.min)) || (component.visualAnimation.max !== undefined && !Number.isFinite(component.visualAnimation.max))) throw new Error(`組件「${component.name}」的外觀動畫參數無效`);
    }
    if (!animation) continue;
    if (!['pitch', 'roll', 'yaw', 'gear', 'flaps', 'canopy'].includes(animation.channel)) throw new Error(`組件「${component.name}」的動畫通道無效`);
    if (!['x', 'y', 'z'].includes(animation.axis)) throw new Error(`組件「${component.name}」的動畫軸無效`);
    if ((animation.min !== undefined && !Number.isFinite(animation.min)) || (animation.max !== undefined && !Number.isFinite(animation.max))) {
      throw new Error(`組件「${component.name}」的動畫角度必須是有限數值`);
    }
  }
  const shapes: readonly string[] = ['box', 'roundedBox', 'cylinder', 'hollowCylinder', 'cone', 'sphere', 'capsule', 'torus', 'polygon', 'lathe', 'mesh'];
  for (const part of config.parts) {
    if (!part.id?.trim() || ids.has(part.id)) throw new Error(`細節 ID 無效或重複：${part.id}`);
    ids.add(part.id);
    if (!components.has(part.componentId)) throw new Error(`孤兒細節「${part.name ?? part.id}」：找不到所屬組件「${part.componentId}」`);
    if (!shapes.includes(part.shape)) throw new Error(`細節「${part.id}」的幾何類型無效`);
    for (const [label, value] of [['position', part.position], ['rotation', part.rotation], ['scale', part.scale]] as const) {
      if (value !== undefined && !validVec3(value)) throw new Error(`細節「${part.id}」的 ${label} 必須是三個有限數值`);
    }
    for (const key of ['width', 'height', 'depth', 'radius', 'innerRadius', 'radiusTop', 'radiusBottom', 'tube'] as const) {
      const value = part[key];
      if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new Error(`細節「${part.id}」的 ${key} 必須是大於 0 的有限數值`);
    }
    for (const key of ['metalness', 'roughness', 'opacity'] as const) {
      const value = part[key];
      if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) throw new Error(`細節「${part.id}」的 ${key} 必須介於 0 到 1`);
    }
    if (part.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(part.color)) throw new Error(`細節「${part.id}」的顏色必須是 #RRGGBB`);
    if (part.radialSegments !== undefined && (!Number.isInteger(part.radialSegments) || part.radialSegments < 3 || part.radialSegments > 256)) throw new Error(`細節「${part.id}」的分段數必須是 3 到 256 的整數`);
    if (part.tubularSegments !== undefined && (!Number.isInteger(part.tubularSegments) || part.tubularSegments < 3 || part.tubularSegments > 256)) throw new Error(`細節「${part.id}」的圓環分段數必須是 3 到 256 的整數`);
    if (part.plane !== undefined && part.plane !== 'xy' && part.plane !== 'xz') throw new Error(`細節「${part.id}」的擠出平面無效`);
    if (part.vertices !== undefined && (!Array.isArray(part.vertices) || part.vertices.length < 3 || !part.vertices.every((point) => Array.isArray(point) && point.length === 2 && point.every((value) => Number.isFinite(value))))) throw new Error(`細節「${part.id}」的頂點必須至少包含三組有限 [x, y] 座標`);
    if (part.shape === 'polygon' && (!part.vertices || part.vertices.length < 3)) throw new Error(`Polygon part「${part.id}」至少需要三個頂點`);
    if (part.shape === 'lathe' && (!part.profile || part.profile.length < 2 || !part.profile.every(([r, y]) => Number.isFinite(r) && r >= 0 && Number.isFinite(y)))) throw new Error(`Lathe part「${part.id}」需要至少兩組 [半徑, Y] 截面點`);
    if (part.shape === 'mesh' && (!part.meshVertices || part.meshVertices.length < 9 || part.meshVertices.length % 3 !== 0 || !part.meshVertices.every(Number.isFinite) || !part.meshIndices || part.meshIndices.length < 3 || part.meshIndices.length % 3 !== 0 || !part.meshIndices.every((index) => Number.isInteger(index) && index >= 0 && index < part.meshVertices!.length / 3))) throw new Error(`Mesh part「${part.id}」的頂點或索引資料無效`);
    for (const key of ['bevelSize', 'bevelThickness'] as const) if (part[key] !== undefined && (!Number.isFinite(part[key]) || part[key]! < 0)) throw new Error(`細節「${part.id}」的 ${key} 不可為負數`);
    if (part.bevelSegments !== undefined && (!Number.isInteger(part.bevelSegments) || part.bevelSegments < 1 || part.bevelSegments > 12)) throw new Error(`細節「${part.id}」的倒角分段數必須是 1 到 12`);
    if (part.shape === 'hollowCylinder' && part.innerRadius !== undefined && part.radius !== undefined && part.innerRadius >= part.radius) throw new Error(`空心圓筒「${part.id}」的內半徑必須小於外半徑`);
  }
}

export function normalizeAircraftVisualConfig(input: AircraftVisualInput): AircraftVisualConfig {
  if (input.version === 2 || input.version === 3) { validateAircraftVisualConfig(input); return input; }
  if (input.version !== 1 || !Array.isArray(input.parts)) throw new Error('不支援的模型 JSON 格式');
  const ids = new Set<string>(); const byId = new Map<string, LegacyAircraftVisualPart>();
  for (const part of input.parts) { if (!part.id || ids.has(part.id)) throw new Error(`零件 ID 無效或重複：${part.id}`); ids.add(part.id); byId.set(part.id, part); }
  for (const part of input.parts) {
    if (part.parent && !byId.has(part.parent)) throw new Error(`孤兒零件「${part.name ?? part.id}」：找不到父零件「${part.parent}」`);
    const visited = new Set([part.id]); let parent = part.parent;
    while (parent) { if (visited.has(parent)) throw new Error(`零件階層形成循環：${part.id}`); visited.add(parent); parent = byId.get(parent)?.parent; }
  }
  const components: AircraftVisualComponent[] = [{ id: 'aircraft-root', name: '飛機本體' }, ...input.parts.map((part) => ({ id: `component-${part.id}`, name: part.name?.trim() || part.id, parent: part.parent ? `component-${part.parent}` : 'aircraft-root', position: part.position ?? [0,0,0], rotation: part.rotation ?? [0,0,0], scale: part.scale ?? [1,1,1] }))];
  const parts: AircraftVisualPart[] = input.parts.map((part) => {
    const { parent: _parent, position: _position, rotation: _rotation, scale: _scale, ...geometry } = part;
    return { ...geometry, id: part.id, componentId: `component-${part.id}`, position: [0,0,0], rotation: [0,0,0], scale: [1,1,1] };
  });
  const migrated: AircraftVisualConfig = { version: 2, name: input.name, aircraftKey: input.aircraftKey, components, parts };
  validateAircraftVisualConfig(migrated); return migrated;
}

const vec = (value: Vec3Tuple | undefined, fallback: Vec3Tuple): Vec3Tuple => value ?? fallback;
const hex = (value: string | undefined, fallback: number): number => {
  if (!value) return fallback;
  const parsed = Number.parseInt(value.replace(/^#/, ''), 16);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function createGeometry(part: AircraftVisualPart): THREE.BufferGeometry {
  switch (part.shape) {
    case 'box':
      return new THREE.BoxGeometry(part.width ?? 1, part.height ?? 1, part.depth ?? 1);
    case 'roundedBox': {
      const shape = new THREE.Shape();
      const w = (part.width ?? 1) / 2, h = (part.height ?? 1) / 2;
      const r = THREE.MathUtils.clamp(part.bevelSize ?? 0.08, 0.001, Math.min(w, h) * 0.95);
      shape.moveTo(-w + r, -h); shape.lineTo(w - r, -h); shape.quadraticCurveTo(w, -h, w, -h + r);
      shape.lineTo(w, h - r); shape.quadraticCurveTo(w, h, w - r, h); shape.lineTo(-w + r, h);
      shape.quadraticCurveTo(-w, h, -w, h - r); shape.lineTo(-w, -h + r); shape.quadraticCurveTo(-w, -h, -w + r, -h);
      const g = new THREE.ExtrudeGeometry(shape, { depth: part.depth ?? 1, bevelEnabled: true, bevelThickness: part.bevelThickness ?? r * 0.35, bevelSize: r * 0.35, bevelSegments: part.bevelSegments ?? 3, steps: 1, curveSegments: 4 });
      g.translate(0, 0, -(part.depth ?? 1) / 2); g.computeVertexNormals(); return g;
    }
    case 'cylinder':
      return new THREE.CylinderGeometry(part.radiusTop ?? part.radius ?? 0.3, part.radiusBottom ?? part.radius ?? 0.3, part.height ?? 1, part.radialSegments ?? 16);
    case 'hollowCylinder': {
      const outer = Math.max(0.02, part.radius ?? 0.5);
      const inner = THREE.MathUtils.clamp(part.innerRadius ?? outer * 0.65, 0.01, outer - 0.01);
      const shape = new THREE.Shape();
      shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
      const hole = new THREE.Path();
      hole.absarc(0, 0, inner, 0, Math.PI * 2, true);
      shape.holes.push(hole);
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: part.height ?? 1, bevelEnabled: false, steps: 1,
        curveSegments: part.radialSegments ?? 24,
      });
      geometry.translate(0, 0, -(part.height ?? 1) / 2);
      geometry.rotateX(Math.PI / 2);
      geometry.computeVertexNormals();
      return geometry;
    }
    case 'cone':
      return new THREE.ConeGeometry(part.radius ?? 0.3, part.height ?? 1, part.radialSegments ?? 16);
    case 'sphere':
      return new THREE.SphereGeometry(part.radius ?? 0.5, part.radialSegments ?? 16, Math.max(8, Math.floor((part.radialSegments ?? 16) * 0.65)));
    case 'capsule':
      return new THREE.CapsuleGeometry(part.radius ?? 0.25, part.height ?? 1, Math.max(2, Math.floor((part.radialSegments ?? 16) / 2)), part.radialSegments ?? 16);
    case 'lathe':
      return new THREE.LatheGeometry((part.profile ?? [[0.25, -0.5], [0.4, 0], [0.2, 0.5]]).map(([r, y]) => new THREE.Vector2(r, y)), part.radialSegments ?? 24);
    case 'mesh': {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(part.meshVertices ?? [], 3));
      geometry.setIndex(part.meshIndices ?? []); geometry.computeVertexNormals(); geometry.computeBoundingSphere();
      return geometry;
    }
    case 'torus':
      return new THREE.TorusGeometry(part.radius ?? 0.5, part.tube ?? 0.05, 8, part.tubularSegments ?? 24);
    case 'polygon': {
      if (!part.vertices || part.vertices.length < 3) throw new Error(`Polygon part "${part.id}" requires at least three vertices`);
      const shape = new THREE.Shape();
      shape.moveTo(part.vertices[0][0], part.vertices[0][1]);
      for (const [x, y] of part.vertices.slice(1)) shape.lineTo(x, y);
      shape.closePath();
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: part.depth ?? 0.12,
        bevelEnabled: (part.bevelSize ?? 0) > 0,
        bevelThickness: part.bevelThickness ?? (part.bevelSize ?? 0) * 0.5,
        bevelSize: part.bevelSize ?? 0,
        bevelSegments: part.bevelSegments ?? 1,
        steps: 1,
        curveSegments: 1,
      });
      // XZ polygons are convenient for wings: extrusion becomes thickness along Y.
      if (part.plane === 'xz') {
        geometry.translate(0, 0, -(part.depth ?? 0.12) / 2);
        geometry.rotateX(Math.PI / 2);
      } else {
        geometry.translate(0, 0, -(part.depth ?? 0.12) / 2);
      }
      geometry.computeVertexNormals();
      return geometry;
    }
  }
}

export function createAircraftPart(part: AircraftVisualPart): THREE.Group {
  const group = new THREE.Group();
  group.name = part.name ?? part.id;
  group.userData.partId = part.id;
  group.visible = part.visible ?? true;
  const material = new THREE.MeshStandardMaterial({
    color: hex(part.color, 0x738d83),
    metalness: part.metalness ?? 0.68,
    roughness: part.roughness ?? 0.32,
    transparent: (part.opacity ?? 1) < 1,
    opacity: part.opacity ?? 1,
  });
  const mesh = new THREE.Mesh(createGeometry(part), material);
  mesh.name = `${part.id}:mesh`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  group.position.set(...vec(part.position, [0, 0, 0]));
  group.rotation.set(...vec(part.rotation, [0, 0, 0]));
  group.scale.set(...vec(part.scale, [1, 1, 1]));
  return group;
}

/** Build a hard-surface aircraft from independently editable, hierarchical parts. */
export function createModularAircraft(input: AircraftVisualInput): THREE.Group {
  const config = normalizeAircraftVisualConfig(input);
  const root = new THREE.Group();
  root.name = config.name ?? 'Aircraft';
  const nodes = new Map<string, THREE.Group>();
  for (const component of config.components) {
    const node = new THREE.Group();
    node.name = component.name;
    node.userData.componentId = component.id;
    node.position.set(...vec(component.position, [0, 0, 0]));
    node.rotation.set(...vec(component.rotation, [0, 0, 0]));
    node.scale.set(...vec(component.scale, [1, 1, 1]));
    nodes.set(component.id, node);
  }
  for (const component of config.components) {
    const node = nodes.get(component.id)!;
    const parent = component.parent ? nodes.get(component.parent) : root;
    if (!parent) throw new Error(`孤兒組件：${component.name}`);
    parent.add(node);
  }
  for (const part of config.parts) {
    const component = nodes.get(part.componentId);
    if (!component) throw new Error(`孤兒細節：${part.name ?? part.id}`);
    component.add(createAircraftPart(part));
  }
  return root;
}

/** Editable fallback layout used by aircraft without a dedicated visuals JSON file. */
export function createProceduralAircraftConfig(id: number, exhaustNozzles?: Vec3Tuple[]): LegacyAircraftVisualConfig {
  const palette = ['#738d83', '#8d9b92', '#586d78', '#536b78', '#899c88', '#59666b', '#7d8c95', '#596c75'];
  const body = palette[id % palette.length];
  const wing = palette[(id + 2) % palette.length];
  const twinEngine = id % 4 === 0 || id === 5 || id === 8 || id === 14;
  const canard = id % 3 === 0 || id === 12;
  const twinTail = id % 4 === 1 || id === 5 || id === 9 || id === 14;
  const delta = id % 5 === 2 || id === 3 || id === 10;
  const span = 2.5 + (id % 5) * 0.25;
  const sweep = delta ? 1.35 : 0.35 + (id % 4) * 0.18;
  const rear = delta ? 1.8 : 0.95 + (id % 3) * 0.2;
  const parts: LegacyAircraftVisualPart[] = [
    { id: 'fuselage', shape: 'cylinder', radiusTop: 0.27, radiusBottom: 0.39, height: 6.2, radialSegments: 20, rotation: [0, 0, -Math.PI / 2], color: body },
    { id: 'nose', shape: 'cone', radius: 0.27, height: 1.35, radialSegments: 20, position: [3.72, 0, 0], rotation: [0, 0, -Math.PI / 2], color: '#b9d2c4' },
    { id: 'rear-fairing', shape: 'cone', radius: 0.31, height: 0.95, radialSegments: 20, position: [-3.45, 0, 0], rotation: [0, 0, Math.PI / 2], color: body },
    { id: 'canopy', shape: 'sphere', radius: 1, radialSegments: 24, position: [0, 0.67, 0], scale: [1.55, 0.68, 0.86], color: '#73b9c6', opacity: 0.14, metalness: 0.08, roughness: 0.12 },
    { id: 'instrument-rail', shape: 'box', width: 1.05, height: 0.025, depth: 0.04, position: [-0.35, 0.27, 0], rotation: [0, 0, -0.02], color: '#b9d2c4' },
  ];
  for (const side of [-1, 1] as const) {
    parts.push({
      id: `main-wing-${side}`, shape: 'polygon', plane: 'xz', depth: 0.12, position: [0, -0.12, 0], color: wing,
      vertices: [[1.05, 0], [0.55 - sweep, side * span], [-rear - sweep * 0.18, side * span * 0.96], [-1.42, 0]],
    });
    if (canard) parts.push({
      id: `canard-${side}`, shape: 'polygon', plane: 'xz', depth: 0.1, position: [1.65, -0.02, 0], scale: [0.52, 1, 0.62], color: '#9aafa3',
      vertices: [[0.65, 0], [0.25, side * 1.1], [-0.42, side * 1.1], [-0.75, 0]],
    });
    if (twinTail || side === 1) parts.push({
      id: `vertical-fin-${side}`, shape: 'polygon', plane: 'xy', depth: 0.12,
      position: [0, 0.15, twinTail ? side * 0.48 : 0], color: body,
      vertices: [[-2.5, 0.18], [-1.2, 1.5], [-0.75, 1.42], [-0.85, 0.12]],
    });
  }
  const engineExits = exhaustNozzles?.length
    ? exhaustNozzles
    : twinEngine
      ? [[-3.17, -0.02, -0.48], [-3.17, -0.02, 0.48]] as Vec3Tuple[]
      : [[-3.17, -0.02, 0]] as Vec3Tuple[];
  engineExits.forEach(([x, y, z], index) => {
    parts.push(
      { id: `engine-nozzle-${index + 1}`, shape: 'cylinder', radiusTop: 0.19, radiusBottom: 0.24, height: 0.8, radialSegments: 16, position: [x + 0.42, y, z], rotation: [0, 0, Math.PI / 2], color: '#273c3a', metalness: 0.9, roughness: 0.24 },
      { id: `engine-inner-${index + 1}`, shape: 'cylinder', radius: 0.13, height: 0.035, radialSegments: 16, position: [x, y, z], rotation: [0, 0, Math.PI / 2], color: '#6a9d8c' },
    );
  });
  // Shared physical cockpit layout for generated V2-compatible fallback airframes.
  // All geometry stays in aircraft body coordinates (+X forward, +Y up, +Z right).
  parts.push(
    { id: 'cockpit-floor', shape: 'box', width: 2.8, height: 0.16, depth: 1.55, position: [-0.2, -0.22, 0], color: '#202a2e', metalness: 0.28, roughness: 0.72 },
    { id: 'cockpit-sidewall-left', shape: 'box', width: 2.35, height: 0.62, depth: 0.12, position: [-0.15, 0.12, -0.7], color: '#39464b', metalness: 0.28, roughness: 0.72 },
    { id: 'cockpit-sidewall-right', shape: 'box', width: 2.35, height: 0.62, depth: 0.12, position: [-0.15, 0.12, 0.7], color: '#39464b', metalness: 0.28, roughness: 0.72 },
    { id: 'cockpit-seat-base', shape: 'box', width: 0.82, height: 0.2, depth: 0.78, position: [-0.62, 0.06, 0], color: '#303b3b', metalness: 0.28, roughness: 0.72 },
    { id: 'cockpit-seat-back', shape: 'box', width: 0.2, height: 0.88, depth: 0.78, position: [-0.9, 0.5, 0], rotation: [0, 0, -0.12], color: '#263232', metalness: 0.22, roughness: 0.78 },
    { id: 'cockpit-seat-headrest', shape: 'box', width: 0.2, height: 0.24, depth: 0.42, position: [-1.01, 1.0, 0], color: '#45514d', metalness: 0.18, roughness: 0.82 },
    { id: 'cockpit-panel-body', shape: 'box', width: 0.18, height: 0.64, depth: 1.48, position: [0.86, 0.40, 0], rotation: [0, 0, -0.08], color: '#151d22', metalness: 0.45, roughness: 0.48 },
    { id: 'cockpit-display-left', shape: 'box', width: 0.055, height: 0.30, depth: 0.42, position: [0.775, 0.50, -0.42], color: '#102d32', metalness: 0.18, roughness: 0.22 },
    { id: 'cockpit-display-right', shape: 'box', width: 0.055, height: 0.30, depth: 0.42, position: [0.775, 0.50, 0.42], color: '#102d32', metalness: 0.18, roughness: 0.22 },
    { id: 'cockpit-center-display', shape: 'box', width: 0.05, height: 0.34, depth: 0.16, position: [0.79, 0.49, 0], color: '#183c3d', metalness: 0.12, roughness: 0.24 },
    { id: 'cockpit-control-stick', shape: 'cylinder', radiusTop: 0.035, radiusBottom: 0.045, height: 0.42, position: [0.02, 0.03, 0], color: '#65766d', metalness: 0.82, roughness: 0.28 },
    { id: 'cockpit-gear-lever', shape: 'cylinder', radius: 0.025, height: 0.24, position: [-0.08, 0.13, -0.48], rotation: [0, 0, -0.2], color: '#87968d', metalness: 0.76, roughness: 0.3 },
    { id: 'cockpit-gear-knob', shape: 'sphere', radius: 0.06, position: [-0.08, 0.25, -0.48], color: '#a4b6a9', metalness: 0.42, roughness: 0.36 },
    { id: 'cockpit-stick-grip', shape: 'sphere', radius: 0.095, position: [0.02, 0.26, 0], color: '#1c2824', metalness: 0.32, roughness: 0.5 },
    { id: 'cockpit-console-left', shape: 'box', width: 1.6, height: 0.2, depth: 0.28, position: [-0.05, 0.08, -0.69], rotation: [0, 0, 0.05], color: '#303d38', metalness: 0.38, roughness: 0.58 },
    { id: 'cockpit-console-right', shape: 'box', width: 1.6, height: 0.2, depth: 0.28, position: [-0.05, 0.08, 0.69], rotation: [0, 0, 0.05], color: '#303d38', metalness: 0.38, roughness: 0.58 },
    { id: 'cockpit-canopy-frame', shape: 'torus', radius: 0.82, tube: 0.035, position: [0, 0.67, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.8, 1, 1], color: '#657b80', metalness: 0.72, roughness: 0.3 },
    { id: 'cockpit-canopy-rail-left', shape: 'box', width: 2.25, height: 0.045, depth: 0.045, position: [-0.2, 0.72, -0.72], color: '#6c8277', metalness: 0.72, roughness: 0.3 },
    { id: 'cockpit-canopy-rail-right', shape: 'box', width: 2.25, height: 0.045, depth: 0.045, position: [-0.2, 0.72, 0.72], color: '#6c8277', metalness: 0.72, roughness: 0.3 },
  );
  return { version: 1, name: `Aircraft-${id}`, parts };
}
