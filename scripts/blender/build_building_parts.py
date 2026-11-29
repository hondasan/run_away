"""
Blender headless script to generate modular Sapporo winter architectural props:
  Balcony, PorchCanopy, KeroseneTank, AcUnit, RoofVent
Output: /Users/honda/town_hor/public/models/building-parts.glb
Coordinate convention: Blender -Y faces Three.js +Z (outward wall normal).
"""

import os
import math
import bpy
import bmesh
from mathutils import Matrix, Euler


OUT_PATH = "/Users/honda/town_hor/public/models/building-parts.glb"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def make_mat(name, base_color, roughness=0.55, metallic=0.0, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    set_input(bsdf, ["Base Color"], (*base_color, 1.0))
    set_input(bsdf, ["Roughness"], roughness)
    set_input(bsdf, ["Metallic"], metallic)
    if emission is not None:
        set_input(bsdf, ["Emission Color", "Emission"], (*emission, 1.0))
        set_input(bsdf, ["Emission Strength"], emission_strength)
    return mat


def add_box(bm, center, size, mat_index=0, bevel=0.0):
    mat = Matrix.Translation(center) @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_index
        f.smooth = False
    if bevel > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=2, affect='EDGES', clamp_overlap=True)


def add_cyl(bm, center, radius, depth, segments=12, rot_euler=(0, 0, 0), mat_index=0):
    rot_m = Euler(rot_euler, 'XYZ').to_matrix().to_4x4()
    mat = Matrix.Translation(center) @ rot_m
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius,
        radius2=radius,
        depth=depth,
        matrix=mat,
    )
    verts = ret["verts"]
    for v in verts:
        for f in v.link_faces:
            f.material_index = mat_index
            f.smooth = True


def finalize_object(name, bm, materials):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    for m in materials:
        obj.data.materials.append(m)
    bpy.context.collection.objects.link(obj)
    return obj


def build_balcony(mats):
    bm = bmesh.new()
    # Floor slab extending outward along -Y (Three.js +Z)
    add_box(bm, (0.0, -0.48, 0.06), (2.75, 0.98, 0.14), mat_index=mats["concrete"], bevel=0.02)
    # Snow strip along balcony floor & top rail
    add_box(bm, (0.0, -0.52, 0.145), (2.55, 0.78, 0.05), mat_index=mats["snow"], bevel=0.015)
    # Top railing
    add_box(bm, (0.0, -0.92, 1.05), (2.75, 0.06, 0.06), mat_index=mats["dark_metal"], bevel=0.01)
    add_box(bm, (-1.34, -0.46, 1.05), (0.06, 0.92, 0.06), mat_index=mats["dark_metal"], bevel=0.01)
    add_box(bm, (1.34, -0.46, 1.05), (0.06, 0.92, 0.06), mat_index=mats["dark_metal"], bevel=0.01)
    add_box(bm, (0.0, -0.92, 1.095), (2.74, 0.065, 0.035), mat_index=mats["snow"], bevel=0.01)
    # Vertical balusters along front & sides
    for i in range(-6, 7):
        add_box(bm, (i * 0.21, -0.92, 0.56), (0.035, 0.035, 0.96), mat_index=mats["dark_metal"])
    for y_off in (-0.25, -0.5, -0.75):
        add_box(bm, (-1.34, y_off, 0.56), (0.035, 0.035, 0.96), mat_index=mats["dark_metal"])
        add_box(bm, (1.34, y_off, 0.56), (0.035, 0.035, 0.96), mat_index=mats["dark_metal"])
    return finalize_object("Balcony", bm, mats["list"])


def build_porch_canopy(mats):
    bm = bmesh.new()
    # Door frame + insulated Japanese steel door
    add_box(bm, (0.0, -0.05, 1.08), (1.18, 0.10, 2.16), mat_index=mats["dark_metal"], bevel=0.015)
    add_box(bm, (0.0, -0.08, 1.06), (0.96, 0.08, 2.02), mat_index=mats["wood"], bevel=0.01)
    # Frosted narrow door glass slit + handle
    add_box(bm, (-0.18, -0.125, 1.25), (0.14, 0.03, 1.15), mat_index=mats["warm_lamp"])
    add_box(bm, (0.34, -0.15, 1.0), (0.04, 0.06, 0.22), mat_index=mats["steel"])
    # Overhead metal entrance canopy + snow cap
    add_box(bm, (0.0, -0.54, 2.34), (1.76, 1.08, 0.09), mat_index=mats["dark_metal"], bevel=0.015)
    add_box(bm, (0.0, -0.54, 2.42), (1.70, 1.02, 0.09), mat_index=mats["snow"], bevel=0.025)
    # Support brackets
    for sx in (-0.72, 0.72):
        add_box(bm, (sx, -0.35, 2.18), (0.06, 0.68, 0.06), mat_index=mats["dark_metal"])
    # Warm porch light fixture under canopy
    add_box(bm, (0.0, -0.32, 2.26), (0.28, 0.22, 0.06), mat_index=mats["warm_lamp"])
    return finalize_object("PorchCanopy", bm, mats["list"])


