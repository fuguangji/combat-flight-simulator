import { describe, expect, it } from 'vitest';
import {
  assessWeapon, cycleWeaponId, lockTargetChoice, nearestHostile, nextStep,
  recommendWeapon, smartLaunchPlan, toggleWeaponMode,
  type FlowState, type FlowTarget, type WeaponCandidate,
} from '../src/combat/weaponFlow';

const weapon = (over: Partial<WeaponCandidate>): WeaponCandidate => ({
  id: 'w', name: 'W', kind: 'air', ammo: 4, cooldownSec: 0,
  minRangeM: 100, maxRangeM: 2500, lockOptional: false, ...over,
});
const target = (over: Partial<FlowTarget>): FlowTarget => ({
  id: 'T1', kind: 'air', faction: 'hostile', alive: true,
  rangeM: 1500, withinRadar: true, ...over,
});

// Short-range IR + BVR radar + ground missile, like a mixed loadout.
const shortIr = weapon({ id: 'ir', name: 'IR短程', minRangeM: 50, maxRangeM: 2500 });
const bvr = weapon({ id: 'bvr', name: 'BVR長程', minRangeM: 1000, maxRangeM: 16000 });
const ag = weapon({ id: 'ag', name: '對地彈', kind: 'ground', minRangeM: 100, maxRangeM: 1200 });
const loadout = [shortIr, bvr, ag];

const state = (over: Partial<FlowState>): FlowState => ({
  mode: 'missile', radarPower: true, target: target({}), hostileExists: true,
  lockRequested: false, locked: false, lockQuality01: 0,
  current: shortIr, candidates: loadout, cannonRounds: 500, ...over,
});

describe('recommendWeapon 自動選彈', () => {
  it('spends the shortest-ranged missile that reaches (saves BVR)', () => {
    const rec = recommendWeapon(loadout, target({ rangeM: 1500 }));
    expect(rec?.weaponId).toBe('ir');
    expect(rec?.inEnvelope).toBe(true);
  });

  it('picks BVR when the target is beyond short-range reach', () => {
    expect(recommendWeapon(loadout, target({ rangeM: 9000 }))?.weaponId).toBe('bvr');
  });

  it('matches target kind: ground targets get the air-to-ground missile', () => {
    expect(recommendWeapon(loadout, target({ kind: 'ground', rangeM: 800 }))?.weaponId).toBe('ag');
    expect(recommendWeapon([shortIr, bvr], target({ kind: 'ground' }))).toBeNull();
  });

  it('skips empty and cooling missiles when a ready one reaches', () => {
    const empty = weapon({ ...shortIr, ammo: 0 });
    expect(recommendWeapon([empty, bvr], target({ rangeM: 1500 }))?.weaponId).toBe('bvr');
    const cooling = weapon({ ...shortIr, cooldownSec: 2 });
    expect(recommendWeapon([cooling, bvr], target({ rangeM: 1500 }))?.weaponId).toBe('bvr');
  });

  it('out of envelope: longest reach when too far, shortest minimum when too close', () => {
    const far = recommendWeapon(loadout, target({ rangeM: 30000 }));
    expect(far).toMatchObject({ weaponId: 'bvr', inEnvelope: false });
    const close = recommendWeapon([bvr], target({ rangeM: 300 }));
    expect(close).toMatchObject({ weaponId: 'bvr', inEnvelope: false });
  });
});

describe('assessWeapon', () => {
  it('reports each blocking issue', () => {
    expect(assessWeapon(shortIr, target({})).suitable).toBe(true);
    expect(assessWeapon(weapon({ ammo: 0 }), target({})).issues).toContain('no-ammo');
    expect(assessWeapon(shortIr, target({ kind: 'ground' })).issues).toContain('wrong-kind');
    expect(assessWeapon(bvr, target({ rangeM: 300 })).issues).toContain('too-close');
    expect(assessWeapon(shortIr, target({ rangeM: 9000 })).issues).toContain('too-far');
  });
});

describe('one-key lock target choice', () => {
  const targets = [
    target({ id: 'far', rangeM: 8000 }),
    target({ id: 'near', rangeM: 2000 }),
    target({ id: 'friend', rangeM: 500, faction: 'friendly' }),
    target({ id: 'dead', rangeM: 100, alive: false }),
    target({ id: 'outside', rangeM: 300, withinRadar: false }),
  ];

  it('grabs the nearest hostile inside radar, never friendly/dead/outside', () => {
    expect(lockTargetChoice(targets, null, false)?.id).toBe('near');
    expect(nearestHostile(targets, { withinRadarOnly: true })?.id).toBe('near');
  });

  it('repeated T while locking walks to the next-nearest hostile and wraps', () => {
    expect(lockTargetChoice(targets, 'near', true)?.id).toBe('far');
    expect(lockTargetChoice(targets, 'far', true)?.id).toBe('near');
    // Not locking yet: T re-grabs the nearest instead of cycling away.
    expect(lockTargetChoice(targets, 'far', false)?.id).toBe('near');
  });
});

