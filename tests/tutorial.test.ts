import { describe, expect, it } from 'vitest';
import type { AircraftSnapshot } from '../src/physics/stateLayout';
import {
  COCKPIT_CONTROL_IDS, LEGACY_TUTORIAL_CHAPTER_MAP, TUTORIAL_CHAPTERS,
  TUTORIAL_TOTAL_CHECKPOINTS, TUTORIAL_TOTAL_STEPS, Tutorial, bearingTo,
  chapterCheckpointCount, chapterSteps, generateTutorialQuiz,
  migrateTutorialChapterId, migrateTutorialDoneIds, migrateTutorialProgress,
  normalizeCockpitControlId, type TutorialQuizTopic,
} from '../src/ui/tutorial';
import {
  approachSpeedMps, fuelEnduranceMin, glideHeightM, missileGameRangeM,
  msToKt, timeToCoverSec, turnLoadFactor, turnRadiusM,
} from '../src/ui/flightMath';

function quatPitchRoll(pitchDeg: number, rollDeg: number): [number, number, number, number] {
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
    thrust: 0, gAvailable: 9, elevator: 0, landed: false, landingKind: 0, landingSink: 0, overspeedRatio: 0, structuralStress: 0, structuralDamage: 0, buffet: 0, thrustFactor: 1, controlFactor: 1, ...rest,
  };
}

/** Feed the same state for `seconds` at 30 Hz; returns the last view. */
function feed(t: Tutorial, from: number, seconds: number, o: Parameters<typeof snap>[1] = {}) {
  let v = t.update(snap(from, o));
  for (let i = 1; i <= seconds * 30; i++) v = t.update(snap(from + i / 30, o));
  return v;
}

const byId = (id: string) => TUTORIAL_CHAPTERS.find((c) => c.id === id)!;
const all = { afterburner: true, touch: false };
const steps = (c: (typeof TUTORIAL_CHAPTERS)[number], o = all) => chapterSteps(c, o);
const stepById = (chapterId: string, stepId: string) =>
  steps(byId(chapterId)).filter((s) => s.id === stepId);

