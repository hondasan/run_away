"""
Blender headless script to generate a realistic 8-head winter Sapporo Player character.
Output: /Users/honda/town_hor/public/models/player.glb
Coordinate convention:
  Blender +Y faces Three.js -Z (PlayerController forward = (-sin(yaw), -cos(yaw))).
  Blender +Z is up; total height ~1.74m, boots at Z=0.
  Character Right = +X, Left = -X.
Animations exported: Idle, Walk, Sprint, Crouch
"""

import os
import math
import numpy as np
import bpy
import bmesh
from mathutils import Vector


OUT_PATH = "/Users/honda/town_hor/public/models/player.glb"
COAT_TEX_PATH = "/Users/honda/town_hor/public/textures/winter-coat-fabric.jpg"
FACE_TEX_PATH = "/Users/honda/town_hor/public/textures/player-face-real.jpg"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def make_packed_image(name, rgba_array, colorspace="sRGB"):
    h, w, _ = rgba_array.shape
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=True)
    img.pixels.foreach_set(np.clip(rgba_array, 0.0, 1.0).astype(np.float32).ravel())
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def load_or_generate_coat_textures():
    S = 256
    yy, xx = np.mgrid[0:S, 0:S]
    baffle = np.abs(np.sin(yy / S * math.pi * 8.0))
    rip = ((xx % 6 == 0) | (yy % 6 == 0)).astype(np.float32) * 0.03
    a = np.ones((S, S), dtype=np.float32)
    rough_v = np.clip(0.56 - baffle * 0.14 + rip * 2.0, 0.34, 0.80)
    rough_img = make_packed_image("ParkaRough", np.stack([rough_v, rough_v, rough_v, a], axis=-1), "Non-Color")

    if os.path.exists(COAT_TEX_PATH):
        alb_img = bpy.data.images.load(COAT_TEX_PATH)
        alb_img.colorspace_settings.name = "sRGB"
        alb_img.pack()
    else:
        shade = 0.72 + baffle * 0.25 + rip
        albedo = np.stack([0.11 * shade, 0.18 * shade, 0.30 * shade, a], axis=-1)
        alb_img = make_packed_image("ParkaAlbedo", albedo, "sRGB")

    return alb_img, rough_img


def generate_knit_textures():
    S = 128
    yy, xx = np.mgrid[0:S, 0:S]
    rib = 0.82 + 0.18 * np.sin(xx / S * math.tau * 18.0) * np.cos(yy / S * math.tau * 8.0)
    a = np.ones_like(rib)
    albedo = np.stack([0.78 * rib, 0.82 * rib, 0.88 * rib, a], axis=-1)
    return make_packed_image("KnitAlbedo", albedo, "sRGB")


def load_face_texture():
    if os.path.exists(FACE_TEX_PATH):
        img = bpy.data.images.load(FACE_TEX_PATH)
        img.colorspace_settings.name = "sRGB"
        img.pack()
        return img
    return None


