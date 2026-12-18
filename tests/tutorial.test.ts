import { describe, expect, it } from 'vitest';
import type { AircraftSnapshot } from '../src/physics/stateLayout';
import { TUTORIAL_CHAPTERS, Tutorial, bearingTo, chapterSteps } from '../src/ui/tutorial';

function quatPitchRoll(pitchDeg: number, rollDeg: number): [number, number, number, number] {
  // body -> world: heading north (+90 deg about Y), then pitch about Z, then roll about X
  const h = Math.PI / 4;
  const p = (pitchDeg * Math.PI) / 360;
  const r = (rollDeg * Math.PI) / 360;
  const mul = (a: number[], b: number[]): [number, number, number, number] => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  return mul(mul([0, Math.sin(h), 0, Math.cos(h)], [0, 0, Math.sin(p), Math.cos(p)]), [Math.sin(r), 0, 0, Math.cos(r)]);
}

function snap(t: number, o: Partial<AircraftSnapshot> & { pitch?: number; roll?: number } = {}): AircraftSnapshot {
  const { pitch = 0, roll = 0, ...rest } = o;
  return {
    time: t, position: [0, 2000, 0], orientation: quatPitchRoll(pitch, roll), velocity: [0, 0, -180], angularVelocity: [0, 0, 0],
    crashed: false, airspeed: 180, altitude: 2000, mach: 0.5, alpha: 0.05, beta: 0, loadFactor: 1, throttle: 0.3,
    dynamicPressure: 0, stallWarning: false, crashKind: 0, crashTime: 0, impactTime: 99,
    warnMask: 0, warnLevel: 0, warnPrimary: -1, fuel: 3000, power: 0.3, afterburner: false, gLimiting: false,
    thrust: 0, gAvailable: 9, elevator: 0, landed: false, landingKind: 0, landingSink: 0, ...rest,
  };
}

/** Feed the same state for `seconds` at 30 Hz; returns the last view. */
function feed(t: Tutorial, from: number, seconds: number, o: Parameters<typeof snap>[1] = {}) {
  let v = t.update(snap(from, o));
  for (let i = 1; i <= seconds * 30; i++) v = t.update(snap(from + i / 30, o));
  return v;
}

const [CONTROLS, SETUP, SENSORS, MATH, KNOWLEDGE] = TUTORIAL_CHAPTERS;
const all = { afterburner: true, touch: false };
const steps = (c: (typeof TUTORIAL_CHAPTERS)[number], o = all) => chapterSteps(c, o);
/** A chapter-1 tutorial already past the overview page. */
const flying = (): Tutorial => {
  const t = new Tutorial(steps(CONTROLS));
  t.update(snap(0));
  t.acknowledge();
  return t;
};

describe('chapters', () => {
  it('has five chapters in the intended order (old ids kept for saved progress)', () => {
    expect(TUTORIAL_CHAPTERS.map((c) => c.id)).toEqual(['controls', 'setup', 'sensors', 'math', 'knowledge']);
    for (const c of TUTORIAL_CHAPTERS) expect(c.steps.length).toBeGreaterThan(5);
  });

  it('covers every device, pod, missile mode and calculation topic', () => {
    const text = TUTORIAL_CHAPTERS.flatMap((c) => [c.title, c.summary, ...c.steps.flatMap((s) => [
      s.title, s.hint, s.touchHint ?? '', s.gamepadHint ?? '', ...(s.body ?? []), ...(s.touchBody ?? []),
    ])]).join('\n');
    for (const needle of [
      '鍵盤', '滑鼠', '觸控', '手把', 'Pointer Lock', '後燃器', '方向舵', '起落架', '座艙罩',
      '襟翼', '煞車', 'MFD', '雷達範圍', '靈敏度', '鎖定品質', '接近率', '機炮',
      'Stellarine-17', 'Thornsting-5', 'Bolide-88', 'Rimefang-12', 'Emberwing-54',
      'Emberfall-9', 'Stormlance-66', 'Maelstrom-33', 'Astraea-1', 'Anvilfall-20',
      '電戰莢艙', '標定莢艙', '偵照莢艙', '副油箱', '干擾絲', '熱焰彈',
      '裝備頁', '任務', '航點', '信標', '盲降', '決斷高度', '重飛', '暫停', '重新開始',
      'KT', 'MTOW', '下滑道', '進場速度', '轉彎', '射程',
    ]) {
      expect(text, needle).toContain(needle);
    }
  });

  it('math chapter has interactive quizzes and calculators with feedback', () => {
    const quizzes = steps(MATH).filter((s) => s.quiz);
    expect(quizzes.length).toBeGreaterThanOrEqual(6);
    expect(steps(MATH).some((s) => s.calculator === 'units')).toBe(true);
    expect(steps(MATH).some((s) => s.calculator === 'glide')).toBe(true);
    const t = new Tutorial(steps(MATH).filter((s) => s.id === 'units-quiz'));
    t.update(snap(0));
    expect(t.answerQuiz(50).correct).toBe(false);
    expect(t.update(snap(0.1)).feedback).toContain('再想想');
    expect(t.answerQuiz(100).correct).toBe(true);
    expect(t.update(snap(0.2)).done).toBe(true);
  });

  it('jumpTo re-opens a named step for review', () => {
    const t = new Tutorial(steps(CONTROLS));
    expect(t.jumpTo('roll')).toBe(true);
    expect(t.update(snap(0)).title).toContain('滾轉');
    expect(t.jumpTo('no-such-step')).toBe(false);
  });

  it('filters steps by aircraft and input device', () => {
    const ids = (o: { afterburner: boolean; touch: boolean }) => steps(CONTROLS, o).map((x) => x.id);
    expect(ids(all)).toContain('afterburner');
    expect(ids(all)).toContain('rudder');
    expect(ids({ afterburner: false, touch: false })).not.toContain('afterburner');
    expect(ids({ afterburner: true, touch: true })).not.toContain('rudder');
  });

  it('every step has a title, a hint and unique ids within its chapter', () => {
    for (const c of TUTORIAL_CHAPTERS) {
      const seenIds = new Set<string>();
      for (const st of c.steps) {
        expect(st.title.length).toBeGreaterThan(0);
        expect(st.hint.length).toBeGreaterThan(0);
        expect(seenIds.has(st.id), st.id).toBe(false);
        seenIds.add(st.id);
        if (st.kind === 'read') expect((st.body ?? []).length).toBeGreaterThan(0);
      }
    }
  });
});