describe('course structure', () => {
  it('has at least ten lessons covering the full syllabus, far larger than the old five chapters', () => {
    expect(TUTORIAL_CHAPTERS.length).toBeGreaterThanOrEqual(10);
    expect(TUTORIAL_CHAPTERS.map((c) => c.id)).toEqual([
      'cockpit-tour', 'preflight-takeoff', 'climb-cruise', 'basic-maneuvers',
      'stall-recovery', 'navigation', 'radar-lock', 'weapons',
      'countermeasures', 'approach-ils', 'landing-taxi', 'mission-practice',
      'flight-math',
    ]);
    // Old course: 63 steps. New course must be a substantial expansion.
    expect(TUTORIAL_TOTAL_STEPS).toBeGreaterThan(120);
    expect(TUTORIAL_TOTAL_CHECKPOINTS).toBeGreaterThan(60);
    for (const c of TUTORIAL_CHAPTERS) {
      expect(c.steps.length, c.id).toBeGreaterThanOrEqual(8);
      expect(chapterCheckpointCount(c), c.id).toBeGreaterThan(0);
    }
  });

  it('every step has structured objective/why/procedure/success/mistakes/highlight/holdSeconds', () => {
    for (const c of TUTORIAL_CHAPTERS) {
      const seenIds = new Set<string>();
      for (const st of c.steps) {
        expect(st.title.length, st.id).toBeGreaterThan(0);
        expect(st.hint.length, st.id).toBeGreaterThan(0);
        expect(seenIds.has(st.id), `${c.id}/${st.id}`).toBe(false);
        seenIds.add(st.id);
        expect(st.objective?.length, st.id).toBeGreaterThan(0);
        expect(st.why?.length, st.id).toBeGreaterThan(0);
        expect(st.procedure?.length, st.id).toBeGreaterThan(0);
        expect(st.success?.length, st.id).toBeGreaterThan(0);
        expect(st.mistakes?.length, st.id).toBeGreaterThan(0);
        expect(st.highlightControl === null || COCKPIT_CONTROL_IDS.includes(st.highlightControl!), st.id).toBe(true);
        expect(st.holdSeconds, st.id).toBe(st.hold);
        if (st.kind === 'read' || st.kind === 'quiz') {
          expect(st.holdSeconds, st.id).toBe(0);
        } else {
          // Hands-on state checkpoints hold 2-5 s; pure button presses are instant.
          expect(st.holdSeconds === 0 || (st.holdSeconds! >= 2 && st.holdSeconds! <= 5), st.id).toBe(true);
        }
        if (st.kind === 'read') expect((st.body ?? []).length, st.id).toBeGreaterThan(0);
      }
    }
  });

  it('cockpit tour highlights and requires every required physical control', () => {
    const tour = steps(byId('cockpit-tour'));
    const highlighted = new Set(tour.map((s) => s.highlightControl).filter(Boolean));
    for (const id of COCKPIT_CONTROL_IDS) expect(highlighted.has(id), id).toBe(true);
    expect(COCKPIT_CONTROL_IDS).toHaveLength(30);
    // Aliases from the existing cockpit switches normalise to canonical ids.
    expect(normalizeCockpitControlId('WAYPOINT')).toBe('WPT');
    expect(normalizeCockpitControlId('AIRFIELD')).toBe('FIELD');
    expect(normalizeCockpitControlId('APPROACH')).toBe('APP');
    expect(normalizeCockpitControlId('AP ALT')).toBe('AP-ALT');
    expect(normalizeCockpitControlId('go_around')).toBe('GO-AROUND');
    expect(normalizeCockpitControlId('GA')).toBe('GO-AROUND');
    expect(normalizeCockpitControlId('PAGE')).toBe('MFD');
    expect(normalizeCockpitControlId('nope')).toBeNull();
  });

  it('teaches the new interaction model, audio settings and warning sounds, with no floating panels', () => {
    const text = TUTORIAL_CHAPTERS.flatMap((c) => [c.title, c.summary, ...c.steps.flatMap((s) => [
      s.title, s.hint, s.touchHint ?? '', s.gamepadHint ?? '', s.objective ?? '', s.why ?? '',
      ...(s.body ?? []), ...(s.procedure ?? []), ...(s.mistakes ?? []),
    ])]).join('\n');
    for (const needle of [
      '準星', '按 E', 'hover', '觸控', '點按', '拖曳', '鍵盤', '手把', 'Pointer Lock',
      '主音量', '引擎', '音效', '警告音量', '靜音', '暫停選單', '設定頁',
      '鎖定嗶聲', 'ILS', '決斷高度', '來襲', '失速',
      '後燃器', '方向舵', '起落架', '座艙罩', '襟翼', '煞車', 'MFD',
      '雷達範圍', '靈敏度', '接近率', '機炮',
      'Stellarine-17', 'Thornsting-5', 'Bolide-88', 'Rimefang-12', 'Emberwing-54',
      'Emberfall-9', 'Stormlance-66', 'Maelstrom-33', 'Astraea-1', 'Anvilfall-20',
      '電戰莢艙', '標定莢艙', '偵照莢艙', '副油箱', '干擾絲', '熱焰彈',
      '裝備頁', '任務', '航點', '信標', '盲降', '重飛', '暫停', 'MTOW', '下滑道', '進場速度',
    ]) {
      expect(text, needle).toContain(needle);
    }
    // No instruction may send the pilot to a floating CSS panel / SETTINGS bay.
    for (const banned of ['SETTINGS bay', '儀表板按鈕', '左下儀表板', '雷達面板', '導航面板', '設定面板（座艙']) {
      expect(text, banned).not.toContain(banned);
    }
    expect(text).toContain('沒有懸浮面板');
  });

  it('legacy chapter ids migrate to the new lessons', () => {
    expect(Object.keys(LEGACY_TUTORIAL_CHAPTER_MAP).sort()).toEqual(
      ['controls', 'knowledge', 'math', 'sensors', 'setup']);
    for (const [legacy, targets] of Object.entries(LEGACY_TUTORIAL_CHAPTER_MAP)) {
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) {
        expect(byId(target).legacyIds, `${legacy}->${target}`).toContain(legacy);
      }
      expect(migrateTutorialChapterId(legacy)).toBe(targets[0]);
    }
    expect(migrateTutorialChapterId('flight-math')).toBe('flight-math');
    expect(migrateTutorialChapterId('bogus')).toBeNull();
    const done = migrateTutorialDoneIds(['controls', 'math', 'bogus', 'radar-lock']);
    expect(done).toContain('cockpit-tour');
    expect(done).toContain('flight-math');
    expect(done).toContain('radar-lock');
    expect(done).not.toContain('bogus' as never);
    expect(migrateTutorialProgress({ chapter: 'sensors', index: 7, done: false }))
      .toEqual({ chapter: 'radar-lock', index: 0, done: false, migratedFrom: 'sensors' });
    expect(migrateTutorialProgress({ chapter: 'weapons', index: 3, done: false }))
      .toEqual({ chapter: 'weapons', index: 3, done: false });
    // Resume position: stepId survives migration for current chapters (the
    // chapter page jumps by id), legacy positions restart without one.
    expect(migrateTutorialProgress({ chapter: 'weapons', index: 3, done: false, stepId: 'fire' }))
      .toEqual({ chapter: 'weapons', index: 3, done: false, stepId: 'fire' });
    expect(migrateTutorialProgress({ chapter: 'sensors', index: 7, done: false, stepId: 'old' }))
      .toEqual({ chapter: 'radar-lock', index: 0, done: false, migratedFrom: 'sensors' });
    expect(migrateTutorialProgress(null)).toBeNull();
  });

  it('filters steps by aircraft and input device; jumpTo re-opens a named step', () => {
    const climb = (o: { afterburner: boolean; touch: boolean }) => steps(byId('climb-cruise'), o).map((x) => x.id);
    expect(climb(all)).toContain('afterburner');
    expect(climb({ afterburner: false, touch: false })).not.toContain('afterburner');
    const maneuvers = (o: { afterburner: boolean; touch: boolean }) => steps(byId('basic-maneuvers'), o).map((x) => x.id);
    expect(maneuvers(all)).toContain('rudder');
    expect(maneuvers({ afterburner: true, touch: true })).not.toContain('rudder');

    const t = new Tutorial(steps(byId('basic-maneuvers')));
    expect(t.jumpTo('coordinated-turn')).toBe(true);
    const v = t.update(snap(0));
    expect(v.title).toContain('協調轉彎');
    expect(v.objective.length).toBeGreaterThan(0);
    expect(v.holdSeconds).toBe(4);
    expect(t.jumpTo('no-such-step')).toBe(false);
  });
});