def build_materials():
    parka_alb, parka_rgh = load_or_generate_coat_textures()
    knit_alb = generate_knit_textures()
    face_alb = load_face_texture()

    def make_mat(name, alb=None, rgh=None, color=(0.5, 0.5, 0.5), roughness=0.6, metallic=0.0, emission=None, em_str=0.0, sss=0.0):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        set_input(bsdf, ["Metallic"], metallic)
        if sss > 0.0:
            set_input(bsdf, ["Subsurface Weight", "Subsurface"], sss)
        if alb:
            t = nt.nodes.new("ShaderNodeTexImage")
            t.image = alb
            nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
        else:
            set_input(bsdf, ["Base Color"], (*color, 1.0))
        if rgh:
            tr = nt.nodes.new("ShaderNodeTexImage")
            tr.image = rgh
            nt.links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])
        else:
            set_input(bsdf, ["Roughness"], roughness)
        if emission is not None:
            set_input(bsdf, ["Emission Color", "Emission"], (*emission, 1.0))
            set_input(bsdf, ["Emission Strength"], em_str)
        return mat

    parka_mat = make_mat("Parka", alb=parka_alb, rgh=parka_rgh)
    stripe_mat = make_mat("Reflective", color=(0.76, 0.84, 0.94), roughness=0.25, emission=(0.14, 0.20, 0.28), em_str=0.38)
    scarf_mat = make_mat("Scarf", alb=knit_alb, roughness=0.90)
    hat_mat = make_mat("Beanie", color=(0.24, 0.14, 0.16), roughness=0.88)
    fur_mat = make_mat("HoodFur", color=(0.62, 0.56, 0.50), roughness=0.95)
    face_mat = make_mat("FaceSkin", alb=face_alb, color=(0.77, 0.60, 0.51), roughness=0.52, sss=0.08)
    pants_mat = make_mat("Pants", color=(0.09, 0.11, 0.16), roughness=0.78)
    boot_mat = make_mat("Boots", color=(0.13, 0.09, 0.07), roughness=0.58)
    glove_mat = make_mat("Gloves", color=(0.07, 0.08, 0.11), roughness=0.78)
    torch_mat = make_mat("Torch", color=(0.14, 0.16, 0.20), roughness=0.28, metallic=0.88)
    hair_mat = make_mat("Hair", color=(0.04, 0.035, 0.035), roughness=0.76)
    neck_skin_mat = make_mat("NeckSkin", color=(0.74, 0.57, 0.49), roughness=0.58, sss=0.05)
    trim_mat = make_mat("ParkaTrim", color=(0.06, 0.08, 0.12), roughness=0.45, metallic=0.25)

    return [
        parka_mat, stripe_mat, scarf_mat, hat_mat, fur_mat,
        face_mat, pants_mat, boot_mat, glove_mat, torch_mat,
        hair_mat, neck_skin_mat, trim_mat,
    ]


def add_sphere(bm, center, radii, u_segs=24, v_segs=16, mat_index=0, deform_fn=None):
    ret = bmesh.ops.create_uvsphere(bm, u_segments=u_segs, v_segments=v_segs, radius=1.0)
    verts = ret["verts"]
    for v in verts:
        p = v.co.copy()
        if deform_fn:
            p = deform_fn(p)
        v.co = Vector((center[0] + p.x * radii[0], center[1] + p.y * radii[1], center[2] + p.z * radii[2]))
        for f in v.link_faces:
            f.material_index = mat_index
            f.smooth = True
    return verts


def add_capsule(bm, p0, p1, r0, r1, segs=16, rings=8, mat_index=0, flare_fn=None):
    v0 = Vector(p0)
    v1 = Vector(p1)
    axis = v1 - v0
    if axis.length < 1e-5:
        return []
    z_dir = axis.normalized()
    ref = Vector((1, 0, 0)) if abs(z_dir.x) < 0.9 else Vector((0, 1, 0))
    x_dir = z_dir.cross(ref).normalized()
    y_dir = z_dir.cross(x_dir).normalized()

    ring_verts = []
    for ri in range(rings + 1):
        t = ri / rings
        c = v0.lerp(v1, t)
        rad = r0 * (1 - t) + r1 * t
        if ri == 0 or ri == rings:
            rad *= 0.86
        row = []
        for si in range(segs):
            ang = si / segs * math.tau
            pos = c + x_dir * (math.cos(ang) * rad) + y_dir * (math.sin(ang) * rad)
            if flare_fn:
                pos = flare_fn(pos, t, ang)
            row.append(bm.verts.new(pos))
        ring_verts.append(row)

    for ri in range(rings):
        for si in range(segs):
            si2 = (si + 1) % segs
            f = bm.faces.new((ring_verts[ri][si], ring_verts[ri][si2], ring_verts[ri + 1][si2], ring_verts[ri + 1][si]))
            f.material_index = mat_index
            f.smooth = True

    cap0 = bm.verts.new(v0 - z_dir * (r0 * 0.38))
    cap1 = bm.verts.new(v1 + z_dir * (r1 * 0.38))
    for si in range(segs):
        si2 = (si + 1) % segs
        f0 = bm.faces.new((cap0, ring_verts[0][si2], ring_verts[0][si]))
        f0.material_index = mat_index
        f0.smooth = True
        f1 = bm.faces.new((cap1, ring_verts[-1][si], ring_verts[-1][si2]))
        f1.material_index = mat_index
        f1.smooth = True

    all_v = [cap0, cap1]
    for row in ring_verts:
        all_v.extend(row)
    return all_v


