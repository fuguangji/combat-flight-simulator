import * as THREE from 'three';
import weaponCatalog from '../combat/weapons.json';
import { buildWeaponVisualConfig } from '../encyclopedia/weaponModels';
import { evaluateVisualBoolean } from '../aircraft/builder/visualBoolean';
import sampleAircraft from '../aircraft/visuals/viper-t21.json';
import { aircraftRegistry, AircraftDefinition, type AircraftJson } from '../aircraft/registry';
import { loadAircraftVisualConfig } from '../aircraft/builder/visualRepository';
import { AIRCRAFT_KEY_ALIASES } from '../aircraft/aliases';
import { WEAPON_ID_ALIASES } from '../combat/missileCatalog';
const aircraftDataModules = import.meta.glob('../aircraft/data/*.json', { eager: true, import: 'default' }) as Record<string, AircraftJson>;
const aircraftDataByKey = new Map(Object.values(aircraftDataModules).map((aircraft) => [aircraft.key, aircraft]));
import { AircraftModelController } from '../aircraft/builder/aircraftAnimation';
import { AircraftExhaustEffect } from '../rendering/aircraftExhaust';
import type { AircraftSnapshot } from '../physics/stateLayout';
import { MissileVisualController } from './missileVisualAnimation';
import {
  createModularAircraft,
  normalizeAircraftVisualConfig,
  type AircraftVisualConfig,
  type AircraftVisualInput,
  type AircraftVisualComponent,
  type AircraftVisualPart,
  type AircraftPartShape,
  type AircraftVisualExhaust,
} from '../aircraft/builder/modularAircraft';
import { validateEditorImportPayload } from './exportValidation';
import {
  SAMPLE_SLOT, SCRATCH_SLOT, createEditorHistory, independentSlot,
  persistEditorConfig, pushEditorHistory, readLastActiveSlot,
  redoEditorHistory, undoEditorHistory, type EditorHistory,
} from './persistence';
import { duplicateComponentSubtree } from './componentDuplicate';
import './style.css';

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing editor element: #${id}`);
  return element as T;
};
const canvas = $('preview') as HTMLCanvasElement;
const viewport = $('viewport');
const partsList = $('parts-list');
const inspector = $('inspector') as HTMLFormElement;
const toast = $('toast');
const IS_MISSILE_EDITOR = new URLSearchParams(window.location.search).get('mode') === 'missile';
const ROOT_COMPONENT_ID = IS_MISSILE_EDITOR ? 'missile-root' : 'aircraft-root';
const STORAGE_KEY = IS_MISSILE_EDITOR ? 'cfs-missile-visual-editor-v1' : 'cfs-aircraft-visual-editor-v1';
const storedVisual = (id: string): string | null => {
  const direct = localStorage.getItem(`${STORAGE_KEY}:${id}`);
  if (direct) return direct;
  // Pre-rename saves are keyed by the legacy aircraft/weapon id.
  const legacy = Object.entries({ ...AIRCRAFT_KEY_ALIASES, ...WEAPON_ID_ALIASES })
    .find(([, current]) => current === id)?.[0];
  return legacy ? localStorage.getItem(`${STORAGE_KEY}:${legacy}`) : null;
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const radians = Math.PI / 180;
const degrees = 180 / Math.PI;

const defaultConfig = (): AircraftVisualConfig => ({
  version: 2,
  name: IS_MISSILE_EDITOR ? 'Untitled Missile Visual' : 'Untitled Aircraft',
  components: [{ id: ROOT_COMPONENT_ID, name: IS_MISSILE_EDITOR ? '外觀主體' : '飛機本體' }],
  parts: [],
});
let config: AircraftVisualConfig = defaultConfig();
let activeAircraft: AircraftJson | null = null;
let activeMissileId = 'stellarine17';
let previewController: AircraftModelController | MissileVisualController | null = null;
let previewExhaust: AircraftExhaustEffect | null = null;
let selectedId: string | null = null;
let selectedComponentId = ROOT_COMPONENT_ID;
let historyState: EditorHistory<AircraftVisualConfig> = createEditorHistory(clone(config));
/** Autosave slot for the model being edited (see persistence.ts). */
let persistSlot: string = SCRATCH_SLOT;
let toastTimer = 0;
let booleanOperation: 'union' | 'subtract' | 'intersect' | null = null;
let booleanFirstId: string | null = null;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x121720);
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
let cameraYaw = 0.72;
let cameraPitch = 0.38;
let cameraDistance = 11;
const updateCamera = (): void => {
  const horizontal = Math.cos(cameraPitch) * cameraDistance;
  camera.position.set(Math.sin(cameraYaw) * horizontal, Math.sin(cameraPitch) * cameraDistance, Math.cos(cameraYaw) * horizontal);
  camera.lookAt(0, 0, 0);
};
updateCamera();

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
scene.add(new THREE.HemisphereLight(0xe0e9f5, 0x252d39, 2.1));
const keyLight = new THREE.DirectionalLight(0xffffff, 3.2);
keyLight.position.set(7, 10, 8);
scene.add(keyLight);
const rimLight = new THREE.DirectionalLight(0x8fb7e8, 1.5);
rimLight.position.set(-7, 3, -6);
scene.add(rimLight);
const grid = new THREE.GridHelper(24, 24, 0x71849b, 0x303b4b);
grid.position.y = -1.7;
scene.add(grid);
const axes = new THREE.AxesHelper(3.5);
scene.add(axes);
const modelRoot = new THREE.Group();
scene.add(modelRoot);
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let dragging = false;
let lastPointer = { x: 0, y: 0 };
let dragDistance = 0;

const disposeModel = (): void => {
  previewExhaust?.dispose();
  previewExhaust = null;
  modelRoot.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
    else if (mesh.material) mesh.material.dispose();
  });
  modelRoot.clear();
};

const partLabel = (part: AircraftVisualPart): string => part.name?.trim() || part.id;
const selectedPart = (): AircraftVisualPart | undefined => config.parts.find((part) => part.id === selectedId);
const uniqueId = (base: string): string => {
  const clean = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'part';
  let id = clean;
  let index = 2;
  while (config.parts.some((part) => part.id === id) || config.components.some((component) => component.id === id)) id = `${clean}-${index++}`;
  return id;
};

const saveHistory = (): void => {
  pushEditorHistory(historyState, clone(config));
  updateHistoryButtons();
};
/** Loading a model starts a fresh history: undo must never cross models. */
const resetHistory = (): void => {
  historyState = createEditorHistory(clone(config));
  updateHistoryButtons();
};
const updateHistoryButtons = (): void => {
  ($('undo') as HTMLButtonElement).disabled = historyState.index <= 0;
  ($('redo') as HTMLButtonElement).disabled = historyState.index >= historyState.entries.length - 1;
};
const persist = (): void => {
  // persistEditorConfig validates first: an out-of-range value must not
  // overwrite the last good autosave (the model would vanish on reload).
  let result: ReturnType<typeof persistEditorConfig>;
  try {
    result = persistEditorConfig(localStorage, STORAGE_KEY, persistSlot, config);
  } catch {
    result = { ok: false, error: '本機儲存不可用；請記得匯出 JSON' };
  }
  $('autosave-status').textContent = result.ok
    ? `已自動暫存於此瀏覽器（${persistSlot}）`
    : `未暫存：${result.error}；已保留上一份有效暫存，修正後會自動暫存`;
};
const notify = (message: string): void => {
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 1900);
};

const renderModel = (): void => {
  disposeModel();
  previewController = null;
  try {
    const model = createModularAircraft(config);
    model.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const partGroup = object.parent;
      if (partGroup?.userData.partId === selectedId) {
        const original = object.material as THREE.MeshStandardMaterial;
        const highlighted = original.clone();
        highlighted.emissive = new THREE.Color(0x426fa8);
        highlighted.emissiveIntensity = 0.48;
        object.material = highlighted;
      }
    });
    modelRoot.add(model);
    previewController = IS_MISSILE_EDITOR ? new MissileVisualController(model, config.components) : new AircraftModelController(model, config.components);
    if (config.version === 3 && config.exhaust) {
      previewExhaust = new AircraftExhaustEffect(model, config.exhaust);
      previewExhaust.update({
        crashed: false, landed: false, power: readNumber('exhaust-preview-power', 0.85), afterburner: false,
      } as AircraftSnapshot, 0);
    }
    
  } catch (error) {
    notify(error instanceof Error ? error.message : '模型建立失敗');
    
  }
  setValue('model-name-input', config.name || 'Untitled Aircraft');
  setValue('model-key-input', config.aircraftKey ?? '');
  ($('model-key-input') as HTMLInputElement).disabled = Boolean(activeAircraft);
  $('selection-status').textContent = selectedPart() ? `細節：${selectedPart()!.name ?? selectedPart()!.id}` : `組件：${config.components.find((item) => item.id === selectedComponentId)?.name ?? '未選取'}`;
  fillExhaustInspector();
};

