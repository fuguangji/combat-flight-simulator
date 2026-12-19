"""D6 effects assets: afterburner plume and explosion, built procedurally
in Blender and exported as self-contained text .gltf (same pipeline as
build_flagships.py / scene_builders.py, see docs/MODELS.md section 2).

Run headless from the repository root:
    ~/workspace/tools/blender/current/blender -b -noaudio \
        --python scripts/blender/effects_builders.py -- \
        [--out public/models] [--blend-dir <dir outside repo>] \
        [--only fx-plume]
    # Cycles CPU preview renders (QA only, not shipped):
    ~/workspace/tools/blender/current/blender -b -noaudio \
        --python scripts/blender/effects_builders.py -- \
        --render ~/workspace/goals/combat-flight-simulator/files \
        [--only fx-explosion] [--samples 48]

Coordinate contract (Blender, metres; +Y = nose/forward, +X = right,
+Z = up, matching model_lib.py).  The glTF exporter converts to Y-up;
the game loader rotates back into body coordinates.

    fx-plume      origin = nozzle exit plane centre; the plume extends
                  towards -Y (opposite the nose).  Every layer node has
                  its origin at the nozzle so the runtime can scale Y
                  (length) / X,Z (width) about the exit plane.  Nodes:
                  plume_outer / plume_middle / plume_core (nested
                  lathed cones, widest/longest outside) and
                  mach_disc_1..mach_disc_5 (thin lens discs on the
                  axis, origin at each disc centre, spacing increasing
                  downstream: 0.60 / 0.70 / 0.80 / 0.90 m).  Overall
                  length 4.6 m, nozzle radius 0.38 m -- scale to the
                  airframe at runtime.
    fx-explosion  origin = blast centre, +Z up.  Nodes: fireball
                  (noise-displaced sphere r~1 with a brighter inner
                  shell, one mesh, two material slots), shockwave
                  (flat ring in the XY plane, r 1.20..1.92), smoke_puff
                  (three displaced grey spheres merged, rising +Z),
                  debris (merged tetrahedra on a shell r 0.9..1.6).
                  Unit-ish scale: multiply by the desired blast radius.

Materials are emissive + transparent (alphaMode BLEND in glTF) so the
effects read under both day and night lighting; plume layers carry a
small procedural gradient texture (colour + alpha fade towards the
tip) embedded in the .gltf.  Everything is original fictional game
art generated from parameters.
"""
import json
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import model_lib as ml  # noqa: E402
from build_flagships import embed_gltf  # noqa: E402  (shared D1 pipeline)


def args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'out': 'public/models', 'blend_dir': os.path.expanduser(
        '~/workspace/blender-projects/combat-flight-simulator/models'),
        'only': None, 'render': None, 'samples': 48}
    i = 0
    while i < len(argv):
        key = argv[i].lstrip('-').replace('-', '_')
        if key in out:
            out[key] = int(argv[i + 1]) if key == 'samples' else argv[i + 1]
            i += 2
        else:
            i += 1
    return out


# ------------------------------------------------------------------ helpers
def _hex_rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def gradient_texture(name, tip_hex, nozzle_hex, alpha_tip, alpha_nozzle,
                     width=16, height=128):
    """Vertical colour+alpha ramp.  Image row 0 (v=0) is the plume tip
    (loft UV v runs tip -> nozzle), so alpha/brightness grow with v.
    Values quantised so the embedded PNG stays a few KB."""
    tip, noz = _hex_rgb(tip_hex), _hex_rgb(nozzle_hex)
    img = bpy.data.images.new(name, width=width, height=height, alpha=True)
    px = [0.0] * (width * height * 4)
    for y in range(height):
        v = y / (height - 1)
        # Ease so most of the fade happens in the last third (the tip).
        t = v ** 1.5
        a = alpha_tip + (alpha_nozzle - alpha_tip) * t
        rgb = [tip[i] + (noz[i] - tip[i]) * t for i in range(3)]
        q = 48
        vals = [round(c * q) / q for c in rgb] + [round(a * q) / q]
        for x in range(width):
            i = (y * width + x) * 4
            px[i:i + 4] = vals
    img.pixels = px
    img.pack()
    return img


