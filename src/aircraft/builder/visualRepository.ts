import {
  createModularAircraft,
  createProceduralAircraftConfig,
  normalizeAircraftVisualConfig,
  type AircraftVisualConfig,
  type AircraftVisualInput,
} from './modularAircraft';
import * as THREE from 'three';
import { aircraftRegistry } from '../registry';
import { AIRCRAFT_KEY_ALIASES, resolveAircraftKey } from '../aliases';

/** The editor's exported V2 JSON is the canonical visual asset format. */
const visualModules: Record<string, unknown> = import.meta.glob('../visuals/*.json', {
  eager: true,
  import: 'default',
});

/**
 * Apply the Helios Keep-37 canopy as the shared visual standard.
 * Aircraft-specific canopy anchor positions are retained; geometry, frame,
 * rails and the 70-degree opening animation come from the canonical asset.
 */
function applyStandardCanopy(config: AircraftVisualConfig): AircraftVisualConfig {
  const canonicalRaw = visualModules['../visuals/apollo-castle-37.json'] as AircraftVisualInput | undefined;
  if (!canonicalRaw) throw new Error('缺少 Helios Keep-37 標準座艙罩模型');
  const canonical = normalizeAircraftVisualConfig(canonicalRaw);
  const source = canonical.components.find((component) => component.id === 'component-canopy');
  if (!source) throw new Error('Helios Keep-37 標準模型缺少 component-canopy');

  // Prefer the aircraft's original animated canopy anchor over a static legacy shell.
  const existing = config.components.find((component) => component.id === 'cockpit-canopy')
    ?? config.components.find((component) => component.id === 'component-canopy')
    ?? config.components.find((component) => /cockpit-canopy|座艙罩/i.test(component.id + ' ' + component.name));
  const root = config.components.find((component) => !component.parent);
  if (!root) throw new Error('座艙模型缺少根組件');

  const canopy = structuredClone(source);
  canopy.parent = existing?.parent ?? root.id;
  canopy.position = existing?.position ? [...existing.position] as [number, number, number] : [...source.position ?? [0, 0, 0]];
  canopy.rotation = existing?.rotation ? [...existing.rotation] as [number, number, number] : [...source.rotation ?? [0, 0, 0]];
  // Keep Helios Keep-37's canonical proportions and animation range.
  canopy.scale = [...source.scale ?? [1, 1, 1]];
  // Keep the original aircraft-specific canopy motion when available.
  canopy.animation = existing?.animation
    ? structuredClone(existing.animation)
    : structuredClone(source.animation ?? { channel: 'canopy', axis: 'z', min: 0, max: 1.2217304763960306 });

  const removedIds = new Set(config.components
    .filter((component) => /canopy|座艙罩/i.test(component.id + ' ' + component.name))
    .map((component) => component.id));
  config.components = config.components.filter((component) => !removedIds.has(component.id));
  config.components.push(canopy);
  config.parts = config.parts.filter((part) => !removedIds.has(part.componentId) && !/canopy|座艙罩/i.test(part.id + ' ' + (part.name ?? '')));
  const canonicalParts = canonical.parts.filter((part) => part.componentId === source.id);
  config.parts.push(...canonicalParts.map((part) => structuredClone(part)));
  return config;
}

/** Only Helios Keep-37 uses the shared canopy asset; all other aircraft retain their own model data. */
function preserveAircraftModel(key: string, config: AircraftVisualConfig): AircraftVisualConfig {
  return key === 'helios-keep-37' ? applyStandardCanopy(config) : config;
}

export interface AircraftVisualLoadResult {
  config: AircraftVisualConfig;
  model: THREE.Group;
  source: string;
  migratedFromLegacy: boolean;
}

/** Read and normalize the exact visual asset used by the editor and all game views. */
function addFallbackAnimations(config: AircraftVisualConfig): AircraftVisualConfig {
  const stick = config.components.find((component) => component.id === 'component-cockpit-control-stick');
  if (stick) stick.animation = { channel: 'pitch', axis: 'z', min: -0.16, max: 0.16 };
  const canopy = config.components.find((component) => component.id === 'component-canopy');
  if (canopy) canopy.animation = { channel: 'canopy', axis: 'z', min: 0, max: 0.62 };
  const gear = config.components.find((component) => component.id === 'component-cockpit-gear-lever');
  if (gear) gear.animation = { channel: 'gear', axis: 'z', min: 0, max: -0.42 };
  return config;
}