const defaultVisualExhaust = (): AircraftVisualExhaust => {
  const source = activeAircraft?.effects?.exhaust;
  return source ? clone(source) : {
    nozzles: [[-3, 0, 0]], flameColor: '#ff7b32', coreColor: '#fff1c2', smokeColor: '#77736f',
    length: 2.4, width: 0.32, afterburnerMultiplier: 1.8, smokeDensity: 0.45,
    smokeOpacity: 0.78, smokeSize: 24, smokeLifetimeSeconds: 9, smokeSpread: 1.8, smokeDriftDistance: 15,
    flameRadius: 0.16, flameTurbulence: 0.18, lightIntensity: 3.5, lightRange: 24, lightDecay: 2,
    powerThreshold: 0.12,
  };
};
const fillExhaustInspector = (): void => {
  $('exhaust-inspector').hidden = false;
  const enabled = config.version === 3 && Boolean(config.exhaust);
  ($('exhaust-enabled') as HTMLInputElement).checked = enabled;
  $('exhaust-settings').toggleAttribute('hidden', !enabled);
  $('exhaust-animation-sliders').toggleAttribute('hidden', !enabled);
  if (!enabled || !config.exhaust) return;
  setValue('exhaust-nozzles', JSON.stringify(config.exhaust.nozzles, null, 2));
  setValue('exhaust-flame-color', config.exhaust.flameColor);
  setValue('exhaust-core-color', config.exhaust.coreColor);
  setValue('exhaust-smoke-color', config.exhaust.smokeColor);
  setValue('exhaust-length', config.exhaust.length);
  setValue('exhaust-width', config.exhaust.width);
  setValue('exhaust-afterburner', config.exhaust.afterburnerMultiplier);
  setValue('exhaust-smoke-density', config.exhaust.smokeDensity);
  setValue('exhaust-smoke-opacity', config.exhaust.smokeOpacity ?? 0.78);
  setValue('exhaust-smoke-size', config.exhaust.smokeSize ?? 24);
  setValue('exhaust-smoke-lifetime', config.exhaust.smokeLifetimeSeconds ?? 9);
  setValue('exhaust-smoke-spread', config.exhaust.smokeSpread ?? 1.8);
  setValue('exhaust-smoke-drift', config.exhaust.smokeDriftDistance ?? 15);
  setValue('exhaust-halo-color', config.exhaust.haloColor ?? config.exhaust.flameColor);
  setValue('exhaust-core-length-ratio', config.exhaust.coreLengthRatio ?? 0.57);
  setValue('exhaust-core-width-ratio', config.exhaust.coreWidthRatio ?? 0.34);
  setValue('exhaust-opacity', config.exhaust.opacity ?? 1);
  setValue('exhaust-pulse-rate', config.exhaust.pulseRate ?? 12.5);
  setValue('exhaust-pulse-amplitude', config.exhaust.pulseAmplitude ?? 0.04);
  setValue('exhaust-flame-radius', config.exhaust.flameRadius ?? Math.max(0.03, config.exhaust.width / 2));
  setValue('exhaust-flame-turbulence', config.exhaust.flameTurbulence ?? 0.18);
  setValue('exhaust-light-intensity', config.exhaust.lightIntensity ?? 3.5);
  setValue('exhaust-light-range', config.exhaust.lightRange ?? 24);
  setValue('exhaust-light-decay', config.exhaust.lightDecay ?? 2);
  setValue('exhaust-threshold', config.exhaust.powerThreshold);
};
const commitExhaustEdit = (): void => {
  if (config.version !== 3 || !config.exhaust) return;
  try {
    const nozzles = JSON.parse(($('exhaust-nozzles') as HTMLTextAreaElement).value) as unknown;
    if (!Array.isArray(nozzles) || !nozzles.every((point) => Array.isArray(point) && point.length === 3 && point.every((value) => typeof value === 'number' && Number.isFinite(value)))) throw new Error('噴口座標必須是 [[x, y, z], ...] 數值陣列');
    config.exhaust = {
      nozzles: nozzles as [number, number, number][],
      flameColor: ($('exhaust-flame-color') as HTMLInputElement).value,
      coreColor: ($('exhaust-core-color') as HTMLInputElement).value,
      smokeColor: ($('exhaust-smoke-color') as HTMLInputElement).value,
      length: readNumber('exhaust-length', 2.4),
      width: readNumber('exhaust-width', 0.32),
      afterburnerMultiplier: readNumber('exhaust-afterburner', 1.8),
      smokeDensity: readNumber('exhaust-smoke-density', 0.45),
      smokeOpacity: readNumber('exhaust-smoke-opacity', 0.78),
      smokeSize: readNumber('exhaust-smoke-size', 24),
      smokeLifetimeSeconds: readNumber('exhaust-smoke-lifetime', 9),
      smokeSpread: readNumber('exhaust-smoke-spread', 1.8),
      smokeDriftDistance: readNumber('exhaust-smoke-drift', 15),
      haloColor: ($('exhaust-halo-color') as HTMLInputElement).value,
      coreLengthRatio: readNumber('exhaust-core-length-ratio', 0.57),
      coreWidthRatio: readNumber('exhaust-core-width-ratio', 0.34),
      opacity: readNumber('exhaust-opacity', 1),
      pulseRate: readNumber('exhaust-pulse-rate', 12.5),
      pulseAmplitude: readNumber('exhaust-pulse-amplitude', 0.04),
      flameRadius: readNumber('exhaust-flame-radius', 0.16),
      flameTurbulence: readNumber('exhaust-flame-turbulence', 0.18),
      lightIntensity: readNumber('exhaust-light-intensity', 3.5),
      lightRange: readNumber('exhaust-light-range', 24),
      lightDecay: readNumber('exhaust-light-decay', 2),
      powerThreshold: readNumber('exhaust-threshold', 0.12),
    };
    renderModel(); persist();
  } catch (error) { notify(error instanceof Error ? error.message : '尾焰設定格式錯誤'); }
};
$('exhaust-enabled').addEventListener('change', () => {
  if (($('exhaust-enabled') as HTMLInputElement).checked) {
    config.exhaust = defaultVisualExhaust();
    config.version = 3;
  } else {
    delete config.exhaust;
    config.version = 2;
  }
  saveHistory(); persist(); renderModel();
});
$('exhaust-settings').addEventListener('change', () => { commitExhaustEdit(); saveHistory(); });
$('exhaust-preview-power').addEventListener('input', () => {
  previewExhaust?.update({ crashed: false, landed: false, power: readNumber('exhaust-preview-power', 0.85), afterburner: false } as AircraftSnapshot, 1 / 60);
});

const shapeSymbol: Record<AircraftPartShape, string> = { box: '▧', roundedBox: '▣', cylinder: '▤', hollowCylinder: '◉', cone: '△', sphere: '●', capsule: '◍', torus: '◎', polygon: '⬡', lathe: '◉', mesh: '◆' };
const renderPartsList = (): void => {
  partsList.replaceChildren();
  const byId = new Map(config.components.map((component) => [component.id, component]));
  const children = new Map<string, AircraftVisualComponent[]>();
  for (const component of config.components) {
    if (!component.parent) continue;
    const list = children.get(component.parent) ?? [];
    list.push(component);
    children.set(component.parent, list);
  }
  const details = new Map<string, AircraftVisualPart[]>();
  for (const part of config.parts) {
    const list = details.get(part.componentId) ?? [];
    list.push(part);
    details.set(part.componentId, list);
  }
  const appendComponent = (component: AircraftVisualComponent, depth: number): void => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `part-entry component-entry${component.id === selectedComponentId && !selectedId ? ' selected' : ''}`;
    button.style.paddingLeft = `${10 + depth * 15}px`;
    const icon = document.createElement('span');
    icon.className = 'part-icon';
    icon.textContent = '▣';
    const label = document.createElement('span');
    label.textContent = component.name;
    button.append(icon, label);
    button.addEventListener('click', () => selectComponent(component.id));
    partsList.append(button);
    for (const part of details.get(component.id) ?? []) {
      const detail = document.createElement('button');
      detail.type = 'button';
      detail.className = `part-entry detail-entry${part.id === selectedId ? ' selected' : ''}`;
      detail.style.paddingLeft = `${25 + (depth + 1) * 15}px`;
      const detailIcon = document.createElement('span');
      detailIcon.className = 'part-icon';
      detailIcon.textContent = shapeSymbol[part.shape];
      const detailLabel = document.createElement('span');
      detailLabel.textContent = partLabel(part);
      detail.append(detailIcon, detailLabel);
      detail.addEventListener('click', () => selectPart(part.id));
      partsList.append(detail);
    }
    for (const child of children.get(component.id) ?? []) appendComponent(child, depth + 1);
  };
  const roots = config.components.filter((component) => !component.parent);
  for (const root of roots) appendComponent(root, 0);
  $('part-count').textContent = `${config.components.length} 個組件 · ${config.parts.length} 個細節`;
  
