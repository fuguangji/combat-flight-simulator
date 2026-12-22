/**
 * Simplified weapon flow — pure logic behind the one-key actions.
 *
 * The old flow made the pilot run the whole chain by hand (Tab cycle →
 * LOCK button → Q cycle until a suitable missile → check range → F).
 * This module answers the three questions that chain needed, so the UI
 * only has to execute one step at a time:
 *   recommendWeapon()  自動選彈 — best loaded missile for this target
 *   nearestHostile()   一鍵鎖定 — which contact T should grab
 *   nextStep()         下一步提示 — the single next action, in new key names
 *   smartLaunchPlan()  一鍵發射 — fire now, or do the missing step + say so
 * No DOM, no simulation imports: arcadeProjectiles adapts live state in.
 */
import { primaryKeyLabel } from '../ui/keymap';

export type WeaponMode = 'missile' | 'cannon';
export type TargetKind = 'air' | 'ground';

export interface WeaponCandidate {
  id: string;
  name: string;
  /** Which contact kind this missile can engage. */
  kind: TargetKind;
  ammo: number;
  cooldownSec: number;
  /** Game-scaled launch envelope, metres. */
  minRangeM: number;
  maxRangeM: number;
  /** Guidance may launch without the shooter's own established lock. */
  lockOptional: boolean;
  /** Seeker mode id (missileCatalog), for launch-denial checks. */
  seekerMode?: string;
  /** Max launch off-boresight angle, degrees. */
  launchOffBoresightDeg?: number;
  /** Effective IR lock range vs the selected target, metres (IR LOBL). */
  irLockRangeM?: number;
}

export interface FlowTarget {
  id: string;
  kind: TargetKind;
  faction: 'hostile' | 'friendly';
  alive: boolean;
  rangeM: number;
  withinRadar: boolean;
  /** Target radar is emitting (anti-radiation seekers need this). */
  radarEmitting?: boolean;
}

export type WeaponIssue =
  | 'no-ammo' | 'cooldown' | 'wrong-kind' | 'too-close' | 'too-far';

export interface WeaponAssessment {
  weaponId: string;
  /** Ready to fire at this target right now (ammo, kind, envelope, cooldown). */
  suitable: boolean;
  issues: WeaponIssue[];
}

export function assessWeapon(weapon: WeaponCandidate, target: FlowTarget): WeaponAssessment {
  const issues: WeaponIssue[] = [];
  if (weapon.ammo <= 0) issues.push('no-ammo');
  if (weapon.cooldownSec > 0) issues.push('cooldown');
  if (weapon.kind !== target.kind) issues.push('wrong-kind');
  if (target.rangeM < weapon.minRangeM) issues.push('too-close');
  if (target.rangeM > weapon.maxRangeM) issues.push('too-far');
  return { weaponId: weapon.id, suitable: issues.length === 0, issues };
}

export interface WeaponRecommendation {
  weaponId: string;
  /** True when the pick can actually be fired at this range right now. */
  inEnvelope: boolean;
  reason: string;
}

/**
 * 自動選彈: among loaded missiles that match the target kind, prefer one
 * that is ready and in envelope; among those spend the shortest-ranged
 * missile that still reaches (save BVR rounds for BVR shots). When nothing
 * is in envelope, pick the closest fit: longest reach when too far,
 * smallest minimum range when too close.
 */
export function recommendWeapon(
  candidates: readonly WeaponCandidate[],
  target: FlowTarget,
): WeaponRecommendation | null {
  const loaded = candidates.filter((w) => w.ammo > 0 && w.kind === target.kind);
  if (loaded.length === 0) return null;
  // An anti-radiation missile cannot launch on a silent radar; prefer any
  // other loaded missile, but keep it as the pick when it is the only one
  // so nextStep can explain the missing emission instead of "no missile".
  const launchable = loaded.filter(
    (w) => w.seekerMode !== 'passive-radiation' || target.radarEmitting !== false,
  );
  const usable = launchable.length > 0 ? launchable : loaded;
  const inEnvelope = usable.filter(
    (w) => target.rangeM >= w.minRangeM && target.rangeM <= w.maxRangeM,
  );
  if (inEnvelope.length > 0) {
    const ready = inEnvelope.filter((w) => w.cooldownSec <= 0);
    const pool = ready.length > 0 ? ready : inEnvelope;
    const pick = [...pool].sort((a, b) => a.maxRangeM - b.maxRangeM)[0];
    return {
      weaponId: pick.id, inEnvelope: true,
      reason: `${pick.name} 射程涵蓋 ${(target.rangeM / 1000).toFixed(1)} km`,
    };
  }
  const tooFar = usable.every((w) => target.rangeM > w.maxRangeM);
  const pick = tooFar
    ? [...usable].sort((a, b) => b.maxRangeM - a.maxRangeM)[0]
    : [...usable].sort((a, b) => a.minRangeM - b.minRangeM)[0];
  return {
    weaponId: pick.id, inEnvelope: false,
    reason: tooFar
      ? `${pick.name} 是射程最長的${target.kind === 'air' ? '空對空' : '對地'}彈，仍需接近`
      : `${pick.name} 最小射程最短，仍需拉開距離`,
  };
}

