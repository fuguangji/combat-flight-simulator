"""Shared procedural modelling helpers for the combat-flight-simulator asset pipeline.

Coordinate convention inside Blender (documented in docs/MODELS.md):
    +Y = nose / forward, +X = right wing, +Z = up.  Units are game metres
    (aircraft length ~9 m, matching the existing procedural models).
The glTF exporter converts to Y-up / -Z-forward; the game loader rotates the
result back into body coordinates (+X forward, +Y up, +Z right).

Everything here is original fictional game art generated from parameters;
no real aircraft or weapon geometry, dimensions or markings are copied.
"""
import math
import random

import bpy
from mathutils import Vector


# ---------------------------------------------------------------- materials
def srgb(hex_color):
    """'#rrggbb' -> linear RGB tuple for Principled BSDF inputs."""
    h = hex_color.lstrip('#')
    vals = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in vals)


def panel_texture(name, base_hex, accent_hex, seed=7, size=384, serrated=False):
    """Procedural painted-metal texture: panel lines, rivets, subtle wear.

    Generated pixel by pixel so the pipeline needs no external image assets.
    The image is packed into the .blend and embedded into the exported .gltf.
    """
    img = bpy.data.images.new(name, width=size, height=size, alpha=False)
    base = [int(base_hex.lstrip('#')[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    accent = [int(accent_hex.lstrip('#')[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    rng = random.Random(seed)
    # Panel boundaries (fractions of the texture), slightly irregular.
    v_lines = sorted(rng.uniform(0.04, 0.96) for _ in range(7))
    h_lines = sorted(rng.uniform(0.04, 0.96) for _ in range(9))
    px = [0.0] * (size * size * 4)
    for y in range(size):
        v = y / size
        for x in range(size):
            u = x / size
            # Large soft tonal variation, quantised so the PNG stays small
            # (per-pixel noise made each embedded texture ~300 KB).
            tone = 0.94 + 0.09 * math.sin(u * 9.0 + seed) * math.sin(v * 7.0 - seed)
            tone = round(tone * 24) / 24
            r, g, b = base[0] * tone, base[1] * tone, base[2] * tone
            # Accent cheatline band.
            if 0.487 < v < 0.50:
                r, g, b = accent[0], accent[1], accent[2]
            # Panel lines (dark) with a faint highlight beside them.
            for lv in v_lines:
                d = abs(u - lv)
                if serrated:
                    d = abs(u - lv + (0.012 if (y // 14) % 2 else -0.012))
                if d < 0.0016:
                    r, g, b = r * 0.62, g * 0.62, b * 0.62
                elif d < 0.0032:
                    r, g, b = r * 1.12, g * 1.12, b * 1.12
            for lh in h_lines:
                d = abs(v - lh)
                if d < 0.0016:
                    r, g, b = r * 0.62, g * 0.62, b * 0.62
                elif d < 0.0032:
                    r, g, b = r * 1.12, g * 1.12, b * 1.12
            # Rivet rows along the horizontal panel lines.
            for lh in h_lines:
                if abs(v - lh - 0.008) < 0.0022 and (x % 13) < 2:
                    r, g, b = r * 0.6, g * 0.6, b * 0.6
            i = (y * size + x) * 4
            px[i], px[i + 1], px[i + 2], px[i + 3] = r, g, b, 1.0
    img.pixels = px
    img.pack()
    return img


def material(name, color_hex, metallic=0.35, roughness=0.45, alpha=1.0,
             emission_hex=None, emission_strength=0.0, texture=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*srgb(color_hex), 1.0)
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = roughness
    if alpha < 1.0:
        bsdf.inputs['Alpha'].default_value = alpha
        mat.surface_render_method = 'DITHERED'
    if emission_hex:
        bsdf.inputs['Emission Color'].default_value = (*srgb(emission_hex), 1.0)
        bsdf.inputs['Emission Strength'].default_value = emission_strength
    if texture is not None:
        tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
        tex.image = texture
        tex.interpolation = 'Linear'
        mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        bump = mat.node_tree.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = 0.25
        bump.inputs['Distance'].default_value = 0.02
        mat.node_tree.links.new(tex.outputs['Color'], bump.inputs['Height'])
        mat.node_tree.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


# ---------------------------------------------------------------- mesh utils
def _finish(obj, mat, smooth=True):
    if mat:
        obj.data.materials.append(mat)
    if smooth:
        for poly in obj.data.polygons:
            poly.use_smooth = True
    return obj


def mesh_object(name, verts, faces, mat=None, uvs=None, smooth=True, collection=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    if uvs:
        layer = me.uv_layers.new(name='UVMap')
        for loop in me.loops:
            layer.data[loop.index].uv = uvs[loop.vertex_index]
    obj = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(obj)
    return _finish(obj, mat, smooth)


def loft(name, sections, mat, radial=28, exponent=0.82, cap_start=True,
         cap_end=True, collection=None, flat_bottom=0.0):
    """Loft superellipse cross-sections along +Y.

    sections: list of (y, half_width, half_height, z_center).
    exponent < 1 gives a squarer (stealth-like) section; 1 is an ellipse.
    flat_bottom > 0 flattens the underside (0..1).
    """
    verts, uvs, faces = [], [], []
    ring = []
    for si, (y, hw, hh, zc) in enumerate(sections):
        idx = []
        for i in range(radial):
            t = 2.0 * math.pi * i / radial
            c, s = math.cos(t), math.sin(t)
            x = hw * math.copysign(abs(c) ** exponent, c)
            zoff = hh * math.copysign(abs(s) ** exponent, s)
            if zoff < 0 and flat_bottom:
                zoff *= (1.0 - flat_bottom * 0.55)
            idx.append(len(verts))
            verts.append((x, y, zc + zoff))
            uvs.append((i / radial, si / max(1, len(sections) - 1)))
        ring.append(idx)
    for si in range(len(sections) - 1):
        for i in range(radial):
            j = (i + 1) % radial
            faces.append((ring[si][i], ring[si][j], ring[si + 1][j], ring[si + 1][i]))
    if cap_start:
        c = len(verts)
        y, hw, hh, zc = sections[0]
        verts.append((0.0, y, zc)); uvs.append((0.5, 0.0))
        for i in range(radial):
            j = (i + 1) % radial
            faces.append((c, ring[0][j], ring[0][i]))
    if cap_end:
        c = len(verts)
        y, hw, hh, zc = sections[-1]
        verts.append((0.0, y, zc)); uvs.append((0.5, 1.0))
        for i in range(radial):
            j = (i + 1) % radial
            faces.append((c, ring[-1][i], ring[-1][j]))
    return mesh_object(name, verts, faces, mat, uvs, collection=collection)


def wing(name, side, root_le_y, root_chord, tip_le_y, tip_chord, half_span,
         z_root, thickness=0.09, dihedral=0.06, mat=None, collection=None,
         root_x=0.25, tip_thickness_ratio=0.55):
    """Tapered swept wing (one side) with a simple cambered airfoil section."""
    # Airfoil section points as (chord_fraction, z_fraction_of_thickness).
    section = [(0.0, 0.0), (0.25, 0.5), (0.6, 0.42), (1.0, 0.02),
               (0.6, -0.34), (0.25, -0.4)]
    stations = [(root_x, root_le_y, root_chord, z_root, thickness),
                ((root_x + half_span) / 2, (root_le_y + tip_le_y) / 2,
                 (root_chord + tip_chord) / 2, z_root + dihedral * half_span / 2,
                 thickness * (1 + tip_thickness_ratio) / 2),
                (half_span, tip_le_y, tip_chord,
                 z_root + dihedral * half_span, thickness * tip_thickness_ratio)]
    verts, uvs, faces, rings = [], [], [], []
    for si, (x, le_y, chord, z, th) in enumerate(stations):
        ring = []
        for cf, zf in section:
            ring.append(len(verts))
            verts.append((side * x, le_y - cf * chord, z + zf * th))
            uvs.append((cf, si / (len(stations) - 1)))
        rings.append(ring)
    n = len(section)
    for si in range(len(stations) - 1):
        for i in range(n):
            j = (i + 1) % n
            quad = (rings[si][i], rings[si][j], rings[si + 1][j], rings[si + 1][i])
            faces.append(quad if side > 0 else tuple(reversed(quad)))
    for ring, flip in ((rings[0], side < 0), (rings[-1], side > 0)):
        faces.append(tuple(reversed(ring)) if flip else tuple(ring))
    return mesh_object(name, verts, faces, mat, uvs, collection=collection)


def fin(name, x, base_le_y, base_chord, top_le_y, top_chord, height, z_base,
        thickness=0.07, cant=0.0, mat=None, collection=None):
    """Vertical fin / rudder in the YZ plane, optionally canted outward."""
    section = [(0.0, 0.0), (0.3, 0.5), (0.65, 0.4), (1.0, 0.0),
               (0.65, -0.4), (0.3, -0.5)]
    stations = [(z_base, base_le_y, base_chord, thickness, x),
                (z_base + height * 0.55, (base_le_y + top_le_y) / 2,
                 (base_chord + top_chord) / 2, thickness * 0.8,
                 x + cant * height * 0.55),
                (z_base + height, top_le_y, top_chord, thickness * 0.6,
                 x + cant * height)]
    verts, uvs, faces, rings = [], [], [], []
    for si, (z, le_y, chord, th, xc) in enumerate(stations):
        ring = []
        for cf, xf in section:
            ring.append(len(verts))
            verts.append((xc + xf * th, le_y - cf * chord, z))
            uvs.append((cf, si / (len(stations) - 1)))
        rings.append(ring)
    n = len(section)
    for si in range(len(stations) - 1):
        for i in range(n):
            j = (i + 1) % n
            faces.append((rings[si][i], rings[si][j], rings[si + 1][j], rings[si + 1][i]))
    faces.append(tuple(reversed(rings[0])))
    faces.append(tuple(rings[-1]))
    return mesh_object(name, verts, faces, mat, uvs, collection=collection)


def box(name, loc, dims, mat, rot=(0, 0, 0), bevel=0.0, collection=None):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.dimensions = dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        mod = obj.modifiers.new('bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 3
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    if collection:
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
    return _finish(obj, mat, smooth=bevel > 0)


def cylinder(name, loc, radius, depth, mat, rot=(math.pi / 2, 0, 0),
             radius2=None, vertices=24, collection=None, smooth=True):
    bpy.ops.mesh.primitive_cone_add(
        vertices=vertices, radius1=radius,
        radius2=radius if radius2 is None else radius2, depth=depth,
        location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    if collection:
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
    return _finish(obj, mat, smooth=smooth)


def sphere(name, loc, scale, mat, rot=(0, 0, 0), segments=28, rings=18,
           collection=None):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments, ring_count=rings, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if collection:
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
    return _finish(obj, mat)


def torus(name, loc, major, minor, mat, rot=(0, 0, 0), scale=(1, 1, 1),
          collection=None):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major, minor_radius=minor, major_segments=28,
        minor_segments=10, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if collection:
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
    return _finish(obj, mat)


def set_pivot(obj, pivot):
    """Move obj origin to pivot (world) keeping geometry in place.

    Only for unrotated objects whose geometry is in world coordinates
    (loft/wing/fin results); animated parts use this so the game can rotate
    them around their hinge in a later stage.
    """
    from mathutils import Matrix
    pivot = Vector(pivot)
    offset = Vector(obj.location) - pivot
    obj.data.transform(Matrix.Translation(offset))
    obj.location = pivot
    return obj


def parent_to(child, parent):
    # matrix_world is stale until the depsgraph updates; without this the
    # child inherits the parent's offset twice (gear detached from airframe).
    bpy.context.view_layer.update()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()


def empty(name, loc, collection=None):
    obj = bpy.data.objects.new(name, None)
    obj.location = loc
    (collection or bpy.context.scene.collection).objects.link(obj)
    return obj


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0
    return scene


def stats(objects):
    tris = 0
    mins = [1e9] * 3
    maxs = [-1e9] * 3
    mats = set()
    for obj in objects:
        if obj.type != 'MESH':
            continue
        me = obj.data
        me.calc_loop_triangles()
        tris += len(me.loop_triangles)
        for slot in me.materials:
            if slot:
                mats.add(slot.name)
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            for i in range(3):
                mins[i] = min(mins[i], world[i])
                maxs[i] = max(maxs[i], world[i])
    return {
        'triangles': tris,
        'materials': sorted(mats),
        'bbox_min': [round(v, 3) for v in mins],
        'bbox_max': [round(v, 3) for v in maxs],
        'size': [round(maxs[i] - mins[i], 3) for i in range(3)],
        'objects': len(objects),
    }