document.querySelectorAll<HTMLButtonElement>('[data-add-detail]').forEach((button) => {
    button.disabled = !selectedComponentId || !byId.has(selectedComponentId);
  });
  const duplicateComponentButton = $('duplicate-component') as HTMLButtonElement;
  const selectedComponent = config.components.find((component) => component.id === selectedComponentId);
  duplicateComponentButton.disabled = Boolean(selectedId) || !selectedComponent?.parent;
};

const setValue = (id: string, value: string | number): void => {
  ($(id) as HTMLInputElement).value = String(value);
};
const readNumber = (id: string, fallback: number): number => {
  const value = Number(($(id) as HTMLInputElement).value);
  return Number.isFinite(value) ? value : fallback;
};
const fillInspector = (): void => {
  const part = selectedPart();
  const component = config.components.find((item) => item.id === selectedComponentId);
  $('inspector-empty').toggleAttribute('hidden', Boolean(part || component));
  inspector.hidden = !part;
  $('component-inspector').toggleAttribute('hidden', !component || Boolean(part));
  if (component && !part) {
    setValue('component-name', component.name);
    setValue('component-id', component.id);
    const position = component.position ?? [0, 0, 0];
    const rotation = component.rotation ?? [0, 0, 0];
    ['x', 'y', 'z'].forEach((axis, index) => {
      setValue(`component-pos-${axis}`, position[index]);
      setValue(`component-rot-${axis}`, Number((rotation[index] * degrees).toFixed(2)));
    });
    const axisChannel = component.animation?.channel === 'pitch' || component.animation?.channel === 'roll' || component.animation?.channel === 'yaw';
    setValue('component-animation-channel', component.animation?.channel ?? '');
    setValue('missile-animation-channel', component.visualAnimation?.channel ?? ''); setValue('missile-animation-axis', component.visualAnimation?.axis ?? 'x'); setValue('missile-animation-min', component.visualAnimation?.min ?? (component.visualAnimation?.channel === 'spin' ? -4 : 0)); setValue('missile-animation-max', component.visualAnimation?.max ?? (component.visualAnimation?.channel === 'spin' ? 4 : component.visualAnimation?.channel === 'pulse' ? .08 : .025));
    setValue('component-animation-axis', component.animation?.axis ?? 'x');
    setValue('component-animation-min', Number(((component.animation?.min ?? (axisChannel ? -Math.PI / 4 : 0)) * degrees).toFixed(2)));
    setValue('component-animation-max', Number(((component.animation?.max ?? Math.PI / 4) * degrees).toFixed(2)));
    return;
  }
  if (!part) return;
  setValue('part-name', part.name ?? part.id);
  setValue('part-id', part.id);
  setValue('part-shape', part.shape);
  const position = part.position ?? [0, 0, 0];
  const rotation = part.rotation ?? [0, 0, 0];
  const scale = part.scale ?? [1, 1, 1];
  ['x', 'y', 'z'].forEach((axis, index) => {
    setValue(`pos-${axis}`, position[index]);
    setValue(`rot-${axis}`, Number((rotation[index] * degrees).toFixed(2)));
    setValue(`scale-${axis}`, scale[index]);
  });
  setValue('dim-width', part.width ?? 1);
  setValue('dim-height', part.height ?? 1);
  setValue('dim-depth', part.depth ?? 0.12);
  setValue('dim-radius', part.radius ?? 0.5);
  setValue('dim-inner-radius', part.innerRadius ?? (part.radius ?? 0.5) * 0.65);
  setValue('dim-radius-top', part.radiusTop ?? part.radius ?? 0.3);
  setValue('dim-radius-bottom', part.radiusBottom ?? part.radius ?? 0.3);
  setValue('dim-tube', part.tube ?? 0.05);
  setValue('dim-segments', part.radialSegments ?? part.tubularSegments ?? 16);
  setValue('dim-bevel', part.bevelSize ?? 0);
  setValue('dim-bevel-thickness', part.bevelThickness ?? 0.03);
  setValue('dim-bevel-segments', part.bevelSegments ?? 3);
  setValue('part-profile', JSON.stringify(part.profile ?? [[0.25,-0.5],[0.4,0],[0.2,0.5]], null, 2));
  setValue('part-vertices', JSON.stringify(part.vertices ?? [[1, 0], [0, 1], [-1, 0]], null, 2));
  setValue('part-color', part.color ?? '#738d83');
  setValue('part-metalness', part.metalness ?? 0.68);
  setValue('part-roughness', part.roughness ?? 0.32);
  setValue('part-opacity', part.opacity ?? 1);
  ($('part-visible') as HTMLInputElement).checked = part.visible ?? true;
  ['metalness', 'roughness', 'opacity'].forEach((key) => {
    $(`${key}-value`).textContent = Number((part as unknown as Record<string, number>)[key] ?? (key === 'opacity' ? 1 : key === 'metalness' ? .68 : .32)).toFixed(2);
  });
};
const selectComponent = (id: string): void => {
  selectedComponentId = id;
  selectedId = null;
  renderPartsList();
  fillInspector();
  renderModel();
};
const selectPart = (id: string | null): void => {
  if (id && booleanOperation) { applyBooleanPick(id); return; }
  selectedId = id;
  if (id) selectedComponentId = config.parts.find((part) => part.id === id)?.componentId ?? selectedComponentId;
  renderPartsList();
  fillInspector();
  renderModel();
};


const beginBoolean = (operation: 'union' | 'subtract' | 'intersect'): void => {
  const source = selectedPart();
  if (!source) { notify('請先選取第一個幾何物件'); return; }
  booleanOperation = operation;
  booleanFirstId = source.id;
  const labels = { union: '聯集', subtract: '差集', intersect: '交集' };
  $('boolean-status').textContent = `已選第一個物件「${partLabel(source)}」；再點選同組件中的第二個物件以執行${labels[operation]}。`;
  notify('請在模型清單或 3D 預覽中選第二個物件');
};
const cancelBoolean = (): void => {
  booleanOperation = null; booleanFirstId = null;
  $('boolean-status').textContent = '選取同一組件中的兩個物件進行布林運算。';
};
const applyBooleanPick = (secondId: string): void => {
  if (!booleanOperation || !booleanFirstId) return;
  if (secondId === booleanFirstId) { notify('請選擇另一個物件'); return; }
  const a = config.parts.find((part) => part.id === booleanFirstId);
  const b = config.parts.find((part) => part.id === secondId);
  if (!a || !b) { cancelBoolean(); notify('找不到指定物件'); return; }
  if (a.componentId !== b.componentId) { notify('布林運算目前要求兩個物件位於同一組件'); return; }
  try {
    const geometry = evaluateVisualBoolean(a, b, booleanOperation);
    const positions = geometry.getAttribute('position').array as ArrayLike<number>;
    const index = geometry.index?.array;
    if (!index || positions.length < 9 || index.length < 3) {
      geometry.dispose();
      throw new Error('運算結果沒有可用的三角網格');
    }
    const resultPart: AircraftVisualPart = {
      id: uniqueId(`boolean-${booleanOperation}`),
      name: `布林${booleanOperation === 'union' ? '聯集' : booleanOperation === 'subtract' ? '差集' : '交集'}結果`,
      shape: 'mesh', componentId: a.componentId, position: [0,0,0], rotation: [0,0,0], scale: [1,1,1],
      meshVertices: Array.from(positions), meshIndices: Array.from(index),
      color: a.color ?? '#8795a8', metalness: a.metalness ?? .68, roughness: b.roughness ?? .32,
    };
    geometry.dispose();
    config.parts = config.parts.filter((part) => part.id !== a.id && part.id !== b.id);
    config.parts.push(resultPart);
    cancelBoolean(); saveHistory(); persist(); selectPart(resultPart.id);
    notify('布林運算完成；原始兩個物件已替換為可匯出的網格');
  } catch (error) {
    notify(error instanceof Error ? `布林運算失敗：${error.message}` : '布林運算失敗');
    cancelBoolean();
  }
};

const loadMissileVisual = (weaponId: string): void => {
  const weapon = weaponCatalog.find((item) => item.id === weaponId);
  if (!weapon) { notify('找不到所選導彈外觀'); return; }
  try {
    activeMissileId = weapon.id;
    activeAircraft = null;
    const stored = storedVisual(weapon.id);
    const visual = stored
      ? normalizeAircraftVisualConfig(JSON.parse(stored) as AircraftVisualInput)
      : buildWeaponVisualConfig(weapon.id, weapon.color, weapon.name);
    visual.name = visual.name || weapon.name;
    loadConfig(visual, `已載入「${weapon.name}」外觀模型`);
    setValue('model-name-input', visual.name);
    ($('missile-select') as HTMLSelectElement).value = weapon.id;
  } catch (error) {
    notify(error instanceof Error ? `導彈外觀載入失敗：${error.message}` : '導彈外觀載入失敗');
  }
};

