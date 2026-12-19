"""D7 cockpit asset: physical first-person cockpit interior (id 'cockpit').

Built by build_flagships.py (registered in its BUILDERS dict) and exported
as public/models/cockpit.gltf through the same pipeline as the aircraft.

Coordinate contract (important): geometry is modelled at true game scale
with the origin at the aircraft body origin.  Positions below are written
in game body coordinates (+X forward, +Y up, +Z right, metres) and mapped
to Blender (+Y forward, +X right, +Z up) by B(): body (x, y, z) ->
Blender (z, x, y).  The game loader only rotates the glTF back into body
coordinates (no scaling, no recentring), so every part is placed to align
exactly with the physical control layout in src/cockpit/layout.ts:

    eye point            body [-0.72, 1.05, 0]
    instrument panel     centre [0.86, 0.40, 0], size [0.18, 0.64, 1.48]
    MFD housings         centre x=0.775, y=0.50, z=+/-0.42,
                         size [0.055, 0.30, 0.42]; runtime glass at x=0.744
                         (0.38 x 0.26) -- this asset provides the shell and
                         bezel frame around the glass, never covering it
    side consoles        centre [0.05, 0.145, +/-0.62],
                         size [0.80, 0.05, 0.52] (top face y=0.17, the
                         physical buttons sit on top of it)
    throttle quadrant    base centre [0.05, 0.20, 0.58]
    glareshield          top edge y<=0.78 at x>=0.70 (HUD sightline clear)
    HUD glass            x~0.72, y 0.78..1.08, centred on z=0

Animated / named nodes (all cockpit_* prefixed):
    cockpit_stick        empty, pivot at stick base body [0.02, 0, 0];
                         shaft + grip + buttons parented, grip top y~0.30
    cockpit_throttle     empty, pivot at body [0.05, 0.20, 0.58];
                         lever + grip parented
    cockpit_panel, cockpit_console_l/r, cockpit_mfd_bezel_l/r (empties
    carrying the bezel bars), cockpit_hud_glass, cockpit_hud_projector,
    cockpit_canopy_frame (empty carrying arch/rail segments),
    cockpit_seat_pan / _back / _headrest, cockpit_glareshield, ...

Everything is original fictional game art; no real cockpit is copied.
Budget: <=350 KB, <=14,000 triangles (one 256^2 worn-panel texture).
Detail meshes are merged by parent group / material at the end of the
build (key named nodes stay separate) and UV layers are stripped from
untextured materials, which keeps the embedded-text glTF small.
"""
import math

import bpy
import model_lib as ml
from mathutils import Vector


def B(p):
    """Body (x fwd, y up, z right) -> Blender (X right, Y fwd, Z up)."""
    return (p[2], p[0], p[1])


def _dims(size):
    """Body size [dx, dy, dz] -> Blender dimensions (dz, dx, dy)."""
    return (size[2], size[0], size[1])


def box(coll, name, center, size, mat, bevel=0.0, pitch=0.0, roll=0.0, yaw=0.0):
    """Axis-aligned (or singly-tilted) box in body coordinates.

    pitch rotates about the body Z (right) axis, roll about body X
    (forward), yaw about body Y (up); the cyclic axis mapping carries
    these onto Blender X / Y / Z respectively with the same sign.
    Bevel uses a single segment (ml.box uses two) to hold the byte budget.
    """
    if bevel <= 0:
        return ml.box(name, B(center), _dims(size), mat,
                      rot=(pitch, roll, yaw), collection=coll)
    bpy.ops.mesh.primitive_cube_add(location=B(center),
                                    rotation=(pitch, roll, yaw))
    obj = bpy.context.active_object
    obj.name = name
    obj.dimensions = _dims(size)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    mod = obj.modifiers.new('bevel', 'BEVEL')
    mod.width = bevel
    mod.segments = 1
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    for other in list(obj.users_collection):
        other.objects.unlink(obj)
    coll.objects.link(obj)
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def cyl(coll, name, center, radius, depth, mat, axis='x', vertices=12,
        radius2=None, flat_caps=False):
    """Capped cylinder along a body axis (shared-vertex custom mesh).

    radius is the -axis end, radius2 the +axis end.  No UV layer: these
    parts never carry the panel texture.
    """
    axes = {'x': ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
            'y': ((0, 1, 0), (0, 0, 1), (1, 0, 0)),
            'z': ((0, 0, 1), (1, 0, 0), (0, 1, 0))}
    a, u, v = (Vector(t) for t in axes[axis])
    c = Vector(center)
    r_end = radius if radius2 is None else radius2
    verts = []
    for end, r in ((-1, radius), (1, r_end)):
        for i in range(vertices):
            t = 2 * math.pi * i / vertices
            point = c + a * (end * depth / 2) + (u * math.cos(t)
                                                 + v * math.sin(t)) * r
            verts.append(B(point))
    faces = []
    for i in range(vertices):
        j = (i + 1) % vertices
        faces.append((i, j, vertices + j, vertices + i))
    if flat_caps:
        # Duplicate cap rings so cap normals stay flat while the side
        # shades smooth (bezel discs would otherwise look domed).
        base = len(verts)
        verts.extend(verts[:2 * vertices])
        verts.append(B(c - a * depth / 2))
        verts.append(B(c + a * depth / 2))
        cap_lo, cap_hi = base + 2 * vertices, base + 2 * vertices + 1
        for i in range(vertices):
            j = (i + 1) % vertices
            faces.append((cap_lo, base + j, base + i))
            faces.append((cap_hi, base + vertices + i, base + vertices + j))
    else:
        verts.append(B(c - a * depth / 2))
        verts.append(B(c + a * depth / 2))
        cap_lo, cap_hi = 2 * vertices, 2 * vertices + 1
        for i in range(vertices):
            j = (i + 1) % vertices
            faces.append((cap_lo, j, i))
            faces.append((cap_hi, vertices + i, vertices + j))
    return ml.mesh_object(name, verts, faces, mat, collection=coll)