/** Nearest living hostile (optionally only those inside radar range). */
export function nearestHostile(
  targets: readonly FlowTarget[],
  options: { withinRadarOnly?: boolean; excludeId?: string } = {},
): FlowTarget | null {
  const pool = targets.filter((t) => t.alive && t.faction === 'hostile'
    && t.id !== options.excludeId
    && (!options.withinRadarOnly || t.withinRadar));
  if (pool.length === 0) return null;
  return [...pool].sort((a, b) => a.rangeM - b.rangeM)[0];
}

/**
 * The hostile T should grab next: nearest inside radar; when the current
 * selection is already being locked/locked, the next-nearest after it so
 * repeated T presses walk outward through the raid.
 */
export function lockTargetChoice(
  targets: readonly FlowTarget[],
  currentId: string | null,
  lockActive: boolean,
): FlowTarget | null {
  const sorted = targets
    .filter((t) => t.alive && t.faction === 'hostile' && t.withinRadar)
    .sort((a, b) => a.rangeM - b.rangeM);
  if (sorted.length === 0) return null;
  if (!lockActive || !currentId) return sorted[0];
  const index = sorted.findIndex((t) => t.id === currentId);
  if (index < 0) return sorted[0];
  return sorted[(index + 1) % sorted.length];
}

/** Q cycle: next loaded missile id after `currentId` (wraps). */
export function cycleWeaponId(
  candidates: readonly WeaponCandidate[],
  currentId: string,
  direction: 1 | -1 = 1,
): string | null {
  const loaded = candidates.filter((w) => w.ammo > 0).map((w) => w.id);
  if (loaded.length === 0) return null;
  const index = loaded.indexOf(currentId);
  if (index < 0) return direction === 1 ? loaded[0] : loaded[loaded.length - 1];
  return loaded[(index + direction + loaded.length) % loaded.length];
}

export function toggleWeaponMode(mode: WeaponMode): WeaponMode {
  return mode === 'missile' ? 'cannon' : 'missile';
}

export type NextStepCode =
  | 'fire' | 'fire-cannon' | 'lock' | 'locking' | 'select-target'
  | 'switch-weapon' | 'wait-cooldown' | 'approach' | 'back-off'
  | 'friendly' | 'no-ammo' | 'radar-off' | 'no-target'
  | 'off-boresight' | 'no-emission' | 'ir-range';

export interface NextStep {
  code: NextStepCode;
  /** Pilot-facing hint, using the new primary key names. */
  message: string;
  /** Weapon the flow would switch to, when relevant. */
  weaponId?: string;
}

export interface FlowState {
  mode: WeaponMode;
  radarPower: boolean;
  target: FlowTarget | null;
  /** Any living hostile exists (even outside radar range). */
  hostileExists: boolean;
  /** Any living hostile is inside radar range (T can actually grab one). */
  hostileWithinRadar?: boolean;
  /** Angle between nose and selected target, degrees. */
  offBoresightDeg?: number;
  lockRequested: boolean;
  locked: boolean;
  lockQuality01: number;
  current: WeaponCandidate | null;
  candidates: readonly WeaponCandidate[];
  cannonRounds: number;
}

const km = (rangeM: number): string => `${(rangeM / 1000).toFixed(1)} km`;

/**
 * 下一步提示: exactly one next action for the HUD/panel, derived from the
 * same state the smart-launch plan uses so hint and behaviour never drift.
 */
