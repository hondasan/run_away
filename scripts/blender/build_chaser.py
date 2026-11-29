"""
Blender headless script to generate a high-detail rigged & animated Ao Oni–homage Chaser.
Output: /Users/honda/town_hor/public/models/chaser.glb
Coordinate convention:
  Blender -Y faces Three.js +Z (ChaserMesh rotation.y = atan2(dx, dz)).
  Blender +Z is up; total height ~2.80m, feet at Z=0.
  Character Right = -X, Left = +X.
Animations exported: Walk, Chase, Alert, Stun
"""

import os
import math
import numpy as np
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler


OUT_PATH = "/Users/honda/town_hor/public/models/chaser.glb"
SKIN_TEX_PATH = "/Users/honda/town_hor/public/textures/chaser-skin-horror.jpg"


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
    # Blender expects flat float array bottom-to-top
    img.pixels.foreach_set(np.clip(rgba_array, 0.0, 1.0).astype(np.float32).ravel())
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def generate_chaser_skin_textures():
    S = 256
    yy, xx = np.mgrid[0:S, 0:S]
    u = xx / S * math.tau
    v = yy / S * math.tau

    # Layered organic blotch + pores + faint veins
    n1 = np.sin(u * 3.0 + np.cos(v * 2.0)) * np.cos(v * 4.0 + np.sin(u * 2.0))
    n2 = np.sin(u * 11.0 + v * 7.0) * 0.5 + np.cos(u * 17.0 - v * 13.0) * 0.5
    rng = np.random.default_rng(42)
    pores = rng.normal(0.0, 0.08, (S, S))

    blotch = 0.5 + 0.25 * n1 + 0.15 * n2 + pores
    # Bluish-violet pale corpse skin
    r = np.clip(0.32 + blotch * 0.13, 0.18, 0.54)
    g = np.clip(0.34 + blotch * 0.13, 0.20, 0.56)
    b = np.clip(0.62 + blotch * 0.16, 0.44, 0.85)
    a = np.ones_like(r)
    albedo = np.stack([r, g, b, a], axis=-1)

    # Roughness variation (clammy shiny brow/nose + matte creases)
    rough_val = np.clip(0.30 + 0.16 * n1 + pores * 0.4, 0.16, 0.58)
    rough = np.stack([rough_val, rough_val, rough_val, a], axis=-1)

    # Normal map from height field
    height = blotch * 0.6 + pores * 0.8
    gx = np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)
    gy = np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)
    strength = 2.2
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(nx)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    normal = np.stack([nx / norm * 0.5 + 0.5, ny / norm * 0.5 + 0.5, nz / norm * 0.5 + 0.5, a], axis=-1)

    if os.path.exists(SKIN_TEX_PATH):
        alb_img = bpy.data.images.load(SKIN_TEX_PATH)
        alb_img.colorspace_settings.name = "sRGB"
        alb_img.pack()
    else:
        alb_img = make_packed_image("ChaserSkinAlbedo", albedo, "sRGB")

    return (
        alb_img,
        make_packed_image("ChaserSkinRough", rough, "Non-Color"),
        make_packed_image("ChaserSkinNormal", normal, "Non-Color"),
    )


def generate_suit_textures():
    S = 128
    yy, xx = np.mgrid[0:S, 0:S]
    weave = ((xx + yy) % 2) * 0.03 + (((xx - yy) % 4) == 0) * 0.02
    rng = np.random.default_rng(7)
    noise = rng.normal(0.0, 0.015, (S, S))
    base = np.clip(0.072 + weave + noise, 0.035, 0.16)
    a = np.ones_like(base)
    albedo = np.stack([base * 0.85, base * 0.92, base * 1.42, a], axis=-1)
    rough_v = np.clip(0.54 + weave * 2.0 + noise, 0.42, 0.78)
    rough = np.stack([rough_v, rough_v, rough_v, a], axis=-1)
    return (
        make_packed_image("ChaserSuitAlbedo", albedo, "sRGB"),
        make_packed_image("ChaserSuitRough", rough, "Non-Color"),
    )


