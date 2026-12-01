import type { Vec3 } from '../core/math';

/**
 * A non-engagement formation point: remain behind and slightly above a moving aircraft.
 * This deliberately avoids collision closure or weapon/intercept guidance.
 */
export function getFollowWaypoint(
  targetPosition: Vec3,
  targetVelocity: Vec3,
  fallbackHeading: number,
  trailingDistance = 700,
  altitudeOffset = 100,
): Vec3 {
  const horizontalSpeed = Math.hypot(targetVelocity[0], targetVelocity[2]);
  const forwardX = horizontalSpeed > 1 ? targetVelocity[0] / horizontalSpeed : Math.sin(fallbackHeading);
  const forwardZ = horizontalSpeed > 1 ? targetVelocity[2] / horizontalSpeed : -Math.cos(fallbackHeading);
  return [
    targetPosition[0] - forwardX * trailingDistance,
    targetPosition[1] + altitudeOffset,
    targetPosition[2] - forwardZ * trailingDistance,
  ];
}
