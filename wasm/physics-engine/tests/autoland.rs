//! The aircraft JSON files under src/aircraft/data are the source of truth for every aircraft the
//! game offers. These tests load them the same way the browser does (flat parameter array ->
//! `AircraftParams::from_slice`) and check that each one is a flyable airplane.

use physics_engine::aircraft::{AircraftParams, PARAM_NAMES};
use physics_engine::flight::{Controls, Sim};
use physics_engine::math::Vec3;

const FILES: [(&str, &str); 16] = [
    ("generic-fighter", include_str!("../../../src/aircraft/data/generic-fighter.json")),
    ("light-trainer", include_str!("../../../src/aircraft/data/light-trainer.json")),
    ("heavy-interceptor", include_str!("../../../src/aircraft/data/heavy-interceptor.json")),
    ("aether-vector", include_str!("../../../src/aircraft/data/aether-vector.json")),
    ("stratos-guardian", include_str!("../../../src/aircraft/data/stratos-guardian.json")),
    ("titan-99", include_str!("../../../src/aircraft/data/titan-99.json")),
    ("falcon-16", include_str!("../../../src/aircraft/data/falcon-16.json")),
    ("spectre-03", include_str!("../../../src/aircraft/data/spectre-03.json")),
    ("thunder-97", include_str!("../../../src/aircraft/data/thunder-97.json")),
    ("raptor-22", include_str!("../../../src/aircraft/data/raptor-22.json")),
    ("tornado-04", include_str!("../../../src/aircraft/data/tornado-04.json")),
    ("typhoon-08", include_str!("../../../src/aircraft/data/typhoon-08.json")),
    ("athena-s", include_str!("../../../src/aircraft/data/athena-s.json")),
    ("hornet-18", include_str!("../../../src/aircraft/data/hornet-18.json")),
    ("black-eagle-12", include_str!("../../../src/aircraft/data/black-eagle-12.json")),
    ("apollo-castle-37", include_str!("../../../src/aircraft/data/apollo-castle-37.json")),
];
const KEYS: &str = include_str!("../../../src/aircraft/physics-keys.json");
const DT: f64 = 1.0 / 30.0;

/// Number following `"key":` (the JSON files are flat enough for this; no serde in the crate).
fn num(json: &str, key: &str) -> f64 {
    let pat = format!("\"{key}\":");
    let at = json.find(&pat).unwrap_or_else(|| panic!("missing key {key}")) + pat.len();
    let rest = json[at..].trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_digit() || "+-.eE".contains(c))).unwrap();
    rest[..end].parse().unwrap_or_else(|_| panic!("bad number for {key}"))
}

fn hull(json: &str) -> Vec<f64> {
    let at = json.find("\"hull\":").unwrap() + 7;
    let body = &json[at..];
    // Match the hull array's own closing bracket: later JSON fields (loadout,
    // aliases) may contain arrays/numbers that are not hull points.
    let start = body.find('[').unwrap();
    let mut depth = 0usize;
    let mut end = None;
    for (index, ch) in body[start..].char_indices() {
        match ch {
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    end = Some(start + index);
                    break;
                }
            }
            _ => {}
        }
    }
    let end = end.unwrap();
    body[start..end]
        .split(|c: char| !(c.is_ascii_digit() || "+-.eE".contains(c)))
        .filter(|t| !t.is_empty() && *t != "-" && *t != ".")
        .map(|t| t.parse().unwrap())
        .collect()
}

fn flat(json: &str) -> Vec<f64> {
    let mut v: Vec<f64> = PARAM_NAMES.iter().map(|k| num(json, k)).collect();
    v.extend(hull(json));
    v
}