describe('cockpit tour judging', () => {
  it('requires pressing the highlighted control; wrong presses count as errors with correction', () => {
    const t = new Tutorial(stepById('cockpit-tour', 'control-wpt'));
    let v = t.update(snap(0));
    expect(v.highlightControl).toBe('WPT');
    t.noteControl('GEAR');
    v = t.update(snap(0.1));
    expect(v.done).toBe(false);
    expect(v.correction).toContain('GEAR');
    expect(v.correction).toContain('WPT');
    expect(v.stats.errors).toBe(1);
    // Alias spelling from the cockpit line also satisfies the step.
    t.note('cockpit:WAYPOINT');
    v = t.update(snap(0.2));
    expect(v.done).toBe(true);
    expect(v.debrief?.join('\n')).toContain('評級');
  });

  it('walks the whole tour: reads, every control, look and recenter', () => {
    const list = steps(byId('cockpit-tour'));
    const t = new Tutorial(list);
    let time = 0;
    let v = t.update(snap(0));
    for (const st of list) {
      if (st.kind === 'read') t.acknowledge();
      else if (st.highlightControl) t.noteControl(st.highlightControl);
      else if (st.id === 'look') t.note('look');
      else if (st.id === 'recenter') t.note('recenter');
      time += 0.5;
      v = t.update(snap(time));
    }
    expect(v.done).toBe(true);
    expect(v.stats.errors).toBe(0);
    expect(v.stats.completedSteps).toBe(list.length);
    expect(v.score).toBeGreaterThanOrEqual(90);
  });
});

