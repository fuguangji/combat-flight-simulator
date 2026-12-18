"""D4 parameterized store builders: missiles, pods and per-airframe cannons.

Imported by build_flagships.py, which owns scene reset / export / embed.
Coordinate convention matches model_lib: +Y nose/muzzle, +X right, +Z up,
game metres at encyclopedia display scale (missile lengths mirror the
procedural CFG table in src/encyclopedia/weaponModels.ts so the glTF swap
does not change on-screen size).  Every silhouette is original fictional
game art driven by the spec tables below; per-type seeker / intake / fin /
nozzle features follow each store's guidance and profile role so no two
read as a recolour.

Stable node names the game/tests rely on:
    missiles  body, seeker_dome | seeker_window | radome, nozzle,
              exhaust_anchor (empty at the nozzle exit, D6 plume interface),
              lug_*, raceway
    pods      body, pylon, plus per-kind sensor nodes
    cannons   receiver, barrel_<i>, muzzle_brake_<i>, muzzle_anchor
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import model_lib as ml  # noqa: E402


def mats(prefix, body_hex, accent_hex, seed, tex_size=192):
    """Store material set: panel-textured body + accent/dark/steel/glass."""
    tex = ml.panel_texture(f'{prefix}_panels', body_hex, accent_hex,
                           seed=seed, size=tex_size)
    return {
        'body': ml.material(f'{prefix}_body', body_hex, metallic=0.42,
                            roughness=0.42, texture=tex),
        'accent': ml.material(f'{prefix}_accent', accent_hex, metallic=0.4,
                              roughness=0.38),
        'dark': ml.material(f'{prefix}_dark', '#1c2226', metallic=0.5,
                            roughness=0.55),
        'steel': ml.material(f'{prefix}_steel', '#9aa4a8', metallic=0.9,
                             roughness=0.28),
        'nozzle': ml.material(f'{prefix}_nozzle', '#3a3f45', metallic=0.92,
                              roughness=0.34),
        'screen': ml.material(f'{prefix}_screen', '#0d2b26', metallic=0.2,
                              roughness=0.25, emission_hex='#1d7a5f',
                              emission_strength=0.7),
        'glass': ml.material(f'{prefix}_glass', '#24424e', metallic=0.25,
                             roughness=0.08, alpha=0.62,
                             emission_hex='#2e7ab8', emission_strength=0.35),
        'glow': ml.material(f'{prefix}_glow', accent_hex, metallic=0.1,
                            roughness=0.4, emission_hex=accent_hex,
                            emission_strength=1.4),
    }


# ------------------------------------------------------------------ helpers
def body_loft(coll, m, length, radius, nose_len, nose_kind='ogive',
              name='body', x_off=0.0, z_off=0.0, flat=0.0, exponent=1.0,
              tail_r=None):
    """Lofted store body along +Y centred on the origin (nose +Y)."""
    y0 = -length / 2
    tr = radius * 0.82 if tail_r is None else tail_r
    sections = [(y0, tr, tr, z_off),
                (y0 + length * 0.16, radius, radius, z_off),
                (length / 2 - nose_len, radius, radius, z_off)]
    steps = 6
    for i in range(1, steps + 1):
        t = i / steps
        if nose_kind == 'ogive':
            r = radius * math.cos(t * math.pi / 2) ** 0.62
        elif nose_kind == 'dome':
            r = radius * math.sqrt(max(0.0, 1 - t * t))
        elif nose_kind == 'spike':
            r = radius * (1 - t) ** 1.15
        elif nose_kind == 'flat':
            r = radius * (1 - 0.55 * t * t)
        else:  # blunt
            r = radius * math.sqrt(max(0.05, 1 - 0.82 * t * t))
        sections.append((length / 2 - nose_len + nose_len * t,
                         max(r, 0.012), max(r, 0.012), z_off))
    obj = ml.loft(name, sections, m['body'], radial=24, exponent=exponent,
                  collection=coll, flat_bottom=flat)
    if x_off:
        obj.location.x = x_off
    return obj


_LAYOUT_ANGLES = {
    'cross': [0, 90, 180, 270],
    'x': [45, 135, 225, 315],
    'tri': [90, 210, 330],
    'pair': [0, 180],
}


def fin_set(coll, m, y, chord, span, layout='cross', thickness=0.035,
            sweep=0.35, taper=0.45, name='fin', mat_key='accent',
            root_x=0.05, glow_tip=False):
    """Swept fin plates around the body axis (+Y)."""
    for i, deg in enumerate(_LAYOUT_ANGLES[layout]):
        a = math.radians(deg)
        tip_le = y + chord / 2 - sweep * chord
        fin = ml.wing(f'{name}_{i}', 1, y + chord / 2, chord, tip_le,
                      chord * taper, span, 0.0, thickness=thickness,
                      dihedral=0.0, mat=m[mat_key], collection=coll,
                      root_x=root_x)
        fin.rotation_euler = (0, a, 0)
        if glow_tip:
            tip = ml.box(f'{name}_tip_{i}', (span - 0.03, tip_le - chord * taper / 2, 0),
                         (0.07, chord * taper * 0.9, thickness * 1.6),
                         m['glow'], collection=coll)
            tip.rotation_euler = (0, a, 0)
            # Rotate the tip position around the body axis to match its fin.
            px, pz = tip.location.x, tip.location.z
            tip.location.x = px * math.cos(a) + pz * math.sin(a)
            tip.location.z = -px * math.sin(a) + pz * math.cos(a)


def bands(coll, m, radius, positions, width=0.15):
    for i, (y, key) in enumerate(positions):
        ml.cylinder(f'band_{i}', (0, y, 0), radius * 1.02, width, m[key],
                    vertices=24, collection=coll)


def raceway_and_lugs(coll, m, length, radius, lug_ys=(0.9, -0.9)):
    """Cable raceway along the spine + suspension lugs + umbilical."""
    ml.box('raceway', (0, -length * 0.05, radius * 0.98),
           (radius * 0.42, length * 0.62, radius * 0.22), m['dark'],
           bevel=0.02, collection=coll)
    for i, y in enumerate(lug_ys):
        ml.box(f'lug_{i}', (0, y, radius + 0.05), (0.07, 0.16, 0.10),
               m['steel'], collection=coll)
    ml.box('umbilical', (radius * 0.55, lug_ys[0] - 0.35, radius * 0.8),
           (0.09, 0.34, 0.09), m['dark'], collection=coll)


def nozzle_set(coll, m, length, radius, count=1, tvc=False, duct=False):
    """Tail nozzle(s) + exhaust_anchor empty (D6 plume interface)."""
    y_tail = -length / 2
    if duct:
        # Ducted-fan ring with stator vanes (cruise stores).
        ml.torus('duct_ring', (0, y_tail - 0.16, 0), radius * 1.25,
                 radius * 0.34, m['body'], rot=(math.pi / 2, 0, 0),
                 collection=coll)
        for i in range(6):
            a = i * math.pi / 3
            vane = ml.box(f'duct_vane_{i}',
                          (math.cos(a) * radius * 0.62, y_tail - 0.16,
                           math.sin(a) * radius * 0.62),
                          (radius * 1.15, 0.05, 0.04), m['dark'],
                          collection=coll)
            vane.rotation_euler = (0, -a, 0)
        ml.cylinder('nozzle', (0, y_tail - 0.10, 0), radius * 0.55, 0.34,
                    m['nozzle'], radius2=radius * 0.38, vertices=20,
                    collection=coll)
    elif count == 0:
        # Unpowered glide store: tapered tail cone, no nozzle.
        ml.cylinder('tail_cone', (0, y_tail - 0.14, 0), radius * 0.8, 0.36,
                    m['dark'], radius2=radius * 0.42, vertices=20,
                    collection=coll)
    elif count == 1:
        ml.cylinder('nozzle', (0, y_tail - 0.11, 0), radius * 0.78, 0.30,
                    m['nozzle'], radius2=radius * 0.54, vertices=20,
                    collection=coll)
        ml.cylinder('nozzle_throat', (0, y_tail - 0.24, 0), radius * 0.5,
                    0.05, m['dark'], vertices=20, collection=coll)
    else:
        for i in range(count):
            a = math.pi / 2 + i * 2 * math.pi / count
            x, z = math.cos(a) * radius * 0.45, math.sin(a) * radius * 0.45
            ml.cylinder(f'nozzle_{i}', (x, y_tail - 0.10, z), radius * 0.34,
                        0.30, m['nozzle'], radius2=radius * 0.24,
                        vertices=16, collection=coll)
        ml.cylinder('nozzle', (0, y_tail - 0.06, 0), radius * 0.4, 0.2,
                    m['dark'], vertices=16, collection=coll)
    if tvc:
        for i in range(4):
            a = math.pi / 4 + i * math.pi / 2
            ml.box(f'tvc_vane_{i}',
                   (math.cos(a) * radius * 0.42, y_tail - 0.26,
                    math.sin(a) * radius * 0.42),
                   (radius * 0.62, 0.2, 0.03), m['steel'], rot=(0, -a, 0),
                   collection=coll)
    ml.empty('exhaust_anchor', (0, y_tail - 0.30, 0), collection=coll)


def seeker(coll, m, kind, length, radius):
    """Per-guidance seeker head detail at the nose."""
    y_tip = length / 2
    if kind in ('ir_dome', 'dual_dome'):
        ml.sphere('seeker_dome', (0, y_tip - radius * 0.9, 0),
                  (radius * 0.82, radius * 1.35, radius * 0.82), m['glass'],
                  segments=16, rings=10, collection=coll)
        ml.sphere('seeker_eye', (0, y_tip - radius * 0.55, 0),
                  (radius * 0.34, radius * 0.34, radius * 0.34), m['screen'],
                  segments=12, rings=8, collection=coll)
        ml.torus('seeker_ring', (0, y_tip - radius * 1.5, 0), radius * 0.94,
                 radius * 0.1, m['steel'], rot=(math.pi / 2, 0, 0),
                 collection=coll)
    if kind in ('flat_window', 'dual_dome', 'laser_window'):
        # Flat electro-optical / laser window low on the nose underside.
        ml.box('seeker_window', (0, y_tip - radius * 1.7, -radius * 0.72),
               (radius * 0.95, radius * 1.5, radius * 0.5), m['glass'],
               rot=(math.radians(-18), 0, 0), bevel=0.03, collection=coll)
        ml.box('window_frame', (0, y_tip - radius * 1.7, -radius * 0.6),
               (radius * 1.15, radius * 1.7, radius * 0.3), m['dark'],
               rot=(math.radians(-18), 0, 0), collection=coll)
    if kind == 'radar':
        ml.cylinder('radome', (0, y_tip - radius * 1.6, 0), radius * 0.86,
                    radius * 3.0, m['dark'], radius2=radius * 0.1,
                    vertices=20, collection=coll)
        ml.torus('radome_ring', (0, y_tip - radius * 3.0, 0), radius * 0.97,
                 radius * 0.09, m['accent'], rot=(math.pi / 2, 0, 0),
                 collection=coll)
    if kind == 'passive':
        ml.cylinder('radome', (0, y_tip - radius * 0.7, 0), radius * 0.8,
                    radius * 1.4, m['screen'], radius2=radius * 0.55,
                    vertices=20, collection=coll)
        for i in range(4):
            a = i * math.pi / 2 + math.pi / 4
            ml.box(f'rf_antenna_{i}',
                   (math.cos(a) * radius * 0.92, y_tip - radius * 2.4,
                    math.sin(a) * radius * 0.92),
                   (0.05, radius * 1.1, radius * 0.5), m['dark'],
                   rot=(0, -a, 0), collection=coll)
    if kind in ('gps', 'scene', 'passive', 'laser_window'):
        # Dorsal GPS patch antenna + (scene-matching) side imager strips.
        ml.box('gps_patch', (0, y_tip - radius * 4.2, radius * 0.92),
               (radius * 0.8, radius * 1.6, radius * 0.28), m['screen'],
               bevel=0.03, collection=coll)
    if kind == 'scene':
        for side in (1, -1):
            ml.box(f'imager_strip_{"r" if side > 0 else "l"}',
                   (side * radius * 0.95, y_tip - radius * 3.2, 0),
                   (0.05, radius * 2.2, radius * 0.55), m['glass'],
                   collection=coll)


def intakes(coll, m, kind, length, radius):
    if kind == 'ventral':
        ml.box('intake_ventral', (0, -length * 0.08, -radius * 1.12),
               (radius * 1.15, length * 0.34, radius * 0.75), m['body'],
               bevel=0.05, collection=coll)
        ml.box('intake_mouth', (0, length * 0.1, -radius * 1.12),
               (radius * 0.95, 0.06, radius * 0.55), m['dark'],
               collection=coll)
    elif kind == 'side2':
        for side in (1, -1):
            tag = 'r' if side > 0 else 'l'
            ml.box(f'intake_{tag}', (side * radius * 1.12, -length * 0.1, 0),
                   (radius * 0.7, length * 0.36, radius * 0.95), m['body'],
                   bevel=0.05, collection=coll)
            ml.box(f'intake_mouth_{tag}',
                   (side * radius * 1.12, length * 0.09, 0),
                   (radius * 0.5, 0.06, radius * 0.7), m['dark'],
                   collection=coll)
    elif kind == 'chin':
        ml.box('intake_chin', (0, length * 0.12, -radius * 1.05),
               (radius * 1.0, length * 0.22, radius * 0.7), m['body'],
               bevel=0.05, collection=coll)
        ml.box('intake_mouth', (0, length * 0.24, -radius * 1.05),
               (radius * 0.8, 0.06, radius * 0.5), m['dark'],
               collection=coll)


def antenna_blades(coll, m, count, length, radius):
    for i in range(count):
        y = length * 0.28 - i * length * 0.16
        for sign, tag in ((1, 'top'), (-1, 'bot')):
            blade = ml.fin(f'blade_{tag}_{i}', 0.0, y + 0.22, 0.44,
                           y + 0.05, 0.2, 0.34, sign * radius * 0.85,
                           thickness=0.04, mat=m['dark'], collection=coll)
            if sign < 0:
                blade.scale.z = -1


# ------------------------------------------------------------------ missiles
# length/radius mirror the procedural CFG display proportions; seeker /
# intake / fin features follow each missile's guidance + profile role.
MISSILE_SPECS = {
    # 半主動雷射＋毫米波雙模、頂攻：扁平光電窗＋短粗彈體＋盒形 X 翼
    'emberfall09': dict(length=4.4, radius=0.27, nose=('flat', 0.55),
                        seeker='laser_window', body='#6c7a72', accent='#c86a2e',
                        fins=[(0.5, 0.5, 0.34, 'x', 0.0, 1.0),
                              (-1.55, 0.8, 0.58, 'x', 0.0, 1.0)],
                        bands=[(-0.4, 'accent'), (0.5, 'dark')]),
    # GPS 巡航＋雷達/紅外末端、掠海：圓頂雙模＋涵道風扇尾＋側進氣
    'maelstrom33': dict(length=5.2, radius=0.30, nose=('dome', 0.8),
                        seeker='dual_dome', body='#587a82', accent='#2e7a8a',
                        intake='side2', duct=True,
                        fins=[(-1.3, 0.6, 0.44, 'tri', 0.15, 0.6)],
                        bands=[(-0.3, 'dark'), (0.7, 'accent'), (1.5, 'dark')]),
    # 雙色紅外短程：尖鼻＋小尋標罩＋三尾翼
    'thornsting05': dict(length=3.8, radius=0.15, nose=('spike', 0.9),
                         seeker='ir_dome', body='#7f8c84', accent='#b8a02e',
                         fins=[(-1.3, 0.6, 0.52, 'tri', 0.3, 0.3)],
                         bands=[(0.1, 'accent')]),
    # 被動雷達＋GPS 記憶、滑翔：鈍鼻輻射天線＋刀型天線＋無噴嘴
    'stormlance66': dict(length=4.4, radius=0.36, nose=('blunt', 0.6),
                         seeker='passive', body='#5f6e78', accent='#7a5aa0',
                         blades=5, nozzles=0,
                         fins=[(-1.5, 0.7, 0.48, 'pair', 0.2, 0.6)],
                         bands=[(-0.6, 'dark'), (0.0, 'accent'),
                                (0.6, 'dark'), (1.2, 'accent')]),
    # 景觀匹配重型長程：長尖鼻＋大型發光翼尖 X 翼＋影像條
    'astraea01': dict(length=6.6, radius=0.34, nose=('spike', 2.2),
                      seeker='scene', body='#7d7a68', accent='#c8a02e',
                      fins=[(-1.0, 1.9, 1.0, 'x', 0.55, 0.3)],
                      bands=[(0.4, 'accent'), (1.0, 'dark')], glow_tip=True),
    # 主/被動雙模：雙聯彈體＋橋接＋成對尾翼，兩具尋標罩
    'rimefang12': dict(length=5.0, radius=0.17, nose=('ogive', 1.1),
                       seeker='ir_dome', body='#7a9096', accent='#4a7ab8',
                       twin=True,
                       fins=[(-1.6, 0.7, 0.54, 'pair', 0.3, 0.4)],
                       bands=[(0.0, 'dark'), (1.0, 'accent')]),
    # GPS 滑翔炸彈：粗短水滴彈體＋盒形十字翼＋無噴嘴
    'anvilfall20': dict(length=4.6, radius=0.48, nose=('blunt', 1.0),
                        seeker='gps', body='#6d6a5e', accent='#8a4a2e',
                        nozzles=0,
                        fins=[(-1.7, 0.8, 0.68, 'cross', 0.0, 1.0)],
                        bands=[(-0.3, 'dark'), (0.6, 'accent')]),
    # 半主動巡航＋主動末端長程：雷達罩＋雙組十字翼＋三噴嘴
    'emberwing54': dict(length=6.8, radius=0.34, nose=('ogive', 1.9),
                        seeker='radar', body='#846d6a', accent='#c8552e',
                        nozzles=3,
                        fins=[(-0.6, 1.4, 0.58, 'cross', 0.5, 0.35),
                              (-2.6, 0.8, 0.64, 'cross', 0.4, 0.4)],
                        bands=[(0.3, 'dark'), (1.1, 'accent'), (1.9, 'dark')]),
    # 頭盔提示高離軸格鬥彈：大前翼＋X 尾翼＋TVC 噴流片
    'sableclaw07': dict(length=4.2, radius=0.18, nose=('ogive', 1.0),
                        seeker='ir_dome', body='#8a707c', accent='#a02e4a',
                        tvc=True,
                        fins=[(1.1, 0.55, 0.58, 'cross', 0.4, 0.35),
                              (-1.5, 0.65, 0.64, 'x', 0.45, 0.3)],
                        bands=[(0.4, 'accent')]),
    # 雙脈衝超長程：尖鼻雷達罩＋後掠邊條＋雙脈衝分段環
    'skyreaver91': dict(length=6.2, radius=0.23, nose=('spike', 1.7),
                        seeker='radar', body='#767d94', accent='#3a5a9a',
                        fins=[(-0.2, 1.5, 0.46, 'pair', 0.6, 0.3),
                              (-2.5, 0.7, 0.54, 'cross', 0.4, 0.4)],
                        bands=[(-1.2, 'steel'), (0.4, 'dark'), (1.3, 'accent')]),
    # GPS＋紅外景觀匹配小型精確彈：扁平影像窗＋發光翼對
    'glasswing14': dict(length=3.6, radius=0.17, nose=('flat', 0.45),
                        seeker='scene', body='#7d8a6e', accent='#5a9a4a',
                        fins=[(0.1, 0.85, 0.76, 'pair', 0.25, 0.55),
                              (-1.35, 0.5, 0.46, 'x', 0.1, 0.7)],
                        bands=[(0.7, 'accent')], glow_tip=True),
    # 亞音速掠海反艦：低可探測圓頂雙模＋融合翼對＋腹進氣＋三尾翼
    'seawraith28': dict(length=5.6, radius=0.30, nose=('dome', 0.9),
                        seeker='dual_dome', body='#4f6e72', accent='#2e6a7a',
                        intake='ventral',
                        fins=[(-0.4, 1.1, 0.66, 'pair', 0.45, 0.4),
                              (-2.2, 0.6, 0.52, 'tri', 0.3, 0.5)],
                        bands=[(0.6, 'dark'), (1.5, 'accent')]),
    # 輕型滑翔炸彈：大直翼＋雷射窗＋無噴嘴
    'driftwing40': dict(length=4.8, radius=0.34, nose=('blunt', 0.85),
                        seeker='laser_window', body='#7a7663', accent='#9a7a2e',
                        nozzles=0,
                        fins=[(0.2, 1.15, 1.38, 'pair', 0.12, 0.75),
                              (-1.9, 0.7, 0.58, 'cross', 0.05, 0.9)],
                        bands=[(-0.7, 'dark'), (0.9, 'accent')]),
    # 紅外訓練彈（無戰鬥部）：亮色塗裝＋藍色訓練色帶＋遙測環
    'skylark00': dict(length=3.9, radius=0.15, nose=('ogive', 0.85),
                      seeker='ir_dome', body='#6e7f96', accent='#2e6ac8',
                      fins=[(-1.35, 0.55, 0.48, 'cross', 0.25, 0.5)],
                      bands=[(-0.6, 'accent'), (0.1, 'steel'), (0.8, 'accent')]),
}


def build_missile(coll, spec_id, spec):
    m = mats(spec_id, spec['body'], spec['accent'],
             seed=sum(ord(c) for c in spec_id))
    length, radius = spec['length'], spec['radius']
    nose_kind, nose_len = spec['nose']
    if spec.get('twin'):
        # Twin parallel bodies joined by a bridge (dual-mode seeker pair).
        for side, tag in ((-1, 'l'), (1, 'r')):
            body_loft(coll, m, length, radius, nose_len, nose_kind,
                      name=f'twin_body_{tag}', x_off=side * radius * 1.25)
            ml.sphere(f'seeker_dome_{tag}',
                      (side * radius * 1.25, length / 2 - radius * 0.9, 0),
                      (radius * 0.8, radius * 1.3, radius * 0.8), m['glass'],
                      segments=14, rings=10, collection=coll)
        ml.box('twin_bridge', (0, -length * 0.08, 0),
               (radius * 2.6, length * 0.42, radius * 0.9), m['body'],
               bevel=0.04, collection=coll)
        ml.box('seeker_dome', (0, length / 2 - radius * 2.2, 0),
               (radius * 1.2, radius * 1.4, radius * 0.7), m['screen'],
               collection=coll)
    else:
        body_loft(coll, m, length, radius, nose_len, nose_kind)
        seeker(coll, m, spec['seeker'], length, radius)
    if spec.get('intake'):
        intakes(coll, m, spec['intake'], length, radius)
    if spec.get('blades'):
        antenna_blades(coll, m, spec['blades'], length, radius)
    for i, (y, chord, span, layout, sweep, taper) in enumerate(spec['fins']):
        fin_set(coll, m, y, chord, span, layout, sweep=sweep, taper=taper,
                name=f'fin{i}', glow_tip=bool(spec.get('glow_tip')) and i == 0)
    bands(coll, m, radius, spec.get('bands', []))
    nozzle_set(coll, m, length, radius, count=spec.get('nozzles', 1),
               tvc=bool(spec.get('tvc')), duct=bool(spec.get('duct')))
    raceway_and_lugs(coll, m, length, radius,
                     lug_ys=(length * 0.18, -length * 0.18))
    return m


# ------------------------------------------------------------------ pods
def _pylon(coll, m, length, radius, y=0.0):
    ml.box('pylon', (0, y, radius + 0.16), (0.16, length * 0.4, 0.34),
           m['dark'], bevel=0.04, collection=coll)
    for i, yy in enumerate((y + length * 0.16, y - length * 0.16)):
        ml.box(f'sway_brace_{i}', (0, yy, radius + 0.04),
               (radius * 1.5, 0.1, 0.1), m['steel'], collection=coll)
    ml.empty('pylon_anchor', (0, y, radius + 0.34), collection=coll)


def build_ew_pod(coll):
    m = mats('ew-pod', '#5d6a72', '#7a5aa0', seed=31)
    length, radius = 4.7, 0.5
    # Flattened boxy body: squarer loft section, wider than tall.
    obj = body_loft(coll, m, length, radius, 0.55, 'flat', exponent=0.72)
    obj.scale = (1.0, 1.0, 0.86)
    ml.cylinder('radome_face', (0, length / 2 - 0.05, 0), radius * 0.72, 0.16,
                m['glass'], vertices=20, collection=coll)
    for side in (1, -1):
        tag = 'r' if side > 0 else 'l'
        ml.box(f'array_panel_{tag}', (side * radius * 0.96, 0.55, 0),
               (0.08, 1.8, 0.62), m['dark'], collection=coll)
        for row in range(3):
            for col in range(5):
                ml.box(f'emitter_{tag}_{row}_{col}',
                       (side * radius * 1.02, -0.15 + col * 0.34,
                        -0.18 + row * 0.18),
                       (0.05, 0.1, 0.1),
                       m['glow'] if (row + col) % 3 == 0 else m['accent'],
                       collection=coll)
        ml.box(f'array_panel_rear_{tag}', (side * radius * 0.92, -1.45, 0),
               (0.08, 0.75, 0.42), m['dark'], collection=coll)
    antenna_blades(coll, m, 3, length, radius)
    fin_set(coll, m, -1.95, 0.55, 0.5, 'pair', name='tail_fin',
            mat_key='body')
    bands(coll, m, radius, [(1.85, 'accent')])
    _pylon(coll, m, length, radius, y=0.1)
    return m


def build_recon_pod(coll):
    m = mats('recon-pod', '#66727a', '#2e8a7a', seed=37)
    length, radius = 5.5, 0.46
    body_loft(coll, m, length, radius, 0.95, 'ogive')
    for side in (1, -1):
        tag = 'r' if side > 0 else 'l'
        ml.box(f'window_strip_{tag}', (side * radius * 0.97, 0.35, -0.08),
               (0.06, 2.5, 0.22), m['glass'], collection=coll)
        for i in range(5):
            ml.box(f'sensor_window_{tag}_{i}',
                   (side * radius * 1.01, -0.65 + i * 0.5, -0.08),
                   (0.04, 0.32, 0.13), m['glow'], collection=coll)
        ml.box(f'recorder_panel_{tag}', (side * radius * 0.9, -1.9, 0.1),
               (0.06, 0.6, 0.32), m['dark'], collection=coll)
    ml.sphere('dorsal_dome', (0, 1.35, radius * 0.78), (0.4, 0.58, 0.34),
              m['glass'], segments=16, rings=10, collection=coll)
    ml.box('ventral_window', (0, 1.7, -radius * 0.85), (0.5, 0.9, 0.24),
           m['glass'], bevel=0.05, collection=coll)
    fin_set(coll, m, -2.3, 0.6, 0.54, 'cross', name='tail_fin',
            mat_key='body')
    bands(coll, m, radius, [(1.95, 'accent'), (-1.15, 'dark')])
    _pylon(coll, m, length, radius, y=-0.2)
    return m


def build_drop_tank(coll):
    m = mats('drop-tank', '#707a72', '#c86a2e', seed=41)
    length, radius = 5.4, 0.62
    body_loft(coll, m, length, radius, 1.5, 'ogive', tail_r=radius * 0.35)
    ml.box('spine_stripe', (0, 0.1, radius * 0.96), (0.2, 2.8, 0.08),
           m['accent'], collection=coll)
    ml.cylinder('filler_cap', (radius * 0.5, 1.55, radius * 0.72), 0.11,
                0.2, m['dark'], rot=(math.radians(35), 0, math.radians(-35)),
                vertices=12, collection=coll)
    ml.cylinder('drain_mast', (0, -1.7, -radius * 0.95), 0.05, 0.4,
                m['steel'], rot=(0, 0, 0), vertices=10, collection=coll)
    fin_set(coll, m, -2.05, 0.75, 0.66, 'cross', name='tail_fin',
            mat_key='body')
    bands(coll, m, radius, [(0.9, 'accent'), (-1.2, 'dark')])
    _pylon(coll, m, length, radius, y=0.1)
    return m


def build_datalink_pod(coll):
    m = mats('datalink-pod', '#626e7e', '#3a7ab8', seed=43)
    length, radius = 4.7, 0.46
    body_loft(coll, m, length, radius, 0.85, 'ogive')
    ml.sphere('radome_hump', (0, 0.75, radius * 0.55), (0.42, 0.8, 0.4),
              m['glass'], segments=18, rings=12, collection=coll)
    ml.torus('radome_ring', (0, 0.75, radius * 0.55), 0.42, 0.04,
             m['accent'], rot=(0, math.pi / 2, 0), scale=(1, 1.85, 1),
             collection=coll)
    antenna_blades(coll, m, 2, length, radius)
    ml.sphere('mast_light', (0, -1.15, radius + 0.42), (0.07, 0.07, 0.07),
              m['glow'], segments=10, rings=8, collection=coll)
    for side in (1, -1):
        tag = 'r' if side > 0 else 'l'
        for i in range(4):
            ml.box(f'vent_{tag}_{i}', (side * radius * 0.96,
                                       -0.55 + i * 0.24, -0.12),
                   (0.05, 0.09, 0.36), m['dark'], collection=coll)
        ml.box(f'side_stripe_{tag}', (side * radius * 0.94, 1.45, 0.02),
               (0.05, 0.85, 0.17), m['accent'], collection=coll)
    fin_set(coll, m, -1.9, 0.55, 0.48, 'pair', name='tail_fin',
            mat_key='body')
    _pylon(coll, m, length, radius, y=-0.35)
    return m


# ------------------------------------------------------------------ cannons
# (caliber_mm, barrels, accent) mirrors src/combat/cannonCatalog.ts; the
# installation form follows the procedural cannonKit proportions.
CANNON_SPECS = {
    'crotalus-21': (27, 1, '#c8552e'),
    'pelagia-9': (20, 6, '#2e7a8a'),
    'acantha-15': (30, 2, '#8a6a2e'),
    'umbra-35': (25, 4, '#5a5a72'),
    'borealis-7': (23, 2, '#4a8a9a'),
    'bastion-99': (30, 2, '#7a4a2e'),
    'accipiter-16': (20, 6, '#b8a02e'),
    'revenant-3': (20, 6, '#7a5aa0'),
    'brontide-97': (30, 7, '#a03a2e'),
    'aquila-22': (20, 6, '#c8a02e'),
    'foehn-4': (27, 1, '#5a7a4a'),
    'sirocco-8': (27, 1, '#c87a2e'),
    'pallas-s': (30, 1, '#9a8a5a'),
    'vespa-18': (20, 6, '#3a5a8a'),
    'noctua-12': (23, 2, '#6a2e3a'),
    'helios-keep-37': (70, 5, '#c8a02e'),
}


def build_cannon(coll, aircraft_key, caliber, barrels, accent):
    m = mats(f'cannon-{aircraft_key}', '#59665e', accent,
             seed=sum(ord(c) for c in aircraft_key))
    heavy = caliber >= 50
    rotary = not heavy and barrels >= 4
    barrel_r = 0.045 + caliber * 0.0016
    barrel_len = 3.1 if heavy else 3.7
    receiver_w = 1.5 if heavy else 0.95 if rotary else 0.85 if barrels == 2 else 0.62

    # Receiver / cradle + top cover + ejection port + charging handle.
    ml.box('receiver', (0, -0.55, 0), (receiver_w, 1.7, receiver_w * 0.92),
           m['body'], bevel=0.06, collection=coll)
    ml.box('receiver_cover', (0, -0.55, receiver_w * 0.5),
           (receiver_w * 0.7, 1.78, 0.14), m['accent'], collection=coll)
    ml.cylinder('receiver_ring', (0, 0.45, 0), receiver_w * 0.42, 0.5,
                m['dark'], vertices=10, collection=coll)
    ml.box('ejection_port', (receiver_w * 0.52, -0.7, -0.1),
           (0.06, 0.55, 0.3), m['dark'], collection=coll)
    ml.box('charging_handle', (-receiver_w * 0.55, -1.15, 0.15),
           (0.22, 0.1, 0.1), m['steel'], collection=coll)

    # Ammunition drum (rotary/heavy) or box + feed chute.
    if rotary or heavy:
        ml.cylinder('ammo_drum', (0, -1.75, -0.15), 0.62, 0.85, m['dark'],
                    vertices=16, collection=coll)
        for i, y in enumerate((-1.45, -2.05)):
            ml.cylinder(f'drum_ring_{i}', (0, y, -0.15), 0.64, 0.07,
                        m['accent'], vertices=16, collection=coll)
    else:
        ml.box('ammo_box', (0, -1.85, -0.25), (0.8, 1.25, 0.95), m['dark'],
               bevel=0.05, collection=coll)
        ml.box('ammo_box_lid', (0, -1.85, 0.28), (0.84, 1.3, 0.12),
               m['accent'], collection=coll)
        for i in range(3):
            ml.box(f'ammo_rib_{i}', (0, -2.25 + i * 0.4, -0.25),
                   (0.84, 0.07, 0.99), m['steel'], collection=coll)
    ml.box('feed_chute', (0, -1.15, 0.42), (0.34, 0.85, 0.3), m['steel'],
           rot=(math.radians(-20), 0, 0), collection=coll)

    def barrel(i, x, z, r, length):
        cy = 0.6 + length / 2
        ml.cylinder(f'barrel_{i}', (x, cy, z), r, length, m['steel'],
                    radius2=r * 0.88, vertices=10, collection=coll)
        brake_y = cy + length / 2 - 0.28
        ml.cylinder(f'muzzle_brake_{i}', (x, brake_y, z), r * 1.55, 0.5,
                    m['dark'], vertices=10, collection=coll)
        for j in range(3):
            ml.cylinder(f'brake_slot_{i}_{j}', (x, brake_y - 0.16 + j * 0.16, z),
                        r * 1.62, 0.05, m['steel'], vertices=12,
                        collection=coll)
        ml.cylinder(f'bore_{i}', (x, cy + length / 2 + 0.02, z), r * 0.62,
                    0.06, m['dark'], vertices=8, collection=coll)
        ml.cylinder(f'barrel_collar_{i}', (x, cy - length / 2 + 0.35, z),
                    r * 1.55, 0.12, m['accent'], vertices=12, collection=coll)
        return cy + length / 2

    muzzle_y = 0.6 + barrel_len
    if heavy:
        spread = 0.52
        for i in range(barrels):
            t = i / (barrels - 1) - 0.5
            barrel(i, t * spread * 2, math.cos(t * math.pi) * 0.18 - 0.05,
                   barrel_r, barrel_len)
        ml.box('cross_brace', (0, 0.85, 0), (spread * 2 + 0.5, 0.35, 0.55),
               m['dark'], collection=coll)
    elif rotary:
        cluster_r = 0.3
        for i in range(barrels):
            a = i / barrels * 2 * math.pi + math.pi / barrels
            barrel(i, math.cos(a) * cluster_r, math.sin(a) * cluster_r,
                   barrel_r, barrel_len)
        ml.cylinder('central_shaft', (0, 0.6 + barrel_len / 2, 0), 0.11,
                    barrel_len * 0.92, m['dark'], vertices=12, collection=coll)
        for i, y in enumerate((1.35, 2.5, muzzle_y - 0.75)):
            ml.cylinder(f'support_ring_{i}', (0, y, 0),
                        cluster_r + barrel_r * 1.4, 0.09, m['dark'],
                        vertices=14, collection=coll)
        ml.cylinder('drive_housing', (0, 0.75, 0), 0.5, 0.7, m['body'],
                    radius2=0.42, vertices=14, collection=coll)
    elif barrels == 2:
        gap = 0.24 + caliber * 0.002
        barrel(0, gap, 0, barrel_r * 1.15, barrel_len)
        barrel(1, -gap, 0, barrel_r * 1.15, barrel_len)
        ml.box('barrel_brace', (0, 1.5, 0), (gap * 2 + 0.3, 0.3, 0.4),
               m['dark'], collection=coll)
    else:
        barrel(0, 0, 0, barrel_r * 1.35, barrel_len)
        ml.cylinder('barrel_shroud', (0, 0.95, 0), barrel_r * 2.6, 1.1,
                    m['body'], radius2=barrel_r * 2.2, vertices=16,
                    collection=coll)
        for i in range(4):
            ml.cylinder(f'shroud_ring_{i}', (0, 0.6 + i * 0.26, 0),
                        barrel_r * 2.68, 0.05, m['dark'], vertices=14,
                        collection=coll)

    # Trunnions + sight block: reads as an installation, not a tube.
    for side in (1, -1):
        tag = 'r' if side > 0 else 'l'
        ml.cylinder(f'trunnion_{tag}',
                    (side * (receiver_w / 2 + 0.08), -0.5, -0.1), 0.16, 0.2,
                    m['steel'], rot=(0, 0, math.pi / 2), vertices=12,
                    collection=coll)
    ml.box('sight_block', (0, -0.35, receiver_w * 0.62), (0.3, 0.55, 0.22),
           m['dark'], collection=coll)
    ml.box('sight_glass', (0, -0.05, receiver_w * 0.62), (0.12, 0.1, 0.1),
           m['glow'], collection=coll)
    ml.empty('muzzle_anchor', (0, muzzle_y + 0.1, 0), collection=coll)
    return m


def _missile(spec_id):
    return lambda coll: build_missile(coll, spec_id, MISSILE_SPECS[spec_id])


def _cannon(key):
    caliber, barrels, accent = CANNON_SPECS[key]
    return lambda coll: build_cannon(coll, key, caliber, barrels, accent)


STORE_BUILDERS = {
    **{spec_id: _missile(spec_id) for spec_id in MISSILE_SPECS},
    'ew-pod': build_ew_pod,
    'recon-pod': build_recon_pod,
    'drop-tank': build_drop_tank,
    'datalink-pod': build_datalink_pod,
    **{f'cannon-{key}': _cannon(key) for key in CANNON_SPECS},
}