def tube(coll, name, p1, p2, radius, mat, vertices=8):
    """Open prism segment between two body points (pipes, frame rails).

    Ends are uncapped; every call site hides them inside another part.
    """
    a, b = Vector(p1), Vector(p2)
    axis = (b - a).normalized()
    helper = Vector((0, 1, 0)) if abs(axis.y) < 0.9 else Vector((1, 0, 0))
    u = axis.cross(helper).normalized()
    v = axis.cross(u)
    verts = []
    for point in (a, b):
        for i in range(vertices):
            t = 2 * math.pi * i / vertices
            verts.append(B(point + (u * math.cos(t) + v * math.sin(t)) * radius))
    faces = []
    for i in range(vertices):
        j = (i + 1) % vertices
        faces.append((i, j, vertices + j, vertices + i))
    return ml.mesh_object(name, verts, faces, mat, collection=coll)


def sphere(coll, name, center, scale, mat, segments=14, rings=10):
    return ml.sphere(name, B(center), _dims(scale), mat,
                     segments=segments, rings=rings, collection=coll)


def torus(coll, name, center, major, minor, mat, axis='x',
          major_segments=14, minor_segments=6):
    """Torus whose hole axis runs along the named body axis."""
    rot = {'x': (math.pi / 2, 0, 0), 'y': (0, 0, 0),
           'z': (0, math.pi / 2, 0)}[axis]
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major, minor_radius=minor,
        major_segments=major_segments, minor_segments=minor_segments,
        location=B(center), rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    for other in list(obj.users_collection):
        other.objects.unlink(obj)
    coll.objects.link(obj)
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def _mats():
    tex = ml.panel_texture('cockpit_panels', '#23272c', '#31383f',
                           seed=47, size=256)
    return {
        # Worn dark panel metal (panel / consoles / glareshield / floor).
        'panel_tex': ml.material('cockpit_panel_tex', '#23272c', metallic=0.35,
                                 roughness=0.62, texture=tex),
        'panel': ml.material('cockpit_panel_mat', '#1d2126', metallic=0.4,
                             roughness=0.58),
        'panel_light': ml.material('cockpit_panel_light', '#2c3238',
                                   metallic=0.4, roughness=0.55),
        'black': ml.material('cockpit_black', '#101214', metallic=0.1,
                             roughness=0.78),
        'rubber': ml.material('cockpit_rubber', '#17191c', metallic=0.0,
                              roughness=0.92),
        'steel': ml.material('cockpit_steel', '#8a9298', metallic=0.9,
                             roughness=0.34),
        # Darker than before: playtest recording showed the arch/HUD
        # frame washed to thick light grey against the sky.
        'frame': ml.material('cockpit_frame', '#22262b', metallic=0.5,
                             roughness=0.5),
        # Rear-view mirror face: near-black blue glass, never the pale
        # steel that read as a blank white block in the recording.
        'mirror': ml.material('cockpit_mirror_glass', '#10161d',
                              metallic=0.85, roughness=0.12),
        'compass': ml.material('cockpit_compass_face', '#1d2a38',
                               metallic=0.2, roughness=0.35),
        'seat': ml.material('cockpit_seat_fabric', '#3d4a3a', metallic=0.0,
                            roughness=0.95),
        'seat_dark': ml.material('cockpit_seat_dark', '#2c362c', metallic=0.0,
                                 roughness=0.95),
        'harness': ml.material('cockpit_harness', '#7a6f42', metallic=0.0,
                               roughness=0.9),
        'red': ml.material('cockpit_red', '#a8231c', metallic=0.2,
                           roughness=0.5),
        'yellow': ml.material('cockpit_yellow', '#d8a41e', metallic=0.15,
                              roughness=0.55),
        'olive': ml.material('cockpit_olive', '#4a5540', metallic=0.2,
                             roughness=0.8),
        'placard': ml.material('cockpit_placard', '#c9c4b4', metallic=0.05,
                               roughness=0.7),
        'amber': ml.material('cockpit_amber', '#3a2408', metallic=0.1,
                             roughness=0.4, emission_hex='#ff9a1e',
                             emission_strength=0.9),
        'green_lamp': ml.material('cockpit_green_lamp', '#0a2a14',
                                  metallic=0.1, roughness=0.4,
                                  emission_hex='#2eff7a',
                                  emission_strength=0.8),
        'hud_glass': ml.material('cockpit_hud_glass_mat', '#9fd8c8',
                                 metallic=0.0, roughness=0.06, alpha=0.16),
        'lens': ml.material('cockpit_lens', '#123528', metallic=0.2,
                            roughness=0.15, emission_hex='#1d7a5f',
                            emission_strength=0.8),
    }


