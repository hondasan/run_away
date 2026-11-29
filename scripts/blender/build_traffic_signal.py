"""
Blender headless script to generate a detailed Sapporo winter vertical LED traffic signal assembly.
Output: /Users/honda/town_hor/public/models/traffic-signal.glb
Coordinate convention:
  Blender -Y faces Three.js +Z.
  Named objects exported:
    SignalPoleAssembly  (pole, arm, vertical housing + snow-shedding visors, ped box + push button)
    LensRed, LensYellow, LensGreen
    PedLensRed, PedLensGreen
"""

import os
import math
import bpy
import bmesh
from mathutils import Matrix, Euler


OUT_PATH = "/Users/honda/town_hor/public/models/traffic-signal.glb"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def make_mat(name, color, roughness=0.5, metallic=0.0, emission=None, em_str=0.0):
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


def add_box(bm, center, size, mat_index=0, bevel=0.0):
    mat = Matrix.Translation(center) @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    for v in verts:
        for f in v.link_faces:
            f.material_index = mat_index
            f.smooth = False
    if bevel > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)


def add_cyl(bm, center, r1, r2, depth, segments=12, rot_euler=(0, 0, 0), mat_index=0):
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    mat = Matrix.Translation(center) @ rot_m
    ret = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segments, radius1=r1, radius2=r2, depth=depth, matrix=mat
    )
    for v in ret["verts"]:
        for f in v.link_faces:
            f.material_index = mat_index
            f.smooth = True


def add_visor_hood(bm, center, radius, depth, mat_index=0):
    # Half-cylinder top hood extending toward -Y (Three.js +Z front)
    segs = 12
    y_back = center[1]
    y_front = center[1] - depth
    ring_b = []
    ring_f = []
    for i in range(segs + 1):
        # Upper arch from 0 to pi
        ang = i / segs * math.pi
        x = center[0] + math.cos(ang) * radius
        z = center[2] + math.sin(ang) * radius
        ring_b.append(bm.verts.new((x, y_back, z)))
        ring_f.append(bm.verts.new((x, y_front, z)))
    for i in range(segs):
        f = bm.faces.new((ring_b[i], ring_f[i], ring_f[i + 1], ring_b[i + 1]))
        f.material_index = mat_index
        f.smooth = True


def finalize(name, bm, mats):
    bm.normal_update()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    for m in mats:
        obj.data.materials.append(m)
    bpy.context.collection.objects.link(obj)
    return obj


def main():
    clear_scene()
    mats = [
        make_mat("SigPoleSteel", (0.32, 0.36, 0.42), roughness=0.45, metallic=0.65),   # 0
        make_mat("SigHousingDark", (0.11, 0.13, 0.16), roughness=0.52, metallic=0.25), # 1
        make_mat("SigPushYellow", (0.85, 0.65, 0.08), roughness=0.42),                 # 2
        make_mat("SigSnow", (0.84, 0.89, 0.96), roughness=0.92),                       # 3
        make_mat("SigRedLens", (0.94, 0.18, 0.18), roughness=0.18, emission=(0.94, 0.18, 0.18), em_str=1.0),    # 4
        make_mat("SigYellowLens", (0.96, 0.78, 0.08), roughness=0.18, emission=(0.96, 0.78, 0.08), em_str=0.2), # 5
        make_mat("SigGreenLens", (0.06, 0.74, 0.48), roughness=0.18, emission=(0.06, 0.74, 0.48), em_str=1.0),  # 6
    ]

    bm = bmesh.new()
    # Vertical steel mast (arm extends toward +X across street)
    add_cyl(bm, (0, 0, 3.15), 0.135, 0.10, 6.3, segments=12, mat_index=0)
    # Horizontal cantilever arm (+X = 0..3.6m)
    add_cyl(bm, (1.85, 0, 5.75), 0.075, 0.055, 3.7, segments=10, rot_euler=(0, math.pi / 2, 0), mat_index=0)
    # Gusset brace
    add_box(bm, (0.55, 0, 5.42), (1.1, 0.07, 0.07), mat_index=0)

    # Vertical 3-light Hokkaido LED housing at x=3.15, facing -Y
    sig_x = 3.15
    add_box(bm, (sig_x, -0.06, 5.45), (0.44, 0.28, 1.32), mat_index=1, bevel=0.025)
    # Top snow cap on vertical housing
    add_box(bm, (sig_x, -0.06, 6.13), (0.40, 0.24, 0.05), mat_index=3, bevel=0.01)
    # 3 snow-shedding visors
    for lz in (5.84, 5.45, 5.06):
        add_visor_hood(bm, (sig_x, -0.20, lz), 0.155, 0.28, mat_index=1)

    # Pedestrian 2-light housing mounted at Z=3.35 on pole, facing -Y
    add_box(bm, (0.0, -0.24, 3.35), (0.30, 0.22, 0.60), mat_index=1, bevel=0.02)
    add_visor_hood(bm, (0.0, -0.35, 3.49), 0.11, 0.16, mat_index=1)
    add_visor_hood(bm, (0.0, -0.35, 3.21), 0.11, 0.16, mat_index=1)

    # Pedestrian Push-button Box (yellow box at Z=1.18)
    add_box(bm, (0.0, -0.17, 1.18), (0.14, 0.12, 0.28), mat_index=2, bevel=0.015)

    finalize("SignalPoleAssembly", bm, mats[:4])

    # Individual named lenses for shared material swapping in Three.js
    for name, pos, r, mat_idx in (
        ("LensRed", (sig_x, -0.21, 5.84), 0.12, 4),
        ("LensYellow", (sig_x, -0.21, 5.45), 0.12, 5),
        ("LensGreen", (sig_x, -0.21, 5.06), 0.12, 6),
    ):
        bm_l = bmesh.new()
        add_cyl(bm_l, pos, r, r, 0.05, segments=14, rot_euler=(math.pi / 2, 0, 0), mat_index=0)
        finalize(name, bm_l, [mats[mat_idx]])

    for name, pos, mat_idx in (
        ("PedLensRed", (0.0, -0.36, 3.49), 4),
        ("PedLensGreen", (0.0, -0.36, 3.21), 6),
    ):
        bm_p = bmesh.new()
        add_box(bm_p, pos, (0.18, 0.03, 0.18), mat_index=0)
        # Assign front UV for pictogram texture
        uv_layer = bm_p.loops.layers.uv.verify()
        for f in bm_p.faces:
            for loop in f.loops:
                co = loop.vert.co
                u = (co.x - pos[0]) / 0.18 + 0.5
                v = (co.z - pos[2]) / 0.18 + 0.5
                loop[uv_layer].uv = (u, v)
        finalize(name, bm_p, [mats[mat_idx]])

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