describe('hold judging, stats and scoring', () => {
  it('does not pass before holdSeconds, and interruption resets with correction', () => {
    const t = new Tutorial(stepById('climb-cruise', 'level-off')); // hold 4 s
    t.update(snap(0));
    expect(feed(t, 0, 2).done).toBe(false); // level, but only 2 s
    const broken = feed(t, 2, 0.5, { roll: 40 });
    expect(broken.done).toBe(false);
    expect(broken.stats.interruptions).toBe(1);
    expect(broken.correction).toContain('穩定中斷');
    // Timer restarted: another 2 s level is still not enough.
    expect(feed(t, 2.5, 2).done).toBe(false);
    expect(feed(t, 4.5, 2.5).done).toBe(true);
  });

  it('scores errors/skips and produces a debrief at completion', () => {
    const list = [
      ...stepById('flight-math', 'math-units-quiz'),
      ...stepById('cockpit-tour', 'control-auto'),
      ...stepById('climb-cruise', 'level-off'),
    ];
    const t = new Tutorial(list, { seed: 7 });
    let v = t.update(snap(0));
    expect(v.kind).toBe('quiz');
    expect(t.answerQuiz(-999).correct).toBe(false);
    v = t.update(snap(0.1));
    const answer = v.quiz!.answer;
    expect(t.answerQuiz(answer).correct).toBe(true);
    t.noteControl('GEAR'); // wrong button for AUTO step
    t.skip(); // skip AUTO step
    v = feed(t, 1, 5);
    expect(v.done).toBe(true);
    expect(v.stats.errors).toBe(2);
    expect(v.stats.skips).toBe(1);
    expect(v.stats.quizAttempts).toBe(2);
    expect(v.stats.quizCorrect).toBe(1);
    expect(v.score).toBeLessThan(100);
    expect(['S', 'A', 'B', 'C', 'D']).toContain(v.grade);
    expect(v.debrief?.join('\n')).toContain('錯誤 2 次');
    expect(v.debrief?.join('\n')).toContain('跳步 1 步');
  });

  it('reading pages hold the autopilot and only advance on acknowledge; crash freezes progress', () => {
    const t = new Tutorial(steps(byId('cockpit-tour')));
    const v = feed(t, 0, 5);
    expect(v.index).toBe(0);
    expect(v.kind).toBe('read');
    expect(v.wantsAutopilot).toBe(true);
    t.acknowledge();
    expect(t.update(snap(6)).index).toBe(1);

    const t2 = new Tutorial(stepById('climb-cruise', 'level-off'));
    t2.update(snap(0));
    expect(feed(t2, 0, 5, { crashed: true }).done).toBe(false);
  });

  it('warns about PULL UP / low altitude outside warning drills, but not on reading pages', () => {
    const t = new Tutorial(stepById('climb-cruise', 'level-off'));
    expect(t.update(snap(1, { warnMask: 1 })).caution).toContain('PULL UP');
    expect(t.update(snap(1.1, { altitude: 300 })).caution).toContain('高度');
    const r = new Tutorial(steps(byId('cockpit-tour')));
    expect(r.update(snap(0, { warnMask: 1 })).caution).toBeNull();
    const drill = new Tutorial(stepById('stall-recovery', 'terrain'));
    expect(drill.update(snap(0, { warnMask: 1 })).caution).toBeNull();
  });
});

