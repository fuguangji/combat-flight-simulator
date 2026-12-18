import {
  launchFlow, missileEnvelope, radarPoint, seekerSector, stationDiagram,
  type EncyclopediaEntry,
} from './data';

/**
 * Encyclopedia charts as pure SVG strings (batch C). No DOM, no dependencies:
 * the UI drops the markup in and CSS controls the rendered width
 * (`width="100%"` + viewBox scaling). Every interpolated text and colour is
 * escaped / validated, and comparisons never rely on colour alone — the
 * second series is dashed and named in a legend, bar winners carry a ★.
 */

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const safeColor = (color: string, fallback = '#7de7ff'): string =>
  (/^#[0-9a-fA-F]{3,8}$/.test(color) ? color : fallback);

const COMPARE_COLOR = '#ff8fb3';
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const num = (v: number): string => `${Math.round(v * 10) / 10}`;

const svgOpen = (
  viewBox: string, ariaLabel: string, className: string,
): string => `<svg class="${className}" viewBox="${viewBox}" width="100%" `
  + `style="height:auto;display:block" role="img" aria-label="${escapeHtml(ariaLabel)}" `
  + `xmlns="http://www.w3.org/2000/svg"><title>${escapeHtml(ariaLabel)}</title>`;

const text = (
  x: number, y: number, content: string,
  attrs = '',
): string => `<text x="${num(x)}" y="${num(y)}" fill="currentColor" ${attrs}>`
  + `${escapeHtml(content)}</text>`;

// ---------------------------------------------------------------------------
// Radar chart
// ---------------------------------------------------------------------------

export function radarChartSvg(
  entry: EncyclopediaEntry,
  compare?: EncyclopediaEntry | null,
): string {
  const width = 360;
  const height = compare ? 338 : 320;
  const cx = width / 2;
  const cy = 142;
  const radius = 84;
  const axes = entry.radar;
  const compareById = new Map((compare?.radar ?? []).map((axis) => [axis.id, axis]));
  const color = safeColor(entry.color);

  const ariaParts = [
    `${entry.name}雷達圖：${axes.map((axis) => `${axis.label} ${axis.display}`).join('、')}`,
  ];
  if (compare) {
    ariaParts.push(
      `比較對象 ${compare.name}（虛線）：${axes.map((axis) => {
        const other = compareById.get(axis.id);
        return `${axis.label} ${other?.display ?? '—'}`;
      }).join('、')}`,
    );
  }

  const polygon = (values: number[]): string => values
    .map((value, index) => radarPoint(cx, cy, radius, index, axes.length, value)
      .map(num).join(','))
    .join(' ');

  const grid = [0.25, 0.5, 0.75, 1].map((ring) =>
    `<polygon points="${polygon(axes.map(() => ring))}" fill="none" `
    + `stroke="currentColor" stroke-opacity="${ring === 1 ? 0.45 : 0.18}" />`).join('');

  const spokesAndLabels = axes.map((axis, index) => {
    const [edgeX, edgeY] = radarPoint(cx, cy, radius, index, axes.length, 1);
    const [labelX, labelY] = radarPoint(cx, cy, radius + 16, index, axes.length, 1);
    const anchor = labelX < cx - 12 ? 'end' : labelX > cx + 12 ? 'start' : 'middle';
    const clampedX = Math.max(4, Math.min(width - 4, labelX));
    return `<line x1="${cx}" y1="${cy}" x2="${num(edgeX)}" y2="${num(edgeY)}" `
      + `stroke="currentColor" stroke-opacity="0.25" />`
      + `<text x="${num(clampedX)}" y="${num(labelY)}" fill="currentColor" `
      + `text-anchor="${anchor}" font-size="12">`
      + `<tspan x="${num(clampedX)}" dy="-2">${escapeHtml(axis.label)}</tspan>`
      + `<tspan x="${num(clampedX)}" dy="13" font-size="10.5" opacity="0.75">`
      + `${escapeHtml(axis.display)}</tspan></text>`;
  }).join('');

  const series = (
    values: number[], stroke: string, dashed: boolean, fillOpacity: number,
  ): string => {
    const points = values.map((value, index) =>
      radarPoint(cx, cy, radius, index, axes.length, value));
    const dots = points.map(([x, y]) => dashed
      ? `<circle cx="${num(x)}" cy="${num(y)}" r="3" fill="none" stroke="${stroke}" stroke-width="1.8" />`
      : `<circle cx="${num(x)}" cy="${num(y)}" r="3" fill="${stroke}" />`).join('');
    return `<polygon points="${polygon(values)}" fill="${stroke}" fill-opacity="${fillOpacity}" `
      + `stroke="${stroke}" stroke-width="2.4" stroke-linejoin="round"`
      + `${dashed ? ' stroke-dasharray="6 4"' : ''} />${dots}`;
  };

  let body = grid + spokesAndLabels
    + series(axes.map((axis) => axis.normalized), color, false, 0.28);
  if (compare) {
    body += series(
      axes.map((axis) => compareById.get(axis.id)?.normalized ?? 0),
      COMPARE_COLOR, true, 0.1,
    );
  }

  // Legend rows stack so long cannon names cannot collide; the full names
  // stay in the aria-label.
  const shortName = (name: string): string =>
    (name.length > 30 ? `${name.slice(0, 29)}…` : name);
  const legendRow = (
    y: number, stroke: string, dashed: boolean, name: string,
  ): string => `<line x1="24" y1="${y - 4}" x2="52" y2="${y - 4}" `
    + `stroke="${stroke}" stroke-width="3"${dashed ? ' stroke-dasharray="6 4"' : ''} />`
    + text(58, y, shortName(name), 'font-size="12"');
  let legend = legendRow(compare ? height - 36 : height - 18, color, false, entry.name);
  if (compare) legend += legendRow(height - 16, COMPARE_COLOR, true, compare.name);

  return `${svgOpen(`0 0 ${width} ${height}`, ariaParts.join('；'), 'enc-chart enc-radar')}`
    + `${body}${legend}</svg>`;
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

export function barsSvg(
  entry: EncyclopediaEntry,
  compare?: EncyclopediaEntry | null,
): string {
  const width = 380;
  const compareById = new Map((compare?.bars ?? []).map((bar) => [bar.id, bar]));
  const color = safeColor(entry.color);
  const rowHeight = compare ? 46 : 34;
  const legendHeight = compare ? 44 : 6;
  const height = legendHeight + entry.bars.length * rowHeight + 8;

  const winnerOf = (
    aValue: number, bValue: number, higherBetter: boolean,
  ): 'a' | 'b' | 'tie' => {
    const scale = Math.max(Math.abs(aValue), Math.abs(bValue));
    if (scale === 0 || Math.abs(aValue - bValue) / scale < 0.02) return 'tie';
    const aWins = higherBetter ? aValue > bValue : aValue < bValue;
    return aWins ? 'a' : 'b';
  };

  const ariaParts = [
    `${entry.name}數值長條：${entry.bars.map((bar) => `${bar.label} ${bar.display}`).join('、')}`,
  ];
  if (compare) {
    ariaParts.push(
      `比較對象 ${compare.name}：${entry.bars.map((bar) => {
        const other = compareById.get(bar.id);
        return `${bar.label} ${other?.display ?? '—'}`;
      }).join('、')}；★ 為該項勝出`,
    );
  }

  let body = '';
  if (compare) {
    const shortName = (name: string): string =>
      (name.length > 34 ? `${name.slice(0, 33)}…` : name);
    body += `<rect x="2" y="4" width="18" height="9" fill="${color}" />`
      + text(26, 13, shortName(entry.name), 'font-size="12"')
      + `<rect x="2" y="24" width="18" height="9" fill="${COMPARE_COLOR}" `
      + `fill-opacity="0.35" stroke="${COMPARE_COLOR}" stroke-dasharray="4 3" />`
      + text(26, 33, shortName(compare.name), 'font-size="12"');
  }

  entry.bars.forEach((bar, index) => {
    const top = legendHeight + index * rowHeight;
    const other = compare ? compareById.get(bar.id) : undefined;
    const winner = other ? winnerOf(bar.value, other.value, bar.higherBetter) : 'tie';
    const label = bar.higherBetter ? bar.label : `${bar.label}（越小越好）`;
    const aValueText = `${bar.display}${winner === 'a' ? ' ★' : ''}`;
    body += text(2, top + 13, label, 'font-size="12.5"')
      + text(width - 2, top + 13, aValueText, 'font-size="12.5" text-anchor="end"')
      + `<rect x="2" y="${top + 18}" width="${width - 4}" height="${compare ? 7 : 9}" `
      + `fill="currentColor" fill-opacity="0.12" />`
      + `<rect x="2" y="${top + 18}" `
      + `width="${num(Math.max(bar.normalized > 0 ? 3 : 0, (width - 4) * clamp01(bar.normalized)))}" `
      + `height="${compare ? 7 : 9}" fill="${color}" />`;
    if (compare && other) {
      const bValueText = `${other.display}${winner === 'b' ? ' ★' : ''}`;
      body += `<rect x="2" y="${top + 28}" width="${width - 4}" height="7" `
        + `fill="currentColor" fill-opacity="0.12" />`
        + `<rect x="2" y="${top + 28}" `
        + `width="${num(Math.max(other.normalized > 0 ? 3 : 0, (width - 4) * clamp01(other.normalized)))}" `
        + `height="7" fill="${COMPARE_COLOR}" fill-opacity="0.45" `
        + `stroke="${COMPARE_COLOR}" stroke-dasharray="4 3" />`
        + text(width - 2, top + 44, bValueText, 'font-size="11" text-anchor="end" opacity="0.85"');
    }
  });

  return `${svgOpen(`0 0 ${width} ${height}`, ariaParts.join('；'), 'enc-chart enc-bars')}`
    + `${body}</svg>`;
}

// ---------------------------------------------------------------------------
// Missile envelope
// ---------------------------------------------------------------------------

export function envelopeSvg(id: string, color: string): string {
  const envelope = missileEnvelope(id);
  const stroke = safeColor(color);
  const width = 380;
  const height = 230;
  const left = 42;
  const right = width - 18;
  const top = 34;
  const bottom = height - 38;
  const plotW = right - left;
  const plotH = bottom - top;
  const mapX = (x: number): number => left + x * plotW;
  const mapY = (y: number): number => bottom - y * plotH;

  const aria = `${envelope.label}射程包線：最小射程 ${envelope.minRangeKm} km，`
    + `最大射程 ${envelope.maxRangeKm} km，灰色區為最小射程內不可發射`;
  const minZoneW = envelope.maxRangeKm > 0
    ? (envelope.minRangeKm / envelope.maxRangeKm) * plotW
    : 0;
  const curve = envelope.points
    .map((point) => `${num(mapX(point.x))},${num(mapY(point.y))}`).join(' ');
  const area = `M ${num(mapX(0))} ${num(bottom)} `
    + envelope.points.map((point) => `L ${num(mapX(point.x))} ${num(mapY(point.y))}`).join(' ')
    + ` L ${num(mapX(1))} ${num(bottom)} Z`;
  const first = envelope.points[0] ?? { x: 0, y: 0 };
  const last = envelope.points[envelope.points.length - 1] ?? { x: 1, y: 0 };
  const midRange = Math.round((envelope.maxRangeKm / 2) * 10) / 10;

  const body = text(left, 20, `${envelope.label} · 射程 ${envelope.minRangeKm}–${envelope.maxRangeKm} km`, 'font-size="13"')
    + `<rect x="${left}" y="${top}" width="${num(Math.max(minZoneW, 0))}" height="${plotH}" `
    + `fill="currentColor" fill-opacity="0.16" />`
    + (minZoneW > 34
      ? text(left + 4, top + 14, '最小射程內', 'font-size="10.5" opacity="0.8"')
      : text(left + Math.max(minZoneW, 0) + 4, top + 14,
        `最小 ${envelope.minRangeKm} km`, 'font-size="10.5" opacity="0.8"'))
    + `<path d="${area}" fill="${stroke}" fill-opacity="0.22" />`
    + `<polyline points="${curve}" fill="none" stroke="${stroke}" stroke-width="2.6" `
    + `stroke-linejoin="round" />`
    + `<line x1="${left}" y1="${top}" x2="${left}" y2="${bottom}" stroke="currentColor" stroke-opacity="0.5" />`
    + `<line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}" stroke="currentColor" stroke-opacity="0.5" />`
    + text(6, top + 4, '高度', 'font-size="11" opacity="0.8"')
    + text(6, top + 18, '（示意）', 'font-size="10" opacity="0.65"')
    + `<circle cx="${num(mapX(first.x))}" cy="${num(mapY(first.y))}" r="4" fill="${stroke}" />`
    + text(mapX(first.x) + 6, mapY(first.y) - 8, '發射', 'font-size="11"')
    + `<g stroke="${stroke}" stroke-width="2">`
    + `<circle cx="${num(mapX(last.x))}" cy="${num(mapY(last.y))}" r="7" fill="none" />`
    + `<line x1="${num(mapX(last.x) - 10)}" y1="${num(mapY(last.y))}" x2="${num(mapX(last.x) + 10)}" y2="${num(mapY(last.y))}" />`
    + `<line x1="${num(mapX(last.x))}" y1="${num(mapY(last.y) - 10)}" x2="${num(mapX(last.x))}" y2="${num(mapY(last.y) + 10)}" /></g>`
    + text(mapX(last.x) - 4, mapY(last.y) - 14, '目標', 'font-size="11" text-anchor="end"')
    + text(left, bottom + 18, '0 km', 'font-size="11" opacity="0.8"')
    + text(mapX(0.5), bottom + 18, `${midRange} km`, 'font-size="11" text-anchor="middle" opacity="0.8"')
    + text(right, bottom + 18, `${envelope.maxRangeKm} km`, 'font-size="11" text-anchor="end" opacity="0.8"')
    + text(mapX(0.5), bottom + 34, '距離', 'font-size="11" text-anchor="middle" opacity="0.8"');

  return `${svgOpen(`0 0 ${width} ${height}`, aria, 'enc-chart enc-envelope')}${body}</svg>`;
}

// ---------------------------------------------------------------------------
// Seeker sector
// ---------------------------------------------------------------------------

export function seekerSvg(id: string, color: string): string {
  const sector = seekerSector(id);
  const stroke = safeColor(color);
  const width = 340;
  const height = 270;
  const cx = width / 2;
  const cy = 168;
  const radius = 138;

  const pointAt = (degFromNose: number, r: number): [number, number] => {
    const rad = (degFromNose * Math.PI) / 180;
    return [cx + Math.sin(rad) * r, cy - Math.cos(rad) * r];
  };
  const sectorPath = (halfDeg: number, r: number): string => {
    const [x1, y1] = pointAt(-halfDeg, r);
    const [x2, y2] = pointAt(halfDeg, r);
    const largeArc = halfDeg * 2 > 180 ? 1 : 0;
    return `M ${cx} ${cy} L ${num(x1)} ${num(y1)} `
      + `A ${r} ${r} 0 ${largeArc} 1 ${num(x2)} ${num(y2)} Z`;
  };

  const aria = `尋標頭扇形：尋標視角 ±${sector.fovDeg}°，發射離軸角 ±${sector.offBoresightDeg}°`
    + `（虛線），發射條件 ${sector.requirementLabel}，${sector.decoyLabel}`;
  const [noseX, noseY] = pointAt(0, radius + 14);

  const body = `<path d="${sectorPath(sector.offBoresightDeg, radius)}" fill="${COMPARE_COLOR}" `
    + `fill-opacity="0.1" stroke="${COMPARE_COLOR}" stroke-width="2" stroke-dasharray="6 4" />`
    + `<path d="${sectorPath(sector.fovDeg, radius * 0.82)}" fill="${stroke}" `
    + `fill-opacity="0.26" stroke="${stroke}" stroke-width="2.4" />`
    + `<line x1="${cx}" y1="${cy}" x2="${num(noseX)}" y2="${num(noseY)}" `
    + `stroke="currentColor" stroke-width="2" />`
    + `<polygon points="${cx},${num(noseY - 8)} ${cx - 6},${num(noseY + 4)} ${cx + 6},${num(noseY + 4)}" `
    + `fill="currentColor" />`
    + text(cx + 10, noseY + 4, '機首方向', 'font-size="12"')
    + `<circle cx="${cx}" cy="${cy}" r="5" fill="${stroke}" />`
    + text(cx, cy + 24, '發射機', 'font-size="11" text-anchor="middle" opacity="0.85"')
    + text(10, height - 44, `尋標視角 ±${sector.fovDeg}°（實線扇形）`, 'font-size="12.5"')
    + text(10, height - 26, `發射離軸角 ±${sector.offBoresightDeg}°（虛線扇形）`, 'font-size="12.5"')
    + text(10, height - 8,
      `發射條件：${sector.requirementLabel} · ${sector.decoyLabel}`, 'font-size="12.5"');

  return `${svgOpen(`0 0 ${width} ${height}`, aria, 'enc-chart enc-seeker')}${body}</svg>`;
}

// ---------------------------------------------------------------------------
// Station diagram
// ---------------------------------------------------------------------------

const STATION_COLORS: Record<string, string> = {
  internal: '#7de7ff',
  'wing-inner': '#ffc56b',
  'wing-mid': '#ffb36b',
  'wing-outer': '#ff985c',
  pod: '#a8ffc9',
};

export function stationSvg(aircraftKey: string, color: string): string {
  const diagram = stationDiagram(aircraftKey);
  const accent = safeColor(color);
  const width = 340;
  const height = 400;
  const mapX = (x: number): number => 24 + (x / 100) * (width - 48);
  const mapY = (y: number): number => 18 + (y / 100) * 292;

  const aria = `${aircraftKey} 掛載示意（俯視，機頭朝上）：共 ${diagram.stations.length} 個掛點`
    + `${diagram.internalBay ? `，內彈艙 ${diagram.internalBay} 個` : ''}`
    + `${diagram.beastMode ? '，具 Beast Mode 外掛模式' : ''}`
    + `，相容莢艙 ${diagram.compatiblePodIds.length} 種，可掛飛彈 ${diagram.compatibleMissileCount} 種`;

  // Simplified symmetric top-view silhouette: nose up, swept wings, tail.
  const silhouette = [
    [170, 16], [184, 70], [188, 128], [316, 222], [316, 244], [192, 206],
    [196, 268], [238, 302], [238, 318], [186, 300], [182, 322], [158, 322],
    [154, 300], [102, 318], [102, 302], [144, 268], [148, 206],
    [24, 244], [24, 222], [152, 128], [156, 70],
  ].map(([x, y]) => `${x},${y}`).join(' ');

  const marker = (kind: string, x: number, y: number, fill: string): string => {
    if (kind === 'internal') {
      return `<rect x="${num(x - 11)}" y="${num(y - 11)}" width="22" height="22" rx="4" `
        + `fill="${fill}" stroke="currentColor" stroke-opacity="0.35" />`;
    }
    if (kind === 'pod') {
      return `<polygon points="${num(x)},${num(y - 13)} ${num(x + 13)},${num(y)} `
        + `${num(x)},${num(y + 13)} ${num(x - 13)},${num(y)}" fill="${fill}" `
        + `stroke="currentColor" stroke-opacity="0.35" />`;
    }
    return `<circle cx="${num(x)}" cy="${num(y)}" r="11.5" fill="${fill}" `
      + `stroke="currentColor" stroke-opacity="0.35" />`;
  };

  const stations = diagram.stations.map((station, index) => {
    const x = mapX(station.x);
    const y = mapY(station.y);
    const fill = STATION_COLORS[station.kind] ?? accent;
    return `<g><title>${escapeHtml(station.label)} · 上限 ${station.maxMassKg} kg</title>`
      + marker(station.kind, x, y, fill)
      + `<text x="${num(x)}" y="${num(y + 4)}" text-anchor="middle" font-size="11.5" `
      + `font-weight="bold" fill="#10151d">${index + 1}</text></g>`;
  }).join('');

  const legendY = 340;
  const legendItem = (
    x: number, kind: string, label: string,
  ): string => marker(kind, x + 10, legendY - 4, STATION_COLORS[kind] ?? accent)
    + text(x + 28, legendY, label, 'font-size="12"');
  const legend = legendItem(14, 'internal', '內彈艙（方）')
    + legendItem(128, 'wing-inner', '翼下（圓）')
    + legendItem(232, 'pod', '莢艙（菱）');

  const footer = (diagram.beastMode
    ? text(width / 2, legendY + 24, '◆ Beast Mode：匿蹤機外掛模式（翼下外掛）',
      'font-size="12.5" text-anchor="middle"')
    : '')
    + text(width / 2, legendY + (diagram.beastMode ? 44 : 24),
      `相容莢艙 ${diagram.compatiblePodIds.length} 種 · 可掛飛彈 ${diagram.compatibleMissileCount} 種`
      + `${diagram.internalBay ? ` · 內彈艙 ${diagram.internalBay} 格` : ''}`,
      'font-size="12.5" text-anchor="middle" opacity="0.9"');

  const body = `<polygon points="${silhouette}" fill="currentColor" fill-opacity="0.07" `
    + `stroke="${accent}" stroke-opacity="0.65" stroke-width="1.8" stroke-linejoin="round" />`
    + text(width / 2, 12, '機頭', 'font-size="11" text-anchor="middle" opacity="0.8"')
    + stations + legend + footer;

  return `${svgOpen(`0 0 ${width} ${height}`, aria, 'enc-chart enc-stations')}${body}</svg>`;
}

// ---------------------------------------------------------------------------
// Launch flow
// ---------------------------------------------------------------------------

export function launchFlowSvg(id: string, color: string): string {
  const steps = launchFlow(id);
  const stroke = safeColor(color);
  const stepWidth = 118;
  const width = Math.max(360, steps.length * stepWidth);
  const height = 132;
  const cy = 44;
  const aria = `發射流程：${steps.map((step) => step.label).join(' → ')}`;

  const wrapLabel = (label: string, cx: number): string => {
    const chunks: string[] = [];
    for (let i = 0; i < label.length; i += 6) chunks.push(label.slice(i, i + 6));
    return `<text x="${num(cx)}" y="${cy + 42}" fill="currentColor" text-anchor="middle" `
      + `font-size="12.5">${chunks.map((chunk, index) =>
        `<tspan x="${num(cx)}" dy="${index === 0 ? 0 : 15}">${escapeHtml(chunk)}</tspan>`).join('')}</text>`;
  };

  let body = '';
  steps.forEach((step, index) => {
    const cx = stepWidth / 2 + index * stepWidth;
    if (index > 0) {
      const fromX = cx - stepWidth + 30;
      const toX = cx - 30;
      body += `<line x1="${num(fromX)}" y1="${cy}" x2="${num(toX)}" y2="${cy}" `
        + `stroke="currentColor" stroke-opacity="0.55" stroke-width="2" />`
        + `<polygon points="${num(toX + 8)},${cy} ${num(toX - 2)},${cy - 5} ${num(toX - 2)},${cy + 5}" `
        + `fill="currentColor" fill-opacity="0.7" />`;
    }
    body += `<circle cx="${num(cx)}" cy="${cy}" r="26" fill="${stroke}" fill-opacity="0.18" `
      + `stroke="${stroke}" stroke-width="2.2" />`
      + `<text x="${num(cx)}" y="${cy + 7}" text-anchor="middle" font-size="20" `
      + `fill="${stroke}">${escapeHtml(step.icon)}</text>`
      + wrapLabel(step.label, cx);
  });

  return `${svgOpen(`0 0 ${width} ${height}`, aria, 'enc-chart enc-launch-flow')}${body}</svg>`;
}

// ---------------------------------------------------------------------------
// Screen-reader data table
// ---------------------------------------------------------------------------

export function chartDataTable(
  entry: EncyclopediaEntry,
  compare?: EncyclopediaEntry | null,
): string {
  const compareRadar = new Map((compare?.radar ?? []).map((axis) => [axis.id, axis]));
  const compareBars = new Map((compare?.bars ?? []).map((bar) => [bar.id, bar]));
  const row = (label: string, aDisplay: string, bDisplay?: string): string =>
    `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(aDisplay)}</td>`
    + (compare ? `<td>${escapeHtml(bDisplay ?? '—')}</td>` : '')
    + '</tr>';
  const caption = compare
    ? `${entry.name} 與 ${compare.name} 圖表數據`
    : `${entry.name} 圖表數據`;
  return `<table class="enc-sr-table"><caption>${escapeHtml(caption)}</caption>`
    + `<thead><tr><th scope="col">項目</th><th scope="col">${escapeHtml(entry.name)}</th>`
    + (compare ? `<th scope="col">${escapeHtml(compare.name)}</th>` : '')
    + '</tr></thead><tbody>'
    + entry.radar.map((axis) =>
      row(axis.label, axis.display, compareRadar.get(axis.id)?.display)).join('')
    + entry.bars.map((bar) =>
      row(`長條 · ${bar.label}`, bar.display, compareBars.get(bar.id)?.display)).join('')
    + '</tbody></table>';
}