describe('nextStep 下一步提示', () => {
  it('no target: press T; no hostile at all: say so', () => {
    expect(nextStep(state({ target: null })).message).toContain('按 T 一鍵鎖定');
    expect(nextStep(state({ target: null, hostileExists: false })).code).toBe('no-target');
  });

  it('selected but unlocked: press T; locking: wait then Space', () => {
    expect(nextStep(state({})).code).toBe('lock');
    const locking = nextStep(state({ lockRequested: true, lockQuality01: 0.5 }));
    expect(locking.code).toBe('locking');
    expect(locking.message).toContain('50%');
    expect(locking.message).toContain('Space');
  });

  it('locked and suitable: press Space to fire the current missile', () => {
    const step = nextStep(state({ locked: true, lockRequested: true }));
    expect(step.code).toBe('fire');
    expect(step.message).toContain('按 Space 發射');
    expect(step.weaponId).toBe('ir');
  });

  it('locked but current missile cannot reach: Space auto-switches', () => {
    const step = nextStep(state({
      locked: true, lockRequested: true, target: target({ rangeM: 9000 }),
    }));
    expect(step.code).toBe('switch-weapon');
    expect(step.weaponId).toBe('bvr');
    expect(step.message).toContain('自動換');
  });

  it('recommended missile still cooling: wait, do not promise auto-switch fire', () => {
    // Current missile is the wrong kind; the only in-envelope air missile
    // is cooling down. The hint must not say "Space auto-switches and
    // fires" — launchChecked would switch, then deny with 裝備冷卻中.
    const coolingIr = weapon({ ...shortIr, cooldownSec: 1.2 });
    const step = nextStep(state({
      locked: true, lockRequested: true, current: ag, candidates: [coolingIr, ag],
    }));
    expect(step.code).toBe('wait-cooldown');
    expect(step.weaponId).toBe('ir');
    expect(step.message).toContain('冷卻 1.2 s');
    expect(step.message).toContain('自動換');
    // Same for the current missile itself cooling while suitable.
    expect(nextStep(state({
      locked: true, current: coolingIr, candidates: [coolingIr, ag],
    })).code).toBe('wait-cooldown');
  });

  it('lock-optional missile may fire without a lock', () => {
    const loal = weapon({ id: 'loal', name: 'LOAL', lockOptional: true });
    const step = nextStep(state({ current: loal, candidates: [loal] }));
    expect(step.code).toBe('fire');
    expect(step.message).toContain('免鎖定');
  });

  it('friendly, radar off, out of range, and cannon mode get their own hints', () => {
    expect(nextStep(state({ target: target({ faction: 'friendly' }) })).code).toBe('friendly');
    expect(nextStep(state({ radarPower: false })).code).toBe('radar-off');
    expect(nextStep(state({
      locked: true, target: target({ rangeM: 30000 }),
    })).code).toBe('approach');
    expect(nextStep(state({
      locked: true, current: bvr, candidates: [bvr], target: target({ rangeM: 300 }),
    })).code).toBe('back-off');
    const cannon = nextStep(state({ mode: 'cannon' }));
    expect(cannon.code).toBe('fire-cannon');
    expect(cannon.message).toContain('機炮模式');
    expect(nextStep(state({ mode: 'cannon', cannonRounds: 0 })).code).toBe('no-ammo');
  });

  it('no usable missile for the target kind suggests cannon mode', () => {
    const step = nextStep(state({
      target: target({ kind: 'ground' }), candidates: [shortIr, bvr], locked: true,
    }));
    expect(step.code).toBe('no-ammo');
    expect(step.message).toContain('機炮');
  });
});