const commitEdit = (): void => {
  const part = selectedPart();
  if (!part) return;
  const nextId = ($( 'part-id') as HTMLInputElement).value.trim();
  if (!nextId || (nextId !== part.id && (config.parts.some((item) => item.id === nextId) || config.components.some((item) => item.id === nextId)))) {
    notify('ID 不可空白或與其他零件重複');
    setValue('part-id', part.id);
    return;
  }
  const oldId = part.id;
  part.id = nextId;
  if (oldId !== nextId) {
    selectedId = nextId;
  }
  part.name = ($('part-name') as HTMLInputElement).value.trim() || part.id;
  part.shape = ($('part-shape') as HTMLSelectElement).value as AircraftPartShape;
  part.position = ['x', 'y', 'z'].map((axis) => readNumber(`pos-${axis}`, 0)) as [number, number, number];
  part.rotation = ['x', 'y', 'z'].map((axis) => readNumber(`rot-${axis}`, 0) * radians) as [number, number, number];
  part.scale = ['x', 'y', 'z'].map((axis) => Math.max(.01, readNumber(`scale-${axis}`, 1))) as [number, number, number];
  part.width = Math.max(.01, readNumber('dim-width', 1));
  part.height = Math.max(.01, readNumber('dim-height', 1));
  part.depth = Math.max(.01, readNumber('dim-depth', .12));
  part.radius = Math.max(.02, readNumber('dim-radius', .5));
  part.innerRadius = Math.min(part.radius - .01, Math.max(.01, readNumber('dim-inner-radius', part.radius * .65)));
  part.radiusTop = Math.max(.01, readNumber('dim-radius-top', .3));
  part.radiusBottom = Math.max(.01, readNumber('dim-radius-bottom', .3));
  part.tube = Math.max(.01, readNumber('dim-tube', .05));
  part.radialSegments = Math.max(3, Math.min(96, Math.round(readNumber('dim-segments', 16))));
  part.tubularSegments = part.radialSegments;
  part.bevelSize = Math.max(0, readNumber('dim-bevel', 0));
  part.bevelThickness = Math.max(0, readNumber('dim-bevel-thickness', 0.03));
  part.bevelSegments = Math.max(1, Math.min(12, Math.round(readNumber('dim-bevel-segments', 3))));
  try {
    const profile = JSON.parse(($('part-profile') as HTMLTextAreaElement).value) as unknown;
    if (!Array.isArray(profile) || profile.length < 2 || !profile.every((point) => Array.isArray(point) && point.length === 2 && point.every((v) => typeof v === 'number' && Number.isFinite(v)) && point[0] >= 0)) throw new Error('旋轉曲面截面必須至少包含兩組 [非負半徑, Y]');
    part.profile = profile as [number, number][];
  } catch (error) { notify(error instanceof Error ? error.message : '截面 JSON 格式錯誤'); return; }
  try {
    const vertices = JSON.parse(($('part-vertices') as HTMLTextAreaElement).value) as unknown;
    if (!Array.isArray(vertices) || vertices.length < 3 || !vertices.every((point) => Array.isArray(point) && point.length === 2 && point.every((v) => typeof v === 'number' && Number.isFinite(v)))) {
      throw new Error('頂點必須是至少 3 組 [x, y] 數值');
    }
    part.vertices = vertices as [number, number][];
  } catch (error) {
    notify(error instanceof Error ? error.message : '頂點 JSON 格式錯誤');
    return;
  }
  part.color = ($('part-color') as HTMLInputElement).value;
  part.metalness = readNumber('part-metalness', .68);
  part.roughness = readNumber('part-roughness', .32);
  part.opacity = readNumber('part-opacity', 1);
  part.visible = ($('part-visible') as HTMLInputElement).checked;
  renderPartsList();
  renderModel();
  persist();
};

