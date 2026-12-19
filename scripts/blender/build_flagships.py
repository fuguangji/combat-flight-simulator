"""Build the realistic models (D1 flagships + D2 fleet) and export glTF.

Run headless from the repository root:
    ~/workspace/tools/blender/current/blender -b -noaudio \
        --python scripts/blender/build_flagships.py -- \
        [--out public/models] [--blend-dir <dir outside repo>] [--only crotalus-21]

Outputs one text .gltf per model (GLTF_EMBEDDED: buffers and textures are
base64 data URIs, so the files are UTF-8 and can travel through the GitHub
connector snapshot push, which cannot carry binary .glb).  The .blend
sources are written outside the repo (default
~/workspace/blender-projects/combat-flight-simulator/models).

Models (original fictional designs):
    crotalus-21     conventional twin-engine fighter with canards
    umbra-35        faceted stealth fighter, chined forebody, V-tails
    stellarine17    short-range air-to-air missile
    bolide88        long ramjet-style air-to-air missile
    targeting-pod   sensor pod with gimballed ball

Animated parts keep hinge pivots and stable names (anim_canopy, anim_gear_*,
anim_aileron_*, anim_stab_*, anim_rudder_*) for the later flight-integration
stage; D1 displays them in the encyclopedia / hangar.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import model_lib as ml  # noqa: E402
import store_builders  # noqa: E402  (D4 missiles/pods/cannons)
import cockpit_builders  # noqa: E402  (D7 cockpit interior)


def args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'out': 'public/models', 'blend_dir': os.path.expanduser(
        '~/workspace/blender-projects/combat-flight-simulator/models'),
        'only': None}
    i = 0
    while i < len(argv):
        if argv[i] == '--out':
            out['out'] = argv[i + 1]; i += 2
        elif argv[i] == '--blend-dir':
            out['blend_dir'] = argv[i + 1]; i += 2
        elif argv[i] == '--only':
            out['only'] = argv[i + 1]; i += 2
        else:
            i += 1
    return out


# ------------------------------------------------------------------ cockpit
def cockpit(coll, mats, canopy_y=1.55, canopy_z=0.52, glass_tint='#7fb6c9',
            scale=1.0, tandem=False):
    """Bubble canopy (hinged), frame, seat, panel, stick, HUD glass.

    scale shrinks/grows the whole canopy bubble (armoured CAS tub vs long
    reconnaissance canopy); tandem adds a second seat + rear glass hump.
    """
    glass = ml.material('canopy_glass', glass_tint, metallic=0.15,
                        roughness=0.06, alpha=0.52)
    frame = mats['dark']
    s = scale
    canopy = ml.loft('anim_canopy', [
        (canopy_y - 1.25 * s, 0.02, 0.02, canopy_z),
        (canopy_y - 1.05 * s, 0.30 * s, 0.30 * s, canopy_z),
        (canopy_y - 0.45 * s, 0.40 * s, 0.44 * s, canopy_z + 0.02),
        (canopy_y + 0.35 * s, 0.38 * s, 0.42 * s, canopy_z + 0.02),
        (canopy_y + 0.95 * s, 0.26 * s, 0.28 * s, canopy_z - 0.04),
        (canopy_y + 1.30 * s, 0.03, 0.03, canopy_z - 0.10),
    ], glass, radial=16, exponent=0.9, collection=coll)
    ml.set_pivot(canopy, (0, canopy_y - 1.2, canopy_z))
    # Canopy frame rails + arch.
    for side in (-1, 1):
        ml.box(f'canopy_rail_{side}', (side * 0.40, canopy_y - 0.05, canopy_z - 0.06),
               (0.05, 2.1, 0.07), frame, collection=coll)
    ml.torus('canopy_arch', (0, canopy_y + 0.55, canopy_z + 0.05), 0.40, 0.028,
             frame, rot=(0, math.pi / 2, 0), scale=(1, 1, 1.15), collection=coll)
    # Interior visible through the glass.
    ml.box('seat_base', (0, canopy_y - 0.55, canopy_z - 0.42), (0.52, 0.55, 0.14),
           mats['seat'], collection=coll)
    ml.box('seat_back', (0, canopy_y - 0.88, canopy_z - 0.05), (0.52, 0.14, 0.85),
           mats['seat'], rot=(math.radians(-14), 0, 0), collection=coll)
    ml.box('seat_headrest', (0, canopy_y - 1.02, canopy_z + 0.26), (0.34, 0.16, 0.30),
           mats['seat'], collection=coll)
    ml.box('instrument_panel', (0, canopy_y + 0.72, canopy_z - 0.18), (0.85, 0.16, 0.55),
           mats['dark'], rot=(math.radians(18), 0, 0), collection=coll)
    for side in (-1, 1):
        ml.box(f'mfd_{side}', (side * 0.24, canopy_y + 0.66, canopy_z - 0.12),
               (0.34, 0.04, 0.30), mats['screen'], rot=(math.radians(18), 0, 0),
               collection=coll)
    ml.box('hud_glass', (0, canopy_y + 0.85, canopy_z + 0.28), (0.42, 0.02, 0.34),
           glass, rot=(math.radians(-12), 0, 0), collection=coll)
    ml.cylinder('control_stick', (0, canopy_y + 0.05, canopy_z - 0.45), 0.035, 0.42,
                mats['dark'], rot=(math.radians(78), 0, 0), collection=coll)
    ml.sphere('stick_grip', (0, canopy_y - 0.02, canopy_z - 0.26), (0.06, 0.06, 0.09),
              mats['dark'], collection=coll)
    for side in (-1, 1):
        ml.box(f'console_{side}', (side * 0.48, canopy_y - 0.1, canopy_z - 0.38),
               (0.22, 1.3, 0.18), mats['dark'], collection=coll)
    if tandem:
        # Rear cockpit: second seat under a fixed rear glass hump.
        ml.loft('canopy_rear', [
            (canopy_y - 2.15, 0.03, 0.03, canopy_z - 0.04),
            (canopy_y - 1.85, 0.30, 0.30, canopy_z - 0.02),
            (canopy_y - 1.35, 0.36, 0.38, canopy_z),
            (canopy_y - 1.05, 0.20, 0.22, canopy_z - 0.04),
        ], glass, radial=14, exponent=0.9, collection=coll)
        ml.box('seat_back_rear', (0, canopy_y - 1.72, canopy_z - 0.08),
               (0.50, 0.14, 0.80), mats['seat'], rot=(math.radians(-14), 0, 0),
               collection=coll)
        ml.box('seat_headrest_rear', (0, canopy_y - 1.86, canopy_z + 0.20),
               (0.32, 0.16, 0.28), mats['seat'], collection=coll)


def landing_gear(coll, mats, nose_y=2.6, main_y=-0.7, main_x=1.05, ground_z=-1.55):
    """Nose + main gears with hinge pivots, struts, wheels and doors."""
    def gear(name, x, y, wheel_r, wheel_w):
        pivot_z = -0.35
        parts = []
        strut = ml.cylinder(f'{name}_strut', (x, y, (pivot_z + ground_z + wheel_r) / 2),
                            0.055, pivot_z - ground_z - wheel_r, mats['steel'],
                            rot=(0, 0, 0), collection=coll)
        parts.append(strut)
        wheel = ml.torus(f'{name}_wheel', (x, y, ground_z + wheel_r),
                         wheel_r - wheel_w / 2, wheel_w / 2, mats['tire'],
                         rot=(0, math.pi / 2, 0), collection=coll)
        hub = ml.cylinder(f'{name}_hub', (x, y, ground_z + wheel_r), wheel_r * 0.55,
                          wheel_w * 0.9, mats['steel'], rot=(0, math.pi / 2, 0),
                          collection=coll)
        parts += [wheel, hub]
        door = ml.box(f'{name}_door', (x + (0.14 if x >= 0 else -0.14), y,
                                       (pivot_z + ground_z) / 2 + 0.25),
                      (0.03, wheel_r * 2.0, 0.5), mats['body'], collection=coll)
        parts.append(door)
        root = ml.empty(name, (x, y, pivot_z), collection=coll)
        for part in parts:
            ml.parent_to(part, root)
        return root
    gear('anim_gear_nose', 0, nose_y, 0.30, 0.16)
    gear('anim_gear_main_r', main_x, main_y, 0.42, 0.24)
    gear('anim_gear_main_l', -main_x, main_y, 0.42, 0.24)


def nozzle(coll, mats, x, y=-4.35, z=0.0, r=0.34, petals=12, square=False):
    if square:
        # Thrust-vectoring / rectangular nozzle: shroud + dark throat +
        # vanes, grouped under an anim_nozzle_l/r empty whose pivot sits
        # at the nozzle front root so the runtime can pitch/yaw the group.
        tag = 'r' if x > 0 else 'l'
        root = ml.empty(f'anim_nozzle_{tag}', (x, y + 0.45, z), collection=coll)
        parts = [
            ml.box(f'nozzle_{x:+.2f}', (x, y + 0.22, z),
                   (r * 2.1, 0.62, r * 1.7), mats['nozzle'], bevel=0.05,
                   collection=coll),
            ml.box(f'nozzle_inner_{x:+.2f}', (x, y - 0.10, z),
                   (r * 1.7, 0.06, r * 1.3), mats['dark'], collection=coll),
        ]
        for i, dz in enumerate((-r * 0.95, r * 0.95)):
            parts.append(ml.box(
                f'tvc_vane_{x:+.2f}_{i}', (x, y - 0.16, z + dz),
                (r * 1.8, 0.24, 0.05), mats['steel'],
                rot=(math.radians(12 if i else -12), 0, 0), collection=coll))
        for part in parts:
            ml.parent_to(part, root)
        return
    ml.cylinder(f'nozzle_{x:+.2f}', (x, y + 0.28, z), r, 0.62, mats['nozzle'],
                radius2=r * 0.82, vertices=20, collection=coll)
    ml.cylinder(f'nozzle_inner_{x:+.2f}', (x, y - 0.02, z), r * 0.72, 0.06,
                mats['dark'], vertices=20, collection=coll)
    # Serrated petal ring.
    for i in range(petals):
        a = 2 * math.pi * i / petals
        ml.box(f'petal_{x:+.2f}_{i}', (x + math.cos(a) * r * 0.86, y - 0.08,
                                       z + math.sin(a) * r * 0.86),
               (0.13, 0.22, 0.05), mats['nozzle'],
               rot=(0, 0, -a), collection=coll)


def nav_lights(coll, mats, span, y, z):
    lights = {
        'l': ml.sphere('nav_light_l', (-span, y, z), (0.06, 0.06, 0.06),
                       mats['nav_red'], collection=coll),
        'r': ml.sphere('nav_light_r', (span, y, z), (0.06, 0.06, 0.06),
                       mats['nav_green'], collection=coll),
    }
    ml.sphere('tail_light', (0, -4.5, 0.1), (0.05, 0.05, 0.05), mats['nav_white'],
              collection=coll)
    return lights


def base_mats(prefix, body_hex, accent_hex, seed, serrated=False,
              body_metal=0.42, body_rough=0.42, tex_size=256):
    # D2: panel texture dropped 384^2 -> 256^2.  At encyclopedia/hangar
    # display sizes the panel lines stay readable and each aircraft sheds
    # roughly a third of its embedded-texture bytes (budget <=450 KB).
    tex = ml.panel_texture(f'{prefix}_panels', body_hex, accent_hex,
                           seed=seed, serrated=serrated, size=tex_size)
    return {
        'body': ml.material(f'{prefix}_body', body_hex, metallic=body_metal,
                            roughness=body_rough, texture=tex),
        'accent': ml.material(f'{prefix}_accent', accent_hex, metallic=0.4,
                              roughness=0.4),
        'dark': ml.material(f'{prefix}_dark', '#1c2226', metallic=0.5, roughness=0.55),
        'steel': ml.material(f'{prefix}_steel', '#9aa4a8', metallic=0.9, roughness=0.28),
        'nozzle': ml.material(f'{prefix}_nozzle', '#3a3f45', metallic=0.92, roughness=0.34),
        'tire': ml.material(f'{prefix}_tire', '#14161a', metallic=0.0, roughness=0.92),
        'seat': ml.material(f'{prefix}_seat', '#39463c', metallic=0.05, roughness=0.85),
        'screen': ml.material(f'{prefix}_screen', '#0d2b26', metallic=0.2, roughness=0.25,
                              emission_hex='#1d7a5f', emission_strength=0.7),
        'nav_red': ml.material(f'{prefix}_nav_red', '#550000', emission_hex='#ff2211',
                               emission_strength=2.2),
        'nav_green': ml.material(f'{prefix}_nav_green', '#003311', emission_hex='#22ff66',
                                 emission_strength=2.2),
        'nav_white': ml.material(f'{prefix}_nav_white', '#444444', emission_hex='#ffffff',
                                 emission_strength=1.6),
    }


# ------------------------------------------------------------------ aircraft
def build_crotalus(coll):
    mats = base_mats('crotalus', '#7d8f96', '#c8552e', seed=21)
    # Fuselage loft: nose +Y.  Length ~9.0, widest half-width 0.78.
    ml.loft('fuselage', [
        (4.55, 0.015, 0.015, 0.02), (4.25, 0.13, 0.15, 0.02),
        (3.75, 0.26, 0.30, 0.04), (3.10, 0.40, 0.46, 0.08),
        (2.45, 0.52, 0.58, 0.12), (1.70, 0.62, 0.66, 0.10),
        (0.80, 0.74, 0.70, 0.04), (-0.30, 0.80, 0.72, 0.0),
        (-1.50, 0.82, 0.70, -0.02), (-2.60, 0.80, 0.66, -0.02),
        (-3.60, 0.74, 0.60, 0.0), (-4.30, 0.66, 0.54, 0.02),
        (-4.48, 0.60, 0.50, 0.02),
    ], mats['body'], radial=32, exponent=0.86, collection=coll)
    # Spine hump behind canopy.
    ml.loft('spine', [
        (0.55, 0.30, 0.16, 0.62), (-0.6, 0.36, 0.20, 0.60),
        (-2.0, 0.34, 0.18, 0.56), (-3.4, 0.28, 0.14, 0.50),
        (-4.3, 0.18, 0.10, 0.44),
    ], mats['body'], radial=20, exponent=0.9, collection=coll)
    cockpit(coll, mats, canopy_y=1.75, canopy_z=0.55)
    # Side intakes with dark inlet faces and splitter plates.
    for side in (-1, 1):
        tag = 'r' if side > 0 else 'l'
        ml.box(f'intake_{tag}', (side * 0.78, 0.15, -0.12), (0.42, 2.3, 0.72),
               mats['body'], bevel=0.10, collection=coll)
        ml.box(f'intake_face_{tag}', (side * 0.78, 1.32, -0.12), (0.34, 0.05, 0.58),
               mats['dark'], collection=coll)
        ml.box(f'intake_lip_{tag}', (side * 0.78, 1.34, 0.26), (0.44, 0.08, 0.06),
               mats['accent'], collection=coll)
        ml.box(f'splitter_{tag}', (side * 0.56, 1.15, -0.12), (0.03, 0.55, 0.62),
               mats['steel'], collection=coll)
    # Main wing + separate ailerons / flaperons.
    for side in (-1, 1):
        tag = 'r' if side > 0 else 'l'
        ml.wing(f'wing_{tag}', side, 0.75, 2.55, -0.85, 1.05, 3.25, -0.18,
                thickness=0.13, dihedral=0.045, mat=mats['body'], collection=coll,
                root_x=0.45)
        ail = ml.wing(f'anim_aileron_{tag}', side, -1.42, 0.48, -1.80, 0.34, 3.22,
                      -0.17, thickness=0.07, dihedral=0.045, mat=mats['accent'],
                      collection=coll, root_x=1.55)
        ml.set_pivot(ail, (side * 2.3, -1.55, -0.15))
        ml.wing(f'canard_{tag}', side, 2.75, 1.05, 2.15, 0.55, 1.55, 0.28,
                thickness=0.08, dihedral=0.03, mat=mats['body'], collection=coll,
                root_x=0.35)
        stab = ml.wing(f'anim_stab_{tag}', side, -2.95, 1.35, -3.75, 0.70, 2.05,
                       -0.05, thickness=0.09, dihedral=-0.02, mat=mats['body'],
                       collection=coll, root_x=0.4)
        ml.set_pivot(stab, (side * 0.6, -3.55, -0.05))
        # Canted twin fins + rudders.
        ml.fin(f'fin_{tag}', side * 0.62, -2.35, 1.95, -3.35, 0.95, 1.55, 0.30,
               thickness=0.09, cant=side * 0.16, mat=mats['body'], collection=coll)
        rud = ml.fin(f'anim_rudder_{tag}', side * 0.80, -3.95, 0.55, -4.05, 0.42,
                     1.30, 0.42, thickness=0.06, cant=side * 0.16,
                     mat=mats['accent'], collection=coll)
        ml.set_pivot(rud, (side * 0.85, -3.95, 0.9))
        # Wingtip rail + roundel + formation light strips.
        ml.box(f'wingtip_rail_{tag}', (side * 3.28, -1.15, -0.02), (0.10, 1.15, 0.12),
               mats['steel'], collection=coll)
        ml.cylinder(f'roundel_{tag}', (side * 2.15, -0.85, -0.045), 0.24, 0.012,
                    mats['accent'], rot=(0, 0, 0), vertices=24, collection=coll, smooth=False)
        ml.box(f'formation_light_{tag}', (side * 1.0, -0.4, 0.02), (0.03, 1.1, 0.09),
               mats['screen'], collection=coll)
        # Underwing pylons.
        for px, py in ((1.45, -0.55), (2.35, -0.95)):
            ml.box(f'pylon_{tag}_{px}', (side * px, py, -0.42), (0.09, 1.15, 0.34),
                   mats['dark'], collection=coll)
    nozzle(coll, mats, 0.36)
    nozzle(coll, mats, -0.36)
    # Details: pitot, AoA vanes, antennas, gun port, refuel door, arrestor hook.
    ml.cylinder('pitot', (0, 4.85, 0.02), 0.016, 0.62, mats['steel'], collection=coll)
    for side in (-1, 1):
        ml.box(f'aoa_vane_{side}', (side * 0.34, 3.55, 0.05), (0.16, 0.22, 0.03),
               mats['steel'], collection=coll)
    ml.fin('antenna_blade', 0, -0.9, 0.42, -1.05, 0.20, 0.34, 0.72,
           thickness=0.035, mat=mats['dark'], collection=coll)
    ml.fin('antenna_ventral', 0, 0.4, 0.36, 0.28, 0.16, -0.34, -0.62,
           thickness=0.035, mat=mats['dark'], collection=coll)
    ml.cylinder('gun_port', (-0.52, 2.15, 0.28), 0.055, 0.30, mats['dark'],
                collection=coll)
    ml.box('refuel_door', (0.25, 0.9, 0.74), (0.34, 0.55, 0.02), mats['accent'],
           collection=coll)
    ml.box('arrestor_hook', (0, -4.15, -0.55), (0.07, 0.85, 0.07), mats['steel'],
           rot=(math.radians(24), 0, 0), collection=coll)
    landing_gear(coll, mats, nose_y=2.75, main_y=-0.85, main_x=1.02)
    nav_lights(coll, mats, 3.3, -1.15, 0.0)
    return mats


def build_umbra(coll):
    mats = base_mats('umbra', '#4a5058', '#8a6d3b', seed=35, serrated=True,
                     body_metal=0.25, body_rough=0.58)
    # Faceted stealth fuselage: squarer sections, flattened underside, chines.
    ml.loft('fuselage', [
        (4.60, 0.02, 0.02, 0.0), (4.15, 0.20, 0.14, 0.0),
        (3.55, 0.42, 0.26, 0.02), (2.85, 0.68, 0.40, 0.05),
        (2.05, 0.92, 0.52, 0.06), (1.15, 1.08, 0.60, 0.04),
        (0.10, 1.18, 0.64, 0.0), (-1.10, 1.20, 0.64, -0.02),
        (-2.30, 1.14, 0.60, -0.02), (-3.40, 1.00, 0.54, 0.0),
        (-4.25, 0.84, 0.46, 0.02), (-4.50, 0.78, 0.42, 0.02),
    ], mats['body'], radial=24, exponent=0.55, flat_bottom=0.8, collection=coll)
    cockpit(coll, mats, canopy_y=1.95, canopy_z=0.48, glass_tint='#c9a45c')
    # DSI bumps + blended intake lips.
    for side in (-1, 1):
        tag = 'r' if side > 0 else 'l'
        ml.sphere(f'dsi_bump_{tag}', (side * 0.90, 1.15, -0.08), (0.24, 0.80, 0.34),
                  mats['body'], collection=coll)
        ml.box(f'intake_face_{tag}', (side * 1.02, 1.55, -0.10), (0.40, 0.05, 0.52),
               mats['dark'], rot=(0, 0, side * math.radians(10)), collection=coll)
        # Trapezoidal wing blended into the body + flaperon.
        ml.wing(f'wing_{tag}', side, 0.95, 3.15, -1.15, 1.25, 3.45, -0.16,
                thickness=0.12, dihedral=0.02, mat=mats['body'], collection=coll,
                root_x=0.7)
        flap = ml.wing(f'anim_aileron_{tag}', side, -1.72, 0.58, -2.12, 0.44, 3.42,
                       -0.10, thickness=0.07, dihedral=0.02, mat=mats['body'],
                       collection=coll, root_x=1.7)
        ml.set_pivot(flap, (side * 2.5, -1.9, -0.08))
        stab = ml.wing(f'anim_stab_{tag}', side, -3.05, 1.25, -3.80, 0.62, 2.15,
                       -0.08, thickness=0.08, dihedral=-0.04, mat=mats['body'],
                       collection=coll, root_x=0.55)
        ml.set_pivot(stab, (side * 0.7, -3.6, -0.08))
        # Strongly canted V-tails.
        ml.fin(f'fin_{tag}', side * 0.72, -2.55, 1.85, -3.45, 0.90, 1.35, 0.28,
               thickness=0.08, cant=side * 0.42, mat=mats['body'], collection=coll)
        rud = ml.fin(f'anim_rudder_{tag}', side * 1.18, -4.02, 0.50, -4.10, 0.40,
                     1.12, 0.40, thickness=0.055, cant=side * 0.42,
                     mat=mats['body'], collection=coll)
        ml.set_pivot(rud, (side * 1.25, -4.02, 0.85))
        # Serrated weapon-bay doors underneath.
        ml.box(f'bay_door_{tag}', (side * 0.42, -0.35, -0.60), (0.72, 2.6, 0.03),
               mats['dark'], collection=coll)
        ml.box(f'formation_light_{tag}', (side * 1.16, -0.2, 0.22), (0.03, 1.2, 0.09),
               mats['screen'], collection=coll)
    # Single wide serrated nozzle.
    ml.box('nozzle_shroud', (0, -4.42, 0.02), (1.05, 0.55, 0.62), mats['nozzle'],
           bevel=0.08, collection=coll)
    ml.box('nozzle_inner', (0, -4.72, 0.02), (0.82, 0.05, 0.42), mats['dark'],
           collection=coll)
    for i in range(7):
        ml.box(f'nozzle_serration_{i}', (-0.45 + i * 0.15, -4.78, 0.30),
               (0.11, 0.16, 0.05), mats['nozzle'], collection=coll)
    # EOTS window under the nose + DAS apertures.
    ml.sphere('eots_window', (0, 3.05, -0.34), (0.20, 0.34, 0.16), mats['screen'],
              collection=coll)
    for side in (-1, 1):
        ml.sphere(f'das_{side}', (side * 0.55, 2.55, 0.30), (0.10, 0.16, 0.08),
                  mats['screen'], collection=coll)
    ml.cylinder('pitot', (0, 4.82, 0.0), 0.014, 0.45, mats['steel'], collection=coll)
    landing_gear(coll, mats, nose_y=2.95, main_y=-0.95, main_x=1.15)
    nav_lights(coll, mats, 3.5, -1.3, -0.05)
    return mats


# ------------------------------------------------------------------ stores
def missile_body(coll, mats, length, radius, nose_len, nose_kind='ogive'):
    """Lofted missile body along +Y, centred on the origin."""
    y0 = -length / 2
    sections = [(y0, radius * 0.82, radius * 0.82, 0),
                (y0 + length * 0.18, radius, radius, 0),
                (length / 2 - nose_len, radius, radius, 0)]
    steps = 6
    for i in range(1, steps + 1):
        t = i / steps
        if nose_kind == 'ogive':
            r = radius * math.cos(t * math.pi / 2) ** 0.62
        elif nose_kind == 'dome':
            r = radius * math.sqrt(max(0.0, 1 - t * t))
        else:
            r = radius * (1 - t)
        sections.append((length / 2 - nose_len + nose_len * t,
                         max(r, 0.012), max(r, 0.012), 0))
    return ml.loft('body', sections, mats['body'], radial=28, exponent=1.0,
                   collection=coll)


def fin_set(coll, mats, y, chord, span, layout='cross', thickness=0.035,
            sweep_tip_y=None, name='fin'):
    """Missile fins: thin swept plates in cross / X arrangement."""
    tip_y = sweep_tip_y if sweep_tip_y is not None else y - chord * 0.35
    angles = [0, 90, 180, 270] if layout == 'cross' else [45, 135, 225, 315]
    for i, deg in enumerate(angles):
        a = math.radians(deg)
        # Build one fin pointing +X, then rotate copies around Y.
        fin = ml.wing(f'{name}_{i}', 1, y + chord / 2, chord, tip_y + chord * 0.28,
                      chord * 0.55, span, 0.0, thickness=thickness, dihedral=0.0,
                      mat=mats['accent'], collection=coll, root_x=0.05)
        fin.rotation_euler = (0, a, 0)
        # Wing helper builds in XZ/Y; rotating about Y spins it around the
        # missile axis because the body axis is +Y.
    return


def build_stellarine(coll):
    mats = base_mats('stellarine', '#b8bcc0', '#c8552e', seed=17)
    length, radius = 5.0, 0.21
    missile_body(coll, mats, length, radius, 1.15, 'dome')
    # Seeker dome + gimbal eye.
    ml.sphere('seeker_dome', (0, length / 2 - 0.28, 0), (0.17, 0.30, 0.17),
              ml.material('stellarine_glass', '#2c4a55', metallic=0.2,
                          roughness=0.08, alpha=0.55), collection=coll)
    ml.sphere('seeker_eye', (0, length / 2 - 0.18, 0), (0.07, 0.07, 0.07),
              mats['screen'], collection=coll)
    # Painted bands + stencil rings.
    for y, mat in ((1.55, mats['accent']), (0.4, mats['dark']), (-1.2, mats['accent'])):
        ml.cylinder(f'band_{y}', (0, y, 0), radius * 1.02, 0.16, mat,
                    vertices=28, collection=coll)
    fin_set(coll, mats, 0.55, 0.62, 0.52, 'cross', name='mid_fin')
    fin_set(coll, mats, -2.05, 0.85, 0.72, 'cross', name='tail_fin')
    # Nozzle + thrust-vector vanes.
    ml.cylinder('nozzle', (0, -length / 2 - 0.12, 0), radius * 0.78, 0.30,
                mats['nozzle'], radius2=radius * 0.55, vertices=24, collection=coll)
    for i in range(4):
        a = math.pi / 4 + i * math.pi / 2
        ml.box(f'tvc_vane_{i}', (math.cos(a) * 0.10, -length / 2 - 0.24,
                                 math.sin(a) * 0.10), (0.16, 0.20, 0.03),
               mats['steel'], rot=(0, -a, 0), collection=coll)
    # Umbilical + suspension lugs.
    ml.box('umbilical', (0, 0.9, radius + 0.03), (0.10, 0.42, 0.07), mats['dark'],
           collection=coll)
    for y in (0.9, -0.9):
        ml.box(f'lug_{y}', (0, y, radius + 0.05), (0.07, 0.16, 0.10), mats['steel'],
               collection=coll)
    ml.box('raceway', (0, -0.2, radius * 0.98), (0.09, 2.6, 0.05),
           mats['dark'], bevel=0.02, collection=coll)
    ml.empty('exhaust_anchor', (0, -length / 2 - 0.30, 0), collection=coll)
    return mats


def build_bolide(coll):
    mats = base_mats('bolide', '#8b98a0', '#2e5f7a', seed=88)
    length, radius = 6.4, 0.24
    missile_body(coll, mats, length, radius, 1.85, 'ogive')
    ml.cylinder('radome_tip', (0, length / 2 - 0.55, 0), radius * 0.62, 1.1,
                mats['dark'], radius2=0.02, vertices=24, collection=coll)
    for y, mat in ((1.1, mats['accent']), (-0.6, mats['dark']), (-2.0, mats['accent'])):
        ml.cylinder(f'band_{y}', (0, y, 0), radius * 1.02, 0.18, mat,
                    vertices=28, collection=coll)
    # Four ramjet intake ducts along the mid-body.
    for i in range(4):
        a = math.pi / 4 + i * math.pi / 2
        x, z = math.cos(a) * (radius + 0.10), math.sin(a) * (radius + 0.10)
        ml.box(f'ramjet_duct_{i}', (x, -0.55, z), (0.20, 2.3, 0.20), mats['body'],
               rot=(0, -a, 0), bevel=0.05, collection=coll)
        ml.box(f'ramjet_mouth_{i}', (x, 0.62, z), (0.16, 0.05, 0.16), mats['dark'],
               rot=(0, -a, 0), collection=coll)
    # Long strakes + large tail fins.
    fin_set(coll, mats, 0.15, 1.9, 0.34, 'cross', thickness=0.03, name='strake')
    fin_set(coll, mats, -2.75, 0.95, 0.85, 'cross', name='tail_fin')
    ml.cylinder('nozzle', (0, -length / 2 - 0.10, 0), radius * 0.8, 0.26,
                mats['nozzle'], radius2=radius * 0.6, vertices=24, collection=coll)
    for y in (1.3, -1.1):
        ml.box(f'lug_{y}', (0, y, radius + 0.05), (0.07, 0.16, 0.10), mats['steel'],
               collection=coll)
    ml.box('raceway', (0, -0.4, radius * 0.98), (0.1, 3.4, 0.05),
           mats['dark'], bevel=0.02, collection=coll)
    ml.empty('exhaust_anchor', (0, -length / 2 - 0.28, 0), collection=coll)
    return mats


def build_targeting_pod(coll):
    mats = base_mats('targeting', '#6d7a80', '#c8a02e', seed=5)
    length, radius = 4.6, 0.42
    missile_body(coll, mats, length, radius, 0.9, 'ogive')
    # Gimballed sensor ball at the nose underside.
    ml.sphere('gimbal_ball', (0, length / 2 - 0.55, -0.30), (0.34, 0.34, 0.34),
              mats['dark'], collection=coll)
    ml.sphere('sensor_lens', (0, length / 2 - 0.30, -0.42), (0.17, 0.17, 0.17),
              ml.material('targeting_glass', '#1d3a4a', metallic=0.25,
                          roughness=0.05, alpha=0.6, emission_hex='#2e7ab8',
                          emission_strength=0.5), collection=coll)
    ml.cylinder('lens_ring', (0, length / 2 - 0.22, -0.46), 0.19, 0.08,
                mats['steel'], rot=(math.radians(55), 0, 0), vertices=24,
                collection=coll)
    # Laser window + cooling vents + data plate bands.
    ml.box('laser_window', (0.30, length / 2 - 1.15, -0.18), (0.05, 0.34, 0.22),
           mats['screen'], collection=coll)
    for i in range(6):
        ml.box(f'vent_{i}', (radius * 0.92, -0.4 - i * 0.22, 0.12),
               (0.03, 0.12, 0.22), mats['dark'], collection=coll)
        ml.box(f'vent_l_{i}', (-radius * 0.92, -0.4 - i * 0.22, 0.12),
               (0.03, 0.12, 0.22), mats['dark'], collection=coll)
    for y, mat in ((1.15, mats['accent']), (-1.55, mats['dark'])):
        ml.cylinder(f'band_{y}', (0, y, 0), radius * 1.02, 0.20, mat,
                    vertices=28, collection=coll)
    # Pylon mount + sway braces.
    ml.box('pylon', (0, -0.1, radius + 0.10), (0.16, 1.7, 0.26), mats['dark'],
           bevel=0.04, collection=coll)
    for y in (0.55, -0.75):
        ml.box(f'sway_brace_{y}', (0, y, radius + 0.06), (0.55, 0.10, 0.10),
               mats['steel'], collection=coll)
    # Tail cone + connector.
    ml.cylinder('tail_cone', (0, -length / 2 - 0.18, 0), radius * 0.7, 0.4,
                mats['dark'], radius2=radius * 0.4, vertices=24, collection=coll)
    ml.empty('pylon_anchor', (0, -0.1, radius + 0.24), collection=coll)
    return mats


# ------------------------------------------------- D2 parameterized fleet
# The remaining 14 airframes share one parameterized builder; every type
# gets its own parameter row (fuselage profile, wing planform, tail layout,
# intake style, canopy, paint, special structure from its traits) so no two
# read as a recolour.  Animated part names/pivots follow the D1 convention.
_PROFILES = {
    # (width factors, height factors) nose -> tail, 13 stations.
    'round': ([.02, .20, .36, .54, .70, .84, .94, 1, 1, .97, .91, .82, .76],
              [.02, .22, .40, .58, .74, .88, .96, 1, 1, .96, .90, .82, .76]),
    'stealth': ([.02, .24, .46, .66, .82, .94, 1, 1, .98, .94, .88, .80, .74],
                [.02, .20, .36, .52, .68, .82, .92, .96, .96, .92, .86, .78, .72]),
    'slim': ([.02, .16, .30, .46, .60, .74, .86, .94, .96, .94, .88, .80, .74],
             [.02, .20, .38, .56, .72, .86, .95, 1, 1, .97, .92, .84, .78]),
    'bulky': ([.03, .26, .46, .64, .80, .92, 1, 1, 1, .98, .94, .88, .84],
              [.03, .28, .48, .66, .82, .94, 1, 1, 1, .98, .94, .88, .84]),
    'wedge': ([.02, .30, .52, .70, .84, .94, 1, 1, .99, .96, .92, .86, .82],
              [.02, .12, .22, .34, .46, .58, .68, .76, .80, .82, .80, .76, .72]),
}
_STATIONS = [1.0, .94, .83, .69, .53, .35, .16, -.04, -.27, -.51, -.75, -.93, -1.0]


def _specials(coll, mats, spec, hl):
    """Trait-driven structure: hooks, armour, EW blisters, guns, turrets..."""
    for item in spec.get('special', []):
        # side tags below use r/l via _tag()
        if item == 'tailhook':
            ml.box('arrestor_hook', (0, -hl + 0.42, -0.52), (0.07, 0.9, 0.07),
                   mats['steel'], rot=(math.radians(26), 0, 0), collection=coll)
            ml.box('hook_fairing', (0, -hl + 0.75, -0.40), (0.20, 0.7, 0.16),
                   mats['body'], collection=coll)
        elif item == 'armor':
            for side in (-1, 1):
                ml.box(f'armor_cheek_{'r' if side > 0 else 'l'}', (side * spec['width'] * 0.90, 1.30, -0.02),
                       (0.08, 1.15, 0.48), mats['dark'],
                       rot=(0, 0, side * math.radians(6)), collection=coll)
                ml.box(f'armor_skirt_{'r' if side > 0 else 'l'}', (side * spec['width'] * 0.98, -0.7, -0.28),
                       (0.09, 2.4, 0.55), mats['dark'], collection=coll)
            ml.box('armor_brow', (0, 2.55, 0.52), (0.72, 0.5, 0.10), mats['accent'],
                   rot=(math.radians(24), 0, 0), collection=coll)
        elif item == 'ew':
            for side in (-1, 1):
                ml.sphere(f'ew_blister_{'r' if side > 0 else 'l'}', (side * spec['width'] * 0.95, 0.9, 0.18),
                          (0.16, 0.85, 0.30), mats['dark'], collection=coll)
                ml.box(f'ew_array_{'r' if side > 0 else 'l'}', (side * spec['width'] * 0.98, -1.5, 0.26),
                       (0.05, 0.90, 0.30), mats['dark'], collection=coll)
                ml.fin(f'ew_blade_{'r' if side > 0 else 'l'}', side * 0.30, -2.2, 0.5, -2.35, 0.22,
                       0.42, 0.55, thickness=0.035, mat=mats['dark'], collection=coll)
            ml.sphere('ew_dome', (0, -0.4, 0.70), (0.24, 0.42, 0.16),
                      mats['dark'], collection=coll)
        elif item == 'sensors':
            ml.sphere('sensor_window', (0, 2.95, -0.34), (0.22, 0.40, 0.18),
                      mats['screen'], collection=coll)
            for side in (-1, 1):
                ml.box(f'sensor_strip_{'r' if side > 0 else 'l'}', (side * spec['width'] * 0.9, 1.9, -0.05),
                       (0.05, 1.3, 0.20), mats['dark'], collection=coll)
        elif item == 'rotary_gun':
            ml.cylinder('gun_housing', (0, 3.15, -0.30), 0.20, 0.85, mats['dark'],
                        collection=coll)
            for i in range(7):
                a = 2 * math.pi * i / 6 if i else 0
                r = 0.10 if i else 0.0
                ml.cylinder(f'gun_barrel_{i}', (math.cos(a) * r, 3.75, -0.30 + math.sin(a) * r),
                            0.028, 0.55, mats['steel'], vertices=10, collection=coll)
        elif item == 'gun_port':
            ml.cylinder('gun_port', (-spec['width'] * 0.62, 2.2, 0.26), 0.055, 0.32,
                        mats['dark'], collection=coll)
        elif item == 'turrets':
            for name, y, z in (('dorsal', -0.6, 0.82), ('ventral', 0.9, -0.78),
                               ('tail', -hl + 0.55, 0.30)):
                ml.sphere(f'turret_{name}', (0, y, z), (0.34, 0.42, 0.30),
                          mats['dark'], collection=coll)
                for side in (-1, 1):
                    ml.cylinder(f'turret_{name}_barrel_{side}',
                                (side * 0.13, y - 0.55, z), 0.03, 0.7,
                                mats['steel'], vertices=10, collection=coll)
        elif item == 'refuel_probe':
            ml.cylinder('refuel_probe', (0.34, 3.55, 0.30), 0.028, 0.95,
                        mats['steel'], rot=(math.radians(82), 0, math.radians(-8)),
                        collection=coll)
        elif item == 'chute':
            ml.box('brake_chute', (0, -hl + 0.30, 0.48), (0.34, 0.55, 0.30),
                   mats['accent'], collection=coll)
        elif item == 'bay':
            for side in (-1, 1):
                ml.box(f'bay_door_{'r' if side > 0 else 'l'}', (side * 0.42, -0.35, -spec['height'] * 0.82),
                       (0.72, 2.6, 0.03), mats['dark'], collection=coll)
        elif item == 'spine_tank':
            ml.loft('spine_tank', [(0.7, 0.30, 0.17, 0.66), (-0.8, 0.38, 0.21, 0.64),
                                   (-2.4, 0.34, 0.18, 0.58), (-3.6, 0.20, 0.11, 0.50)],
                    mats['accent'], radial=16, exponent=0.9, collection=coll)


def build_aircraft(coll, spec):
    mats = base_mats(spec['prefix'], spec['body'], spec['accent'],
                     seed=spec['seed'], serrated=spec.get('serrated', False),
                     body_metal=spec.get('metal', 0.42),
                     body_rough=spec.get('rough', 0.42))
    hl, width, height = spec['length'], spec['width'], spec['height']
    wf, hf = _PROFILES[spec.get('profile', 'round')]
    ml.loft('fuselage', [(yf * hl, w * width, h * height, 0.02 * (1 - abs(yf)))
                         for yf, w, h in zip(_STATIONS, wf, hf)],
            mats['body'], radial=spec.get('radial', 20),
            exponent=spec.get('exponent', 0.86),
            flat_bottom=spec.get('flat', 0.0), collection=coll)
    if spec.get('spine', True):
        ml.loft('spine', [(0.55, width * 0.38, 0.15, height * 0.86),
                          (-0.8, width * 0.44, 0.19, height * 0.84),
                          (-2.2, width * 0.40, 0.17, height * 0.80),
                          (-hl + 0.5, width * 0.24, 0.10, height * 0.66)],
                mats['body'], radial=12, exponent=0.9, collection=coll)
    cockpit(coll, mats, canopy_y=spec.get('canopy_y', 1.75),
            canopy_z=spec.get('canopy_z', height * 0.78),
            glass_tint=spec.get('tint', '#7fb6c9'),
            scale=spec.get('canopy_scale', 1.0),
            tandem=spec.get('tandem', False))
    # ---- intakes -------------------------------------------------------
    intake = spec.get('intake', 'side')
    for side in (-1, 1):
        tag = 'r' if side > 0 else 'l'
        if intake == 'side':
            ml.box(f'intake_{tag}', (side * width * 0.98, 0.1, -0.12),
                   (0.42, 2.3, 0.72), mats['body'], bevel=0.09, collection=coll)
            ml.box(f'intake_face_{tag}', (side * width * 0.98, 1.28, -0.12),
                   (0.34, 0.05, 0.58), mats['dark'], collection=coll)
            ml.box(f'intake_lip_{tag}', (side * width * 0.98, 1.30, 0.26),
                   (0.44, 0.08, 0.06), mats['accent'], collection=coll)
        elif intake == 'dsi':
            ml.sphere(f'dsi_bump_{tag}', (side * width * 0.86, 1.05, -0.08),
                      (0.22, 0.80, 0.34), mats['body'], collection=coll)
            ml.box(f'intake_face_{tag}', (side * width * 0.98, 1.45, -0.10),
                   (0.38, 0.05, 0.52), mats['dark'],
                   rot=(0, 0, side * math.radians(10)), collection=coll)
        elif intake == 'cheek':
            ml.box(f'intake_{tag}', (side * width * 0.92, 0.55, -0.02),
                   (0.40, 1.9, 0.66), mats['body'], bevel=0.08,
                   rot=(0, 0, side * math.radians(14)), collection=coll)
            ml.box(f'intake_face_{tag}', (side * width * 1.02, 1.48, 0.06),
                   (0.34, 0.05, 0.52), mats['dark'],
                   rot=(0, 0, side * math.radians(14)), collection=coll)
        elif intake == 'nacelle':
            nx = spec.get('nacelle_x', 1.55)
            ml.loft(f'nacelle_{tag}', [(1.95, 0.30, 0.32, -0.05), (1.55, 0.40, 0.42, -0.05),
                                       (0.2, 0.44, 0.46, -0.05), (-1.6, 0.42, 0.44, -0.05),
                                       (-3.2, 0.36, 0.38, -0.05), (-hl + 0.35, 0.30, 0.32, -0.05)],
                    mats['body'], radial=14, exponent=0.9, collection=coll)
            # loft() is centred on x=0; shift the nacelle outboard.
            nac = bpy.data.objects[f'nacelle_{tag}']
            nac.location.x = side * nx
            ml.torus(f'intake_ring_{tag}', (side * nx, 1.92, -0.05), 0.30, 0.055,
                     mats['accent'], rot=(math.pi / 2, 0, 0), collection=coll)
            ml.cylinder(f'intake_face_{tag}', (side * nx, 1.88, -0.05), 0.27, 0.06,
                        mats['dark'], vertices=18, collection=coll)
    if intake == 'chin':
        ml.box('intake_chin', (0, 0.75, -height * 0.92), (0.78, 1.9, 0.42),
               mats['body'], bevel=0.09, collection=coll)
        ml.box('intake_face', (0, 1.72, -height * 0.92), (0.64, 0.05, 0.32),
               mats['dark'], collection=coll)
    elif intake == 'ventral':
        ml.box('intake_ventral', (0, -0.1, -height * 0.95), (1.15, 2.6, 0.34),
               mats['body'], bevel=0.08, collection=coll)
        ml.box('intake_face', (0, 1.22, -height * 0.95), (0.95, 0.05, 0.26),
               mats['dark'], collection=coll)
    elif intake == 'wedge':
        ml.box('intake_wedge', (0, 0.35, -height * 0.88), (1.25, 2.9, 0.30),
               mats['dark'], rot=(math.radians(-5), 0, 0), collection=coll)
        ml.box('intake_lip', (0, 1.78, -height * 0.72), (1.30, 0.10, 0.08),
               mats['accent'], collection=coll)
    # ---- wings ---------------------------------------------------------
    w = spec['wing']
    span = w['span']
    wing_anim_nodes = {}  # tag -> (node, pivot_x) for sweep/fold
    for side in (-1, 1):
        tag = 'r' if side > 0 else 'l'
        # D7 animation group for this side's outer wing (sweep / fold);
        # aileron and roundel are parented into it below.
        wing_anim = None
        if spec.get('variable_sweep'):
            # Fixed glove + pivot fairing + highly swept outer panel (the
            # schedule mid-position baked in, matching the physics trait).
            ml.wing(f'wing_glove_{tag}', side, 0.95, 2.9, 0.15, 1.7, 1.35,
                    w['z'], thickness=0.15, dihedral=0.01, mat=mats['body'],
                    collection=coll, root_x=0.35)
            ml.cylinder(f'sweep_pivot_{tag}', (side * 1.28, -0.55, w['z']),
                        0.30, 0.20, mats['accent'], rot=(0, 0, 0), vertices=18,
                        collection=coll)
            outer = ml.wing(f'wing_{tag}', side, 0.05, 1.55, -1.95, 0.72,
                            span, w['z'] + 0.02, thickness=0.10,
                            dihedral=w['dihedral'], mat=mats['body'],
                            collection=coll, root_x=1.15)
            # Sweep pivot empty at the existing sweep_pivot fairing centre.
            wing_anim = ml.empty(f'anim_wing_sweep_{tag}',
                                 (side * 1.28, -0.55, w['z']), collection=coll)
            wing_anim_nodes[tag] = (wing_anim, 1.28)
            ml.parent_to(outer, wing_anim)
        elif spec.get('folding'):
            fold_x = span * 0.58
            fold_le = w['root_le'] + (w['tip_le'] - w['root_le']) * 0.58
            fold_chord = w['root_chord'] + (w['tip_chord'] - w['root_chord']) * 0.58
            ml.wing(f'wing_{tag}', side, w['root_le'], w['root_chord'], fold_le,
                    fold_chord, fold_x, w['z'], thickness=w['thickness'],
                    dihedral=w['dihedral'], mat=mats['body'], collection=coll,
                    root_x=w.get('root_x', 0.45))
            outer = ml.wing(f'wing_outer_{tag}', side, fold_le, fold_chord,
                            w['tip_le'], w['tip_chord'], span,
                            w['z'] + w['dihedral'] * fold_x,
                            thickness=w['thickness'] * 0.8,
                            dihedral=w['dihedral'] + 0.05, mat=mats['body'],
                            collection=coll, root_x=fold_x)
            # Fold hinge empty on the fold line (mid-chord, wing height).
            wing_anim = ml.empty(
                f'anim_wing_fold_{tag}',
                (side * fold_x, fold_le - fold_chord / 2,
                 w['z'] + w['dihedral'] * fold_x), collection=coll)
            wing_anim_nodes[tag] = (wing_anim, fold_x)
            ml.parent_to(outer, wing_anim)
            ml.box(f'fold_hinge_{tag}', (side * fold_x, fold_le - fold_chord / 2,
                                         w['z'] + w['dihedral'] * fold_x + 0.05),
                   (0.10, fold_chord * 0.8, 0.06), mats['accent'], collection=coll)
        else:
            ml.wing(f'wing_{tag}', side, w['root_le'], w['root_chord'],
                    w['tip_le'], w['tip_chord'], span, w['z'],
                    thickness=w['thickness'], dihedral=w['dihedral'],
                    mat=mats['body'], collection=coll,
                    root_x=w.get('root_x', 0.45))
        # Aileron / flaperon on the outer trailing edge.
        ail_root_le = w['root_le'] - w['root_chord'] * 0.80
        ail_tip_le = w['tip_le'] - w['tip_chord'] * 0.72
        if spec.get('folding'):
            # Aileron lives entirely outboard of the fold line so it can
            # ride the anim_wing_fold group without straddling the hinge.
            ail_root_x = span * 0.58 + 0.04
            ail_t = ail_root_x / span
        else:
            ail_root_x = span * 0.45
            ail_t = 0.35
        ail = ml.wing(f'anim_aileron_{tag}', side,
                      ail_root_le + (ail_tip_le - ail_root_le) * ail_t, 0.46,
                      ail_tip_le, 0.34, span * 0.99, w['z'] + 0.01,
                      thickness=0.065, dihedral=w['dihedral'],
                      mat=mats['accent'] if spec.get('accent_aileron') else mats['body'],
                      collection=coll, root_x=ail_root_x)
        ml.set_pivot(ail, (side * span * 0.7, (ail_root_le + ail_tip_le) / 2, w['z']))
        if wing_anim is not None:
            ml.parent_to(ail, wing_anim)
        if spec.get('canard'):
            c = spec['canard']
            ml.wing(f'canard_{tag}', side, c[0], c[1], c[2], c[3], c[4],
                    spec.get('canard_z', 0.30), thickness=0.075, dihedral=0.04,
                    mat=mats['body'], collection=coll, root_x=0.32)
        if spec.get('wingtip_rail'):
            ml.box(f'wingtip_rail_{tag}', (side * (span + 0.03),
                                           w['tip_le'] - w['tip_chord'] / 2,
                                           w['z'] + w['dihedral'] * span),
                   (0.10, 1.1, 0.12), mats['steel'], collection=coll)
        if spec.get('roundel', True):
            roundel = ml.cylinder(
                f'roundel_{tag}', (side * span * 0.66, w['tip_le'] + 0.25,
                                   w['z'] + w['dihedral'] * span * 0.66 + 0.075),
                0.23, 0.012, mats['accent'], rot=(0, 0, 0), vertices=20,
                collection=coll, smooth=False)
            if wing_anim is not None:
                ml.parent_to(roundel, wing_anim)
        for i in range(spec.get('pylons', 2)):
            px = span * (0.42 + 0.24 * i)
            py = w['root_le'] + (w['tip_le'] - w['root_le']) * (px / span) - 0.75
            pylon = ml.box(f'pylon_{tag}_{i}', (side * px, py, w['z'] - 0.20),
                           (0.08, 0.95, 0.24), mats['dark'], collection=coll)
            # Pylons outboard of a sweep/fold pivot ride the anim group.
            if tag in wing_anim_nodes and px > wing_anim_nodes[tag][1]:
                ml.parent_to(pylon, wing_anim_nodes[tag][0])
    # ---- tail ----------------------------------------------------------
    tail = spec.get('tail', 'twin')
    fin_h = spec.get('fin_h', 1.5)
    fin_x = spec.get('fin_x', 0.62)
    cant = spec.get('fin_cant', 0.16)
    if tail in ('twin', 'v'):
        for side in (-1, 1):
            tag = 'r' if side > 0 else 'l'
            ml.fin(f'fin_{tag}', side * fin_x, -hl + 2.15, 1.9, -hl + 1.15, 0.92,
                   fin_h, 0.28, thickness=0.09, cant=side * cant,
                   mat=mats['body'], collection=coll)
            rud = ml.fin(f'anim_rudder_{tag}', side * (fin_x + cant * fin_h * 0.8),
                         -hl + 0.55, 0.52, -hl + 0.45, 0.40, fin_h * 0.84, 0.40,
                         thickness=0.06, cant=side * cant,
                         mat=mats['accent'] if spec.get('accent_rudder') else mats['body'],
                         collection=coll)
            ml.set_pivot(rud, (side * (fin_x + cant * fin_h * 0.8), -hl + 0.55, 0.9))
    elif tail in ('single', 't', 'delta'):
        top = fin_h + (0.55 if tail == 't' else 0.0)
        ml.fin('fin', 0, -hl + 2.3, 2.05, -hl + 1.2, 0.95, top, 0.30,
               thickness=0.10, mat=mats['body'], collection=coll)
        # Split rudder keeps the anim_rudder_l/r naming on single-fin types.
        for tag, z0, hh in (('l', 0.42, top * 0.44), ('r', 0.42 + top * 0.46, top * 0.44)):
            rud = ml.fin(f'anim_rudder_{tag}', 0, -hl + 0.58, 0.54, -hl + 0.48,
                         0.42, hh, z0, thickness=0.065,
                         mat=mats['accent'] if spec.get('accent_rudder') else mats['body'],
                         collection=coll)
            ml.set_pivot(rud, (0, -hl + 0.58, z0 + hh / 2))
        ml.box('fin_tip_cap', (0, -hl + 0.95, 0.30 + top + 0.03), (0.14, 0.75, 0.09),
               mats['accent'], collection=coll)
    # Stabilators (or inner elevons on tailless deltas).
    stab_span = spec.get('stab_span', 2.0)
    stab_z = spec.get('stab_z', -0.05)
    if tail == 't':
        stab_z = 0.30 + fin_h + 0.55
    for side in (-1, 1):
        tag = 'r' if side > 0 else 'l'
        if tail in ('none', 'delta'):
            root_le = w['root_le'] - w['root_chord'] * 0.82
            tip_le = w['tip_le'] - w['tip_chord'] * 0.74
            stab = ml.wing(f'anim_stab_{tag}', side, root_le, 0.52,
                           root_le + (tip_le - root_le) * 0.4, 0.44, span * 0.44,
                           w['z'] + 0.01, thickness=0.07, dihedral=w['dihedral'],
                           mat=mats['body'], collection=coll, root_x=0.40)
            ml.set_pivot(stab, (side * span * 0.25, root_le - 0.2, w['z']))
        else:
            stab = ml.wing(f'anim_stab_{tag}', side, -hl + 1.55, 1.30,
                           -hl + 0.78, 0.68, stab_span, stab_z, thickness=0.09,
                           dihedral=spec.get('stab_dihedral', -0.02),
                           mat=mats['body'], collection=coll, root_x=0.38)
            ml.set_pivot(stab, (side * 0.6, -hl + 0.95, stab_z))
    # ---- engines / details / gear --------------------------------------
    for ex in spec.get('engines', [0.36, -0.36]):
        nozzle(coll, mats, ex, y=-hl + 0.12, z=spec.get('nozzle_z', 0.0),
               r=spec.get('nozzle_r', 0.33),
               petals=8,
               square=spec.get('square_nozzle', False))
    ml.cylinder('pitot', (0, hl + 0.28, 0.02), 0.015, 0.58, mats['steel'],
                collection=coll)
    ml.fin('antenna_blade', 0, -0.9, 0.42, -1.05, 0.20, 0.34, height * 0.92,
           thickness=0.035, mat=mats['dark'], collection=coll)
    for side in (-1, 1):
        ml.box(f"formation_light_{'r' if side > 0 else 'l'}", (side * width * 1.02, -0.4, 0.05),
               (0.025, 0.65, 0.05), mats['screen'], collection=coll)
    _specials(coll, mats, spec, hl)
    gear = spec.get('gear', {})
    landing_gear(coll, mats, nose_y=gear.get('nose_y', 2.75),
                 main_y=gear.get('main_y', -0.85),
                 main_x=gear.get('main_x', 1.02),
                 ground_z=gear.get('ground_z', -1.55))
    lights = nav_lights(coll, mats, span + 0.05,
                        w['tip_le'] - w['tip_chord'] / 2,
                        w['z'] + w['dihedral'] * span)
    # Wingtip nav lights ride the sweep/fold group.
    for tag, (node, _pivot_x) in wing_anim_nodes.items():
        ml.parent_to(lights[tag], node)
    return mats


def _fleet(spec):
    return lambda coll: build_aircraft(coll, spec)


# Per-type parameter rows.  Wing tuple order in comments:
# root_le, root_chord, tip_le, tip_chord, half_span, z, thickness, dihedral.
FLEET_SPECS = {
    # Carrier fighter: folding wing, tailhook, twin canted fins, sea grey/teal.
    'pelagia-9': dict(prefix='pelagia', body='#7e939c', accent='#1f6f78', seed=9,
        length=4.5, width=0.80, height=0.68, intake='side', folding=True,
        wing=dict(root_le=0.70, root_chord=2.5, tip_le=-0.80, tip_chord=1.0,
                  span=3.35, z=-0.16, thickness=0.13, dihedral=0.055),
        tail='twin', fin_h=1.45, special=['tailhook', 'gun_port', 'refuel_probe'],
        gear=dict(main_x=1.08)),
    # Heavy blended strike, supercruise: wide flat body, ventral intake, bay.
    'acantha-15': dict(prefix='acantha', body='#5d6a72', accent='#b3542e', seed=15,
        length=4.65, width=1.02, height=0.62, profile='stealth', exponent=0.62,
        flat=0.6, intake='ventral', serrated=True, metal=0.3, rough=0.52,
        wing=dict(root_le=0.95, root_chord=3.3, tip_le=-1.05, tip_chord=1.15,
                  span=3.55, z=-0.14, thickness=0.12, dihedral=0.02, root_x=0.65),
        tail='v', fin_h=1.25, fin_x=0.78, fin_cant=0.34, stab_span=2.2,
        special=['bay', 'sensors'], pylons=3, canopy_y=1.95),
    # High-altitude interceptor: long slim body, big delta-ish wing, single fin.
    'borealis-7': dict(prefix='borealis', body='#93a7b4', accent='#31597e', seed=7,
        length=4.85, width=0.62, height=0.60, profile='slim', intake='cheek',
        wing=dict(root_le=0.55, root_chord=3.1, tip_le=-1.55, tip_chord=0.72,
                  span=2.95, z=-0.20, thickness=0.09, dihedral=0.03),
        tail='single', fin_h=1.65, stab_span=1.75,
        special=['sensors', 'chute'], canopy_y=2.15, canopy_scale=0.92,
        engines=[0.30, -0.30], nozzle_r=0.29),
    # Armoured heavy fighter-bomber: bulky, tandem, armour, many pylons.
    'bastion-99': dict(prefix='bastion', body='#6b7263', accent='#8c3b2a', seed=99,
        length=4.7, width=0.98, height=0.80, profile='bulky', intake='side',
        tandem=True, canopy_y=2.0,
        wing=dict(root_le=0.65, root_chord=2.9, tip_le=-0.95, tip_chord=1.25,
                  span=3.7, z=-0.05, thickness=0.16, dihedral=0.04),
        tail='twin', fin_h=1.6, fin_x=0.72, stab_span=2.3,
        special=['armor', 'gun_port', 'spine_tank'], pylons=3,
        gear=dict(main_x=1.25, ground_z=-1.68), engines=[0.44, -0.44],
        nozzle_r=0.38),
    # Light agile single-engine: chin intake, single fin, bright accent.
    'accipiter-16': dict(prefix='accipiter', body='#8b98a2', accent='#c23b2e', seed=16,
        length=4.35, width=0.62, height=0.62, profile='slim', intake='chin',
        wing=dict(root_le=0.45, root_chord=2.35, tip_le=-0.95, tip_chord=0.82,
                  span=2.85, z=-0.10, thickness=0.10, dihedral=0.05),
        tail='single', fin_h=1.5, stab_span=1.7, wingtip_rail=True,
        accent_rudder=True, special=['gun_port'], engines=[0.0], nozzle_r=0.36,
        canopy_y=1.85, gear=dict(main_x=0.92)),
    # EW penetration: tandem, blisters/arrays, dark plum-grey.
    'revenant-3': dict(prefix='revenant', body='#565d6b', accent='#7a4a8c', seed=3,
        length=4.6, width=0.84, height=0.70, intake='cheek', tandem=True,
        canopy_y=2.05, tint='#9a7fc9',
        wing=dict(root_le=0.60, root_chord=2.7, tip_le=-1.0, tip_chord=0.95,
                  span=3.3, z=-0.12, thickness=0.12, dihedral=0.04),
        tail='twin', fin_h=1.5, special=['ew', 'sensors'], pylons=3),
    # CAS: straight high wing, twin nacelles, armoured tub, rotary cannon, T-tail.
    'brontide-97': dict(prefix='brontide', body='#707a5e', accent='#c8a02e', seed=97,
        length=4.35, width=0.78, height=0.78, profile='bulky', intake='nacelle',
        nacelle_x=1.5, canopy_y=2.15, canopy_scale=0.82, canopy_z=0.62,
        wing=dict(root_le=0.85, root_chord=1.55, tip_le=0.55, tip_chord=1.15,
                  span=3.95, z=0.52, thickness=0.15, dihedral=0.035, root_x=0.4),
        tail='t', fin_h=1.35, stab_span=2.05,
        special=['armor', 'rotary_gun'], pylons=3, roundel=True,
        engines=[1.5, -1.5], nozzle_r=0.30, nozzle_z=-0.05,
        gear=dict(nose_y=2.5, main_y=-0.5, main_x=1.5, ground_z=-1.38)),
    # Stealth air superiority: faceted, DSI, V-tails, square TVC nozzles, bay.
    'aquila-22': dict(prefix='aquila', body='#454b52', accent='#b08a3e', seed=22,
        length=4.6, width=1.05, height=0.60, profile='stealth', exponent=0.55,
        flat=0.75, intake='dsi', serrated=True, metal=0.25, rough=0.56,
        tint='#c9a45c', canopy_y=2.0,
        wing=dict(root_le=1.0, root_chord=3.2, tip_le=-1.2, tip_chord=1.05,
                  span=3.5, z=-0.15, thickness=0.11, dihedral=0.015, root_x=0.7),
        tail='v', fin_h=1.35, fin_x=0.76, fin_cant=0.40, stab_span=2.2,
        square_nozzle=True, special=['bay', 'sensors'], pylons=1),
    # Variable-sweep low-level strike: glove + pivot + swept outer panels.
    'foehn-4': dict(prefix='foehn', body='#7a7f74', accent='#31597e', seed=4,
        length=4.65, width=0.82, height=0.68, intake='side', variable_sweep=True,
        tandem=True, canopy_y=2.1,
        wing=dict(root_le=0.05, root_chord=1.55, tip_le=-1.95, tip_chord=0.72,
                  span=3.45, z=-0.08, thickness=0.10, dihedral=0.03),
        tail='twin', fin_h=1.45, special=['gun_port', 'chute'], pylons=2),
    # Canard-delta supercruise: tailless delta, single fin, elevons.
    'sirocco-8': dict(prefix='sirocco', body='#86939b', accent='#2e6f8e', seed=8,
        length=4.5, width=0.72, height=0.64, intake='side',
        canard=(2.8, 1.0, 2.2, 0.5, 1.5), canard_z=0.34,
        wing=dict(root_le=1.05, root_chord=3.6, tip_le=-1.45, tip_chord=0.85,
                  span=3.15, z=-0.18, thickness=0.11, dihedral=0.025),
        tail='delta', fin_h=1.55, special=['gun_port'], engines=[0.0],
        nozzle_r=0.37, canopy_y=1.95),
    # Hypersonic wedge: flat waverider body, underside intake, small fins.
    'pallas-s': dict(prefix='pallas', body='#4c4f55', accent='#c8552e', seed=12,
        length=4.9, width=1.0, height=0.52, profile='wedge', exponent=0.6,
        flat=0.85, intake='wedge', metal=0.55, rough=0.38, spine=False,
        canopy_y=2.3, canopy_scale=0.8, canopy_z=0.34, tint='#d8b46a',
        wing=dict(root_le=0.9, root_chord=3.4, tip_le=-1.7, tip_chord=0.7,
                  span=2.9, z=-0.22, thickness=0.08, dihedral=0.01, root_x=0.6),
        tail='v', fin_h=0.95, fin_x=0.66, fin_cant=0.45, stab_span=1.8,
        square_nozzle=True, engines=[0.34, -0.34], nozzle_r=0.30,
        special=['sensors'], pylons=1, gear=dict(ground_z=-1.32, main_x=1.1)),
    # Carrier multirole: folding wing, tailhook, canted twin fins, navy blue.
    'vespa-18': dict(prefix='vespa', body='#7d8ea0', accent='#274b73', seed=18,
        length=4.5, width=0.80, height=0.68, intake='cheek', folding=True,
        wing=dict(root_le=0.75, root_chord=2.6, tip_le=-0.85, tip_chord=0.95,
                  span=3.3, z=-0.14, thickness=0.13, dihedral=0.06),
        tail='twin', fin_h=1.5, fin_cant=0.22, accent_rudder=True,
        special=['tailhook', 'gun_port', 'refuel_probe'], gear=dict(main_x=1.1)),
    # High-altitude recon/strike: very long slim body, sensor strips, twin fins.
    'noctua-12': dict(prefix='noctua', body='#3f454d', accent='#8c2f2f', seed=14,
        length=5.0, width=0.66, height=0.62, profile='slim', intake='cheek',
        metal=0.5, rough=0.36, canopy_y=2.45, canopy_scale=0.9,
        wing=dict(root_le=0.35, root_chord=3.2, tip_le=-1.7, tip_chord=0.62,
                  span=2.8, z=-0.18, thickness=0.08, dihedral=0.02),
        tail='twin', fin_h=1.35, fin_x=0.5, stab_span=1.7,
        special=['sensors', 'chute'], engines=[0.28, -0.28], nozzle_r=0.27,
        pylons=1),
    # Four-engine armoured fortress: nacelles, turrets, huge wing, tandem.
    'helios-keep-37': dict(prefix='helios', body='#666e66', accent='#a03a2a', seed=37,
        length=4.85, width=1.05, height=0.92, profile='bulky', intake='nacelle',
        nacelle_x=1.85, tandem=True, canopy_y=2.25, canopy_z=0.72,
        wing=dict(root_le=0.8, root_chord=2.6, tip_le=-0.55, tip_chord=1.5,
                  span=4.35, z=0.28, thickness=0.18, dihedral=0.045, root_x=0.55),
        tail='twin', fin_h=1.7, fin_x=0.85, stab_span=2.6,
        special=['armor', 'turrets', 'spine_tank'], pylons=3,
        engines=[1.85, -1.85, 0.95, -0.95], nozzle_r=0.30, nozzle_z=-0.05,
        gear=dict(nose_y=2.9, main_y=-0.7, main_x=1.85, ground_z=-1.78)),
}



BUILDERS = {
    'crotalus-21': build_crotalus,
    'umbra-35': build_umbra,
    'stellarine17': build_stellarine,
    'bolide88': build_bolide,
    'targeting-pod': build_targeting_pod,
    **{model_id: _fleet(spec) for model_id, spec in FLEET_SPECS.items()},
    # D4: remaining 14 missiles + 4 pods + 16 per-airframe cannons.
    **store_builders.STORE_BUILDERS,
    # D7: first-person cockpit interior (body-origin, layout-aligned).
    'cockpit': cockpit_builders.build_cockpit,
}


def embed_gltf(gltf_path):
    """Inline external .bin / image files as base64 data URIs.

    Blender 5.3 no longer offers GLTF_EMBEDDED, and the repository delivery
    path (GitHub connector snapshot) only carries UTF-8 text, so the shipped
    asset is a single self-contained text .gltf.  GLTFLoader accepts data
    URIs for buffers and images unchanged.
    """
    import base64
    base_dir = os.path.dirname(os.path.abspath(gltf_path))
    with open(gltf_path, 'r', encoding='utf-8') as fh:
        doc = json.load(fh)
    mime = {'.bin': 'application/octet-stream', '.png': 'image/png',
            '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'}
    sidecars = []
    for section in ('buffers', 'images'):
        for item in doc.get(section, []):
            uri = item.get('uri', '')
            if not uri or uri.startswith('data:'):
                continue
            path = os.path.join(base_dir, uri)
            with open(path, 'rb') as fh:
                payload = base64.b64encode(fh.read()).decode('ascii')
            ext = os.path.splitext(uri)[1].lower()
            item['uri'] = f"data:{mime.get(ext, 'application/octet-stream')};base64,{payload}"
            sidecars.append(path)
    with open(gltf_path, 'w', encoding='utf-8') as fh:
        json.dump(doc, fh, separators=(',', ':'))
        fh.write('\n')
    for path in sidecars:
        os.remove(path)


def main():
    opts = args()
    os.makedirs(opts['out'], exist_ok=True)
    os.makedirs(opts['blend_dir'], exist_ok=True)
    report = {}
    for model_id, builder in BUILDERS.items():
        if opts['only'] and opts['only'] != model_id:
            continue
        ml.reset_scene()
        coll = bpy.data.collections.new(model_id)
        bpy.context.scene.collection.children.link(coll)
        builder(coll)
        objects = list(coll.all_objects)
        # Root empty carries the model id; game loader keys off the manifest.
        root = ml.empty(f'root_{model_id}', (0, 0, 0), collection=coll)
        for obj in objects:
            if obj.parent is None:
                ml.parent_to(obj, root)
        bpy.context.view_layer.update()
        blend_path = os.path.join(opts['blend_dir'], f'{model_id}.blend')
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend_path))
        selected = set(coll.all_objects)
        for obj in bpy.context.scene.objects:
            obj.select_set(obj in selected)
        gltf_path = os.path.join(opts['out'], f'{model_id}.gltf')
        bpy.ops.export_scene.gltf(
            filepath=os.path.abspath(gltf_path),
            export_format='GLTF_SEPARATE',
            use_selection=True,
            export_apply=True,
            export_yup=True,
            export_animations=False,
        )
        embed_gltf(gltf_path)
        info = ml.stats(list(coll.all_objects))
        info['bytes'] = os.path.getsize(gltf_path)
        info['blend'] = blend_path
        report[model_id] = info
        print(f'[flagship] {model_id}: {info["triangles"]} tris, '
              f'{info["bytes"]} bytes, size {info["size"]}')
    print('[flagship-report] ' + json.dumps(report))


if __name__ == '__main__':
    main()