def _panel(coll, m):
    """Instrument panel, glareshield, MFD bezels, centre-column backing."""
    # Main panel: exact layout box (front face x=0.77, top y=0.72).
    box(coll, 'cockpit_panel', [0.86, 0.40, 0], [0.18, 0.64, 1.48],
        m['panel_tex'])
    # Face plate layer (front x=0.7625, behind every runtime control).
    box(coll, 'cockpit_panel_face', [0.77, 0.40, 0], [0.015, 0.58, 1.40],
        m['panel'])
    # Angled lower kick panel below the switch bank / weapon row.
    box(coll, 'cockpit_panel_kick', [0.82, -0.04, 0], [0.20, 0.22, 1.24],
        m['panel'], pitch=0.16)
    # Wrap-around side cheeks.
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_panel_cheek_{tag}', [0.80, 0.38, side * 0.77],
            [0.30, 0.60, 0.06], m['panel'], yaw=-side * 0.30)
        for i in range(3):
            box(coll, f'cockpit_louvre_{tag}_{i}',
                [0.72, 0.58 - i * 0.07, side * 0.80], [0.16, 0.018, 0.02],
                m['black'], yaw=-side * 0.30)
    # Glareshield shelf: x 0.70..1.06, top y=0.78 (sightline contract).
    box(coll, 'cockpit_glareshield', [0.88, 0.75, 0], [0.36, 0.06, 1.34],
        m['panel_tex'])
    cyl(coll, 'cockpit_glareshield_lip', [0.705, 0.745, 0], 0.032, 1.30,
        m['rubber'], axis='z', vertices=12)
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_glareshield_seam_{tag}', [0.88, 0.779, side * 0.34],
            [0.32, 0.003, 0.015], m['black'])
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_glareshield_bracket_{tag}',
            [0.86, 0.70, side * 0.64], [0.30, 0.05, 0.05], m['frame'])
        # Warning placards on the lip, clear of the HUD centre.
        box(coll, f'cockpit_warning_placard_{tag}', [0.688, 0.715, side * 0.45],
            [0.01, 0.025, 0.12], m['placard'])
    # Caution / advisory lamps along the panel top edge (above the MFDs).
    for i, z in enumerate((-0.30, -0.15, 0.0, 0.15, 0.30)):
        box(coll, f'cockpit_caution_lamp_{i}', [0.758, 0.695, z],
            [0.014, 0.028, 0.09],
            m['amber'] if i % 2 else m['green_lamp'])
    # Centre-column backing plate + bezel rings behind runtime knobs/dials.
    box(coll, 'cockpit_centre_plate', [0.768, 0.50, 0], [0.012, 0.44, 0.32],
        m['panel_light'])
    for i, (y, z) in enumerate(((0.60, -0.115), (0.60, 0.115), (0.40, -0.115))):
        cyl(coll, f'cockpit_dial_bezel_{i}', [0.756, y, z], 0.045, 0.01,
            m['black'], axis='x', vertices=16, flat_caps=True)
    for i, y in enumerate((0.60, 0.49, 0.38)):
        cyl(coll, f'cockpit_knob_bezel_{i}', [0.758, y, 0], 0.039, 0.01,
            m['black'], axis='x', vertices=16, flat_caps=True)
    # MFD shells + bezel frames around the runtime glass (x=0.744,
    # 0.38 wide x 0.26 high).  Bezel bars sit outside the glass area with
    # their front lip at x=0.74; the centre stays open for the glass.
    for side, tag in ((-1, 'l'), (1, 'r')):
        cz = side * 0.42
        box(coll, f'cockpit_mfd_shell_{tag}', [0.79, 0.50, cz],
            [0.05, 0.32, 0.44], m['panel'])
        bezel = ml.empty(f'cockpit_mfd_bezel_{tag}', B([0.755, 0.50, cz]),
                         collection=coll)
        bars = [
            box(coll, f'cockpit_mfd_bezel_{tag}_top', [0.755, 0.64, cz],
                [0.03, 0.02, 0.42], m['black']),
            box(coll, f'cockpit_mfd_bezel_{tag}_bottom', [0.755, 0.36, cz],
                [0.03, 0.02, 0.42], m['black']),
            box(coll, f'cockpit_mfd_bezel_{tag}_inner',
                [0.755, 0.50, cz - side * 0.20], [0.03, 0.26, 0.02],
                m['black']),
            box(coll, f'cockpit_mfd_bezel_{tag}_outer',
                [0.755, 0.50, cz + side * 0.20], [0.03, 0.26, 0.02],
                m['black']),
        ]
        for i, (dy, dz) in enumerate(((0.14, -0.20), (0.14, 0.20),
                                      (-0.14, -0.20), (-0.14, 0.20))):
            bars.append(cyl(coll, f'cockpit_mfd_screw_{tag}_{i}',
                            [0.738, 0.50 + dy, cz + dz], 0.006, 0.008,
                            m['mirror'], axis='x', vertices=6))
        # Softkey bumps: row under the glass + outboard rail behind the
        # runtime softkey column (keys float at x=0.72, rail front x=0.76).
        for i in range(5):
            bars.append(box(coll, f'cockpit_mfd_softkey_{tag}_{i}',
                            [0.7525, 0.325, cz + (i - 2) * 0.082],
                            [0.025, 0.03, 0.05], m['panel_light']))
        bars.append(box(coll, f'cockpit_mfd_softkey_rail_{tag}',
                        [0.7675, 0.50, cz + side * 0.24],
                        [0.015, 0.34, 0.07], m['panel_light']))
        for bar in bars:
            ml.parent_to(bar, bezel)


