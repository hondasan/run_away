"""
Blender headless script to generate a detailed, authentic Sapporo Municipal Subway
Namboku Line Sumikawa Station (澄川駅) architectural GLB with elevated shelter,
glass curtain walls & windbreak vestibules, SAPICA ticket gates, ticket machines,
2F stairs/escalators, tactile paving, bus shelter, and waiting winter taxis.

Output: /Users/honda/town_hor/public/models/sumikawa-station.glb
Coordinate convention:
  Blender (X, Y, Z up) -> Three.js (X, Z, -Y)
  Ground Z = 0.0; central North/South/East/West paths remain wide open!
"""

import os
import math
import bpy
import bmesh
from mathutils import Euler, Vector

OUT_PATH = "/Users/honda/town_hor/public/models/sumikawa-station.glb"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def make_mat(name, color, roughness=0.5, metallic=0.0, emission=None, em_str=0.0, alpha=1.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    set_input(bsdf, ["Base Color"], (*color, 1.0))
    set_input(bsdf, ["Roughness"], roughness)
    set_input(bsdf, ["Metallic"], metallic)
    if alpha < 1.0:
        set_input(bsdf, ["Alpha"], alpha)
        mat.blend_method = "BLEND" if hasattr(mat, "blend_method") else "OPAQUE"
    if emission is not None:
        set_input(bsdf, ["Emission Color", "Emission"], (*emission, 1.0))
        set_input(bsdf, ["Emission Strength"], em_str)
    return mat


def create_materials():
    return {
        "concrete": make_mat("StationConcrete", (0.28, 0.31, 0.35), roughness=0.82),
        "floor_tile": make_mat("ConcourseTile", (0.24, 0.27, 0.31), roughness=0.48),
        "asphalt": make_mat("RotaryAsphalt", (0.11, 0.13, 0.16), roughness=0.26, metallic=0.12),
        "aluminum": make_mat("BrushedAluminum", (0.62, 0.68, 0.75), roughness=0.34, metallic=0.82),
        "steel_dark": make_mat("DarkSteel", (0.14, 0.17, 0.22), roughness=0.38, metallic=0.72),
        "glass": make_mat("CurtainGlass", (0.48, 0.70, 0.88), roughness=0.08, metallic=0.15, alpha=0.42),
        "namboku_green": make_mat("NambokuGreen", (0.04, 0.56, 0.28), roughness=0.32, emission=(0.05, 0.65, 0.32), em_str=0.65),
        "led_warm": make_mat("ConcourseLED", (1.0, 0.96, 0.88), roughness=0.2, emission=(1.0, 0.95, 0.86), em_str=2.2),
        "led_green": make_mat("GateArrowGreen", (0.16, 0.95, 0.52), roughness=0.2, emission=(0.18, 0.96, 0.55), em_str=2.1),
        "sapica_blue": make_mat("SapicaPadBlue", (0.18, 0.62, 1.0), roughness=0.2, emission=(0.22, 0.68, 1.0), em_str=1.6),
        "tactile_yellow": make_mat("TactileYellow", (0.86, 0.68, 0.08), roughness=0.58),
        "snow": make_mat("RoofSnow", (0.84, 0.90, 0.97), roughness=0.92),
        "taxi_black": make_mat("TaxiBlackPaint", (0.05, 0.06, 0.08), roughness=0.18, metallic=0.55),
        "taxi_glass": make_mat("TaxiGlass", (0.08, 0.11, 0.15), roughness=0.1, metallic=0.25),
        "taxi_tire": make_mat("TaxiTire", (0.04, 0.04, 0.05), roughness=0.88),
        "taxi_head": make_mat("TaxiHeadlight", (1.0, 0.93, 0.78), roughness=0.15, emission=(1.0, 0.92, 0.74), em_str=2.0),
        "taxi_tail": make_mat("TaxiTaillight", (0.95, 0.12, 0.10), roughness=0.2, emission=(0.95, 0.14, 0.10), em_str=1.8),
        "taxi_lantern": make_mat("TaxiRoofLantern", (0.35, 0.95, 0.55), roughness=0.25, emission=(0.35, 0.95, 0.55), em_str=1.5),
    }


def new_mesh_obj(name, mat):
    mesh = bpy.data.meshes.new(name + "Mesh")
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj, mesh


def add_box(bm, center, size, rot_z=0.0):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    rot_m = Euler((0.0, 0.0, rot_z), "XYZ").to_matrix()
    sx, sy, sz = size
    cx, cy, cz = center
    for v in verts:
        p = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
        v.co = rot_m @ p + Vector((cx, cy, cz))


def add_cyl(bm, center, radius, depth, segs=12, rot_euler=(0.0, 0.0, 0.0)):
    ret = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs, radius1=radius, radius2=radius, depth=depth
    )
    rot_m = Euler(rot_euler, "XYZ").to_matrix()
    c = Vector(center)
    for v in ret["verts"]:
        v.co = rot_m @ v.co + c