def build_materials():
    skin_alb, skin_rgh, skin_nrm = generate_chaser_skin_textures()
    suit_alb, suit_rgh = generate_suit_textures()

    def make_tex_mat(name, alb_img=None, rgh_img=None, nrm_img=None, color=(0.5, 0.5, 0.5), roughness=0.5, metallic=0.0):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        set_input(bsdf, ["Metallic"], metallic)
        if alb_img:
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = alb_img
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        else:
            set_input(bsdf, ["Base Color"], (*color, 1.0))
        if rgh_img:
            tex_r = nt.nodes.new("ShaderNodeTexImage")
            tex_r.image = rgh_img
            nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])
        else:
            set_input(bsdf, ["Roughness"], roughness)
        if nrm_img and "Normal" in bsdf.inputs:
            tex_n = nt.nodes.new("ShaderNodeTexImage")
            tex_n.image = nrm_img
            nrm_node = nt.nodes.new("ShaderNodeNormalMap")
            nrm_node.inputs["Strength"].default_value = 0.75
            nt.links.new(tex_n.outputs["Color"], nrm_node.inputs["Color"])
            nt.links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    skin_mat = make_tex_mat("Skin", skin_alb, skin_rgh, skin_nrm)
    suit_mat = make_tex_mat("Suit", suit_alb, suit_rgh)
    shirt_mat = make_tex_mat("Shirt", color=(0.76, 0.79, 0.84), roughness=0.65)
    tie_mat = make_tex_mat("Tie", color=(0.06, 0.07, 0.14), roughness=0.45)
    socket_mat = make_tex_mat("Socket", color=(0.025, 0.025, 0.055), roughness=0.88)
    sclera_mat = make_tex_mat("Sclera", color=(0.94, 0.87, 0.87), roughness=0.05)
    pupil_mat = make_tex_mat("Pupil", color=(0.01, 0.01, 0.02), roughness=0.03)
    teeth_mat = make_tex_mat("Teeth", color=(0.82, 0.79, 0.72), roughness=0.35)
    shoe_mat = make_tex_mat("Shoes", color=(0.05, 0.05, 0.07), roughness=0.22, metallic=0.1)

    return [skin_mat, suit_mat, shirt_mat, tie_mat, socket_mat, sclera_mat, pupil_mat, teeth_mat, shoe_mat]


def smooth_shade_uv_sphere(bm, center, radii, u_segs=28, v_segs=18, mat_index=0, deform_fn=None):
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


def add_capsule(bm, p0, p1, r0, r1, segs=12, rings=6, mat_index=0, flare_fn=None):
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
        # Soft taper at ends
        if ri == 0 or ri == rings:
            rad *= 0.86
        row = []
        for si in range(segs):
            ang = si / segs * math.tau
            dx = math.cos(ang) * rad
            dy = math.sin(ang) * rad
            pos = c + x_dir * dx + y_dir * dy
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

    cap0 = bm.verts.new(v0 - z_dir * (r0 * 0.45))
    cap1 = bm.verts.new(v1 + z_dir * (r1 * 0.45))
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
            # Simple spherical/cylindrical wrap for organic detail maps
            ang = math.atan2(co.y, co.x) / math.tau + 0.5
            loop[uv_layer].uv = (ang * 2.0, co.z * 0.65)