def _hud(coll, m):
    """HUD combiner glass + frame + projector on the glareshield."""
    # Glass: x~0.72, y 0.79..1.03, slight forward rake at the top.
    # Slimmer than the first cut: the recording showed a thick grey
    # rectangle dominating the centre view, unlike a real combiner.
    # No top bar (frameless top edge, common on real HUDs); posts and
    # bottom bar are thin dark tubes.
    box(coll, 'cockpit_hud_glass', [0.72, 0.91, 0], [0.006, 0.24, 0.28],
        m['hud_glass'], pitch=-0.08)
    for side, tag in ((-1, 'l'), (1, 'r')):
        tube(coll, f'cockpit_hud_post_{tag}', [0.708, 0.79, side * 0.145],
             [0.728, 1.03, side * 0.145], 0.0055, m['frame'], vertices=8)
        box(coll, f'cockpit_hud_mount_{tag}', [0.74, 0.765, side * 0.135],
            [0.12, 0.035, 0.03], m['frame'])
    tube(coll, 'cockpit_hud_bottom_bar', [0.708, 0.79, -0.145],
         [0.708, 0.79, 0.145], 0.0055, m['frame'], vertices=8)
    # Projector housing sitting on the glareshield (top y=0.78).
    projector = box(coll, 'cockpit_hud_projector', [0.94, 0.80, 0],
                    [0.24, 0.045, 0.26], m['panel'])
    lens = tube(coll, 'cockpit_hud_lens', [0.90, 0.82, 0], [0.845, 0.855, 0],
                0.055, m['black'], vertices=10)
    lens_glass = tube(coll, 'cockpit_hud_lens_glass', [0.848, 0.852, 0],
                      [0.838, 0.86, 0], 0.044, m['lens'], vertices=10)
    ml.parent_to(lens, projector)
    ml.parent_to(lens_glass, projector)
    for side, tag in ((-1, 'l'), (1, 'r')):
        for i in range(3):
            box(coll, f'cockpit_hud_vent_{tag}_{i}',
                [0.88 + i * 0.06, 0.80, side * 0.132], [0.03, 0.02, 0.006],
                m['black'])
    # Standby compass left of the projector, clear of the centre
    # sightline.  Was a plain black sphere (r=0.045) that read as an
    # unexplained black ball on the glareshield in the recording;
    # now smaller, in a housing, with a pale equator band and
    # cardinal ticks so it reads as a compass ball.
    sphere(coll, 'cockpit_compass', [0.84, 0.812, -0.38],
           (0.033, 0.033, 0.033), m['compass'], segments=14, rings=10)
    torus(coll, 'cockpit_compass_band', [0.84, 0.812, -0.38], 0.0335,
          0.0035, m['placard'], axis='y', major_segments=20,
          minor_segments=6)
    for i, (dx, dz) in enumerate(((0.033, 0), (-0.033, 0),
                                  (0, 0.033), (0, -0.033))):
        box(coll, f'cockpit_compass_tick_{i}',
            [0.84 + dx, 0.812, -0.38 + dz], [0.008, 0.014, 0.008],
            m['placard'])
    cyl(coll, 'cockpit_compass_housing', [0.84, 0.782, -0.38], 0.038,
        0.02, m['frame'], axis='y', vertices=14)
    box(coll, 'cockpit_compass_mount', [0.84, 0.768, -0.38],
        [0.05, 0.016, 0.05], m['frame'])


def _consoles(coll, m):
    """Side consoles (exact layout top plates) + bodies and details."""
    for side, tag in ((-1, 'l'), (1, 'r')):
        cz = side * 0.62
        # Top plate: exact layout box, top face y=0.17.
        box(coll, f'cockpit_console_{tag}', [0.05, 0.145, cz],
            [0.80, 0.05, 0.52], m['panel_tex'])
        # Body below the plate and the sloped front face.
        box(coll, f'cockpit_console_body_{tag}', [0.05, 0.0, side * 0.64],
            [0.76, 0.24, 0.44], m['panel'], bevel=0.03)
        box(coll, f'cockpit_console_front_{tag}', [0.47, 0.02, cz],
            [0.10, 0.26, 0.50], m['panel'], pitch=-0.35)
        # Shelf bridging console front to the panel (stops at x=0.68,
        # clear of the weapon row at x=0.695..0.745).
        box(coll, f'cockpit_console_shelf_{tag}', [0.56, 0.10, cz],
            [0.24, 0.04, 0.50], m['panel_tex'])
        # Placard strips on the centre spine between the button rows.
        if tag == 'l':
            box(coll, 'cockpit_console_placard_l', [0.05, 0.172, cz],
                [0.62, 0.004, 0.07], m['panel_light'])
        else:
            box(coll, 'cockpit_console_placard_r_front', [0.36, 0.172, cz],
                [0.14, 0.004, 0.07], m['panel_light'])
            box(coll, 'cockpit_console_placard_r_rear', [-0.26, 0.172, cz],
                [0.16, 0.004, 0.07], m['panel_light'])
        # Circuit-breaker dots on the sloped front face.
        for i in range(6):
            cyl(coll, f'cockpit_breaker_{tag}_{i}',
                [0.515, 0.06, cz + (i - 2.5) * 0.07], 0.011, 0.02,
                m['black'], axis='x', vertices=6)
    # Switch guards (inverted-U hoops) over the left console centre spine,
    # between the radar row (z=-0.50) and the pod row (z=-0.74).
    for i, gx in enumerate((0.28, 0.08, -0.12)):
        for side in (-1, 1):
            tube(coll, f'cockpit_switch_guard_{i}_{side}',
                 [gx, 0.17, -0.62 + side * 0.035],
                 [gx, 0.235, -0.62 + side * 0.035], 0.006, m['steel'],
                 vertices=8)
        tube(coll, f'cockpit_switch_guard_{i}_bar', [gx, 0.235, -0.655],
             [gx, 0.235, -0.585], 0.006, m['steel'], vertices=8)
    # Map case on the left console rear, checklist card on the right wall.
    box(coll, 'cockpit_map_case', [-0.28, 0.20, -0.62], [0.16, 0.06, 0.30],
        m['olive'])
    box(coll, 'cockpit_checklist', [0.30, 0.32, 0.862], [0.16, 0.20, 0.012],
        m['placard'])


