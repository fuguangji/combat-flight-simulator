# FighterController API

Version: `1.0.0`

This API is available in the browser console and game scripts as `window.fighterController`. It can also be imported from `src/api/fighterController.ts`.

The API controls additional simulated aircraft using the same Rust/WASM flight model and fixed-step worker architecture as the player. External aircraft are rendered in the world and can appear in the radar readout. The API exposes flight controls and telemetry only; it does not expose weapon firing, weapon guidance, targeting, or damage controls.

## Quick start

```ts
const fighterController = window.fighterController!;

await fighterController.addNew("viper-t21", {
  id: "hi",
  pos: [0, 1000, 0],
});

fighterController.setThrottle("hi", 100);
fighterController.drive("hi", "pull", 10);

let pulseSent = false;
fighterController.onUpdate(() => {
  const info = fighterController.info("hi");
  if (info && info.speedKmh > 170 && !pulseSent) {
    fighterController.drive("hi", "pull", 10);
    pulseSent = true;
  } else if (info && info.speedKmh <= 170) {
    pulseSent = false;
  }
});
```

Do not use a synchronous `while` loop for simulation updates: it blocks rendering and worker message processing. Use `onUpdate` instead. A `drive` call schedules one finite input pulse; calling it on every update intentionally creates repeated pulses.

## Public properties

### `fighterController.playerInfo`

Returns the latest player aircraft snapshot, or `null` before the first flight snapshot.

Fields follow `AircraftSnapshot`: `time`, `position`, `orientation`, `velocity`, `angularVelocity`, `airspeed`, `altitude`, `mach`, `alpha`, `beta`, `loadFactor`, `throttle`, `fuel`, `power`, `afterburner`, `gLimiting`, `thrust`, `gAvailable`, `stallWarning`, `warnMask`, `warnLevel`, `warnPrimary`, `crashed`, `landed`, and landing/crash fields.

Additional fields:
- `speed`: total velocity magnitude, m/s.
- `speedKmh`: total velocity magnitude, km/h.

The returned object and vector fields are copies. Mutating them does not modify the simulation.

### `fighterController.gameInfo`

Returns:
- `mode`: current game mode (`loading`, `menu`, `flying`, `paused`, or `crashed`).
- `paused`: whether the game is not in `flying` mode.
- `timeSeconds` / `timeMs`: elapsed player simulation time.
- `weather`: currently `null`.
- `weatherAvailable`: currently `false`.

Weather is deliberately reported as unavailable until an actual weather simulation exists.

### `fighterController.radar`

Returns a read-only array of airborne contacts inside the configured radar detection range. Each contact includes `id`, `aircraftKey`, `source` (`scenario` or `external`), world `position`, `velocity`, `distance` (m), `distanceKm`, and `speed` (m/s).

Ground sites are excluded. External aircraft are included when they are inside the same radar range.

### `fighterController.units`

A frozen unit dictionary:
- `position`, `velocity`, `speed`: metres and metres per second.
- `speedKmh`: kilometres per hour.
- `altitude`: metres.
- `angle`: radians.
- `time`: milliseconds.
- `throttle`: percent.

### `fighterController.constants`

A frozen constants dictionary containing `PHYSICS_HZ`, `PHYSICS_DT`, `MAX_EXTERNAL_AIRCRAFT` (8), and `MAX_CONTROL_PULSE_MS` (1000).

## Methods

### `addNew(aircraftNameOrKey, options): Promise<FighterInfo>`

Creates an independently simulated aircraft.

```ts
await fighterController.addNew("viper-t21", {
  id: "wingman-1",
  pos: [0, 1200, -500],
  headingRad: 0,
  speed: 180,
});
```

- `aircraftNameOrKey`: registry key (for example `viper-t21`), compact alias (`ViperT21`), or display name.
- `options.id`: unique script-assigned ID.
- `options.pos`: world position in metres, `[x, y, z]`.
- `options.headingRad`: optional heading clockwise from north, radians; defaults to north.
- `options.speed`: optional initial speed in m/s; defaults to that aircraft's configured start speed.

The Promise resolves after the WASM worker is ready. Duplicate IDs, unknown aircraft, invalid positions, or exceeding the external-aircraft limit reject the Promise.

### `setThrottle(id, percent): boolean`

Sets persistent throttle from 0 to 100 percent. Values are clamped to this range.

### `setControls(id, input): boolean`

Sets persistent manual control axes from -1 to 1. Omitted axes retain their current values.

```ts
fighterController.setControls("hi", { pitch: 0.2, roll: -0.1, yaw: 0 });
```

### `drive(id, command, durationMs): boolean`

Schedules a single short pilot-input pulse. Supported commands:
- `pull`, `push`
- `rollLeft`, `rollRight`
- `yawLeft`, `yawRight`

Duration is simulation milliseconds, clamped to 1–1000 ms. The pulse begins at the next physics-step boundary; the worker splits the step at its end, so a 10 ms pulse is integrated for 10 ms rather than rounded to a full 30 Hz tick. Calls sent repeatedly before a step may coalesce on the same axis; use a condition latch for one-shot triggers. This is not implemented with `setTimeout`.

### `exist(id): boolean`

Checks whether an external aircraft ID is registered.

### `info(id): FighterInfo | null`

Returns the latest read-only telemetry snapshot, or `null` if no snapshot is available.

### `list(): readonly string[]`

Returns the IDs of all registered external aircraft.

### `remove(id): boolean`

Terminates the aircraft's worker and removes its world visual.

### `onUpdate(callback): () => void`

Registers a callback called once per animation frame with `dtSeconds`. Returns an unsubscribe function.

## Example: monitor the player and radar

```ts
fighterController.onUpdate(() => {
  const player = fighterController.playerInfo;
  if (!player) return;

  console.log("player", player.speedKmh, player.altitude);
  for (const contact of fighterController.radar) {
    console.log(contact.id, contact.distanceKm);
  }
});
```

## Notes

- Physics uses the same WASM flight model and world collision scene as the player.
- External aircraft have independent physics workers and are rendered through the existing traffic-aircraft visual pipeline.
- Radar contacts are read-only. Radar range and sensitivity remain controlled by the existing cockpit settings.
- The current world has no implemented weather model; `gameInfo.weather` remains `null` until one is added.
- This API does not control weapons or weapon-related systems.