const addComponent = (): void => {
  const parent = config.components.find((item) => item.id === selectedComponentId);
  if (!parent) { notify('請先選取一個有效組件'); return; }
  const index = config.components.length;
  const component: AircraftVisualComponent = {
    id: uniqueId(`component-${index + 1}`),
    name: `新組件 ${index + 1}`,
    parent: parent.id,
  };
  config.components.push(component);
  saveHistory(); persist();
  selectComponent(component.id);
  notify('已新增子組件；可在右側修改名稱');
};
const addPart = (shape: AircraftPartShape): void => {
  if (!config.components.some((component) => component.id === selectedComponentId)) {
    notify('請先選取要新增細節的組件'); return;
  }
  const index = config.parts.length + 1;
  const shapeNames: Record<AircraftPartShape, string> = {
    box: '方塊', roundedBox: '圓角方體', cylinder: '圓柱', hollowCylinder: '空心圓筒',
    cone: '圓錐', sphere: '球體', capsule: '膠囊體', torus: '圓環', polygon: '擠出輪廓', lathe: '旋轉曲面', mesh: '布林網格',
  };
  const part: AircraftVisualPart = {
    id: uniqueId(`${shape}-${index}`),
    name: `${shapeNames[shape]} ${index}`,
    shape,
    componentId: selectedComponentId,
    position: [0, 0, 0],
    color: '#8795a8',
    metalness: .68,
    roughness: .32,
  };
  if (shape === 'roundedBox') { part.width = 1; part.height = .6; part.depth = .6; part.bevelSize = .08; part.bevelThickness = .03; part.bevelSegments = 3; }
  if (shape === 'capsule') { part.radius = .25; part.height = .8; part.radialSegments = 24; }
  if (shape === 'lathe') { part.profile = [[.22,-.5],[.38,-.25],[.42,.15],[.18,.5]]; part.radialSegments = 32; }
  if (shape === 'hollowCylinder') {
    part.radius = 0.5;
    part.innerRadius = 0.32;
    part.height = 1;
    part.radialSegments = 32;
    part.color = '#aab4c2';
  }
  if (shape === 'polygon') {
    part.plane = 'xz';
    part.depth = .12;
    part.vertices = [[.9, 0], [.2, 1.8], [-1.2, 1.8], [-1.45, 0]];
  }
  config.parts.push(part);
  saveHistory();
  persist();
  selectPart(part.id);
};
const addCannonVisual = (): void => {
  const component: AircraftVisualComponent = {
    id: uniqueId('cannon'),
    name: '機炮',
    parent: selectedComponentId,
  };
  config.components.push(component);
  selectedComponentId = component.id;
  saveHistory(); persist(); selectComponent(component.id);
  notify('已新增機炮組件；現在可新增其幾何細節');
};
const addCockpitInterior = (): void => {
  const parent = config.components.find((component) => component.id === selectedComponentId);
  if (!parent) { notify('請先選取飛機本體或有效組件'); return; }
  if (config.components.some((component) => component.id === 'cockpit-interior')) {
    notify('模型中已存在座艙內飾組件'); return;
  }
  const addComponentNode = (id: string, name: string, position: [number, number, number], animation?: AircraftVisualComponent['animation']): string => {
    const actualId = uniqueId(id);
    config.components.push({ id: actualId, name, parent: parent.id, position, animation });
    return actualId;
  };
  const addDetail = (componentId: string, id: string, name: string, shape: AircraftPartShape, values: Partial<AircraftVisualPart>): void => {
    config.parts.push({
      id: uniqueId(id), componentId, name, shape, color: '#303b42',
      metalness: .42, roughness: .58, ...values,
    });
  };
  const interior = addComponentNode('cockpit-interior', '座艙內飾', [0, 0, 0]);
  const tub = addComponentNode('cockpit-tub', '座艙底槽', [0, 0, 0]);
  config.components[config.components.length - 1].parent = interior;
  addDetail(tub, 'cockpit-floor', '座艙地板', 'box', { width: 2.8, height: .16, depth: 1.55, position: [-.2, -.22, 0], color: '#202a2e' });
  addDetail(tub, 'cockpit-sidewall-left', '左側內壁', 'box', { width: 2.35, height: .62, depth: .12, position: [-.15, .12, -.7], color: '#39464b' });
  addDetail(tub, 'cockpit-sidewall-right', '右側內壁', 'box', { width: 2.35, height: .62, depth: .12, position: [-.15, .12, .7], color: '#39464b' });

  const panel = addComponentNode('instrument-panel', '儀表板', [.88, .48, 0]);
  config.components[config.components.length - 1].parent = interior;
  addDetail(panel, 'instrument-panel-body', '儀表板本體', 'box', { width: .18, height: .72, depth: 1.48, rotation: [0, 0, -.16], color: '#151d22' });
  for (const [side, z] of [['left', -.39], ['right', .39]] as const) {
    addDetail(panel, `mfd-${side}`, side === 'left' ? '左多功能顯示器' : '右多功能顯示器', 'box', {
      width: .055, height: .31, depth: .43, position: [-.105, .08, z], color: '#102d32',
      metalness: .18, roughness: .22,
    });
  }
  for (const z of [-.66, .66]) {
    addDetail(panel, `panel-dial-${z}`, '圓形儀表', 'cylinder', {
      radius: .105, height: .045, radialSegments: 24, position: [-.11, -.18, z], rotation: [0, 0, Math.PI / 2], color: '#aab5ad',
    });
  }
  addDetail(panel, 'panel-center-display', '中央狀態顯示器', 'box', { width: .05, height: .2, depth: .25, position: [-.11, .34, 0], color: '#183c3d', metalness: .12 });

  const hud = addComponentNode('hud', '抬頭顯示器', [1.22, .92, 0]);
  config.components[config.components.length - 1].parent = interior;
  addDetail(hud, 'hud-combiner', 'HUD 透明反射片', 'box', { width: .025, height: .34, depth: .42, position: [0, .05, 0], color: '#76c9ad', opacity: .22, metalness: .05, roughness: .12 });
  addDetail(hud, 'hud-frame', 'HUD 支架', 'box', { width: .12, height: .06, depth: .52, position: [-.04, -.15, 0], color: '#69777a' });

  const seat = addComponentNode('pilot-seat', '飛行員座椅', [-.62, .02, 0]);
  config.components[config.components.length - 1].parent = interior;
  addDetail(seat, 'seat-cushion', '座椅坐墊', 'box', { width: .82, height: .2, depth: .78, position: [0, .04, 0], color: '#303b3b' });
  addDetail(seat, 'seat-back', '座椅靠背', 'box', { width: .2, height: .88, depth: .78, position: [-.28, .48, 0], rotation: [0, 0, -.12], color: '#263232' });
  addDetail(seat, 'seat-headrest', '頭枕', 'box', { width: .2, height: .24, depth: .42, position: [-.39, .98, 0], color: '#45514d' });

  const stick = addComponentNode('control-stick', '操縱桿', [.02, .02, 0], { channel: 'pitch', axis: 'z', min: -12 * radians, max: 12 * radians });
  config.components[config.components.length - 1].parent = interior;
  addDetail(stick, 'stick-base', '操縱桿底座', 'cylinder', { radius: .14, height: .1, position: [0, .02, 0], color: '#64716b' });
  addDetail(stick, 'stick-shaft', '操縱桿桿身', 'cylinder', { radius: .035, height: .48, position: [0, .27, 0], color: '#9aa49d' });
  addDetail(stick, 'stick-grip', '操縱桿握把', 'box', { width: .14, height: .16, depth: .12, position: [0, .53, 0], color: '#222b2b' });

  const throttle = addComponentNode('throttle-quadrant', '油門控制台', [.05, .04, .57]);
  config.components[config.components.length - 1].parent = interior;
  addDetail(throttle, 'throttle-base', '油門底座', 'box', { width: .72, height: .22, depth: .34, color: '#252f32' });
  addDetail(throttle, 'throttle-lever', '油門桿', 'cylinder', { radius: .035, height: .34, position: [0, .25, 0], rotation: [0, 0, -.2], color: '#aab4ad' });
  addDetail(throttle, 'throttle-grip', '油門握把', 'sphere', { radius: .085, position: [-.035, .42, 0], color: '#3e514a' });

  for (const [side, z] of [['left', -.69], ['right', .69]] as const) {
    const consoleId = addComponentNode(`${side}-console`, side === 'left' ? '左側控制台' : '右側控制台', [-.05, .08, z]);
    config.components[config.components.length - 1].parent = interior;
    addDetail(consoleId, `${side}-console-base`, '側邊控制台', 'box', { width: 1.6, height: .2, depth: .28, color: '#303b3e' });
    for (let i = 0; i < 4; i++) addDetail(consoleId, `${side}-switch-${i + 1}`, '實體開關', 'cylinder', {
      radius: .035, height: .1, radialSegments: 10, position: [-.48 + i * .3, .13, 0], color: '#a8b5ac',
    });
  }

  const gearLever = addComponentNode('gear-lever', '起落架控制桿', [-.05, .08, -.57], { channel: 'gear', axis: 'z', min: 0, max: -25 * radians });
  config.components[config.components.length - 1].parent = interior;
  addDetail(gearLever, 'gear-lever-base', '起落架控制台', 'box', { width: .22, height: .12, depth: .2, color: '#303b3e' });
  addDetail(gearLever, 'gear-lever-shaft', '起落架控制桿', 'cylinder', { radius: .025, height: .22, position: [0, .15, 0], rotation: [0, 0, -.15], color: '#aab4ad' });
  addDetail(gearLever, 'gear-lever-grip', '起落架握把', 'sphere', { radius: .055, position: [0, .28, 0], color: '#8c9c90' });

  const canopy = addComponentNode('cockpit-canopy', '座艙罩', [-.35, .55, 0], { channel: 'canopy', axis: 'z', min: 0, max: 48 * radians });
  config.components[config.components.length - 1].parent = interior;
  addDetail(canopy, 'canopy-glass', '座艙罩透明罩', 'sphere', {
    radius: 1, scale: [1.55, .68, .86], position: [.35, .12, 0], color: '#73b9c6',
    opacity: .14, metalness: .08, roughness: .12,
  });
  addDetail(canopy, 'canopy-frame', '座艙罩邊框', 'torus', {
    radius: .82, tube: .035, position: [.35, .1, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.8, 1, 1], color: '#657b80',
  });

  saveHistory(); persist(); selectComponent(interior);
  notify('已建立座艙內飾：儀表、MFD、HUD、操縱桿、油門、座椅、側台與座艙罩');
};

const duplicateSelected = (mirror = false): void => {
  const source = selectedPart();
  if (!source) return;
  const copyPart = clone(source);
  copyPart.id = uniqueId(`${source.id}-copy`);
  copyPart.name = `${partLabel(source)} 複本`;
  if (copyPart.position) {
    copyPart.position[0] += mirror ? 0 : .35;
    copyPart.position[2] = mirror ? -copyPart.position[2] : copyPart.position[2] + .35;
  }
  if (mirror) {
    if (copyPart.plane === 'xz' && copyPart.vertices) copyPart.vertices = copyPart.vertices.map(([x, y]) => [x, -y]);
    else if (copyPart.plane === 'xy') copyPart.scale = [copyPart.scale?.[0] ?? 1, copyPart.scale?.[1] ?? 1, -(copyPart.scale?.[2] ?? 1)];
    else if (copyPart.rotation) copyPart.rotation[1] *= -1;
  }
  config.parts.push(copyPart);
  saveHistory();
  persist();
  selectPart(copyPart.id);
};
const duplicateSelectedComponent = (): void => {
  if (selectedId) { notify('請先選取組件，而不是單一細節'); return; }
  const source = config.components.find((component) => component.id === selectedComponentId);
  if (!source) { notify('請先選取要複製的組件'); return; }
  if (!source.parent) { notify('根組件不可複製；請選取它底下的子組件'); return; }
  try {
    const duplicated = duplicateComponentSubtree(config.components, config.parts, source.id);
    config.components = duplicated.components;
    config.parts = duplicated.parts;
    saveHistory();
    persist();
    selectComponent(duplicated.rootId);
    notify(`已複製「${source.name}」及其所有子組件與細節`);
  } catch (error) {
    notify(error instanceof Error ? error.message : '組件複製失敗');
  }
};
const deleteSelected = (): void => {
  if (selectedId) {
    config.parts = config.parts.filter((part) => part.id !== selectedId);
    saveHistory(); persist(); selectComponent(selectedComponentId);
    return;
  }
  if (!selectedComponentId) return;
  const component = config.components.find((item) => item.id === selectedComponentId);
  if (!component || !component.parent) { notify('飛機本體根組件不可刪除'); return; }
  const removeIds = new Set<string>([component.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const child of config.components) {
      if (child.parent && removeIds.has(child.parent) && !removeIds.has(child.id)) {
        removeIds.add(child.id); changed = true;
      }
    }
  }
  config.components = config.components.filter((item) => !removeIds.has(item.id));
  config.parts = config.parts.filter((part) => !removeIds.has(part.componentId));
  selectedComponentId = component.parent;
  selectedId = null;
  saveHistory(); persist(); selectComponent(selectedComponentId);
  notify('已刪除組件及其所有子組件與細節');
};
const loadConfig = (input: AircraftVisualInput, message: string, slot?: string): void => {
  const next = normalizeAircraftVisualConfig(input);
  const testModel = createModularAircraft(next);
  testModel.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
    else if (mesh.material) mesh.material.dispose();
  });
  config = clone(next);
  selectedId = null;
  selectedComponentId = config.components.find((component) => !component.parent)!.id;
  persistSlot = slot ?? (IS_MISSILE_EDITOR
    ? activeMissileId
    : activeAircraft?.key ?? independentSlot(config.aircraftKey));
  resetHistory(); persist();
  renderPartsList(); fillInspector(); renderModel();
  notify(message);
};