def _stick(coll, m):
    """Centre stick: cockpit_stick pivot at the base, grip top y~0.30."""
    box(coll, 'cockpit_stick_base', [0.02, -0.01, 0], [0.22, 0.03, 0.22],
        m['panel'])
    cyl(coll, 'cockpit_stick_boot', [0.02, 0.03, 0], 0.075, 0.06,
        m['rubber'], axis='y', vertices=16, radius2=0.045)
    cyl(coll, 'cockpit_stick_boot_ring_0', [0.02, 0.032, 0], 0.064, 0.012,
        m['black'], axis='y', vertices=12)
    cyl(coll, 'cockpit_stick_boot_ring_1', [0.02, 0.052, 0], 0.054, 0.012,
        m['black'], axis='y', vertices=12)
    stick = ml.empty('cockpit_stick', B([0.02, 0.0, 0]), collection=coll)
    parts = [
        tube(coll, 'cockpit_stick_shaft', [0.02, 0.02, 0], [-0.005, 0.20, 0],
             0.021, m['frame'], vertices=10),
        box(coll, 'cockpit_stick_grip', [-0.01, 0.25, 0], [0.07, 0.10, 0.055],
            m['black'], bevel=0.02, pitch=0.22),
        # Trigger on the front face, hat switch + buttons on top/side.
        box(coll, 'cockpit_stick_trigger', [0.028, 0.265, 0],
            [0.018, 0.045, 0.02], m['red'], pitch=0.22),
        cyl(coll, 'cockpit_stick_hat', [-0.022, 0.302, 0.014], 0.014, 0.016,
            m['panel_light'], axis='y', vertices=8),
        cyl(coll, 'cockpit_stick_button', [-0.005, 0.298, -0.016], 0.009,
            0.014, m['red'], axis='y', vertices=8),
        cyl(coll, 'cockpit_stick_pinky', [0.005, 0.215, 0.032], 0.009, 0.016,
            m['panel_light'], axis='z', vertices=8),
    ]
    for part in parts:
        ml.parent_to(part, stick)


def _throttle(coll, m):
    """Throttle quadrant on the right console + cockpit_throttle lever."""
    # Quadrant base plate on the console top (top face y=0.20).
    box(coll, 'cockpit_throttle_base', [0.05, 0.185, 0.58],
        [0.40, 0.03, 0.16], m['panel'])
    box(coll, 'cockpit_throttle_slot', [0.05, 0.201, 0.58],
        [0.30, 0.004, 0.035], m['black'])
    for side, tag in ((-1, 'inner'), (1, 'outer')):
        box(coll, f'cockpit_throttle_rail_{tag}', [0.05, 0.20, 0.58 + side * 0.06],
            [0.36, 0.025, 0.02], m['frame'])
    for i in range(4):
        box(coll, f'cockpit_throttle_detent_{i}', [-0.08 + i * 0.085, 0.216, 0.64],
            [0.03, 0.008, 0.02], m['steel'])
    # Detent placard beside the slot.
    box(coll, 'cockpit_throttle_placard', [0.05, 0.202, 0.505],
        [0.30, 0.004, 0.03], m['placard'])
    throttle = ml.empty('cockpit_throttle', B([0.05, 0.20, 0.58]),
                        collection=coll)
    parts = [
        tube(coll, 'cockpit_throttle_lever', [0.05, 0.20, 0.58],
             [0.03, 0.30, 0.58], 0.016, m['steel'], vertices=10),
        box(coll, 'cockpit_throttle_grip', [0.03, 0.315, 0.58],
            [0.16, 0.05, 0.07], m['black'], bevel=0.02),
        box(coll, 'cockpit_throttle_finger_lift', [0.09, 0.282, 0.58],
            [0.07, 0.014, 0.05], m['frame']),
        cyl(coll, 'cockpit_throttle_button', [0.085, 0.345, 0.58], 0.011,
            0.014, m['red'], axis='y', vertices=8),
        cyl(coll, 'cockpit_throttle_hat', [-0.02, 0.345, 0.58], 0.013, 0.014,
            m['panel_light'], axis='y', vertices=8),
    ]
    for part in parts:
        ml.parent_to(part, throttle)