describe('randomised flight-math quizzes', () => {
  const topics: TutorialQuizTopic[] = [
    'units', 'closure', 'fuel', 'mtow', 'glide', 'approach',
    'turn', 'turn-radius', 'missile-range', 'missile-time', 'radar-range',
  ];

  it('answers are computed by formula from the generated parameters for many seeds/attempts', () => {
    for (const topic of topics) {
      for (const seed of [1, 2, 7, 42]) {
        for (const attempt of [0, 1, 2, 3]) {
          const q = generateTutorialQuiz(topic, seed, attempt);
          const p = q.params!;
          const expected = (() => {
            switch (topic) {
              case 'units': return p.speedKt / 1.943844;
              case 'closure': return timeToCoverSec(p.distanceKm * 1000, p.closureMps);
              case 'fuel': return fuelEnduranceMin(p.fuelKg, p.burnKgPerMin);
              case 'mtow': return p.emptyKg + p.fuelKg + p.storesKg - p.mtowKg;
              case 'glide': return glideHeightM(p.distanceM);
              case 'approach': return msToKt(approachSpeedMps(p.stallMps));
              case 'turn': return turnLoadFactor(p.bankDeg);
              case 'turn-radius': return turnRadiusM(p.speedMps, p.bankDeg);
              case 'missile-range': return missileGameRangeM(p.specKm) / 1000;
              case 'missile-time': return timeToCoverSec(p.rangeKm * 1000, p.avgSpeedMps);
              case 'radar-range': return p.rangeKm * (0.65 + p.sensitivity * 0.7) * p.factor;
            }
          })();
          expect(q.answer, `${topic}/${seed}/${attempt}`).toBeCloseTo(expected, 6);
          expect(q.workedExample?.length, topic).toBeGreaterThan(0);
          expect(q.formula?.length, topic).toBeGreaterThan(0);
          expect(q.explain.length, topic).toBeGreaterThan(0);
        }
      }
      // Parameters vary with attempt (not a memorised answer).
      const questions = new Set([0, 1, 2, 3, 4].map((a) => generateTutorialQuiz(topic, 3, a).question));
      expect(questions.size, topic).toBeGreaterThan(1);
      // Same seed+attempt is deterministic.
      expect(generateTutorialQuiz(topic, 5, 2)).toEqual(generateTutorialQuiz(topic, 5, 2));
    }
  });

  it('wrong answers show the worked calculation and regenerate fresh parameters', () => {
    const t = new Tutorial(stepById('flight-math', 'math-glide-quiz'), { seed: 11 });
    const first = t.update(snap(0));
    expect(first.calculator).toBe('glide');
    const wrong = t.answerQuiz(-1);
    expect(wrong.correct).toBe(false);
    expect(wrong.feedback).toContain('算式');
    expect(wrong.feedback).toContain('正確答案');
    const second = t.update(snap(0.1));
    expect(second.quiz!.question).not.toBe(first.quiz!.question);
    expect(t.answerQuiz(second.quiz!.answer).correct).toBe(true);
    expect(t.update(snap(0.2)).done).toBe(true);
  });

  it('math lesson pairs a worked example with a randomised quiz per topic and keeps calculators', () => {
    const math = steps(byId('flight-math'));
    const quizzes = math.filter((s) => s.quizTopic);
    expect(quizzes.map((s) => s.quizTopic).sort()).toEqual([...topics].sort());
    for (const q of quizzes) {
      expect(math.some((s) => s.id === q.id.replace('-quiz', '-example') && s.kind === 'read'), q.id).toBe(true);
    }
    for (const calc of ['units', 'fuel', 'glide', 'turn', 'missile'] as const) {
      expect(math.some((s) => s.calculator === calc), calc).toBe(true);
    }
  });
});

describe('real-state checkpoints (snapshot / flags / lock / ILS)', () => {
  it('steering needs the heading within 15 degrees of the waypoint bearing', () => {
    const t = new Tutorial(stepById('navigation', 'steer'));
    t.setWaypoint({ x: 10000, z: 0 }); // due east, aircraft heading north
    expect(feed(t, 0, 5).done).toBe(false);
    t.setWaypoint({ x: 0, z: -10000 }); // due north
    expect(feed(t, 6, 5).done).toBe(true);
    expect(bearingTo({ x: 0, z: 0 }, { x: 0, z: -5 })).toBeCloseTo(0);
    expect(bearingTo({ x: 0, z: 0 }, { x: 5, z: 0 })).toBeCloseTo(Math.PI / 2);
  });

  it('lock steps judge from live lock state and surface advice as correction', () => {
    const t = new Tutorial(stepById('radar-lock', 'lock-established'));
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
    // Hold is 3 s: 2 s is not enough.
    expect(feed(t, 3, 2).done).toBe(false);
    v = feed(t, 5, 2);
    expect(v.done).toBe(true);
  });

  it('ILS steps judge from live ILS state; autoland surfaces blockers', () => {
    const t = new Tutorial(stepById('approach-ils', 'ils-intercept'));
    t.update(snap(0));
    t.setIlsState({
      locDots: 1.8, gsDots: 0.4, locAngleDeg: 2.25, gsAngleDeg: 0.14,
      captured: false, stable: false, phase: 'intercept', decisionHeightM: 60,
      belowDecisionHeight: false, goAroundReasons: [], advice: '向左修正攔截定位道',
    });
    expect(feed(t, 0, 4).done).toBe(false);
    t.setIlsState({
      locDots: 0.2, gsDots: -0.1, locAngleDeg: 0.25, gsAngleDeg: -0.04,
      captured: true, stable: true, phase: 'stable', decisionHeightM: 60,
      belowDecisionHeight: false, goAroundReasons: [], advice: '穩定進場',
    });
    expect(feed(t, 5, 4).done).toBe(true);

    const t2 = new Tutorial(stepById('approach-ils', 'autoland-engage'));
    t2.update(snap(0));
    t2.setAutolandBlockers(['太重（失速速度 95 m/s > 80）：先拋棄外掛或耗油']);
    expect(t2.update(snap(0.1)).correction).toContain('太重');
    t2.setFlag('autoland', true);
    expect(t2.update(snap(0.2)).done).toBe(true);
  });

  it('autopilot on/off pair and go-around / touchdown checkpoints use flags, events and snapshot', () => {
    const list = steps(byId('climb-cruise')).filter((x) => x.id === 'autopilot-on' || x.id === 'autopilot-off');
    const t = new Tutorial(list);
    t.update(snap(0));
    t.setFlag('autopilot', true);
    expect(feed(t, 0, 4).title).toBe('手動接管');
    t.setFlag('autopilot', false);
    expect(feed(t, 5, 3).done).toBe(true);

    const ga = new Tutorial(stepById('approach-ils', 'go-around'));
    ga.update(snap(0));
    ga.noteControl('GO AROUND');
    expect(ga.update(snap(0.1)).done).toBe(true);

    const td = new Tutorial(stepById('landing-taxi', 'touchdown'));
    td.update(snap(0));
    expect(feed(td, 0, 2).done).toBe(false);
    expect(td.update(snap(3, { landed: true, airspeed: 60 })).done).toBe(true);
  });

  it('stall lesson ends with warning drills judged from the warning mask', () => {
    const list = steps(byId('stall-recovery'));
    expect(list.slice(-4).map((x) => x.id)).toEqual(['stall-recover', 'terrain', 'recover', 'warnings-read']);
    const t = new Tutorial(stepById('stall-recovery', 'aoa'));
    t.update(snap(0));
    expect(feed(t, 0, 3, { warnMask: 1 << 7, altitude: 2000 }).done).toBe(true);
  });
});

