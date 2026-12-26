import * as THREE from 'three';
import { aircraftRegistry } from '../aircraft/registry';
import { POD_CATALOG } from '../aircraft/pods';
import { helmetSightFor } from '../aircraft/traits';
import { getCannonDefinition } from '../combat/cannonCatalog';
import { loadAircraftVisual } from '../aircraft/builder/visualRepository';
import { buildWeaponModel, weaponAnchors } from './weaponModels';
import { buildCannonModel, buildPodModel } from './storeModels';
import {
  cloneSharedMaterials, disposeModelResources, withRealisticModel,
} from '../models/realisticModel';
import {
  buildEncyclopediaEntries, filterEntries, podCarrierAircraftKeys, stationDiagram,
  type EncyclopediaEntry, type EncyclopediaKind, type EncyclopediaSort,
} from './data';
import {
  barsSvg, chartDataTable, envelopeSvg, launchFlowSvg, radarChartSvg, seekerSvg, stationSvg,
} from './charts';
import {
  DETAIL_BACKGROUND, DETAIL_BASE_DISTANCE, DETAIL_EXPOSURE, DETAIL_MAX_DISTANCE,
  DETAIL_MIN_DISTANCE, THUMB_BACKGROUND, THUMB_CAMERA_POSITION, THUMB_EXPOSURE,
  THUMB_TARGET_AIRCRAFT, THUMB_TARGET_OTHER, VIEWER_LIGHTING, encyclopediaDetailDistance,
} from './viewFraming';

/** Bright three-point rig shared by the detail and thumbnail scenes. */
function addViewerLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(
    VIEWER_LIGHTING.hemisphereSky, VIEWER_LIGHTING.hemisphereGround,
    VIEWER_LIGHTING.hemisphereIntensity));
  const key = new THREE.DirectionalLight(0xffffff, VIEWER_LIGHTING.keyIntensity);
  key.position.set(7, 10, 8);
  scene.add(key);
  // Cool fill from the opposite side so shadowed flanks stay readable.
  const fill = new THREE.DirectionalLight(0xbfe3ff, VIEWER_LIGHTING.fillIntensity);
  fill.position.set(-8, 3, 5);
  scene.add(fill);
  const rim = new THREE.PointLight(0x65e6b0, VIEWER_LIGHTING.rimIntensity, 32);
  rim.position.set(-5, 2, -6);
  scene.add(rim);
}

/**
 * Visual encyclopedia (批次 C): card wall + detail page.
 *
 * - The wall is icon/badge/number driven; card thumbnails are snapshots from
 *   ONE shared offscreen renderer (320×200), lazily rendered for visible
 *   cards via IntersectionObserver and cached as data URLs.
 * - The detail page owns the passed-in canvas: orbit drag, wheel / pinch
 *   zoom, view presets, auto-rotate and wireframe toggles, SVG charts with
 *   an optional same-kind comparison entry.
 * - `setActive(false)` stops the animation loop, disconnects the observer
 *   and releases the thumbnail renderer (cached data URLs are kept).
 * - `createAircraftModel(id)` stays public for the hangar preview.
 *
 * All models are original procedural game art (aircraftModels / weaponModels
 * / storeModels); none copies a real aircraft or weapon.
 */

const KIND_LABELS: Record<EncyclopediaKind, string> = {
  aircraft: '戰機',
  missile: '飛彈',
  pod: '莢艙',
  cannon: '機炮',
};

type KindFilter = EncyclopediaKind | 'all';
type ViewPreset = 'perspective' | 'side' | 'top' | 'front';

const VIEW_PRESETS: Record<ViewPreset, { label: string; yaw: number; pitch: number }> = {
  perspective: { label: '透視', yaw: 0.72, pitch: 0.42 },
  side: { label: '側面', yaw: 0, pitch: 0.04 },
  top: { label: '俯視', yaw: 0, pitch: 1.38 },
  front: { label: '正面', yaw: Math.PI / 2, pitch: 0.1 },
};

const entryKey = (entry: EncyclopediaEntry): string => `${entry.kind}:${entry.id}`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Dispose a model, skipping kit-shared subtrees (see disposeModelResources). */
function disposeModel(model: THREE.Object3D): void {
  disposeModelResources(model);
}

/** Centre a model on the origin and scale its longest axis to `target`. */
function normalizeModel(model: THREE.Group, target = 6.4): THREE.Group {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z, 1e-6);
  const wrapper = new THREE.Group();
  model.position.sub(center);
  wrapper.add(model);
  wrapper.scale.setScalar(target / longest);
  wrapper.userData.source = model;
  return wrapper;
}

export class EncyclopediaViewer {
  private readonly rootEl: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly entries: EncyclopediaEntry[];
  private readonly byKey = new Map<string, EncyclopediaEntry>();

  // Wall state
  private kindFilter: KindFilter = 'all';
  private query = '';
  private tag = '';
  private sort: EncyclopediaSort | undefined;
  private lastCardKey: string | null = null;

  // Detail state
  private current: EncyclopediaEntry | null = null;
  private compare: EncyclopediaEntry | null = null;
  private autoRotate = true;
  private wireframe = false;
  private yaw = VIEW_PRESETS.perspective.yaw;
  private pitch = VIEW_PRESETS.perspective.pitch;
  private distance = DETAIL_BASE_DISTANCE;