const validateAircraftRecord = (aircraft: AircraftJson): AircraftJson => {
  AircraftDefinition.fromJson(aircraft, `editor import: ${aircraft.key || 'unknown'}`);
  const registered = aircraftRegistry.find(aircraft.key);
  if (!registered || registered.id !== aircraft.id) throw new Error(`機型 ${aircraft.key} 不存在於目前遊戲註冊表；請勿以未知 key 覆蓋正式資料`);
  return aircraft;
};

const applyLegacyAircraftExhaust = (visual: AircraftVisualConfig, aircraft: AircraftJson): AircraftVisualConfig => {
  // Old aircraft records kept exhaust under effects.exhaust. Promote it only when
  // the visual asset has no V3 exhaust of its own, so hand-authored V3 remains canonical.
  if (visual.version !== 3 && aircraft.effects?.exhaust) {
    visual.version = 3;
    visual.exhaust = clone(aircraft.effects.exhaust);
  }
  return visual;
};
const makeAircraftVisual = (aircraft: AircraftJson): AircraftVisualConfig => {
  const visual = aircraft.visual
    ? normalizeAircraftVisualConfig(aircraft.visual)
    : loadAircraftVisualConfig(aircraft.key) ?? normalizeAircraftVisualConfig({ version: 1, name: aircraft.displayName, aircraftKey: aircraft.key, parts: [] });
  applyLegacyAircraftExhaust(visual, aircraft);
  visual.aircraftKey = aircraft.key;
  visual.name = aircraft.displayName;
  return visual;
};
const loadAircraftRecord = (aircraft: AircraftJson, message = ''): void => {
  const stored = storedVisual(aircraft.key);
  const next = stored
    ? applyLegacyAircraftExhaust(normalizeAircraftVisualConfig(JSON.parse(stored) as AircraftVisualInput), aircraft)
    : makeAircraftVisual(aircraft);
  next.aircraftKey = aircraft.key;
  next.name = next.name || aircraft.displayName;
  activeAircraft = clone(aircraft);
  loadConfig(next, message || `已載入 ${aircraft.displayName}；使用與遊戲相同的機型資料`);
  setValue('model-name-input', next.name);
  setValue('model-key-input', aircraft.key);
};


const aircraftSelect = $('aircraft-select') as HTMLSelectElement;
const missileSelect = $('missile-select') as HTMLSelectElement;
const populateMissileSelector = (selectedId = 'stellarine17'): void => {
  missileSelect.replaceChildren();
  for (const weapon of weaponCatalog) {
    const option = document.createElement('option');
    option.value = weapon.id;
    option.textContent = `${weapon.id} — ${weapon.name}`;
    missileSelect.append(option);
  }
  if (weaponCatalog.some((weapon) => weapon.id === selectedId)) missileSelect.value = selectedId;
};
$('load-missile').addEventListener('click', () => loadMissileVisual(missileSelect.value));
const populateAircraftSelector = (selectedKey?: string): void => {
  aircraftSelect.replaceChildren();
  for (const aircraft of aircraftRegistry.list()) {
    const option = document.createElement('option');
    option.value = aircraft.key;
    option.textContent = `${aircraft.key} — ${aircraft.displayName}`;
    aircraftSelect.append(option);
  }
  if (selectedKey && aircraftDataByKey.has(selectedKey)) aircraftSelect.value = selectedKey;
};
$('load-aircraft').addEventListener('click', () => {
  const aircraft = aircraftDataByKey.get(aircraftSelect.value);
  if (!aircraft) { notify('找不到所選機型資料'); return; }
  try { loadAircraftRecord(aircraft); } catch (error) { notify(error instanceof Error ? error.message : '機型載入失敗'); }
});

const jsonPanel = $('json-panel');
const jsonText = $('json-text') as HTMLTextAreaElement;
const jsonStatus = $('json-error');
const setJsonStatus = (message: string, success = false): void => {
  jsonStatus.textContent = message;
  jsonStatus.hidden = !message;
  jsonStatus.className = success ? 'json-success' : 'json-error';
};
const openJsonPanel = (mode: 'import' | 'export'): void => {
  const missileAssetPath = `src/encyclopedia/weapon-visuals/models/${activeMissileId}.json`;
  const aircraftAssetPath = `src/aircraft/visuals/${activeAircraft?.key ?? config.aircraftKey ?? 'aircraft-key'}.json`;
  $('json-title').textContent = IS_MISSILE_EDITOR ? (mode === 'import' ? '貼上導彈外觀 JSON' : '導彈外觀 JSON（可複製）') : (mode === 'import' ? '貼上視覺模型 JSON' : '視覺模型 JSON（可複製）');
  $('json-help').textContent = IS_MISSILE_EDITOR
    ? (mode === 'import' ? `僅接受 missile-visual v1 純外觀 JSON。匯出後請存成 ${missileAssetPath}。` : `僅匯出外觀幾何、材質與外觀動畫，不含任何遊戲系統資料。請將 JSON 存成 ${missileAssetPath}。`)
    : (mode === 'import' ? '請貼上純視覺 V2/V3 JSON（V3 另含 exhaust）；也相容舊版完整機型 JSON。載入前會驗證格式並試建 3D 模型。' : `只匯出目前外觀的純視覺 JSON（無尾焰為 V2、有尾焰為 V3）；不包含或修改 physics、cockpit、specs。請存成 ${aircraftAssetPath}。`);
  const exportData = IS_MISSILE_EDITOR ? { kind: 'missile-visual', version: 1, id: activeMissileId, visual: config } : { ...config, aircraftKey: activeAircraft?.key ?? config.aircraftKey };
  const copyButton = $('json-copy') as HTMLButtonElement;
  copyButton.disabled = true;
  jsonText.value = '';
  setJsonStatus('');
  if (mode === 'export') {
    const serialized = JSON.stringify(exportData, null, 2);
    try {
      // Validate the exact serialized payload through the same parser/model builder used on import.
      if (IS_MISSILE_EDITOR) { const data = JSON.parse(serialized) as { kind?: string; version?: number; id?: string; visual?: AircraftVisualInput }; if (data.kind !== 'missile-visual' || data.version !== 1 || data.id !== activeMissileId || !data.visual) throw new Error('導彈外觀 JSON 格式錯誤或 ID 不符'); normalizeAircraftVisualConfig(data.visual); } else validateEditorImportPayload(JSON.parse(serialized) as unknown);
      jsonText.value = serialized;
      copyButton.disabled = false;
      setJsonStatus(
        `驗證通過：純視覺 V2/V3 格式與 3D 模型建立均正常。請存成 ${IS_MISSILE_EDITOR ? missileAssetPath : aircraftAssetPath}。`,
        true,
      );
    } catch (error) {
      jsonText.value = serialized;
      setJsonStatus(`匯出驗證失敗，已停用複製。請先修正問題：\n${error instanceof Error ? error.message : '未知驗證錯誤'}`);
    }
  }
  ($('json-load') as HTMLButtonElement).hidden = mode !== 'import';
  copyButton.hidden = mode !== 'export';
  jsonPanel.hidden = false;
  jsonText.focus();
};
$('export').addEventListener('click', () => openJsonPanel('export'));
$('import').addEventListener('click', () => openJsonPanel('import'));
$('json-close').addEventListener('click', () => { jsonPanel.hidden = true; });
$('json-load').addEventListener('click', () => {
  try {
    const raw = JSON.parse(jsonText.value) as unknown;
    if (IS_MISSILE_EDITOR) { const data = raw as { kind?: string; version?: number; id?: string; visual?: AircraftVisualInput }; if (data.kind !== 'missile-visual' || data.version !== 1 || !data.visual) throw new Error('請提供 missile-visual v1 格式；不接受機型或遊戲系統資料'); const id = data.id ?? activeMissileId; if (!weaponCatalog.some((weapon) => weapon.id === id)) throw new Error(`未知導彈外觀 ID：${id}；請先在遊戲裝備圖鑑建立對應項目`); activeMissileId = id; activeAircraft = null; loadConfig(normalizeAircraftVisualConfig(data.visual), '導彈純外觀資料匯入成功'); missileSelect.value = id; jsonPanel.hidden = true; setJsonStatus(''); return; }
    const parsed = raw as AircraftVisualInput | AircraftJson;
    validateEditorImportPayload(parsed);
    if ('physics' in parsed && parsed.physics && 'key' in parsed) {
      const aircraft = parsed as AircraftJson;
      const valid = validateAircraftRecord(aircraft);
      activeAircraft = clone(valid);
      const visual = valid.visual ? normalizeAircraftVisualConfig(valid.visual) : makeAircraftVisual(valid);
      visual.aircraftKey = valid.key;
      visual.name = visual.name || valid.displayName;
      loadConfig(visual, `已匯入完整機型資料：${valid.key}`);
      setValue('model-name-input', visual.name);
      setValue('model-key-input', valid.key);
      populateAircraftSelector(valid.key);
    } else {
      activeAircraft = null;
      loadConfig(parsed as AircraftVisualInput, '舊版獨立視覺 JSON 載入成功');
    }
    setJsonStatus('');
    jsonPanel.hidden = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'JSON 格式錯誤';
    setJsonStatus(message);
    notify(message);
  }
});
$('json-copy').addEventListener('click', () => {
  jsonText.focus();
  jsonText.select();
  const copied = document.execCommand('copy');
  notify(copied ? 'JSON 已複製' : '請手動選取文字並複製');
});