def tag_region(vert_list, region_map, label):
    for v in vert_list:
        region_map[v] = label


def assign_uv_planar(bm):
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        if f.material_index == 5:
            # 頭部・顔面メッシュ：前面 (+Y) へ実写日本人の顔テクスチャを正射影 UV マッピング
            for loop in f.loops:
                co = loop.vert.co
                if co.y >= -0.005:
                    u = max(0.06, min(0.94, 0.5 - co.x / 0.185))
                else:
                    # 側頭部〜後頭部は端の肌色のみを使い目鼻の回り込みを防止
                    u = 0.06 if co.x >= 0 else 0.94
                v = max(0.03, min(0.96, (co.z - 1.492) / 0.235))
                loop[uv_layer].uv = (u, v)
        else:
            for loop in f.loops:
                co = loop.vert.co
                ang = math.atan2(co.y, co.x) / math.tau + 0.5
                loop[uv_layer].uv = (ang * 2.5, co.z * 1.1)


def build_player_mesh_and_weights(mats):
    bm = bmesh.new()
    region = {}

    # 1. リアル 8 頭身ウィンターダウンパーカー（+Y が正面；Z=0.76..1.45）
    def parka_sculpt(pos: Vector, t: float, ang: float) -> Vector:
        waist = 0.87 if 0.24 < t < 0.56 else (1.06 if t < 0.15 else 1.0)
        shoulder = 1.14 if t > 0.78 else 1.0
        pos.x *= waist * shoulder
        pos.y *= 0.67 * waist
        # 防寒ダウンのキルティング段差
        puff = 0.013 * abs(math.sin(t * math.pi * 6.5))
        pos.x += math.cos(ang) * puff
        pos.y += math.sin(ang) * puff
        return pos

    v_torso = add_capsule(bm, (0, 0, 0.76), (0, 0, 1.44), 0.198, 0.208, segs=26, rings=16, mat_index=0, flare_fn=parka_sculpt)
    tag_region(v_torso, region, "torso")

    # 前立てジッパーフラップ・スタンドカラー・胸/腰ポケット・反射テープ
    v_placket = add_capsule(
        bm, (0, 0.125, 0.78), (0, 0.132, 1.43), 0.022, 0.021, segs=8, rings=8, mat_index=12
    )
    tag_region(v_placket, region, "torso")

    v_collar = add_capsule(
        bm, (0, 0.0, 1.39), (0, 0.0, 1.49), 0.128, 0.132, segs=22, rings=3, mat_index=0
    )
    tag_region(v_collar, region, "chest")

    for sx in (-1.0, 1.0):
        v_pkt = add_capsule(
            bm, (sx * 0.115, 0.105, 0.89), (sx * 0.135, 0.102, 0.99), 0.022, 0.018, segs=8, rings=3, mat_index=12
        )
        tag_region(v_pkt, region, "torso")

    v_band = add_capsule(
        bm, (0, 0, 1.24), (0, 0, 1.265), 0.198, 0.198, segs=22, rings=2, mat_index=1,
        flare_fn=lambda p, t, a: Vector((p.x * 1.04, p.y * 0.69, p.z))
    )
    tag_region(v_band, region, "chest")

    # 背面の防寒フード＋リアルファーリム（-Y 側）
    v_hood = add_sphere(bm, (0.0, -0.135, 1.43), (0.148, 0.132, 0.112), 20, 12, mat_index=0)
    v_fur = add_sphere(bm, (0.0, -0.175, 1.455), (0.155, 0.085, 0.068), 18, 10, mat_index=4)
    tag_region(v_hood + v_fur, region, "chest")

    # 首＆厚手リブニットマフラー（前後に自然垂れ）
    v_neck = add_capsule(bm, (0, 0, 1.41), (0, 0.01, 1.54), 0.055, 0.051, segs=16, rings=3, mat_index=11)
    v_scarf_ring = add_capsule(bm, (0, 0.005, 1.425), (0, 0.005, 1.505), 0.104, 0.100, segs=20, rings=4, mat_index=2)
    v_scarf_tail_b = add_capsule(bm, (0.065, -0.142, 1.43), (0.088, -0.185, 1.15), 0.036, 0.034, segs=10, rings=5, mat_index=2)
    v_scarf_tail_f = add_capsule(bm, (-0.045, 0.132, 1.43), (-0.055, 0.148, 1.20), 0.034, 0.032, segs=10, rings=5, mat_index=2)
    tag_region(v_neck + v_scarf_ring, region, "neck")
    tag_region(v_scarf_tail_b + v_scarf_tail_f, region, "chest")

    # 2. 実写顔面 UV 付き精密頭部＋黒髪＋冬用リブニット帽（Z=1.49..1.76）
    def head_sculpt(p: Vector) -> Vector:
        # 顎と頬の絞込み
        if p.z < 0:
            p.x *= 0.74 + 0.22 * (1.0 + p.z)
            if p.y > 0.2:
                p.y *= 0.94
        # 正面顔面の穏やかな平面化＋鼻梁・鼻先の立体造形
        if p.y > 0.35:
            p.y = p.y * 0.92 + 0.04
        if p.y > 0.45 and abs(p.x) < 0.13 and -0.22 < p.z < 0.18:
            nose_t = 1.0 - abs(p.x) / 0.13
            z_bell = max(0.0, 1.0 - abs(p.z + 0.04) / 0.22)
            p.y += 0.14 * nose_t * z_bell
        # 左右の眼窩くぼみ
        for sx in (-0.33, 0.33):
            d = math.hypot(p.x - sx, p.z - 0.10)
            if p.y > 0.35 and d < 0.22:
                p.y -= 0.065 * math.cos(d / 0.22 * math.pi * 0.5)
        # 眉骨ライン
        if p.y > 0.4 and 0.16 < p.z < 0.32 and abs(p.x) < 0.55:
            p.y += 0.045
        return p

    v_head = add_sphere(bm, (0.0, 0.012, 1.615), (0.090, 0.105, 0.118), 32, 22, mat_index=5, deform_fn=head_sculpt)
    # 側頭部〜襟足〜前髪の自然な黒髪シルエット
    v_hair = add_sphere(bm, (0.0, -0.016, 1.622), (0.094, 0.103, 0.106), 20, 14, mat_index=10)
    v_bangs = add_sphere(bm, (0.0, 0.056, 1.678), (0.078, 0.052, 0.036), 16, 8, mat_index=10)
    v_beanie = add_sphere(bm, (0.0, -0.004, 1.662), (0.100, 0.111, 0.094), 24, 14, mat_index=3)
    v_cuff = add_capsule(bm, (0.0, -0.002, 1.635), (0.0, -0.002, 1.682), 0.104, 0.104, segs=24, rings=3, mat_index=3)
    v_pom = add_sphere(bm, (0.0, -0.025, 1.762), (0.032, 0.032, 0.032), 12, 8, mat_index=2)
    tag_region(v_head + v_hair + v_bangs + v_beanie + v_cuff + v_pom, region, "head")

    # 3. 腕・指分け防寒グローブ・タクティカル懐中電灯（+X が右）
    for side, sx in (("R", 1.0), ("L", -1.0)):
        sh = (sx * 0.228, 0.0, 1.38)
        el = (sx * 0.246, -0.01, 1.11)
        wr = (sx * 0.240, 0.04, 0.85)
        v_ua = add_capsule(bm, sh, el, 0.073, 0.063, segs=16, rings=7, mat_index=0)
        v_fa = add_capsule(bm, el, wr, 0.062, 0.049, segs=16, rings=7, mat_index=0)
        v_cuff_slv = add_capsule(bm, (sx * 0.240, 0.035, 0.87), (sx * 0.240, 0.043, 0.835), 0.053, 0.052, segs=12, rings=2, mat_index=12)
        v_gl = add_sphere(bm, (sx * 0.240, 0.05, 0.805), (0.036, 0.046, 0.052), 14, 8, mat_index=8)
        v_thb = add_capsule(bm, (sx * 0.212, 0.05, 0.82), (sx * 0.205, 0.088, 0.79), 0.014, 0.012, segs=8, rings=2, mat_index=8)
        tag_region(v_ua, region, f"uarm_{side}")
        tag_region(v_fa + v_cuff_slv, region, f"farm_{side}")
        tag_region(v_gl + v_thb, region, f"hand_{side}")
        if side == "R":
            v_torch = add_capsule(bm, (sx * 0.240, -0.045, 0.80), (sx * 0.240, 0.18, 0.80), 0.020, 0.028, segs=14, rings=4, mat_index=9)
            tag_region(v_torch, region, "hand_R")

    # 4. 立体防寒パンツ・雪道用ラグソールウィンターブーツ
    for side, sx in (("R", 1.0), ("L", -1.0)):
        hip = (sx * 0.105, 0.0, 0.83)
        knee = (sx * 0.105, 0.01, 0.44)
        ankle = (sx * 0.105, -0.01, 0.095)
        v_th = add_capsule(bm, hip, knee, 0.095, 0.072, segs=16, rings=7, mat_index=6)
        v_sh = add_capsule(bm, knee, ankle, 0.070, 0.055, segs=16, rings=7, mat_index=6)
        v_boot_cuff = add_capsule(bm, (sx * 0.105, 0.0, 0.07), (sx * 0.105, 0.0, 0.158), 0.062, 0.060, segs=14, rings=3, mat_index=7)
        v_boot = add_sphere(bm, (sx * 0.105, 0.045, 0.054), (0.058, 0.140, 0.050), 16, 10, mat_index=7)
        v_sole = add_capsule(bm, (sx * 0.105, -0.065, 0.015), (sx * 0.105, 0.165, 0.015), 0.054, 0.048, segs=12, rings=3, mat_index=12)
        tag_region(v_th, region, f"thigh_{side}")
        tag_region(v_sh + v_boot_cuff, region, f"shin_{side}")
        tag_region(v_boot + v_sole, region, f"foot_{side}")

    assign_uv_planar(bm)
    bm.normal_update()

    mesh = bpy.data.meshes.new("PlayerMesh")
    bm.to_mesh(mesh)
    mesh.update()
    bm.verts.ensure_lookup_table()
    vert_regions = [region.get(v, "torso") for v in bm.verts]
    bm.free()

    obj = bpy.data.objects.new("Player", mesh)
    for m in mats:
        obj.data.materials.append(m)
    bpy.context.collection.objects.link(obj)
    return obj, vert_regions