def _seat(coll, m):
    """Ejection seat behind/below the eye point (x~-0.62..-1.0)."""
    box(coll, 'cockpit_seat_pan', [-0.80, 0.0, 0], [0.44, 0.11, 0.48],
        m['seat'], bevel=0.04)
    box(coll, 'cockpit_seat_shell', [-0.80, -0.08, 0], [0.46, 0.06, 0.50],
        m['frame'])
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_seat_bolster_{tag}', [-0.82, 0.06, side * 0.25],
            [0.40, 0.10, 0.08], m['seat_dark'], bevel=0.03)
        box(coll, f'cockpit_seat_rail_{tag}', [-0.85, -0.20, side * 0.18],
            [0.30, 0.22, 0.05], m['steel'])
    # Backrest reclined 8 degrees; top stays at x~-1.0, clear of the eye.
    box(coll, 'cockpit_seat_back', [-0.94, 0.52, 0], [0.13, 0.95, 0.50],
        m['seat_dark'], bevel=0.03, pitch=0.14)
    box(coll, 'cockpit_seat_cushion_lower', [-0.865, 0.32, 0],
        [0.06, 0.42, 0.44], m['seat'], bevel=0.03, pitch=0.14)
    box(coll, 'cockpit_seat_cushion_upper', [-0.925, 0.72, 0],
        [0.06, 0.36, 0.44], m['seat'], bevel=0.03, pitch=0.14)
    box(coll, 'cockpit_seat_headrest', [-0.99, 1.10, 0], [0.16, 0.26, 0.34],
        m['seat_dark'], bevel=0.04, pitch=0.14)
    box(coll, 'cockpit_seat_parachute', [-1.09, 1.08, 0], [0.08, 0.30, 0.38],
        m['olive'], bevel=0.03, pitch=0.14)
    # Harness: shoulder straps, chest strap, lap straps, buckle.
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_harness_shoulder_{tag}', [-0.845, 0.68, side * 0.13],
            [0.025, 0.62, 0.09], m['harness'], pitch=0.14)
        box(coll, f'cockpit_harness_lap_{tag}', [-0.72, 0.07, side * 0.14],
            [0.30, 0.02, 0.09], m['harness'], yaw=-side * 0.35)
    box(coll, 'cockpit_harness_chest', [-0.83, 0.78, 0], [0.025, 0.07, 0.36],
        m['harness'], pitch=0.14)
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_harness_adjuster_{tag}', [-0.83, 0.55, side * 0.13],
            [0.035, 0.06, 0.10], m['steel'], pitch=0.14)
    box(coll, 'cockpit_harness_buckle', [-0.66, 0.08, 0], [0.07, 0.03, 0.09],
        m['steel'])
    # Ejection pull handle between the knees, striped yellow/black.
    torus(coll, 'cockpit_ejection_handle', [-0.60, -0.04, 0], 0.055, 0.013,
          m['yellow'], axis='x')
    for i, dy in enumerate((-0.055, 0.0, 0.055)):
        box(coll, f'cockpit_ejection_stripe_{i}', [-0.60, -0.04 + dy, 0],
            [0.03, 0.02, 0.028], m['black'])
    box(coll, 'cockpit_ejection_mount', [-0.63, -0.04, 0], [0.05, 0.05, 0.06],
        m['frame'])
    # Survival kit under the pan front + seat actuator behind the back.
    box(coll, 'cockpit_seat_kit', [-0.62, -0.16, 0], [0.18, 0.14, 0.36],
        m['olive'])
    tube(coll, 'cockpit_seat_actuator', [-1.05, -0.25, 0], [-1.02, 0.45, 0],
         0.035, m['steel'], vertices=10)


def _canopy_frame(coll, m):
    """Canopy arches, side rails and windscreen posts (no central post)."""
    frame = ml.empty('cockpit_canopy_frame', (0, 0, 0), collection=coll)
    parts = []

    def arch(name, x, base_y, top_y, half_w):
        """Rectangular-section arc (one mesh, flat shaded)."""
        stations = []
        for i in range(17):
            z = -half_w + 2 * half_w * i / 16
            y = base_y + (top_y - base_y) * math.sqrt(
                max(0.0, 1 - (z / half_w) ** 2))
            stations.append(Vector((x, y, z)))
        verts, faces = [], []
        for i, point in enumerate(stations):
            lo = stations[max(i - 1, 0)]
            hi = stations[min(i + 1, len(stations) - 1)]
            tangent = (hi - lo).normalized()
            radial = Vector((0, -tangent.z, tangent.y)).normalized()
            if radial.y < 0:
                radial = -radial
            for dx, dr in ((-0.017, -0.017), (0.017, -0.017),
                           (0.017, 0.017), (-0.017, 0.017)):
                verts.append(B(point + Vector((dx, 0, 0)) + radial * dr))
        for i in range(len(stations) - 1):
            for k in range(4):
                k2 = (k + 1) % 4
                faces.append((4 * i + k, 4 * i + k2,
                              4 * i + 4 + k2, 4 * i + 4 + k))
        faces.append((3, 2, 1, 0))
        last = 4 * (len(stations) - 1)
        faces.append((last, last + 1, last + 2, last + 3))
        parts.append(ml.mesh_object(name, verts, faces, m['frame'],
                                    smooth=False, collection=coll))
        return [list(point) for point in stations]

    front = arch('cockpit_canopy_arch_front', 0.98, 0.58, 1.44, 0.84)
    rear = arch('cockpit_canopy_arch_rear', -1.22, 0.55, 1.40, 0.86)
    for side, tag in ((-1, 'l'), (1, 'r')):
        # Sill rail + upper side rail joining the arches.
        parts.append(tube(coll, f'cockpit_canopy_sill_{tag}',
                          [1.0, 0.58, side * 0.84], [-1.25, 0.56, side * 0.86],
                          0.02, m['frame'], vertices=8))
        # Windscreen post from the glareshield corner up to the front arch.
        post_top = front[2] if side < 0 else front[14]
        parts.append(tube(coll, f'cockpit_windscreen_post_{tag}',
                          [0.88, 0.74, side * 0.60], post_top, 0.016,
                          m['frame'], vertices=8))
        # Canopy latch handle on the sill.
        parts.append(box(coll, f'cockpit_canopy_latch_{tag}',
                         [-0.15, 0.60, side * 0.82], [0.12, 0.03, 0.04],
                         m['yellow']))
        # Rear-view mirror on the front arch, clear of the centre view.
        parts.append(tube(coll, f'cockpit_mirror_arm_{tag}',
                          [0.98, 1.36, side * 0.34], [0.96, 1.30, side * 0.38],
                          0.01, m['frame'], vertices=6))
        parts.append(box(coll, f'cockpit_mirror_{tag}', [0.96, 1.29, side * 0.38],
                         [0.025, 0.075, 0.135], m['frame'], yaw=-side * 0.3))
        parts.append(box(coll, f'cockpit_mirror_glass_{tag}',
                         [0.945, 1.29, side * 0.38], [0.008, 0.06, 0.12],
                         m['steel'], yaw=-side * 0.3))
    for part in parts:
        ml.parent_to(part, frame)


