/**
 * Generic missile guidance entry points. Each catalog missile has its own program under
 * ./guidance/<missileId>.ts (see ./guidance/index.ts); the config-driven functions below remain
 * for generic / default missiles and existing callers.
 */
import type { Vec3 } from '../core/math';
import {
  G, directionFromAcceleration, leadPursuitDirection, proNavAcceleration, proNavDirection,
  purePursuitDirection, scale, type MissileGuidanceInput,
} from './guidance/common';
import { getMissileGuidance } from './guidance';

export type { MissileGuidanceInput } from './guidance/common';

export type MissileGuidanceConfig =
  | { program: 'pure-pursuit' }
  | { program: 'lead-pursuit'; maxLeadTime?: number }
  | {
      program: 'proportional-navigation';
      navigationConstant?: number; // N'，通常 3~5
      maxG?: number; // 最大過載（單位 g）
      useAugmented?: boolean; // 是否使用簡易 APN
    };

const pnParams = (config: Extract<MissileGuidanceConfig, { program: 'proportional-navigation' }>) => ({
  navigationConstant: config.navigationConstant ?? 4,
  maxG: config.maxG ?? 25,
  useAugmented: config.useAugmented ?? true,
});

/** 回傳「期望的加速度向量」(m/s²) */
export function guideMissileAcceleration(input: MissileGuidanceInput, config: MissileGuidanceConfig): Vec3 {
  switch (config.program) {
    case 'pure-pursuit':
      return scale(purePursuitDirection(input), 15 * G);
    case 'lead-pursuit':
      return scale(leadPursuitDirection(input, config.maxLeadTime ?? 2.5), 18 * G);
    case 'proportional-navigation':
    default:
      return proNavAcceleration(input, pnParams(config as Extract<MissileGuidanceConfig, { program: 'proportional-navigation' }>));
  }
}

/** 便利函式：直接回傳「下一個時間步的速度方向」 */
export function guideMissileDirection(input: MissileGuidanceInput, config: MissileGuidanceConfig): Vec3 {
  return directionFromAcceleration(input, guideMissileAcceleration(input, config));
}

/**
 * 主要入口：回傳導彈下一步「期望的飛行方向」單位向量（不是加速度）。
 * simulation.ts 以此方向與目前方向的夾角計算轉向，因此必須是單位向量。
 */
export function guideMissile(input: MissileGuidanceInput, config: MissileGuidanceConfig): Vec3 {
  if (config.program === 'pure-pursuit') return purePursuitDirection(input);
  if (config.program === 'lead-pursuit') return leadPursuitDirection(input, config.maxLeadTime ?? 2.5);
  return proNavDirection(input, pnParams(config), 2.5);
}

/** Per-missile guidance: uses the missile's own program when registered, else the config. */
export function guideMissileFor(equipmentId: string, input: MissileGuidanceInput, fallback: MissileGuidanceConfig): Vec3 {
  const program = getMissileGuidance(equipmentId);
  return program ? program(input) : guideMissile(input, fallback);
}
