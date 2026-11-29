"""
Blender headless script to generate 3 distinct realistic 8-head eerie human watchers
for parks and alleys in Sumikawa.
Output: /Users/honda/town_hor/public/models/eerie-npcs.glb
Coordinate convention:
  Blender -Y faces Three.js +Z (so looking at player at yaw = atan2(dx, dz) works directly).
  Each NPC consists of:
    NpcBody_i  (origin at feet Z=0)
    NpcHead_i  (origin at neck pivot (0, 0, 1.48), so Three.js can rotate head.rotation.y cleanly!)
"""

import os
import math
import bpy
import bmesh
from mathutils import Vector, Euler, Matrix


OUT_PATH = "/Users/honda/town_hor/public/models/eerie-npcs.glb"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def make_mat(name, color, roughness=0.72, metallic=0.0, emission=None, em_str=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    set_input(bsdf, ["Base Color"], (*color, 1.0))
    set_input(bsdf, ["Roughness"], roughness)
    set_input(bsdf, ["Metallic"], metallic)
    if emission is not None:
        set_input(bsdf, ["Emission Color", "Emission"], (*emission, 1.0))
        set_input(bsdf, ["Emission Strength"], em_str)
    return mat


def add_sphere(bm, center, radii, u_segs=18, v_segs=14, mat_index=0, deform_fn=None):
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


def add_box(bm, center, size, mat_index=0, rot_euler=(0, 0, 0)):
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    mat = Matrix.Translation(center) @ rot_m @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    for v in ret["verts"]:
        for f in v.link_faces:
            f.material_index = mat_index
            f.smooth = False


def finalize_mesh(name, bm, mats, location=(0, 0, 0), parent=None):
    bm.normal_update()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    for m in mats:
        obj.data.materials.append(m)
    obj.location = location
    if parent:
        obj.parent = parent
    bpy.context.collection.objects.link(obj)
    return obj


def build_realistic_head(bm_head, skin_idx, hair_idx, socket_idx, sclera_idx, eye_idx, style):
    # Neck pivot is at (0, 0, 0) in NpcHead local space; head center ~ (0, 0, 0.145)
    # Facing -Y
    def skull_shape(p: Vector) -> Vector:
        # Slimmer jaw, subtle nose bridge & cheekbones
        if p.z < 0:
            p.x *= 0.78 + 0.18 * (1.0 + p.z)
        if p.y < -0.45 and abs(p.x) < 0.12 and -0.25 < p.z < 0.12:
            p.y -= 0.16 * (1.0 - abs(p.x) / 0.12)
        for sx in (-0.34, 0.34):
            d = math.hypot(p.x - sx, p.z - 0.08)
            if p.y < -0.35 and d < 0.25:
                p.y += 0.12 * math.cos(d / 0.25 * math.pi * 0.5)
        return p

    add_capsule(bm_head, (0, 0, -0.04), (0, -0.01, 0.09), 0.055, 0.050, segs=12, rings=3, mat_index=skin_idx)
    add_sphere(bm_head, (0, -0.01, 0.165), (0.096, 0.112, 0.122), 20, 14, mat_index=skin_idx, deform_fn=skull_shape)

    # Sunken staring eyes
    for sx in (-1, 1):
        add_sphere(bm_head, (sx * 0.036, -0.098, 0.175), (0.022, 0.015, 0.014), 10, 8, mat_index=socket_idx)
        add_sphere(bm_head, (sx * 0.036, -0.106, 0.175), (0.015, 0.012, 0.011), 10, 8, mat_index=sclera_idx)
        add_sphere(bm_head, (sx * 0.036, -0.115, 0.175), (0.007, 0.006, 0.007), 8, 6, mat_index=eye_idx)

    if style == "salaryman":
        add_sphere(bm_head, (0, 0.008, 0.205), (0.101, 0.114, 0.095), 16, 12, mat_index=hair_idx)
    elif style == "woman":
        add_sphere(bm_head, (0, 0.012, 0.195), (0.108, 0.118, 0.105), 18, 12, mat_index=hair_idx)
        # Long dark hair hanging beside cheeks & down back
        for sx in (-1, 1):
            add_capsule(bm_head, (sx * 0.088, -0.01, 0.21), (sx * 0.105, 0.01, -0.14), 0.045, 0.038, segs=8, rings=4, mat_index=hair_idx)
        add_capsule(bm_head, (0, 0.085, 0.20), (0, 0.115, -0.16), 0.095, 0.085, segs=12, rings=4, mat_index=hair_idx)
    else:  # hooded figure
        add_sphere(bm_head, (0, 0.015, 0.175), (0.125, 0.132, 0.142), 18, 12, mat_index=hair_idx)


def build_npc(idx, style, mats):
    # Color slots:
    # 0: pale skin, 1: hair/hood dark, 2: coat main, 3: pants/skirt, 4: shoes, 5: socket, 6: sclera, 7: pupil, 8: briefcase/accent
    coat_idx = 2 if idx == 0 else (9 if idx == 1 else 10)
    bm_body = bmesh.new()

    # 8-head realistic standing torso + long coat (facing -Y)
    def coat_shape(pos: Vector, t: float, ang: float) -> Vector:
        pos.y *= 0.68
        if t < 0.35:
            # Slight coat hem flare
            flare = 1.0 + (0.35 - t) * 0.55
            pos.x *= flare
            pos.y *= flare
        return pos

    if style == "salaryman":
        add_capsule(bm_body, (0, 0, 0.62), (0, 0, 1.46), 0.21, 0.21, segs=18, rings=10, mat_index=coat_idx, flare_fn=coat_shape)
        # Briefcase in right hand (-X)
        add_box(bm_body, (-0.28, -0.02, 0.60), (0.09, 0.38, 0.28), mat_index=8)
    elif style == "woman":
        add_capsule(bm_body, (0, 0, 0.42), (0, 0, 1.44), 0.20, 0.18, segs=18, rings=12, mat_index=coat_idx, flare_fn=coat_shape)
    else:
        add_capsule(bm_body, (0, 0, 0.72), (0, 0, 1.45), 0.20, 0.22, segs=18, rings=10, mat_index=coat_idx, flare_fn=coat_shape)
        # Thick scarf collar
        add_capsule(bm_body, (0, 0, 1.40), (0, 0, 1.50), 0.125, 0.125, segs=14, rings=2, mat_index=3)

    # Arms hanging motionlessly down sides (Right=-X, Left=+X)
    for sx in (-1, 1):
        sh = (sx * 0.23, 0.0, 1.38)
        el = (sx * 0.25, 0.02, 1.08)
        wr = (sx * 0.25, -0.02, 0.78)
        add_capsule(bm_body, sh, el, 0.068, 0.056, segs=10, rings=4, mat_index=coat_idx)
        add_capsule(bm_body, el, wr, 0.055, 0.044, segs=10, rings=4, mat_index=coat_idx)
        add_sphere(bm_body, (sx * 0.25, -0.025, 0.73), (0.036, 0.044, 0.055), 8, 8, mat_index=0)

    # Legs & Shoes
    for sx in (-1, 1):
        add_capsule(bm_body, (sx * 0.10, 0, 0.78), (sx * 0.10, 0.0, 0.40), 0.088, 0.068, segs=10, rings=4, mat_index=3)
        add_capsule(bm_body, (sx * 0.10, 0.0, 0.40), (sx * 0.10, 0.01, 0.07), 0.066, 0.052, segs=10, rings=4, mat_index=3)
        add_sphere(bm_body, (sx * 0.10, -0.045, 0.045), (0.054, 0.13, 0.045), 10, 8, mat_index=4)

    body_obj = finalize_mesh(f"NpcBody_{idx}", bm_body, mats, location=(0, 0, 0))

    bm_head = bmesh.new()
    build_realistic_head(bm_head, 0, 1, 5, 6, 7, style)
    finalize_mesh(f"NpcHead_{idx}", bm_head, mats, location=(0.0, 0.0, 1.48), parent=body_obj)


def main():
    clear_scene()
    mats = [
        make_mat("NpcSkin", (0.72, 0.67, 0.65), roughness=0.68),                                    # 0
        make_mat("NpcHair", (0.04, 0.04, 0.05), roughness=0.88),                                    # 1
        make_mat("NpcCoatBeige", (0.28, 0.26, 0.24), roughness=0.85),                               # 2
        make_mat("NpcPantsDark", (0.07, 0.08, 0.11), roughness=0.82),                               # 3
        make_mat("NpcShoes", (0.04, 0.04, 0.05), roughness=0.35),                                   # 4
        make_mat("NpcSocket", (0.03, 0.03, 0.04), roughness=0.9),                                   # 5
        make_mat("NpcSclera", (0.88, 0.88, 0.90), roughness=0.15, emission=(0.55, 0.6, 0.7), em_str=0.35),  # 6
        make_mat("NpcPupil", (0.01, 0.01, 0.02), roughness=0.1),                                    # 7
        make_mat("NpcBriefcase", (0.14, 0.09, 0.07), roughness=0.45),                               # 8
        make_mat("NpcCoatBlack", (0.05, 0.05, 0.07), roughness=0.84),                               # 9
        make_mat("NpcParkaNavy", (0.08, 0.11, 0.16), roughness=0.78),                               # 10
    ]

    build_npc(0, "salaryman", mats)
    build_npc(1, "woman", mats)
    build_npc(2, "hooded", mats)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_PATH,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
    )
    print(f"Exported {OUT_PATH}")


if __name__ == "__main__":
    main()