  // Detail renderer
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.1, 120);
  private readonly modelRoot = new THREE.Group();
  private detailWrapper: THREE.Group | null = null;
  private clonedMaterials: THREE.Material[] = [];
  private pulseParts: THREE.Object3D[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private lastFrameAt = 0;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinchDistance = 0;

  // Thumbnail pipeline (single offscreen renderer, lazily created)
  private thumbRenderer: THREE.WebGLRenderer | null = null;
  private thumbScene: THREE.Scene | null = null;
  private thumbCamera: THREE.PerspectiveCamera | null = null;
  private readonly thumbCache = new Map<string, string>();
  private readonly thumbQueue: { key: string; img: HTMLImageElement }[] = [];
  private thumbScheduled = false;
  private observer: IntersectionObserver | null = null;

  private active = false;

  // DOM refs (built in buildDom)
  private toolbarEl!: HTMLElement;
  private wallEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private countEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private detailEl!: HTMLElement;
  private tabButtons = new Map<KindFilter, HTMLButtonElement>();
  private tagSelect!: HTMLSelectElement;
  private detailTitle!: HTMLElement;
  private detailSubtitle!: HTMLElement;
  private detailBand!: HTMLElement;
  private detailKind!: HTMLElement;
  private detailBadges!: HTMLElement;
  private detailStats!: HTMLElement;
  private compareSelect!: HTMLSelectElement;
  private legendEl!: HTMLElement;
  private chartsEl!: HTMLElement;
  private extraEl!: HTMLElement;
  private descriptionEl!: HTMLElement;
  private specsBody!: HTMLElement;
  private modelWrap!: HTMLElement;
  private viewButtons = new Map<ViewPreset, HTMLButtonElement>();
  private rotateToggle!: HTMLButtonElement;
  private wireToggle!: HTMLButtonElement;

  constructor(root: HTMLElement, canvas: HTMLCanvasElement) {
    this.rootEl = root;
    this.canvas = canvas;
    this.entries = buildEncyclopediaEntries();
    for (const entry of this.entries) this.byKey.set(entryKey(entry), entry);
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      this.autoRotate = false;
    }

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = DETAIL_EXPOSURE;
    this.scene.background = new THREE.Color(DETAIL_BACKGROUND);
    addViewerLights(this.scene);
    const floor = new THREE.GridHelper(24, 24, 0x3f6b58, 0x1d352b);
    floor.position.y = -2.1;
    this.scene.add(floor);
    this.scene.add(this.modelRoot);
    this.updateCamera();

    this.buildDom();
    this.bindCanvas();
    this.refreshTagOptions();
    this.renderWall();
    this.resizeObserver = new ResizeObserver(() => this.resizeDetail());
    this.resizeObserver.observe(this.modelWrap);
  }

  // ------------------------------------------------------------------ DOM

  private buildDom(): void {
    this.rootEl.classList.add('enc-root');
    this.rootEl.replaceChildren();

    // Toolbar: kind tabs + search / tag / sort.
    this.toolbarEl = el('div', 'enc-toolbar');
    const tabs = el('div', 'enc-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '圖鑑分類');
    const tabDefs: [KindFilter, string][] = [
      ['all', '全部'], ['aircraft', '戰機'], ['missile', '飛彈'], ['pod', '莢艙'], ['cannon', '機炮'],
    ];
    for (const [kind, label] of tabDefs) {
      const button = el('button', 'enc-tab', label);
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(kind === this.kindFilter));
      button.addEventListener('click', () => this.setKindFilter(kind));
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const kinds = tabDefs.map(([k]) => k);
        const index = kinds.indexOf(kind);
        const next = kinds[(index + (event.key === 'ArrowRight' ? 1 : kinds.length - 1)) % kinds.length];
        this.setKindFilter(next);
        this.tabButtons.get(next)?.focus();
      });
      this.tabButtons.set(kind, button);
      tabs.append(button);
    }
    this.toolbarEl.append(tabs);

    const controls = el('div', 'enc-controls');
    const searchWrap = el('label', 'enc-field');
    searchWrap.append(el('span', 'enc-field-label', '搜尋'));
    const search = el('input', 'enc-search');
    search.type = 'search';
    search.placeholder = '名稱 / 角色 / 特性（空白分隔多關鍵字）…';
    search.setAttribute('aria-label', '搜尋圖鑑條目');
    search.addEventListener('input', () => {
      this.query = search.value.trim();
      this.renderWall();
    });
    searchWrap.append(search);
    controls.append(searchWrap);

    const tagWrap = el('label', 'enc-field');
    tagWrap.append(el('span', 'enc-field-label', '標籤'));
    this.tagSelect = el('select', 'enc-select');
    this.tagSelect.setAttribute('aria-label', '依標籤篩選');
    this.tagSelect.addEventListener('change', () => {
      this.tag = this.tagSelect.value;
      this.renderWall();
    });
    tagWrap.append(this.tagSelect);
    controls.append(tagWrap);

    const sortWrap = el('label', 'enc-field');
    sortWrap.append(el('span', 'enc-field-label', '排序'));
    const sortSelect = el('select', 'enc-select');
    sortSelect.setAttribute('aria-label', '排序方式');
    // Speed/range/mass units differ per kind (Mach vs m/s, km vs kg…), so
    // in the 全部 wall filterEntries groups by kind and sorts within each
    // group instead of mixing units — the labels say so.
    const sortDefs: [string, string][] = [
      ['', '預設'], ['name', '名稱'], ['speed', '速度（分類內）'], ['range', '射程（分類內）'],
      ['mass-asc', '質量輕→重（分類內）'], ['mass-desc', '質量重→輕（分類內）'],
    ];
    for (const [value, label] of sortDefs) {
      const option = el('option', undefined, label);
      option.value = value;
      sortSelect.append(option);
    }
    sortSelect.addEventListener('change', () => {
      this.sort = sortSelect.value ? (sortSelect.value as EncyclopediaSort) : undefined;
      this.renderWall();
    });
    sortWrap.append(sortSelect);
    controls.append(sortWrap);
    this.toolbarEl.append(controls);

    this.countEl = el('p', 'enc-count');
    this.countEl.setAttribute('aria-live', 'polite');
    this.toolbarEl.append(this.countEl);

    // Card wall.
    this.wallEl = el('section', 'enc-wall');
    this.wallEl.setAttribute('aria-label', '圖鑑卡片牆');
    this.gridEl = el('div', 'enc-grid');
    this.emptyEl = el('p', 'enc-empty', '沒有符合條件的條目，試著清除搜尋或標籤。');
    this.emptyEl.hidden = true;
    this.wallEl.append(this.gridEl, this.emptyEl);

    // Detail page (skeleton; filled by openDetail).
    this.detailEl = el('section', 'enc-detail');
    this.detailEl.hidden = true;
    this.detailEl.setAttribute('aria-label', '圖鑑詳情');

    const back = el('button', 'enc-back', '← 返回卡片牆');
    back.type = 'button';
    back.addEventListener('click', () => this.closeDetail());
    this.detailEl.append(back);

    const header = el('header', 'enc-detail-head');
    this.detailBand = el('span', 'enc-detail-band');
    this.detailBand.setAttribute('aria-hidden', 'true');
    const headText = el('div', 'enc-detail-headtext');
    this.detailKind = el('p', 'enc-detail-kind');
    this.detailTitle = el('h3', 'enc-detail-title');
    this.detailTitle.tabIndex = -1;
    this.detailSubtitle = el('p', 'enc-detail-subtitle');
    headText.append(this.detailKind, this.detailTitle, this.detailSubtitle);
    header.append(this.detailBand, headText);
    this.detailEl.append(header);

    this.detailBadges = el('div', 'enc-badges enc-badges-lg');
    this.detailStats = el('div', 'enc-keystats enc-keystats-lg');
    this.detailEl.append(this.detailBadges, this.detailStats);

    // Model viewer: the passed-in canvas moves in here.
    this.modelWrap = el('div', 'enc-model-wrap');
    this.canvas.classList.add('enc-canvas');
    this.canvas.tabIndex = 0;
    this.modelWrap.append(this.canvas);
    const hint = el('span', 'enc-model-hint', '拖曳旋轉 · 滾輪/雙指縮放');
    this.modelWrap.append(hint);
    this.detailEl.append(this.modelWrap);

    const modelBar = el('div', 'enc-model-bar');
    modelBar.setAttribute('role', 'group');
    modelBar.setAttribute('aria-label', '模型檢視控制');
    (Object.keys(VIEW_PRESETS) as ViewPreset[]).forEach((preset) => {
      const button = el('button', 'enc-chipbtn', VIEW_PRESETS[preset].label);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(preset === 'perspective'));
      button.addEventListener('click', () => this.applyPreset(preset));
      this.viewButtons.set(preset, button);
      modelBar.append(button);
    });
    this.rotateToggle = el('button', 'enc-chipbtn', '自動旋轉');
    this.rotateToggle.type = 'button';
    this.rotateToggle.setAttribute('aria-pressed', String(this.autoRotate));
    this.rotateToggle.addEventListener('click', () => {
      this.autoRotate = !this.autoRotate;
      this.rotateToggle.setAttribute('aria-pressed', String(this.autoRotate));
    });
    this.wireToggle = el('button', 'enc-chipbtn', '線框');
    this.wireToggle.type = 'button';
    this.wireToggle.setAttribute('aria-pressed', 'false');
    this.wireToggle.addEventListener('click', () => {
      this.wireframe = !this.wireframe;
      this.wireToggle.setAttribute('aria-pressed', String(this.wireframe));
      this.applyWireframe();
    });
    modelBar.append(this.rotateToggle, this.wireToggle);
    this.detailEl.append(modelBar);

    // Comparison picker + legend.
    const compareWrap = el('label', 'enc-field enc-compare');
    compareWrap.append(el('span', 'enc-field-label', '比較對象（同類別）'));
    this.compareSelect = el('select', 'enc-select');
    this.compareSelect.setAttribute('aria-label', '選擇比較對象');
    this.compareSelect.addEventListener('change', () => {
      this.compare = this.compareSelect.value
        ? (this.byKey.get(this.compareSelect.value) ?? null)
        : null;
      this.renderCharts();
    });
    compareWrap.append(this.compareSelect);
    this.detailEl.append(compareWrap);
    this.legendEl = el('div', 'enc-legend');
    this.detailEl.append(this.legendEl);

    this.chartsEl = el('div', 'enc-charts');
    this.extraEl = el('div', 'enc-extra');
    this.descriptionEl = el('p', 'enc-description');
    const details = el('details', 'enc-specs-details');
    details.append(el('summary', 'enc-specs-summary', '完整規格表'));
    const table = el('table', 'enc-specs-table');
    this.specsBody = el('tbody');
    table.append(this.specsBody);
    details.append(table);
    this.detailEl.append(this.chartsEl, this.extraEl, this.descriptionEl, details);

    this.rootEl.append(this.toolbarEl, this.wallEl, this.detailEl);
  }

  // ------------------------------------------------------------------ wall

  private setKindFilter(kind: KindFilter): void {
    this.kindFilter = kind;
    for (const [k, button] of this.tabButtons) {
      button.setAttribute('aria-selected', String(k === kind));
      button.classList.toggle('enc-tab-active', k === kind);
    }
    this.refreshTagOptions();
    this.renderWall();
  }

  private refreshTagOptions(): void {
    const tags = new Set<string>();
    for (const entry of this.entries) {
      if (this.kindFilter !== 'all' && entry.kind !== this.kindFilter) continue;
      for (const tag of entry.filterTags) tags.add(tag);
    }
    if (this.tag && !tags.has(this.tag)) this.tag = '';
    this.tagSelect.replaceChildren();
    const all = el('option', undefined, '全部標籤');
    all.value = '';
    this.tagSelect.append(all);
    for (const tag of [...tags].sort((a, b) => a.localeCompare(b, 'zh-Hant'))) {
      const option = el('option', undefined, tag);
      option.value = tag;
      this.tagSelect.append(option);
    }
    this.tagSelect.value = this.tag;
  }

  private renderWall(): void {
    const visible = filterEntries(this.entries, {
      kind: this.kindFilter,
      query: this.query || undefined,
      tag: this.tag || undefined,
      sort: this.sort,
    });
    this.countEl.textContent = `共 ${visible.length} 個條目`;
    this.emptyEl.hidden = visible.length > 0;
    this.observer?.disconnect();
    this.thumbQueue.length = 0;
    this.gridEl.replaceChildren();
    for (const entry of visible) this.gridEl.append(this.buildCard(entry));
    if (this.active) this.observeThumbs();
  }

  private buildCard(entry: EncyclopediaEntry): HTMLButtonElement {
    const card = el('button', 'enc-card');
    card.type = 'button';
    card.dataset.entryKey = entryKey(entry);
    const statText = entry.keyStats.slice(0, 2)
      .map((s) => `${s.label} ${s.value}`).join('，');
    card.setAttribute('aria-label',
      `${KIND_LABELS[entry.kind]} ${entry.name}，${entry.subtitle}，${entry.role}${statText ? `，${statText}` : ''}。開啟詳情`);

    const band = el('span', 'enc-card-band');
    band.style.background = entry.color;
    band.setAttribute('aria-hidden', 'true');
    card.append(band);

    const thumbWrap = el('span', 'enc-thumb-wrap');
    const img = el('img', 'enc-thumb');
    img.alt = `${entry.name} 3D 模型縮圖`;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.width = 320;
    img.height = 200;
    const cached = this.thumbCache.get(entryKey(entry));
    img.src = cached ?? this.placeholderThumb(entry);
    if (!cached) img.dataset.thumbKey = entryKey(entry);
    thumbWrap.append(img);
    const kindTag = el('span', 'enc-card-kind', KIND_LABELS[entry.kind]);
    thumbWrap.append(kindTag);
    card.append(thumbWrap);

    const body = el('span', 'enc-card-body');
    body.append(el('span', 'enc-card-name', entry.name));
    body.append(el('span', 'enc-card-sub', entry.subtitle || entry.role));
    if (entry.badges.length) {
      const badges = el('span', 'enc-badges');
      for (const badge of entry.badges.slice(0, 4)) {
        const chip = el('span', 'enc-badge');
        chip.append(el('span', 'enc-badge-icon', badge.icon), el('span', undefined, badge.label));
        badges.append(chip);
      }
      body.append(badges);
    }
    if (entry.keyStats.length) {
      const stats = el('span', 'enc-keystats');
      for (const stat of entry.keyStats.slice(0, 2)) {
        const cell = el('span', 'enc-keystat');
        cell.append(el('span', 'enc-keystat-value', stat.value), el('span', 'enc-keystat-label', stat.label));
        stats.append(cell);
      }
      body.append(stats);
    }
    card.append(body);
    card.addEventListener('click', () => this.openDetail(entry));
    return card;
  }

  private placeholderThumb(entry: EncyclopediaEntry): string {
    const color = /^#[0-9a-fA-F]{3,8}$/.test(entry.color) ? entry.color : '#7dff9a';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">`
      + `<rect width="320" height="200" fill="#0a1712"/>`
      + `<circle cx="160" cy="92" r="34" fill="none" stroke="${color}" stroke-width="3" opacity="0.7"/>`
      + `<text x="160" y="152" fill="#8db9a1" font-size="15" text-anchor="middle" font-family="sans-serif">${KIND_LABELS[entry.kind]}模型載入中</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  // ------------------------------------------------------------- thumbnails

  private observeThumbs(): void {
    if (!this.observer) {
      this.observer = new IntersectionObserver((records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          const img = record.target as HTMLImageElement;
          this.observer?.unobserve(img);
          const key = img.dataset.thumbKey;
          if (key && !this.thumbCache.has(key)) {
            this.thumbQueue.push({ key, img });
            this.scheduleThumbs();
          }
        }
      }, { rootMargin: '240px' });
    }
    this.gridEl.querySelectorAll<HTMLImageElement>('img[data-thumb-key]').forEach((img) => {
      this.observer?.observe(img);
    });
  }

  private scheduleThumbs(): void {
    if (this.thumbScheduled || !this.active) return;
    this.thumbScheduled = true;
    requestAnimationFrame(() => {
      this.thumbScheduled = false;
      this.processThumbQueue();
    });
  }

  /** Render one queued thumbnail per frame so the wall never janks. */
  private processThumbQueue(): void {
    if (!this.active) return;
    const job = this.thumbQueue.shift();
    if (!job) return;
    const entry = this.byKey.get(job.key);
    if (entry) {
      try {
        const url = this.renderThumbnail(entry);
        this.thumbCache.set(job.key, url);
        if (job.img.isConnected) {
          job.img.src = url;
          delete job.img.dataset.thumbKey;
        }
      } catch (error) {
        console.warn(`[Encyclopedia] ${entry.name} 縮圖渲染失敗`, error);
      }
    }
    if (this.thumbQueue.length) this.scheduleThumbs();
  }

  private ensureThumbRenderer(): void {
    if (this.thumbRenderer) return;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    this.thumbRenderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: false, preserveDrawingBuffer: true,
      powerPreference: 'low-power',
    });
    this.thumbRenderer.setSize(320, 200, false);
    this.thumbRenderer.setPixelRatio(1);
    this.thumbRenderer.outputColorSpace = THREE.SRGBColorSpace;
    this.thumbRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.thumbRenderer.toneMappingExposure = THUMB_EXPOSURE;
    this.thumbScene = new THREE.Scene();
    this.thumbScene.background = new THREE.Color(THUMB_BACKGROUND);
    addViewerLights(this.thumbScene);
    this.thumbCamera = new THREE.PerspectiveCamera(38, 320 / 200, 0.1, 120);
    this.thumbCamera.position.set(...THUMB_CAMERA_POSITION);
    this.thumbCamera.lookAt(0, 0, 0);
  }

  private renderThumbnail(entry: EncyclopediaEntry): string {
    this.ensureThumbRenderer();
    const renderer = this.thumbRenderer!;
    const scene = this.thumbScene!;
    const camera = this.thumbCamera!;
    const model = this.buildEntryModel(entry);
    if (model.userData.realisticModelId && !model.userData.realisticLoaded) {
      const key = entryKey(entry);
      model.userData.onRealisticSwap = () => {
        this.thumbCache.delete(key);
        const img = this.gridEl.querySelector<HTMLImageElement>(
          `button[data-entry-key="${key}"] img.enc-thumb`);
        if (img && this.active) {
          img.dataset.thumbKey = key;
          this.thumbQueue.push({ key, img });
          this.scheduleThumbs();
        }
      };
    }
    const wrapper = normalizeModel(model, entry.kind === 'aircraft' ? THUMB_TARGET_AIRCRAFT : THUMB_TARGET_OTHER);
    wrapper.rotation.y = entry.kind === 'aircraft' ? -0.5 : -0.35;
    scene.add(wrapper);
    try {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    } finally {
      scene.remove(wrapper);
      disposeModel(model);
    }
  }

  private releaseThumbRenderer(): void {
    this.thumbQueue.length = 0;
    if (!this.thumbRenderer) return;
    this.thumbRenderer.dispose();
    this.thumbRenderer.forceContextLoss();
    this.thumbRenderer = null;
    this.thumbScene = null;
    this.thumbCamera = null;
  }

  // ---------------------------------------------------------------- detail

  private openDetail(entry: EncyclopediaEntry): void {
    this.current = entry;
    this.lastCardKey = entryKey(entry);
    if (this.compare && (this.compare.kind !== entry.kind || entryKey(this.compare) === entryKey(entry))) {
      this.compare = null;
    }
    this.toolbarEl.hidden = true;
    this.wallEl.hidden = true;
    this.detailEl.hidden = false;

    this.detailBand.style.background = entry.color;
    this.detailKind.textContent = `${KIND_LABELS[entry.kind]} · ${entry.role}`;
    this.detailTitle.textContent = entry.name;
    this.detailSubtitle.textContent = entry.subtitle;
    this.canvas.setAttribute('aria-label', `${entry.name} 可旋轉的 3D 模型檢視器，拖曳旋轉，滾輪縮放`);

    this.detailBadges.replaceChildren();
    for (const badge of entry.badges) {
      const chip = el('span', 'enc-badge');
      chip.append(el('span', 'enc-badge-icon', badge.icon), el('span', undefined, badge.label));
      this.detailBadges.append(chip);
    }
    this.detailStats.replaceChildren();
    for (const stat of entry.keyStats) {
      const cell = el('span', 'enc-keystat');
      cell.append(el('span', 'enc-keystat-value', stat.value), el('span', 'enc-keystat-label', stat.label));
      this.detailStats.append(cell);
    }

    // Comparison options: same kind, excluding self.
    this.compareSelect.replaceChildren();
    const none = el('option', undefined, '無（不比較）');
    none.value = '';
    this.compareSelect.append(none);
    for (const candidate of this.entries) {
      if (candidate.kind !== entry.kind || entryKey(candidate) === entryKey(entry)) continue;
      const option = el('option', undefined, candidate.name);
      option.value = entryKey(candidate);
      this.compareSelect.append(option);
    }
    this.compareSelect.value = this.compare ? entryKey(this.compare) : '';

    this.descriptionEl.textContent = entry.description;
    this.specsBody.replaceChildren();
    for (const spec of entry.specs) {
      const row = el('tr');
      const head = el('th', undefined, spec.label);
      head.scope = 'row';
      row.append(head, el('td', undefined, spec.value));
      this.specsBody.append(row);
    }

    this.loadDetailModel(entry);
    // Start every entry framed close; a previous entry's zoom-out must not
    // carry over and leave the new model small in the frame.
    const wrapW = this.modelWrap.clientWidth;
    const wrapH = this.modelWrap.clientHeight;
    this.distance = encyclopediaDetailDistance(wrapH > 0 ? wrapW / wrapH : 1.6);
    this.applyPreset('perspective');
    this.renderCharts();
    this.renderExtra(entry);
    this.detailTitle.focus({ preventScroll: true });
    requestAnimationFrame(() => this.resizeDetail());
    if (this.active) this.startLoop();
  }

  private closeDetail(): void {
    this.detailEl.hidden = true;
    this.toolbarEl.hidden = false;
    this.wallEl.hidden = false;
    this.stopLoop();
    if (this.active) this.observeThumbs();
    if (this.lastCardKey) {
      this.gridEl.querySelector<HTMLButtonElement>(
        `[data-entry-key="${CSS.escape(this.lastCardKey)}"]`,
      )?.focus({ preventScroll: true });
    }
  }

  private chartCard(title: string, svg: string, ariaLabel: string): HTMLElement {
    const figure = el('figure', 'enc-chart-card');
    figure.append(el('figcaption', 'enc-chart-title', title));
    const host = el('div', 'enc-chart');
    host.setAttribute('role', 'img');
    host.setAttribute('aria-label', ariaLabel);
    host.innerHTML = svg;
    figure.append(host);
    return figure;
  }

  private renderCharts(): void {
    const entry = this.current;
    if (!entry) return;
    const compare = this.compare;
    this.legendEl.replaceChildren();
    const legendItem = (item: EncyclopediaEntry, note: string): HTMLElement => {
      const chip = el('span', 'enc-legend-item');
      const dot = el('span', 'enc-legend-dot');
      dot.style.background = item.color;
      dot.setAttribute('aria-hidden', 'true');
      chip.append(dot, el('span', undefined, `${item.name}${note}`));
      return chip;
    };
    this.legendEl.append(legendItem(entry, '（目前條目）'));
    if (compare) this.legendEl.append(legendItem(compare, '（比較對象）'));

    this.chartsEl.replaceChildren();
    this.chartsEl.append(
      this.chartCard('能力雷達圖', radarChartSvg(entry, compare),
        `${entry.name}${compare ? ` 與 ${compare.name}` : ''} 能力雷達圖`),
      this.chartCard('性能長條圖', barsSvg(entry, compare),
        `${entry.name}${compare ? ` 與 ${compare.name}` : ''} 性能長條圖`),
    );
    const tableHost = el('div', 'enc-sr-table');
    tableHost.innerHTML = chartDataTable(entry, compare);
    this.chartsEl.append(tableHost);
  }

  private chipRow(chips: (string | { icon: string; label: string })[]): HTMLElement {
    const row = el('div', 'enc-chips');
    for (const chip of chips) {
      const node = el('span', 'enc-chip');
      if (typeof chip === 'string') node.textContent = chip;
      else node.append(el('span', 'enc-badge-icon', chip.icon), el('span', undefined, chip.label));
      row.append(node);
    }
    return row;
  }

  private jumpButton(entry: EncyclopediaEntry, label?: string): HTMLButtonElement {
    const button = el('button', 'enc-jump', label ?? entry.name);
    button.type = 'button';
    button.setAttribute('aria-label', `查看${KIND_LABELS[entry.kind]} ${entry.name} 詳情`);
    const dot = el('span', 'enc-legend-dot');
    dot.style.background = entry.color;
    dot.setAttribute('aria-hidden', 'true');
    button.prepend(dot);
    const icon = entry.badges[0]?.icon;
    if (icon) button.prepend(el('span', 'enc-badge-icon', icon));
    button.addEventListener('click', () => this.openDetail(entry));
    return button;
  }

  private extraSection(title: string): HTMLElement {
    const section = el('section', 'enc-extra-section');
    section.append(el('h4', 'enc-extra-title', title));
    this.extraEl.append(section);
    return section;
  }

  private renderExtra(entry: EncyclopediaEntry): void {
    this.extraEl.replaceChildren();
    if (entry.kind === 'missile') {
      const grid = el('div', 'enc-charts');
      grid.append(
        this.chartCard('射程包絡', envelopeSvg(entry.id, entry.color), `${entry.name} 射程包絡圖`),
        this.chartCard('尋標頭', seekerSvg(entry.id, entry.color), `${entry.name} 尋標頭示意圖`),
        this.chartCard('發射流程', launchFlowSvg(entry.id, entry.color), `${entry.name} 發射流程圖`),
      );
      this.extraEl.append(grid);
      const parts = this.extraSection('部位');
      const anchors = weaponAnchors(entry.id, entry.color);
      parts.append(this.chipRow(anchors.length
        ? anchors.map((a) => `${a.label} · ${a.en}`)
        : ['部位標籤未提供']));
    } else if (entry.kind === 'aircraft') {
      const diagram = stationDiagram(entry.id);
      const grid = el('div', 'enc-charts');
      grid.append(this.chartCard('掛點配置', stationSvg(entry.id, entry.color),
        `${entry.name} 掛點配置圖`));
      this.extraEl.append(grid);
      const stations = this.extraSection('掛載能力');
      stations.append(this.chipRow([
        `掛點 ${diagram.stations.length} 個`,
        `內置彈艙 ${diagram.internalBay}`,
        `相容飛彈 ${diagram.compatibleMissileCount} 種`,
        ...(diagram.beastMode ? [{ icon: '🦁', label: '野獸模式（全外掛）' }] : []),
      ]));
      const pods = this.extraSection('相容莢艙');
      const podRow = el('div', 'enc-chips');
      let podCount = 0;
      for (const podId of diagram.compatiblePodIds) {
        const podEntry = this.byKey.get(`pod:${podId}`);
        if (!podEntry) continue;
        podRow.append(this.jumpButton(podEntry));
        podCount += 1;
      }
      pods.append(podCount ? podRow : this.chipRow(['無相容莢艙（匿蹤構型）']));
      const cannonEntry = this.byKey.get(`cannon:${entry.id}`);
      if (cannonEntry) {
        const cannon = this.extraSection('機載機炮');
        const row = el('div', 'enc-chips');
        row.append(this.jumpButton(cannonEntry, `查看機炮：${cannonEntry.name}`));
        cannon.append(row);
      }
    } else if (entry.kind === 'pod') {
      const pod = POD_CATALOG[entry.id];
      if (pod) {
        const mount = this.extraSection('掛載方式');
        mount.append(this.chipRow(pod.mountTypes.map((mountType) => ({
          icon: mountType === 'pod' ? '⬇' : '🪽',
          label: mountType === 'pod' ? '機腹莢艙掛點' : '翼下掛點',
        }))));
        const active = this.extraSection('主動功能');
        active.append(this.chipRow([{ icon: '⚙', label: pod.activeSummary }]));
        const compat = this.extraSection('相容機型');
        // compatibleKeys=[] only means "no airframe whitelist" — mount
        // rules still exclude some airframes (e.g. the targeting pod fits
        // 12/16), so list the actual carriers, never a blanket 通用.
        const carrierKeys = podCarrierAircraftKeys(pod.id);
        const totalAircraft = this.entries.filter((e) => e.kind === 'aircraft').length;
        compat.append(this.chipRow([{
          icon: '✓',
          label: carrierKeys.length >= totalAircraft
            ? `全部 ${totalAircraft} 型皆可掛載`
            : `${carrierKeys.length} / ${totalAircraft} 型可掛載（依掛點而定）`,
        }]));
        const row = el('div', 'enc-chips');
        for (const aircraftKey of carrierKeys) {
          const aircraftEntry = this.byKey.get(`aircraft:${aircraftKey}`);
          if (aircraftEntry) row.append(this.jumpButton(aircraftEntry));
        }
        compat.append(row);
        const fx = pod.effects;
        const effectChips: { icon: string; label: string }[] = [];
        if (fx.ewStrength > 0) effectChips.push({ icon: '📡', label: `電戰強度 ${fx.ewStrength.toFixed(2)}` });
        if (fx.radarRangeFactor !== 1) effectChips.push({ icon: '🛰', label: `雷達範圍 ×${fx.radarRangeFactor.toFixed(2)}` });
        if (fx.groundLockRangeFactor !== 1) effectChips.push({ icon: '🎯', label: `對地鎖定 ×${fx.groundLockRangeFactor.toFixed(2)}` });
        if (fx.groundAccuracyFactor !== 1) effectChips.push({ icon: '◎', label: `對地精度 ×${fx.groundAccuracyFactor.toFixed(2)}` });
        if (fx.fuelKg > 0) effectChips.push({ icon: '⛽', label: `額外燃油 ${fx.fuelKg.toLocaleString()} kg` });
        if (fx.datalinkLockShareFactor !== 1) effectChips.push({ icon: '🔗', label: `鎖定共享 ×${fx.datalinkLockShareFactor.toFixed(2)}` });
        if (fx.midcourseUpdateFactor !== 1) effectChips.push({ icon: '↗', label: `中段更新 ×${fx.midcourseUpdateFactor.toFixed(2)}` });
        if (effectChips.length) {
          const effects = this.extraSection('效果');
          effects.append(this.chipRow(effectChips));
        }
      }
    } else if (entry.kind === 'cannon') {
      const aircraftKey = entry.id.startsWith('cannon:') ? entry.id.slice('cannon:'.length) : entry.id;
      const def = getCannonDefinition(aircraftKey);
      const fit = this.extraSection('裝備機型');
      const row = el('div', 'enc-chips');
      const aircraftEntry = this.byKey.get(`aircraft:${aircraftKey}`);
      if (aircraftEntry) row.append(this.jumpButton(aircraftEntry));
      fit.append(row);
      const sight = helmetSightFor(aircraftKey);
      const helmet = this.extraSection('頭盔瞄準');
      helmet.append(this.chipRow([sight
        ? { icon: '🪖', label: `支援頭盔瞄準 · 離軸上限 ${sight.maxOffBoresightDeg}°` }
        : { icon: '—', label: '無頭盔瞄準，機炮固定機首方向' }]));
      const spec = this.extraSection('炮型概要');
      spec.append(this.chipRow([
        `${def.caliberMm} mm`,
        `${def.barrels} 管`,
        `${def.rateOfFireRpm.toLocaleString()} 發/分`,
        `備彈 ${def.ammoCapacity.toLocaleString()} 發`,
      ]));
    }
  }

  // ------------------------------------------------------------ detail 3D

  private buildEntryModel(entry: EncyclopediaEntry): THREE.Group {
    switch (entry.kind) {
      case 'aircraft': {
        const definition = aircraftRegistry.list().find((a) => a.key === entry.id);
        return this.buildAircraft(entry.id, definition?.id ?? 0);
      }
      case 'missile':
        // Blender flagship models swap in asynchronously when available;
        // the procedural model shows immediately and remains the fallback.
        return withRealisticModel('missile', entry.id, buildWeaponModel(entry.id, entry.color));
      case 'pod':
        return withRealisticModel('pod', entry.id, buildPodModel(entry.id, entry.color));
      case 'cannon': {
        const aircraftKey = entry.id.startsWith('cannon:')
          ? entry.id.slice('cannon:'.length) : entry.id;
        // D4: per-airframe Blender cannon swaps in like missiles/pods.
        return withRealisticModel('cannon', aircraftKey,
          buildCannonModel(aircraftKey, entry.color));
      }
    }
  }

  private loadDetailModel(entry: EncyclopediaEntry): void {
    if (this.detailWrapper) {
      this.modelRoot.remove(this.detailWrapper);
      const source = this.detailWrapper.userData.source as THREE.Group;
      source.userData.realisticDisposed = true;
      // Cloned (wireframe-safe) materials are ours; shared kit resources and
      // the source geometry of shared models must survive.
      for (const material of this.clonedMaterials) material.dispose();
      this.clonedMaterials = [];
      // disposeModel skips shared kit subtrees; the placeholder root itself
      // is not flagged shared even when its procedural child is.
      disposeModel(source);
      this.detailWrapper = null;
    }
    const model = this.buildEntryModel(entry);
    // Clone materials inside any shared subtree (the kit child under a
    // realistic placeholder included) so the wireframe toggle never
    // mutates kit-shared materials.
    cloneSharedMaterials(model, this.clonedMaterials);
    this.pulseParts = [];
    model.traverse((object) => {
      const part = object.userData.part;
      if (part === 'exhaust-flame' || part === 'exhaust-core' || part === 'exhaust-halo') {
        this.pulseParts.push(object);
      }
    });
    this.detailWrapper = normalizeModel(model);
    this.modelRoot.add(this.detailWrapper);
    if (model.userData.realisticModelId) {
      model.userData.onRealisticSwap = () => this.applyWireframe();
    }
    this.applyWireframe();
  }

  private applyWireframe(): void {
    if (!this.detailWrapper) return;
    // A realistic swap may have replaced the children since load; make sure
    // no shared material is about to be mutated in place.
    cloneSharedMaterials(this.detailWrapper, this.clonedMaterials);
    this.detailWrapper.traverse((object) => {
      if (String(object.userData.part ?? '').startsWith('exhaust-')) return;
      const mesh = object as THREE.Mesh;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (material && 'wireframe' in material) {
          (material as THREE.MeshStandardMaterial).wireframe = this.wireframe;
        }
      }
    });
  }

  private applyPreset(preset: ViewPreset): void {
    this.yaw = VIEW_PRESETS[preset].yaw;
    this.pitch = VIEW_PRESETS[preset].pitch;
    for (const [name, button] of this.viewButtons) {
      button.setAttribute('aria-pressed', String(name === preset));
    }
    this.updateCamera();
  }

  private clearPreset(): void {
    for (const button of this.viewButtons.values()) {
      button.setAttribute('aria-pressed', 'false');
    }
  }

  private updateCamera(): void {
    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      Math.sin(this.yaw) * cp * this.distance,
      Math.sin(this.pitch) * this.distance,
      Math.cos(this.yaw) * cp * this.distance,
    );
    this.camera.lookAt(0, 0, 0);
  }

  private bindCanvas(): void {
    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', (event) => {
      canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    canvas.addEventListener('pointermove', (event) => {
      const previous = this.pointers.get(event.pointerId);
      if (!previous) return;
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinchDistance > 0 && distance > 0) {
          this.distance = THREE.MathUtils.clamp(
            this.distance * (this.pinchDistance / distance), DETAIL_MIN_DISTANCE, DETAIL_MAX_DISTANCE);
          this.updateCamera();
        }
        this.pinchDistance = distance;
        return;
      }
      this.yaw -= dx * 0.009;
      this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.006, -1.35, 1.45);
      this.clearPreset();
      this.updateCamera();
    });
    const stop = (event: PointerEvent): void => {
      this.pointers.delete(event.pointerId);
      if (this.pointers.size < 2) this.pinchDistance = 0;
    };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.distance = THREE.MathUtils.clamp(
        this.distance * (event.deltaY > 0 ? 1.08 : 0.93), DETAIL_MIN_DISTANCE, DETAIL_MAX_DISTANCE);
      this.updateCamera();
    }, { passive: false });
    canvas.addEventListener('keydown', (event) => {
      const step = 0.16;
      if (event.key === 'ArrowLeft') this.yaw += step;
      else if (event.key === 'ArrowRight') this.yaw -= step;
      else if (event.key === 'ArrowUp') this.pitch = THREE.MathUtils.clamp(this.pitch + step * 0.6, -1.35, 1.45);
      else if (event.key === 'ArrowDown') this.pitch = THREE.MathUtils.clamp(this.pitch - step * 0.6, -1.35, 1.45);
      else if (event.key === '+' || event.key === '=') this.distance = THREE.MathUtils.clamp(this.distance * 0.9, DETAIL_MIN_DISTANCE, DETAIL_MAX_DISTANCE);
      else if (event.key === '-') this.distance = THREE.MathUtils.clamp(this.distance * 1.1, DETAIL_MIN_DISTANCE, DETAIL_MAX_DISTANCE);
      else return;
      event.preventDefault();
      this.clearPreset();
      this.updateCamera();
    });
  }

  private resizeDetail(): void {
    const width = Math.max(1, this.modelWrap.clientWidth);
    const height = Math.max(1, this.modelWrap.clientHeight);
    if (this.detailEl.hidden) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameAt = performance.now();
    const frame = (): void => {
      this.rafId = requestAnimationFrame(frame);
      const now = performance.now();
      const dt = Math.min(0.05, (now - this.lastFrameAt) / 1000);
      this.lastFrameAt = now;
      if (this.autoRotate && this.pointers.size === 0) {
        this.yaw += dt * 0.45;
        this.updateCamera();
      }
      const t = now / 1000;
      for (const part of this.pulseParts) {
        const kind = part.userData.part;
        if (kind === 'exhaust-flame') part.scale.setScalar(1 + Math.sin(t * 5.2) * 0.12);
        else if (kind === 'exhaust-core') part.scale.setScalar(0.96 + Math.sin(t * 5.2 + 0.35) * 0.08);
        else if (kind === 'exhaust-halo') part.scale.y = part.scale.z = 1 + Math.sin(t * 5.2 - 0.2) * 0.1;
      }
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(frame);
  }

  private stopLoop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  // -------------------------------------------------------------- lifecycle

  setActive(active: boolean): void {
    if (active === this.active) {
      if (active && !this.detailEl.hidden) {
        this.resizeDetail();
        this.startLoop();
      }
      return;
    }
    this.active = active;
    if (active) {
      if (this.detailEl.hidden) {
        this.observeThumbs();
        this.scheduleThumbs();
      } else {
        this.resizeDetail();
        this.startLoop();
      }
    } else {
      this.stopLoop();
      this.observer?.disconnect();
      this.releaseThumbRenderer();
    }
  }

  /** Public factory so the hangar preview shares the exact same geometry. */
  createAircraftModel(id: number): THREE.Group {
    const definition = aircraftRegistry.list().find((a) => a.id === id)
      ?? aircraftRegistry.list()[0];
    if (!definition) throw new Error('No aircraft is registered');
    return this.buildAircraft(definition.key, definition.id);
  }

  private buildAircraft(key: string, id: number): THREE.Group {
    try {
      const loaded = loadAircraftVisual(key, id);
      if (loaded.migratedFromLegacy) {
        console.info(`[AircraftVisual] ${key} 已由 V1 遷移為標準 V2`);
      }
      return withRealisticModel('aircraft', key, loaded.model);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[AircraftVisual] ${key} 視覺資料載入失敗，已使用程序模型：${reason}`);
      const fallback = loadAircraftVisual('__missing_visual__', id).model;
      fallback.userData.visualLoadError = reason;
      return fallback;
    }
  }
}