document.querySelectorAll<HTMLButtonElement>('[data-add-detail]').forEach((button) => button.addEventListener('click', () => addPart(button.dataset.addDetail as AircraftPartShape)));
document.querySelectorAll<HTMLButtonElement>('[data-boolean]').forEach((button) => button.addEventListener('click', () => beginBoolean(button.dataset.boolean as 'union' | 'subtract' | 'intersect')));
$('boolean-cancel').addEventListener('click', cancelBoolean);
$('add-component').addEventListener('click', addComponent);
$('add-cannon').addEventListener('click', addCannonVisual);
$('add-cockpit').addEventListener('click', addCockpitInterior);

$('duplicate').addEventListener('click', () => duplicateSelected(false));
$('duplicate-component').addEventListener('click', duplicateSelectedComponent);
$('mirror').addEventListener('click', () => duplicateSelected(true));
$('delete').addEventListener('click', deleteSelected);
$('clear-model').addEventListener('click', () => {
  if (!config.parts.length && config.components.length <= 1) return;
  if (!window.confirm('確定清空目前模型的所有組件與細節？')) return;
  config.components = [{ id: ROOT_COMPONENT_ID, name: IS_MISSILE_EDITOR ? '外觀主體' : '飛機本體' }];
  config.parts = [];
  selectedComponentId = ROOT_COMPONENT_ID;
  selectedId = null;
  saveHistory();
  persist();
  selectPart(null);
});
$('load-sample').addEventListener('click', () => {
  if (IS_MISSILE_EDITOR) return;
  activeAircraft = null;
  try {
    // The example edits autosave under their own slot; restore them instead
    // of silently overwriting with the pristine sample. An emptied model
    // (clear-model) counts as "no save", so the sample can be reset.
    const stored = storedVisual(SAMPLE_SLOT);
    const restored = stored
      ? normalizeAircraftVisualConfig(JSON.parse(stored) as AircraftVisualInput)
      : null;
    if (restored && restored.parts.length > 0) {
      loadConfig(restored, '已恢復獨立 Crotalus-21 範例的本機暫存（清空模型後再載入可重置範例）', SAMPLE_SLOT);
      return;
    }
  } catch { /* corrupt sample save: fall through to the pristine sample */ }
  loadConfig(sampleAircraft as AircraftVisualInput, '已載入獨立 Crotalus-21 範例（非註冊機型資料）', SAMPLE_SLOT);
});
$('undo').addEventListener('click', () => {
  const entry = undoEditorHistory(historyState);
  if (!entry) return;
  config = clone(entry);
  selectedId = config.parts.find((part) => part.id === selectedId)?.id ?? null;
  selectedComponentId = config.components.find((component) => component.id === selectedComponentId)?.id ?? config.components[0]?.id ?? ROOT_COMPONENT_ID;
  renderPartsList(); fillInspector(); renderModel(); persist(); updateHistoryButtons();
});
$('redo').addEventListener('click', () => {
  const entry = redoEditorHistory(historyState);
  if (!entry) return;
  config = clone(entry);
  selectedId = config.parts.find((part) => part.id === selectedId)?.id ?? null;
  selectedComponentId = config.components.find((component) => component.id === selectedComponentId)?.id ?? config.components[0]?.id ?? ROOT_COMPONENT_ID;
  renderPartsList(); fillInspector(); renderModel(); persist(); updateHistoryButtons();
});

inspector.addEventListener('input', (event) => {
  const target = event.target as HTMLElement;
  if (['part-name', 'part-id', 'part-vertices'].includes(target.id)) return;
  commitEdit();
});
inspector.addEventListener('change', () => {
  commitEdit();
  saveHistory();
});
$('part-name').addEventListener('change', () => { commitEdit(); saveHistory(); });
$('part-id').addEventListener('change', () => { commitEdit(); saveHistory(); });
$('part-shape').addEventListener('change', () => { commitEdit(); saveHistory(); });
$('part-metalness').addEventListener('input', () => $('metalness-value').textContent = readNumber('part-metalness', .68).toFixed(2));
$('part-roughness').addEventListener('input', () => $('roughness-value').textContent = readNumber('part-roughness', .32).toFixed(2));
$('part-opacity').addEventListener('input', () => $('opacity-value').textContent = readNumber('part-opacity', 1).toFixed(2));

const commitComponentEdit = (): void => {
  const component = config.components.find((item) => item.id === selectedComponentId);
  if (!component) return;
  const nextId = ($('component-id') as HTMLInputElement).value.trim();
  if (!nextId || (nextId !== component.id && (config.components.some((item) => item.id === nextId) || config.parts.some((part) => part.id === nextId)))) {
    notify('組件 ID 不可空白或重複'); setValue('component-id', component.id); return;
  }
  const oldId = component.id;
  component.id = nextId;
  if (oldId !== nextId) {
    for (const item of config.components) if (item.parent === oldId) item.parent = nextId;
    for (const part of config.parts) if (part.componentId === oldId) part.componentId = nextId;
    selectedComponentId = nextId;
  }
  component.name = ($('component-name') as HTMLInputElement).value.trim() || component.id;
  component.position = ['x','y','z'].map((axis) => readNumber(`component-pos-${axis}`, 0)) as [number,number,number];
  component.rotation = ['x','y','z'].map((axis) => readNumber(`component-rot-${axis}`, 0) * radians) as [number,number,number];
  const channel = ($('component-animation-channel') as HTMLSelectElement).value;
  const missileChannel = ($('missile-animation-channel') as HTMLSelectElement).value;
  if (IS_MISSILE_EDITOR) { delete component.animation; if (missileChannel) component.visualAnimation = { channel: missileChannel as NonNullable<AircraftVisualComponent['visualAnimation']>['channel'], axis: ($('missile-animation-axis') as HTMLSelectElement).value as 'x' | 'y' | 'z', min: readNumber('missile-animation-min', missileChannel === 'spin' ? -4 : 0), max: readNumber('missile-animation-max', missileChannel === 'spin' ? 4 : missileChannel === 'pulse' ? .08 : .025) }; else delete component.visualAnimation; }
  else if (channel) {
    const axisChannel = channel === 'pitch' || channel === 'roll' || channel === 'yaw';
    component.animation = {
      channel: channel as NonNullable<AircraftVisualComponent['animation']>['channel'],
      axis: ($('component-animation-axis') as HTMLSelectElement).value as 'x' | 'y' | 'z',
      min: readNumber('component-animation-min', axisChannel ? -45 : 0) * radians,
      max: readNumber('component-animation-max', 45) * radians,
    };
  } else {
    delete component.animation; delete component.visualAnimation;
  }
  renderPartsList(); renderModel(); persist();
};
$('component-inspector').addEventListener('input', (event) => {
  if ((event.target as HTMLElement).id === 'component-name' || (event.target as HTMLElement).id === 'component-id') return;
  commitComponentEdit();
});
$('component-inspector').addEventListener('change', () => { commitComponentEdit(); saveHistory(); });
$('component-name').addEventListener('change', () => { commitComponentEdit(); saveHistory(); });
$('component-id').addEventListener('change', () => { commitComponentEdit(); saveHistory(); });
['component-animation-channel', 'component-animation-axis', 'component-animation-min', 'component-animation-max', 'missile-animation-channel', 'missile-animation-axis', 'missile-animation-min', 'missile-animation-max'].forEach((id) => {
  $(id).addEventListener('change', () => { commitComponentEdit(); saveHistory(); });
});