/** Visual asset files keep pre-rename filenames; match by current or legacy key. */
function findVisualPath(key: string): string | undefined {
  const legacy = Object.entries(AIRCRAFT_KEY_ALIASES).find(([, current]) => current === key)?.[0];
  return Object.keys(visualModules).find((candidate) =>
    candidate.endsWith(`/${key}.json`) || (legacy !== undefined && candidate.endsWith(`/${legacy}.json`)));
}

/** Every registered aircraft resolves to a validated editor V2 configuration. */
export function loadAircraftVisualConfig(rawKey: string): AircraftVisualConfig | null {
  const key = resolveAircraftKey(rawKey);
  const definition = aircraftRegistry.find(key);
  if (definition?.visual) {
    const config = preserveAircraftModel(key, normalizeAircraftVisualConfig(definition.visual));
    if (config.aircraftKey && config.aircraftKey !== key) throw new Error(`模型識別鍵不符：資料屬於「${key}」，JSON 卻標示「${config.aircraftKey}」`);
    config.aircraftKey = key;
    config.name = config.name ?? definition.displayName;
    return config;
  }
  const path = findVisualPath(key);
  if (path) {
    const config = preserveAircraftModel(key, normalizeAircraftVisualConfig(visualModules[path] as AircraftVisualInput));
    if (config.aircraftKey && config.aircraftKey !== key) {
      throw new Error(`模型識別鍵不符：檔案屬於「${key}」，JSON 卻標示「${config.aircraftKey}」`);
    }
    config.aircraftKey = config.aircraftKey ?? key;
    return config;
  }
  if (!definition) return null;
  // Legacy aircraft records stored exhaust under effects.exhaust. Migrate that data
  // into the visual payload at the compatibility boundary; the runtime renderer reads
  // only V3 visual.exhaust from this point onward.
  const config = preserveAircraftModel(key, addFallbackAnimations(normalizeAircraftVisualConfig(createProceduralAircraftConfig(definition.id, definition.exhaust.nozzles))));
  config.version = 3;
  config.exhaust = structuredClone(definition.exhaust);
  config.name = definition.displayName;
  config.aircraftKey = key;
  return config;
}

/** Shared model factory: hangar, encyclopedia and flight view use the same V2 parser. */
export function loadAircraftVisual(rawKey: string, id: number): AircraftVisualLoadResult {
  const key = resolveAircraftKey(rawKey);
  const definition = aircraftRegistry.find(key);
  const path = findVisualPath(key);
  const embedded = definition?.visual;
  const raw: AircraftVisualInput = embedded ?? (path
    ? visualModules[path] as AircraftVisualInput
    : createProceduralAircraftConfig(id, definition?.exhaust.nozzles));
  const config = preserveAircraftModel(key, embedded
    ? normalizeAircraftVisualConfig(raw)
    : path
      ? normalizeAircraftVisualConfig(raw)
      : loadAircraftVisualConfig(key) ?? addFallbackAnimations(normalizeAircraftVisualConfig(raw)));
  config.name = config.name ?? `Aircraft-${id}`;
  config.aircraftKey = config.aircraftKey ?? key;
  if (config.aircraftKey !== key) {
    throw new Error(`模型識別鍵不符：檔案屬於「${key}」，JSON 卻標示「${config.aircraftKey}」`);
  }
  const model = createModularAircraft(config);
  model.scale.setScalar(1.05);
  model.userData.aircraftKey = key;
  model.userData.visualSource = embedded ? 'embedded-aircraft-data' : path ?? 'procedural-v2-generated';
  model.userData.visualSchemaVersion = config.version;
  model.userData.visualMigratedFromLegacy = raw.version === 1;
  return { config, model, source: embedded ? 'embedded-aircraft-data' : path ?? 'procedural-v2-generated', migratedFromLegacy: raw.version === 1 };
}
