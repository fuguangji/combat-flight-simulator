"""Build the D1 flagship realistic models and export embedded glTF.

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
def cockpit(coll, mats, canopy_y=1.55, canopy_z=0.52, glass_tint='#7fb6c9'):
    """Bubble canopy (hinged), frame, seat, panel, stick, HUD glass."""
    glass = ml.material('canopy_glass', glass_tint, metallic=0.15,
                        roughness=0.06, alpha=0.52)
    frame = mats['dark']
    canopy = ml.loft('anim_canopy', [
        (canopy_y - 1.25, 0.02, 0.02, canopy_z),
        (canopy_y - 1.05, 0.30, 0.30, canopy_z),
        (canopy_y - 0.45, 0.40, 0.44, canopy_z + 0.02),
        (canopy_y + 0.35, 0.38, 0.42, canopy_z + 0.02),
        (canopy_y + 0.95, 0.26, 0.28, canopy_z - 0.04),
        (canopy_y + 1.30, 0.03, 0.03, canopy_z - 0.10),
    ], glass, radial=24, exponent=0.9, collection=coll)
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


def nozzle(coll, mats, x, y=-4.35, z=0.0, r=0.34):
    ml.cylinder(f'nozzle_{x:+.2f}', (x, y + 0.28, z), r, 0.62, mats['nozzle'],
                radius2=r * 0.82, vertices=24, collection=coll)
    ml.cylinder(f'nozzle_inner_{x:+.2f}', (x, y - 0.02, z), r * 0.72, 0.06,
                mats['dark'], vertices=24, collection=coll)
    # Serrated petal ring.
    for i in range(12):
        a = 2 * math.pi * i / 12
        ml.box(f'petal_{x:+.2f}_{i}', (x + math.cos(a) * r * 0.86, y - 0.08,
                                       z + math.sin(a) * r * 0.86),
               (0.13, 0.22, 0.05), mats['nozzle'],
               rot=(0, 0, -a), collection=coll)


def nav_lights(coll, mats, span, y, z):
    ml.sphere('nav_light_l', (-span, y, z), (0.06, 0.06, 0.06), mats['nav_red'],
              collection=coll)
    ml.sphere('nav_light_r', (span, y, z), (0.06, 0.06, 0.06), mats['nav_green'],
              collection=coll)
    ml.sphere('tail_light', (0, -4.5, 0.1), (0.05, 0.05, 0.05), mats['nav_white'],
              collection=coll)


def base_mats(prefix, body_hex, accent_hex, seed, serrated=False,
              body_metal=0.42, body_rough=0.42):
    tex = ml.panel_texture(f'{prefix}_panels', body_hex, accent_hex,
                           seed=seed, serrated=serrated)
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
        ml.sphere(f'dsi_bump_{tag}', (side * 0.95, 1.15, -0.08), (0.34, 0.85, 0.40),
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
    return mats


BUILDERS = {
    'crotalus-21': build_crotalus,
    'umbra-35': build_umbra,
    'stellarine17': build_stellarine,
    'bolide88': build_bolide,
    'targeting-pod': build_targeting_pod,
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