def build_kerosene_tank(mats):
    bm = bmesh.new()
    # 4 Steel support legs
    for lx in (-0.42, 0.42):
        for ly in (-0.18, -0.48):
            add_box(bm, (lx, ly, 0.34), (0.06, 0.06, 0.68), mat_index=mats["steel"])
    # Rounded horizontal tank body (cream/off-white Hokkaido home tank)
    add_box(bm, (0.0, -0.33, 1.05), (1.06, 0.46, 0.78), mat_index=mats["cream"], bevel=0.08)
    # Filler cap + level gauge + copper fuel line
    add_cyl(bm, (0.34, -0.33, 1.49), 0.06, 0.10, segments=10, mat_index=mats["dark_metal"])
    add_box(bm, (-0.32, -0.33, 1.48), (0.10, 0.10, 0.08), mat_index=mats["steel"])
    # Snow cap on top of tank
    add_box(bm, (0.0, -0.33, 1.47), (0.94, 0.38, 0.08), mat_index=mats["snow"], bevel=0.025)
    return finalize_object("KeroseneTank", bm, mats["list"])


def build_ac_unit(mats):
    bm = bmesh.new()
    # Concrete base blocks
    for bx in (-0.28, 0.28):
        add_box(bm, (bx, -0.24, 0.05), (0.12, 0.36, 0.10), mat_index=mats["concrete"])
    # Compressor chassis
    add_box(bm, (0.0, -0.24, 0.41), (0.86, 0.34, 0.62), mat_index=mats["cream"], bevel=0.02)
    # Dark circular fan grille recess on front (-Y)
    add_cyl(
        bm,
        (-0.12, -0.415, 0.41),
        0.22,
        0.04,
        segments=16,
        rot_euler=(math.pi / 2, 0, 0),
        mat_index=mats["dark_metal"],
    )
    # Refrigerant pipe cover on right side
    add_box(bm, (0.45, -0.14, 0.35), (0.07, 0.12, 0.44), mat_index=mats["steel"])
    # Top snow pile
    add_box(bm, (0.0, -0.24, 0.745), (0.82, 0.30, 0.07), mat_index=mats["snow"], bevel=0.02)
    return finalize_object("AcUnit", bm, mats["list"])


def build_roof_vent(mats):
    bm = bmesh.new()
    # Concrete/galvanized rooftop pedestal & louvered vent housing
    add_box(bm, (0.0, 0.0, 0.18), (0.88, 0.88, 0.36), mat_index=mats["concrete"], bevel=0.02)
    add_box(bm, (0.0, 0.0, 0.62), (0.64, 0.64, 0.56), mat_index=mats["steel"], bevel=0.02)
    # Hood cap + thick snow cap
    add_box(bm, (0.0, 0.0, 0.94), (0.84, 0.84, 0.10), mat_index=mats["dark_metal"], bevel=0.02)
    add_box(bm, (0.0, 0.0, 1.03), (0.78, 0.78, 0.10), mat_index=mats["snow"], bevel=0.03)
    return finalize_object("RoofVent", bm, mats["list"])


def main():
    clear_scene()
    mat_list = [
        make_mat("BP_Concrete", (0.48, 0.51, 0.56), roughness=0.86),
        make_mat("BP_DarkMetal", (0.16, 0.19, 0.24), roughness=0.45, metallic=0.6),
        make_mat("BP_Steel", (0.56, 0.60, 0.66), roughness=0.42, metallic=0.55),
        make_mat("BP_Cream", (0.78, 0.79, 0.75), roughness=0.55, metallic=0.15),
        make_mat("BP_Wood", (0.28, 0.17, 0.11), roughness=0.65),
        make_mat("BP_Snow", (0.84, 0.89, 0.96), roughness=0.92),
        make_mat("BP_WarmLamp", (1.0, 0.86, 0.62), roughness=0.25, emission=(1.0, 0.84, 0.52), emission_strength=1.4),
    ]
    mats = {
        "list": mat_list,
        "concrete": 0,
        "dark_metal": 1,
        "steel": 2,
        "cream": 3,
        "wood": 4,
        "snow": 5,
        "warm_lamp": 6,
    }

    build_balcony(mats)
    build_porch_canopy(mats)
    build_kerosene_tank(mats)
    build_ac_unit(mats)
    build_roof_vent(mats)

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