def _tub(coll, m):
    """Floor, side walls, bulkheads, pedals, pipes and stowage."""
    box(coll, 'cockpit_floor', [-0.05, -0.30, 0], [2.30, 0.05, 1.76],
        m['panel_tex'])
    box(coll, 'cockpit_tunnel', [0.02, -0.16, 0], [0.62, 0.24, 0.34],
        m['panel'], bevel=0.03)
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_wall_{tag}', [-0.10, 0.12, side * 0.90],
            [2.35, 0.84, 0.06], m['panel'])
        box(coll, f'cockpit_wall_sill_{tag}', [-0.10, 0.56, side * 0.88],
            [2.35, 0.05, 0.10], m['frame'])
        for i, rx in enumerate((-0.9, -0.3, 0.3, 0.8)):
            box(coll, f'cockpit_wall_rib_{tag}_{i}', [rx, 0.10, side * 0.862],
                [0.05, 0.75, 0.03], m['panel_light'])
            box(coll, f'cockpit_wall_rib_ext_{tag}_{i}',
                [rx, 0.10, side * 0.935], [0.06, 0.78, 0.03],
                m['panel_light'])
        box(coll, f'cockpit_wall_stringer_{tag}', [-0.10, 0.05, side * 0.935],
            [2.30, 0.06, 0.03], m['panel_light'])
        # Heel plate in front of each pedal.
        box(coll, f'cockpit_heel_plate_{tag}', [0.48, -0.27, side * 0.17],
            [0.34, 0.015, 0.20], m['steel'])
    box(coll, 'cockpit_bulkhead_front', [1.02, 0.21, 0], [0.08, 1.02, 1.80],
        m['panel'])
    box(coll, 'cockpit_bulkhead_rear', [-1.28, 0.35, 0], [0.07, 1.30, 1.80],
        m['panel'])
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_bulkhead_plate_{tag}', [1.065, 0.25, side * 0.45],
            [0.02, 0.70, 0.70], m['panel_light'])
        box(coll, f'cockpit_floor_strip_{tag}', [0.20, -0.271, side * 0.45],
            [0.70, 0.006, 0.09], m['rubber'])
    # Rudder pedals with toe bars and linkage arms.
    cyl(coll, 'cockpit_pedal_bar', [0.42, -0.26, 0], 0.02, 0.55,
        m['steel'], axis='z', vertices=8)
    for side, tag in ((-1, 'l'), (1, 'r')):
        box(coll, f'cockpit_pedal_{tag}', [0.58, -0.02, side * 0.17],
            [0.04, 0.26, 0.16], m['black'], pitch=-0.5)
        tube(coll, f'cockpit_pedal_toe_{tag}', [0.63, 0.09, side * 0.17 - 0.07],
             [0.63, 0.09, side * 0.17 + 0.07], 0.012, m['steel'], vertices=8)
        tube(coll, f'cockpit_pedal_arm_{tag}', [0.42, -0.26, side * 0.17],
             [0.56, -0.10, side * 0.17], 0.014, m['frame'], vertices=8)
    # Pipe runs along both walls with a drop bend at the front bulkhead.
    tube(coll, 'cockpit_pipe_l_0', [0.95, 0.38, -0.84], [-1.20, 0.38, -0.84],
         0.022, m['steel'], vertices=8)
    tube(coll, 'cockpit_pipe_l_1', [0.95, 0.30, -0.845], [-1.20, 0.30, -0.845],
         0.016, m['olive'], vertices=8)
    tube(coll, 'cockpit_pipe_l_drop', [0.95, 0.38, -0.84], [0.98, 0.05, -0.84],
         0.022, m['steel'], vertices=8)
    tube(coll, 'cockpit_pipe_r_0', [0.95, 0.36, 0.84], [-1.20, 0.36, 0.84],
         0.02, m['steel'], vertices=8)
    tube(coll, 'cockpit_cable_r', [0.95, 0.27, 0.845], [-1.20, 0.27, 0.845],
         0.028, m['rubber'], vertices=8)
    for i, px in enumerate((-0.8, -0.1, 0.6)):
        cyl(coll, f'cockpit_pipe_clamp_l_{i}', [px, 0.38, -0.84], 0.028,
            0.025, m['frame'], axis='x', vertices=10)
        cyl(coll, f'cockpit_pipe_clamp_r_{i}', [px, 0.36, 0.84], 0.026,
            0.025, m['frame'], axis='x', vertices=10)
    # Circuit-breaker panel on the right wall, oxygen bottle, extinguisher.
    box(coll, 'cockpit_breaker_panel', [-0.75, 0.30, 0.862],
        [0.42, 0.30, 0.015], m['panel_light'])
    for row in range(3):
        box(coll, f'cockpit_breaker_row_{row}', [-0.75, 0.22 + row * 0.08, 0.85],
            [0.36, 0.035, 0.015], m['black'])
        for col in range(6):
            cyl(coll, f'cockpit_breaker_dot_{row}_{col}',
                [-0.90 + col * 0.06, 0.22 + row * 0.08, 0.84], 0.008, 0.018,
                m['steel'], axis='z', vertices=6)
    cyl(coll, 'cockpit_oxygen_bottle', [-1.15, 0.15, 0.55], 0.09, 0.50,
        m['olive'], axis='y', vertices=10)
    cyl(coll, 'cockpit_oxygen_valve', [-1.15, 0.44, 0.55], 0.03, 0.08,
        m['steel'], axis='y', vertices=8)
    cyl(coll, 'cockpit_extinguisher', [-0.55, -0.12, -0.48], 0.05, 0.28,
        m['red'], axis='y', vertices=8)
    cyl(coll, 'cockpit_extinguisher_top', [-0.55, 0.05, -0.48], 0.018, 0.06,
        m['steel'], axis='y', vertices=8)
    # Oxygen hose from the left wall run down to the seat connector.
    tube(coll, 'cockpit_oxygen_hose_0', [0.20, 0.34, -0.84],
         [-0.30, 0.18, -0.70], 0.018, m['rubber'], vertices=8)
    tube(coll, 'cockpit_oxygen_hose_1', [-0.30, 0.18, -0.70],
         [-0.62, 0.10, -0.42], 0.018, m['rubber'], vertices=8)
    cyl(coll, 'cockpit_oxygen_connector', [-0.64, 0.10, -0.40], 0.028, 0.05,
        m['steel'], axis='z', vertices=8)
    # Canopy jettison handle on the right wall.
    torus(coll, 'cockpit_jettison_handle', [0.62, 0.32, 0.845], 0.045, 0.011,
          m['yellow'], axis='z')
    box(coll, 'cockpit_jettison_placard', [0.62, 0.44, 0.862],
        [0.16, 0.05, 0.012], m['placard'])