def fx_material(name, color_hex, alpha, emission_hex=None,
                emission_strength=0.0, gradient=None, roughness=0.9):
    """Emissive transparent material, double-sided (plumes/fireballs are
    seen from inside the far shell too).  With `gradient`, the texture
    drives base colour, emission colour and alpha (glTF
    baseColorTexture + emissiveTexture, alphaMode BLEND)."""
    mat = ml.material(name, color_hex, metallic=0.0, roughness=roughness,
                      alpha=alpha, emission_hex=emission_hex,
                      emission_strength=emission_strength)
    mat.use_backface_culling = False
    if hasattr(mat, 'surface_render_method'):
        mat.surface_render_method = 'BLENDED'
    if gradient is not None:
        bsdf = mat.node_tree.nodes['Principled BSDF']
        tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
        tex.image = gradient
        tex.interpolation = 'Linear'
        mat.node_tree.links.new(tex.outputs['Color'],
                                bsdf.inputs['Base Color'])
        mat.node_tree.links.new(tex.outputs['Color'],
                                bsdf.inputs['Emission Color'])
        mat.node_tree.links.new(tex.outputs['Alpha'],
                                bsdf.inputs['Alpha'])
    return mat


def _no_shadow(obj):
    # Transparent emissive shells must not cast a solid shadow.
    obj.visible_shadow = False
    return obj


def _noise3(x, y, z, seed=0.0):
    """Cheap deterministic lumpy noise in roughly [-1, 1]."""
    return (math.sin(x * 3.1 + seed) * math.cos(y * 2.7 - seed * 1.3)
            + 0.6 * math.sin(y * 5.3 + z * 4.1 + seed * 2.1)
            + 0.6 * math.cos(z * 4.7 - x * 3.9 + seed * 0.7)) / 2.2


def displaced_sphere_verts_faces(center, radius, subdivisions, amp, seed,
                                 squash_z=1.0):
    """Icosphere displaced along its normals by _noise3.  Returns
    (verts, faces) in world coords so several shells can merge into
    one named node."""
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=subdivisions,
                                          radius=radius, location=(0, 0, 0))
    tmp = bpy.context.active_object
    verts, faces = [], []
    for v in tmp.data.vertices:
        d = v.co.normalized()
        r = radius * (1.0 + amp * _noise3(d.x, d.y, d.z, seed))
        verts.append((center[0] + d.x * r, center[1] + d.y * r,
                      center[2] + d.z * r * squash_z))
    for p in tmp.data.polygons:
        faces.append(tuple(p.vertices))
    bpy.data.objects.remove(tmp, do_unlink=True)
    return verts, faces


def merged_object(name, parts, collection, smooth=True):
    """parts: list of (verts, faces, material).  One mesh object with a
    material slot per part, origin at world origin."""
    verts, faces, face_mat = [], [], []
    mats = []
    for pv, pf, mat in parts:
        base = len(verts)
        verts.extend(pv)
        faces.extend(tuple(base + i for i in f) for f in pf)
        if mat not in mats:
            mats.append(mat)
        face_mat.extend([mats.index(mat)] * len(pf))
    obj = ml.mesh_object(name, verts, faces, None, smooth=smooth,
                         collection=collection)
    for mat in mats:
        obj.data.materials.append(mat)
    for poly, mi in zip(obj.data.polygons, face_mat):
        poly.material_index = mi
    return _no_shadow(obj)


