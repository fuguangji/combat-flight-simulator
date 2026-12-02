(() => {
  'use strict';

  const fc = window.fighterController;
  if (!fc) {
    throw new Error('[wingman-test] 找不到 window.fighterController；請先進入遊戲並等待 API 初始化。');
  }
  if (fc.gameInfo.mode !== 'flying' || !fc.playerInfo) {
    throw new Error('[wingman-test] 請先進入飛行模式，再執行 test.js。');
  }
  if (fc.exist('test-wingman')) {
    throw new Error('[wingman-test] test-wingman 已存在；請先執行 stopWingmanTest()。');
  }

  const WINGMAN_ID = 'test-wingman';
  const AIRCRAFT = 'viper-t21';
  const STATION_DISTANCE = 20;
  const CONTROL_INTERVAL_MS = 100;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const wrapAngle = (angle) => {
    while (angle > Math.PI) angle -= Math.PI * 2;
    while (angle < -Math.PI) angle += Math.PI * 2;
    return angle;
  };

  // 航向定義與 API 相同：正北為 0，順時針增加。
  const headingOf = (velocity, fallback = 0) => {
    const horizontalSpeed = Math.hypot(velocity[0], velocity[2]);
    return horizontalSpeed > 1
      ? Math.atan2(velocity[0], -velocity[2])
      : fallback;
  };

  const player = fc.playerInfo;
  const initialHeading = headingOf(player.velocity);
  // 航向右側的單位向量；初始生成點與玩家水平相距 20 m。
  const right = [Math.cos(initialHeading), 0, Math.sin(initialHeading)];
  const forward = [Math.sin(initialHeading), 0, -Math.cos(initialHeading)];
  // Keep the 20 m slant range while placing the aircraft in the forward-right field of view.
  const initialPosition = [
    player.position[0] + forward[0] * 16 + right[0] * 12,
    player.position[1],
    player.position[2] + forward[2] * 16 + right[2] * 12,
  ];

  let stopped = false;
  let lastControlAt = 0;
  let selectedRadarId = null;
  let unsubscribe = null;

  const chooseTarget = () => {
    const contacts = fc.radar.filter((contact) => contact.id !== WINGMAN_ID);

    // 先保持目前目標；只有目標離開雷達範圍才重新選擇，避免頻繁跳目標。
    if (selectedRadarId) {
      const retained = contacts.find((contact) => contact.id === selectedRadarId);
      if (retained) return retained;
    }

    const nearest = contacts.slice().sort((a, b) => a.distance - b.distance)[0] ?? null;
    selectedRadarId = nearest?.id ?? null;
    return nearest;
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (unsubscribe) unsubscribe();
    fc.remove(WINGMAN_ID);
    console.info('[wingman-test] 伴飛已停止，外部飛機已移除。');
  };

  (async () => {
    try {
      await fc.addNew(AIRCRAFT, {
        id: WINGMAN_ID,
        pos: initialPosition,
        headingRad: initialHeading,
        speed: player.speed,
      });

      if (stopped) {
        fc.remove(WINGMAN_ID);
        return;
      }

      fc.setThrottle(WINGMAN_ID, 70);
      console.info('[wingman-test] 初始快照：', fc.info(WINGMAN_ID));
      console.info('[wingman-test] 雷達回報：', fc.radar.find((contact) => contact.id === WINGMAN_ID) ?? '等待下一次雷達更新');

      unsubscribe = fc.onUpdate((dtSeconds) => {
        if (stopped || fc.gameInfo.mode !== 'flying') return;

        const now = performance.now();
        if (now - lastControlAt < CONTROL_INTERVAL_MS) return;
        lastControlAt = now;

        const wingman = fc.info(WINGMAN_ID);
        if (!wingman || wingman.crashed || wingman.landed) {
          stop();
          return;
        }

        const radarTarget = chooseTarget();
        const playerState = fc.playerInfo;
        const target = radarTarget
          ? {
              id: radarTarget.id,
              position: radarTarget.position,
              velocity: radarTarget.velocity,
              speed: radarTarget.speed,
            }
          : playerState
            ? {
                id: 'player',
                position: playerState.position,
                velocity: playerState.velocity,
                speed: playerState.speed,
              }
            : null;

        if (!target) return;

        const targetHeading = headingOf(target.velocity, initialHeading);
        const targetRight = [Math.cos(targetHeading), 0, Math.sin(targetHeading)];
        const targetForward = [Math.sin(targetHeading), 0, -Math.cos(targetHeading)];

        // 保持在領隊前右方 20 m（16 m 前向、12 m 側向），避免落在第一人稱視野正側方。
        const desiredPosition = [
          target.position[0] + targetForward[0] * 16 + targetRight[0] * 12,
          target.position[1],
          target.position[2] + targetForward[2] * 16 + targetRight[2] * 12,
        ];

        const dx = desiredPosition[0] - wingman.position[0];
        const dy = desiredPosition[1] - wingman.position[1];
        const dz = desiredPosition[2] - wingman.position[2];
        const horizontalDistance = Math.hypot(dx, dz);

        const ownHeading = headingOf(wingman.velocity, targetHeading);
        const desiredHeading = horizontalDistance > 2
          ? Math.atan2(dx, -dz)
          : targetHeading;
        const headingError = wrapAngle(desiredHeading - ownHeading);

        // 遊戲用的低幅度位置修正：不追求高速接近，避免大幅操縱。
        const roll = clamp(headingError * 0.55, -0.22, 0.22);
        const yaw = clamp(headingError * 0.08, -0.08, 0.08);
        const pitch = clamp(dy * 0.008, -0.12, 0.12);
        fc.setControls(WINGMAN_ID, { pitch, roll, yaw });

        const speedError = target.speed - wingman.speed;
        const throttle = clamp(70 + speedError * 0.10, 25, 95);
        fc.setThrottle(WINGMAN_ID, throttle);

        if (radarTarget) {
          console.debug(
            '[wingman-test] 雷達伴飛目標：',
            radarTarget.id,
            '距離：',
            Math.round(radarTarget.distance),
            'm',
          );
        }
      });

      window.stopWingmanTest = stop;
      console.info(
        '[wingman-test] 伴飛已生成：',
        WINGMAN_ID,
        '初始位置在玩家右側 20 m。停止指令：stopWingmanTest()',
      );
    } catch (error) {
      fc.remove(WINGMAN_ID);
      stopped = true;
      if (unsubscribe) unsubscribe();
      console.error('[wingman-test] 建立伴飛失敗：', error);
    }
  })();

  window.stopWingmanTest = stop;
})();
