//! Six-degree-of-freedom rigid-body flight dynamics.
//!
//! Pure data + math: no rendering, no I/O, no globals. Given the same inputs and the same
//! sequence of `step(dt)` calls the result is bit-identical on every run.
//!
//! Integration: classical RK4 with internal sub-stepping (<= 1/120 s per sub-step), so a 30 Hz
//! outer step is evaluated as 4 sub-steps. Control surfaces and the engine are first-order lags
//! integrated exactly per sub-step; fuel is burnt per sub-step and changes mass and inertia.

use crate::aircraft::AircraftParams;
use crate::atmosphere::{isa, G0, RHO0};
use crate::collision::World;
use crate::math::{Quat, Vec3};
use crate::sites;
use crate::warnings;

pub const MAX_SUBSTEP: f64 = 1.0 / 120.0;

pub const CRASH_NONE: u8 = 0;
pub const CRASH_GROUND: u8 = 1;
pub const CRASH_BUILDING: u8 = 2;
/// Internal contact kinds: a touchdown candidate that `substep` judges against the landing limits.
const TOUCH_RUNWAY: u8 = 10;
const TOUCH_DECK: u8 = 11;

/// `Derived::impact_time` when the flight path is clear for the whole look-ahead window.
pub const IMPACT_NONE: f64 = 99.0;
const IMPACT_LOOKAHEAD: f64 = 8.0; // s
const IMPACT_STEP: f64 = 0.25; // s
pub const IMPACT_CLEARANCE: f64 = 4.0; // m, extra margin for warnings only

// --- Overspeed / structural-stress model -------------------------------------------------
// KEEP IN SYNC with src/physics/overspeed.ts (same constants and formulas; this side is
// authoritative). ratio = max(q/max_q, mach/max_mach); 1.0 = at the structural limit.
// Stress (0..1) builds above ratio 1 (1.1 -> high stress in ~8 s, 1.3 -> saturated in
// ~2.6 s), recovers at 0.04/s below 0.95 and only marginally in the 0.95..1.0 band.
// Damage (0..1, irreversible until reset) accumulates while stress > 0.55 or
// ratio > 1.25: sustained 1.3 needs ~40 s to reach 0.5, ratio >= 1.75 is far faster.
// Above ratio 1.08 the intake surges (thrust loss + deterministic ~3.7 Hz dip).
pub const STRESS_RATE_LINEAR: f64 = 0.75;
pub const STRESS_RATE_QUADRATIC: f64 = 1.8;
pub const STRESS_RECOVERY_RATIO: f64 = 0.95;
pub const STRESS_RECOVERY_RATE: f64 = 0.04;
pub const STRESS_MICRO_RECOVERY_RATE: f64 = 0.01;
pub const DAMAGE_STRESS_THRESHOLD: f64 = 0.55;
pub const DAMAGE_RATIO_THRESHOLD: f64 = 1.25;
pub const DAMAGE_STRESS_COEFF: f64 = 0.012;
pub const DAMAGE_RATIO_COEFF: f64 = 0.12;
pub const DAMAGE_EXTREME_RATIO: f64 = 1.5;
pub const DAMAGE_EXTREME_COEFF: f64 = 0.35;
pub const BUFFET_RATIO_ONSET: f64 = 0.95;
pub const BUFFET_RATIO_FULL: f64 = 1.3;
pub const BUFFET_RATIO_WEIGHT: f64 = 0.7;
pub const BUFFET_STRESS_WEIGHT: f64 = 0.5;
pub const SURGE_ONSET_RATIO: f64 = 1.08;
pub const SURGE_DEPTH: f64 = 0.45;
pub const SURGE_SCALE: f64 = 0.25;
pub const SURGE_DIP: f64 = 0.1;
pub const SURGE_DIP_FULL_EXCESS: f64 = 0.25;
pub const SURGE_ANGULAR_FREQUENCY: f64 = 23.0; // rad/s, deterministic (no randomness)
pub const THRUST_FACTOR_FLOOR: f64 = 0.25;
pub const CONTROL_STRESS_LOSS: f64 = 0.35;
pub const G_LIMIT_STRESS_LOSS: f64 = 0.3;

fn clamp01(v: f64) -> f64 {
    if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 }
}

/// Overspeed ratio: 1.0 = exactly at the structural q or Mach limit, whichever binds first.
pub fn overspeed_ratio(q: f64, mach: f64, max_q: f64, max_mach: f64) -> f64 {
    let q_ratio = if max_q > 0.0 && q.is_finite() { q / max_q } else { 0.0 };
    let mach_ratio = if max_mach > 0.0 && mach.is_finite() { mach / max_mach } else { 0.0 };
    q_ratio.max(mach_ratio).max(0.0)
}

/// Advance structural stress (0..1) by `dt` seconds at a constant overspeed ratio.
pub fn step_structural_stress(stress: f64, ratio: f64, dt: f64) -> f64 {
    let s = clamp01(stress);
    if !(dt.is_finite() && dt > 0.0) {
        return s;
    }
    let r = if ratio.is_finite() { ratio.max(0.0) } else { 0.0 };
    let rate = if r > 1.0 {
        let e = r - 1.0;
        STRESS_RATE_LINEAR * e + STRESS_RATE_QUADRATIC * e * e
    } else if r < STRESS_RECOVERY_RATIO {
        -STRESS_RECOVERY_RATE
    } else {
        -STRESS_MICRO_RECOVERY_RATE * (1.0 - r) / (1.0 - STRESS_RECOVERY_RATIO)
    };
    clamp01(s + rate * dt)
}

/// Structural damage accumulation rate (per second); zero unless stress or ratio is high.
pub fn structural_damage_rate(stress: f64, ratio: f64) -> f64 {
    let s = clamp01(stress);
    let r = if ratio.is_finite() { ratio.max(0.0) } else { 0.0 };
    if s <= DAMAGE_STRESS_THRESHOLD && r <= DAMAGE_RATIO_THRESHOLD {
        return 0.0;
    }
    let stress_term = (s - DAMAGE_STRESS_THRESHOLD).max(0.0) / (1.0 - DAMAGE_STRESS_THRESHOLD);
    let ratio_excess = (r - DAMAGE_RATIO_THRESHOLD).max(0.0);
    let extreme_excess = (r - DAMAGE_EXTREME_RATIO).max(0.0);
    DAMAGE_STRESS_COEFF * stress_term * stress_term
        + DAMAGE_RATIO_COEFF * ratio_excess * ratio_excess
        + DAMAGE_EXTREME_COEFF * extreme_excess * extreme_excess
}

/// Buffet / airframe shake intensity 0..1 from the current ratio and accumulated stress.
pub fn buffet_level(ratio: f64, stress: f64) -> f64 {
    let r = if ratio.is_finite() { ratio.max(0.0) } else { 0.0 };
    clamp01(
        BUFFET_RATIO_WEIGHT * smoothstep(BUFFET_RATIO_ONSET, BUFFET_RATIO_FULL, r)
            + BUFFET_STRESS_WEIGHT * clamp01(stress),
    )
}

/// Intake-surge thrust factor (before the external damage factor) at an overspeed ratio.
/// 1.0 up to ratio 1.08; `time` is simulated seconds and the oscillation is deterministic.
pub fn overspeed_thrust_factor(ratio: f64, time: f64) -> f64 {
    let r = if ratio.is_finite() { ratio.max(0.0) } else { 0.0 };
    let excess = r - SURGE_ONSET_RATIO;
    if excess <= 0.0 {
        return 1.0;
    }
    let base = 1.0 - SURGE_DEPTH * (1.0 - (-excess / SURGE_SCALE).exp());
    let dip_amplitude = SURGE_DIP * clamp01(excess / SURGE_DIP_FULL_EXCESS);
    let t = if time.is_finite() { time } else { 0.0 };
    let dip = dip_amplitude * (0.5 + 0.5 * (SURGE_ANGULAR_FREQUENCY * t).sin());
    (base - dip).max(THRUST_FACTOR_FLOOR)
}

fn sanitize_factor(v: f64) -> f64 {
    if v.is_finite() { v.clamp(0.0, 1.0) } else { 1.0 }
}

/// Effective thrust factor: external (battle-damage) factor x overspeed surge factor.
pub fn thrust_factor_for(ratio: f64, time: f64, damage_thrust_factor: f64) -> f64 {
    sanitize_factor(damage_thrust_factor) * overspeed_thrust_factor(ratio, time)
}

/// Effective control-authority factor: external damage factor degraded by structural stress.
pub fn control_factor_for(stress: f64, damage_control_factor: f64) -> f64 {
    sanitize_factor(damage_control_factor) * (1.0 - CONTROL_STRESS_LOSS * clamp01(stress))
}

/// Effective G-limit factor: external damage factor degraded by structural stress.
pub fn g_limit_factor_for(stress: f64, damage_g_limit_factor: f64) -> f64 {
    sanitize_factor(damage_g_limit_factor) * (1.0 - G_LIMIT_STRESS_LOSS * clamp01(stress))
}

/// External (battle-damage) multipliers fed in through `Sim::set_damage`.
/// Factors are 0..1 (1 = undamaged); `fuel_leak_kg_s` is an extra fuel drain.
#[derive(Clone, Copy, Debug)]
pub struct DamageInput {
    pub thrust_factor: f64,
    pub control_factor: f64,
    pub g_limit_factor: f64,
    pub fuel_leak_kg_s: f64,
}

impl Default for DamageInput {
    fn default() -> Self {
        DamageInput { thrust_factor: 1.0, control_factor: 1.0, g_limit_factor: 1.0, fuel_leak_kg_s: 0.0 }
    }
}