# ------------------------------------------------------------------- plume
def build_plume(coll):
    root = ml.empty('root_fx-plume', (0, 0, 0), collection=coll)

    layers = [
        # name, profile [(y, r)...] tip -> nozzle, tip colour, nozzle
        # colour, alpha tip, alpha nozzle, emission strength
        ('plume_outer',
         [(-4.60, 0.03), (-4.20, 0.16), (-3.40, 0.30), (-2.40, 0.40),
          (-1.40, 0.45), (-0.60, 0.44), (0.0, 0.38)],
         '#c93a08', '#ff6a14', 0.0, 0.36, 2.4),
        ('plume_middle',
         [(-3.70, 0.02), (-3.20, 0.13), (-2.40, 0.24), (-1.40, 0.31),
          (-0.60, 0.32), (0.0, 0.29)],
         '#e85d0c', '#ff9a2e', 0.0, 0.50, 3.2),
        ('plume_core',
         [(-2.90, 0.015), (-2.40, 0.09), (-1.60, 0.16), (-0.80, 0.20),
          (0.0, 0.19)],
         '#ffb35c', '#fff3dc', 0.0, 0.85, 4.2),
    ]
    for name, profile, tip, noz, a_tip, a_noz, emit in layers:
        tex = gradient_texture(f'fx-plume_{name}', tip, noz, a_tip, a_noz)
        mat = fx_material(f'fx-plume_{name}', noz, a_noz,
                          emission_hex=noz, emission_strength=emit,
                          gradient=tex)
        sections = [(y, r, r, 0.0) for y, r in profile]
        obj = ml.loft(name, sections, mat, radial=24, exponent=1.0,
                      collection=coll)
        _no_shadow(obj)
        ml.parent_to(obj, root)

    # Mach discs: thin lens discs on the axis, spacing grows downstream.
    disc_mat = fx_material('fx-plume_mach_disc', '#7fc4ff', 0.65,
                           emission_hex='#8fd0ff', emission_strength=3.2)
    discs = [(-0.55, 0.30), (-1.15, 0.32), (-1.85, 0.30),
             (-2.65, 0.25), (-3.55, 0.17)]
    for i, (y, r) in enumerate(discs, start=1):
        # Local profile centred on the disc; object origin = disc centre
        # so the runtime can pulse each disc about its own centre.
        profile = [(-0.070, 0.001), (-0.055, r * 0.55), (-0.030, r * 0.92),
                   (0.0, r), (0.030, r * 0.92), (0.055, r * 0.55),
                   (0.070, 0.001)]
        sections = [(yy, rr, rr, 0.0) for yy, rr in profile]
        obj = ml.loft(f'mach_disc_{i}', sections, disc_mat, radial=20,
                      exponent=1.0, cap_start=False, cap_end=False,
                      collection=coll)
        obj.location = (0.0, y, 0.0)
        _no_shadow(obj)
        ml.parent_to(obj, root)
    return root