def build_part(name, mat, build_fn):
    bm = bmesh.new()
    build_fn(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    obj, mesh = new_mesh_obj(name, mat)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return obj


def build_taxis(mats):
    def taxi_body_fn(bm):
        for tx, ty, yaw in ((12.2, -3.2, 0.15), (14.4, 3.8, -0.35)):
            rot_m = Euler((0.0, 0.0, yaw), "XYZ").to_matrix()
            def put(size, local_c):
                ret = bmesh.ops.create_cube(bm, size=1.0)
                sx, sy, sz = size
                lc = Vector(local_c)
                for v in ret["verts"]:
                    p = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz)) + lc
                    v.co = rot_m @ p + Vector((tx, ty, 0.0))
            put((1.74, 4.45, 0.56), (0.0, 0.0, 0.52))
            put((1.56, 2.35, 0.48), (0.0, -0.18, 1.02))
            put((1.76, 0.14, 0.18), (0.0, 2.22, 0.36))
            put((1.76, 0.14, 0.18), (0.0, -2.22, 0.36))

    def taxi_glass_fn(bm):
        for tx, ty, yaw in ((12.2, -3.2, 0.15), (14.4, 3.8, -0.35)):
            rot_m = Euler((0.0, 0.0, yaw), "XYZ").to_matrix()
            ret = bmesh.ops.create_cube(bm, size=1.0)
            for v in ret["verts"]:
                p = Vector((v.co.x * 1.59, v.co.y * 2.15, v.co.z * 0.40)) + Vector((0.0, -0.18, 1.02))
                v.co = rot_m @ p + Vector((tx, ty, 0.0))

    def taxi_snow_fn(bm):
        for tx, ty, yaw in ((12.2, -3.2, 0.15), (14.4, 3.8, -0.35)):
            rot_m = Euler((0.0, 0.0, yaw), "XYZ").to_matrix()
            for size, lc in (((1.44, 2.15, 0.10), (0.0, -0.18, 1.29)), ((1.52, 1.10, 0.08), (0.0, 1.50, 0.83))):
                ret = bmesh.ops.create_cube(bm, size=1.0)
                for v in ret["verts"]:
                    p = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2])) + Vector(lc)
                    v.co = rot_m @ p + Vector((tx, ty, 0.0))

    def taxi_tires_fn(bm):
        for tx, ty, yaw in ((12.2, -3.2, 0.15), (14.4, 3.8, -0.35)):
            rot_m = Euler((0.0, 0.0, yaw), "XYZ").to_matrix()
            for wx in (-0.82, 0.82):
                for wy in (-1.38, 1.38):
                    ret = bmesh.ops.create_cone(
                        bm, cap_ends=True, cap_tris=False, segments=12, radius1=0.31, radius2=0.31, depth=0.22
                    )
                    wheel_rot = Euler((0.0, math.pi * 0.5, 0.0), "XYZ").to_matrix()
                    for v in ret["verts"]:
                        p = (wheel_rot @ v.co) + Vector((wx, wy, 0.31))
                        v.co = rot_m @ p + Vector((tx, ty, 0.0))

    def taxi_lights_fn(bm_h, bm_t, bm_l):
        for tx, ty, yaw in ((12.2, -3.2, 0.15), (14.4, 3.8, -0.35)):
            rot_m = Euler((0.0, 0.0, yaw), "XYZ").to_matrix()
            for sx in (-0.62, 0.62):
                ret = bmesh.ops.create_cube(bm_h, size=1.0)
                for v in ret["verts"]:
                    p = Vector((v.co.x * 0.28, v.co.y * 0.08, v.co.z * 0.14)) + Vector((sx, 2.23, 0.62))
                    v.co = rot_m @ p + Vector((tx, ty, 0.0))
                ret_t = bmesh.ops.create_cube(bm_t, size=1.0)
                for v in ret_t["verts"]:
                    p = Vector((v.co.x * 0.30, v.co.y * 0.08, v.co.z * 0.14)) + Vector((sx, -2.23, 0.64))
                    v.co = rot_m @ p + Vector((tx, ty, 0.0))
            ret_l = bmesh.ops.create_cube(bm_l, size=1.0)
            for v in ret_l["verts"]:
                p = Vector((v.co.x * 0.32, v.co.y * 0.18, v.co.z * 0.13)) + Vector((0.0, -0.05, 1.36))
                v.co = rot_m @ p + Vector((tx, ty, 0.0))

    build_part("TaxisBody", mats["taxi_black"], taxi_body_fn)
    build_part("TaxisGlass", mats["taxi_glass"], taxi_glass_fn)
    build_part("TaxisSnow", mats["snow"], taxi_snow_fn)
    build_part("TaxisTires", mats["taxi_tire"], taxi_tires_fn)

    bm_h, bm_t, bm_l = bmesh.new(), bmesh.new(), bmesh.new()
    taxi_lights_fn(bm_h, bm_t, bm_l)
    for name, bm, mat in (("TaxiHeadlights", bm_h, mats["taxi_head"]), ("TaxiTaillights", bm_t, mats["taxi_tail"]), ("TaxiLanterns", bm_l, mats["taxi_lantern"])):
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        obj, mesh = new_mesh_obj(name, mat)
        bm.to_mesh(mesh)
        bm.free()
        mesh.update()


