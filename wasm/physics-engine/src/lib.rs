//! combat-flight-simulator physics core.
//!
//! Exposed to JavaScript through a tiny C ABI (no wasm-bindgen, no imports required), so the
//! only build tools needed are `rustc` + the `wasm32-unknown-unknown` target.
//!
//! Snapshot layout (`sim_snapshot`, `STATE_LEN` x f64) — mirrored in src/physics/stateLayout.ts:
//!
//! | idx   | meaning                                   |
//! |-------|-------------------------------------------|
//! | 0..2  | position x,y,z (world, m)                 |
//! | 3..6  | orientation quaternion x,y,z,w            |
//! | 7..9  | velocity (world, m/s)                     |
//! | 10..12| angular velocity (body, rad/s)            |
//! | 13    | simulated time (s)                        |
//! | 14    | crashed (0/1)                             |
//! | 15    | airspeed (m/s)                            |
//! | 16    | altitude (m)                              |
//! | 17    | mach                                      |
//! | 18    | angle of attack (rad)                     |
//! | 19    | sideslip (rad)                            |
//! | 20    | load factor (g)                           |
//! | 21    | throttle 0..1                             |
//! | 22    | dynamic pressure (Pa)                     |
//! | 23    | stall warning (0/1)                       |
//! | 24    | crash kind (0 none, 1 ground, 2 building) |
//! | 25    | predicted time to impact (s, 99 = clear)  |
//! | 26    | simulated time of the crash (s)           |
//! | 27    | warning bit mask (see warnings.rs)        |
//! | 28    | highest warning level (0..3)              |
//! | 29    | primary warning bit (-1 none)             |
//! | 30    | fuel (kg)                                 |
//! | 31    | engine power state 0..1 (spooled throttle)|
//! | 32    | afterburner lit (0/1)                     |
//! | 33    | G limiter reducing the pitch command (0/1)|
//! | 34    | thrust (N)                                |
//! | 35    | load factor currently available (g)      |
//! | 36    | elevator position -1..1                   |
//! | 37    | landed (0/1)                              |
//! | 38    | landing kind (0 none, 1 runway, 2 deck)   |
//! | 39    | sink rate at touchdown (m/s)              |
//! | 40    | overspeed ratio max(q/max_q, mach/max_mach)|
//! | 41    | structural stress 0..1                    |
//! | 42    | structural damage 0..1 (irreversible)     |
//! | 43    | buffet intensity 0..1                     |
//! | 44    | effective thrust factor                   |
//! | 45    | effective control factor                  |
//!
//! Damage channel (API v8): `sim_set_damage(thrust, control, g_limit, fuel_leak_kg_s)`
//! Store channel (API v9): `sim_set_stores(mass_delta_kg, cd0_delta, fuel_drop_kg)`
//! feeds external battle-damage multipliers into the core; `sim_reset` clears them
//! together with structural stress/damage. Model: see flight.rs / overspeed.ts.
//!
//! Scene upload (API v2): the host calls `sim_scene_alloc(4 * n)`, writes `n` instances
//! (x, z, width, height as f32) at the returned address, then `sim_scene_commit(n)`.

pub mod aircraft;
pub mod atmosphere;
pub mod collision;
pub mod flight;
pub mod math;
pub mod sites;
pub mod warnings;

use aircraft::AircraftParams;
use collision::World;
use flight::{Controls, Sim};

pub const STATE_LEN: usize = 46;
pub const API_VERSION: u32 = 9;

static mut SIM: Option<Sim> = None;
static mut OUT: [f64; STATE_LEN] = [0.0; STATE_LEN];
static mut SCENE: Vec<f32> = Vec::new();
static mut PARAMS: Vec<f64> = Vec::new();
static mut SITES: Vec<f64> = Vec::new();

/// WebAssembly is single-threaded here (one worker owns the instance), so this global is safe.
fn sim() -> &'static mut Sim {
    unsafe {
        let slot = &mut *core::ptr::addr_of_mut!(SIM);
        slot.get_or_insert_with(|| Sim::new(AircraftParams::generic_fighter()))
    }
}