def build_chaser_mesh_and_weights(mats):
    bm = bmesh.new()
    region = {}

    # --- 1. OVERSIZED SCULPTED HEAD (Center around Z=2.36, facing -Y) ---
    def head_sculpt(p: Vector) -> Vector:
        # p is on unit sphere; -Y is face front
        # Jaw & elongated skull
        if p.z < 0:
            p.x *= 0.84 + 0.14 * (1.0 + p.z)
            p.z *= 1.12
        # Heavy brow ridge
        if p.y < -0.35 and 0.12 < p.z < 0.44 and abs(p.x) < 0.72:
            p.y -= 0.16 * math.cos(abs(p.x) * 2.0)
        # Deep sunken eye sockets
        for sx in (-0.36, 0.36):
            d_eye = math.hypot((p.x - sx) * 1.15, (p.z - 0.12) * 1.45)
            if p.y < -0.3 and d_eye < 0.34:
                depth = math.cos(d_eye / 0.34 * math.pi * 0.5)
                p.y += 0.24 * depth
        # Prominent cheekbones
        for sx in (-0.48, 0.48):
            d_chk = math.hypot(p.x - sx, p.z + 0.15)
            if p.y < -0.25 and d_chk < 0.32:
                p.y -= 0.11 * math.cos(d_chk / 0.32 * math.pi * 0.5)
        # Sharp uncanny nose bridge
        if p.y < -0.5 and abs(p.x) < 0.14 and -0.18 < p.z < 0.18:
            nose_profile = (0.14 - abs(p.x)) / 0.14
            p.y -= 0.16 * nose_profile * (1.0 - abs(p.z + 0.04) * 2.0)
        # Recessed wide grimace mouth slit
        if p.y < -0.45 and abs(p.x) < 0.44 and -0.58 < p.z < -0.30:
            mw = 1.0 - (abs(p.x) / 0.44) ** 2
            mz = 1.0 - abs(p.z + 0.44) / 0.14
            if mz > 0:
                p.y += 0.15 * mw * mz
        # Forehead wrinkles
        if p.y < -0.35 and 0.42 < p.z < 0.72:
            p.y -= 0.025 * math.sin(p.z * 42.0)
        return p

    v_head = smooth_shade_uv_sphere(bm, (0.0, -0.02, 2.38), (0.37, 0.35, 0.43), 46, 32, mat_index=0, deform_fn=head_sculpt)
    tag_region(v_head, region, "head")

    # Ears
    for sx in (-1, 1):
        v_ear = smooth_shade_uv_sphere(bm, (sx * 0.36, 0.03, 2.35), (0.05, 0.09, 0.13), 12, 10, mat_index=0)
        tag_region(v_ear, region, "head")

    # Dark Eye Sockets + Glossy Eyes + Pupils (facing -Y)
    for sx in (-1, 1):
        v_sock = smooth_shade_uv_sphere(bm, (sx * 0.135, -0.27, 2.43), (0.095, 0.05, 0.088), 16, 12, mat_index=4)
        v_eye = smooth_shade_uv_sphere(bm, (sx * 0.135, -0.30, 2.43), (0.072, 0.062, 0.072), 18, 14, mat_index=5)
        v_pup = smooth_shade_uv_sphere(bm, (sx * 0.135, -0.352, 2.43), (0.032, 0.02, 0.032), 14, 10, mat_index=6)
        tag_region(v_sock + v_eye + v_pup, region, "head")

    # Dark mouth cavity & teeth row
    v_mouth = smooth_shade_uv_sphere(bm, (0.0, -0.30, 2.19), (0.14, 0.04, 0.045), 16, 10, mat_index=4)
    tag_region(v_mouth, region, "head")
    for ti in range(-4, 5):
        v_t = smooth_shade_uv_sphere(bm, (ti * 0.028, -0.328, 2.198), (0.013, 0.012, 0.018), 8, 6, mat_index=7)
        tag_region(v_t, region, "head")

    # Thick Pale Neck
    v_neck = add_capsule(bm, (0.0, 0.0, 1.90), (0.0, -0.01, 2.10), 0.125, 0.115, segs=16, rings=4, mat_index=0)
    tag_region(v_neck, region, "neck")

    # --- 2. SUITED TORSO, SHIRT & TIE ---
    def torso_sculpt(pos: Vector, t: float, ang: float) -> Vector:
        # Subtle suit lapel flare & shoulder width
        pos.y *= 0.72
        if t > 0.65:
            pos.x *= 1.12
        pos.y += 0.012 * math.sin(t * 18.0 + ang * 2.0)
        return pos

    v_torso = add_capsule(bm, (0.0, 0.0, 1.12), (0.0, 0.0, 1.92), 0.23, 0.28, segs=22, rings=10, mat_index=1, flare_fn=torso_sculpt)
    tag_region(v_torso, region, "torso")

    # White shirt V + dark tie on -Y chest
    v_shirt = add_capsule(bm, (0.0, -0.175, 1.66), (0.0, -0.185, 1.92), 0.055, 0.11, segs=10, rings=4, mat_index=2)
    v_tie = add_capsule(bm, (0.0, -0.215, 1.46), (0.0, -0.20, 1.88), 0.028, 0.02, segs=8, rings=4, mat_index=3)
    tag_region(v_shirt + v_tie, region, "chest")

    # --- 3. LONG UNSETTLING ARMS & 5-FINGERED HANDS (Right=-X, Left=+X) ---
    for side, sx in (("R", -1.0), ("L", 1.0)):
        shoulder = (sx * 0.34, 0.0, 1.84)
        elbow = (sx * 0.39, 0.02, 1.42)
        wrist = (sx * 0.42, -0.04, 1.00)
        v_ua = add_capsule(bm, shoulder, elbow, 0.10, 0.082, segs=14, rings=6, mat_index=1)
        v_fa = add_capsule(bm, elbow, wrist, 0.080, 0.064, segs=14, rings=6, mat_index=1)
        v_palm = smooth_shade_uv_sphere(bm, (sx * 0.42, -0.05, 0.91), (0.055, 0.068, 0.088), 12, 10, mat_index=0)
        v_fingers = []
        for fi, off_y in enumerate((-0.042, -0.015, 0.014, 0.042)):
            knuckle = (sx * 0.425, -0.05 + off_y, 0.84)
            tip = (sx * 0.405, -0.065 + off_y, 0.72 - (fi % 2) * 0.015)
            v_fingers.extend(add_capsule(bm, knuckle, tip, 0.014, 0.009, segs=6, rings=3, mat_index=0))
        v_fingers.extend(add_capsule(bm, (sx * 0.39, -0.09, 0.90), (sx * 0.37, -0.12, 0.81), 0.016, 0.011, segs=6, rings=2, mat_index=0))
        tag_region(v_ua, region, f"uarm_{side}")
        tag_region(v_fa, region, f"farm_{side}")
        tag_region(v_palm + v_fingers, region, f"hand_{side}")

    # --- 4. TROUSER LEGS & LEATHER SHOES ---
    for side, sx in (("R", -1.0), ("L", 1.0)):
        hip = (sx * 0.145, 0.0, 1.08)
        knee = (sx * 0.155, -0.01, 0.56)
        ankle = (sx * 0.155, 0.02, 0.09)
        v_th = add_capsule(bm, hip, knee, 0.125, 0.098, segs=14, rings=6, mat_index=1)
        v_sh = add_capsule(bm, knee, ankle, 0.094, 0.072, segs=14, rings=6, mat_index=1)
        # Shoe pointing toward -Y (Three.js +Z)
        v_shoe = smooth_shade_uv_sphere(bm, (sx * 0.155, -0.06, 0.055), (0.082, 0.175, 0.062), 14, 10, mat_index=8)
        tag_region(v_th, region, f"thigh_{side}")
        tag_region(v_sh, region, f"shin_{side}")
        tag_region(v_shoe, region, f"foot_{side}")

    assign_uv_planar(bm)
    bm.normal_update()

    mesh = bpy.data.meshes.new("ChaserMesh")
    bm.to_mesh(mesh)
    mesh.update()
    # Map region tags by vertex index before freeing bmesh
    bm.verts.ensure_lookup_table()
    vert_regions = [region.get(v, "torso") for v in bm.verts]
    bm.free()

    obj = bpy.data.objects.new("Chaser", mesh)
    for m in mats:
        obj.data.materials.append(m)
    bpy.context.collection.objects.link(obj)
    return obj, vert_regions


