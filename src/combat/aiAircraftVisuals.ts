import type { AircraftSnapshot } from '../physics/stateLayout';

export interface AiTrafficVisual {
  id: string;
  aircraftKey: string;
  snapshot: AircraftSnapshot;
}

export interface AiCrashVisual extends AiTrafficVisual {
  expiresAt: number;
}

/** Freeze the last physical state and mark it for the rendering-only breakup sequence. */
export function createAiCrashVisual(
  id: string,
  aircraftKey: string,
  snapshot: AircraftSnapshot,
  expiresAt: number,
): AiCrashVisual {
  return {
    id,
    aircraftKey,
    snapshot: { ...snapshot, crashed: true },
    expiresAt,
  };
}

/** Combine live aircraft and short-lived wreck visuals without coupling rendering to radar contacts. */
export function collectAiTrafficVisuals(
  live: readonly AiTrafficVisual[],
  wrecks: readonly AiCrashVisual[],
  now: number,
): AiTrafficVisual[] {
  return [
    ...live,
    ...wrecks.filter((wreck) => wreck.expiresAt > now).map(({ id, aircraftKey, snapshot }) => ({
      id, aircraftKey, snapshot,
    })),
  ];
}
