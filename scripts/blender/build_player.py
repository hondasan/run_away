"""
Blender headless script to generate a winter Sapporo Player character for TPS mode.
Output: /Users/honda/town_hor/public/models/player.glb
Coordinate convention:
  Blender +Y faces Three.js -Z (PlayerController forward = (-sin(yaw), -cos(yaw))).
  Blender +Z is up; total height ~1.76m, boots at Z=0.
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


def generate_nylon_textures():
    S = 256
    yy, xx = np.mgrid[0:S, 0:S]
    # Horizontal down parka baffle ridges + fine ripstop grid
    baffle = np.abs(np.sin(yy / S * math.pi * 8.0))
    rip = ((xx % 6 == 0) | (yy % 6 == 0)).astype(np.float32) * 0.03
    rng = np.random.default_rng(12)
    grain = rng.normal(0.0, 0.015, (S, S))

    shade = 0.72 + baffle * 0.25 + rip + grain
    r = np.clip(0.11 * shade, 0.05, 0.25)
    g = np.clip(0.20 * shade, 0.09, 0.42)
    b = np.clip(0.34 * shade, 0.16, 0.68)
    a = np.ones_like(r)
    albedo = np.stack([r, g, b, a], axis=-1)

    rough_v = np.clip(0.54 - baffle * 0.14 + rip * 2.0, 0.32, 0.78)
    rough = np.stack([rough_v, rough_v, rough_v, a], axis=-1)
    return (
        make_packed_image("ParkaAlbedo", albedo, "sRGB"),
        make_packed_image("ParkaRough", rough, "Non-Color"),
    )


def generate_knit_textures():
    S = 128
    yy, xx = np.mgrid[0:S, 0:S]
    rib = 0.82 + 0.18 * np.sin(xx / S * math.tau * 18.0) * np.cos(yy / S * math.tau * 8.0)
    a = np.ones_like(rib)
    albedo = np.stack([0.82 * rib, 0.86 * rib, 0.92 * rib, a], axis=-1)
    return make_packed_image("KnitAlbedo", albedo, "sRGB")


def build_materials():
    parka_alb, parka_rgh = generate_nylon_textures()
    knit_alb = generate_knit_textures()

    def make_mat(name, alb=None, rgh=None, color=(0.5, 0.5, 0.5), roughness=0.6, metallic=0.0, emission=None, em_str=0.0):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        set_input(bsdf, ["Metallic"], metallic)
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
    stripe_mat = make_mat("Reflective", color=(0.82, 0.88, 0.96), roughness=0.25, emission=(0.18, 0.25, 0.34), em_str=0.6)
    scarf_mat = make_mat("Scarf", alb=knit_alb, roughness=0.92)
    hat_mat = make_mat("Beanie", color=(0.58, 0.14, 0.18), roughness=0.88)
    fur_mat = make_mat("HoodFur", color=(0.74, 0.68, 0.62), roughness=0.95)
    skin_mat = make_mat("Skin", color=(0.82, 0.64, 0.52), roughness=0.62)
    pants_mat = make_mat("Pants", color=(0.11, 0.14, 0.19), roughness=0.78)
    boot_mat = make_mat("Boots", color=(0.18, 0.12, 0.09), roughness=0.68)
    glove_mat = make_mat("Gloves", color=(0.08, 0.10, 0.13), roughness=0.82)
    torch_mat = make_mat("Torch", color=(0.14, 0.16, 0.20), roughness=0.35, metallic=0.8)

    return [parka_mat, stripe_mat, scarf_mat, hat_mat, fur_mat, skin_mat, pants_mat, boot_mat, glove_mat, torch_mat]


def add_sphere(bm, center, radii, u_segs=20, v_segs=14, mat_index=0):
    ret = bmesh.ops.create_uvsphere(bm, u_segments=u_segs, v_segments=v_segs, radius=1.0)
    verts = ret["verts"]
    for v in verts:
        v.co = Vector((center[0] + v.co.x * radii[0], center[1] + v.co.y * radii[1], center[2] + v.co.z * radii[2]))
        for f in v.link_faces:
            f.material_index = mat_index
            f.smooth = True
    return verts


def add_capsule(bm, p0, p1, r0, r1, segs=14, rings=7, mat_index=0, flare_fn=None):
    v0 = Vector(p0)
    v1 = Vector(p1)
    axis = v1 - v0
    length = axis.length
    if length < 1e-5:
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
            rad *= 0.85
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

    cap0 = bm.verts.new(v0 - z_dir * (r0 * 0.4))
    cap1 = bm.verts.new(v1 + z_dir * (r1 * 0.4))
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
        for loop in f.loops:
            co = loop.vert.co
            ang = math.atan2(co.y, co.x) / math.tau + 0.5
            loop[uv_layer].uv = (ang * 2.0, co.z * 0.9)


def build_player_mesh_and_weights(mats):
    bm = bmesh.new()
    region = {}

    # 1. Quilted Down Parka Torso (facing +Y)
    def parka_baffle(pos: Vector, t: float, ang: float) -> Vector:
        pos.y *= 0.72
        puff = 0.016 * abs(math.sin(t * math.pi * 5.0))
        pos.x += math.cos(ang) * puff
        pos.y += math.sin(ang) * puff
        return pos

    v_torso = add_capsule(bm, (0, 0, 0.86), (0, 0, 1.44), 0.21, 0.23, segs=20, rings=12, mat_index=0, flare_fn=parka_baffle)
    tag_region(v_torso, region, "torso")

    # Reflective safety band on chest & back
    v_band = add_capsule(bm, (0, 0, 1.24), (0, 0, 1.29), 0.235, 0.235, segs=18, rings=2, mat_index=1, flare_fn=lambda p, t, a: Vector((p.x, p.y * 0.72, p.z)))
    tag_region(v_band, region, "chest")

    # Hood dropped behind collar + fur rim (resting on -Y back)
    v_hood = add_sphere(bm, (0.0, -0.14, 1.45), (0.16, 0.14, 0.12), 16, 12, mat_index=0)
    v_fur = add_sphere(bm, (0.0, -0.18, 1.48), (0.16, 0.09, 0.07), 16, 10, mat_index=4)
    tag_region(v_hood + v_fur, region, "chest")

    # Knit Scarf around neck & tail down -Y/front
    v_scarf_ring = add_capsule(bm, (0, 0, 1.44), (0, 0, 1.52), 0.135, 0.135, segs=16, rings=3, mat_index=2)
    v_scarf_tail = add_capsule(bm, (0.07, -0.17, 1.46), (0.09, -0.22, 1.20), 0.045, 0.042, segs=10, rings=5, mat_index=2)
    tag_region(v_scarf_ring, region, "neck")
    tag_region(v_scarf_tail, region, "chest")

    # 2. Head & Knit Beanie with Pom
    v_head = add_sphere(bm, (0.0, 0.01, 1.62), (0.118, 0.128, 0.138), 22, 16, mat_index=5)
    v_beanie = add_sphere(bm, (0.0, 0.0, 1.65), (0.126, 0.132, 0.125), 20, 14, mat_index=3)
    v_cuff = add_capsule(bm, (0.0, 0.0, 1.63), (0.0, 0.0, 1.69), 0.132, 0.132, segs=20, rings=2, mat_index=3)
    v_pom = add_sphere(bm, (0.0, -0.02, 1.79), (0.045, 0.045, 0.045), 12, 8, mat_index=2)
    tag_region(v_head + v_beanie + v_cuff + v_pom, region, "head")

    # 3. Arms, Gloves & Flashlight in Right Hand (+X = Right when facing +Y)
    for side, sx in (("R", 1.0), ("L", -1.0)):
        sh = (sx * 0.26, 0.0, 1.38)
        el = (sx * 0.28, 0.01, 1.12)
        wr = (sx * 0.27, 0.05, 0.86)
        v_ua = add_capsule(bm, sh, el, 0.088, 0.075, segs=12, rings=6, mat_index=0)
        v_fa = add_capsule(bm, el, wr, 0.074, 0.062, segs=12, rings=6, mat_index=0)
        v_gl = add_sphere(bm, (sx * 0.27, 0.06, 0.81), (0.052, 0.058, 0.065), 12, 8, mat_index=8)
        tag_region(v_ua, region, f"uarm_{side}")
        tag_region(v_fa, region, f"farm_{side}")
        tag_region(v_gl, region, f"hand_{side}")
        if side == "R":
            v_torch = add_capsule(bm, (sx * 0.27, -0.04, 0.81), (sx * 0.27, 0.18, 0.81), 0.024, 0.032, segs=12, rings=3, mat_index=9)
            tag_region(v_torch, region, "hand_R")

    # 4. Insulated Winter Pants & Snow Boots
    for side, sx in (("R", 1.0), ("L", -1.0)):
        hip = (sx * 0.115, 0.0, 0.84)
        knee = (sx * 0.115, 0.01, 0.44)
        ankle = (sx * 0.115, -0.01, 0.10)
        v_th = add_capsule(bm, hip, knee, 0.102, 0.084, segs=14, rings=6, mat_index=6)
        v_sh = add_capsule(bm, knee, ankle, 0.082, 0.068, segs=14, rings=6, mat_index=6)
        # Winter boot toe pointing +Y
        v_boot = add_sphere(bm, (sx * 0.115, 0.045, 0.06), (0.068, 0.145, 0.062), 14, 10, mat_index=7)
        tag_region(v_th, region, f"thigh_{side}")
        tag_region(v_sh, region, f"shin_{side}")
        tag_region(v_boot, region, f"foot_{side}")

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

    pelvis = add_bone("Pelvis", (0, 0, 0.84), (0, 0, 1.02))
    spine = add_bone("Spine", (0, 0, 1.02), (0, 0, 1.24), pelvis, True)
    chest = add_bone("Chest", (0, 0, 1.24), (0, 0, 1.44), spine, True)
    neck = add_bone("Neck", (0, 0, 1.44), (0, 0, 1.54), chest, True)
    add_bone("Head", (0, 0, 1.54), (0, 0, 1.78), neck, True)

    for side, sx in (("R", 1.0), ("L", -1.0)):
        ua = add_bone(f"UpperArm.{side}", (sx * 0.26, 0, 1.38), (sx * 0.28, 0.01, 1.12), chest, False)
        fa = add_bone(f"Forearm.{side}", (sx * 0.28, 0.01, 1.12), (sx * 0.27, 0.05, 0.86), ua, True)
        add_bone(f"Hand.{side}", (sx * 0.27, 0.05, 0.86), (sx * 0.27, 0.06, 0.76), fa, True)

        th = add_bone(f"Thigh.{side}", (sx * 0.115, 0, 0.84), (sx * 0.115, 0.01, 0.44), pelvis, False)
        sh = add_bone(f"Shin.{side}", (sx * 0.115, 0.01, 0.44), (sx * 0.115, -0.01, 0.10), th, True)
        add_bone(f"Foot.{side}", (sx * 0.115, -0.01, 0.10), (sx * 0.115, 0.14, 0.03), sh, True)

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
            if z < 1.04:
                t = max(0.0, min(1.0, (z - 0.86) / 0.18))
                weights["Pelvis"] = 1.0 - t
                weights["Spine"] = t
            elif z < 1.26:
                t = (z - 1.04) / 0.22
                weights["Spine"] = 1.0 - t
                weights["Chest"] = t
            else:
                weights["Chest"] = 1.0
        elif reg.startswith("uarm_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (1.38 - z) / 0.26))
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
            t = max(0.0, min(1.0, (1.12 - z) / 0.26))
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
            t = max(0.0, min(1.0, (0.84 - z) / 0.40))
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
            t = max(0.0, min(1.0, (0.44 - z) / 0.34))
            if t < 0.2:
                b = (0.2 - t) / 0.2 * 0.4
                weights[f"Thigh.{s}"] = b
                weights[f"Shin.{s}"] = 1.0 - b
            elif t > 0.8:
                b = (t - 0.8) / 0.2 * 0.45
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

    # Forward is +Y, so raising leg/arm forward around X is NEGATIVE X rotation
    def anim_idle(t):
        ang = t * math.tau
        breath = math.sin(ang) * 0.025
        pb["Chest"].rotation_euler = (-breath, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.55, 0.0, -0.08)
        pb["Forearm.R"].rotation_euler = (-0.55, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (0.05, 0.0, 0.08)

    def anim_walk(t):
        ang = t * math.tau
        s = math.sin(ang)
        c = math.cos(ang)
        pb["Pelvis"].location = (0.0, 0.0, abs(c) * 0.03)
        pb["Spine"].rotation_euler = (-0.04, 0.0, s * 0.03)
        pb["Thigh.L"].rotation_euler = (-s * 0.48, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (max(0.0, -s) * 0.45, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (s * 0.48, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (max(0.0, s) * 0.45, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (s * 0.42, 0.0, 0.08)
        pb["UpperArm.R"].rotation_euler = (-0.65 - s * 0.16, 0.0, -0.06)
        pb["Forearm.R"].rotation_euler = (-0.52, 0.0, 0.0)

    def anim_sprint(t):
        ang = t * math.tau
        s = math.sin(ang)
        c = math.cos(ang)
        pb["Pelvis"].location = (0.0, 0.0, -0.05 + abs(c) * 0.06)
        pb["Spine"].rotation_euler = (-0.18, 0.0, s * 0.06)
        pb["Head"].rotation_euler = (0.14, 0.0, 0.0)
        pb["Thigh.L"].rotation_euler = (-s * 0.85, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (max(0.0, -s) * 0.85 + 0.12, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (s * 0.85, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (max(0.0, s) * 0.85 + 0.12, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (s * 0.78, 0.0, 0.10)
        pb["Forearm.L"].rotation_euler = (-0.85, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.75 - s * 0.35, 0.0, -0.08)
        pb["Forearm.R"].rotation_euler = (-0.65, 0.0, 0.0)

    def anim_crouch(t):
        ang = t * math.tau
        s = math.sin(ang)
        pb["Pelvis"].location = (0.0, 0.0, -0.26)
        pb["Spine"].rotation_euler = (-0.22, 0.0, 0.0)
        pb["Head"].rotation_euler = (0.20, 0.0, 0.0)
        pb["Thigh.L"].rotation_euler = (-0.58 - s * 0.25, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (0.92, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (-0.58 + s * 0.25, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (0.92, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.55, 0.0, -0.08)
        pb["Forearm.R"].rotation_euler = (-0.55, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (0.12 + s * 0.2, 0.0, 0.08)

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