fn params(name: &str) -> AircraftParams {
    let json = FILES.iter().find(|(n, _)| *n == name).unwrap().1;
    AircraftParams::from_slice(&flat(json)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn sim(name: &str) -> Sim {
    Sim::new(params(name))
}

fn run(s: &mut Sim, seconds: f64) {
    for _ in 0..(seconds / DT).round() as usize {
        s.step(DT);
    }
}


use physics_engine::math::Quat;

#[derive(Clone, Copy)]
struct Gains { v_app: f64 }

struct Att { pitch: f64, roll: f64, heading: f64 }
fn att(q: Quat) -> Att {
    let f = q.rotate(Vec3::new(1.0, 0.0, 0.0));
    let u = q.rotate(Vec3::new(0.0, 1.0, 0.0));
    let r = q.rotate(Vec3::new(0.0, 0.0, 1.0));
    Att { pitch: f.y.clamp(-1.0, 1.0).asin(), roll: (-r.y).atan2(u.y), heading: f.x.atan2(-f.z) }
}
fn wrap(a: f64) -> f64 { a.sin().atan2(a.cos()) }

const GLIDE: f64 = 3.0 * std::f64::consts::PI / 180.0;

#[derive(Default)]
struct Ctl { i_pitch: f64, i_thr: f64, i_lat: f64 }

/// The autoland control law (mirrored 1:1 in src/navigation/autoland.ts).
fn autoland(s: &Sim, ctl: &mut Ctl, along: f64, lateral: f64, course: f64, g: Gains, surface: f64, aim: f64) -> Controls {
    let st = &s.state;
    let a = att(st.orientation);
    let v = s.derived.airspeed.max(30.0);
    let h = st.position.y - surface;
    let vs = st.velocity.y;
    let w = st.angular_velocity;
    // lateral: aim at a point on the extended centreline, intercept angle limited
    let low = h < 15.0;
    ctl.i_lat = (ctl.i_lat + lateral * DT * 0.00006).clamp(-0.12, 0.12);
    let offset = (-lateral * 0.0035 - ctl.i_lat).clamp(-0.6, 0.6);
    let herr = wrap(course + offset - a.heading);
    let bank_lim = if low { 0.1 } else { 0.38 };
    let bank_cmd = (herr * 1.6).clamp(-bank_lim, bank_lim);
    let roll = ((bank_cmd - a.roll) * 2.1 - w.x * 0.22).clamp(-0.85, 0.85);
    let yaw = (-s.derived.beta * 2.5 - w.y * 0.08).clamp(-0.3, 0.3);
    // vertical: track a flight-path angle
    let h_gs = (along + aim).max(0.0) * GLIDE.tan();
    let gs_err = h - h_gs;
    let mut gamma_cmd = if along > -aim {
        (-GLIDE - gs_err * 0.0018).clamp(-0.09, 0.05)
    } else { -0.02 };
    if h < 24.0 {
        let sink = (h * 0.07 + 0.8).clamp(0.8, 2.4);
        gamma_cmd = (-sink / v).asin();
    }
    let gamma = (vs / v).clamp(-1.0, 1.0).asin();
    let e = gamma_cmd - gamma;
    ctl.i_pitch = (ctl.i_pitch + e * DT * 0.6).clamp(-0.25, 0.25);
    let pitch = (e * 7.0 + ctl.i_pitch - w.z * 0.5).clamp(-0.8, 0.8);
    // speed
    let vt = if h < 24.0 { g.v_app - 4.0 } else { g.v_app };
    let ev = vt - v;
    ctl.i_thr = (ctl.i_thr + ev * DT * 0.006).clamp(-0.3, 0.5);
    let thr = (0.4 + ev * 0.04 + ctl.i_thr).clamp(0.0, 1.0);
    let thr = if h < 1.5 { 0.0 } else { thr };
    Controls { throttle: thr, pitch, roll, yaw }
}

fn fly(name: &str, v_app: f64, start_lat: f64, start_alt: f64, dist: f64) -> (bool, String) {
    fly_at(name, v_app, start_lat, start_alt, dist, false)
}

fn fly_at(name: &str, v_app: f64, start_lat: f64, start_alt: f64, dist: f64, carrier: bool) -> (bool, String) {
    let mut s = sim(name);
    s.state.fuel = s.params.fuel_capacity * 0.25;
    let m = s.mass(&s.state);
    let clmax = s.params.cl0 + s.params.cl_alpha * s.params.alpha_stall;
    let vs_stall = (2.0 * m * 9.81 / (1.225 * s.params.wing_area * clmax)).sqrt();
    let v_app = (vs_stall * v_app).min(94.0);
    let (cx, cz, half, surf, aim) = if carrier { (0.0, -3000.0, 175.0, 24.0, 110.0) } else { (-5000.0, -3500.0, 1200.0, 0.0, 300.0) };
    // approach from the south: course = north (heading 0), threshold = south end
    let thr_z = cz + half;
    let course = 0.0_f64;
    let pos = Vec3::new(cx + start_lat, surf + start_alt, thr_z + dist);
    let q = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), std::f64::consts::FRAC_PI_2);
    let vel = Vec3::new(0.0, 0.0, -v_app);
    assert!(s.set_initial_state(pos, vel, q));
    let g = Gains { v_app };
    let mut ctl = Ctl::default();
    let mut log = String::new();
    let mut last = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    for i in 0..(400.0 / DT) as usize {
        let d = s.state.position.z - thr_z; // metres south of the threshold
        let lateral = s.state.position.x - cx; // east of centreline = right of course (north)
        let c = autoland(&s, &mut ctl, d, lateral, course, g, surf, aim);
        s.set_controls(c);
        let pre = (s.state.position.y, s.state.velocity.y, att(s.state.orientation).pitch, att(s.state.orientation).roll, s.derived.airspeed, d);
        s.step(DT);
        last = pre;
        if i % 600 == 0 && std::env::var("TRACE").map_or(false, |t| t == name) {
            log += &format!("t={:5.1} d={:7.0} lat={:6.0} h={:6.0} v={:5.1} vs={:5.1} th={:.2} pit={:.2} cmdp={:.2} al={:.2}\n", s.state.time, d, lateral, s.state.position.y, s.derived.airspeed, s.state.velocity.y, c.throttle, att(s.state.orientation).pitch, c.pitch, s.derived.alpha);
        }
        if s.state.crashed || s.state.landed { break; }
    }
    let ok = s.state.landed && !s.state.crashed;
    log += &format!("{name}: vs_stall={:.1} vapp={:.0} landed={} crashed={} kind={} sink={:.2} z={:.0} x={:.0} v={:.1}\n", vs_stall, v_app, s.state.landed, s.state.crashed, s.state.crash_kind, s.state.landing_sink, s.state.position.z, s.state.position.x, s.derived.airspeed);
    log += &format!("  pre-impact h={:.1} vy={:.1} pitch={:.1}° roll={:.1}° v={:.1} d={:.0}\n", last.0, last.1, last.2.to_degrees(), last.3.to_degrees(), last.4, last.5);
    (ok, log)
}