# --------------------------------------------------------------- explosion
def build_explosion(coll):
    root = ml.empty('root_fx-explosion', (0, 0, 0), collection=coll)

    # Fireball: displaced outer shell + brighter inner shell, one node.
    outer_mat = fx_material('fx-explosion_fireball', '#c93404', 0.78,
                            emission_hex='#e83c04', emission_strength=2.0)
    inner_mat = fx_material('fx-explosion_fireball_core', '#ff9a2e', 0.90,
                            emission_hex='#ffa63d', emission_strength=2.6)
    ov, of = displaced_sphere_verts_faces((0, 0, 0), 1.0, 4, 0.22, seed=1.7)
    iv, inf = displaced_sphere_verts_faces((0, 0, 0.05), 0.66, 2, 0.18,
                                           seed=4.2)
    fireball = merged_object('fireball',
                             [(ov, of, outer_mat), (iv, inf, inner_mat)],
                             coll, smooth=True)
    ml.parent_to(fireball, root)

    # Shockwave: flat ring (closed lens cross-section revolved about Z).
    ring_mat = fx_material('fx-explosion_shockwave', '#ffb37a', 0.22,
                           emission_hex='#ffab66', emission_strength=1.0)
    profile = [(1.20, 0.0), (1.42, 0.09), (1.68, 0.10), (1.92, 0.0),
               (1.68, -0.08), (1.42, -0.07)]          # (radius, z), loop
    seg = 28
    verts, faces = [], []
    for r, z in profile:
        for i in range(seg):
            t = 2.0 * math.pi * i / seg
            verts.append((r * math.cos(t), r * math.sin(t), z))
    np_ = len(profile)
    for pi in range(np_):
        pj = (pi + 1) % np_
        for i in range(seg):
            j = (i + 1) % seg
            faces.append((pi * seg + i, pi * seg + j,
                          pj * seg + j, pj * seg + i))
    shock = ml.mesh_object('shockwave', verts, faces, ring_mat,
                           smooth=True, collection=coll)
    _no_shadow(shock)
    ml.parent_to(shock, root)

    # Smoke: three displaced grey puffs merged, drifting up (+Z).
    smoke_mat = fx_material('fx-explosion_smoke', '#55585c', 0.50,
                            roughness=1.0)
    puffs = [((0.0, 0.0, 0.62), 0.82, 2.9), ((0.58, 0.30, 0.30), 0.60, 5.1),
             ((-0.52, -0.34, 0.42), 0.66, 7.6)]
    parts = []
    for center, radius, seed in puffs:
        pv, pf = displaced_sphere_verts_faces(center, radius, 3, 0.26,
                                              seed=seed, squash_z=0.82)
        parts.append((pv, pf, smoke_mat))
    smoke = merged_object('smoke_puff', parts, coll, smooth=True)
    ml.parent_to(smoke, root)

    # Debris: small tetrahedra scattered on a shell, merged, flat shaded.
    debris_mat = fx_material('fx-explosion_debris', '#3a2a20', 1.0,
                             emission_hex='#ff6a1e', emission_strength=0.35,
                             roughness=0.95)
    rng = random.Random(20261219)
    tetra = [(1, 1, 1), (1, -1, -1), (-1, 1, -1), (-1, -1, 1)]
    tetra_faces = [(0, 1, 2), (0, 3, 1), (0, 2, 3), (1, 3, 2)]
    verts, faces = [], []
    for _ in range(14):
        # Random direction (rejection-free: gaussian-ish via rng angles).
        theta = rng.uniform(0, 2 * math.pi)
        z = rng.uniform(-0.85, 0.95)
        s = math.sqrt(max(0.0, 1.0 - z * z))
        dist = rng.uniform(0.95, 1.60)
        c = (dist * s * math.cos(theta), dist * s * math.sin(theta),
             dist * z * 0.8 + 0.1)
        size = rng.uniform(0.035, 0.09)
        ax, ay, az = (rng.uniform(0, math.pi) for _ in range(3))
        cx, sx = math.cos(ax), math.sin(ax)
        cy, sy = math.cos(ay), math.sin(ay)
        cz, sz = math.cos(az), math.sin(az)
        base = len(verts)
        for vx, vy, vz in tetra:
            x, y, zz = vx * size, vy * size, vz * size
            y, zz = y * cx - zz * sx, y * sx + zz * cx
            x, zz = x * cy + zz * sy, -x * sy + zz * cy
            x, y = x * cz - y * sz, x * sz + y * cz
            verts.append((c[0] + x, c[1] + y, c[2] + zz))
        faces.extend(tuple(base + i for i in f) for f in tetra_faces)
    debris = ml.mesh_object('debris', verts, faces, debris_mat,
                            smooth=False, collection=coll)
    _no_shadow(debris)
    ml.parent_to(debris, root)
    return root


BUILDERS = {
    'fx-plume': build_plume,
    'fx-explosion': build_explosion,
}


# -------------------------------------------------------------------- export
def export_model(model_id, builder, opts):
    ml.reset_scene()
    coll = bpy.data.collections.new(model_id)
    bpy.context.scene.collection.children.link(coll)
    builder(coll)
    bpy.context.view_layer.update()
    os.makedirs(opts['blend_dir'], exist_ok=True)
    blend_path = os.path.join(opts['blend_dir'], f'{model_id}.blend')
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend_path))
    selected = set(coll.all_objects)
    for obj in bpy.context.scene.objects:
        obj.select_set(obj in selected)
    os.makedirs(opts['out'], exist_ok=True)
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
    info['nodes'] = sorted(o.name for o in coll.all_objects)
    print(f'[fx] {model_id}: {info["triangles"]} tris, '
          f'{info["bytes"]} bytes, bbox {info["bbox_min"]}..'
          f'{info["bbox_max"]}, nodes {info["nodes"]}')
    return info