pub fn write_snapshot(sim: &Sim, out: &mut [f64; STATE_LEN]) {
    let s = &sim.state;
    let d = &sim.derived;
    *out = [0.0; STATE_LEN];
    out[0] = s.position.x;
    out[1] = s.position.y;
    out[2] = s.position.z;
    out[3] = s.orientation.x;
    out[4] = s.orientation.y;
    out[5] = s.orientation.z;
    out[6] = s.orientation.w;
    out[7] = s.velocity.x;
    out[8] = s.velocity.y;
    out[9] = s.velocity.z;
    out[10] = s.angular_velocity.x;
    out[11] = s.angular_velocity.y;
    out[12] = s.angular_velocity.z;
    out[13] = s.time;
    out[14] = if s.crashed { 1.0 } else { 0.0 };
    out[15] = d.airspeed;
    out[16] = s.position.y;
    out[17] = d.mach;
    out[18] = d.alpha;
    out[19] = d.beta;
    out[20] = d.load_factor;
    out[21] = sim.controls.throttle;
    out[22] = d.dynamic_pressure;
    out[23] = if d.stall_warning { 1.0 } else { 0.0 };
    out[24] = s.crash_kind as f64;
    out[25] = d.impact_time;
    out[26] = s.crash_time;
    out[27] = d.warn_mask as f64;
    out[28] = d.warn_level as f64;
    out[29] = d.warn_primary as f64;
    out[30] = s.fuel;
    out[31] = s.power;
    out[32] = if d.afterburner { 1.0 } else { 0.0 };
    out[33] = if d.g_limiting { 1.0 } else { 0.0 };
    out[34] = d.thrust;
    out[35] = d.g_avail;
    out[36] = s.elevator;
    out[37] = if s.landed { 1.0 } else { 0.0 };
    out[38] = s.landing_kind as f64;
    out[39] = s.landing_sink;
    out[40] = d.overspeed_ratio;
    out[41] = d.structural_stress;
    out[42] = d.structural_damage;
    out[43] = d.buffet;
    out[44] = d.thrust_factor;
    out[45] = d.control_factor;
}

#[no_mangle]
pub extern "C" fn sim_api_version() -> u32 {
    API_VERSION
}

/// Select an aircraft model and reset. Returns 1 on success, 0 for an unknown id.
#[no_mangle]
pub extern "C" fn sim_init(aircraft_id: u32) -> u32 {
    match AircraftParams::by_id(aircraft_id) {
        Some(params) => {
            install(params);
            1
        }
        None => 0,
    }
}

/// Reserve room for `len` f64 aircraft parameters (layout: `aircraft::PARAM_NAMES`, then hull points)
/// and return their address. Re-read `memory.buffer` after this call.
#[no_mangle]
pub extern "C" fn sim_param_alloc(len: u32) -> *mut f64 {
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(PARAMS);
        buf.clear();
        buf.resize(len as usize, 0.0);
        buf.as_mut_ptr()
    }
}

/// Install the aircraft described by the first `len` values of the parameter buffer and reset.
/// The uploaded scene is kept. Returns 1 on success, 0 if the parameters were rejected (the
/// previous aircraft stays in place).
#[no_mangle]
pub extern "C" fn sim_aircraft_commit(len: u32) -> u32 {
    let params = unsafe {
        let buf = &*core::ptr::addr_of!(PARAMS);
        let n = (len as usize).min(buf.len());
        AircraftParams::from_slice(&buf[..n])
    };
    match params {
        Ok(p) => {
            install(p);
            1
        }
        Err(_) => 0,
    }
}

fn install(params: AircraftParams) {
    unsafe {
        let slot = &mut *core::ptr::addr_of_mut!(SIM);
        // keep the uploaded scene when the aircraft model changes
        let world = slot.take().map(|old| old.world).unwrap_or_default();
        let mut fresh = Sim::new(params);
        fresh.set_world(world);
        *slot = Some(fresh);
    }
}