def build_armature_and_bind(mesh_obj, vert_regions):
    arm_data = bpy.data.armatures.new("PlayerArmature")
    arm_obj = bpy.data.objects.new("PlayerRig", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    eb = arm_data.edit_bones

    def add_bone(name, head, tail, parent=None, connect=False):
        b = eb.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        if parent:
            b.parent = parent
            b.use_connect = connect
        return b

    pelvis = add_bone("Pelvis", (0, 0, 0.83), (0, 0, 1.01))
    spine = add_bone("Spine", (0, 0, 1.01), (0, 0, 1.23), pelvis, True)
    chest = add_bone("Chest", (0, 0, 1.23), (0, 0, 1.43), spine, True)
    neck = add_bone("Neck", (0, 0, 1.43), (0, 0, 1.53), chest, True)
    add_bone("Head", (0, 0, 1.53), (0, 0, 1.76), neck, True)

    for side, sx in (("R", 1.0), ("L", -1.0)):
        ua = add_bone(f"UpperArm.{side}", (sx * 0.225, 0, 1.38), (sx * 0.245, -0.01, 1.11), chest, False)
        fa = add_bone(f"Forearm.{side}", (sx * 0.245, -0.01, 1.11), (sx * 0.240, 0.04, 0.85), ua, True)
        add_bone(f"Hand.{side}", (sx * 0.240, 0.04, 0.85), (sx * 0.240, 0.05, 0.75), fa, True)

        th = add_bone(f"Thigh.{side}", (sx * 0.105, 0, 0.83), (sx * 0.105, 0.01, 0.44), pelvis, False)
        sh = add_bone(f"Shin.{side}", (sx * 0.105, 0.01, 0.44), (sx * 0.105, -0.01, 0.095), th, True)
        add_bone(f"Foot.{side}", (sx * 0.105, -0.01, 0.095), (sx * 0.105, 0.14, 0.03), sh, True)

    bpy.ops.object.mode_set(mode="OBJECT")

    mesh_obj.parent = arm_obj
    mod = mesh_obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = arm_obj

    bone_names = [b.name for b in arm_data.bones]
    vgroups = {bn: mesh_obj.vertex_groups.new(name=bn) for bn in bone_names}

    for vi, v in enumerate(mesh_obj.data.vertices):
        reg = vert_regions[vi]
        z = v.co.z
        weights = {}
        if reg == "head":
            weights["Head"] = 1.0
        elif reg == "neck":
            weights["Neck"] = 0.65
            weights["Chest"] = 0.35
        elif reg == "chest":
            weights["Chest"] = 1.0
        elif reg == "torso":
            if z < 1.02:
                t = max(0.0, min(1.0, (z - 0.78) / 0.24))
                weights["Pelvis"] = 1.0 - t
                weights["Spine"] = t
            elif z < 1.25:
                t = (z - 1.02) / 0.23
                weights["Spine"] = 1.0 - t
                weights["Chest"] = t
            else:
                weights["Chest"] = 1.0
        elif reg.startswith("uarm_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (1.38 - z) / 0.27))
            if t < 0.22:
                b = (0.22 - t) / 0.22 * 0.35
                weights["Chest"] = b
                weights[f"UpperArm.{s}"] = 1.0 - b
            elif t > 0.8:
                b = (t - 0.8) / 0.2 * 0.4
                weights[f"UpperArm.{s}"] = 1.0 - b
                weights[f"Forearm.{s}"] = b
            else:
                weights[f"UpperArm.{s}"] = 1.0
        elif reg.startswith("farm_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (1.11 - z) / 0.26))
            if t < 0.2:
                b = (0.2 - t) / 0.2 * 0.4
                weights[f"UpperArm.{s}"] = b
                weights[f"Forearm.{s}"] = 1.0 - b
            elif t > 0.8:
                b = (t - 0.8) / 0.2 * 0.45
                weights[f"Forearm.{s}"] = 1.0 - b
                weights[f"Hand.{s}"] = b
            else:
                weights[f"Forearm.{s}"] = 1.0
        elif reg.startswith("hand_"):
            s = reg[-1]
            weights[f"Hand.{s}"] = 1.0
        elif reg.startswith("thigh_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (0.83 - z) / 0.39))
            if t < 0.2:
                b = (0.2 - t) / 0.2 * 0.35
                weights["Pelvis"] = b
                weights[f"Thigh.{s}"] = 1.0 - b
            elif t > 0.8:
                b = (t - 0.8) / 0.2 * 0.4
                weights[f"Thigh.{s}"] = 1.0 - b
                weights[f"Shin.{s}"] = b
            else:
                weights[f"Thigh.{s}"] = 1.0
        elif reg.startswith("shin_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (0.44 - z) / 0.345))
            if t < 0.2:
                b = (0.2 - t) / 0.2 * 0.4
                weights[f"Thigh.{s}"] = b
                weights[f"Shin.{s}"] = 1.0 - b
            elif t > 0.82:
                b = (t - 0.82) / 0.18 * 0.45
                weights[f"Shin.{s}"] = 1.0 - b
                weights[f"Foot.{s}"] = b
            else:
                weights[f"Shin.{s}"] = 1.0
        elif reg.startswith("foot_"):
            s = reg[-1]
            weights[f"Foot.{s}"] = 1.0

        total = sum(weights.values()) or 1.0
        for bname, w in weights.items():
            if w > 0.001:
                vgroups[bname].add([vi], w / total, "REPLACE")

    return arm_obj


def create_animations(arm_obj):
    arm_obj.animation_data_create()
    pb = arm_obj.pose.bones

    def reset_pose():
        for b in pb:
            b.rotation_mode = "XYZ"
            b.rotation_euler = (0.0, 0.0, 0.0)
            b.location = (0.0, 0.0, 0.0)

    def key_all(frame):
        for b in pb:
            b.keyframe_insert(data_path="rotation_euler", frame=frame)
            if b.name == "Pelvis":
                b.keyframe_insert(data_path="location", frame=frame)

    def push_nla(name, frame_end, pose_fn):
        act = bpy.data.actions.new(name=name)
        arm_obj.animation_data.action = act
        bpy.context.scene.frame_start = 1
        bpy.context.scene.frame_end = frame_end
        for f in range(1, frame_end + 1):
            t = (f - 1) / max(1, frame_end - 1)
            reset_pose()
            pose_fn(t)
            key_all(f)
        track = arm_obj.animation_data.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, 1, act)
        strip.action_frame_start = 1
        strip.action_frame_end = frame_end
        arm_obj.animation_data.action = None

    def anim_idle(t):
        ang = t * math.tau
        breath = math.sin(ang) * 0.025
        pb["Chest"].rotation_euler = (-breath, 0.0, 0.0)
        pb["Head"].rotation_euler = (0.0, math.sin(ang * 0.5) * 0.04, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.52, 0.0, -0.06)
        pb["Forearm.R"].rotation_euler = (-0.58, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (0.04, 0.0, 0.07)
        pb["Forearm.L"].rotation_euler = (-0.12, 0.0, 0.0)

    def anim_walk(t):
        ang = t * math.tau
        s = math.sin(ang)
        c = math.cos(ang)
        pb["Pelvis"].location = (0.0, 0.0, abs(c) * 0.028)
        pb["Spine"].rotation_euler = (-0.04, 0.0, s * 0.04)
        pb["Thigh.L"].rotation_euler = (-s * 0.46, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (max(0.0, -s) * 0.48, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (s * 0.46, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (max(0.0, s) * 0.48, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (s * 0.38, 0.0, 0.06)
        pb["Forearm.L"].rotation_euler = (-0.18, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.62 - s * 0.14, 0.0, -0.05)
        pb["Forearm.R"].rotation_euler = (-0.54, 0.0, 0.0)

    def anim_sprint(t):
        ang = t * math.tau
        s = math.sin(ang)
        c = math.cos(ang)
        pb["Pelvis"].location = (0.0, 0.0, -0.045 + abs(c) * 0.065)
        pb["Spine"].rotation_euler = (-0.18, 0.0, s * 0.07)
        pb["Head"].rotation_euler = (0.14, 0.0, 0.0)
        pb["Thigh.L"].rotation_euler = (-s * 0.82, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (max(0.0, -s) * 0.85 + 0.12, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (s * 0.82, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (max(0.0, s) * 0.85 + 0.12, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (s * 0.78, 0.0, 0.08)
        pb["Forearm.L"].rotation_euler = (-0.88, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.74 - s * 0.32, 0.0, -0.06)
        pb["Forearm.R"].rotation_euler = (-0.66, 0.0, 0.0)

    def anim_crouch(t):
        ang = t * math.tau
        s = math.sin(ang)
        pb["Pelvis"].location = (0.0, 0.0, -0.25)
        pb["Spine"].rotation_euler = (-0.22, 0.0, 0.0)
        pb["Head"].rotation_euler = (0.20, 0.0, 0.0)
        pb["Thigh.L"].rotation_euler = (-0.58 - s * 0.25, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (0.92, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (-0.58 + s * 0.25, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (0.92, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.55, 0.0, -0.06)
        pb["Forearm.R"].rotation_euler = (-0.55, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (0.12 + s * 0.2, 0.0, 0.06)

    push_nla("Idle", 48, anim_idle)
    push_nla("Walk", 28, anim_walk)
    push_nla("Sprint", 16, anim_sprint)
    push_nla("Crouch", 32, anim_crouch)


def export_glb(filepath):
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
    kwargs = {
        "filepath": filepath,
        "export_format": "GLB",
        "export_yup": True,
        "export_animations": True,
        "export_skins": True,
        "export_materials": "EXPORT",
    }
    if "export_animation_mode" in props:
        kwargs["export_animation_mode"] = "NLA_TRACKS"
    bpy.ops.export_scene.gltf(**kwargs)
    print(f"Exported {filepath}")


def main():
    clear_scene()
    mats = build_materials()
    mesh_obj, vert_regions = build_player_mesh_and_weights(mats)
    arm_obj = build_armature_and_bind(mesh_obj, vert_regions)
    create_animations(arm_obj)
    export_glb(OUT_PATH)


if __name__ == "__main__":
    main()
