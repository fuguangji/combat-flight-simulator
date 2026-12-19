"""D5 scene assets: airport complex, aircraft carrier, ground air-defence
site and terrain prop set, built procedurally in Blender and exported as
self-contained text .gltf (same pipeline as build_flagships.py, see
docs/MODELS.md section 2).

Run headless from the repository root:
    ~/workspace/tools/blender/current/blender -b -noaudio \
        --python scripts/blender/scene_builders.py -- \
        [--out public/models] [--blend-dir <dir outside repo>] \
        [--only scene-airport]
    # Cycles CPU preview renders (QA only, not shipped):
    ~/workspace/tools/blender/current/blender -b -noaudio \
        --python scripts/blender/scene_builders.py -- \
        --render ~/workspace/goals/combat-flight-simulator/files \
        [--only scene-carrier] [--samples 28]

Coordinate contract (glTF, Y-up, metres).  All builder code below works in
these contract coordinates; conversion to Blender (+Y forward, +Z up)
happens in one place (`_b`), so glTF (x, y, z) == Blender (x, -z, y):

    scene-airport      origin = runway centre, ground y=0; runway along Z,
                       z -1200..1200, x -34..34; buildings on the +X side,
                       wrapping the legacy shader blocks at x~190,
                       z -620..390 (src/world/sites.ts airportBuildings()).
    scene-carrier      origin = deck centre at sea level y=0; deck along Z,
                       z -190..190, x -42..42, deck top exactly y=24;
                       BOW IS +Z (stern/wake towards -Z); island centred
                       x=+50, z=-58, body covering islandHalf 8 / islandH 48.
    scene-ground-site  origin = site centre, ground y=0, radius ~60.
    scene-terrain-props five named nodes prop_pine / prop_broadleaf /
                       prop_rock / prop_bush / prop_turbine, spaced along X,
                       each node origin at its own ground centre so the
                       runtime can take nodes individually for instancing.

Everything is original fictional game art generated from parameters; no
real facility layout, marking or insignia is copied.  Materials are PBR
with procedural textures; emissive is used only for lamps so the assets
work under both day and night lighting.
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
        'only': None, 'render': None, 'samples': 28}
    i = 0
    while i < len(argv):
        key = argv[i].lstrip('-').replace('-', '_')
        if key in out:
            out[key] = int(argv[i + 1]) if key == 'samples' else argv[i + 1]
            i += 2
        else:
            i += 1
    return out


# ------------------------------------------------------------ batch geometry
def _b(p):
    """Contract coords (x, y-up, z) -> Blender (x, -z, y).  Proper rotation,
    so face winding is preserved."""
    return (p[0], -p[2], p[1])


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0])


def _norm(a):
    n = math.sqrt(sum(v * v for v in a)) or 1.0
    return tuple(v / n for v in a)


class Batch:
    """Merged geometry for one (group, material, smooth) bucket.

    Scene assets are mostly boxes/quads/tubes; merging per material keeps
    node/accessor counts (and therefore file size) down versus one object
    per part.  All inputs are contract coordinates; UVs are world-planar
    (metres / uv_scale) unless explicit, so procedural textures tile at a
    consistent density on every face.
    """

    def __init__(self):
        self.verts = []
        self.uvs = []
        self.faces = []
        self._cache = {}

    def _v(self, p, uv):
        bp = _b(p)
        key = (round(bp[0], 4), round(bp[1], 4), round(bp[2], 4),
               round(uv[0], 4), round(uv[1], 4))
        idx = self._cache.get(key)
        if idx is None:
            idx = len(self.verts)
            self._cache[key] = idx
            self.verts.append(bp)
            self.uvs.append(uv)
        return idx

    def _planar_uv(self, p, normal, scale):
        ax = max(range(3), key=lambda i: abs(normal[i]))
        others = [i for i in range(3) if i != ax]
        return (p[others[0]] / scale, p[others[1]] / scale)

    def quad(self, p1, p2, p3, p4, uv_scale=8.0, uvs=None):
        """Perimeter-ordered quad, CCW seen from the front."""
        n = _cross(_sub(p2, p1), _sub(p4, p1))
        pts = (p1, p2, p3, p4)
        if uvs is None:
            uvs = [self._planar_uv(p, n, uv_scale) for p in pts]
        idx = [self._v(p, uv) for p, uv in zip(pts, uvs)]
        self.faces.append((idx[0], idx[1], idx[2]))
        self.faces.append((idx[0], idx[2], idx[3]))

    def tri(self, p1, p2, p3, uv_scale=8.0):
        n = _cross(_sub(p2, p1), _sub(p3, p1))
        idx = [self._v(p, self._planar_uv(p, n, uv_scale))
               for p in (p1, p2, p3)]
        self.faces.append(tuple(idx))

    def box(self, cx, cy, cz, dx, dy, dz, yaw=0.0, uv_scale=8.0,
            skip_bottom=True):
        """Axis box centred at (cx, cy, cz); yaw rotates about +Y (rad)."""
        hx, hy, hz = dx / 2, dy / 2, dz / 2
        c, s = math.cos(yaw), math.sin(yaw)

        def pt(x, y, z):
            return (cx + x * c + z * s, cy + y, cz - x * s + z * c)

        # (corner signs) per face, CCW from outside.
        faces = [
            [(-1, 1, -1), (-1, 1, 1), (1, 1, 1), (1, 1, -1)],      # top
            [(1, -1, 1), (1, -1, -1), (1, 1, -1), (1, 1, 1)],      # +x
            [(-1, -1, -1), (-1, -1, 1), (-1, 1, 1), (-1, 1, -1)],  # -x
            [(-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)],      # +z
            [(1, -1, -1), (-1, -1, -1), (-1, 1, -1), (1, 1, -1)],  # -z
        ]
        if not skip_bottom:
            faces.append([(-1, -1, 1), (-1, -1, -1), (1, -1, -1),
                          (1, -1, 1)])
        for f in faces:
            self.quad(*[pt(sx * hx, sy * hy, sz * hz) for sx, sy, sz in f],
                      uv_scale=uv_scale)

    def tube(self, p1, p2, r, seg=6, r2=None, cap_end=False, uv_scale=4.0):
        """Cylinder/cone between two points (masts, pipes, rails, wires)."""
        axis = _norm(_sub(p2, p1))
        helper = (0.0, 1.0, 0.0) if abs(axis[1]) < 0.9 else (1.0, 0.0, 0.0)
        u = _norm(_cross(helper, axis))
        v = _cross(axis, u)
        r2 = r if r2 is None else r2
        rings = []
        for p, rr in ((p1, r), (p2, r2)):
            ring = []
            for i in range(seg):
                t = 2 * math.pi * i / seg
                d = tuple(math.cos(t) * u[k] + math.sin(t) * v[k]
                          for k in range(3))
                ring.append(tuple(p[k] + rr * d[k] for k in range(3)))
            rings.append(ring)
        self._loft(rings, uv_scale=uv_scale, closed=True)
        if cap_end:
            self._fan(p2, rings[1], flip=False, uv_scale=uv_scale)
            self._fan(p1, rings[0], flip=True, uv_scale=uv_scale)

    def _fan(self, centre, ring, flip, uv_scale=8.0, ring_uvs=None):
        n = len(ring)
        if ring_uvs is not None:
            cu = (sum(u for u, _ in ring_uvs) / n,
                  sum(v for _, v in ring_uvs) / n)
            ci = self._v(centre, cu)
            idx = [self._v(p, uv) for p, uv in zip(ring, ring_uvs)]
            for i in range(n):
                a, b = idx[i], idx[(i + 1) % n]
                self.faces.append((ci, b, a) if flip else (ci, a, b))
            return
        for i in range(n):
            a, b = ring[i], ring[(i + 1) % n]
            if flip:
                self.tri(centre, b, a, uv_scale=uv_scale)
            else:
                self.tri(centre, a, b, uv_scale=uv_scale)

    def _loft(self, rings, uv_scale=8.0, closed=True, flip=False,
              cap_start=False, cap_end=False):
        """Loft equal-length rings.  Ring order/winding follow the tube
        convention (outward for rings progressing along their axis).
        Explicit (around, along) UVs let shared ring vertices weld, which
        is what keeps smooth batches small in the exported file."""
        count = len(rings[0])
        span = count if closed else count - 1
        # u from mean edge length of the first ring, v from centroid travel.
        edge = sum(math.dist(rings[0][i], rings[0][(i + 1) % count])
                   for i in range(span)) / max(1, span)
        centroids = [tuple(sum(p[k] for p in ring) / count
                           for k in range(3)) for ring in rings]
        vs = [0.0]
        for ri in range(1, len(rings)):
            vs.append(vs[-1] + math.dist(centroids[ri], centroids[ri - 1])
                      / uv_scale)
        ring_uvs = [[(i * edge / uv_scale, vs[ri]) for i in range(count)]
                    for ri in range(len(rings))]
        ring_idx = [[self._v(p, uv) for p, uv in zip(ring, uvs)]
                    for ring, uvs in zip(rings, ring_uvs)]
        # Seam duplicates so u can wrap on closed lofts.
        seam_idx = []
        for ri, ring in enumerate(rings):
            seam_idx.append(self._v(
                ring[0], (count * edge / uv_scale, vs[ri])))
        for ri in range(len(rings) - 1):
            for i in range(span):
                j = (i + 1) % count
                a = ring_idx[ri][i]
                b = seam_idx[ri] if (closed and j == 0) else ring_idx[ri][j]
                c = seam_idx[ri + 1] if (closed and j == 0) \
                    else ring_idx[ri + 1][j]
                d = ring_idx[ri + 1][i]
                self.faces.append((a, d, c) if flip else (a, b, c))
                self.faces.append((a, c, d) if flip else (a, c, d))
        if cap_start:
            self._fan(centroids[0], rings[0], flip=not flip,
                      uv_scale=uv_scale, ring_uvs=ring_uvs[0])
        if cap_end:
            self._fan(centroids[-1], rings[-1], flip=flip,
                      uv_scale=uv_scale, ring_uvs=ring_uvs[-1])

    def cyl_y(self, cx, cy, cz, r, h, seg=14, r_top=None, cap_top=True,
              cap_bottom=False, uv_scale=8.0):
        """Vertical cylinder, centre (cx, cy, cz), height h."""
        rings = []
        for y, rr in ((cy - h / 2, r),
                      (cy + h / 2, r if r_top is None else r_top)):
            rings.append([(cx + rr * math.cos(2 * math.pi * i / seg), y,
                           cz - rr * math.sin(2 * math.pi * i / seg))
                          for i in range(seg)])
        self._loft(rings, uv_scale=uv_scale, closed=True,
                   cap_start=cap_bottom, cap_end=cap_top)

    def lathe_y(self, cx, cz, profile, seg=16, uv_scale=8.0):
        """Surface of revolution about vertical axis; profile [(r, y)...]
        bottom to top.  r=0 closes the pole."""
        rings = [[(cx + r * math.cos(2 * math.pi * i / seg), y,
                   cz - r * math.sin(2 * math.pi * i / seg))
                  for i in range(seg)] for r, y in profile]
        self._loft(rings, uv_scale=uv_scale, closed=True)

    def sphere(self, cx, cy, cz, rx, ry, rz, seg=10, rings_n=6,
               jitter=0.0, seed=3, uv_scale=4.0, y_min=None):
        rng = random.Random(seed)
        rings = []
        for ri in range(rings_n + 1):
            phi = math.pi * ri / rings_n          # 0 top .. pi bottom
            y = cy + ry * math.cos(phi)
            if y_min is not None:
                y = max(y, y_min)
            rr = math.sin(phi)
            ring = []
            for i in range(seg):
                t = 2 * math.pi * i / seg
                j = 1.0 + jitter * (rng.random() - 0.5) * 2
                ring.append((cx + rx * rr * math.cos(t) * j, y,
                             cz - rz * rr * math.sin(t) * j))
            rings.append(ring)
        # Rings progress top->bottom: flip to face outward.
        self._loft(rings, uv_scale=uv_scale, closed=True, flip=True)

    def slab(self, outline, y0, y1, uv_scale=8.0):
        """Extrude an XZ plan outline between heights y0..y1 (deck, pads).
        Outline may be either winding; it is normalised internally."""
        area = sum(outline[i][0] * outline[(i + 1) % len(outline)][1]
                   - outline[(i + 1) % len(outline)][0] * outline[i][1]
                   for i in range(len(outline)))
        pts = list(outline) if area < 0 else list(reversed(outline))
        top = [(x, y1, z) for x, z in pts]
        bot = [(x, y0, z) for x, z in pts]
        c = (sum(p[0] for p in top) / len(top), y1,
             sum(p[2] for p in top) / len(top))
        self._fan(c, top, flip=False, uv_scale=uv_scale)
        for i in range(len(pts)):
            j = (i + 1) % len(pts)
            self.quad(bot[i], bot[j], top[j], top[i], uv_scale=uv_scale)

    def flat_quad(self, cx, y, cz, dx, dz, yaw=0.0, uv_scale=8.0):
        """Horizontal marking quad facing up."""
        c, s = math.cos(yaw), math.sin(yaw)
        pts = []
        for sx, sz in ((-1, -1), (-1, 1), (1, 1), (1, -1)):
            x, z = sx * dx / 2, sz * dz / 2
            pts.append((cx + x * c + z * s, y, cz - x * s + z * c))
        self.quad(*pts, uv_scale=uv_scale)

    def octa(self, cx, cy, cz, rx, ry, rz):
        pts = [(cx, cy + ry, cz), (cx, cy - ry, cz),
               (cx + rx, cy, cz), (cx, cy, cz + rz),
               (cx - rx, cy, cz), (cx, cy, cz - rz)]
        idx = [self._v(p, (0.5, 0.5)) for p in pts]
        for i in range(4):
            a, b = idx[2 + i], idx[2 + (i + 1) % 4]
            self.faces.append((idx[0], b, a))
            self.faces.append((idx[1], a, b))

    def build(self, name, mat, collection, smooth=False):
        if not self.faces:
            return None
        obj = ml.mesh_object(name, self.verts, self.faces, mat,
                             uvs=self.uvs, smooth=smooth,
                             collection=collection)
        return obj


class Geo:
    """Routes geometry into (group, material, smooth) batches and builds
    one mesh object per bucket under a named group empty."""

    def __init__(self, collection, materials):
        self.collection = collection
        self.materials = materials
        self.batches = {}

    def batch(self, group, mat, smooth=False):
        key = (group, mat, smooth)
        if key not in self.batches:
            self.batches[key] = Batch()
        return self.batches[key]

    def box(self, group, mat, *a, **kw):
        self.batch(group, mat).box(*a, **kw)

    def quad(self, group, mat, *a, **kw):
        self.batch(group, mat).quad(*a, **kw)

    def tube(self, group, mat, *a, **kw):
        smooth = kw.pop('smooth', True)
        self.batch(group, mat, smooth=smooth).tube(*a, **kw)

    def cyl(self, group, mat, *a, **kw):
        smooth = kw.pop('smooth', True)
        self.batch(group, mat, smooth=smooth).cyl_y(*a, **kw)

    def finish(self, root, group_locations=None):
        """Build all buckets; group empties parented under root.  A group
        location moves the whole group (terrain props); geometry is then
        expected in group-local coordinates."""
        groups = {}
        for (group, mat, smooth), batch in sorted(self.batches.items()):
            if group not in groups:
                loc = (group_locations or {}).get(group, (0, 0, 0))
                empty = ml.empty(group, _b(loc), collection=self.collection)
                ml.parent_to(empty, root)
                groups[group] = empty
            name = f'{group}__{mat}' + ('_s' if smooth else '')
            obj = batch.build(name, self.materials[mat], self.collection,
                              smooth=smooth)
            if obj:
                ml.parent_to(obj, groups[group])
                if group_locations and group in group_locations:
                    # Geometry is group-local: inherit the group offset
                    # instead of parent_to's keep-world-transform default.
                    from mathutils import Matrix
                    obj.matrix_parent_inverse = Matrix.Identity(4)
        return groups


# ------------------------------------------------------------------ textures
def _value_noise(size, cells, seed):
    rng = random.Random(seed)
    grid = [[rng.random() for _ in range(cells + 1)] for _ in range(cells + 1)]
    out = []
    for y in range(size):
        gy = y / size * cells
        iy = int(gy) % cells
        fy = gy - int(gy)
        fy = fy * fy * (3 - 2 * fy)
        row = []
        for x in range(size):
            gx = x / size * cells
            ix = int(gx) % cells
            fx = gx - int(gx)
            fx = fx * fx * (3 - 2 * fx)
            a = grid[iy][ix] * (1 - fx) + grid[iy][ix + 1] * fx
            b = grid[iy + 1][ix] * (1 - fx) + grid[iy + 1][ix + 1] * fx
            row.append(a * (1 - fy) + b * fy)
        out.append(row)
    return out


def _hex_rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def make_texture(name, painter, size=192):
    """painter(u, v, noise_fields) -> (r, g, b) in sRGB 0..1.  Values are
    quantised so the embedded PNG stays small (docs/MODELS.md 2.4)."""
    fields = [_value_noise(size, c, seed)
              for c, seed in ((4, 11), (16, 23), (64, 37))]
    img = bpy.data.images.new(name, width=size, height=size, alpha=False)
    px = [0.0] * (size * size * 4)
    for y in range(size):
        for x in range(size):
            n = tuple(f[y][x] for f in fields)
            r, g, b = painter(x / size, y / size, n)
            i = (y * size + x) * 4
            q = 32
            px[i] = round(max(0.0, min(1.0, r)) * q) / q
            px[i + 1] = round(max(0.0, min(1.0, g)) * q) / q
            px[i + 2] = round(max(0.0, min(1.0, b)) * q) / q
            px[i + 3] = 1.0
    img.pixels = px
    img.pack()
    return img


def _shade(base, factor):
    return tuple(min(1.0, c * factor) for c in base)


def tex_asphalt(name):
    base = _hex_rgb('#34383c')

    def paint(u, v, n):
        f = 0.88 + 0.24 * n[0] + 0.10 * (n[2] - 0.5)
        if (u * 4) % 1 < 0.012 or (v * 4) % 1 < 0.012:
            f *= 0.72                      # expansion joints
        if n[1] > 0.86:
            f *= 0.82                      # patched / stained areas
        return _shade(base, f)
    return make_texture(name, paint)


def tex_concrete(name, base_hex='#9aa0a0'):
    base = _hex_rgb(base_hex)

    def paint(u, v, n):
        f = 0.92 + 0.14 * n[0] + 0.07 * (n[2] - 0.5)
        if (u * 3) % 1 < 0.014 or (v * 3) % 1 < 0.014:
            f *= 0.66                      # slab joints
        if n[1] < 0.16:
            f *= 0.88                      # weathering stains
        return _shade(base, f)
    return make_texture(name, paint)


def tex_deck(name):
    base = _hex_rgb('#3d4345')

    def paint(u, v, n):
        f = 0.90 + 0.18 * n[0] + 0.16 * (n[2] - 0.5)   # non-skid speckle
        # Tie-down padeyes on a regular grid.
        du = abs((u * 6) % 1 - 0.5)
        dv = abs((v * 6) % 1 - 0.5)
        if du < 0.05 and dv < 0.05:
            f *= 0.55
        if n[1] > 0.88:
            f *= 0.8                       # scuffed / stained patches
        return _shade(base, f)
    return make_texture(name, paint)


def tex_facade(name, wall_hex='#b4b8ba'):
    """One tile = 12 m x 12 m: three office floors with window bands.
    Used with uv_scale=12 so floors land every 4 m on any building."""
    wall = _hex_rgb(wall_hex)
    glass = _hex_rgb('#33454f')
    trim = _hex_rgb('#7e858a')

    def paint(u, v, n):
        floor_v = (v * 3) % 1
        f = 0.94 + 0.10 * n[0]
        if floor_v < 0.10:
            return _shade(trim, f)                     # slab edge band
        if 0.34 < floor_v < 0.82:
            if (u * 8) % 1 < 0.07:
                return _shade(trim, f)                 # mullions
            return _shade(glass, 0.85 + 0.45 * n[1])   # glazing variation
        return _shade(wall, f)
    return make_texture(name, paint)


def tex_cladding(name, base_hex):
    """Vertical ribbed metal cladding with horizontal seams + grime."""
    base = _hex_rgb(base_hex)

    def paint(u, v, n):
        rib = (u * 24) % 1
        f = 0.82 + 0.30 * abs(rib - 0.5) * 2
        f *= 0.94 + 0.10 * n[0]
        if (v * 2) % 1 < 0.02:
            f *= 0.7                                   # panel seam
        if v < 0.06:
            f *= 0.78                                  # ground grime
        if n[1] > 0.9:
            f *= 0.86                                  # rust weep patches
        return _shade(base, f)
    return make_texture(name, paint)


def tex_hull(name):
    """Painted steel plate with frame lines and rust streaks."""
    base = _hex_rgb('#6d767d')
    rust = _hex_rgb('#7a4a33')

    def paint(u, v, n):
        f = 0.92 + 0.14 * n[0] + 0.06 * (n[2] - 0.5)
        if (u * 8) % 1 < 0.012 or (v * 4) % 1 < 0.016:
            f *= 0.78                                  # plate seams
        streak = n[1] if (u * 8) % 1 < 0.10 else 0.0
        if streak > 0.55 and v < 0.75:
            t = min(1.0, (streak - 0.55) * 2.2) * 0.55
            c = _shade(base, f)
            return tuple(c[i] * (1 - t) + rust[i] * t for i in range(3))
        return _shade(base, f)
    return make_texture(name, paint)


def tex_camo(name):
    greens = [_hex_rgb(h) for h in
              ('#55613f', '#46543a', '#6b7248', '#3d4a33', '#7a7c55')]

    def paint(u, v, n):
        idx = int((n[0] * 0.65 + n[1] * 0.35) * len(greens) * 1.6) \
            % len(greens)
        return _shade(greens[idx], 0.92 + 0.14 * n[2])
    return make_texture(name, paint)


def tex_sandbag(name):
    base = _hex_rgb('#9a8a68')

    def paint(u, v, n):
        row = int(v * 8)
        uu = (u * 4 + (0.5 if row % 2 else 0.0)) % 1
        vv = (v * 8) % 1
        f = 0.9 + 0.16 * n[1]
        if uu < 0.06 or vv < 0.10:
            f *= 0.62                                  # gaps between bags
        else:
            f *= 0.92 + 0.16 * math.sin(uu * math.pi) * math.sin(vv * math.pi)
        return _shade(base, f)
    return make_texture(name, paint)


def tex_foliage(name, size=192):
    greens = [_hex_rgb(h) for h in ('#2e4a2a', '#3a5a30', '#47683a',
                                    '#243d24')]

    def paint(u, v, n):
        idx = int((n[1] * 0.6 + n[2] * 0.4) * len(greens) * 1.8) \
            % len(greens)
        return _shade(greens[idx], 0.85 + 0.3 * n[0])
    return make_texture(name, paint, size=size)


def tex_rock(name, base_hex='#7c7a74'):
    base = _hex_rgb(base_hex)

    def paint(u, v, n):
        f = 0.78 + 0.4 * n[0] + 0.18 * (n[2] - 0.5)
        if n[1] > 0.82:
            f *= 0.75
        return _shade(base, f)
    return make_texture(name, paint)


# ----------------------------------------------------------------- materials
def scene_materials(prefix, specs):
    """specs: {key: kwargs for ml.material}.  Textures are created by the
    caller and passed in as `texture=`."""
    mats = {}
    for key, kw in specs.items():
        double = kw.pop('double_sided', False)
        mat = ml.material(f'{prefix}_{key}', **kw)
        # glTF exporter: doubleSided == not use_backface_culling.
        if hasattr(mat, 'use_backface_culling'):
            mat.use_backface_culling = not double
        mats[key] = mat
    return mats


def lamp_materials(prefix):
    """Emissive lamp materials shared by airfield/carrier/site."""
    out = {}
    for key, hexcol in (('lamp_white', '#fff4d6'), ('lamp_amber', '#ffb84d'),
                        ('lamp_red', '#ff3b30'), ('lamp_green', '#2ee66b'),
                        ('lamp_blue', '#3b7bff')):
        out[key] = dict(color_hex=hexcol, metallic=0.0, roughness=0.4,
                        emission_hex=hexcol, emission_strength=2.6)
    return out


# ------------------------------------------------------------- placement aid
class Place:
    """Local frame (origin + yaw about +Y) for vehicles / equipment.
    Local axes: +x right, +y up, +z forward."""

    def __init__(self, x, y, z, yaw=0.0):
        self.o = (x, y, z)
        self.yaw = yaw
        self.c, self.s = math.cos(yaw), math.sin(yaw)

    def p(self, x, y, z):
        return (self.o[0] + x * self.c + z * self.s, self.o[1] + y,
                self.o[2] - x * self.s + z * self.c)

    def box(self, geo, group, mat, x, y, z, dx, dy, dz, yaw=0.0, **kw):
        c = self.p(x, y, z)
        geo.box(group, mat, c[0], c[1], c[2], dx, dy, dz,
                yaw=self.yaw + yaw, **kw)

    def tube(self, geo, group, mat, p1, p2, r, **kw):
        geo.tube(group, mat, self.p(*p1), self.p(*p2), r, **kw)


def vehicle(geo, group, place, mats, kind='truck', length=7.0, width=2.5,
            cab_h=2.6, body='veh_white', accent='veh_accent'):
    """Simplified ground vehicle facing local +z.  `mats` maps the fixed
    part roles (glass/tire/dark/tank/lamp_red) to material keys; body and
    accent are material keys directly."""
    w = width
    # wheels
    for sx in (-1, 1):
        for zz in (length * 0.32, -length * 0.32):
            place.tube(geo, group, mats['tire'],
                       (sx * (w / 2 - 0.18), 0.48, zz),
                       (sx * (w / 2 + 0.05), 0.48, zz), 0.48, seg=5)
    if kind == 'tanker':
        place.box(geo, group, body, 0, cab_h / 2 + 0.4,
                  length / 2 - 1.1, w, cab_h - 0.6, 2.0)      # cab
        place.box(geo, group, mats['glass'], 0, cab_h - 0.15,
                  length / 2 - 0.35, w - 0.3, 0.8, 0.5)       # windshield
        c1 = place.p(0, 1.75, length / 2 - 2.4)
        c2 = place.p(0, 1.75, -length / 2 + 0.5)
        geo.tube(group, mats['tank'], c1, c2, 1.15, seg=12,
                 cap_end=True, uv_scale=6.0)
        place.box(geo, group, accent, 0, 1.75, -0.4, w + 0.06, 0.5,
                  length - 3.4)                                # stripe
    elif kind == 'bus':
        place.box(geo, group, body, 0, 1.95, 0, w, 2.5, length)
        place.box(geo, group, mats['glass'], 0, 2.55, 0, w + 0.04, 0.85,
                  length - 0.7)
        place.box(geo, group, accent, 0, 1.15, 0, w + 0.04, 0.4,
                  length - 0.2)
    elif kind == 'fire':
        place.box(geo, group, body, 0, 1.8, 0, w, 2.2, length)
        place.box(geo, group, mats['glass'], 0, 2.35, length / 2 - 1.0,
                  w - 0.3, 0.9, 1.6)
        place.box(geo, group, mats['dark'], 0, 3.05, -0.3, w - 0.8, 0.35,
                  length - 2.2)                                # ladder
        place.box(geo, group, mats['lamp_red'], 0, 3.1, length / 2 - 1.0,
                  1.2, 0.28, 0.5)
    elif kind == 'tractor':
        place.box(geo, group, body, 0, 1.05, 0, w, 1.3, length)
        place.box(geo, group, mats['glass'], 0, 1.95, 0.2, w - 0.5, 0.75,
                  length * 0.45)
        place.box(geo, group, accent, 0, 0.62, 0, w + 0.04, 0.35,
                  length - 0.2)
    else:  # truck / pickup with cargo box
        place.box(geo, group, body, 0, cab_h / 2 + 0.4,
                  length / 2 - 1.05, w, cab_h - 0.6, 1.9)
        place.box(geo, group, mats['glass'], 0, cab_h - 0.2,
                  length / 2 - 0.35, w - 0.3, 0.75, 0.45)
        place.box(geo, group, accent, 0, 1.85, -length * 0.16,
                  w, 2.1, length * 0.62)


# ------------------------------------------------------------------- airport
def build_airport(coll):
    mats = scene_materials('scene-airport', {
        'asphalt': dict(color_hex='#34383c', metallic=0.0, roughness=0.94,
                        texture=tex_asphalt('scene-airport_asphalt')),
        'concrete': dict(color_hex='#878d8d', metallic=0.0, roughness=0.92,
                         texture=tex_concrete('scene-airport_concrete', '#878d8d')),
        'facade': dict(color_hex='#b4b8ba', metallic=0.05, roughness=0.7,
                       texture=tex_facade('scene-airport_facade')),
        'cladding': dict(color_hex='#7c877e', metallic=0.25, roughness=0.55,
                         texture=tex_cladding('scene-airport_cladding',
                                              '#7c877e')),
        'paint_white': dict(color_hex='#e8e9e4', metallic=0.0,
                            roughness=0.85),
        'paint_yellow': dict(color_hex='#d8a723', metallic=0.0,
                             roughness=0.85),
        'glass': dict(color_hex='#2c4453', metallic=0.4, roughness=0.16,
                      alpha=0.72),
        'dark': dict(color_hex='#2b2f33', metallic=0.3, roughness=0.7),
        'steel': dict(color_hex='#7d868e', metallic=0.7, roughness=0.42),
        'roof': dict(color_hex='#565c5e', metallic=0.05, roughness=0.9),
        'tank_white': dict(color_hex='#c9ccca', metallic=0.2,
                           roughness=0.5),
        'rust': dict(color_hex='#7a4a33', metallic=0.1, roughness=0.9),
        'veh_white': dict(color_hex='#dfe2e0', metallic=0.15,
                          roughness=0.5),
        'veh_accent': dict(color_hex='#2e6da8', metallic=0.15,
                           roughness=0.5),
        'veh_red': dict(color_hex='#b0332a', metallic=0.15, roughness=0.5),
        'veh_yellow': dict(color_hex='#d8a723', metallic=0.15,
                           roughness=0.55),
        'tire': dict(color_hex='#1c1e20', metallic=0.0, roughness=0.95),
        'orange': dict(color_hex='#e06a1e', metallic=0.0, roughness=0.7),
        'container_a': dict(color_hex='#4a6b7a', metallic=0.3,
                            roughness=0.65),
        'container_b': dict(color_hex='#8a5a3a', metallic=0.3,
                            roughness=0.65),
        **lamp_materials('scene-airport'),
    })
    geo = Geo(coll, mats)
    P, M, L = 'pavement', 'markings', 'lights'

    # ---- pavement (thin surfaces just above ground y=0) -----------------
    geo.batch(P, 'asphalt').flat_quad(0, 0.12, 0, 68, 2400, uv_scale=24)
    for s in (-1, 1):  # blast pads / overruns
        geo.batch(P, 'asphalt').flat_quad(0, 0.1, s * 1255, 68, 110,
                                          uv_scale=24)
    geo.batch(P, 'asphalt').flat_quad(95, 0.1, 0, 24, 2300, uv_scale=24)
    for z in (-900, -450, 0, 450, 900):  # connectors runway<->taxiway
        geo.batch(P, 'asphalt').flat_quad(70.5, 0.1, z, 73, 24,
                                          uv_scale=24)
    geo.batch(P, 'concrete').flat_quad(208.5, 0.08, -120, 203, 1320,
                                       uv_scale=18)
    geo.batch(P, 'asphalt').flat_quad(316, 0.08, -120, 12, 1320,
                                      uv_scale=18)

    # ---- runway markings (y just above the 0.12 slab) ------------------
    my = 0.17
    for s in (-1, 1):
        geo.batch(M, 'paint_white').flat_quad(s * 32.4, my, 0, 0.9, 2390)
    z = -1040.0
    while z <= 1040:  # centreline dashes 30 m / 20 m gap
        geo.batch(M, 'paint_white').flat_quad(0, my, z, 0.9, 30)
        z += 50
    for s in (-1, 1):  # threshold piano keys + TDZ + aiming bars
        for i in range(8):
            x = -26.25 + i * 7.5
            geo.batch(M, 'paint_white').flat_quad(
                x, my, s * (1200 - 28.5), 2.6, 45)
        for d in (150, 240, 330, 420):
            for sx in (-1, 1):
                geo.batch(M, 'paint_white').flat_quad(
                    sx * 12, my, s * (1200 - d), 3.2, 22)
        for sx in (-1, 1):  # aiming-point bars at 300 m
            geo.batch(M, 'paint_white').flat_quad(
                sx * 15, my, s * 900, 5, 45)
        for i in range(4):  # blast-pad chevrons
            geo.batch(M, 'paint_yellow').flat_quad(
                -18 + i * 12, 0.15, s * 1255, 2.2, 62,
                yaw=s * 0.62)
    # taxiway centreline + connectors + hold-short bars
    geo.batch(M, 'paint_yellow').flat_quad(95, 0.15, 0, 0.45, 2290)
    for z in (-900, -450, 0, 450, 900):
        geo.batch(M, 'paint_yellow').flat_quad(70.5, 0.15, z, 73, 0.45)
        for dx in (-1.1, 1.1):
            geo.batch(M, 'paint_yellow').flat_quad(50 + dx, 0.15, z,
                                                   0.45, 20)
    for z in (-620, -470, -320, -80, 100, 240):  # apron lead-in lines
        geo.batch(M, 'paint_yellow').flat_quad(131, 0.13, z, 48, 0.4)
        geo.batch(M, 'paint_white').flat_quad(150, 0.13, z, 0.4, 26)

    # ---- airfield lights ----------------------------------------------
    def edge_light(x, z, lamp='lamp_white', h=0.75):
        if h > 0.6:
            geo.tube(L, 'dark', (x, 0, z), (x, h, z), 0.09, seg=3)
        geo.batch(L, lamp, smooth=True).octa(x, h + 0.16, z, 0.2, 0.17, 0.2)

    for i in range(17):
        z = -1200 + i * 150
        lamp = 'lamp_amber' if abs(z) > 900 else 'lamp_white'
        edge_light(-37, z, lamp)
        edge_light(37, z, lamp)
    for s in (-1, 1):  # threshold green / end red rows
        for i in range(9):
            x = -32 + i * 8
            geo.batch(L, 'lamp_green', smooth=True).octa(x, 0.35, s * 1204,
                                            0.24, 0.2, 0.24)
            geo.batch(L, 'lamp_red', smooth=True).octa(x, 0.35, s * 1196,
                                          0.24, 0.2, 0.24)
    for i in range(12):  # taxiway edge blue
        z = -1100 + i * 200
        edge_light(81.5, z, 'lamp_blue', h=0.42)
        edge_light(108.5, z, 'lamp_blue', h=0.42)
    for s in (-1, 1):  # approach light bars beyond each threshold
        for i in range(1, 8):
            z = s * (1200 + i * 60)
            h = 1.2 + i * 0.55
            geo.tube(L, 'steel', (0, 0, z), (0, h, z), 0.14, seg=3)
            w = 12.0 if i == 5 else 4.2      # 300 m crossbar
            geo.tube(L, 'lamp_white', (-w / 2, h + 0.15, z),
                     (w / 2, h + 0.15, z), 0.17, seg=4)
        # PAPI units beside the touchdown zone
        for i in range(4):
            x = -46 - i * 4.5
            geo.box(L, 'dark', x, 0.55, s * 905, 1.6, 0.8, 0.9)
            geo.batch(L, 'lamp_white' if i < 2 else 'lamp_red',
                      smooth=True).octa(
                x, 0.75, s * 904.4, 0.55, 0.24, 0.18)
        # localizer antenna array past the far end
        for i in range(5):
            x = -18 + i * 9
            geo.tube(L, 'steel', (x, 0, s * 1360), (x, 3.2, s * 1360),
                     0.1, seg=3)
            geo.tube(L, 'steel', (x - 0.7, 3.4, s * 1360),
                     (x + 0.7, 3.4, s * 1360), 0.32, seg=3)
    # glide-slope mast + taxiway signs
    geo.tube(L, 'steel', (58, 0, -905), (58, 13, -905), 0.22, seg=5)
    for y in (4, 8, 12):
        geo.box(L, 'steel', 58, y, -905, 1.8, 0.7, 0.3)
    for z in (-900, -450, 0, 450, 900):
        geo.box(L, 'dark', 76, 0.8, z + 16, 2.6, 1.1, 0.25)
        geo.quad(L, 'paint_yellow', (74.85, 0.45, z + 15.86),
                 (77.15, 0.45, z + 15.86), (77.15, 1.25, z + 15.86),
                 (74.85, 1.25, z + 15.86))

    # ---- hangars (wrap legacy blocks 54x54x18 at z=-620/-470/-320) -----
    def hangar(zc):
        g = 'hangars'
        profile = [(-34, 0), (-34, 13)]
        for i in range(1, 10):
            x = -34 + 68 * i / 10
            profile.append((x, 13 + 9 * math.sqrt(max(
                0.0, 1 - (x / 34) ** 2))))
        profile += [(34, 13), (34, 0)]
        rings = [[(190 + x, y, zc + dz) for x, y in profile]
                 for dz in (-38, 38)]
        batch = geo.batch(g, 'cladding')
        batch._loft(rings, uv_scale=10, closed=False,
                    cap_start=True, cap_end=True)
        # big segmented door on the apron (-X) face
        geo.box(g, 'cladding', 155.6, 6.2, zc, 0.7, 12.4, 54, uv_scale=7)
        for dz in (-27, 27):
            geo.box(g, 'dark', 155.2, 6.2, zc + dz, 0.35, 12.4, 0.6)
        geo.box(g, 'dark', 155.2, 12.7, zc, 0.5, 0.7, 55)
        # side window strips + roof vents + rear annex
        for s in (-1, 1):
            geo.box(g, 'glass', 190, 9.5, zc + s * 38.2, 44, 2.6, 0.4)
        for dz in (-20, 0, 20):
            geo.box(g, 'steel', 190, 22.6, zc + dz, 3.2, 1.6, 3.2)
        geo.box(g, 'concrete', 230, 4, zc + 18, 12, 8, 26, uv_scale=10)
        geo.box(g, 'roof', 230, 8.3, zc + 18, 13, 0.6, 27)

    for zc in (-620, -470, -320):
        hangar(zc)

    # ---- cargo shed -----------------------------------------------------
    g = 'cargo'
    geo.box(g, 'cladding', 195, 6, -235, 54, 12, 64, uv_scale=10)
    roof = geo.batch(g, 'roof')
    roof._loft([[(168, 12, -267), (195, 15.5, -267), (222, 12, -267)],
                [(168, 12, -203), (195, 15.5, -203), (222, 12, -203)]],
               uv_scale=10, closed=False, cap_start=True, cap_end=True)
    for i in range(2):
        geo.box(g, 'dark', 167.6, 4.5, -251 + i * 32, 0.6, 9, 24)
    for i in range(6):  # containers + crates beside the shed
        geo.box(g, 'container_a' if i % 2 else 'container_b',
                248 + (i % 2) * 7, 1.4 + (i // 4) * 2.7,
                -262 + (i % 4) * 13.5, 2.5, 2.6, 12.2, uv_scale=6)
    for i in range(4):
        geo.box(g, 'container_b', 158 + (i % 3) * 3.4, 0.9,
                -190 + (i // 3) * 3.6, 3, 1.8, 3.2)

    # ---- terminal (wraps 76x76x24 at z=-80) -----------------------------
    g = 'terminal'
    geo.box(g, 'facade', 192, 12.5, -80, 84, 25, 120, uv_scale=12)
    geo.box(g, 'roof', 192, 25.4, -80, 86, 0.8, 122)
    geo.box(g, 'concrete', 205, 27.5, -80, 40, 3.4, 60, uv_scale=10)
    geo.box(g, 'glass', 149.6, 3.4, -80, 0.8, 6.8, 104)   # curtain wall
    geo.box(g, 'steel', 143, 7.6, -80, 14, 0.7, 90)       # canopy
    for z in range(-120, -39, 16):
        geo.tube(g, 'steel', (137, 0, z), (137, 7.4, z), 0.28, seg=6)
    for i in range(4):                                     # roof plant
        geo.box(g, 'steel', 172 + (i % 2) * 36, 26.8,
                -118 + (i // 2) * 72, 10, 2.2, 13, uv_scale=8)
    geo.tube(g, 'steel', (222, 25, -38), (222, 40, -38), 0.18, seg=5)
    geo.box(g, 'dark', 222, 37, -38, 3.4, 0.3, 0.3)
    for zc, yaw in ((-118, 0.42), (-44, -0.42)):           # jet bridges
        pl = Place(150, 0, zc, yaw)
        pl.box(geo, g, 'veh_white', -13, 6.4, 0, 26, 2.6, 3.0)
        pl.box(geo, g, 'glass', -13, 7.1, 0, 26, 0.9, 3.06)
        pl.box(geo, g, 'dark', -24, 5.2, 0, 4.5, 3.4, 3.6)
        pl.tube(geo, g, 'steel', (-20, 0, 0), (-20, 5.2, 0), 0.4, seg=6)
        pl.tube(geo, g, 'tire', (-20, 0.7, -1.1), (-20, 0.7, 1.1), 0.7,
                seg=8)

    # ---- fire station / ops (wrap 28x28x14 at z=100 / 240) --------------
    g = 'fire_station'
    geo.box(g, 'facade', 190, 7.75, 100, 38, 15.5, 46, uv_scale=12)
    geo.box(g, 'roof', 190, 15.9, 100, 40, 0.8, 48)
    geo.box(g, 'veh_red', 190, 11.6, 100, 38.4, 1.6, 46.4)
    geo.box(g, 'dark', 170.6, 4.2, 100, 0.7, 8.4, 40)
    geo.box(g, 'glass', 170.2, 6.8, 100, 0.3, 1.4, 38)
    for i in range(5):
        geo.box(g, 'steel', 170.2, 4.2, 80.5 + i * 9.75, 0.35, 8.4, 0.55)
    geo.box(g, 'concrete', 204, 10, 124, 10, 20, 10, uv_scale=10)
    geo.box(g, 'glass', 204, 18.6, 124, 10.4, 2.4, 10.4)
    g = 'ops'
    geo.box(g, 'facade', 190, 8, 240, 38, 16, 50, uv_scale=12)
    geo.box(g, 'roof', 190, 16.4, 240, 40, 0.8, 52)
    geo.box(g, 'glass', 170.6, 3.2, 240, 0.7, 6.4, 30)
    for i in range(3):
        geo.box(g, 'steel', 182 + i * 9, 17.6, 232, 6, 1.8, 8)
    geo.tube(g, 'steel', (204, 16, 258), (204, 30, 258), 0.16, seg=5)
    geo.box(g, 'dark', 204, 27, 258, 2.6, 0.25, 0.25)
    # admin annex behind the tower
    geo.box(g, 'facade', 252, 6, 332, 34, 12, 40, uv_scale=12)
    geo.box(g, 'roof', 252, 12.4, 332, 36, 0.8, 42)

    # ---- control tower (wraps 18x18x66 at z=390) ------------------------
    g = 'tower'
    geo.box(g, 'concrete', 190, 4, 390, 30, 8, 30, uv_scale=10)
    geo.box(g, 'cladding', 190, 32, 390, 18.6, 48, 18.6, uv_scale=10)
    for sx in (-1, 1):
        for sz in (-1, 1):
            geo.box(g, 'steel', 190 + sx * 9.5, 32, 390 + sz * 9.5,
                    1.1, 48, 1.1)
    for y in (16, 26, 36, 46):
        geo.box(g, 'glass', 180.5, y, 390, 0.5, 2.2, 9)
    geo.box(g, 'dark', 190, 56.4, 390, 20.4, 0.9, 20.4)
    geo.box(g, 'glass', 190, 59.4, 390, 19.5, 5.2, 19.5)
    for sx in (-1, 1):
        for sz in (-1, 1):
            geo.box(g, 'dark', 190 + sx * 9.8, 59.4, 390 + sz * 9.8,
                    0.8, 5.4, 0.8)
    geo.box(g, 'dark', 190, 62.4, 390, 21, 1.0, 21)
    geo.box(g, 'cladding', 190, 64.6, 390, 18.6, 3.6, 18.6, uv_scale=10)
    geo.tube(g, 'steel', (190, 66, 390), (190, 77, 390), 0.22, seg=5)
    geo.box(g, 'dark', 190, 73, 390, 5.5, 0.28, 0.28)
    geo.batch(g, 'lamp_red', smooth=True).sphere(
        190, 77.4, 390, 0.45, 0.45, 0.45, seg=8, rings_n=5)
    geo.cyl(g, 'steel', 190, 67.6, 384, 1.6, 2.4, seg=10)   # radar pedestal
    geo.box(g, 'veh_white', 190, 69.3, 384, 9.5, 1.5, 0.5, yaw=0.5)
    geo.box(g, 'facade', 214, 5, 398, 20, 10, 26, uv_scale=12)
    geo.box(g, 'roof', 214, 10.4, 398, 22, 0.8, 28)

    # ---- fuel farm -------------------------------------------------------
    g = 'fuel_farm'
    for cx, cz in ((258, -572), (288, -572), (258, -516), (288, -516)):
        geo.cyl(g, 'tank_white', cx, 6, cz, 11, 12, seg=12, uv_scale=10)
        geo.batch(g, 'tank_white', smooth=True).lathe_y(
            cx, cz, [(11, 12), (9.5, 13.1), (6, 13.9), (0.01, 14.3)],
            seg=12, uv_scale=10)
        geo.cyl(g, 'rust', cx, 0.8, cz, 11.15, 1.6, seg=12,
                cap_top=False, uv_scale=10)
        geo.tube(g, 'steel', (cx + 11.4, 0, cz), (cx + 11.4, 12.6, cz),
                 0.16, seg=4)
    # bund wall + pump house + pipe run to the apron
    for x, z, dx, dz in ((273, -592, 70, 1.2), (273, -496, 70, 1.2),
                         (238.5, -544, 1.2, 97), (307.5, -544, 1.2, 97)):
        geo.box(g, 'concrete', x, 0.9, z, dx, 1.8, dz, uv_scale=8)
    geo.box(g, 'cladding', 246, 3, -544, 12, 6, 16, uv_scale=9)
    geo.box(g, 'roof', 246, 6.3, -544, 13, 0.6, 17)
    for dz in (-1.2, 1.2):
        geo.tube(g, 'steel', (240, 1.1, -544 + dz), (150, 1.1, -544 + dz),
                 0.42, seg=7)
    for x in range(160, 241, 20):
        geo.box(g, 'concrete', x, 0.5, -544, 1.2, 1.0, 4.2)

    # ---- radar station ---------------------------------------------------
    g = 'radar'
    bx, bz = 268, 30
    for sx in (-1, 1):
        for sz in (-1, 1):
            geo.tube(g, 'steel', (bx + sx * 5, 0, bz + sz * 5),
                     (bx + sx * 2.2, 22, bz + sz * 2.2), 0.3, seg=5)
    for y in (6, 12, 18):
        r = 5 - (y / 22) * 2.8
        for a, b in (((-r, -r), (r, -r)), ((r, -r), (r, r)),
                     ((r, r), (-r, r)), ((-r, r), (-r, -r))):
            geo.tube(g, 'steel', (bx + a[0], y, bz + a[1]),
                     (bx + b[0], y, bz + b[1]), 0.14, seg=4)
    geo.box(g, 'steel', bx, 22.6, bz, 6.5, 1.2, 6.5)
    geo.cyl(g, 'dark', bx, 24.2, bz, 1.8, 2.2, seg=10)
    geo.box(g, 'veh_white', bx, 26.4, bz, 15, 2.6, 0.7, yaw=-0.35)
    geo.box(g, 'dark', bx, 26.4, bz, 15.2, 0.5, 0.9, yaw=-0.35)
    # radome on a pedestal + equipment cabin
    geo.cyl(g, 'concrete', 268, 4, 96, 5.5, 8, seg=14, uv_scale=9)
    geo.batch(g, 'veh_white', smooth=True).sphere(
        268, 12.5, 96, 7, 6.4, 7, seg=16, rings_n=9, uv_scale=8)
    geo.box(g, 'cladding', 252, 2.8, 62, 14, 5.6, 9, uv_scale=9)
    geo.box(g, 'roof', 252, 5.9, 62, 15, 0.6, 10)
    geo.box(g, 'dark', 252, 2.6, 66.6, 5, 3.4, 0.4)

    # ---- apron equipment, vehicles, masts, fence -------------------------
    g = 'vehicles'
    vm = dict(body='veh_white', accent='veh_accent', glass='glass',
              tire='tire', dark='dark', tank='tank_white',
              lamp_red='lamp_red')
    vehicle(geo, g, Place(138, 0, -468, 0.2), vm, 'tanker', 10.5, 2.6,
            body='veh_white', accent='veh_red')
    vehicle(geo, g, Place(142, 0, -612, -0.15), vm, 'tanker', 10.5, 2.6,
            body='veh_white', accent='veh_accent')
    vehicle(geo, g, Place(140, 0, -84, 0.0), vm, 'bus', 11, 2.6)
    vehicle(geo, g, Place(160, 0, 100, -math.pi / 2), vm, 'fire', 9.5,
            2.7, body='veh_red')
    vehicle(geo, g, Place(146, 0, -300, 0.9), vm, 'tractor', 4.6, 2.2,
            body='veh_yellow', accent='dark')
    vehicle(geo, g, Place(146, 0, 228, -0.4), vm, 'tractor', 4.6, 2.2,
            body='veh_white', accent='veh_accent')
    vehicle(geo, g, Place(150, 0, -196, 0.1), vm, 'truck', 8.5, 2.5)
    vehicle(geo, g, Place(196, 0, 372, 2.8), vm, 'truck', 6.4, 2.3,
            body='veh_accent', accent='veh_white')
    for i in range(2):  # baggage cart train
        pl = Place(152 - i * 5.2, 0, -140, math.pi / 2)
        pl.box(geo, g, 'steel', 0, 1.15, 0, 2.0, 1.5, 3.4)
        pl.box(geo, g, 'container_a', 0, 2.15, 0, 1.9, 0.6, 3.2)
        for sx in (-1, 1):
            for zz in (-1.2, 1.2):
                pl.tube(geo, g, 'tire', (sx * 0.8, 0.4, zz),
                        (sx * 1.05, 0.4, zz), 0.4, seg=6)
    for i in range(12):  # traffic cones on the apron
        x = 122 + (i % 6) * 4.5
        z = -560 + (i // 6) * 330 + (i % 3) * 6
        geo.tube(g, 'orange', (x, 0.05, z), (x, 0.85, z), 0.34, seg=5,
                 r2=0.07)
    for i in range(4):   # ground power carts
        pl = Place(158, 0, -640 + i * 150, 0.3)
        pl.box(geo, g, 'veh_yellow', 0, 0.95, 0, 1.7, 1.3, 3.0)
        pl.box(geo, g, 'dark', 0, 1.75, 0, 1.5, 0.3, 2.6)
        for sx in (-1, 1):
            pl.tube(geo, g, 'tire', (sx * 0.7, 0.35, 0.9),
                    (sx * 0.95, 0.35, 0.9), 0.35, seg=6)
            pl.tube(geo, g, 'tire', (sx * 0.7, 0.35, -0.9),
                    (sx * 0.95, 0.35, -0.9), 0.35, seg=6)

    g = 'misc'
    for z in (-660, -440, -220, 0, 220, 440):   # apron floodlight masts
        geo.tube(g, 'steel', (128, 0, z), (128, 25, z), 0.34, seg=6,
                 r2=0.2)
        geo.box(g, 'dark', 126.6, 25.4, z, 1.2, 1.7, 4.6)
        geo.box(g, 'lamp_white', 125.9, 25.4, z, 0.3, 1.1, 4.2)
    for x, z in ((-72, 180), (62, -760)):       # windsocks
        geo.tube(g, 'steel', (x, 0, z), (x, 7.5, z), 0.16, seg=5)
        for i, mat in enumerate(('orange', 'veh_white', 'orange',
                                 'veh_white')):
            geo.tube(g, mat, (x + i * 1.15, 7.3 - i * 0.12, z),
                     (x + (i + 1) * 1.15, 7.18 - i * 0.12, z),
                     0.55 - i * 0.1, seg=6, r2=0.45 - i * 0.1)
    # perimeter fence: sparse posts + two rails on the building side
    for i in range(25):
        z = -800 + i * 57.5
        geo.tube(g, 'steel', (326, 0, z), (326, 2.6, z), 0.11, seg=3)
    for y in (1.4, 2.5):
        geo.box(g, 'steel', 326, y, -110, 0.07, 0.07, 1380)
    geo.box(g, 'cladding', 320, 2.6, 520, 10, 5.2, 14, uv_scale=9)
    geo.box(g, 'roof', 320, 5.5, 520, 11, 0.6, 15)
    geo.box(g, 'glass', 314.8, 3.2, 520, 0.4, 2.0, 10)

    root = ml.empty('root_scene-airport', (0, 0, 0), collection=coll)
    geo.finish(root)
    return root


# ------------------------------------------------------------------- carrier
def build_carrier(coll):
    """Bow is +Z; stern and wake towards -Z.  Deck top y=24 exactly,
    island body wraps x 42..58 / z -66..-50 up to y=48 (判定 anchors)."""
    mats = scene_materials('scene-carrier', {
        'deck': dict(color_hex='#3d4345', metallic=0.05, roughness=0.92,
                     texture=tex_deck('scene-carrier_deck')),
        'hull': dict(color_hex='#6d767d', metallic=0.25, roughness=0.62,
                     texture=tex_hull('scene-carrier_hull')),
        'cladding': dict(color_hex='#7d868e', metallic=0.25, roughness=0.55,
                         texture=tex_cladding('scene-carrier_cladding',
                                              '#7d868e')),
        'hull_red': dict(color_hex='#6e3a2c', metallic=0.05, roughness=0.85),
        'boot': dict(color_hex='#22262a', metallic=0.1, roughness=0.8),
        'glass': dict(color_hex='#22343f', metallic=0.4, roughness=0.16,
                      alpha=0.8),
        'dark': dict(color_hex='#2b2f33', metallic=0.3, roughness=0.7),
        'steel': dict(color_hex='#7d868e', metallic=0.7, roughness=0.42),
        'white': dict(color_hex='#dfe2e0', metallic=0.1, roughness=0.55),
        'bronze': dict(color_hex='#8a6a3a', metallic=0.8, roughness=0.4,
                       double_sided=True),
        'paint_white': dict(color_hex='#e8e9e4', metallic=0.0,
                            roughness=0.85),
        'paint_yellow': dict(color_hex='#d8a723', metallic=0.0,
                             roughness=0.85),
        'paint_red': dict(color_hex='#b0332a', metallic=0.0, roughness=0.8),
        'tire': dict(color_hex='#1c1e20', metallic=0.0, roughness=0.95),
        'veh_yellow': dict(color_hex='#d8a723', metallic=0.15,
                           roughness=0.55),
        'veh_red': dict(color_hex='#b0332a', metallic=0.15, roughness=0.5),
        'wake': dict(color_hex='#cfe4ea', metallic=0.0, roughness=0.35,
                     alpha=0.22, double_sided=True),
        'wake_foam': dict(color_hex='#eef6f8', metallic=0.0, roughness=0.4,
                          alpha=0.42, double_sided=True),
        **lamp_materials('scene-carrier'),
    })
    geo = Geo(coll, mats)

    # ---- hull loft (red below waterline, black boot-top, grey topsides)
    profile = [(0.0, 0.0), (0.55, 0.01), (0.82, 0.11), (0.94, 0.33),
               (0.96, 0.405), (0.985, 0.52), (1.0, 0.705), (1.0, 0.888),
               (0.99, 1.0)]
    sections = [(-188, 34, -6), (-170, 38, -9), (-120, 40, -10),
                (-40, 40.5, -10), (40, 40.5, -10), (100, 39, -9.5),
                (140, 33, -7), (164, 24, -3.5), (178, 15, 1),
                (186, 8, 7), (189.5, 2.5, 14)]
    rings = []
    for z, hb, keel in sections:
        star = [(xf * hb, keel + yf * (22.6 - keel), z)
                for xf, yf in profile]
        rings.append(star + [(-x, y, z) for x, y, _ in reversed(star[1:])])
    for ri in range(len(rings) - 1):
        for i in range(len(rings[0])):
            j = (i + 1) % len(rings[0])
            quad = (rings[ri][i], rings[ri][j],
                    rings[ri + 1][j], rings[ri + 1][i])
            ymid = sum(p[1] for p in quad) / 4
            mat = 'hull_red' if ymid < 0.8 else \
                'boot' if ymid < 3.2 else 'hull'
            geo.batch('hull', mat, smooth=True).quad(*quad, uv_scale=14)
    # stern transom + hangar door
    geo.batch('hull', 'hull')._fan((0, 10, -188), rings[0], flip=True,
                                   uv_scale=14)
    geo.box('hull', 'dark', 0, 14.5, -188.6, 27, 11, 1.2)
    for i in range(5):
        geo.box('hull', 'steel', -10.8 + i * 5.4, 14.5, -189.3, 0.5, 11,
                0.4)
    geo.box('hull', 'paint_white', 0, 21.4, -189.2, 18, 1.1, 0.4)
    # bulbous bow, shafts, propellers, rudders
    geo.batch('hull', 'hull_red', smooth=True).sphere(
        0, -4.5, 185, 2.1, 2.5, 9, seg=10, rings_n=6, uv_scale=8)
    for sx in (-1, 1):
        geo.tube('hull', 'steel', (sx * 11, -4.6, -166),
                 (sx * 11, -6.4, -184), 0.55, seg=7)
        geo.tube('hull', 'steel', (sx * 11, -1.5, -176),
                 (sx * 11, -6.2, -182), 0.4, seg=5)
        geo.tube('hull', 'bronze', (sx * 11, -6.4, -183),
                 (sx * 11, -6.4, -186.5), 0.85, seg=8, r2=0.4)
        for k in range(5):
            a = k * 2 * math.pi / 5 + 0.4
            d = (math.cos(a), math.sin(a))
            c = (sx * 11, -6.4, -185.2)
            pts = [(c[0] + d[0] * 0.9, c[1] + d[1] * 0.9, c[2] - 0.6),
                   (c[0] + d[0] * 0.9, c[1] + d[1] * 0.9, c[2] + 0.6),
                   (c[0] + d[0] * 4.3, c[1] + d[1] * 4.3, c[2] + 0.15),
                   (c[0] + d[0] * 4.3, c[1] + d[1] * 4.3, c[2] - 0.95)]
            geo.quad('hull', 'bronze', *pts, uv_scale=3)
        geo.box('hull', 'hull_red', sx * 11, -5.5, -189.5, 0.8, 8.5, 5.5)
    # anchor hawse pipes on the bow
    for sx in (-1, 1):
        geo.tube('hull', 'dark', (sx * 13.5, 15, 168), (sx * 15.5, 15, 166),
                 1.5, seg=9, cap_end=True)

    # ---- flight deck (top exactly y=24) + catwalk -----------------------
    deck_outline = [(-40, -190), (40, -190), (42, -150), (42, 95),
                    (31, 148), (13, 181), (0, 190), (-13, 181),
                    (-31, 148), (-42, 95), (-42, -150)]
    geo.batch('deck', 'deck').slab(deck_outline, 22.6, 24.0, uv_scale=12)
    walk = [(-41.5, -190), (41.5, -190), (43.6, -150), (43.6, 95),
            (32, 147), (13.5, 180), (0, 190), (-13.5, 180),
            (-32, 147), (-43.6, 95), (-43.6, -150)]
    geo.batch('deck', 'dark').slab(walk, 21.1, 22.0, uv_scale=12)
    for sx in (-1, 1):  # catwalk railing on the straight sections
        for z in range(-148, 96, 16):
            geo.box('deck', 'steel', sx * 43.3, 22.9, z, 0.14, 1.8, 0.14)
        geo.box('deck', 'steel', sx * 43.3, 23.75, -26, 0.09, 0.09, 244)
        geo.box('deck', 'steel', sx * 43.3, 23.1, -26, 0.07, 0.07, 244)

    # ---- deck markings ---------------------------------------------------
    M = 'markings'
    my = 24.06
    inset = [(-38, -188), (38, -188), (40, -150), (40, 93), (29.5, 145),
             (12, 178), (0, 186.5), (-12, 178), (-29.5, 145), (-40, 93),
             (-40, -150)]
    for i in range(len(inset)):
        x1, z1 = inset[i]
        x2, z2 = inset[(i + 1) % len(inset)]
        length = math.hypot(x2 - x1, z2 - z1)
        geo.batch(M, 'paint_white').flat_quad(
            (x1 + x2) / 2, my, (z1 + z2) / 2, 0.55, length,
            yaw=math.atan2(x2 - x1, z2 - z1))
    # angled landing strip: 9 degrees to port, stern -> midship
    ang = math.radians(9)
    d = (math.sin(ang), math.cos(ang))          # along-strip (x, z)
    perp = (math.cos(ang), -math.sin(ang))
    s0 = (-25, -187)

    def strip_point(along, across):
        return (s0[0] + d[0] * along + perp[0] * across,
                s0[1] + d[1] * along + perp[1] * across)

    for across in (-12, 12):
        cx, cz = strip_point(137, across)
        geo.batch(M, 'paint_white').flat_quad(cx, my, cz, 0.6, 274,
                                              yaw=ang)
    for along in range(18, 268, 16):            # strip centreline dashes
        cx, cz = strip_point(along, 0)
        geo.batch(M, 'paint_white').flat_quad(cx, my, cz, 0.5, 8, yaw=ang)
    for along in (30, 105):                     # touchdown zone bars
        for across in (-6, 6):
            cx, cz = strip_point(along, across)
            geo.batch(M, 'paint_white').flat_quad(cx, my, cz, 2.2, 12,
                                                  yaw=ang)
    for i, along in enumerate((45, 60, 75, 90)):  # arrestor wires
        cx, cz = strip_point(along, 0)
        geo.box(M, 'dark', cx, 24.16, cz, 25, 0.22, 0.4, yaw=ang)
        for across in (-13.2, 13.2):
            px, pz = strip_point(along, across)
            geo.box(M, 'steel', px, 24.3, pz, 1.4, 0.6, 1.8, yaw=ang)
    for along in range(10, 271, 26):            # strip edge lights
        for across in (-12.8, 12.8):
            px, pz = strip_point(along, across)
            geo.batch('lights', 'lamp_white', smooth=True).octa(
                px, 24.22, pz, 0.22, 0.18, 0.22)
    cx, cz = strip_point(2, 0)                  # stern threshold bar
    geo.box('lights', 'lamp_green', cx, 24.25, cz, 20, 0.35, 0.6, yaw=ang)
    # bow catapults x2: slot, edge lines, shuttle, blast deflectors
    for cx in (-16, 10):
        geo.batch(M, 'dark').flat_quad(cx, my, 117, 1.3, 126)
        for dx in (-1.25, 1.25):
            geo.batch(M, 'paint_white').flat_quad(cx + dx, my, 117,
                                                  0.28, 126)
        geo.box(M, 'steel', cx, 24.3, 62, 1.1, 0.55, 2.6)
        panel = geo.batch('deck', 'cladding')
        panel.quad((cx - 7, 24, 47), (cx + 7, 24, 47),
                   (cx + 7, 29.6, 42.8), (cx - 7, 29.6, 42.8),
                   uv_scale=6)
        panel.quad((cx + 7, 24, 46.5), (cx - 7, 24, 46.5),
                   (cx - 7, 29.6, 42.3), (cx + 7, 29.6, 42.3),
                   uv_scale=6)
        geo.box('deck', 'paint_yellow', cx, 29.75, 42.55, 14.2, 0.35, 0.5)
        for sx in (-1, 1):
            geo.tube('deck', 'dark', (cx + sx * 6.4, 24, 44),
                     (cx + sx * 6.4, 28.6, 43.2), 0.3, seg=5)
    # waist safety line + island warning stripe
    geo.batch(M, 'paint_red').flat_quad(36, my, -58, 0.5, 60)
    geo.batch(M, 'paint_yellow').flat_quad(30, my, 20, 0.5, 120)

    # ---- elevators (starboard, fore and aft of the island) --------------
    for zc in (20, -114):
        geo.batch('elevators', 'deck').slab(
            [(40, zc - 14), (57, zc - 14), (57, zc + 14), (40, zc + 14)],
            23.1, 24.0, uv_scale=12)
        for dz in (-13.4, 13.4):
            geo.batch(M, 'paint_yellow').flat_quad(48.5, my, zc + dz,
                                                   16.4, 0.5)
        geo.batch(M, 'paint_yellow').flat_quad(56.4, my, zc, 0.5, 27)
        for dz in (-11, 11):  # support trusses + hangar opening
            geo.tube('elevators', 'steel', (41, 15, zc + dz),
                     (56, 23, zc + dz), 0.5, seg=6)
            geo.tube('elevators', 'steel', (56, 15, zc + dz),
                     (56, 23, zc + dz), 0.5, seg=6)
        geo.box('elevators', 'dark', 40.6, 18.5, zc, 1.4, 9, 24)
        geo.box('elevators', 'steel', 48.5, 22.4, zc, 15, 1.2, 26)

    # ---- island (wraps the 16x16x48判定 block) --------------------------
    g = 'island'
    geo.box(g, 'cladding', 50, 20, -58, 20, 8, 24, uv_scale=10)  # sponson
    geo.box(g, 'cladding', 50, 29, -58, 18, 10, 20, uv_scale=10)
    for y in (27.6, 31.2):
        geo.box(g, 'glass', 40.8, y, -58, 0.5, 1.7, 15)
        geo.box(g, 'glass', 50, y, -47.8, 13, 1.7, 0.5)
    geo.box(g, 'cladding', 50, 36.75, -58, 19.5, 5.5, 21, uv_scale=10)
    geo.box(g, 'glass', 50, 37.6, -58, 19.9, 2.6, 21.4)   # bridge glazing
    geo.box(g, 'dark', 50, 39.6, -58, 20.3, 0.7, 21.8)
    for sx in (-1, 1):  # bridge wings
        geo.box(g, 'steel', 50 + sx * 11.5, 35.2, -50, 4.5, 0.5, 7)
        for dz in (-3.2, 0, 3.2):
            geo.box(g, 'steel', 50 + sx * 13.6, 36.1, -50 + dz,
                    0.12, 1.5, 0.12)
    geo.box(g, 'cladding', 50, 43, -58, 17, 7, 17, uv_scale=10)
    for y in (41.5, 44.8):
        geo.box(g, 'glass', 41.3, y, -58, 0.5, 1.5, 12)
    geo.box(g, 'dark', 50, 47.35, -58, 18, 1.7, 18)       # cap to y=48.2
    # exhaust stacks aft, with dark grilles
    geo.box(g, 'cladding', 50, 37.5, -65.5, 13, 7, 5.5, uv_scale=9)
    geo.box(g, 'dark', 50, 41.2, -65.5, 11, 0.6, 4.2)
    for i in range(4):
        geo.box(g, 'dark', 45.5 + i * 3, 38.5, -68.4, 1.8, 4.5, 0.4)
    # mast, yardarms, radar bar, dishes, whips
    geo.tube(g, 'steel', (53, 48, -52), (53, 62, -52), 0.42, seg=6,
             r2=0.2)
    for y, w in ((54, 9), (58.5, 6.5)):
        geo.box(g, 'steel', 53, y, -52, w, 0.28, 0.28)
        for sx in (-1, 1):
            geo.tube(g, 'dark', (53 + sx * w / 2, y, -52),
                     (53 + sx * w / 2, y - 2.6, -52), 0.07, seg=4)
    geo.batch(g, 'lamp_red', smooth=True).sphere(
        53, 62.5, -52, 0.4, 0.4, 0.4, seg=8, rings_n=5)
    geo.cyl(g, 'dark', 47, 49.4, -63, 1.7, 2.6, seg=10)
    geo.box(g, 'white', 47, 51.6, -63, 12.5, 2.0, 0.65, yaw=0.45)
    geo.box(g, 'dark', 47, 51.6, -63, 12.7, 0.55, 0.85, yaw=0.45)
    dish = geo.batch(g, 'white', smooth=True)
    rings = []
    for r, off in ((0.01, 0), (1.6, 0.35), (2.8, 0.95), (3.4, 1.6)):
        rings.append([(44.5 - off, 50.5 + r * math.cos(2 * math.pi * i / 12),
                       -54 + r * math.sin(2 * math.pi * i / 12))
                      for i in range(12)])
    dish._loft(rings, uv_scale=4, closed=True, flip=True)
    geo.tube(g, 'steel', (44.5, 50.5, -54), (41.6, 50.5, -54), 0.14,
             seg=4)
    geo.cyl(g, 'steel', 45.5, 49.2, -54, 0.8, 2.2, seg=8)
    for x, z, h in ((43, -65, 56), (57, -65, 55), (57, -51, 54)):
        geo.tube(g, 'dark', (x, 48, z), (x, h, z), 0.07, seg=4)
    geo.box(g, 'white', 55, 49.6, -58, 3.4, 2.4, 4.5)   # satcom housing
    geo.batch(g, 'white', smooth=True).sphere(
        55, 51.6, -58, 1.9, 1.7, 1.9, seg=12, rings_n=7, uv_scale=5)

    # ---- close-in weapons + life rafts -----------------------------------
    g = 'weapons'

    def ciws(x, z, yaw):
        geo.box(g, 'steel', x, 20.6, z, 7, 1.6, 7)
        geo.cyl(g, 'white', x, 22.6, z, 2.1, 2.6, seg=12)
        geo.batch(g, 'white', smooth=True).sphere(
            x, 24.6, z, 2.0, 1.8, 2.0, seg=12, rings_n=7, uv_scale=5)
        pl = Place(x, 24.4, z, yaw)
        for dx in (-0.35, 0, 0.35):
            pl.tube(geo, g, 'dark', (dx, 0.3, 1.2), (dx, 2.0, 4.6), 0.16,
                    seg=5)
        pl.box(geo, g, 'dark', 0, 0.9, 1.6, 1.5, 1.3, 1.8)

    ciws(45, 122, 0.5)
    ciws(-45, -162, math.pi - 0.4)
    ciws(45, -172, math.pi + 0.3)
    # missile launcher box (port bow sponson)
    geo.box(g, 'steel', -45, 20.6, 128, 7, 1.6, 7)
    pl = Place(-45, 21.4, 128, -0.35)
    pl.box(geo, g, 'white', 0, 1.9, 0, 4.6, 3.4, 5.2)
    pl.box(geo, g, 'dark', 0, 2.6, 2.65, 4.2, 2.2, 0.3)
    for i in range(4):
        for j in range(2):
            pl.tube(geo, g, 'steel', (-1.6 + i * 1.05, 2.1 + j * 1.1, 2.7),
                    (-1.6 + i * 1.05, 2.1 + j * 1.1, 3.1), 0.34, seg=7)
    for sx in (-1, 1):  # life-raft canisters along the catwalks
        for z in range(-140, 91, 23):
            if sx > 0 and (abs(z - 20) < 18 or abs(z + 114) < 18
                           or abs(z + 58) < 16):
                continue
            geo.tube(g, 'white', (sx * 42.6, 22.9, z - 0.85),
                     (sx * 42.6, 22.9, z + 0.85), 0.58, seg=7,
                     cap_end=True)
            geo.box(g, 'dark', sx * 42.6, 22.25, z, 1.0, 0.35, 1.9)

    # ---- deck equipment ----------------------------------------------------
    g = 'deck_equip'
    vm = dict(body='white', accent='veh_yellow', glass='glass',
              tire='tire', dark='dark', tank='white', lamp_red='lamp_red')
    vehicle(geo, g, Place(33, 24, -88, 0.15), vm, 'tractor', 4.8, 2.3,
            body='veh_yellow', accent='dark')
    vehicle(geo, g, Place(33, 24, 52, -0.1), vm, 'fire', 7.5, 2.5,
            body='veh_red')
    vehicle(geo, g, Place(-34, 24, 118, 2.9), vm, 'tractor', 4.8, 2.3,
            body='white', accent='veh_yellow')
    pl = Place(30, 24, -140, 0.4)  # forklift
    pl.box(geo, g, 'veh_yellow', 0, 1.0, 0, 1.9, 1.4, 3.6)
    pl.box(geo, g, 'dark', 0, 2.5, -0.4, 1.8, 0.25, 2.2)
    for sx in (-1, 1):
        pl.box(geo, g, 'dark', sx * 0.8, 1.9, 1.55, 0.22, 3.4, 0.22)
        pl.box(geo, g, 'steel', sx * 0.45, 0.18, 2.7, 0.28, 0.14, 2.2)
        pl.tube(geo, g, 'tire', (sx * 0.85, 0.5, 1.1),
                (sx * 1.1, 0.5, 1.1), 0.5, seg=8)
        pl.tube(geo, g, 'tire', (sx * 0.85, 0.42, -1.3),
                (sx * 1.05, 0.42, -1.3), 0.42, seg=8)
    for i in range(7):  # crates / pallets near the island
        geo.box(g, 'steel' if i % 2 else 'white', 34 + (i % 3) * 2.6,
                24.8, -34 + (i // 3) * 3.2, 2.3, 1.6, 2.8)
    geo.tube(g, 'steel', (36, 24.4, 84), (36, 24.4, 92), 0.18, seg=5)
    geo.box(g, 'dark', 36, 24.7, 96, 3.4, 1.4, 4.5)   # power cart
    geo.box(g, 'veh_yellow', -36, 24.7, -60, 3.2, 1.4, 4.2)

    # ---- wake (stern -Z) + bow wave ---------------------------------------
    geo.batch('wake', 'wake').slab(
        [(-30, -188), (30, -188), (60, -570), (-60, -570)], 0.16, 0.3,
        uv_scale=30)
    geo.batch('wake', 'wake_foam').slab(
        [(-15, -188), (15, -188), (30, -520), (-30, -520)], 0.3, 0.42,
        uv_scale=30)
    for sx in (-1, 1):
        geo.batch('wake', 'wake').quad(
            (sx * 26, 0.34, -192), (sx * 34, 0.34, -192),
            (sx * 95, 0.34, -470), (sx * 82, 0.34, -470), uv_scale=30)
        geo.batch('wake', 'wake_foam').tri(
            (sx * 6, 0.36, 182), (sx * 26, 0.36, 128), (sx * 13, 0.36, 120),
            uv_scale=30)

    root = ml.empty('root_scene-carrier', (0, 0, 0), collection=coll)
    geo.finish(root)
    return root


# --------------------------------------------------------------- ground site
def build_ground_site(coll):
    camo_img = tex_camo('scene-ground-site_camo')
    mats = scene_materials('scene-ground-site', {
        'dirt': dict(color_hex='#7d6f55', metallic=0.0, roughness=0.96,
                     texture=tex_concrete('scene-ground-site_dirt',
                                          '#7d6f55')),
        'camo': dict(color_hex='#55613f', metallic=0.05, roughness=0.8,
                     texture=camo_img),
        'sandbag': dict(color_hex='#9a8a68', metallic=0.0, roughness=0.95,
                        texture=tex_sandbag('scene-ground-site_sandbag')),
        'cladding': dict(color_hex='#5d6650', metallic=0.2, roughness=0.6,
                         texture=tex_cladding('scene-ground-site_cladding',
                                              '#5d6650')),
        'net': dict(color_hex='#4a5a3a', metallic=0.0, roughness=0.9,
                    alpha=0.52, double_sided=True, texture=camo_img),
        'dark': dict(color_hex='#2b2f33', metallic=0.3, roughness=0.7),
        'steel': dict(color_hex='#7d868e', metallic=0.7, roughness=0.42),
        'glass': dict(color_hex='#22343f', metallic=0.4, roughness=0.16,
                      alpha=0.8),
        'tire': dict(color_hex='#1c1e20', metallic=0.0, roughness=0.95),
        'olive': dict(color_hex='#5a6248', metallic=0.05, roughness=0.85),
        'track': dict(color_hex='#23211d', metallic=0.0, roughness=1.0),
        'orange': dict(color_hex='#e06a1e', metallic=0.0, roughness=0.7),
        **lamp_materials('scene-ground-site'),
    })
    geo = Geo(coll, mats)
    vm = dict(body='camo', accent='olive', glass='glass', tire='tire',
              dark='dark', tank='olive', lamp_red='lamp_red')

    # ---- ground pad, tracks, berm ring ----------------------------------
    geo.cyl('pad', 'dirt', 0, 0.04, 0, 57, 0.08, seg=28, uv_scale=16)
    for i, (x, z, dx, dz, yaw) in enumerate(
            ((-14, 6, 3.2, 96, 0.24), (18, -4, 3.2, 92, -0.35),
             (2, 34, 70, 3.0, 0.06))):
        geo.batch('pad', 'track').flat_quad(x, 0.11 + i * 0.025, z, dx, dz,
                                           yaw=yaw)
    berm = geo.batch('berms', 'dirt')
    for a0, a1 in ((0.45, 2.5), (2.75, 4.6), (4.85, 5.85)):
        rings = []
        steps = max(4, int((a1 - a0) / 0.21))
        for i in range(steps + 1):
            t = a0 + (a1 - a0) * i / steps
            ring = []
            for r, y in ((46.5, 0), (48.8, 2.5), (51.6, 2.5), (54.5, 0)):
                ring.append((r * math.sin(t), y, r * math.cos(t)))
            rings.append(ring)
        berm._loft(rings, uv_scale=10, closed=False,
                   cap_start=True, cap_end=True)

    def sandbag_arc(cx, cz, radius, a0, a1):
        steps = max(3, int(abs(a1 - a0) * radius / 5.0))
        for i in range(steps):
            t = a0 + (a1 - a0) * (i + 0.5) / steps
            geo.box('berms', 'sandbag', cx + radius * math.sin(t), 0.62,
                    cz + radius * math.cos(t), 5.1, 1.25, 0.95,
                    yaw=t, uv_scale=2.4)

    # ---- radar vehicle ----------------------------------------------------
    g = 'radar_vehicle'
    pl = Place(-26, 0, -18, 0.6)
    vehicle(geo, g, pl, vm, 'truck', 11, 2.9, cab_h=3.0, body='camo',
            accent='cladding')
    for sx in (-1, 1):  # extra axles (8x8 look)
        for zz in (1.2, -1.6):
            pl.tube(geo, g, 'tire', (sx * 1.28, 0.55, zz),
                    (sx * 1.55, 0.55, zz), 0.55, seg=8)
    pl.box(geo, g, 'cladding', 0, 3.1, -1.4, 2.7, 1.1, 5.6, uv_scale=5)
    c = pl.p(0, 4.4, -1.4)
    geo.cyl(g, 'dark', c[0], c[1], c[2], 1.5, 1.6, seg=12)
    axis = (0, math.cos(0.66), math.sin(0.66))       # dish boresight
    u = (1, 0, 0)
    v = _cross(axis, u)
    centre = (0, 5.6, -1.9)
    rings = []
    for r, off in ((0.01, 0), (1.9, 0.2), (3.5, 0.68), (4.9, 1.34),
                   (5.7, 1.85)):
        ring = []
        for i in range(14):
            t = 2 * math.pi * i / 14
            p = tuple(centre[k] + axis[k] * off
                      + (math.cos(t) * u[k] + math.sin(t) * v[k]) * r
                      for k in range(3))
            ring.append(pl.p(*p))
        rings.append(ring)
    geo.batch(g, 'olive', smooth=True)._loft(
        rings, uv_scale=5, closed=True, flip=True)
    geo.batch(g, 'camo', smooth=True)._loft(
        [[tuple(p[k] - pl.p(*centre)[k] + pl.p(
            centre[0], centre[1] - 0.25, centre[2] - 0.2)[k]
            for k in range(3)) for p in ring] for ring in rings],
        uv_scale=5, closed=True)
    feed = tuple(centre[k] + axis[k] * 3.6 for k in range(3))
    pl.tube(geo, g, 'steel', centre, feed, 0.13, seg=5)
    pl.box(geo, g, 'dark', feed[0], feed[1], feed[2], 0.7, 0.7, 1.1)
    for sx in (-1, 1):
        pl.tube(geo, g, 'steel', (sx * 1.2, 3.4, -3.6),
                (sx * 2.6, 6.4, -3.1), 0.16, seg=5)
        pl.box(geo, g, 'dark', sx * 1.9, 0.35, 3.4, 1.3, 0.7, 1.3)
        pl.tube(geo, g, 'steel', (sx * 1.2, 1.2, 3.4),
                (sx * 1.9, 0.6, 3.4), 0.18, seg=5)
    sandbag_arc(-26, -18, 11.5, -2.4, 0.9)

    # ---- missile launcher vehicles x2 --------------------------------------
    def launcher(x, z, yaw):
        g = 'launchers'
        pl = Place(x, 0, z, yaw)
        vehicle(geo, g, pl, vm, 'truck', 10.5, 2.9, cab_h=3.0,
                body='camo', accent='cladding')
        pl.box(geo, g, 'cladding', 0, 2.9, -0.6, 2.8, 1.0, 6.4,
               uv_scale=5)
        for sx in (-1, 1):
            for sy in (0, 1):
                ox, oy = sx * 0.78, 3.6 + sy * 1.45
                p1 = (ox, oy, -3.4)
                p2 = (ox, oy + 6.4, 1.15)
                pl.tube(geo, g, 'camo', p1, p2, 0.62, seg=8, uv_scale=5)
                tip = (ox, oy + 6.4, 1.15)
                back = (ox, oy + 5.9, 0.82)
                pl.tube(geo, g, 'dark', back, tip, 0.5, seg=8)
        pl.tube(geo, g, 'steel', (0, 2.6, 0.6), (0, 5.4, -0.9), 0.3,
                seg=6)                                   # hydraulic ram
        for sx in (-1, 1):
            pl.box(geo, g, 'dark', sx * 2.5, 0.3, -2.8, 1.4, 0.6, 1.4)
            pl.tube(geo, g, 'steel', (sx * 1.2, 1.4, -2.8),
                    (sx * 2.5, 0.55, -2.8), 0.2, seg=5)
            pl.box(geo, g, 'dark', sx * 2.3, 0.3, 3.2, 1.2, 0.6, 1.2)
            pl.tube(geo, g, 'steel', (sx * 1.2, 1.2, 3.2),
                    (sx * 2.3, 0.55, 3.2), 0.18, seg=5)
        sandbag_arc(x, z, 12.5, yaw + 2.2, yaw + 5.2)

    launcher(25, -25, -0.55)
    launcher(31, 15, -1.2)

    # ---- command shelter, generator, mast, camo net -----------------------
    g = 'command'
    pl = Place(-9, 0, 23, 0.25)
    pl.box(geo, g, 'camo', 0, 2.1, 0, 2.7, 2.9, 7.6, uv_scale=5)
    pl.box(geo, g, 'dark', 0, 3.75, 0, 2.9, 0.4, 7.8)
    pl.box(geo, g, 'dark', 1.4, 1.9, 2.2, 0.25, 2.2, 1.0)
    pl.box(geo, g, 'glass', 1.4, 2.7, -1.8, 0.25, 0.8, 1.6)
    pl.box(geo, g, 'steel', -1.7, 2.4, -2.4, 0.7, 1.6, 2.2)
    for i in range(3):
        pl.box(geo, g, 'steel', 2.0 + i * 0.55, 0.25 + i * 0.0,
               2.2, 0.9, 0.18 + i * 0.55, 1.4)
    for sx in (-1, 1):
        for zz in (-2.6, 2.6):
            pl.box(geo, g, 'dark', sx * 1.1, 0.35, zz, 0.5, 0.7, 0.5)
    pl.tube(geo, g, 'dark', (1.0, 3.9, -3.2), (1.0, 9.5, -3.2), 0.06,
            seg=4)
    pl.tube(geo, g, 'dark', (-1.0, 3.9, 3.2), (-1.0, 8.2, 3.2), 0.06,
            seg=4)
    reel = pl.p(3.4, 0.85, -1.5)
    geo.tube(g, 'dark', (reel[0] - 0.5, 0.85, reel[2]),
             (reel[0] + 0.5, 0.85, reel[2]), 0.85, seg=10, cap_end=True)
    # generator trailer
    pl = Place(7, 0, 31, -0.3)
    pl.box(geo, g, 'cladding', 0, 1.55, 0, 2.2, 1.9, 4.6, uv_scale=5)
    pl.box(geo, g, 'dark', 1.15, 1.6, 0, 0.2, 1.2, 3.6)
    pl.tube(geo, g, 'dark', (-0.8, 2.5, -1.8), (-0.8, 3.6, -1.8), 0.14,
            seg=5)
    for sx in (-1, 1):
        pl.tube(geo, g, 'tire', (sx * 1.0, 0.55, 0.6),
                (sx * 1.3, 0.55, 0.6), 0.55, seg=8)
    sandbag_arc(-9, 23, 9.5, 2.6, 5.6)
    # camo net on poles over the command area
    net = geo.batch(g, 'net')
    nx, nz, cell = 6, 4, 3.0
    origin = (-19, 14.5)
    grid = []
    for j in range(nz + 1):
        row = []
        for i in range(nx + 1):
            sag = math.sin(i / nx * math.pi) * math.sin(j / nz * math.pi)
            row.append((origin[0] + i * cell, 5.6 - 1.1 * sag,
                        origin[1] + j * cell))
        grid.append(row)
    for j in range(nz):
        for i in range(nx):
            net.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1],
                     grid[j + 1][i], uv_scale=3)
    for px, pz in ((origin[0], origin[1]), (origin[0] + nx * cell,
                                            origin[1]),
                   (origin[0], origin[1] + nz * cell),
                   (origin[0] + nx * cell, origin[1] + nz * cell)):
        geo.tube(g, 'steel', (px, 0, pz), (px, 5.7, pz), 0.12, seg=5)
    # lattice mast with antennas + guy wires
    mx, mz = -35, 14
    for sx in (-1, 1):
        for sz in (-1, 1):
            geo.tube(g, 'steel', (mx + sx * 1.7, 0, mz + sz * 1.7),
                     (mx + sx * 0.45, 19, mz + sz * 0.45), 0.13, seg=5)
    for y in (4.5, 9, 13.5, 18):
        r = 1.7 - y / 19 * 1.25
        for a, b in (((-r, -r), (r, -r)), ((r, -r), (r, r)),
                     ((r, r), (-r, r)), ((-r, r), (-r, -r))):
            geo.tube(g, 'steel', (mx + a[0], y, mz + a[1]),
                     (mx + b[0], y, mz + b[1]), 0.07, seg=4)
    geo.box(g, 'dark', mx, 17.6, mz, 2.6, 0.25, 0.25)
    geo.box(g, 'dark', mx + 1.1, 15.8, mz, 0.5, 2.2, 0.18)
    geo.batch(g, 'lamp_red', smooth=True).sphere(
        mx, 19.5, mz, 0.32, 0.32, 0.32, seg=8, rings_n=5)
    for a in (0.6, 2.7, 4.8):
        gx, gz = mx + 13 * math.sin(a), mz + 13 * math.cos(a)
        geo.tube(g, 'dark', (mx, 16.5, mz), (gx, 0.3, gz), 0.035, seg=3)
        geo.box(g, 'dark', gx, 0.35, gz, 1.1, 0.7, 1.1)

    # ---- support clutter ----------------------------------------------------
    g = 'support'
    for i in range(9):   # fuel barrels
        x = -38 + (i % 3) * 1.15
        z = -34 + (i // 3) * 1.15
        geo.cyl(g, 'olive' if i % 3 else 'orange', x, 0.55, z, 0.42, 1.1,
                seg=9)
    for i in range(7):   # crates
        geo.box(g, 'olive', 12 + (i % 3) * 2.1, 0.65 + (i // 5) * 1.3,
                -38 + (i // 3) * 2.2, 1.9, 1.3, 1.9, yaw=i * 0.14)
    for i in range(4):   # spare tires
        geo.cyl(g, 'tire', -2, 0.28 + i * 0.52, -34, 0.62, 0.5, seg=11)
    geo.batch(g, 'olive', smooth=True).sphere(
        38, 0.85, -8, 3.4, 1.05, 2.3, seg=12, rings_n=6, uv_scale=5)
    vehicle(geo, g, Place(-16, 0, 40, 1.2), vm, 'truck', 7.5, 2.5,
            body='camo', accent='olive')
    for x, z in ((-44, -6), (42, 34)):   # floodlight poles
        geo.tube(g, 'steel', (x, 0, z), (x, 8.5, z), 0.16, seg=5)
        geo.box(g, 'dark', x, 8.7, z, 1.7, 0.7, 0.5)
        geo.box(g, 'lamp_white', x, 8.55, z, 1.5, 0.4, 0.56)

    # ---- perimeter fence with entrance gap (+Z) ----------------------------
    g = 'fence'
    posts = []
    for i in range(26):
        t = i / 26 * 2 * math.pi
        if abs(math.sin(t)) < 0.24 and math.cos(t) > 0:
            continue                       # entrance gap
        x, z = 58 * math.sin(t), 58 * math.cos(t)
        posts.append((x, z))
        geo.tube(g, 'steel', (x, 0, z), (x, 2.5, z), 0.09, seg=4)
    for i in range(len(posts)):
        a, b = posts[i], posts[(i + 1) % len(posts)]
        if math.hypot(b[0] - a[0], b[1] - a[1]) > 20:
            continue
        for y in (1.5, 2.4):
            geo.tube(g, 'dark', (a[0], y, a[1]), (b[0], y, b[1]), 0.035,
                     seg=3)
    geo.box(g, 'cladding', 9.5, 1.7, 55, 3.4, 3.4, 3.4, uv_scale=5)
    geo.box(g, 'dark', 9.5, 3.6, 55, 4.0, 0.4, 4.0)
    geo.box(g, 'glass', 9.5, 2.3, 53.2, 2.6, 1.1, 0.3)
    geo.tube(g, 'steel', (6.5, 0, 52), (6.5, 1.15, 52), 0.16, seg=5)
    geo.box(g, 'orange', 1.5, 1.15, 52, 10, 0.22, 0.22)
    geo.box(g, 'dark', -2.5, 1.15, 52, 2.2, 0.26, 0.26)

    root = ml.empty('root_scene-ground-site', (0, 0, 0), collection=coll)
    geo.finish(root)
    return root


# -------------------------------------------------------------- terrain props
def build_terrain_props(coll):
    mats = scene_materials('scene-terrain-props', {
        'foliage': dict(color_hex='#3a5a30', metallic=0.0, roughness=0.95,
                        texture=tex_foliage('scene-terrain-props_foliage')),
        'foliage_dark': dict(color_hex='#2c4526', metallic=0.0,
                             roughness=0.95,
                             texture=tex_foliage(
                                 'scene-terrain-props_foliage_dark',
                                 size=128)),
        'bark': dict(color_hex='#5a4632', metallic=0.0, roughness=0.95,
                     texture=tex_rock('scene-terrain-props_bark', '#5a4632')),
        'rock': dict(color_hex='#7c7a74', metallic=0.0, roughness=0.94,
                     texture=tex_rock('scene-terrain-props_rock')),
        'white': dict(color_hex='#e4e7e5', metallic=0.1, roughness=0.45),
        'steel': dict(color_hex='#7d868e', metallic=0.7, roughness=0.42),
        'concrete': dict(color_hex='#9aa0a0', metallic=0.0, roughness=0.92),
        'dark': dict(color_hex='#2b2f33', metallic=0.3, roughness=0.7),
    })
    geo = Geo(coll, mats)

    # prop_pine: tiered conifer, ~14.5 m
    g = 'prop_pine'
    geo.cyl(g, 'bark', 0, 2.2, 0, 0.34, 4.4, seg=8, r_top=0.2,
            cap_bottom=True, uv_scale=2.5)
    geo.cyl(g, 'bark', 0, 0.35, 0, 0.62, 0.7, seg=8, r_top=0.36,
            cap_bottom=True, uv_scale=2.5)
    for r, yc, h in ((3.0, 4.6, 3.6), (2.5, 6.9, 3.4), (2.0, 9.0, 3.2),
                     (1.45, 11.0, 3.0), (0.9, 12.9, 2.8)):
        geo.batch(g, 'foliage_dark').cyl_y(
            0, yc, 0, r, h, seg=9, r_top=0.14, cap_top=True,
            cap_bottom=True, uv_scale=3.5)

    # prop_broadleaf: branching trunk + clustered canopy, ~10.5 m
    g = 'prop_broadleaf'
    geo.tube(g, 'bark', (0, 0, 0), (0.35, 3.8, 0.15), 0.46, seg=8,
             r2=0.3, uv_scale=2.5)
    canopy = [(0.4, 7.6, 0.2, 3.1), (-2.2, 6.3, 0.9, 2.3),
              (2.7, 6.6, -0.7, 2.4), (0.9, 6.1, 2.3, 2.1),
              (-0.8, 8.9, -1.2, 2.2)]
    for cx, cy, cz, r in canopy:
        geo.tube(g, 'bark', (0.35, 3.6, 0.15), (cx, cy - r * 0.45, cz),
                 0.2, seg=6, r2=0.1, uv_scale=2.5)
        geo.batch(g, 'foliage').sphere(
            cx, cy, cz, r, r * 0.78, r, seg=9, rings_n=6, jitter=0.15,
            seed=int(cx * 10 + cy), uv_scale=3.5)

    # prop_rock: displaced boulders, half-buried
    g = 'prop_rock'
    geo.batch(g, 'rock').sphere(0, 0.75, 0, 2.7, 1.85, 2.2, seg=9,
                                rings_n=6, jitter=0.3, seed=7,
                                uv_scale=3, y_min=-0.5)
    geo.batch(g, 'rock').sphere(2.5, 0.35, 1.3, 1.25, 0.85, 1.05, seg=8,
                                rings_n=5, jitter=0.32, seed=13,
                                uv_scale=3, y_min=-0.4)
    geo.batch(g, 'rock').sphere(-2.3, 0.25, -1.1, 0.95, 0.65, 0.85,
                                seg=8, rings_n=5, jitter=0.32, seed=21,
                                uv_scale=3, y_min=-0.35)

    # prop_bush: low shrub cluster
    g = 'prop_bush'
    for cx, cy, cz, r in ((0, 0.85, 0, 1.25), (1.05, 0.65, 0.45, 0.9),
                          (-1.0, 0.6, -0.4, 0.85), (0.25, 0.55, -0.95,
                                                    0.75)):
        geo.batch(g, 'foliage_dark').sphere(
            cx, cy, cz, r, r * 0.72, r, seg=8, rings_n=5, jitter=0.18,
            seed=int(cx * 7 + 20), uv_scale=2.5)
    for a in (0.4, 2.2, 4.1):
        geo.tube(g, 'bark', (0, 0.1, 0),
                 (0.8 * math.sin(a), 0.95, 0.8 * math.cos(a)), 0.07,
                 seg=4, uv_scale=2)

    # prop_turbine: 40 m tower, 19 m blades, rotor facing +Z
    g = 'prop_turbine'
    geo.cyl(g, 'concrete', 0, 0.3, 0, 2.7, 0.6, seg=14, cap_bottom=True)
    geo.cyl(g, 'white', 0, 20.4, 0, 1.55, 40, seg=12, r_top=0.95,
            cap_bottom=True, uv_scale=10)
    geo.box(g, 'steel', 0, 1.5, 1.45, 1.1, 2.4, 0.35)
    geo.box(g, 'white', 0, 41.3, -0.9, 2.7, 2.7, 7.4, uv_scale=6)
    geo.box(g, 'steel', 0, 43.0, -2.2, 1.9, 0.7, 3.6)
    geo.tube(g, 'white', (0, 41.3, 2.6), (0, 41.3, 4.6), 1.05, seg=10,
             r2=0.35, cap_end=True, uv_scale=4)
    for k in range(3):
        base_ang = 0.42 + k * 2 * math.pi / 3
        rings = []
        for t in (0.0, 0.3, 0.6, 0.85, 1.0):
            span = 1.3 + 17.7 * t
            chord = 1.55 * (1 - t) + 0.34 * t
            thick = 0.34 * (1 - t) + 0.1 * t
            twist = 0.55 * (1 - t)
            ring = []
            for lx, lz in ((-chord / 2, 0), (0, thick / 2),
                           (chord / 2, 0), (0, -thick / 2)):
                rx = lx * math.cos(twist) - lz * math.sin(twist)
                rz = lx * math.sin(twist) + lz * math.cos(twist)
                # blade local: span +Y, chord X, thickness Z; then rotate
                # about the rotor axis (Z) by base_ang.
                x = rx * math.cos(base_ang) - span * math.sin(base_ang)
                y = rx * math.sin(base_ang) + span * math.cos(base_ang)
                ring.append((x, 41.3 + y, 3.9 + rz))
            rings.append(ring)
        geo.batch(g, 'white', smooth=True)._loft(
            rings, uv_scale=5, closed=True, cap_end=True)
    geo.batch(g, 'dark', smooth=True).sphere(
        0, 43.6, -0.9, 0.3, 0.3, 0.3, seg=8, rings_n=5)

    root = ml.empty('root_scene-terrain-props', (0, 0, 0), collection=coll)
    geo.finish(root, group_locations={
        'prop_pine': (-64, 0, 0), 'prop_broadleaf': (-32, 0, 0),
        'prop_rock': (0, 0, 0), 'prop_bush': (32, 0, 0),
        'prop_turbine': (64, 0, 0)})
    return root


BUILDERS = {
    'scene-airport': build_airport,
    'scene-carrier': build_carrier,
    'scene-ground-site': build_ground_site,
    'scene-terrain-props': build_terrain_props,
}


# -------------------------------------------------------------------- export
def export_model(model_id, builder, opts):
    ml.reset_scene()
    coll = bpy.data.collections.new(model_id)
    bpy.context.scene.collection.children.link(coll)
    builder(coll)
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
    # Report bbox in contract coordinates (x, y-up, z).
    mn, mx = info['bbox_min'], info['bbox_max']
    info['contract_min'] = [mn[0], mn[2], -mx[1]]
    info['contract_max'] = [mx[0], mx[2], -mn[1]]
    info['bytes'] = os.path.getsize(gltf_path)
    info['blend'] = blend_path
    info['nodes'] = sorted(o.name for o in coll.all_objects
                           if o.type == 'EMPTY')
    print(f'[scene] {model_id}: {info["triangles"]} tris, '
          f'{info["bytes"]} bytes, contract bbox '
          f'{info["contract_min"]}..{info["contract_max"]}')
    return info


# -------------------------------------------------------------------- render
def _setup_render(scene, samples, sun_azimuth=35.0):
    world = bpy.data.worlds.new('scene_sky')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    sky = world.node_tree.nodes.new('ShaderNodeTexSky')
    sky.sky_type = 'MULTIPLE_SCATTERING'
    sky.sun_elevation = math.radians(42)
    sky.sun_rotation = math.radians(sun_azimuth)
    sky.altitude = 300
    world.node_tree.links.new(sky.outputs['Color'], bg.inputs[0])
    bg.inputs[1].default_value = 0.16
    scene.world = world
    sun_data = bpy.data.lights.new('sun', 'SUN')
    sun_data.energy = 2.8
    sun_data.angle = 0.03
    sun = bpy.data.objects.new('sun', sun_data)
    sun.rotation_euler = (math.radians(48), math.radians(12),
                          math.radians(sun_azimuth))
    scene.collection.objects.link(sun)
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.device = 'CPU'
    scene.cycles.max_bounces = 4
    scene.render.resolution_x = 1152
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.exposure = -0.15


def _camera(scene, pos, target, lens=42):
    from mathutils import Vector
    cam_data = bpy.data.cameras.new('preview_cam')
    cam_data.lens = lens
    cam_data.clip_end = 60000
    cam = bpy.data.objects.new('preview_cam', cam_data)
    scene.collection.objects.link(cam)
    cam.location = _b(pos)
    look = Vector(_b(target)) - Vector(_b(pos))
    cam.rotation_euler = look.to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam


def _ground_plane(scene, size, y, color_hex, roughness=0.95):
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, y))
    obj = bpy.context.active_object
    obj.name = 'preview_ground'
    mat = bpy.data.materials.new('preview_ground')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*ml.srgb(color_hex), 1.0)
    bsdf.inputs['Roughness'].default_value = roughness
    obj.data.materials.append(mat)
    return obj


# name -> (builder id, camera, target, lens, ground (size, y, colour, rough))
VIEWS = {
    'scene-airport-overview': (
        'scene-airport', (-1420, 1080, -1560), (80, 0, 60), 40,
        (8000, -0.06, '#5d7247', 0.97)),
    'scene-airport-tower': (
        'scene-airport', (88, 40, 292), (192, 34, 392), 46,
        (8000, -0.06, '#5d7247', 0.97)),
    'scene-carrier-overview': (
        'scene-carrier', (-345, 205, 355), (0, 10, -14), 44,
        (5000, -0.05, '#1d4e5e', 0.22)),
    'scene-carrier-deck': (
        'scene-carrier', (-58, 47, 228), (10, 25, -70), 46,
        (5000, -0.05, '#1d4e5e', 0.22)),
    'scene-ground-site': (
        'scene-ground-site', (-92, 56, 104), (0, 3, 0), 44,
        (900, -0.06, '#6d7a4e', 0.97)),
}


def render_view(name, out_dir, samples):
    model_id, cam, target, lens, ground = VIEWS[name]
    ml.reset_scene()
    scene = bpy.context.scene
    coll = bpy.data.collections.new(model_id)
    scene.collection.children.link(coll)
    BUILDERS[model_id](coll)
    _ground_plane(scene, *ground)
    _setup_render(scene, samples)
    _camera(scene, cam, target, lens)
    path = os.path.join(out_dir, f'{name}.png')
    scene.render.filepath = os.path.abspath(path)
    bpy.ops.render.render(write_still=True)
    print(f'[render] {path}')


# Terrain preview: Python port of src/terrain/procedural.ts (keep constants
# in sync).  QA only -- the game terrain stays shader/procedural.
def _fract(v):
    return v - math.floor(v)


def _terrain_hash(x, z):
    a = _fract(x * 0.1031)
    b = _fract(z * 0.1031)
    c = a
    d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33)
    a += d
    b += d
    c += d
    return _fract((a + b) * c)


def _terrain_noise(x, z):
    ix, iz = math.floor(x), math.floor(z)
    fx, fz = _fract(x), _fract(z)
    fx = fx * fx * (3 - 2 * fx)
    fz = fz * fz * (3 - 2 * fz)
    a = _terrain_hash(ix, iz)
    b = _terrain_hash(ix + 1, iz)
    c = _terrain_hash(ix, iz + 1)
    d = _terrain_hash(ix + 1, iz + 1)
    ab = a + (b - a) * fx
    cd = c + (d - c) * fx
    return ab + (cd - ab) * fz


def terrain_height(x, z):
    """sampleTerrain().height from procedural.ts (seed 0)."""
    r = 1 - abs(_terrain_noise(x * 0.00014, z * 0.00014) * 2 - 1)
    base = ((_terrain_noise(x * 0.000055, z * 0.000055) - 0.5) * 900
            + (_terrain_noise(x * 0.00022, z * 0.00022) - 0.5) * 420
            + r ** 3 * 420
            - abs(_terrain_noise(x * 0.000085 + 17.1,
                                 z * 0.000085 - 9.4) * 2 - 1) ** 5 * 115)
    fine = ((_terrain_noise(x * 0.0011, z * 0.0011) - 0.5) * 90
            + (_terrain_noise(x * 0.0038 + 43.2, z * 0.0038 - 21.7)
               - 0.5) * 28
            + (_terrain_noise(x * 0.012 + 8.6, z * 0.012 + 61.4)
               - 0.5) * 8)
    return max(-180.0, min(1850.0, base + fine))


def terrain_moisture(x, z):
    return (_terrain_noise(x * 0.00007 + 31.7, z * 0.00007 + 11.3) * 0.7
            + _terrain_noise(x * 0.00031 + 5.1, z * 0.00031 + 73.9) * 0.3)


def render_terrain(out_dir, samples):
    """Displaced grid over a coastal range (centre 6400,20000 found by
    scanning the height field: sea + ridge in one frame), vertex-colour
    material layering (shore/grass/forest/rock/snow by the game's biome
    thresholds), scattered terrain props.  Heights exaggerated x1.3 so
    the snowline reads in a single frame; sea plane at SEA_LEVEL x1.3."""
    from mathutils import Matrix, Vector
    ml.reset_scene()
    scene = bpy.context.scene
    cx, cz, extent, n = 6400.0, 20000.0, 13500.0, 190
    exaggerate = 1.3
    sea_y = -55.0 * exaggerate
    step = extent / n
    verts, colors, faces = [], [], []
    heights = []
    for j in range(n + 1):
        row = []
        for i in range(n + 1):
            x = cx - extent / 2 + i * step
            z = cz - extent / 2 + j * step
            h = terrain_height(x, z)
            row.append(h)
            verts.append((x - cx, -(z - cz), h * exaggerate))
        heights.append(row)

    def mix(a, b, t):
        t = max(0.0, min(1.0, t))
        return tuple(a[k] * (1 - t) + b[k] * t for k in range(3))

    sand = ml.srgb('#b3a075')
    grass = ml.srgb('#4c6e34')
    forest = ml.srgb('#2f4f2a')
    desert = ml.srgb('#a38a58')
    rock = ml.srgb('#6e6960')
    snow = ml.srgb('#eef2f4')
    seabed = ml.srgb('#4c5e52')
    for j in range(n + 1):
        for i in range(n + 1):
            x = cx - extent / 2 + i * step
            z = cz - extent / 2 + j * step
            h = heights[j][i]
            hx = heights[j][min(n, i + 1)] - heights[j][max(0, i - 1)]
            hz = heights[min(n, j + 1)][i] - heights[max(0, j - 1)][i]
            slope = math.hypot(hx, hz) / (2 * step)
            moist = terrain_moisture(x, z)
            if h < -55:
                col = mix(sand, seabed, (-55 - h) / 90)
            elif h < -33:
                col = sand
            else:
                col = mix(desert, grass, moist * 1.7)
                col = mix(col, forest, max(0.0, moist - 0.45) * 1.6)
                col = mix(col, rock, (h - 620) / 260)
            col = mix(col, rock, (slope - 0.55) / 0.5)
            col = mix(col, snow, (h - 850) / 140)
            jitter = 0.94 + 0.12 * _terrain_noise(x * 0.004, z * 0.004)
            colors.append(tuple(min(1.0, c * jitter) for c in col) + (1.0,))
    for j in range(n):
        for i in range(n):
            a = j * (n + 1) + i
            faces.append((a, a + 1, a + n + 2, a + n + 1))
    me = bpy.data.meshes.new('terrain_preview')
    me.from_pydata(verts, [], faces)
    me.update()
    attr = me.color_attributes.new(name='Col', type='FLOAT_COLOR',
                                   domain='POINT')
    for i, col in enumerate(colors):
        attr.data[i].color = col
    for poly in me.polygons:
        poly.use_smooth = True
    terrain_obj = bpy.data.objects.new('terrain_preview', me)
    scene.collection.objects.link(terrain_obj)
    mat = bpy.data.materials.new('terrain_preview')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.96
    vcol = mat.node_tree.nodes.new('ShaderNodeVertexColor')
    vcol.layer_name = 'Col'
    mat.node_tree.links.new(vcol.outputs['Color'],
                            bsdf.inputs['Base Color'])
    me.materials.append(mat)
    _ground_plane(scene, 42000, sea_y, '#1d4e5e', roughness=0.18)

    # Scatter the terrain props (shared mesh data -> Cycles instancing).
    coll = bpy.data.collections.new('scene-terrain-props')
    scene.collection.children.link(coll)
    build_terrain_props(coll)
    bpy.context.view_layer.update()
    templates = {}
    for obj in coll.all_objects:
        if obj.type == 'MESH':
            # Geometry is group-local; strip the group's placement offset.
            rel = obj.parent.matrix_world.inverted() @ obj.matrix_world
            templates.setdefault(obj.parent.name, []).append((obj, rel))
        obj.hide_render = True
    rng = random.Random(20261219)

    def scatter(kind, x, z, scale, yaw):
        h = terrain_height(x, z) * exaggerate
        base = Matrix.Translation((x - cx, -(z - cz), h - 0.4 * scale)) \
            @ Matrix.Rotation(-yaw, 4, 'Z') \
            @ Matrix.Scale(scale, 4)
        for tpl, rel in templates[kind]:
            obj = tpl.copy()          # shares mesh data
            obj.hide_render = False
            scene.collection.objects.link(obj)
            obj.matrix_world = base @ rel

    placed = {'prop_pine': 0, 'prop_broadleaf': 0, 'prop_rock': 0,
              'prop_bush': 0}
    tries = 0
    while sum(placed.values()) < 1150 and tries < 12000:
        tries += 1
        x = cx + (rng.random() - 0.5) * extent * 0.94
        z = cz + (rng.random() - 0.5) * extent * 0.94
        h = terrain_height(x, z)
        slope = abs(terrain_height(x + 60, z) - h) / 60 \
            + abs(terrain_height(x, z + 60) - h) / 60
        moist = terrain_moisture(x, z)
        if -30 < h < 620 and slope < 0.55 and moist > 0.42:
            kind = 'prop_pine' if h > 260 or rng.random() < 0.55 \
                else 'prop_broadleaf'
            scatter(kind, x, z, rng.uniform(2.6, 4.0),
                    rng.uniform(0, 6.28))
            placed[kind] += 1
        elif -45 < h < 900 and slope > 0.35 and rng.random() < 0.5:
            scatter('prop_rock', x, z, rng.uniform(1.4, 3.2),
                    rng.uniform(0, 6.28))
            placed['prop_rock'] += 1
        elif -30 < h < 380 and slope < 0.5 and rng.random() < 0.4:
            scatter('prop_bush', x, z, rng.uniform(1.8, 3.0),
                    rng.uniform(0, 6.28))
            placed['prop_bush'] += 1
    # Wind turbines on high ground, spread across the frame.
    turbines = 0
    tries = 0
    placed_at = []
    while turbines < 7 and tries < 4000:
        tries += 1
        x = cx + (rng.random() - 0.5) * extent * 0.8
        z = cz + (rng.random() - 0.5) * extent * 0.8
        h = terrain_height(x, z)
        if 420 < h < 950 and all(math.hypot(x - px, z - pz) > 1400
                                 for px, pz in placed_at):
            scatter('prop_turbine', x, z, 1.3, 0.7)
            placed_at.append((x, z))
            turbines += 1
    print(f'[terrain] scattered {placed}, turbines {turbines}')
    _setup_render(scene, samples, sun_azimuth=120.0)
    # Camera over the lowest (sea-side) corner, looking across the range.
    corners = [(cx + dx, cz + dz) for dx in (-5200, 5200)
               for dz in (-5200, 5200)]
    sea_corner = min(corners, key=lambda p: terrain_height(*p))
    cam = ((sea_corner[0] - cx) * 0.64, 720,
           (sea_corner[1] - cz) * 0.64)
    scene.view_settings.exposure = -0.4
    _camera(scene, cam, (0, 190, 0), lens=42)
    path = os.path.join(out_dir, 'scene-terrain.png')
    scene.render.filepath = os.path.abspath(path)
    bpy.ops.render.render(write_still=True)
    print(f'[render] {path}')


def main():
    opts = args()
    if opts['render']:
        os.makedirs(opts['render'], exist_ok=True)
        for name in VIEWS:
            if opts['only'] and opts['only'] not in (name, VIEWS[name][0]):
                continue
            render_view(name, opts['render'], opts['samples'])
        if not opts['only'] or opts['only'] in ('scene-terrain',
                                                'scene-terrain-props'):
            render_terrain(opts['render'], opts['samples'])
        return
    os.makedirs(opts['out'], exist_ok=True)
    os.makedirs(opts['blend_dir'], exist_ok=True)
    report = {}
    for model_id, builder in BUILDERS.items():
        if opts['only'] and opts['only'] != model_id:
            continue
        report[model_id] = export_model(model_id, builder, opts)
    print('[scene-report] ' + json.dumps(report))


if __name__ == '__main__':
    main()