export function nextStep(state: FlowState): NextStep {
  const fireKey = primaryKeyLabel('fire');
  const lockKey = primaryKeyLabel('lock-nearest');
  const cycleKey = primaryKeyLabel('weapon-cycle');
  const modeKey = primaryKeyLabel('weapon-mode');

  if (state.mode === 'cannon') {
    return state.cannonRounds > 0
      ? { code: 'fire-cannon', message: `機炮模式 · 按住 ${fireKey}（或左 Shift）連發 · ${modeKey} 切回飛彈` }
      : { code: 'no-ammo', message: `機炮彈藥耗盡 · 按 ${modeKey} 切回飛彈模式` };
  }
  if (!state.radarPower) {
    return { code: 'radar-off', message: '雷達 OFF · 先開左側實體 RADAR 開關' };
  }
  const target = state.target;
  if (!target || !target.alive) {
    if (!state.hostileExists) {
      return { code: 'no-target', message: '雷達上沒有敵對目標 · 接近戰區或等待接觸' };
    }
    // T only grabs hostiles inside radar range; promising a one-key lock
    // while every hostile is outside it would be denied on the press.
    return state.hostileWithinRadar === false
      ? { code: 'select-target', message: `敵機都在雷達範圍外 · 接近後按 ${lockKey} 一鍵鎖定` }
      : { code: 'select-target', message: `按 ${lockKey} 一鍵鎖定最近敵機` };
  }
  if (target.faction === 'friendly') {
    return state.hostileWithinRadar === false
      ? { code: 'friendly', message: `友軍 ${target.id} 禁止發射 · 敵機都在雷達範圍外，接近後按 ${lockKey} 改鎖` }
      : { code: 'friendly', message: `友軍 ${target.id} 禁止發射 · 按 ${lockKey} 改鎖最近敵機` };
  }
  if (!target.withinRadar) {
    return { code: 'approach', message: `${target.id} 在雷達範圍外（${km(target.rangeM)}）· 接近後按 ${lockKey} 鎖定` };
  }
  const recommended = recommendWeapon(state.candidates, target);
  if (!recommended) {
    return {
      code: 'no-ammo',
      message: `沒有可打${target.kind === 'air' ? '空中' : '地面'}目標的飛彈（未掛載或耗盡）· 按 ${modeKey} 用機炮，或回裝備頁選配`,
    };
  }
  const current = state.current;
  const currentAssessment = current ? assessWeapon(current, target) : null;
  const effective = currentAssessment?.suitable
    ? current!
    : state.candidates.find((w) => w.id === recommended.weaponId) ?? current;
  const needsSwitch = !currentAssessment?.suitable && effective?.id !== current?.id;

  if (!state.locked && !(effective?.lockOptional)) {
    if (state.lockRequested) {
      return {
        code: 'locking',
        message: `鎖定 ${target.id} 中 ${Math.round(state.lockQuality01 * 100)}% · 鎖定後按 ${fireKey} 發射`,
        weaponId: effective?.id,
      };
    }
    return {
      code: 'lock',
      message: `按 ${lockKey} 鎖定 ${target.id}（${km(target.rangeM)}）${needsSwitch ? ` · 將自動選彈 ${effective?.name}` : ''}`,
      weaponId: effective?.id,
    };
  }
  // Seeker launch checks (checkLaunchLock) deny the shot even when locked
  // and in envelope; the hint must name that step instead of promising
  // Space fires. Checked before cooldown: turning/closing is actionable
  // while the missile cools.
  if (effective && recommended.inEnvelope) {
    if (state.offBoresightDeg !== undefined
      && effective.launchOffBoresightDeg !== undefined
      && state.offBoresightDeg > effective.launchOffBoresightDeg) {
      return {
        code: 'off-boresight',
        message: `目標離軸角 ${Math.round(state.offBoresightDeg)}° 超過 ${effective.name} 上限 ${effective.launchOffBoresightDeg}° · 轉向對準 ${target.id} 後按 ${fireKey} 發射`,
        weaponId: effective.id,
      };
    }
    if (effective.seekerMode === 'passive-radiation' && target.radarEmitting === false) {
      return {
        code: 'no-emission',
        message: `${effective.name} 需目標雷達輻射 · ${target.id} 雷達未開機 · 等待開機或按 ${cycleKey} 切換彈種`,
        weaponId: effective.id,
      };
    }
    if ((effective.seekerMode === 'ir-lobl' || effective.seekerMode === 'training-ir')
      && effective.irLockRangeM !== undefined
      && target.rangeM > effective.irLockRangeM) {
      return {
        code: 'ir-range',
        message: `${effective.name} 紅外鎖定距離不足（上限 ${km(effective.irLockRangeM)}）· 接近 ${target.id} 後按 ${fireKey} 發射`,
        weaponId: effective.id,
      };
    }
  }
  // Cooldown before auto-switch: when every in-envelope missile is still
  // cooling, promising "Space auto-switches and fires" would switch the
  // equipment and then be denied by the launch cooldown check.
  if (effective && effective.cooldownSec > 0 && recommended.inEnvelope) {
    return {
      code: 'wait-cooldown',
      message: `${effective.name} 冷卻 ${effective.cooldownSec.toFixed(1)} s · 稍候按 ${fireKey}${needsSwitch ? ' 自動換彈發射' : ' 發射'}`,
      weaponId: effective.id,
    };
  }
  if (needsSwitch && recommended.inEnvelope) {
    return {
      code: 'switch-weapon',
      message: `目前 ${current?.name ?? '無'} 不適用 · 按 ${fireKey} 自動換 ${effective?.name} 並發射（或 ${cycleKey} 手動切）`,
      weaponId: effective?.id,
    };
  }
  if (!recommended.inEnvelope) {
    const tooFar = target.rangeM > (effective?.maxRangeM ?? 0);
    return tooFar
      ? {
        code: 'approach',
        message: `${target.id} ${km(target.rangeM)} 超出 ${effective?.name} 射程 ${km(effective?.maxRangeM ?? 0)} · 接近後按 ${fireKey}`,
        weaponId: effective?.id,
      }
      : {
        code: 'back-off',
        message: `${target.id} ${km(target.rangeM)} 近於 ${effective?.name} 最小射程 ${km(effective?.minRangeM ?? 0)} · 拉開距離或按 ${modeKey} 用機炮`,
        weaponId: effective?.id,
      };
  }
  return {
    code: 'fire',
    message: `${state.locked ? `已鎖定 ${target.id}` : `${target.id}（此彈種免鎖定）`} · 按 ${fireKey} 發射 ${effective?.name}`,
    weaponId: effective?.id,
  };
}