describe('key/prompt truthfulness (M/V/B pages, touch hints, tour alternatives)', () => {
  const ctx = (flags: string[] = []) => ({
    s: snap(0), seen: new Set(), flags: new Set(flags), waypoint: null,
    lock: null, ils: null, autolandBlockers: [], controls: new Set(),
  }) as never;
  const one = (chapter: string, id: string) => stepById(chapter, id)[0];

  it('map-on instructs NAV/V (not M, not MFD-glass tap) and passes on either flag', () => {
    const s = one('navigation', 'map-on');
    const text = [s.objective, ...(s.procedure ?? []), s.touchHint ?? ''].join(' ');
    expect(text).toContain('NAV');
    expect(text).toContain('V');
    expect(text).not.toContain('按 M');
    expect(s.touchHint).toContain('NAV');
    // V sets the nav flag, NAV sets both; either must satisfy the step.
    expect(s.test(ctx(['nav']))).toBe(true);
    expect(s.test(ctx(['map']))).toBe(true);
    expect(s.test(ctx([]))).toBe(false);
  });

  it('radar-on touch hint presses the RADAR switch; B is page-only in the copy', () => {
    const s = one('radar-lock', 'radar-on');
    expect(s.touchHint).toContain('RADAR 實體開關');
    expect((s.procedure ?? []).join(' ')).toContain('不開電源');
    expect(s.test(ctx(['radar']))).toBe(true);
  });

  it('contact step never promises tapping MFD contacts (glass has no contact tap)', () => {
    const s = one('radar-lock', 'contact');
    const text = [s.objective, ...(s.procedure ?? []), s.touchHint ?? ''].join(' ');
    expect(text).toContain('不能點選');
    expect(s.touchHint).toContain('TGT');
  });

  it('panels-off correction names only the lit indicator (toggle keys)', () => {
    const s = one('navigation', 'panels-off');
    expect(s.correction?.(ctx(['map']))).toContain('按 M 關閉');
    expect(s.correction?.(ctx(['map']))).not.toContain('按 B');
    expect(s.correction?.(ctx(['radar']))).toContain('按 B 關閉');
    expect(s.correction?.(ctx([]))).toBeNull();
    expect(s.test(ctx([]))).toBe(true);
    expect(s.test(ctx(['map']))).toBe(false);
  });

  it('cockpit tour copy says the physical press is required, keyboard is flight-only', () => {
    const tour = steps(byId('cockpit-tour'));
    const nav = tour.find((s) => s.id === 'control-nav')!;
    expect((nav.procedure ?? []).join(' ')).toContain('本步要真的按實體按鈕');
    expect((nav.mistakes ?? []).join(' ')).toContain('M 是左 MFD 莢艙頁');
    const wpn = tour.find((s) => s.id === 'control-wpn')!;
    expect(wpn.objective).not.toContain('或鍵盤');
    expect((wpn.procedure ?? []).join(' ')).toContain('本步要真的按實體按鈕');
  });
});
