import { aircraftRegistry, type AircraftDefinition } from '../aircraft/registry';
import {
  STORE_CATALOG, stationsFor, storeRestrictionNote, storeStationProblem,
  summarizeLoadout, unmountableStoresFor, type LoadoutSelection,
} from '../aircraft/loadoutSelection';
import { getCannonDefinition } from '../combat/cannonCatalog';
import { getAircraftTraits } from '../aircraft/traits';

/**
 * Loadout page (Phase B): per-station store selection with live weight /
 * capacity / performance summary. Editing is immediate; an over-limit
 * selection is shown with warnings and blocks takeoff (the caller disables
 * the start button while `summarizeLoadout(...).ok` is false) rather than
 * silently reverting the player's edit.
 */
export interface LoadoutPageCallbacks {
  onChange(selection: LoadoutSelection): void;
  onResetDefault(): void;
  onClear(): void;
}

const kg = (value: number): string => `${Math.round(value).toLocaleString('en-US')} kg`;
const CATEGORY_LABEL: Record<string, string> = {
  'air-to-air': '空對空',
  'air-to-ground': '空對地',
  'anti-ship': '反艦',
  pod: '莢艙／副油箱',
};

export function renderLoadoutPage(
  root: HTMLElement,
  definition: AircraftDefinition,
  selection: LoadoutSelection,
  callbacks: LoadoutPageCallbacks,
): void {
  const summary = summarizeLoadout(definition, selection);
  const cannon = getCannonDefinition(definition.key);
  const cmLimit = definition.specs.countermeasures ?? { chaff: 60, flare: 60 };
  const traits = getAircraftTraits(definition.key);
  root.replaceChildren();
  root.className = 'loadout-root';

  const head = document.createElement('div');
  head.className = 'loadout-head';
  const title = document.createElement('p');
  title.className = 'loadout-aircraft';
  title.textContent = `${definition.displayName} · ${definition.role}${traits.tags.length ? ` · ${traits.tags.join('／')}` : ''}`;
  const actions = document.createElement('div');
  actions.className = 'loadout-actions';
  const presetBtn = document.createElement('button');
  presetBtn.type = 'button';
  presetBtn.className = 'ghost';
  presetBtn.textContent = '角色預設配裝';
  presetBtn.addEventListener('click', callbacks.onResetDefault);
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'ghost';
  clearBtn.textContent = '清空掛載';
  clearBtn.addEventListener('click', callbacks.onClear);
  actions.append(presetBtn, clearBtn);
  head.append(title, actions);
  root.append(head);

  // ---- live summary -------------------------------------------------------
  const summaryEl = document.createElement('section');
  summaryEl.className = 'loadout-summary';
  summaryEl.setAttribute('aria-label', '配裝摘要');
  const bar = (label: string, used: number, limit: number): HTMLElement => {
    const wrap = document.createElement('div');
    wrap.className = 'loadout-bar';
    const text = document.createElement('span');
    text.textContent = `${label} ${kg(used)} / ${kg(limit)}`;
    const track = document.createElement('div');
    track.className = 'loadout-bar-track';
    const fill = document.createElement('i');
    fill.style.width = `${Math.min(100, limit > 0 ? (used / limit) * 100 : 0)}%`;
    if (used > limit) fill.className = 'over';
    track.append(fill);
    wrap.append(text, track);
    return wrap;
  };
  summaryEl.append(
    bar('總重（空重＋燃油＋掛載）', summary.totalMassKg, summary.mtowKg),
    bar('淨負載', summary.payloadUsedKg, summary.payloadLimitKg),
  );
  const perf = document.createElement('p');
  perf.className = 'loadout-perf';
  perf.textContent = [
    `推重比 ${summary.thrustToWeightClean.toFixed(2)} → ${summary.thrustToWeightLoaded.toFixed(2)}`,
    `極速估計 Mach ${summary.estimatedMaxMachClean.toFixed(2)} → ${summary.estimatedMaxMachLoaded.toFixed(2)}`,
    `阻力 cd0 +${summary.dragCd0Delta.toFixed(3)}`,
    `失速速度 +${Math.round((summary.stallSpeedFactor - 1) * 100)}%`,
    `機動／加速影響約 -${summary.maneuverPenaltyPct.toFixed(0)}%`,
    `飛彈 ${summary.missileCount} 枚 · 莢艙 ${summary.podIds.length} 個`,
    `翼下容量 ${summary.wingCapacityUsed}/${summary.wingCapacityLimit} · 莢艙容量 ${summary.podCapacityUsed}/${summary.podCapacityLimit}`,
  ].join('　·　');
  summaryEl.append(perf);
  if (!summary.ok) {
    const warn = document.createElement('p');
    warn.className = 'loadout-warning';
    warn.setAttribute('role', 'alert');
    warn.textContent = `⚠ 超限，無法起飛：${summary.problems.join('；')}`;
    summaryEl.append(warn);
  }
  root.append(summaryEl);

  // ---- stations -----------------------------------------------------------
  const stationList = document.createElement('div');
  stationList.className = 'loadout-stations';
  const stores = Object.values(STORE_CATALOG);
  for (const station of stationsFor(definition)) {
    const row = document.createElement('label');
    row.className = 'loadout-station';
    const label = document.createElement('span');
    label.textContent = `${station.label}（上限 ${station.maxMassKg} kg）`;
    const select = document.createElement('select');
    select.dataset.stationId = station.id;
    select.setAttribute('aria-label', station.label);
    select.add(new Option('— 空 —', ''));
    for (const category of ['air-to-air', 'air-to-ground', 'anti-ship', 'pod'] as const) {
      const group = document.createElement('optgroup');
      group.label = CATEGORY_LABEL[category];
      for (const store of stores.filter((s) => s.category === category)) {
        const problem = storeStationProblem(definition, station, store.id);
        const option = new Option(
          problem ? `${store.name}（${problem}）` : `${store.name} · ${store.massKg} kg`,
          store.id,
        );
        option.disabled = Boolean(problem);
        group.append(option);
      }
      select.append(group);
    }
    select.value = selection.stations[station.id] ?? '';
    select.addEventListener('change', () => {
      const next: LoadoutSelection = {
        ...selection,
        stations: { ...selection.stations, [station.id]: select.value || null },
      };
      if (select.value && STORE_CATALOG[select.value]?.kind === 'weapon') {
        next.activeWeaponId = select.value;
      } else if (next.activeWeaponId && !Object.values(next.stations).includes(next.activeWeaponId)) {
        next.activeWeaponId = Object.values(next.stations)
          .find((id) => id && STORE_CATALOG[id]?.kind === 'weapon') ?? null;
      }
      callbacks.onChange(next);
    });
    row.append(label, select);
    stationList.append(row);
  }
  root.append(stationList);

  // ---- stores this airframe cannot mount, and who can ---------------------
  // A disabled option alone reads as "this missile cannot go on any
  // aircraft"; spell out the restriction and the alternative airframes.
  const unmountable = unmountableStoresFor(definition);
  const compatEl = document.createElement('section');
  compatEl.className = 'loadout-summary';
  compatEl.setAttribute('aria-label', '本機掛不了的彈種與可掛機型');
  const compatTitle = document.createElement('p');
  compatTitle.className = 'loadout-perf';
  compatTitle.textContent = unmountable.length > 0
    ? '本機掛不了的彈種與可掛機型（換機型即可掛載）：'
    : '本機可掛全部飛彈彈種（重型彈限內側掛點，掛載後留意容量與總重上限）。';
  compatEl.append(compatTitle);
  for (const store of unmountable) {
    const line = document.createElement('p');
    line.className = 'loadout-note';
    line.textContent = storeRestrictionNote(store.id, aircraftRegistry.list());
    compatEl.append(line);
  }
  root.append(compatEl);

  // ---- cannon + countermeasures ------------------------------------------
  const extras = document.createElement('div');
  extras.className = 'loadout-extras';
  const numberField = (
    labelText: string,
    value: number,
    max: number,
    apply: (next: LoadoutSelection, value: number) => void,
  ): HTMLElement => {
    const wrap = document.createElement('label');
    wrap.className = 'loadout-number';
    const label = document.createElement('span');
    label.textContent = `${labelText}（上限 ${max}）`;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.max = String(max);
    input.step = '1';
    input.value = String(value);
    input.addEventListener('change', () => {
      const parsed = Math.max(0, Math.min(max, Math.floor(Number(input.value) || 0)));
      const next: LoadoutSelection = { ...selection, stations: { ...selection.stations } };
      apply(next, parsed);
      callbacks.onChange(next);
    });
    wrap.append(label, input);
    return wrap;
  };
  extras.append(
    numberField(`${cannon.name} 彈藥`, selection.cannonRounds, cannon.ammoCapacity,
      (next, value) => { next.cannonRounds = value; }),
    numberField('干擾絲 CHAFF', selection.chaff, cmLimit.chaff,
      (next, value) => { next.chaff = value; }),
    numberField('熱焰彈 FLARE', selection.flare, cmLimit.flare,
      (next, value) => { next.flare = value; }),
  );
  root.append(extras);

  const note = document.createElement('p');
  note.className = 'loadout-note';
  note.textContent = '飛行中按 Q 切換已掛載彈種，F 發射。內彈艙掛載不增加阻力；翼下／莢艙掛載增加重量與阻力並影響物理。'
    + (traits.stealth ? '匿蹤機翼下內側可外掛重載（上限 1,000 kg），外側掛點僅限輕型空對空與輕型莢艙（上限 300 kg）。' : '')
    + '選配依機型自動保存。';
  root.append(note);
}