def main():
    clear_scene()
    mats = create_materials()

    # 1. Heated Rotary Apron & Concourse Plinth (ground Z = 0.0)
    build_part("RotaryAsphalt", mats["asphalt"], lambda bm: add_box(bm, (13.6, 0.0, 0.03), (10.5, 19.5, 0.06)))
    build_part("ConcourseFloor", mats["floor_tile"], lambda bm: add_box(bm, (0.0, 0.0, 0.11), (17.2, 17.2, 0.22)))

    # 2. Structural Piers, Ceiling Canopy, Overhead Viaduct Deck & Shelter Ribs
    def concrete_fn(bm):
        for cx in (-7.7, 7.7):
            for cy in (-7.7, 7.7):
                add_box(bm, (cx, cy, 2.45), (0.95, 0.95, 4.9))
        # High ceiling slab under viaduct
        add_box(bm, (0.0, 0.0, 4.85), (17.8, 17.8, 0.55))
        # 2F Viaduct Deck Slab running N-S (Y axis)
        add_box(bm, (0.0, 0.0, 7.45), (10.6, 36.0, 1.1))
        # Interior Escalator / Stair Core Housing along West-North / East-North side (leaves center path open!)
        add_box(bm, (5.2, 2.6, 3.8), (2.4, 7.6, 4.2))
        add_box(bm, (-5.2, 2.6, 3.8), (2.4, 7.6, 4.2))

    build_part("StationStructureConcrete", mats["concrete"], concrete_fn)

    # 3. Brushed Aluminum Arch Ribs, Mullion Curtain Frames, Escalator Rails & Windbreak Hoods
    def aluminum_fn(bm):
        # Upper platform wall ribs along X = +-4.95
        for side_x in (-4.95, 4.95):
            add_box(bm, (side_x, 0.0, 9.6), (0.35, 35.6, 3.2))
            for ry in range(-16, 17, 4):
                add_box(bm, (side_x, float(ry), 9.9), (0.55, 0.35, 3.8))
        # Curved arch barrel roof above platform
        ret = bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=16, radius1=5.2, radius2=5.2, depth=35.8
        )
        rot_m = Euler((math.pi * 0.5, 0.0, 0.0), "XYZ").to_matrix()
        for v in ret["verts"]:
            p = rot_m @ v.co
            if p.z < 0.0:
                p.z = 0.0
            v.co = p + Vector((0.0, 0.0, 11.2))
        # Corner vestibule framing (keeps central +-3.2m corridors wide open!)
        for sx in (-1, 1):
            for sy in (-1, 1):
                for offset in (4.0, 6.9):
                    add_box(bm, (sx * offset, sy * 7.85, 2.35), (0.14, 0.14, 4.4))
                    add_box(bm, (sx * 7.85, sy * offset, 2.35), (0.14, 0.14, 4.4))
                add_box(bm, (sx * 5.45, sy * 7.85, 4.45), (3.1, 0.22, 0.22))
                add_box(bm, (sx * 7.85, sy * 5.45, 4.45), (0.22, 3.1, 0.22))
        # Upper entrance steel rain/snow overhang hoods on 4 sides
        for hy in (-8.65, 8.65):
            add_box(bm, (0.0, hy, 4.5), (14.6, 1.35, 0.24))
        for hx in (-8.65, 8.65):
            add_box(bm, (hx, 0.0, 4.5), (1.35, 14.6, 0.24))
        # Bus shelter roof & frame in East Rotary
        add_box(bm, (11.6, -4.6, 2.65), (2.3, 5.4, 0.18))
        for pz in (-6.8, -2.4):
            add_box(bm, (10.7, pz, 1.35), (0.14, 0.14, 2.6))

    build_part("StationAluminumFrames", mats["aluminum"], aluminum_fn)

    # 4. Frosted Glazing Curtain Walls (Corner Vestibules, Platform Skylight & Bus Shelter)
    def glass_fn(bm):
        for sx in (-1, 1):
            for sy in (-1, 1):
                add_box(bm, (sx * 5.45, sy * 7.85, 2.3), (2.8, 0.06, 4.1))
                add_box(bm, (sx * 7.85, sy * 5.45, 2.3), (0.06, 2.8, 4.1))
        for px in (-5.12, 5.12):
            add_box(bm, (px, 0.0, 9.85), (0.08, 34.5, 1.15))
        add_box(bm, (10.7, -4.6, 1.32), (0.08, 4.8, 2.3))

    build_part("StationGlass", mats["glass"], glass_fn)

    # 5. Roof & Awning Snow Caps
    def snow_fn(bm):
        add_box(bm, (0.0, 0.0, 14.1), (7.6, 35.4, 0.42))
        add_box(bm, (11.6, -4.6, 2.82), (2.1, 5.1, 0.14))
        for hy in (-8.75, 8.75):
            add_box(bm, (0.0, hy, 4.68), (14.2, 1.1, 0.14))

    build_part("StationSnow", mats["snow"], snow_fn)

    # 6. SAPICA Automatic Ticket Gates (5 gates across X=-3.2..3.2, Y=0) & Ticket Machines
    def gates_body_fn(bm):
        for gx in (-3.2, -1.6, 0.0, 1.6, 3.2):
            add_box(bm, (gx, 0.0, 0.72), (0.30, 1.65, 1.02))
        for ty in (-2.4, -1.25, -0.1):
            add_box(bm, (-6.4, ty, 1.08), (0.68, 0.95, 1.72))

    build_part("TicketGatesAndMachines", mats["steel_dark"], gates_body_fn)

    def sapica_pads_fn(bm):
        for gx in (-3.2, -1.6, 0.0, 1.6, 3.2):
            add_box(bm, (gx, -0.58, 1.18), (0.24, 0.28, 0.06))
            add_box(bm, (gx, 0.58, 1.18), (0.24, 0.28, 0.06))
        for ty in (-2.4, -1.25, -0.1):
            add_box(bm, (-6.04, ty, 1.32), (0.04, 0.64, 0.44))

    build_part("StationSapicaScreens", mats["sapica_blue"], sapica_pads_fn)

    def gate_leds_fn(bm):
        for gx in (-3.2, -1.6, 0.0, 1.6, 3.2):
            add_box(bm, (gx, -0.84, 0.95), (0.22, 0.04, 0.22))
            add_box(bm, (gx, 0.84, 0.95), (0.22, 0.04, 0.22))

    build_part("TicketGateArrows", mats["led_green"], gate_leds_fn)

    # 7. Bright Concourse Ceiling LED Strips, Namboku Green Fascia Band & Tactile Paving
    def concourse_leds_fn(bm):
        for ly in (-5.6, -2.8, 0.0, 2.8, 5.6):
            add_box(bm, (0.0, ly, 4.55), (12.8, 0.34, 0.06))

    build_part("ConcourseCeilingLEDs", mats["led_warm"], concourse_leds_fn)

    def namboku_band_fn(bm):
        for hy in (-8.05, 8.05):
            add_box(bm, (0.0, hy, 4.78), (17.6, 0.14, 0.38))
        for hx in (-8.05, 8.05):
            add_box(bm, (hx, 0.0, 4.78), (0.14, 17.6, 0.38))

    build_part("NambokuAccentBand", mats["namboku_green"], namboku_band_fn)

    def tactile_fn(bm):
        for tx in (-0.8, 0.8):
            add_box(bm, (tx, 0.0, 0.235), (0.38, 15.8, 0.03))
        for ty in (-4.4, 4.4):
            add_box(bm, (0.0, ty, 0.235), (15.8, 0.38, 0.03))

    build_part("StationTactilePaving", mats["tactile_yellow"], tactile_fn)

    # 8. Parked Black Sapporo Winter Taxis in East Rotary
    build_taxis(mats)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
    kwargs = {
        "filepath": OUT_PATH,
        "export_format": "GLB",
        "export_yup": True,
        "export_materials": "EXPORT",
    }
    if "export_apply" in props:
        kwargs["export_apply"] = True
    bpy.ops.export_scene.gltf(**kwargs)
    print(f"Exported {OUT_PATH}")


if __name__ == "__main__":
    main()
