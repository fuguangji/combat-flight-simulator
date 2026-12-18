/**
 * Responsive viewport classification — the single source of truth for layout
 * breakpoints. CSS in style.css / entry.ts / navigation.ts mirrors these exact
 * numbers in its media queries; JS (HUD scale, radar size, panel widths) reads
 * them from here so the two never drift apart.
 *
 * Tiers:
 * - phone-portrait   narrow portrait (menus scroll; flying shows rotate hint on touch)
 * - phone-landscape  short-height landscape (the main phone flying layout)
 * - tablet           medium screens, either orientation
 * - desktop          ordinary desktop / laptop
 * - wide             large desktop
 * - ultrawide        aspect >= 2.1 (HUD elements stay near the centre column)
 */
export const BREAKPOINTS = {
  /** <= this width in portrait counts as a narrow phone. */
  phonePortraitMaxWidth: 560,
  /** <= this height in landscape counts as a short (phone) landscape. */
  shortLandscapeMaxHeight: 520,
  /** <= this width (and not phone) is tablet class. */
  tabletMaxWidth: 1100,
  /** >= this width is wide; ultrawide additionally needs the aspect below. */
  wideMinWidth: 1700,
  ultrawideMinAspect: 2.1,
} as const;

export type ViewportTier =
  | 'phone-portrait' | 'phone-landscape' | 'tablet' | 'desktop' | 'wide' | 'ultrawide';

export interface ViewportLayout {
  tier: ViewportTier;
  width: number;
  height: number;
  aspect: number;
  orientation: 'portrait' | 'landscape';
  /** Short-height landscape: vertical space is the scarce resource. */
  shortHeight: boolean;
  /** Compact HUD (tapes closer in, status block top-left). */
  compactHud: boolean;
  /** Multiplier for DOM font/padding scale (CSS var --ui-scale). */
  uiScale: number;
  /** HUD canvas unit scale (replaces the old h/800 guess). */
  hudScale: number;
  /** Radar canvas CSS size in px. */
  radarPx: number;
  /** Minimum touch target in px for flight controls. */
  touchTargetPx: number;
  /** Side panel (radar / tutorial / dashboard) width cap in px. */
  panelWidthPx: number;
  /** Menu content column width cap in px. */
  contentWidthPx: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function classifyViewport(width: number, height: number): ViewportLayout {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const aspect = w / h;
  const orientation = h >= w ? 'portrait' : 'landscape';
  const shortHeight = orientation === 'landscape' && h <= BREAKPOINTS.shortLandscapeMaxHeight;

  let tier: ViewportTier;
  if (orientation === 'portrait' && w <= BREAKPOINTS.phonePortraitMaxWidth) tier = 'phone-portrait';
  else if (shortHeight) tier = 'phone-landscape';
  else if (w <= BREAKPOINTS.tabletMaxWidth) tier = 'tablet';
  else if (aspect >= BREAKPOINTS.ultrawideMinAspect && w >= BREAKPOINTS.wideMinWidth) tier = 'ultrawide';
  else if (w >= BREAKPOINTS.wideMinWidth) tier = 'wide';
  else tier = 'desktop';

  const compactHud = tier === 'phone-portrait' || tier === 'phone-landscape' || tier === 'tablet';
  // HUD scale follows the short side so ultrawide does not inflate symbols and
  // short phone landscape keeps them readable without covering the view.
  const hudScale = clamp(Math.min(h, w * 0.62) / 800, 0.72, 1.35);
  const uiScale = tier === 'phone-portrait' ? 0.92
    : tier === 'phone-landscape' ? 0.9
    : tier === 'tablet' ? 0.97
    : tier === 'wide' || tier === 'ultrawide' ? 1.08
    : 1;
  const radarPx = tier === 'phone-landscape' ? clamp(h * 0.3, 96, 132)
    : tier === 'phone-portrait' ? clamp(w * 0.42, 110, 160)
    : tier === 'tablet' ? 150
    : 172;
  return {
    tier,
    width: w,
    height: h,
    aspect,
    orientation,
    shortHeight,
    compactHud,
    uiScale,
    hudScale,
    radarPx: Math.round(radarPx),
    touchTargetPx: compactHud ? 48 : 40,
    panelWidthPx: tier === 'phone-landscape' ? Math.min(252, Math.round(w * 0.34))
      : tier === 'phone-portrait' ? Math.min(320, w - 20)
      : tier === 'tablet' ? 280
      : 310,
    contentWidthPx: tier === 'ultrawide' ? 1180 : tier === 'wide' ? 1080 : 980,
  };
}

/** Current layout from the visual viewport (falls back to inner size). */
export function currentViewportLayout(): ViewportLayout {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const w = vv?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const h = vv?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 720);
  return classifyViewport(w, h);
}

let installed = false;
let lastTier = '';

/**
 * Publish the layout on <body> (data-viewport / data-orientation) and as CSS
 * custom properties, updating on resize, orientation change and visual
 * viewport changes (mobile URL bar show/hide). Returns the current layout.
 */
export function installViewportLayout(onChange?: (layout: ViewportLayout) => void): ViewportLayout {
  const apply = (): ViewportLayout => {
    const layout = currentViewportLayout();
    const body = document.body;
    body.dataset.viewport = layout.tier;
    body.dataset.orientation = layout.orientation;
    body.dataset.shortHeight = String(layout.shortHeight);
    const root = document.documentElement.style;
    root.setProperty('--ui-scale', String(layout.uiScale));
    root.setProperty('--hud-scale', String(layout.hudScale));
    root.setProperty('--radar-px', `${layout.radarPx}px`);
    root.setProperty('--touch-target', `${layout.touchTargetPx}px`);
    root.setProperty('--panel-width', `${layout.panelWidthPx}px`);
    root.setProperty('--content-width', `${layout.contentWidthPx}px`);
    root.setProperty('--app-height', `${layout.height}px`);
    if (layout.tier !== lastTier) {
      lastTier = layout.tier;
      window.dispatchEvent(new CustomEvent('cfs:viewport', { detail: layout }));
      onChange?.(layout);
    }
    return layout;
  };
  const current = apply();
  if (!installed) {
    installed = true;
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    window.visualViewport?.addEventListener('resize', apply);
    window.visualViewport?.addEventListener('scroll', apply);
  }
  return current;
}