export type SmartLaunchAction =
  | 'launch' // conditions met: fire (after switching to weaponId if set)
  | 'select-and-lock' // no hostile selected: grab nearest + request lock
  | 'request-lock' // hostile selected but no lock requested yet
  | 'blocked'; // cannot fire; message explains the next step

export interface SmartLaunchPlan {
  action: SmartLaunchAction;
  /** Weapon to select before launching / while locking, when it changes. */
  weaponId?: string;
  /** Target to select for select-and-lock. */
  targetId?: string;
  message: string;
}

/**
 * 一鍵發射 plan for Space/F/FIRE: fire immediately when conditions allow
 * (auto-switching the missile first if the current one is unsuitable);
 * otherwise perform the one missing step that can be done for the pilot
 * (select nearest hostile, request lock) and say what to press next.
 */
export function smartLaunchPlan(
  state: FlowState,
  targets: readonly FlowTarget[],
): SmartLaunchPlan {
  const fireKey = primaryKeyLabel('fire');
  const step = nextStep(state);
  switch (step.code) {
    case 'fire':
    case 'switch-weapon':
      return {
        action: 'launch',
        weaponId: step.weaponId !== state.current?.id ? step.weaponId : undefined,
        message: step.message,
      };
    case 'select-target':
    case 'friendly': {
      const nearest = nearestHostile(targets, { withinRadarOnly: true });
      if (!nearest) {
        return { action: 'blocked', message: `敵機都在雷達範圍外 · 接近後按 ${primaryKeyLabel('lock-nearest')} 鎖定` };
      }
      const recommended = recommendWeapon(state.candidates, nearest);
      return {
        action: 'select-and-lock',
        targetId: nearest.id,
        weaponId: recommended?.weaponId,
        message: `已選取最近敵機 ${nearest.id} 並請求鎖定 · 鎖定後按 ${fireKey} 發射`,
      };
    }
    case 'lock':
      return {
        action: 'request-lock',
        weaponId: step.weaponId !== state.current?.id ? step.weaponId : undefined,
        message: `請求鎖定 ${state.target?.id} 中 · 鎖定後按 ${fireKey} 發射`,
      };
    default:
      return { action: 'blocked', weaponId: step.weaponId, message: step.message };
  }
}
