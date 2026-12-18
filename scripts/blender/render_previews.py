"""Render studio previews of the flagship .blend sources with Cycles CPU.

    blender -b -noaudio --python scripts/blender/render_previews.py -- \
        [--blend-dir <dir>] [--out <dir>] [--only crotalus-21] [--samples 48]

Eevee needs a GPU (unavailable on this machine), so previews use Cycles on
CPU at modest samples with denoising.  These renders are for visual QA and
for showing the user; they are not shipped in the game.
"""
import math
import os
import sys

import bpy
from mathutils import Vector


def args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'blend_dir': os.path.expanduser(
               '~/workspace/blender-projects/combat-flight-simulator/models'),
           'out': os.path.expanduser(
               '~/workspace/goals/combat-flight-simulator/files'),
           'only': None, 'views': None, 'samples': 48, 'width': 960, 'height': 640}
    i = 0
    while i < len(argv):
        key = argv[i].lstrip('-').replace('-', '_')
        if key in out:
            out[key] = int(argv[i + 1]) if key in ('samples', 'width', 'height') else argv[i + 1]
            i += 2
        else:
            i += 1
    return out


VIEWS = {
    'front-quarter': (1.0, 1.15, 0.55),
    'side': (1.6, 0.05, 0.18),
    'top': (0.25, 0.35, 1.7),
}
STORE_VIEWS = {'front-quarter': (1.0, 0.9, 0.5), 'side': (1.6, 0.05, 0.25)}


def setup_studio(scene, center, radius, ground_z):
    world = bpy.data.worlds.new('studio')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.035, 0.055, 0.06, 1.0)
    bg.inputs[1].default_value = 0.85
    scene.world = world
    # Ground disc catching shadows.
    bpy.ops.mesh.primitive_circle_add(radius=radius * 3.2, fill_type='NGON',
                                      location=(center.x, center.y, ground_z))
    ground = bpy.context.active_object
    ground.name = 'studio_ground'
    mat = bpy.data.materials.new('studio_ground')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (0.05, 0.07, 0.07, 1.0)
    bsdf.inputs['Roughness'].default_value = 0.9
    ground.data.materials.append(mat)
    # Key sun + rim area light.
    sun_data = bpy.data.lights.new('key', 'SUN')
    sun_data.energy = 3.2
    sun_data.angle = 0.12
    sun = bpy.data.objects.new('key', sun_data)
    sun.rotation_euler = (math.radians(52), math.radians(18), math.radians(35))
    scene.collection.objects.link(sun)
    rim_data = bpy.data.lights.new('rim', 'AREA')
    rim_data.energy = 900
    rim_data.shape = 'DISK'
    rim_data.size = radius * 1.6
    rim = bpy.data.objects.new('rim', rim_data)
    rim.location = center + Vector((-radius * 1.4, -radius * 1.6, radius * 1.2))
    rim.rotation_euler = (Vector(center) - rim.location).to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(rim)
    fill_data = bpy.data.lights.new('fill', 'AREA')
    fill_data.energy = 350
    fill_data.size = radius * 2.0
    fill = bpy.data.objects.new('fill', fill_data)
    fill.location = center + Vector((radius * 1.8, radius * 0.6, radius * 0.7))
    fill.rotation_euler = (Vector(center) - fill.location).to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(fill)


def render_model(blend_path, model_id, out_dir, opts):
    bpy.ops.wm.open_mainfile(filepath=os.path.abspath(blend_path))
    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == 'MESH']
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    for obj in meshes:
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            mins = Vector(map(min, mins, world))
            maxs = Vector(map(max, maxs, world))
    center = (mins + maxs) / 2
    radius = max((maxs - mins).length / 2, 1.0)
    setup_studio(scene, center, radius, mins.z - 0.01)
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = opts['samples']
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
    scene.render.resolution_x = opts['width']
    scene.render.resolution_y = opts['height']
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = 'AgX'
    cam_data = bpy.data.cameras.new('preview_cam')
    cam_data.lens = 55
    cam = bpy.data.objects.new('preview_cam', cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    # Aircraft get three views; every store (missile/pod/cannon) two.
    aircraft = {
        'crotalus-21', 'pelagia-9', 'acantha-15', 'umbra-35', 'borealis-7',
        'bastion-99', 'accipiter-16', 'revenant-3', 'brontide-97',
        'aquila-22', 'foehn-4', 'sirocco-8', 'pallas-s', 'vespa-18',
        'noctua-12', 'helios-keep-37',
    }
    views = VIEWS if model_id in aircraft else STORE_VIEWS
    written = []
    for view_name, direction in views.items():
        if opts.get('views') and view_name not in opts['views'].split(','):
            continue
        d = Vector(direction).normalized()
        cam.location = center + d * radius * 2.95
        cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
        path = os.path.join(out_dir, f'{model_id}-{view_name}.png')
        scene.render.filepath = os.path.abspath(path)
        bpy.ops.render.render(write_still=True)
        written.append(path)
        print(f'[render] {path}')
    return written


def main():
    opts = args()
    os.makedirs(opts['out'], exist_ok=True)
    for name in sorted(os.listdir(opts['blend_dir'])):
        if not name.endswith('.blend'):
            continue
        model_id = name[:-6]
        if opts['only'] and opts['only'] != model_id:
            continue
        render_model(os.path.join(opts['blend_dir'], name), model_id,
                     opts['out'], opts)


if __name__ == '__main__':
    main()