# Key nodes that stay separate meshes; everything else merges.
_KEEP = {
    'cockpit_panel', 'cockpit_glareshield', 'cockpit_console_l',
    'cockpit_console_r', 'cockpit_mfd_shell_l', 'cockpit_mfd_shell_r',
    'cockpit_hud_glass', 'cockpit_hud_projector', 'cockpit_throttle_base',
    'cockpit_seat_pan', 'cockpit_seat_back', 'cockpit_seat_headrest',
}


def _merge(objs, name):
    """Join meshes into one object (world transforms preserved)."""
    if len(objs) < 2:
        if objs:
            objs[0].name = name
        return objs[0] if objs else None
    # Prefer an unrotated active object so the merged node stays clean.
    objs = sorted(objs, key=lambda o: sum(abs(v) for v in o.rotation_euler)
                  if o.rotation_mode == 'XYZ' else 9.0)
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    return joined


def _finish(coll, m):
    """Strip unneeded UVs and merge detail meshes (byte budget).

    Children of the animated / frame empties merge per parent (so the
    stick, throttle, bezels and canopy frame keep their pivots); other
    static details merge per material.  Key named nodes stay separate.
    """
    textured = m['panel_tex']
    for obj in list(coll.all_objects):
        if obj.type != 'MESH':
            continue
        if textured not in obj.data.materials[:]:
            for layer in list(obj.data.uv_layers):
                obj.data.uv_layers.remove(layer)
    groups = {}
    for obj in list(coll.all_objects):
        if obj.type != 'MESH' or obj.name in _KEEP:
            continue
        if obj.parent is not None:
            key = ('parent', obj.parent.name)
            name = f'{obj.parent.name}_parts'
        else:
            mat = obj.data.materials[0].name if obj.data.materials else 'none'
            key = ('material', mat)
            name = 'cockpit_details_' + mat.removeprefix('cockpit_')
        groups.setdefault(key, (name, []))[1].append(obj)
    for name, objs in groups.values():
        _merge(objs, name)


def build_cockpit(coll):
    """Build the D7 cockpit interior into coll; returns the material dict."""
    m = _mats()
    _tub(coll, m)
    _panel(coll, m)
    _hud(coll, m)
    _consoles(coll, m)
    _stick(coll, m)
    _throttle(coll, m)
    _seat(coll, m)
    _canopy_frame(coll, m)
    _finish(coll, m)
    return m