$('model-name-input').addEventListener('change', () => {
  config.name = ($('model-name-input') as HTMLInputElement).value.trim() || 'Untitled Aircraft';
  saveHistory();
  persist();
});
$('model-key-input').addEventListener('change', () => {
  const key = ($('model-key-input') as HTMLInputElement).value.trim();
  if (key && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(key)) {
    notify('機型 Key 必須使用小寫英數與連字號，例如 crotalus-21');
    setValue('model-key-input', config.aircraftKey ?? '');
    return;
  }
  if (activeAircraft) { notify('正式機型 Key 請透過上方機型選擇器切換'); setValue('model-key-input', activeAircraft.key); return; }
  if (key) config.aircraftKey = key;
  else delete config.aircraftKey;
  persistSlot = independentSlot(key || undefined);
  saveHistory();
  persist();
});
$('view-reset').addEventListener('click', () => { cameraYaw = .72; cameraPitch = .38; cameraDistance = 11; updateCamera(); });
const readAnimationSliders = (): void => {
  if (IS_MISSILE_EDITOR) (previewController as MissileVisualController | null)?.setControls({ spin: readNumber('anim-spin', 0), pulse: readNumber('anim-pulse', 0), vibration: readNumber('anim-vibration', 0) });
  else (previewController as AircraftModelController | null)?.setControls({ pitch: readNumber('anim-pitch', 0), roll: readNumber('anim-roll', 0), yaw: readNumber('anim-yaw', 0), gear: readNumber('anim-gear', 0), flaps: readNumber('anim-flaps', 0), canopy: readNumber('anim-canopy', 0) });
};
(IS_MISSILE_EDITOR ? ['spin', 'pulse', 'vibration'] : ['pitch', 'roll', 'yaw', 'gear', 'flaps', 'canopy']).forEach((channel) => {
  $(`anim-${channel}`).addEventListener('input', readAnimationSliders);
});
$('animation-reset').addEventListener('click', () => {
  (IS_MISSILE_EDITOR ? ['spin', 'pulse', 'vibration'] : ['pitch', 'roll', 'yaw', 'gear', 'flaps', 'canopy']).forEach((channel) => setValue(`anim-${channel}`, 0));
  previewController?.reset();
  readAnimationSliders();
});

$('toggle-grid').addEventListener('click', () => { grid.visible = !grid.visible; $('toggle-grid').classList.toggle('active', grid.visible); });
$('toggle-axes').addEventListener('click', () => { axes.visible = !axes.visible; $('toggle-axes').classList.toggle('active', axes.visible); });

canvas.addEventListener('pointerdown', (event) => {
  dragging = true;
  dragDistance = 0;
  lastPointer = { x: event.clientX, y: event.clientY };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (!dragging) return;
  const dx = event.clientX - lastPointer.x;
  const dy = event.clientY - lastPointer.y;
  dragDistance += Math.abs(dx) + Math.abs(dy);
  lastPointer = { x: event.clientX, y: event.clientY };
  if (dragDistance > 3) {
    cameraYaw -= dx * .008;
    cameraPitch = THREE.MathUtils.clamp(cameraPitch + dy * .006, -.1, 1.35);
    updateCamera();
  }
});
canvas.addEventListener('pointerup', (event) => {
  if (!dragging) return;
  dragging = false;
  if (dragDistance < 6) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(modelRoot.children, true);
    let object: THREE.Object3D | null = hits[0]?.object ?? null;
    while (object && !object.userData.partId && !object.userData.componentId) object = object.parent;
    if (object?.userData.partId) selectPart(String(object.userData.partId));
    else if (object?.userData.componentId) selectComponent(String(object.userData.componentId));
  }
});
canvas.addEventListener('pointercancel', () => { dragging = false; });
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  cameraDistance = THREE.MathUtils.clamp(cameraDistance * (event.deltaY > 0 ? 1.08 : .92), 4, 35);
  updateCamera();
}, { passive: false });

const resize = (): void => {
  const width = Math.max(1, viewport.clientWidth);
  const height = Math.max(1, viewport.clientHeight);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
};
new ResizeObserver(resize).observe(viewport);
window.addEventListener('resize', resize);
let previousFrame = performance.now();
const animate = (): void => {
  requestAnimationFrame(animate);
  const now = performance.now();
  const delta = Math.min((now - previousFrame) / 1000, 0.1);
  previewController?.update(delta);
  previewExhaust?.update({ crashed: false, landed: false, power: readNumber('exhaust-preview-power', 0.85), afterburner: false } as AircraftSnapshot, delta);
  previousFrame = now;
  renderer.render(scene, camera);
};
resize();
animate();

populateAircraftSelector(aircraftRegistry.default.key);
populateMissileSelector('stellarine17');
if (IS_MISSILE_EDITOR) {
  document.title = '導彈外觀編輯器'; document.querySelector('.brand strong')!.textContent = '導彈外觀編輯器'; document.querySelector('.brand small')!.textContent = 'MISSILE VISUAL WORKBENCH'; $('editor-switch').textContent = '飛機模型編輯器 ↗'; ($('editor-switch') as HTMLAnchorElement).href = '?mode=aircraft'; $('export').textContent = '匯出導彈外觀 JSON'; $('data-mode-label').textContent = '導彈外觀資料'; $('aircraft-data-tools').setAttribute('hidden', ''); $('missile-data-tools').removeAttribute('hidden'); $('aircraft-animation-tools').setAttribute('hidden', ''); $('aircraft-animation-axis-tools').setAttribute('hidden', ''); $('aircraft-animation-range-tools').setAttribute('hidden', ''); $('aircraft-animation-sliders').setAttribute('hidden', ''); $('missile-animation-tools').removeAttribute('hidden'); $('missile-animation-axis-tools').removeAttribute('hidden'); $('missile-animation-sliders').removeAttribute('hidden'); $('add-cockpit').setAttribute('hidden', ''); $('add-cannon').setAttribute('hidden', ''); $('load-sample').setAttribute('hidden', ''); $('model-key-input').setAttribute('hidden', ''); document.querySelector('.modeling-notice ul')!.innerHTML = '<li><b>座標：</b>+X 前方、+Y 上方、+Z 右側；僅供外觀建模。</li><li><b>動畫：</b>旋轉、脈動、微振僅為外觀預覽。</li><li><b>資料：</b>僅匯入／匯出 missile-visual v1 外觀 JSON。</li><li><b>隔離：</b>不讀取或修改導引、飛行、武器系統資料。</li>'; activeMissileId = 'stellarine17'; const defaultWeapon = weaponCatalog.find((weapon) => weapon.id === activeMissileId)!; try { const missileStored = storedVisual(activeMissileId); config = missileStored ? normalizeAircraftVisualConfig(JSON.parse(missileStored) as AircraftVisualInput) : buildWeaponVisualConfig(defaultWeapon.id, defaultWeapon.color, defaultWeapon.name); } catch (error) { config = buildWeaponVisualConfig(defaultWeapon.id, defaultWeapon.color, defaultWeapon.name); notify(error instanceof Error ? `本機模型載入失敗：${error.message}` : '本機模型載入失敗'); } config.name = config.name || defaultWeapon.name; missileSelect.value = activeMissileId;
} else try {
  // Restore whatever was being edited last session — a registered aircraft,
  // or an independent model (範例/匯入/自訂 Key) under its own slot, which
  // previously persisted to :scratch and was never read back.
  const lastSlot = readLastActiveSlot(localStorage, STORAGE_KEY);
  const lastAircraft = lastSlot ? aircraftDataByKey.get(lastSlot) : undefined;
  const independentStored = lastSlot && !lastAircraft ? storedVisual(lastSlot) : null;
  if (lastSlot && independentStored) {
    activeAircraft = null;
    config = normalizeAircraftVisualConfig(JSON.parse(independentStored) as AircraftVisualInput);
    persistSlot = lastSlot;
  } else {
    const initialAircraft = lastAircraft
      ?? aircraftDataByKey.get(aircraftRegistry.default.key)!;
    activeAircraft = clone(initialAircraft);
    const stored = storedVisual(initialAircraft.key);
    config = stored
      ? applyLegacyAircraftExhaust(normalizeAircraftVisualConfig(JSON.parse(stored) as AircraftVisualInput), initialAircraft)
      : makeAircraftVisual(initialAircraft);
    config.aircraftKey = initialAircraft.key;
    persistSlot = initialAircraft.key;
    aircraftSelect.value = initialAircraft.key;
  }
} catch (error) {
  config = clone(defaultConfig());
  activeAircraft = null;
  persistSlot = SCRATCH_SLOT;
  notify(error instanceof Error ? `本機模型載入失敗：${error.message}` : '本機模型載入失敗');
}
if (IS_MISSILE_EDITOR) persistSlot = activeMissileId;
resetHistory();
selectedId = null;
selectedComponentId = config.components.find((component) => !component.parent)?.id ?? ROOT_COMPONENT_ID;
renderPartsList();
fillInspector();
renderModel();