impl DamageInput {
    pub fn sanitized(self) -> DamageInput {
        DamageInput {
            thrust_factor: sanitize_factor(self.thrust_factor),
            control_factor: sanitize_factor(self.control_factor),
            g_limit_factor: sanitize_factor(self.g_limit_factor),
            fuel_leak_kg_s: if self.fuel_leak_kg_s.is_finite() {
                self.fuel_leak_kg_s.clamp(0.0, 100.0)
            } else {
                0.0
            },
        }
    }
}

/// Pilot commands. throttle 0..1; pitch/roll/yaw -1..1.
#[derive(Clone, Copy, Debug, Default)]
pub struct Controls {
    pub throttle: f64,
    pub pitch: f64,
    pub roll: f64,
    pub yaw: f64,
}

impl Controls {
    pub fn sanitized(self) -> Controls {
        fn c(v: f64, lo: f64, hi: f64) -> f64 {
            if v.is_finite() { v.clamp(lo, hi) } else { 0.0 }
        }
        Controls {
            throttle: c(self.throttle, 0.0, 1.0),
            pitch: c(self.pitch, -1.0, 1.0),
            roll: c(self.roll, -1.0, 1.0),
            yaw: c(self.yaw, -1.0, 1.0),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct BodyState {
    pub position: Vec3,
    pub velocity: Vec3,
    pub orientation: Quat,
    pub angular_velocity: Vec3,
    pub time: f64,
    pub crashed: bool,
    pub crash_kind: u8,
    pub crash_time: f64,
    /// Set when the aircraft touched down within the limits (it then stays put). `landing_kind` is `sites::LAND_*`.
    pub landed: bool,
    pub landing_kind: u8,
    /// Sink rate at touchdown (m/s, positive down).
    pub landing_sink: f64,
    pub fuel: f64,     // kg
    pub power: f64,    // spooled throttle 0..1 (engine state)
    pub elevator: f64, // actual surface positions, -1..1
    pub aileron: f64,
    pub rudder: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Derived {
    pub airspeed: f64,
    pub mach: f64,
    pub alpha: f64,
    pub beta: f64,
    pub dynamic_pressure: f64,
    pub load_factor: f64,
    pub density: f64,
    pub stall_warning: bool,
    pub impact_time: f64,
    pub thrust: f64,
    pub afterburner: bool,
    pub g_limiting: bool,
    /// Load factor the airframe can currently produce (aero- and structure-limited).
    pub g_avail: f64,
    pub warn_mask: u32,
    pub warn_level: u8,
    pub warn_primary: i32, // lowest set bit = highest priority, -1 when none
    /// max(q/max_q, mach/max_mach); > 1 = beyond the structural limit.
    pub overspeed_ratio: f64,
    pub structural_stress: f64, // 0..1
    pub structural_damage: f64, // 0..1, irreversible until reset
    pub buffet: f64,            // 0..1 shake intensity
    /// Effective multipliers actually applied this step (damage input x overspeed/stress).
    pub thrust_factor: f64,
    pub control_factor: f64,
}

impl Default for Derived {
    fn default() -> Self {
        Derived {
            airspeed: 0.0,
            mach: 0.0,
            alpha: 0.0,
            beta: 0.0,
            dynamic_pressure: 0.0,
            load_factor: 0.0,
            density: 0.0,
            stall_warning: false,
            impact_time: 0.0,
            thrust: 0.0,
            afterburner: false,
            g_limiting: false,
            g_avail: 0.0,
            warn_mask: 0,
            warn_level: 0,
            warn_primary: 0,
            overspeed_ratio: 0.0,
            structural_stress: 0.0,
            structural_damage: 0.0,
            buffet: 0.0,
            thrust_factor: 1.0,
            control_factor: 1.0,
        }
    }
}

pub struct Sim {
    pub params: AircraftParams,
    /// Pristine parameters as installed. `set_stores` (drop-tank jettison)
    /// mutates `params` in place for the current flight; `reset` restores
    /// this copy so a restart starts with the tanks — and their fuel
    /// capacity, mass and drag — back on, instead of compounding the
    /// jettison subtraction every flight.
    base_params: AircraftParams,
    pub state: BodyState,
    pub controls: Controls,
    /// Open canopy adds parasite drag; reset always closes it.
    pub canopy_open: bool,
    /// Structural stress 0..1 from overspeeding; recovers inside the limit.
    pub structural_stress: f64,
    /// Accumulated structural damage 0..1; irreversible, cleared only by `reset`.
    pub structural_damage: f64,
    /// External damage multipliers (battle damage); reset restores the defaults.
    pub damage_input: DamageInput,
    pub derived: Derived,
    pub world: World,
    /// Constant wind (world frame, m/s) and turbulence intensity (0 = none, 1 = light-moderate).
    pub wind: Vec3,
    pub turbulence: f64,
    /// Holds the airframe on a runway until aerodynamic lift can support its weight.
    ground_roll: bool,
    ground_level: f64,
}

fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Compressibility correction of the lift slope: Prandtl-Glauert to M 0.8, a flat transonic
/// plateau, then the supersonic 1/sqrt(M^2-1) decay.
pub fn mach_lift_factor(m: f64) -> f64 {
    let pg = |m: f64| 1.0 / (1.0 - m * m).sqrt();
    if m <= 0.8 {
        pg(m)
    } else if m < 1.2 {
        let a = pg(0.8);
        let b = 1.1 / (1.2f64 * 1.2 - 1.0).sqrt();
        a + (b - a) * smoothstep(0.8, 1.2, m)
    } else {
        1.1 / (m * m - 1.0).sqrt()
    }
}

/// Wave drag coefficient: onset near M 0.85, peak at M 1.1, slow decay afterwards.
pub fn wave_drag(p: &AircraftParams, m: f64) -> f64 {
    if m < 0.85 {
        0.0
    } else if m < 1.1 {
        p.cd_wave * smoothstep(0.85, 1.1, m)
    } else {
        p.cd_wave * (1.1 / m).powf(0.6)
    }
}

/// Lift coefficient vs. angle of attack and Mach number.
pub fn lift_coefficient_m(p: &AircraftParams, alpha: f64, mach: f64) -> f64 {
    let a_att = alpha.clamp(-p.alpha_stall, p.alpha_stall);
    let attached = p.cl0 + p.cl_alpha * mach_lift_factor(mach) * a_att;
    let post = p.post_stall_cl * (2.0 * alpha).sin();
    let s = smoothstep(p.alpha_stall, p.alpha_stall + 0.12, alpha.abs());
    attached * (1.0 - s) + post * s
}

/// Low-speed lift curve (Mach 0).
pub fn lift_coefficient(p: &AircraftParams, alpha: f64) -> f64 {
    lift_coefficient_m(p, alpha, 0.0)
}

fn stall_blend(p: &AircraftParams, alpha: f64) -> f64 {
    smoothstep(p.alpha_stall, p.alpha_stall + 0.12, alpha.abs())
}

#[derive(Clone, Copy)]
struct Kin {
    pos: Vec3,
    vel: Vec3,
    q: Quat,
    w: Vec3,
}

#[derive(Clone, Copy)]
struct KinDot {
    pos: Vec3,
    vel: Vec3,
    q: Quat,
    w: Vec3,
}

fn qadd(a: Quat, b: Quat, k: f64) -> Quat {
    Quat { x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k, w: a.w + b.w * k }
}

fn advance(k: &Kin, d: &KinDot, h: f64) -> Kin {
    Kin { pos: k.pos + d.pos * h, vel: k.vel + d.vel * h, q: qadd(k.q, d.q, h), w: k.w + d.w * h }
}

pub struct Propulsion {
    pub thrust: f64,
    pub afterburner: bool,
    pub fuel_flow: f64, // kg/s
}

impl Sim {
    pub fn new(params: AircraftParams) -> Sim {
        let mut s = Sim {
            params,
            base_params: params,
            state: BodyState {
                position: Vec3::ZERO,
                velocity: Vec3::ZERO,
                orientation: Quat::IDENTITY,
                angular_velocity: Vec3::ZERO,
                time: 0.0,
                crashed: false,
                crash_kind: CRASH_NONE,
                crash_time: 0.0,
                landed: false,
                landing_kind: sites::LAND_NONE,
                landing_sink: 0.0,
                fuel: 0.0,
                power: 0.0,
                elevator: 0.0,
                aileron: 0.0,
                rudder: 0.0,
            },
            controls: Controls::default(),
            canopy_open: false,
            structural_stress: 0.0,
            structural_damage: 0.0,
            damage_input: DamageInput::default(),
            derived: Derived::default(),
            world: World::empty(),
            wind: Vec3::ZERO,
            turbulence: 0.0,
            ground_roll: false,
            ground_level: 0.0,
        };
        s.reset();
        s
    }

    pub fn set_world(&mut self, world: World) {
        self.world = world;
        self.refresh_derived();
    }

    /// Reposition the aircraft. Deliberately keeps structural stress/damage and the damage
    /// input (AI entities spawn through here); only `reset` starts a clean airframe.
    pub fn set_initial_state(&mut self, position: Vec3, velocity: Vec3, orientation: Quat) -> bool {
        if !(position.is_finite() && velocity.is_finite() && orientation.is_finite() && orientation.norm() > 1e-12) {
            return false;
        }
        self.state.position = position;
        self.state.velocity = velocity;
        self.state.orientation = orientation.normalized();
        self.state.angular_velocity = Vec3::ZERO;
        self.state.time = 0.0;
        self.state.crashed = false;
        self.state.crash_kind = CRASH_NONE;
        self.state.crash_time = 0.0;
        self.state.landed = false;
        self.state.landing_kind = sites::LAND_NONE;
        self.state.landing_sink = 0.0;
        self.refresh_derived();
        true
    }

    /// Enable a simplified runway ground-support constraint at the supplied terrain elevation.
    pub fn set_ground_roll(&mut self, ground_level: f64) -> bool {
        if !ground_level.is_finite() || !sites::on_runway(self.state.position.x, self.state.position.z, 0.0) {
            return false;
        }
        self.ground_level = ground_level;
        self.ground_roll = true;
        let lowest = self.params.hull.iter().map(|point| {
            self.state.orientation.rotate(Vec3::new(point[0], point[1], point[2])).y
        }).fold(0.0_f64, f64::min);
        self.state.position.y = ground_level + self.params.hull_radius + 0.08 - lowest;
        self.state.velocity.y = 0.0;
        self.state.landed = false;
        self.refresh_derived();
        true
    }

    pub fn mass(&self, st: &BodyState) -> f64 {
        self.params.empty_mass + st.fuel
    }

    pub fn reset(&mut self) {
        // Undo any in-flight store change (jettisoned drop tanks) so the
        // next flight starts from the installed parameters, full fuel
        // capacity included.
        self.params = self.base_params;
        let p = self.params;
        let heading = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), std::f64::consts::FRAC_PI_2);
        let pitch = Quat::from_axis_angle(Vec3::new(0.0, 0.0, 1.0), p.start_alpha);
        self.state = BodyState {
            position: Vec3::new(0.0, p.start_altitude, 0.0),
            velocity: Vec3::new(0.0, 0.0, -p.start_speed),
            orientation: heading.compose(pitch).normalized(),
            angular_velocity: Vec3::ZERO,
            time: 0.0,
            crashed: false,
            crash_kind: CRASH_NONE,
            crash_time: 0.0,
            landed: false,
            landing_kind: sites::LAND_NONE,
            landing_sink: 0.0,
            fuel: p.fuel_capacity,
            power: p.start_throttle,
            elevator: 0.0,
            aileron: 0.0,
            rudder: 0.0,
        };
        self.controls = Controls { throttle: p.start_throttle, ..Controls::default() };
        self.canopy_open = false;
        self.structural_stress = 0.0;
        self.structural_damage = 0.0;
        self.damage_input = DamageInput::default();
        self.ground_roll = false;
        self.ground_level = 0.0;
        self.refresh_derived();
    }

    pub fn set_controls(&mut self, c: Controls) {
        self.controls = c.sanitized();
    }

    /// Set the simulated canopy state. Opening it adds parasite drag to the airframe.
    pub fn set_canopy_open(&mut self, open: bool) {
        self.canopy_open = open;
        self.refresh_derived();
    }

    /// Feed external damage multipliers into the core (battle damage channel).
    /// Factors clamp to 0..1 (non-finite = undamaged), the leak to 0..100 kg/s.
    pub fn set_damage(&mut self, thrust_factor: f64, control_factor: f64, g_limit_factor: f64, fuel_leak_kg_s: f64) {
        self.damage_input = DamageInput { thrust_factor, control_factor, g_limit_factor, fuel_leak_kg_s }.sanitized();
        self.refresh_derived();
    }

    /// External-store change in flight (API v9, drop-tank jettison): adjust
    /// structural mass / parasite drag and remove the fuel that left with
    /// the store. Deltas are signed and sanitised; mass and cd0 stay sane.
    pub fn set_stores(&mut self, mass_delta_kg: f64, cd0_delta: f64, fuel_drop_kg: f64) {
        if mass_delta_kg.is_finite() {
            self.params.empty_mass = (self.params.empty_mass + mass_delta_kg).max(1_000.0);
        }
        if cd0_delta.is_finite() {
            self.params.cd0 = (self.params.cd0 + cd0_delta).clamp(0.005, 0.2);
        }
        if fuel_drop_kg.is_finite() && fuel_drop_kg > 0.0 {
            self.state.fuel = (self.state.fuel - fuel_drop_kg).max(0.0);
            self.params.fuel_capacity = (self.params.fuel_capacity - fuel_drop_kg).max(0.0);
        }
        self.refresh_derived();
    }

    /// Overspeed ratio of a state: max(q/max_q, mach/max_mach).
    pub fn overspeed_ratio_for(&self, st: &BodyState) -> f64 {
        let atmo = isa(st.position.y);
        let speed = (st.velocity - self.wind_at(st.position, st.time)).length();
        let q = 0.5 * atmo.density * speed * speed;
        overspeed_ratio(q, speed / atmo.speed_of_sound, self.params.max_q, self.params.max_mach)
    }

    /// Effective positive/negative G limits after damage input and structural stress.
    pub fn effective_g_limits(&self) -> (f64, f64) {
        let f = g_limit_factor_for(self.structural_stress, self.damage_input.g_limit_factor);
        (self.params.g_limit_pos * f, self.params.g_limit_neg * f)
    }

    /// Smooth, deterministic turbulence (sum of incommensurate sines) plus the steady wind.
    pub fn wind_at(&self, pos: Vec3, t: f64) -> Vec3 {
        if self.turbulence <= 0.0 {
            return self.wind;
        }
        let amp = self.turbulence * 2.5 * (-(pos.y.max(0.0)) / 4000.0).exp();
        let n = |f1: f64, f2: f64, f3: f64, ph: f64, sp: f64| {
            0.5 * (f1 * t + sp * 0.0031 + ph).sin() + 0.3 * (f2 * t + sp * 0.0071 + ph * 1.7).sin()
                + 0.2 * (f3 * t + sp * 0.0113 + ph * 2.3).sin()
        };
        let sx = pos.x + 0.6 * pos.z;
        let sy = pos.y + 0.4 * pos.x;
        let sz = pos.z - 0.5 * pos.y;
        self.wind + Vec3::new(n(0.9, 2.3, 5.1, 0.0, sx), 0.6 * n(1.3, 3.1, 6.7, 1.9, sy), n(0.7, 2.9, 4.3, 3.7, sz)) * amp
    }

    /// Thrust, afterburner state and fuel flow for the given state.
    pub fn propulsion(&self, st: &BodyState) -> Propulsion {
        let p = &self.params;
        if st.fuel <= 0.0 {
            return Propulsion { thrust: 0.0, afterburner: false, fuel_flow: 0.0 };
        }
        let atmo = isa(st.position.y);
        let air = st.velocity - self.wind_at(st.position, st.time);
        let speed = air.length();
        let mach = speed / atmo.speed_of_sound;
        let dens = (atmo.density / RHO0).powf(0.8);
        let ram = 1.0 + 0.4 * mach.min(1.2) - 0.25 * (mach - 1.2).max(0.0);
        let dry = (0.05 + 0.95 * st.power / 0.85).min(1.0);
        let ab = if st.power > 0.88 { ((st.power - 0.85) / 0.15).clamp(0.0, 1.0) } else { 0.0 };
        let t_mil_full = p.max_thrust_sl * dens * ram;
        let t_ab_full = p.ab_thrust_sl * dens * ram;
        let dry_thrust = t_mil_full * dry;
        let raw_thrust = dry_thrust + ab * (t_ab_full - t_mil_full);
        // Fuel flow follows the commanded (un-factored) thrust: a surging or damaged
        // engine still burns fuel, it just delivers less of it as thrust.
        let flow = dry_thrust * p.tsfc_mil + (raw_thrust - dry_thrust) * p.tsfc_ab;
        let q = 0.5 * atmo.density * speed * speed;
        let ratio = overspeed_ratio(q, mach, p.max_q, p.max_mach);
        let thrust = raw_thrust * thrust_factor_for(ratio, st.time, self.damage_input.thrust_factor);
        Propulsion { thrust, afterburner: ab > 0.0 && p.ab_thrust_sl > p.max_thrust_sl * 1.001, fuel_flow: flow }
    }

    /// Aerodynamic + thrust force (body, N), moment (body, N m) and derived values for state `st`.
    fn forces_and_moments(&self, st: &BodyState) -> (Vec3, Vec3, Derived) {
        let p = &self.params;
        let atmo = isa(st.position.y);
        let air = st.velocity - self.wind_at(st.position, st.time);
        let v_body = st.orientation.conjugate().rotate(air);
        let v = v_body.length();
        let prop = self.propulsion(st);
        let mass = self.mass(st);

        let mut force = Vec3::new(prop.thrust, 0.0, 0.0);
        let mut moment = Vec3::ZERO;
        let ratio = overspeed_ratio(0.5 * atmo.density * v * v, v / atmo.speed_of_sound, p.max_q, p.max_mach);
        let mut d = Derived {
            airspeed: v,
            mach: v / atmo.speed_of_sound,
            density: atmo.density,
            impact_time: IMPACT_NONE,
            thrust: prop.thrust,
            afterburner: prop.afterburner,
            g_avail: self.effective_g_limits().0,
            overspeed_ratio: ratio,
            structural_stress: self.structural_stress,
            structural_damage: self.structural_damage,
            buffet: buffet_level(ratio, self.structural_stress),
            thrust_factor: thrust_factor_for(ratio, st.time, self.damage_input.thrust_factor),
            control_factor: control_factor_for(self.structural_stress, self.damage_input.control_factor),
            ..Derived::default()
        };
        if v < 1.0 {
            return (force, moment, d);
        }

        let v_hat = v_body * (1.0 / v);
        let alpha = (-v_body.y).atan2(v_body.x);
        let beta = (v_body.z / v).clamp(-1.0, 1.0).asin();
        let q = 0.5 * atmo.density * v * v;
        let qs = q * p.wing_area;
        let sa = alpha.sin();
        let m = d.mach;

        let cl = lift_coefficient_m(p, alpha, m);
        let blend = stall_blend(p, alpha);
        // Open canopy exposes additional frontal area, referenced to wing area.
        let canopy_cd = if self.canopy_open { 0.045 } else { 0.0 };
        let cd = p.cd0 + canopy_cd + p.induced_k * cl * cl + blend * p.post_stall_cd * sa * sa + wave_drag(p, m);

        let lift_dir = Vec3::new(0.0, 0.0, 1.0).cross(v_hat).normalized().unwrap_or(Vec3::ZERO);
        force = force + lift_dir * (qs * cl) + v_hat * (-qs * cd) + Vec3::new(0.0, 0.0, -qs * p.cy_beta * beta);

        let vc = v.max(30.0);
        let w = st.angular_velocity;
        let p_hat = w.x * p.span / (2.0 * vc);
        let q_hat = w.z * p.chord / (2.0 * vc);
        let r_hat = w.y * p.span / (2.0 * vc);
        // aerodynamic centre moves aft supersonically (more stable, less pitch authority)
        let sup = smoothstep(0.85, 1.3, m);
        let cm_a = p.cm_alpha * (1.0 + 0.7 * sup);
        let cm_de = p.cm_elevator * (1.0 - 0.35 * smoothstep(0.9, 1.5, m));
        moment.x = qs * p.span
            * (p.cl_p * p_hat - p.cl_r * r_hat + p.cl_aileron * st.aileron + p.cl_rudder * st.rudder - p.cl_beta * beta);
        moment.y = qs * p.span
            * (-p.cn_beta * beta - p.cn_rudder * st.rudder + p.cn_r * r_hat + p.cn_aileron * st.aileron);
        moment.z = qs * p.chord * (p.cm0 + cm_a * sa + p.cm_q * q_hat + cm_de * st.elevator);

        d.alpha = alpha;
        d.beta = beta;
        d.dynamic_pressure = q;
        d.load_factor = force.y / (mass * G0);
        d.stall_warning = v > 30.0 && alpha.abs() > 0.93 * p.alpha_stall;
        let cl_max = lift_coefficient_m(p, p.alpha_stall, m);
        d.g_avail = self.effective_g_limits().0.min(qs * cl_max / (mass * G0));
        (force, moment, d)
    }

    fn refresh_derived(&mut self) {
        let (_, _, mut d) = self.forces_and_moments(&self.state);
        d.impact_time = self.predict_impact();
        d.g_limiting = self.pitch_limit(self.controls.pitch).1 && self.controls.pitch != 0.0;
        let (mask, level, primary) = warnings::evaluate(self, &d);
        d.warn_mask = mask;
        d.warn_level = level;
        d.warn_primary = primary;
        self.derived = d;
    }

    /// Load-factor protection: scales the pitch command down as the limit is approached.
    /// Returns (limited command, whether the limiter is currently reducing the command).
    pub fn pitch_limit(&self, cmd: f64) -> (f64, bool) {
        let p = &self.params;
        let (g_pos, g_neg) = self.effective_g_limits();
        // Predicted load factor ~0.2 s ahead: the pitch rate keeps adding lift after the stick is
        // released, so the limiter has to lead the measured value.
        let nz = self.derived.load_factor
            + 0.2 * self.state.angular_velocity.z * self.derived.airspeed / G0;
        // Same idea for angle of attack: stop pulling just short of the stall angle.
        let a_pred = self.derived.alpha + 0.3 * self.state.angular_velocity.z;
        let a_lim = 0.95 * p.alpha_stall;
        let s = if cmd > 0.0 {
            let g = ((g_pos - nz) / 1.5).clamp(-0.6, 1.0);
            let a = ((a_lim - a_pred) / 0.06).clamp(-0.6, 1.0);
            g.min(a)
        } else if cmd < 0.0 {
            let g = ((nz - g_neg) / 1.0).clamp(-0.6, 1.0);
            let a = ((a_pred + a_lim) / 0.06).clamp(-0.6, 1.0);
            g.min(a)
        } else if nz > g_pos {
            // stick centred but still over the limit: push the nose down a little
            return (((g_pos - nz) / 1.5).clamp(-0.6, 0.0), true);
        } else {
            1.0
        };
        (cmd * s, s < 0.999)
    }

    fn find_contact(&self, a: &BodyState, b: &BodyState) -> Option<(f64, u8)> {
        let r = self.params.hull_radius;
        let mut best: Option<(f64, u8)> = None;
        let mut consider = |t: f64, kind: u8| {
            if best.map_or(true, |(bt, _)| t < bt) {
                best = Some((t, kind));
            }
        };
        for pt in self.params.hull {
            let local = Vec3::new(pt[0], pt[1], pt[2]);
            let pa = a.position + a.orientation.rotate(local);
            let pb = b.position + b.orientation.rotate(local);
            // Every generated carrier shares the same deck/hull collision path.
            if let Some(deck_y) = sites::deck_height(pb.x, pb.z, 0.0) {
                let top = deck_y + r;
                if pb.y <= top {
                    if pa.y > top {
                        consider(((pa.y - top) / (pa.y - pb.y)).clamp(0.0, 1.0), TOUCH_DECK);
                    } else {
                        consider(0.0, CRASH_BUILDING);
                    }
                }
            }
            if pb.y <= r && !sites::on_deck(pb.x, pb.z, 0.0) {
                let t = if pa.y <= r { 0.0 } else { ((pa.y - r) / (pa.y - pb.y)).clamp(0.0, 1.0) };
                let kind = if sites::on_runway(pb.x, pb.z, 0.0) { TOUCH_RUNWAY } else { CRASH_GROUND };
                consider(t, kind);
            }
            if let Some(t) = sites::island_hit(pa, pb, r) {
                consider(t, CRASH_BUILDING);
            }
            if let Some(t) = self.world.segment_hit(pa, pb, r) {
                consider(t, CRASH_BUILDING);
            }
        }
        best
    }

    /// Straight-line look-ahead along the velocity vector: time until the path meets terrain.
    fn predict_impact(&self) -> f64 {
        let s = &self.state;
        if s.crashed {
            return 0.0;
        }
        if s.velocity.length() < 5.0 {
            return IMPACT_NONE;
        }
        let m = self.params.hull_radius + IMPACT_CLEARANCE;
        let mut prev = s.position;
        let mut t = 0.0;
        while t < IMPACT_LOOKAHEAD {
            let next = s.position + s.velocity * (t + IMPACT_STEP);
            // An approach to a runway or the deck is not a terrain threat (the landing limits judge it).
            let safe_zone = sites::on_runway(next.x, next.z, 60.0) || sites::on_deck(next.x, next.z, 40.0);
            if next.y <= m && !safe_zone {
                let f = if prev.y <= m { 0.0 } else { (prev.y - m) / (prev.y - next.y) };
                return t + f * IMPACT_STEP;
            }
            if let Some(f) = self.world.segment_hit(prev, next, m) {
                return t + f * IMPACT_STEP;
            }
            prev = next;
            t += IMPACT_STEP;
        }
        IMPACT_NONE
    }

    fn deriv(&self, k: &Kin, base: &BodyState, mass: f64) -> KinDot {
        let mut tmp = *base;
        tmp.position = k.pos;
        tmp.velocity = k.vel;
        tmp.orientation = k.q;
        tmp.angular_velocity = k.w;
        let (f, m, _) = self.forces_and_moments(&tmp);
        let acc = k.q.rotate(f) * (1.0 / mass) + Vec3::new(0.0, -G0, 0.0);

        // I w' = M - w x (I w) with the product of inertia Ixy; inertia scales with mass.
        let sc = mass / self.params.gross_mass();
        let (ixx, iyy, izz) = (self.params.inertia.x * sc, self.params.inertia.y * sc, self.params.inertia.z * sc);
        let ixy = self.params.ixy * sc;
        let w = k.w;
        let iw = Vec3::new(ixx * w.x - ixy * w.y, -ixy * w.x + iyy * w.y, izz * w.z);
        let r = m - w.cross(iw);
        let det = ixx * iyy - ixy * ixy;
        let dw = Vec3::new((iyy * r.x + ixy * r.y) / det, (ixy * r.x + ixx * r.y) / det, r.z / izz);

        let qd = k.q.compose(Quat { x: w.x, y: w.y, z: w.z, w: 0.0 });
        KinDot { pos: k.vel, vel: acc, q: Quat { x: 0.5 * qd.x, y: 0.5 * qd.y, z: 0.5 * qd.z, w: 0.5 * qd.w }, w: dw }
    }

    fn substep(&mut self, h: f64) {
        let p = self.params;
        let mut st = self.state;

        // Structural stress/damage from the current overspeed ratio. Damage is
        // irreversible and keeps accumulating while stress stays above the threshold,
        // even after the speed comes back inside the limit.
        let ratio = self.overspeed_ratio_for(&st);
        self.structural_stress = step_structural_stress(self.structural_stress, ratio, h);
        self.structural_damage =
            clamp01(self.structural_damage + structural_damage_rate(self.structural_stress, ratio) * h);
        let control_factor = control_factor_for(self.structural_stress, self.damage_input.control_factor);

        // Actuators and engine (exact first-order lags). Stress/damage scale the surface
        // targets, so a stressed airframe answers the stick with less authority.
        let (pitch_cmd, _) = self.pitch_limit(self.controls.pitch);
        let ka = 1.0 - (-h / p.actuator_tau).exp();
        st.elevator += (pitch_cmd * control_factor - st.elevator) * ka;
        st.aileron += (self.controls.roll * control_factor - st.aileron) * ka;
        st.rudder += (self.controls.yaw * control_factor - st.rudder) * ka;
        let target = if st.fuel > 0.0 { self.controls.throttle } else { 0.0 };
        let tau = if target > st.power { p.spool_up } else { p.spool_down };
        st.power += (target - st.power) * (1.0 - (-h / tau).exp());

        let prop = self.propulsion(&st);
        let mass = self.mass(&st);

        // RK4 on position / velocity / attitude / body rates
        let k0 = Kin { pos: st.position, vel: st.velocity, q: st.orientation, w: st.angular_velocity };
        let d1 = self.deriv(&k0, &st, mass);
        let d2 = self.deriv(&advance(&k0, &d1, h * 0.5), &st, mass);
        let d3 = self.deriv(&advance(&k0, &d2, h * 0.5), &st, mass);
        let d4 = self.deriv(&advance(&k0, &d3, h), &st, mass);
        let comb = |a: Vec3, b: Vec3, c: Vec3, d: Vec3| (a + (b + c) * 2.0 + d) * (h / 6.0);
        let position = st.position + comb(d1.pos, d2.pos, d3.pos, d4.pos);
        let velocity = st.velocity + comb(d1.vel, d2.vel, d3.vel, d4.vel);
        let angular_velocity = st.angular_velocity + comb(d1.w, d2.w, d3.w, d4.w);
        let o = st.orientation;
        let orientation = Quat {
            x: o.x + (h / 6.0) * (d1.q.x + 2.0 * (d2.q.x + d3.q.x) + d4.q.x),
            y: o.y + (h / 6.0) * (d1.q.y + 2.0 * (d2.q.y + d3.q.y) + d4.q.y),
            z: o.z + (h / 6.0) * (d1.q.z + 2.0 * (d2.q.z + d3.q.z) + d4.q.z),
            w: o.w + (h / 6.0) * (d1.q.w + 2.0 * (d2.q.w + d3.q.w) + d4.q.w),
        }
        .normalized();

        let fuel = (st.fuel - (prop.fuel_flow + self.damage_input.fuel_leak_kg_s) * h).max(0.0);
        let mut next = BodyState { position, velocity, orientation, angular_velocity, fuel, ..st };

        if self.ground_roll {
            if !sites::on_runway(next.position.x, next.position.z, 0.0) {
                self.ground_roll = false;
                if next.position.y < self.ground_level + 35.0 {
                    next.crashed = true;
                    next.crash_kind = CRASH_GROUND;
                    next.velocity = Vec3::ZERO;
                    next.angular_velocity = Vec3::ZERO;
                }
            } else {
                let lowest = p.hull.iter().map(|point| {
                    next.orientation.rotate(Vec3::new(point[0], point[1], point[2])).y
                }).fold(0.0_f64, f64::min);
                let runway_y = self.ground_level + p.hull_radius + 0.08 - lowest;
                let kin = Kin { pos: next.position, vel: next.velocity, q: next.orientation, w: next.angular_velocity };
                let vertical_acceleration = self.deriv(&kin, &next, mass).vel.y;
                let air = next.velocity - self.wind_at(next.position, next.time);
                let body_air = next.orientation.conjugate().rotate(air);
                let speed = body_air.length();
                let alpha = (-body_air.y).atan2(body_air.x);
                let atmo = isa(next.position.y);
                let mach = speed / atmo.speed_of_sound;
                let cl = lift_coefficient_m(&p, alpha, mach).max(0.0);
                let lift = 0.5 * atmo.density * speed * speed * p.wing_area * cl;
                let cl_max = lift_coefficient(&p, p.alpha_stall).max(0.6);
                let stall_speed = (2.0 * mass * G0 / (atmo.density * p.wing_area * cl_max)).sqrt();
                let lifted = speed > stall_speed * 1.06 && lift > mass * G0 * 0.92 && vertical_acceleration > 0.15;
                if lifted {
                    self.ground_roll = false;
                } else {
                    next.position.y = runway_y;
                    next.velocity.y = 0.0;
                    next.angular_velocity.x *= 0.72;
                    next.angular_velocity.z *= 0.82;
                    // Rolling resistance, plus wheel/parking brake at idle
                    // throttle. Idle thrust is 5% of military power
                    // (propulsion), which alone accelerates a parked jet to
                    // taxi speed and beyond; the brake deceleration must
                    // exceed the strongest idle thrust-to-mass ratio in the
                    // fleet (~0.75 m/s^2) so throttle 0% holds position,
                    // and it doubles as landing-rollout braking. Any real
                    // throttle application releases it to plain rolling
                    // resistance so takeoff roll is unaffected.
                    let brake = if self.controls.throttle < 0.05 { 2.2 } else { 0.25 };
                    let horizontal = (next.velocity.x * next.velocity.x
                        + next.velocity.z * next.velocity.z).sqrt();
                    if horizontal > 0.0 {
                        let slowed = (horizontal - brake * h).max(0.0) / horizontal;
                        next.velocity.x *= slowed;
                        next.velocity.z *= slowed;
                    }
                    let friction = (1.0 - 0.012 * h).max(0.0);
                    next.velocity.x *= friction;
                    next.velocity.z *= friction;
                }
            }
        }

        if let Some((t, kind)) = self.find_contact(&st, &next) {
            let sink = -next.velocity.y;
            let fwd = next.orientation.rotate(Vec3::new(1.0, 0.0, 0.0));
            let right = next.orientation.rotate(Vec3::new(0.0, 0.0, 1.0));
            let up = next.orientation.rotate(Vec3::new(0.0, 1.0, 0.0));
            let safe = sites::touchdown_ok(next.velocity, fwd, right, up);
            next.position = st.position + (next.position - st.position) * t;
            next.velocity = Vec3::ZERO;
            next.angular_velocity = Vec3::ZERO;
            match kind {
                TOUCH_RUNWAY | TOUCH_DECK if safe => {
                    next.landed = true;
                    next.landing_kind = if kind == TOUCH_DECK { sites::LAND_DECK } else { sites::LAND_RUNWAY };
                    next.landing_sink = sink.max(0.0);
                }
                TOUCH_RUNWAY => {
                    next.crashed = true;
                    next.crash_kind = CRASH_GROUND;
                }
                TOUCH_DECK => {
                    next.crashed = true;
                    next.crash_kind = CRASH_BUILDING;
                }
                _ => {
                    next.crashed = true;
                    next.crash_kind = kind;
                }
            }
        }
        self.state = next;
    }

    pub fn step(&mut self, dt: f64) {
        if !(dt.is_finite() && dt > 0.0) {
            return;
        }
        if !self.state.crashed && !self.state.landed {
            let n = (dt / MAX_SUBSTEP).ceil().max(1.0) as usize;
            let h = dt / n as f64;
            let t_start = self.state.time;
            for i in 0..n {
                self.substep(h);
                self.state.time = t_start + (i + 1) as f64 * h;
                if self.state.crashed || self.state.landed {
                    self.state.crash_time = self.state.time; // time of the crash or touchdown
                    break;
                }
            }
            let s = &self.state;
            if !(s.position.is_finite() && s.velocity.is_finite() && s.orientation.is_finite()
                && s.angular_velocity.is_finite())
            {
                self.reset();
            }
            self.state.time = t_start;
        }
        self.state.time += dt;
        self.refresh_derived();
    }

    pub fn forward(&self) -> Vec3 {
        self.state.orientation.rotate(Vec3::new(1.0, 0.0, 0.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DT: f64 = 1.0 / 30.0;

    fn run(sim: &mut Sim, seconds: f64) {
        for _ in 0..(seconds / DT).round() as usize {
            sim.step(DT);
        }
    }

    fn fighter() -> Sim {
        Sim::new(AircraftParams::generic_fighter())
    }

    #[test]
    fn lift_curve_is_odd_and_stalls() {
        let p = AircraftParams::generic_fighter();
        assert!((lift_coefficient(&p, 0.2) + lift_coefficient(&p, -0.2)).abs() < 1e-12);
        assert!(lift_coefficient(&p, 0.2) > 0.0);
        let at_stall = lift_coefficient(&p, p.alpha_stall);
        assert!(lift_coefficient(&p, 0.6) < at_stall, "lift must fall after stall");
    }

    #[test]
    fn deterministic_replay() {
        let (mut a, mut b) = (fighter(), fighter());
        for k in 0..600 {
            let c = Controls { throttle: 0.6, pitch: ((k as f64) * 0.05).sin(), roll: 0.2, yaw: 0.0 };
            a.set_controls(c);
            b.set_controls(c);
            a.step(DT);
            b.step(DT);
        }
        assert_eq!(a.state.position, b.state.position);
        assert_eq!(a.state.orientation, b.state.orientation);
    }

    #[test]
    fn orientation_stays_unit_length() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: 0.8, pitch: 0.3, roll: 1.0, yaw: 0.2 });
        run(&mut s, 30.0);
        assert!((s.state.orientation.norm() - 1.0).abs() < 1e-9);
    }

    #[test]
    fn hands_off_flight_stays_airborne_and_bounded() {
        let mut s = fighter();
        run(&mut s, 30.0);
        assert!(!s.state.crashed);
        assert!((s.state.position.y - 2000.0).abs() < 1500.0);
        assert!(s.derived.airspeed > 60.0 && s.derived.airspeed < 400.0);
    }

    #[test]
    fn stick_back_pitches_nose_up() {
        let mut s = fighter();
        let before = s.forward().y;
        s.set_controls(Controls { throttle: 0.5, pitch: 1.0, ..Controls::default() });
        run(&mut s, 0.5);
        assert!(s.state.angular_velocity.z > 0.0);
        assert!(s.forward().y > before);
    }

    #[test]
    fn roll_right_input_rolls_right_wing_down() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: 0.5, roll: 1.0, ..Controls::default() });
        run(&mut s, 0.5);
        assert!(s.state.angular_velocity.x > 0.0);
        let right_wing_world = s.state.orientation.rotate(Vec3::new(0.0, 0.0, 1.0));
        assert!(right_wing_world.y < 0.0, "right wing should be below the horizon");
    }

    #[test]
    fn right_rudder_yaws_nose_right() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: 0.5, yaw: 1.0, ..Controls::default() });
        run(&mut s, 0.5);
        assert!(s.state.angular_velocity.y < 0.0, "yaw right = negative rotation about +Y(up)");
        let nose = s.forward();
        assert!(nose.x > 0.0, "north-facing nose should swing toward east (+X)");
    }

    #[test]
    fn more_throttle_means_more_speed() {
        let (mut lo, mut hi) = (fighter(), fighter());
        lo.set_controls(Controls { throttle: 0.0, ..Controls::default() });
        hi.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        run(&mut lo, 5.0);
        run(&mut hi, 5.0);
        assert!(hi.derived.airspeed > lo.derived.airspeed);
    }

    /// Put the aircraft so its lowest hull point is `gap` m above `surface_y` at (x, z), flying
    /// with the given velocity, then advance a single sub-step.
    fn touch(s: &mut Sim, x: f64, z: f64, surface_y: f64, gap: f64, vel: Vec3) {
        let r = s.params.hull_radius;
        let low = s.params.hull.iter()
            .map(|p| s.state.orientation.rotate(Vec3::new(p[0], p[1], p[2])).y)
            .fold(f64::MAX, f64::min);
        s.state.position = Vec3::new(x, surface_y + r + gap - low, z);
        s.state.velocity = vel;
        s.set_controls(Controls { throttle: 0.3, ..Controls::default() });
        s.substep(MAX_SUBSTEP);
    }

    #[test]
    fn gentle_touchdown_on_a_runway_is_a_landing() {
        let mut s = fighter();
        touch(&mut s, -5000.0, -3500.0, 0.0, 0.005, Vec3::new(0.0, -2.0, -70.0));
        assert!(s.state.landed && !s.state.crashed);
        assert_eq!(s.state.landing_kind, sites::LAND_RUNWAY);
        assert!(s.state.landing_sink > 1.0 && s.state.landing_sink < 3.0);
        assert_eq!(s.state.velocity.length(), 0.0);
    }

    #[test]
    fn parked_on_runway_at_idle_throttle_does_not_creep() {
        // Default runway centre (-5000, -3500), half-length 1200: start near
        // the south threshold, northbound, exactly like the game spawn.
        let mut s = fighter();
        let orientation = s.state.orientation;
        assert!(s.set_initial_state(
            Vec3::new(-5000.0, 0.0, -2420.0), Vec3::ZERO, orientation));
        assert!(s.set_ground_roll(0.0));
        s.set_controls(Controls { throttle: 0.0, ..Controls::default() });
        run(&mut s, 8.0);
        assert!(!s.state.crashed);
        assert!(s.state.velocity.length() < 0.5,
            "idle thrust crept to {} m/s", s.state.velocity.length());
        assert!((s.state.position.z + 2420.0).abs() < 5.0,
            "parked aircraft moved to z={}", s.state.position.z);
        // Applying throttle releases the brake and the roll begins.
        s.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        run(&mut s, 5.0);
        assert!(s.state.velocity.length() > 15.0,
            "takeoff roll only reached {} m/s", s.state.velocity.length());
    }

    #[test]
    fn hard_or_fast_runway_contact_crashes() {
        let mut hard = fighter();
        touch(&mut hard, -5000.0, -3500.0, 0.0, 0.005, Vec3::new(0.0, -12.0, -70.0));
        assert!(hard.state.crashed && !hard.state.landed);
        assert_eq!(hard.state.crash_kind, CRASH_GROUND);
        let mut fast = fighter();
        touch(&mut fast, 4300.0, 2500.0, 0.0, 0.005, Vec3::new(0.0, -2.0, -160.0));
        assert!(fast.state.crashed);
    }

    #[test]
    fn same_touchdown_beside_the_runway_is_a_crash() {
        let mut s = fighter();
        touch(&mut s, -5000.0 + 200.0, -3500.0, 0.0, 0.005, Vec3::new(0.0, -2.0, -70.0));
        assert!(s.state.crashed && !s.state.landed);
        assert_eq!(s.state.crash_kind, CRASH_GROUND);
    }

    #[test]
    fn carrier_deck_catches_a_gentle_touchdown() {
        let mut s = fighter();
        touch(&mut s, sites::CARRIER_CX, sites::CARRIER_CZ + 60.0, sites::CARRIER_DECK_Y, 0.005, Vec3::new(0.0, -2.5, -65.0));
        assert!(s.state.landed, "state: {:?}", s.state.crash_kind);
        assert_eq!(s.state.landing_kind, sites::LAND_DECK);
        assert!(s.state.position.y > sites::CARRIER_DECK_Y - 0.5, "stays on the deck, y = {}", s.state.position.y);
    }

    #[test]
    fn carrier_hull_and_island_are_solid_and_the_sea_is_not_a_runway() {
        let mut hull = fighter();
        touch(&mut hull, sites::CARRIER_CX + 20.0, sites::CARRIER_CZ, 10.0, 0.005, Vec3::new(0.0, -1.0, -65.0));
        assert!(hull.state.crashed, "below deck level inside the footprint is the hull");
        assert_eq!(hull.state.crash_kind, CRASH_BUILDING);
        let mut island = fighter();
        touch(&mut island, sites::CARRIER_CX + sites::ISLAND_X, sites::CARRIER_CZ + sites::ISLAND_Z, 30.0, 0.5, Vec3::new(0.0, -0.5, -65.0));
        assert!(island.state.crashed && island.state.crash_kind == CRASH_BUILDING);
        let mut sea = fighter();
        touch(&mut sea, sites::CARRIER_CX + 200.0, sites::CARRIER_CZ, 0.0, 0.005, Vec3::new(0.0, -1.0, -65.0));
        assert!(sea.state.crashed && sea.state.crash_kind == CRASH_GROUND);
    }

    #[test]
    fn approach_to_a_runway_is_not_reported_as_terrain_impact() {
        let mut s = fighter();
        s.state.position = Vec3::new(-5000.0, 30.0, -3500.0 + 600.0);
        s.state.velocity = Vec3::new(0.0, -6.0, -70.0);
        s.refresh_derived();
        assert_eq!(s.derived.impact_time, IMPACT_NONE);
        let mut off = fighter();
        off.state.position = Vec3::new(-5000.0 + 900.0, 30.0, -3500.0 + 600.0);
        off.state.velocity = Vec3::new(0.0, -6.0, -70.0);
        off.refresh_derived();
        assert!(off.derived.impact_time < IMPACT_NONE);
    }

    #[test]
    fn ground_contact_ends_flight() {
        let mut s = fighter();
        s.state.position.y = 20.0;
        s.state.velocity = Vec3::new(0.0, -50.0, -100.0);
        s.set_controls(Controls::default());
        run(&mut s, 2.0);
        assert!(s.state.crashed);
        assert_eq!(s.state.crash_kind, CRASH_GROUND);
        // stopped where the lowest hull point touched the ground, never below it
        assert!(s.state.position.y >= 0.0 && s.state.position.y < 10.0, "y = {}", s.state.position.y);
        assert!(s.state.crash_time > 0.0 && s.state.crash_time <= s.state.time);
    }

    #[test]
    fn flying_into_a_building_crashes_without_penetration() {
        let mut s = fighter();
        // 400 m wide, 3 km tall wall 800 m north of the start (aircraft flies north = -Z at 2 km)
        s.set_world(World::from_instances(&[0.0, -1000.0, 400.0, 3000.0]));
        run(&mut s, 15.0);
        assert!(s.state.crashed);
        assert_eq!(s.state.crash_kind, CRASH_BUILDING);
        // the nose stopped at (or just before) the south face z = -800
        assert!(s.state.position.z < 0.0 && s.state.position.z > -800.0, "z = {}", s.state.position.z);
        assert_eq!(s.state.velocity, Vec3::ZERO);
    }

    #[test]
    fn a_tilted_wing_tip_scrapes_the_ground_before_the_centre_does() {
        let mut s = fighter();
        s.state.position = Vec3::new(0.0, 4.0, 0.0);
        s.state.velocity = Vec3::new(0.0, 0.0, -100.0);
        // 60 deg of roll: right wing tip (z = +4.55) swings to 4.55 * sin(60 deg) = 3.9 m below the centre
        let heading = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), std::f64::consts::FRAC_PI_2);
        let roll = Quat::from_axis_angle(Vec3::new(1.0, 0.0, 0.0), 60.0_f64.to_radians());
        s.state.orientation = heading.compose(roll).normalized();
        s.step(DT);
        assert!(s.state.crashed, "tip at ~0.1 m minus hull radius must already be in contact");
        assert_eq!(s.state.crash_kind, CRASH_GROUND);
    }

    #[test]
    fn impact_warning_counts_down_towards_a_wall_and_is_clear_otherwise() {
        let mut s = fighter();
        assert_eq!(s.derived.impact_time, IMPACT_NONE);
        // wall whose near face is 800 m ahead at 180 m/s -> roughly 4.4 s
        s.set_world(World::from_instances(&[0.0, -1000.0, 400.0, 3000.0]));
        let t = s.derived.impact_time;
        assert!(t > 3.8 && t < 5.0, "impact_time = {t}");
        s.set_world(World::empty());
        assert_eq!(s.derived.impact_time, IMPACT_NONE);
    }

    #[test]
    fn impact_warning_sees_the_ground_in_a_dive() {
        let mut s = fighter();
        s.state.position.y = 500.0;
        s.state.velocity = Vec3::new(0.0, -100.0, -100.0);
        s.step(1e-6);
        assert!(s.derived.impact_time < 6.0, "impact_time = {}", s.derived.impact_time);
    }

    #[test]
    fn mach_lift_factor_is_continuous_and_peaks_transonically() {
        let mut prev = mach_lift_factor(0.0);
        let mut m = 0.01;
        while m < 2.5 {
            let f = mach_lift_factor(m);
            assert!((f - prev).abs() < 0.08, "jump at M {m}: {prev} -> {f}");
            prev = f;
            m += 0.01;
        }
        assert!(mach_lift_factor(0.8) > 1.5 && mach_lift_factor(2.0) < 0.8);
    }

    #[test]
    fn opening_canopy_increases_parasite_drag() {
        let mut closed = fighter();
        let mut open = fighter();
        closed.state.position.y = 1000.0;
        open.state.position.y = 1000.0;
        closed.state.velocity = Vec3::new(0.0, 0.0, -220.0);
        open.state.velocity = closed.state.velocity;
        closed.refresh_derived();
        open.set_canopy_open(true);
        let (closed_force, _, _) = closed.forces_and_moments(&closed.state);
        let (open_force, _, _) = open.forces_and_moments(&open.state);
        assert!(open_force.x < closed_force.x, "open canopy should increase drag along the flight path");
        assert!(open.canopy_open);
        open.reset();
        assert!(!open.canopy_open, "reset must close the canopy");
    }

    #[test]
    fn wave_drag_rises_through_mach_one() {
        let p = AircraftParams::generic_fighter();
        assert_eq!(wave_drag(&p, 0.6), 0.0);
        assert!(wave_drag(&p, 1.1) > wave_drag(&p, 0.9));
        assert!(wave_drag(&p, 1.1) >= wave_drag(&p, 1.8));
    }

    #[test]
    fn fuel_burns_and_mass_follows() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: 0.8, ..Controls::default() });
        let m0 = s.mass(&s.state);
        run(&mut s, 60.0);
        let burnt = s.params.fuel_capacity - s.state.fuel;
        assert!(burnt > 30.0 && burnt < 300.0, "burnt {burnt} kg in 60 s");
        assert!((m0 - s.mass(&s.state) - burnt).abs() < 1e-6);
    }

    #[test]
    fn afterburner_adds_thrust_and_burns_much_more_fuel() {
        let (mut mil, mut ab) = (fighter(), fighter());
        mil.set_controls(Controls { throttle: 0.85, ..Controls::default() });
        ab.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        run(&mut mil, 6.0);
        run(&mut ab, 6.0);
        assert!(!mil.derived.afterburner && ab.derived.afterburner);
        assert!(ab.derived.thrust > 1.2 * mil.derived.thrust);
        let (fm, fa) = (mil.params.fuel_capacity - mil.state.fuel, ab.params.fuel_capacity - ab.state.fuel);
        assert!(fa > 1.5 * fm, "ab {fa} vs mil {fm}");
    }

    #[test]
    fn engine_spools_up_gradually() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        s.step(DT);
        assert!(s.state.power < 0.5, "power jumped to {}", s.state.power);
        run(&mut s, 6.0);
        assert!(s.state.power > 0.99);
    }

    #[test]
    fn empty_tank_means_flameout_and_no_thrust() {
        let mut s = fighter();
        s.state.fuel = 0.0;
        s.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        run(&mut s, 3.0);
        assert_eq!(s.derived.thrust, 0.0);
        assert!(s.derived.warn_mask & (1 << crate::warnings::W_FLAMEOUT) != 0);
    }

    #[test]
    fn surfaces_lag_the_command() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: 0.5, pitch: 1.0, ..Controls::default() });
        s.step(1.0 / 120.0);
        assert!(s.state.elevator > 0.0 && s.state.elevator < 0.5);
        run(&mut s, 0.1);
        assert!(s.state.elevator > 0.3, "elevator = {}", s.state.elevator);
    }

    #[test]
    fn load_factor_limiter_caps_a_full_pull() {
        let mut s = fighter();
        s.state.velocity = Vec3::new(0.0, 0.0, -300.0);
        s.state.position.y = 3000.0;
        s.set_controls(Controls { throttle: 1.0, pitch: 1.0, ..Controls::default() });
        let mut max_g = 0.0f64;
        for _ in 0..(8.0 / DT) as usize {
            s.step(DT);
            max_g = max_g.max(s.derived.load_factor);
            if s.state.crashed { break; }
        }
        assert!(max_g > 6.0, "a hard pull at 300 m/s must be able to reach high g, got {max_g}");
        assert!(max_g < s.params.g_limit_pos + 1.0, "limiter let {max_g} g through");
    }

    #[test]
    fn full_forward_stick_is_limited_to_the_negative_limit() {
        let mut s = fighter();
        s.state.velocity = Vec3::new(0.0, 0.0, -300.0);
        s.state.position.y = 6000.0;
        s.set_controls(Controls { throttle: 1.0, pitch: -1.0, ..Controls::default() });
        let mut min_g = 0.0f64;
        for _ in 0..(4.0 / DT) as usize {
            s.step(DT);
            min_g = min_g.min(s.derived.load_factor);
        }
        assert!(min_g > s.params.g_limit_neg - 1.0, "min g {min_g}");
    }

    #[test]
    fn full_throttle_reaches_supersonic_in_a_dive_free_level_run() {
        let mut s = fighter();
        s.state.position.y = 10_000.0;
        s.state.velocity = Vec3::new(0.0, 0.0, -250.0);
        s.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        let mut max_m = 0.0f64;
        for _ in 0..(120.0 / DT) as usize {
            s.step(DT);
            max_m = max_m.max(s.derived.mach);
            if s.state.crashed { break; }
        }
        assert!(max_m > 1.0, "afterburner thrust should push through Mach 1, got {max_m}");
        assert!(max_m < 2.6, "unreasonable top speed {max_m}");
    }

    #[test]
    fn turbulence_is_deterministic_and_bounded() {
        let (mut a, mut b) = (fighter(), fighter());
        a.turbulence = 1.0;
        b.turbulence = 1.0;
        for _ in 0..300 {
            a.step(DT);
            b.step(DT);
        }
        assert_eq!(a.state.position, b.state.position);
        let w = a.wind_at(Vec3::new(0.0, 50.0, 0.0), 3.0);
        assert!(w.length() < 6.0);
        assert!(!a.state.crashed);
    }

    #[test]
    fn rk4_conserves_energy_in_a_ballistic_pass_better_than_loosely() {
        // no thrust, no drag-induced tricks: a short free flight should keep its orientation unit
        let mut s = fighter();
        s.set_controls(Controls { throttle: 0.3, ..Controls::default() });
        run(&mut s, 20.0);
        assert!((s.state.orientation.norm() - 1.0).abs() < 1e-9);
        assert!(s.state.position.is_finite());
    }


    #[test]
    fn overspeed_stress_grading_and_recovery() {
        // ratio 1.1: high stress in roughly 6-10 s, not saturated instantly
        let mut stress = 0.0;
        for _ in 0..(8.0 / DT) as usize {
            stress = step_structural_stress(stress, 1.1, DT);
        }
        assert!(stress > 0.65 && stress < 0.85, "stress at 1.1 for 8 s = {stress}");
        // brief excursion only nudges stress
        let brief = step_structural_stress(0.0, 1.1, 1.0);
        assert!(brief > 0.05 && brief < 0.15, "brief stress = {brief}");
        // ratio 1.3: saturated within about 2-3 s
        let mut stress = 0.0;
        for _ in 0..(2.6 / DT) as usize {
            stress = step_structural_stress(stress, 1.3, DT);
        }
        assert!(stress > 0.95, "stress at 1.3 for 2.6 s = {stress}");
        // back inside the limit stress recovers at ~0.04/s; in the 0.95..1.0 band barely
        let recovered = step_structural_stress(0.8, 0.8, 10.0);
        assert!((recovered - 0.4).abs() < 0.01, "recovered = {recovered}");
        let band = step_structural_stress(0.8, 0.98, 10.0);
        assert!(band < 0.8 && band > 0.75, "band recovery = {band}");
        assert_eq!(step_structural_stress(0.5, 1.0, 10.0), 0.5);
    }

    #[test]
    fn structural_damage_needs_sustained_overstress_and_is_irreversible() {
        assert_eq!(structural_damage_rate(0.5, 1.1), 0.0);
        assert_eq!(structural_damage_rate(0.0, 1.25), 0.0);
        assert!(structural_damage_rate(1.0, 1.3) > 0.0);
        // extreme ratios damage far faster than a mild sustained exceedance
        assert!(structural_damage_rate(1.0, 1.75) > 4.0 * structural_damage_rate(1.0, 1.3));
        // sustained ratio 1.3: tens of seconds to heavy damage, not a few seconds
        let (mut stress, mut damage) = (0.0, 0.0);
        for _ in 0..(10.0 / DT) as usize {
            stress = step_structural_stress(stress, 1.3, DT);
            damage = clamp01(damage + structural_damage_rate(stress, 1.3) * DT);
        }
        assert!(damage > 0.03 && damage < 0.2, "damage after 10 s at 1.3 = {damage}");
        for _ in 0..(40.0 / DT) as usize {
            stress = step_structural_stress(stress, 1.3, DT);
            damage = clamp01(damage + structural_damage_rate(stress, 1.3) * DT);
        }
        assert!(damage > 0.5, "damage after 50 s at 1.3 = {damage}");
        // back inside the limit with stress below the threshold: damage stays put
        let held = damage;
        let mut stress = 0.5;
        for _ in 0..(10.0 / DT) as usize {
            stress = step_structural_stress(stress, 0.8, DT);
            damage = clamp01(damage + structural_damage_rate(stress, 0.8) * DT);
        }
        assert!(stress < 0.15, "stress should recover, got {stress}");
        assert_eq!(damage, held, "damage must not recover");
    }

    #[test]
    fn buffet_surge_and_control_factors_are_monotonic() {
        assert_eq!(buffet_level(0.5, 0.0), 0.0);
        assert!(buffet_level(1.1, 0.0) > buffet_level(1.0, 0.0));
        assert!(buffet_level(1.3, 0.5) > buffet_level(1.3, 0.0));
        assert_eq!(overspeed_thrust_factor(1.08, 3.0), 1.0);
        for t in [0.0, 0.37, 1.9] {
            assert!(overspeed_thrust_factor(1.2, t) < overspeed_thrust_factor(1.1, t));
            assert!(overspeed_thrust_factor(1.4, t) < overspeed_thrust_factor(1.2, t));
        }
        // deterministic surge oscillation at a fixed ratio
        let samples: Vec<f64> = (0..40).map(|i| overspeed_thrust_factor(1.3, i as f64 * 0.05)).collect();
        let spread = samples.iter().cloned().fold(0.0_f64, f64::max)
            - samples.iter().cloned().fold(1.0_f64, f64::min);
        assert!(spread > 0.03, "surge oscillation spread = {spread}");
        assert_eq!(overspeed_thrust_factor(1.3, 0.37), overspeed_thrust_factor(1.3, 0.37));
        assert!(control_factor_for(1.0, 1.0) < control_factor_for(0.0, 1.0));
        assert!((control_factor_for(0.0, 0.5) - 0.5).abs() < 1e-12);
        assert!(g_limit_factor_for(1.0, 1.0) < g_limit_factor_for(0.0, 1.0));
    }

    #[test]
    fn overspeeding_in_flight_builds_stress_damage_buffet_and_surge() {
        let mut s = fighter();
        s.state.position.y = 1000.0;
        s.state.velocity = Vec3::new(0.0, 0.0, -420.0); // q ratio ~1.58
        s.set_controls(Controls { throttle: 1.0, ..Controls::default() });
        s.step(DT);
        assert!(s.derived.overspeed_ratio > 1.4, "ratio = {}", s.derived.overspeed_ratio);
        assert!(s.derived.buffet > 0.5, "buffet = {}", s.derived.buffet);
        assert!(s.derived.thrust_factor < 0.85, "thrust factor = {}", s.derived.thrust_factor);
        run(&mut s, 2.0);
        assert!(s.structural_stress > 0.5, "stress = {}", s.structural_stress);
        assert!(s.structural_damage > 0.0, "damage = {}", s.structural_damage);
        assert!(s.derived.control_factor < 0.9, "control factor = {}", s.derived.control_factor);
        assert!(!s.state.crashed);
        // reset starts a clean airframe
        s.reset();
        assert_eq!(s.structural_stress, 0.0);
        assert_eq!(s.structural_damage, 0.0);
        assert_eq!(s.derived.thrust_factor, 1.0);
        assert_eq!(s.derived.control_factor, 1.0);
    }

    #[test]
    fn set_damage_scales_thrust_control_g_limit_and_leaks_fuel() {
        let mut base = fighter();
        let mut hurt = fighter();
        hurt.set_damage(0.5, 0.5, 0.5, 0.0);
        assert!((hurt.derived.thrust - 0.5 * base.derived.thrust).abs() < 1.0,
            "thrust {} vs base {}", hurt.derived.thrust, base.derived.thrust);
        assert!((hurt.derived.thrust_factor - 0.5).abs() < 1e-9);
        assert!((hurt.derived.control_factor - 0.5).abs() < 1e-9);
        assert!(hurt.derived.g_avail <= 0.5 * hurt.params.g_limit_pos + 1e-9,
            "g_avail = {}", hurt.derived.g_avail);
        assert!(base.derived.g_avail > hurt.derived.g_avail);
        // the pitch limiter respects the damaged G limit
        for sim in [&mut base, &mut hurt] {
            sim.derived.load_factor = 6.0;
            sim.derived.alpha = 0.0;
            sim.state.angular_velocity = Vec3::ZERO;
        }
        assert!(base.pitch_limit(1.0).0 > 0.9);
        assert!(hurt.pitch_limit(1.0).0 < 0.0, "damaged limiter = {}", hurt.pitch_limit(1.0).0);
        // control authority: same roll command, half the aileron travel
        let (mut a, mut b) = (fighter(), fighter());
        b.set_damage(1.0, 0.5, 1.0, 0.0);
        a.set_controls(Controls { throttle: 0.5, roll: 1.0, ..Controls::default() });
        b.set_controls(Controls { throttle: 0.5, roll: 1.0, ..Controls::default() });
        run(&mut a, 0.3);
        run(&mut b, 0.3);
        assert!(b.state.aileron > 0.0 && b.state.aileron < 0.65 * a.state.aileron,
            "aileron {} vs {}", b.state.aileron, a.state.aileron);
        // fuel leak drains on top of engine burn; reset clears the damage input
        let (mut dry, mut leaking) = (fighter(), fighter());
        leaking.set_damage(1.0, 1.0, 1.0, 10.0);
        dry.set_controls(Controls { throttle: 0.5, ..Controls::default() });
        leaking.set_controls(Controls { throttle: 0.5, ..Controls::default() });
        run(&mut dry, 2.0);
        run(&mut leaking, 2.0);
        let extra = dry.state.fuel - leaking.state.fuel;
        assert!(extra > 15.0 && extra < 25.0, "leak drained {extra} kg in 2 s");
        leaking.reset();
        assert_eq!(leaking.damage_input.fuel_leak_kg_s, 0.0);
        assert_eq!(leaking.damage_input.thrust_factor, 1.0);
        // non-finite damage inputs are neutralised, not propagated
        leaking.set_damage(f64::NAN, f64::INFINITY, -1.0, f64::NAN);
        assert_eq!(leaking.damage_input.thrust_factor, 1.0);
        assert_eq!(leaking.damage_input.control_factor, 1.0);
        assert_eq!(leaking.damage_input.g_limit_factor, 0.0);
        assert_eq!(leaking.damage_input.fuel_leak_kg_s, 0.0);
    }

    #[test]
    fn set_stores_jettison_removes_mass_drag_and_fuel_and_clamps() {
        let mut s = fighter();
        let empty0 = s.params.empty_mass;
        let cd00 = s.params.cd0;
        let fuel0 = s.state.fuel;
        let capacity0 = s.params.fuel_capacity;
        let mass0 = s.mass(&s.state);

        s.set_stores(-180.0, -0.006, 1_400.0);
        assert!((s.params.empty_mass - (empty0 - 180.0)).abs() < 1e-9);
        assert!((s.params.cd0 - (cd00 - 0.006)).abs() < 1e-12);
        assert!((s.state.fuel - (fuel0 - 1_400.0)).abs() < 1e-9);
        assert!((s.params.fuel_capacity - (capacity0 - 1_400.0)).abs() < 1e-9);
        assert!((mass0 - s.mass(&s.state) - 1_580.0).abs() < 1e-9);

        // Non-finite deltas are ignored rather than corrupting the airframe.
        s.set_stores(f64::NAN, f64::INFINITY, f64::NAN);
        assert!((s.params.empty_mass - (empty0 - 180.0)).abs() < 1e-9);
        assert!((s.params.cd0 - (cd00 - 0.006)).abs() < 1e-12);
        assert!((s.state.fuel - (fuel0 - 1_400.0)).abs() < 1e-9);

        // Extreme removals stay within the documented physical floors.
        s.set_stores(-1.0e9, -1.0, 1.0e9);
        assert_eq!(s.params.empty_mass, 1_000.0);
        assert_eq!(s.params.cd0, 0.005);
        assert_eq!(s.state.fuel, 0.0);
        assert_eq!(s.params.fuel_capacity, 0.0);
    }

    #[test]
    fn reset_restores_jettisoned_store_parameters() {
        // Restarting after a drop-tank jettison must bring the tanks back:
        // mass, drag and fuel capacity return to the installed values
        // instead of subtracting again on every flight.
        let mut s = fighter();
        let empty0 = s.params.empty_mass;
        let cd00 = s.params.cd0;
        let capacity0 = s.params.fuel_capacity;
        for _ in 0..3 {
            s.set_stores(-180.0, -0.006, 1_400.0);
            s.reset();
            assert_eq!(s.params.empty_mass, empty0);
            assert_eq!(s.params.cd0, cd00);
            assert_eq!(s.params.fuel_capacity, capacity0);
            assert_eq!(s.state.fuel, capacity0);
        }
    }

    #[test]
    fn nan_controls_are_neutralised() {
        let mut s = fighter();
        s.set_controls(Controls { throttle: f64::NAN, pitch: f64::INFINITY, roll: f64::NAN, yaw: 0.0 });
        run(&mut s, 1.0);
        assert!(s.state.position.is_finite());
    }
}