describe('nextStep 不承諾會被 launchChecked 拒絕的發射', () => {
  it('off-boresight beyond the seeker limit: turn first, do not say press Space', () => {
    const limited = weapon({ ...shortIr, launchOffBoresightDeg: 45 });
    const step = nextStep(state({
      locked: true, lockRequested: true, current: limited, candidates: [limited],
      offBoresightDeg: 80,
    }));
    expect(step.code).toBe('off-boresight');
    expect(step.message).toContain('離軸角');
    expect(step.message).not.toContain('按 Space 發射 IR短程');
    // Inside the limit the same state still promises fire.
    expect(nextStep(state({
      locked: true, current: limited, candidates: [limited], offBoresightDeg: 30,
    })).code).toBe('fire');
  });

  it('anti-radiation missile vs a silent radar: no emission, no fire promise', () => {
    const arm = weapon({
      id: 'arm', name: '反輻射彈', lockOptional: true,
      seekerMode: 'passive-radiation', maxRangeM: 14000,
    });
    const silent = target({ radarEmitting: false, rangeM: 9000 });
    const step = nextStep(state({ current: arm, candidates: [arm], target: silent }));
    expect(step.code).toBe('no-emission');
    expect(step.message).toContain('雷達未開機');
    // Emitting target: fire as before.
    expect(nextStep(state({
      current: arm, candidates: [arm], target: target({ radarEmitting: true, rangeM: 9000 }),
    })).code).toBe('fire');
    // Auto-select prefers a missile that can actually launch on a silent target.
    expect(recommendWeapon([arm, bvr], silent)?.weaponId).toBe('bvr');
  });

  it('IR LOBL locked beyond IR lock range: approach, do not promise fire', () => {
    const irLobl = weapon({
      ...shortIr, seekerMode: 'ir-lobl', irLockRangeM: 900, maxRangeM: 2500,
    });
    const step = nextStep(state({
      locked: true, lockRequested: true, current: irLobl, candidates: [irLobl],
      target: target({ rangeM: 1500 }),
    }));
    expect(step.code).toBe('ir-range');
    expect(step.message).toContain('紅外鎖定距離不足');
  });

  it('hostiles exist but all outside radar: T would be denied, say approach first', () => {
    const step = nextStep(state({ target: null, hostileWithinRadar: false }));
    expect(step.message).toContain('雷達範圍外');
    expect(step.message).not.toContain('一鍵鎖定最近敵機');
    const friendly = nextStep(state({
      target: target({ faction: 'friendly' }), hostileWithinRadar: false,
    }));
    expect(friendly.message).toContain('雷達範圍外');
  });

  it('smartLaunchPlan blocks instead of launching into a seeker denial', () => {
    const limited = weapon({ ...shortIr, launchOffBoresightDeg: 45 });
    const plan = smartLaunchPlan(state({
      locked: true, current: limited, candidates: [limited], offBoresightDeg: 80,
    }), [target({})]);
    expect(plan.action).toBe('blocked');
    expect(plan.message).toContain('離軸角');
  });
});

describe('smartLaunchPlan 一鍵發射', () => {
  it('fires immediately when locked and suitable, keeping the current missile', () => {
    const plan = smartLaunchPlan(state({ locked: true, lockRequested: true }), [target({})]);
    expect(plan.action).toBe('launch');
    expect(plan.weaponId).toBeUndefined();
  });

  it('auto-switches the missile then fires when the current one cannot reach', () => {
    const far = target({ rangeM: 9000 });
    const plan = smartLaunchPlan(
      state({ locked: true, lockRequested: true, target: far }), [far]);
    expect(plan).toMatchObject({ action: 'launch', weaponId: 'bvr' });
  });

  it('does not launch into a cooling missile via auto-switch', () => {
    const coolingIr = weapon({ ...shortIr, cooldownSec: 1.2 });
    const plan = smartLaunchPlan(state({
      locked: true, lockRequested: true, current: ag, candidates: [coolingIr, ag],
    }), [target({})]);
    expect(plan.action).toBe('blocked');
    expect(plan.message).toContain('冷卻');
  });

  it('with nothing selected, selects the nearest hostile and requests lock', () => {
    const near = target({ id: 'near', rangeM: 2000 });
    const plan = smartLaunchPlan(state({ target: null }), [target({ id: 'far', rangeM: 8000 }), near]);
    expect(plan.action).toBe('select-and-lock');
    expect(plan.targetId).toBe('near');
    expect(plan.message).toContain('Space');
  });

  it('with a friendly selected, retargets the nearest hostile instead of firing', () => {
    const friendly = target({ id: 'escort', faction: 'friendly' });
    const hostile = target({ id: 'bandit', rangeM: 3000 });
    const plan = smartLaunchPlan(state({ target: friendly }), [friendly, hostile]);
    expect(plan).toMatchObject({ action: 'select-and-lock', targetId: 'bandit' });
  });

  it('selected hostile without lock: requests lock and says press Space next', () => {
    const plan = smartLaunchPlan(state({}), [target({})]);
    expect(plan.action).toBe('request-lock');
    expect(plan.message).toContain('Space');
  });

  it('blocked states explain the next step instead of firing', () => {
    expect(smartLaunchPlan(state({ radarPower: false }), []).action).toBe('blocked');
    const far = target({ rangeM: 30000 });
    const plan = smartLaunchPlan(state({ locked: true, target: far }), [far]);
    expect(plan.action).toBe('blocked');
    expect(plan.message).toContain('接近');
  });
});

describe('weapon cycle and mode toggle', () => {
  it('Q cycles only loaded missiles and wraps', () => {
    const empty = weapon({ id: 'empty', ammo: 0 });
    expect(cycleWeaponId([shortIr, empty, bvr], 'ir')).toBe('bvr');
    expect(cycleWeaponId([shortIr, bvr], 'bvr')).toBe('ir');
    expect(cycleWeaponId([empty], 'empty')).toBeNull();
  });

  it('mode toggles missile <-> cannon', () => {
    expect(toggleWeaponMode('missile')).toBe('cannon');
    expect(toggleWeaponMode('cannon')).toBe('missile');
  });
});