describe('Tutorial (chapter 1)', () => {
  it('opens on a reading page that the autopilot covers, and only advances on acknowledge', () => {
    const t = new Tutorial(steps(CONTROLS));
    const v = feed(t, 0, 5);
    expect(v.index).toBe(0);
    expect(v.kind).toBe('read');
    expect(v.wantsAutopilot).toBe(true);
    t.acknowledge();
    const next = t.update(snap(6));
    expect(next.index).toBe(1);
    expect(next.kind).toBe('action');
    expect(next.wantsAutopilot).toBe(false);
  });

  it('advances only after the condition has been held for the dwell time', () => {
    const t = flying(); // takeoff step (hold 0.5 s)
    const climbing = { airspeed: 120, velocity: [0, 5, -120] as [number, number, number] };
    expect(feed(t, 0, 0.1, climbing).index).toBe(1);
    expect(feed(t, 0.1, 0.6, climbing).index).toBe(2);
  });

  it('resets the dwell timer when the condition breaks', () => {
    const t = flying();
    const climbing = { airspeed: 120, velocity: [0, 5, -120] as [number, number, number] };
    feed(t, 0, 0.2, climbing);
    feed(t, 0.2, 0.1, { airspeed: 30, velocity: [0, 0, -30] as [number, number, number] });
    expect(feed(t, 0.3, 0.15, climbing).index).toBe(1);
  });

  it('walks through every step and reports done', () => {
    const list = steps(CONTROLS);
    const t = new Tutorial(list);
    const states: Record<string, Parameters<typeof snap>[1]> = {
      takeoff: { airspeed: 120, altitude: 80, velocity: [0, 5, -120] as [number, number, number] },
      pitch: { pitch: 15 },
      level: { pitch: 0, roll: 0 },
      roll: { roll: 60 },
      unroll: { roll: 0 },
      rudder: { beta: 0.1 },
      throttle: { throttle: 0.9 },
      afterburner: { afterburner: true, throttle: 1 },
      idle: { throttle: 0.3 },
    };
    let time = 0;
    t.update(snap(0));
    t.acknowledge();
    let v = t.update(snap(0.1));
    for (const st of list.slice(1)) {
      if (st.id === 'look') t.note('look');
      if (st.id === 'recenter') t.note('recenter');
      if (st.id === 'gear') t.note('gear');
      if (st.id === 'mfd') t.note('mfd');
      if (st.kind === 'read') t.acknowledge();
      v = feed(t, time, 2, states[st.id] ?? {});
      time += 3;
    }
    expect(v.done).toBe(true);
    expect(v.index).toBe(v.total);
  });

  it('event steps need the event to happen during the step', () => {
    const t = new Tutorial(steps(CONTROLS).filter((x) => x.id === 'look'));
    t.update(snap(0));
    expect(feed(t, 0.1, 2).index).toBe(0);
    t.note('look');
    expect(feed(t, 3, 1).done).toBe(true);
  });

  it('skip moves to the next step; a crash freezes progress', () => {
    const t = flying();
    t.skip();
    expect(t.update(snap(0.1)).index).toBe(2);
    expect(feed(t, 1, 3, { crashed: true }).index).toBe(2);
  });

  it('warns about PULL UP / low altitude outside the terrain step, but not on reading pages', () => {
    const t = flying();
    expect(t.update(snap(1, { warnMask: 1 })).caution).toContain('PULL UP');
    expect(t.update(snap(1.1, { altitude: 300 })).caution).toContain('高度');
    const r = new Tutorial(steps(CONTROLS));
    expect(r.update(snap(0, { warnMask: 1 })).caution).toBeNull();
  });
});

