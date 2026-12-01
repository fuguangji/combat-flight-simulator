import type { Vec3 } from '../core/math';

export type MissileGuidanceConfig =
  | { program: 'pure-pursuit' }
  | { program: 'lead-pursuit'; maxLeadTime?: number }
  | {
      program: 'proportional-navigation';
      navigationConstant?: number;      // N'，通常 3~5
      maxG?: number;                    // 最大過載（單位 g）
      useAugmented?: boolean;           // 是否使用簡易 APN
    };

export interface MissileGuidanceInput {
  position: Vec3;
  velocity: Vec3;
  targetPosition: Vec3;
  targetVelocity: Vec3;
  targetAcceleration?: Vec3;   // 可選，用於 APN
  deltaTime: number;
  gravity?: Vec3;              // 預設 [0, -9.81, 0]
}

const EPSILON = 1e-6;
const G = 9.81;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const normalize = (v: Vec3): Vec3 => {
  const mag = length(v);
  return mag > EPSILON ? scale(v, 1 / mag) : [1, 0, 0];
};
const clampLength = (v: Vec3, maxLen: number): Vec3 => {
  const mag = length(v);
  return mag > maxLen ? scale(v, maxLen / mag) : v;
};

function purePursuit(input: MissileGuidanceInput): Vec3 {
  return normalize(subtract(input.targetPosition, input.position));
}

function leadPursuit(input: MissileGuidanceInput, maxLeadTime: number): Vec3 {
  const relPos = subtract(input.targetPosition, input.position);
  const dist = length(relPos);
  const speed = Math.max(length(input.velocity), 50);
  const leadTime = Math.min(maxLeadTime, dist / speed);
  const predicted = add(relPos, scale(input.targetVelocity, leadTime));
  return normalize(predicted);
}

/**
 * True Proportional Navigation (TPN) + optional Augmented PN
 * 回傳的是「建議的加速度向量」(m/s²)，而不是方向。
 * 呼叫端再根據這個加速度去更新導彈速度。
 */
function proportionalNavigation(
  input: MissileGuidanceInput,
  N: number,
  maxG: number,
  useAugmented: boolean
): Vec3 {
  const relPos = subtract(input.targetPosition, input.position);
  const range = length(relPos);
  if (range < 5) {
    // 非常近距離改用 pure pursuit，避免數值爆炸
    return scale(purePursuit(input), maxG * G * 0.6);
  }

  const los = scale(relPos, 1 / range);                 // 單位視線向量
  const relVel = subtract(input.targetVelocity, input.velocity);
  const closingSpeed = -dot(relVel, los);              // 接近速度（正值表示靠近）

  // 視線角速度 ω = (r × v) / r²
  const omega = scale(cross(relPos, relVel), 1 / (range * range));

  // 基本 PN 加速度：a = N * Vc * (ω × los)
  let accel = scale(cross(omega, los), N * Math.max(closingSpeed, 10));

  // 簡易 APN：加上目標加速度在垂直視線方向的分量
  if (useAugmented && input.targetAcceleration) {
    const targetAccelPerp = subtract(
      input.targetAcceleration,
      scale(los, dot(input.targetAcceleration, los))
    );
    accel = add(accel, scale(targetAccelPerp, 0.5 * N));
  }

  // 重力補償（可選）
  if (input.gravity) {
    accel = subtract(accel, input.gravity);
  }

  // 限制最大過載
  return clampLength(accel, maxG * G);
}

/**
 * 回傳「期望的加速度向量」(m/s²)
 */
export function guideMissileAcceleration(
  input: MissileGuidanceInput,
  config: MissileGuidanceConfig
): Vec3 {
  switch (config.program) {
    case 'pure-pursuit':
      // 回傳方向 × 一個合理加速度，方便統一介面
      return scale(purePursuit(input), 15 * G);

    case 'lead-pursuit':
      return scale(leadPursuit(input, config.maxLeadTime ?? 2.5), 18 * G);

    case 'proportional-navigation':
    default:
      return proportionalNavigation(
        input,
        config.navigationConstant ?? 4,
        config.maxG ?? 25,
        config.useAugmented ?? true
      );
  }
}

/**
 * 便利函式：直接回傳「下一個時間步的速度方向」
 * （如果呼叫端只想更新方向而不是加速度）
 */
export function guideMissileDirection(
  input: MissileGuidanceInput,
  config: MissileGuidanceConfig
): Vec3 {
  const accel = guideMissileAcceleration(input, config);
  const newVel = add(input.velocity, scale(accel, input.deltaTime));
  return normalize(newVel);
}

/**
 * 主要入口（模擬器使用）：回傳導彈下一步「期望的飛行方向」單位向量。
 * simulation.ts 以此方向與目前方向的夾角計算轉向，因此必須是單位向量，
 * 不能直接回傳加速度（m/s²），否則 dot/acos 會失真、導彈飛錯方向。
 */
export function guideMissile(
  input: MissileGuidanceInput,
  config: MissileGuidanceConfig
): Vec3 {
  if (config.program === 'pure-pursuit') return purePursuit(input);
  if (config.program === 'lead-pursuit') return leadPursuit(input, config.maxLeadTime ?? 2.5);

  // PN：目標正在遠離（無接近速度）時改用 lead pursuit
  const relPos = subtract(input.targetPosition, input.position);
  const range = length(relPos);
  if (range <= EPSILON) return normalize(input.velocity);
  const closingSpeed = -dot(subtract(input.targetVelocity, input.velocity), scale(relPos, 1 / range));
  if (closingSpeed <= 0) return leadPursuit(input, 2.5);
  return guideMissileDirection(input, config);
}