# -------------------------------------------------------------------- render
def _setup_render(scene, samples):
    """Dusk backdrop so emissive transparency reads like in-game night /
    afterburner shots.  QA only."""
    world = bpy.data.worlds.new('fx_dusk')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (*ml.srgb('#232c3d'), 1.0)
    bg.inputs[1].default_value = 0.55
    scene.world = world
    sun_data = bpy.data.lights.new('sun', 'SUN')
    sun_data.energy = 1.6
    sun_data.angle = 0.05
    sun = bpy.data.objects.new('sun', sun_data)
    sun.rotation_euler = (math.radians(55), math.radians(10),
                          math.radians(35))
    scene.collection.objects.link(sun)
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
    scene.cycles.max_bounces = 6
    scene.cycles.transparent_max_bounces = 24
    scene.render.resolution_x = 1152
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.exposure = 0.0


def _camera(scene, pos, target, lens=42):
    from mathutils import Vector
    cam_data = bpy.data.cameras.new('preview_cam')
    cam_data.lens = lens
    cam_data.clip_end = 1000
    cam = bpy.data.objects.new('preview_cam', cam_data)
    scene.collection.objects.link(cam)
    cam.location = pos
    look = Vector(target) - Vector(pos)
    cam.rotation_euler = look.to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam


def _ground(scene, z, color_hex):
    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, z))
    obj = bpy.context.active_object
    obj.name = 'preview_ground'
    mat = bpy.data.materials.new('preview_ground')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*ml.srgb(color_hex), 1.0)
    bsdf.inputs['Roughness'].default_value = 0.95
    obj.data.materials.append(mat)
    return obj


def _nozzle_stub(scene):
    """Render-only context: a dark nozzle + tailpipe stub the plume
    exits from (not part of the exported asset)."""
    metal = ml.material('preview_nozzle', '#3a3f45', metallic=0.85,
                        roughness=0.38)
    dark = ml.material('preview_nozzle_dark', '#17191c', metallic=0.6,
                       roughness=0.6)
    # Tailpipe: cylinder along Y from y=0.1 to y=1.7, r 0.42 -> 0.5.
    ml.cylinder('preview_tailpipe', (0, 0.9, 0), 0.42, 1.6, metal,
                rot=(math.pi / 2, 0, 0), radius2=0.52, vertices=24)
    # Nozzle petals: cone flaring to the exit plane r=0.40 at y=0.
    ml.cylinder('preview_nozzle_cone', (0, 0.22, 0), 0.40, 0.45, dark,
                rot=(-math.pi / 2, 0, 0), radius2=0.46, vertices=24)
    # Fuselage hint behind.
    ml.sphere('preview_fuselage', (0, 2.3, 0), (0.62, 1.5, 0.62), metal,
              segments=24, rings=16)


# model id -> (png name, camera pos, target, lens, ground z or None, stub)
VIEWS = {
    'fx-plume': ('fx-plume-afterburner.png', (5.6, -6.8, 2.4),
                 (0, -1.9, 0), 40, None, True),
    'fx-explosion': ('fx-explosion.png', (4.4, -5.6, 2.6), (0, 0, 0.1),
                     42, -1.75, False),
}


def render_view(model_id, out_dir, samples):
    png, cam, target, lens, ground_z, stub = VIEWS[model_id]
    ml.reset_scene()
    scene = bpy.context.scene
    coll = bpy.data.collections.new(model_id)
    scene.collection.children.link(coll)
    BUILDERS[model_id](coll)
    if stub:
        _nozzle_stub(scene)
    if ground_z is not None:
        _ground(scene, ground_z, '#2c3138')
    _setup_render(scene, samples)
    _camera(scene, cam, target, lens)
    path = os.path.join(out_dir, png)
    scene.render.filepath = os.path.abspath(path)
    bpy.ops.render.render(write_still=True)
    print(f'[render] {path}')


def main():
    opts = args()
    if opts['render']:
        os.makedirs(opts['render'], exist_ok=True)
        for model_id in BUILDERS:
            if opts['only'] and opts['only'] != model_id:
                continue
            render_view(model_id, opts['render'], opts['samples'])
        return
    report = {}
    for model_id, builder in BUILDERS.items():
        if opts['only'] and opts['only'] != model_id:
            continue
        report[model_id] = export_model(model_id, builder, opts)
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