describe('Tutorial (chapter 2)', () => {
  it('follows panel switches, waypoint, contact and autopilot', () => {
    const t = new Tutorial(steps(SETUP));
    t.update(snap(0));
    let v = feed(t, 0, 1);
    expect(v.title).toBe('開啟地圖');
    t.setFlag('map', true);
    v = feed(t, 1, 1);
    expect(v.title).toBe('開啟導航資料');
    t.setFlag('nav', true);
    v = feed(t, 2, 1);
    expect(v.title).toBe('設定航點');
    t.note('waypoint');
    v = feed(t, 3, 0.1);
    expect(v.title).toBe('飛向航點');
  });

  it('steering needs the heading within 20 degrees of the waypoint bearing', () => {
    const list = steps(SETUP).filter((x) => x.id === 'steer');
    const t = new Tutorial(list);
    // aircraft at the origin flying north (heading 0); waypoint due east then due north
    t.setWaypoint({ x: 10000, z: 0 });
    expect(feed(t, 0, 3).done).toBe(false);
    t.setWaypoint({ x: 0, z: -10000 });
    expect(feed(t, 4, 3).done).toBe(true);
  });

  it('bearingTo uses the map convention (north = -z, east = +x)', () => {
    expect(bearingTo({ x: 0, z: 0 }, { x: 0, z: -5 })).toBeCloseTo(0);
    expect(bearingTo({ x: 0, z: 0 }, { x: 5, z: 0 })).toBeCloseTo(Math.PI / 2);
    expect(bearingTo({ x: 0, z: 0 }, { x: 0, z: 5 })).toBeCloseTo(Math.PI);
  });

  it('radar/ILS chapter judges lock and approach from real shared state', () => {
    const lockStep = steps(SENSORS).filter((x) => x.id === 'lock-established');
    const t = new Tutorial(lockStep);
    t.update(snap(0));
    t.setLockState({
      phase: 'acquiring', quality: 0.4, established: false, inRange: true, inBasket: true,
      rangeM: 6000, closureMps: 200, timeToInterceptSec: 30, advice: '鎖定建立中…',
    });
    let v = feed(t, 0, 2);
    expect(v.done).toBe(false);
    expect(v.correction).toContain('鎖定建立中');
    t.setLockState({
      phase: 'locked', quality: 0.95, established: true, inRange: true, inBasket: true,
      rangeM: 5200, closureMps: 200, timeToInterceptSec: 26, advice: '已鎖定',
    });
    v = feed(t, 3, 2);
    expect(v.done).toBe(true);

    const ilsStep = steps(SENSORS).filter((x) => x.id === 'ils-intercept');
    const t2 = new Tutorial(ilsStep);
    t2.update(snap(0));
    t2.setIlsState({
      locDots: 1.8, gsDots: 0.4, locAngleDeg: 2.25, gsAngleDeg: 0.14,
      captured: false, stable: false, phase: 'intercept', decisionHeightM: 60,
      belowDecisionHeight: false, goAroundReasons: [], advice: '向左修正攔截定位道',
    });
    expect(feed(t2, 0, 2).done).toBe(false);
    t2.setIlsState({
      locDots: 0.2, gsDots: -0.1, locAngleDeg: 0.25, gsAngleDeg: -0.04,
      captured: true, stable: true, phase: 'stable', decisionHeightM: 60,
      belowDecisionHeight: false, goAroundReasons: [], advice: '穩定進場',
    });
    expect(feed(t2, 3, 2).done).toBe(true);
  });

  it('autoland step surfaces eligibility blockers as corrections', () => {
    const t = new Tutorial(steps(SENSORS).filter((x) => x.id === 'autoland-engage'));
    t.update(snap(0));
    t.setAutolandBlockers(['太重（失速速度 95 m/s > 80）：先拋棄外掛或耗油']);
    const v = t.update(snap(0.1));
    expect(v.correction).toContain('太重');
    t.setFlag('autoland', true);
    expect(feed(t, 0.2, 1).done).toBe(true);
  });

  it('autopilot on then off completes the pair of steps', () => {
    const list = steps(SETUP).filter((x) => x.id === 'autopilot-on' || x.id === 'autopilot-off');
    const t = new Tutorial(list);
    t.update(snap(0));
    t.setFlag('autopilot', true);
    expect(feed(t, 0.1, 1).title).toBe('手動接管');
    t.setFlag('autopilot', false);
    expect(feed(t, 2, 1).done).toBe(true);
  });
});

describe('Tutorial (chapter 3)', () => {
  it('starts with reading pages and ends with the hands-on warning drills', () => {
    const list = steps(KNOWLEDGE);
    expect(list[0].kind).toBe('read');
    expect(list.slice(-3).map((x) => x.id)).toEqual(['aoa', 'terrain', 'recover']);
    const t = new Tutorial(list);
    t.update(snap(0));
    for (const st of list) if (st.kind === 'read') t.acknowledge();
    expect(t.update(snap(1)).title).toContain('迎角');
    let v = feed(t, 1, 2, { warnMask: 1 << 7, altitude: 2000 });
    v = feed(t, 4, 2, { warnMask: 1 });
    v = feed(t, 7, 2, { warnMask: 0, altitude: 2000 });
    expect(v.done).toBe(true);
  });
});