/// Reserve room for runtime site data: 4 floats per runway and 9 per carrier.
#[no_mangle]
pub extern "C" fn sim_sites_alloc(floats: u32) -> *mut f64 {
    unsafe { let buf=&mut *core::ptr::addr_of_mut!(SITES); buf.clear(); buf.resize(floats as usize,0.0); buf.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn sim_sites_commit(runway_count:u32,carrier_count:u32)->u32 {
    let ok=unsafe { let buf=&*core::ptr::addr_of!(SITES); let rn=(runway_count as usize).saturating_mul(4); let cn=(carrier_count as usize).saturating_mul(9); if rn+cn>buf.len(){false}else{sites::install(&buf[..rn],&buf[rn..rn+cn])} };
    ok as u32
}

/// Reserve room for `floats` f32 values of scene data and return its address in linear memory.
/// The host must re-read `memory.buffer` after this call (the allocation may grow memory).
#[no_mangle]
pub extern "C" fn sim_scene_alloc(floats: u32) -> *mut f32 {
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(SCENE);
        buf.clear();
        buf.resize(floats as usize, 0.0);
        buf.as_mut_ptr()
    }
}

/// Build the collision world from the first `count` instances written into the scene buffer.
/// Returns how many buildings were accepted.
#[no_mangle]
pub extern "C" fn sim_scene_commit(count: u32) -> u32 {
    let world = unsafe {
        let buf = &*core::ptr::addr_of!(SCENE);
        let n = (count as usize).min(buf.len() / 4);
        World::from_instances(&buf[..n * 4])
    };
    let accepted = world.building_count() as u32;
    sim().set_world(world);
    accepted
}

#[no_mangle]
pub extern "C" fn sim_reset() {
    sim().reset();
}

/// Place an initialized aircraft at a world-space state before it begins its simulation.
#[no_mangle]
pub extern "C" fn sim_set_initial_state(
    px: f64, py: f64, pz: f64,
    vx: f64, vy: f64, vz: f64,
    qx: f64, qy: f64, qz: f64, qw: f64,
) -> u32 {
    sim().set_initial_state(
        math::Vec3::new(px, py, pz),
        math::Vec3::new(vx, vy, vz),
        math::Quat { x: qx, y: qy, z: qz, w: qw },
    ) as u32
}

/// Enable runway ground support after placing the aircraft on a runway.
#[no_mangle]
pub extern "C" fn sim_set_ground_roll(ground_level: f64) -> u32 {
    sim().set_ground_roll(ground_level) as u32
}

#[no_mangle]
pub extern "C" fn sim_set_controls(throttle: f64, pitch: f64, roll: f64, yaw: f64) {
    sim().set_controls(Controls { throttle, pitch, roll, yaw });
}

/// External battle-damage channel: thrust/control/G-limit multipliers (0..1) and a
/// fuel leak (kg/s). Combined inside the core with overspeed surge/stress effects.
#[no_mangle]
pub extern "C" fn sim_set_damage(thrust_factor: f64, control_factor: f64, g_limit_factor: f64, fuel_leak_kg_s: f64) {
    sim().set_damage(thrust_factor, control_factor, g_limit_factor, fuel_leak_kg_s);
}

/// External-store channel (API v9): signed mass/cd0 deltas plus fuel removed
/// with a jettisoned store (drop tank), applied without resetting the sim.
#[no_mangle]
pub extern "C" fn sim_set_stores(mass_delta_kg: f64, cd0_delta: f64, fuel_drop_kg: f64) {
    sim().set_stores(mass_delta_kg, cd0_delta, fuel_drop_kg);
}

#[no_mangle]
pub extern "C" fn sim_set_canopy(open: f64) {
    sim().set_canopy_open(open.is_finite() && open >= 0.5);
}

#[no_mangle]
pub extern "C" fn sim_step(dt: f64) {
    sim().step(dt);
}

/// Fill the shared output buffer and return its address inside linear memory.
#[no_mangle]
pub extern "C" fn sim_snapshot() -> *const f64 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT);
        write_snapshot(sim(), out);
        out.as_ptr()
    }
}

#[no_mangle]
pub extern "C" fn sim_snapshot_len() -> u32 {
    STATE_LEN as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_layout_is_stable() {
        let mut sim = Sim::new(AircraftParams::generic_fighter());
        sim.step(1.0 / 30.0);
        let mut out = [0.0; STATE_LEN];
        write_snapshot(&sim, &mut out);
        assert_eq!(out[1], sim.state.position.y);
        assert_eq!(out[16], sim.state.position.y);
        assert!((out[13] - 1.0 / 30.0).abs() < 1e-12);
        assert!(out[15] > 100.0);
        assert_eq!(out[24], 0.0);
        assert_eq!(out[25], flight::IMPACT_NONE);
        let q = (out[3] * out[3] + out[4] * out[4] + out[5] * out[5] + out[6] * out[6]).sqrt();
        assert!((q - 1.0).abs() < 1e-9);
        // API v8 overspeed/damage tail: calm start state, undamaged factors
        assert_eq!(STATE_LEN, 46);
        assert_eq!(API_VERSION, 9);
        assert!(out[40] > 0.0 && out[40] < 1.0, "overspeed ratio = {}", out[40]);
        assert_eq!(out[41], 0.0);
        assert_eq!(out[42], 0.0);
        assert_eq!(out[43], 0.0);
        assert_eq!(out[44], 1.0);
        assert_eq!(out[45], 1.0);
    }

    #[test]
    fn accepts_finite_world_space_initial_state_for_ai_entities() {
        let mut sim = Sim::new(AircraftParams::generic_fighter());
        let position = math::Vec3::new(1200.0, 2400.0, -800.0);
        let velocity = math::Vec3::new(25.0, 2.0, -175.0);
        let orientation = math::Quat::from_axis_angle(
            math::Vec3::new(0.0, 1.0, 0.0),
            std::f64::consts::FRAC_PI_2,
        );

        assert!(sim.set_initial_state(position, velocity, orientation));
        assert_eq!(sim.state.position, position);
        assert_eq!(sim.state.velocity, velocity);
        assert!(sim.state.orientation.is_finite());
        assert!(!sim.set_initial_state(position, velocity, math::Quat { x: 0.0, y: 0.0, z: 0.0, w: 0.0 }));
        assert_eq!(sim.state.position, position);
    }
}