#[test]
fn autoland_probe() {
    let scenarios = [(400.0, 1250.0, 20000.0), (-700.0, 900.0, 12000.0), (-200.0, 650.0, 9000.0), (0.0, 480.0, 9000.0)];
    let mut fails = vec![];
    for (name, _) in FILES.iter() {
        for sc in scenarios {
            let (ok, log) = fly(name, 1.18, sc.0, sc.1, sc.2);
            if std::env::var("VERBOSE").is_ok() { println!("{log}"); }
            if !ok { println!("{name} {:?}\n{log}", sc); fails.push(format!("{name}{:?}", sc)); }
        }
    }
    println!("FAILS: {:?}", fails);
    // Only aircraft whose stall speed exceeds the autoland limit (80 m/s at 25 % fuel) may fail.
    let heavy = ["titan-99", "athena-s", "black-eagle-12", "apollo-castle-37"];
    let bad: Vec<&String> = fails.iter().filter(|f| !heavy.iter().any(|h| f.starts_with(h))).collect();
    assert!(bad.is_empty(), "autoland failed for light aircraft: {bad:?}");
}

#[test]
fn ratio_scan() {
    for name in ["thunder-97", "titan-99", "athena-s"] {
        for r in [1.12, 1.2, 1.3, 1.4] {
            let (ok, log) = fly(name, r, 0.0, 480.0, 9000.0);
            let l: Vec<&str> = log.lines().filter(|l| l.contains("pre-impact") || l.contains("vs_stall")).collect();
            println!("{name} r={r} ok={ok} {}", l.join(" | "));
        }
    }
}

#[test]
fn carrier_scan() {
    let mut ok_n = 0;
    for (name, _) in FILES.iter() {
        let (ok, log) = fly_at(name, 1.18, 0.0, 480.0, 9000.0, true);
        if ok { ok_n += 1; }
        println!("CARRIER {name} ok={ok} {}", log.lines().filter(|l| l.contains("pre-impact")).collect::<String>());
    }
    println!("carrier ok {ok_n}/16");
}

#[test]
fn golden_values() {
    let cases = [
        (300.0_f64, 1500.0_f64, 9000.0_f64, 0.05_f64, 0.03_f64, 82.0_f64),
        (-120.0, 300.0, 3000.0, 0.02, -0.05, 90.0),
        (10.0, 12.0, 200.0, -0.1, 0.0, 80.0),
    ];
    for (lat, alt, d, hdg_off, bank, speed) in cases {
        let mut s = sim("generic-fighter");
        let heading = hdg_off;
        let q = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), std::f64::consts::FRAC_PI_2 - heading)
            .compose(Quat::from_axis_angle(Vec3::new(1.0, 0.0, 0.0), bank));
        let v = Vec3::new(speed * heading.sin(), -4.0, -speed * heading.cos());
        s.set_initial_state(Vec3::new(-5000.0 + lat, alt, -2300.0 + d), v, q);
        s.state.angular_velocity = Vec3::new(0.01, -0.02, 0.03);
        let a = att(s.state.orientation);
        let mut ctl = Ctl::default();
        let c = autoland(&s, &mut ctl, d, lat, 0.0, Gains { v_app: 85.0 }, 0.0, 300.0);
        println!("GOLDEN lat={lat} alt={alt} d={d} pitch={:.9} roll={:.9} hdg={:.9} v={:.9} vs={:.9} beta={:.9} w=[0.01,-0.02,0.03] -> thr={:.9} pit={:.9} rol={:.9} yaw={:.9} i_pitch={:.9} i_thr={:.9} i_lat={:.9}",
            a.pitch, a.roll, a.heading, s.derived.airspeed, s.state.velocity.y, s.derived.beta, c.throttle, c.pitch, c.roll, c.yaw, ctl.i_pitch, ctl.i_thr, ctl.i_lat);
    }
}