def build_armature_and_bind(mesh_obj, vert_regions):
    arm_data = bpy.data.armatures.new("ChaserArmature")
    arm_obj = bpy.data.objects.new("ChaserRig", arm_data)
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

    pelvis = add_bone("Pelvis", (0, 0, 1.08), (0, 0, 1.28))
    spine = add_bone("Spine", (0, 0, 1.28), (0, 0, 1.60), pelvis, True)
    chest = add_bone("Chest", (0, 0, 1.60), (0, 0, 1.92), spine, True)
    neck = add_bone("Neck", (0, 0, 1.92), (0, 0, 2.08), chest, True)
    add_bone("Head", (0, 0, 2.08), (0, 0, 2.68), neck, True)

    for side, sx in (("R", -1.0), ("L", 1.0)):
        ua = add_bone(f"UpperArm.{side}", (sx * 0.34, 0, 1.84), (sx * 0.39, 0.02, 1.42), chest, False)
        fa = add_bone(f"Forearm.{side}", (sx * 0.39, 0.02, 1.42), (sx * 0.42, -0.04, 1.00), ua, True)
        add_bone(f"Hand.{side}", (sx * 0.42, -0.04, 1.00), (sx * 0.42, -0.05, 0.78), fa, True)

        th = add_bone(f"Thigh.{side}", (sx * 0.145, 0, 1.08), (sx * 0.155, -0.01, 0.56), pelvis, False)
        sh = add_bone(f"Shin.{side}", (sx * 0.155, -0.01, 0.56), (sx * 0.155, 0.02, 0.09), th, True)
        add_bone(f"Foot.{side}", (sx * 0.155, 0.02, 0.09), (sx * 0.155, -0.18, 0.03), sh, True)

    bpy.ops.object.mode_set(mode="OBJECT")

    # Parent mesh to armature and create deterministic smooth vertex groups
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
            t = max(0.0, min(1.0, (z - 1.92) / 0.16))
            weights["Head"] = t * 0.65
            weights["Neck"] = 1.0 - t * 0.4
            weights["Chest"] = (1.0 - t) * 0.35
        elif reg == "chest":
            weights["Chest"] = 1.0
        elif reg == "torso":
            if z < 1.32:
                t = max(0.0, min(1.0, (z - 1.12) / 0.20))
                weights["Pelvis"] = 1.0 - t
                weights["Spine"] = t
            elif z < 1.62:
                t = (z - 1.32) / 0.30
                weights["Spine"] = 1.0 - t
                weights["Chest"] = t
            else:
                weights["Chest"] = 1.0
        elif reg.startswith("uarm_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (1.84 - z) / 0.42))
            if t < 0.25:
                weights["Chest"] = (0.25 - t) * 1.4
                weights[f"UpperArm.{s}"] = 1.0 - weights["Chest"]
            elif t > 0.78:
                b = (t - 0.78) / 0.22 * 0.45
                weights[f"UpperArm.{s}"] = 1.0 - b
                weights[f"Forearm.{s}"] = b
            else:
                weights[f"UpperArm.{s}"] = 1.0
        elif reg.startswith("farm_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (1.42 - z) / 0.42))
            if t < 0.2:
                b = (0.2 - t) / 0.2 * 0.4
                weights[f"UpperArm.{s}"] = b
                weights[f"Forearm.{s}"] = 1.0 - b
            elif t > 0.82:
                b = (t - 0.82) / 0.18 * 0.5
                weights[f"Forearm.{s}"] = 1.0 - b
                weights[f"Hand.{s}"] = b
            else:
                weights[f"Forearm.{s}"] = 1.0
        elif reg.startswith("hand_"):
            s = reg[-1]
            weights[f"Hand.{s}"] = 1.0
        elif reg.startswith("thigh_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (1.08 - z) / 0.52))
            if t < 0.2:
                b = (0.2 - t) / 0.2 * 0.35
                weights["Pelvis"] = b
                weights[f"Thigh.{s}"] = 1.0 - b
            elif t > 0.8:
                b = (t - 0.8) / 0.2 * 0.45
                weights[f"Thigh.{s}"] = 1.0 - b
                weights[f"Shin.{s}"] = b
            else:
                weights[f"Thigh.{s}"] = 1.0
        elif reg.startswith("shin_"):
            s = reg[-1]
            t = max(0.0, min(1.0, (0.56 - z) / 0.47))
            if t < 0.18:
                b = (0.18 - t) / 0.18 * 0.4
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

    # 1. Walk: Heavy eerie stride (32 frames)
    def anim_walk(t):
        ang = t * math.tau
        s = math.sin(ang)
        c = math.cos(ang)
        pb["Pelvis"].location = (0.0, 0.0, abs(c) * 0.04)
        pb["Spine"].rotation_euler = (0.06, 0.0, s * 0.04)
        pb["Head"].rotation_euler = (-0.04, 0.10 * math.sin(ang * 0.5), 0.0)
        # Note: forward is -Y, so forward leg swing rotates -X around local/world X
        pb["Thigh.L"].rotation_euler = (s * 0.48, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (max(0.0, -s) * 0.52, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (-s * 0.48, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (max(0.0, s) * 0.52, 0.0, 0.0)
        pb["UpperArm.L"].rotation_euler = (-s * 0.38, 0.0, 0.06)
        pb["UpperArm.R"].rotation_euler = (s * 0.38, 0.0, -0.06)
        pb["Forearm.L"].rotation_euler = (-0.18, 0.0, 0.0)
        pb["Forearm.R"].rotation_euler = (-0.18, 0.0, 0.0)

    # 2. Chase: Relentless reaching sprint (18 frames)
    def anim_chase(t):
        ang = t * math.tau
        s = math.sin(ang)
        c = math.cos(ang)
        pb["Pelvis"].location = (0.0, 0.0, -0.06 + abs(c) * 0.08)
        pb["Spine"].rotation_euler = (0.22, 0.0, s * 0.07)
        pb["Chest"].rotation_euler = (0.14, 0.0, 0.0)
        pb["Head"].rotation_euler = (-0.24, s * 0.06, 0.08 * c)
        pb["Thigh.L"].rotation_euler = (s * 0.85, 0.0, 0.0)
        pb["Shin.L"].rotation_euler = (max(0.0, -s) * 0.85 + 0.15, 0.0, 0.0)
        pb["Thigh.R"].rotation_euler = (-s * 0.85, 0.0, 0.0)
        pb["Shin.R"].rotation_euler = (max(0.0, s) * 0.85 + 0.15, 0.0, 0.0)
        # Arms lunging forward (-X rotation in local frame lifts toward -Y front)
        pb["UpperArm.L"].rotation_euler = (-0.75 - s * 0.55, 0.0, 0.12)
        pb["Forearm.L"].rotation_euler = (-0.45, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.75 + s * 0.55, 0.0, -0.12)
        pb["Forearm.R"].rotation_euler = (-0.45, 0.0, 0.0)

    # 3. Alert: Menacing discovery roar (24 frames)
    def anim_alert(t):
        ang = t * math.tau
        pulse = math.sin(ang) * 0.08
        pb["Spine"].rotation_euler = (-0.12, 0.0, 0.0)
        pb["Head"].rotation_euler = (-0.28 + pulse, 0.0, math.sin(ang * 2.0) * 0.06)
        pb["UpperArm.L"].rotation_euler = (-0.35, 0.0, 0.52 + pulse)
        pb["Forearm.L"].rotation_euler = (-0.55, 0.0, 0.0)
        pb["UpperArm.R"].rotation_euler = (-0.35, 0.0, -0.52 - pulse)
        pb["Forearm.R"].rotation_euler = (-0.55, 0.0, 0.0)

    # 4. Stun: Flinching and shielding eyes from flash strobe (24 frames)
    def anim_stun(t):
        ang = t * math.tau
        shake = math.sin(ang * 3.0)
        pb["Pelvis"].location = (0.0, 0.04, -0.05)
        pb["Spine"].rotation_euler = (-0.18, 0.0, shake * 0.06)
        pb["Head"].rotation_euler = (-0.18, shake * 0.25, math.cos(ang * 2.0) * 0.14)
        pb["UpperArm.L"].rotation_euler = (-1.45, -0.25, -0.32)
        pb["Forearm.L"].rotation_euler = (-1.15, 0.0, -0.25)
        pb["UpperArm.R"].rotation_euler = (-1.45, 0.25, 0.32)
        pb["Forearm.R"].rotation_euler = (-1.15, 0.0, 0.25)

    push_nla("Walk", 32, anim_walk)
    push_nla("Chase", 18, anim_chase)
    push_nla("Alert", 24, anim_alert)
    push_nla("Stun", 24, anim_stun)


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
    mesh_obj, vert_regions = build_chaser_mesh_and_weights(mats)
    arm_obj = build_armature_and_bind(mesh_obj, vert_regions)
    create_animations(arm_obj)
    export_glb(OUT_PATH)


if __name__ == "__main__":
    main()
