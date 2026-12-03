"""Author the Motor Lab assembly in metres with Blender 4.4 and export glTF 2.0."""

import json
import math
from pathlib import Path
import subprocess

import bpy
import bmesh
from mathutils import Quaternion, Vector


ROOT = Path(__file__).resolve().parents[1]
DATA = json.loads(subprocess.check_output(
    ["node", str(ROOT / "scripts/motor-dimensions.mjs")], cwd=ROOT, encoding="utf-8"
))
G = DATA["geometry"]
B = DATA["bearings"]
Y = G["axisY"]
PI = math.pi
TAU = math.tau

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = "METRIC"
scene.unit_settings.length_unit = "MILLIMETERS"
scene.tool_settings.use_transform_data_origin = False


def xyz(point):
    """Map the simulator's X-right, Y-up coordinates to Blender Z-up."""
    x, y, z = point
    return (x, -z, y)


def linear(channel):
    return channel / 12.92 if channel <= .04045 else ((channel + .055) / 1.055) ** 2.4


def metal(name, color, metallic, roughness, coat=0):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    rgb = tuple(linear(int(color[i:i+2], 16) / 255) for i in (0, 2, 4))
    material.diffuse_color = (*rgb, 1)
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = .24
    return material


machine = metal("Satin machined aluminium", "9fb8c2", .86, .29)
steel = metal("Turned high-carbon steel", "b2c2cc", .93, .24)
laminate = metal("Oxidized electrical steel", "526679", .78, .42)
cast = metal("Cast motor shell", "3c5b67", .65, .37, .23)
enamel = metal("Powder-coated petrol blue", "266677", .32, .43, .31)
section = metal("Exposed machining section", "b2c0c1", .64, .39)
copper = metal("Polished commutator copper", "d4844d", .82, .26, .2)
bronze = metal("Bearing cage bronze", "c9a067", .79, .34)
resin = metal("Dark moulded phenolic", "25313a", .03, .68)
rubber = metal("Moulded elastomer", "20272a", .0, .84)
carbon = metal("Brush carbon", "434b50", .08, .83)
mika = metal("Mica and insulation film", "dfc9a0", .04, .61)
red = metal("Red terminal insulation", "a94531", .03, .46, .2)
blue = metal("Blue terminal insulation", "32658d", .03, .46, .2)
north = metal("North pole ferrite", "984a46", .19, .55)
south = metal("South pole ferrite", "376a8a", .19, .55)
ink = metal("Laser etched lettering", "e0e8e2", .1, .48)

groups = {}
pieces = {}


def group(name, parent=None):
    node = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(node)
    node.empty_display_size = .003
    node.parent = parent
    groups[name] = node
    pieces[name] = []
    return node


def surface(key, name, vertices, faces, material, smooth=(), sections=()):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([xyz(point) for point in vertices], [], faces)
    mesh.materials.append(material)
    if sections:
        mesh.materials.append(section)
    for index in smooth:
        mesh.polygons[index].use_smooth = True
    for index in sections:
        mesh.polygons[index].material_index = 1
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = groups[key]
    pieces[key].append(obj)
    return obj


def radial(x, radius, angle, axis=0):
    return (x, axis + radius * math.cos(angle), radius * math.sin(angle))


def rev(key, name, profile, material, axis=0, start=0, sweep=TAU, segments=64):
    """Revolve a closed X/r profile. Flat end cuts remain machined faces."""
    full = math.isclose(sweep, TAU)
    count = segments if full else segments + 1
    stride = len(profile)
    points = [radial(x, radius, start + sweep * j / segments, axis)
              for j in range(count) for x, radius in profile]
    faces = []
    smooth = []
    for j in range(segments):
        next_ring = (j + 1) % count
        for i, (x, _) in enumerate(profile):
            successor = (i + 1) % stride
            if x != profile[successor][0]:
                smooth.append(len(faces))
            faces.append((j * stride + i, next_ring * stride + i,
                          next_ring * stride + successor, j * stride + successor))
    caps = []
    if not full:
        caps = [len(faces), len(faces) + 1]
        faces.extend((tuple(reversed(range(stride))), tuple(range(segments * stride, count * stride))))
    return surface(key, name, points, faces, material, smooth, caps)


def sleeve(key, name, span, inner, outer, material, axis=0, start=0, sweep=TAU, segments=64, bevel=0):
    left, right = span
    contour = [(left, inner), (left, outer - bevel)]
    if bevel:
        contour.extend(((left + bevel, outer), (right - bevel, outer)))
    contour.extend(((right, outer - bevel), (right, inner)))
    return rev(key, name, contour, material, axis, start, sweep, segments)


def solid(key, name, position, radius, depth, material, orientation="x", sides=32, chamfer=0):
    # Use a closed cylinder, with independent face normals at the end faces.
    x, y, z = position
    bands = [(-depth/2, radius - chamfer)]
    if chamfer:
        bands.extend(((-depth/2 + chamfer, radius), (depth/2 - chamfer, radius)))
    bands.append((depth/2, radius - chamfer))
    points = []
    for a, r in bands:
        for i in range(sides):
            angle = TAU * i / sides
            u, v = r * math.cos(angle), r * math.sin(angle)
            points.append((x+a, y+u, z+v) if orientation == "x" else (x+u, y+a, z+v))
    faces = [tuple(reversed(range(sides)))]
    for band in range(len(bands) - 1):
        for i in range(sides):
            j = (i + 1) % sides
            faces.append((band*sides+i, band*sides+j, (band+1)*sides+j, (band+1)*sides+i))
    faces.append(tuple(range(len(points)-sides, len(points))))
    return surface(key, name, points, faces, material, range(1, len(faces)-1) if sides > 12 else ())


def block(key, name, center, size, material, bevel=.00035, rotation=0):
    cx, cy, cz = center
    dx, dy, dz = (value / 2 for value in size)
    c, s = math.cos(rotation), math.sin(rotation)
    points = [(cx+x, c*(cy+y)-s*(cz+z), s*(cy+y)+c*(cz+z))
              for x, y, z in [(-dx,-dy,-dz), (dx,-dy,-dz), (dx,dy,-dz), (-dx,dy,-dz),
                              (-dx,-dy,dz), (dx,-dy,dz), (dx,dy,dz), (-dx,dy,dz)]]
    obj = surface(key, name, points, [(0,3,2,1), (4,5,6,7), (0,1,5,4),
                                     (1,2,6,5), (2,3,7,6), (3,0,4,7)], material)
    if bevel:
        modifier = obj.modifiers.new("Milled edges", "BEVEL")
        modifier.width = min(bevel, min(size) * .24)
        modifier.segments = 2
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    return obj


def rounded(points, radius):
    nodes = [Vector(point) for point in points]
    result = [nodes[0]]
    for previous, current, following in zip(nodes, nodes[1:], nodes[2:]):
        before, after = previous - current, following - current
        limit = min(radius, before.length * .2, after.length * .2)
        if not limit:
            continue
        a = current + before.normalized() * limit
        b = current + after.normalized() * limit
        result.extend((1-t)**2*a + 2*t*(1-t)*current + t*t*b for t in (0, .25, .5, .75, 1))
    return [*result, nodes[-1]]


def wire(key, name, points, radius, material, smooth_corner=0):
    if smooth_corner:
        points = rounded(points, smooth_corner)
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 1
    curve.use_fill_caps = True
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for knot, point in zip(spline.points, points):
        knot.co = (*xyz(point), 1)
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    curve.materials.append(material)
    obj.parent = groups[key]
    pieces[key].append(obj)


def marking(key, name, text, position, size, top=False):
    font = bpy.data.curves.new(name, "FONT")
    font.body = text
    font.size = size
    font.align_x = "CENTER"
    font.align_y = "CENTER"
    font.resolution_u = 4
    font.extrude = .000025
    font.materials.append(ink)
    obj = bpy.data.objects.new(name, font)
    bpy.context.collection.objects.link(obj)
    obj.location = xyz(position)
    obj.rotation_euler = (0, 0, 0) if top else (PI/2, 0, 0)
    obj.parent = groups[key]
    pieces[key].append(obj)


def bolt(key, position, size=.00165, orientation="x"):
    solid(key, "Hex socket head", position, size, size * .8, steel, orientation, 6, size * .07)
    x, y, z = position
    recess = (x + size*.41, y, z) if orientation == "x" else (x, y + size*.41, z)
    solid(key, "Dark socket inset", recess, size * .44, .00007, resin, orientation, 6)


def vented_shell(key, start):
    """Model through-slots in the two cooling banks, including bore and cut walls."""
    left, right = G["housingX"]
    slots = [(-.041, -.031), (.007, .018)]
    xs = [left, *[x for slot in slots for x in slot], right]
    count = 64
    stride = count + 1
    radii = [G["housingOuterRadius"], G["housingInnerRadius"]]
    points = [radial(x, r, start + PI*j/count, Y) for r in radii for x in xs for j in range(stride)]
    layer = stride * len(xs)
    openings = {(i, j) for i in (1, 3) for j in range(14, 52) if j % 7 in (0, 1, 2, 3)}
    faces, smooth, caps = [], [], []
    for i in range(len(xs)-1):
        for j in range(count):
            if (i, j) in openings:
                continue
            corners = [i*stride+j, (i+1)*stride+j, (i+1)*stride+j+1, i*stride+j+1]
            smooth.extend((len(faces), len(faces)+1))
            faces.extend((tuple(corners), tuple(v+layer for v in reversed(corners))))
            neighbors = [(i, j-1), (i+1, j), (i, j+1), (i-1, j)]
            for edge, (u, v) in enumerate(neighbors):
                if 0 <= u < len(xs)-1 and 0 <= v < count and (u, v) not in openings:
                    continue
                a, b = corners[edge], corners[(edge+1) % 4]
                if v < 0 or v >= count or (u, v) in openings:
                    caps.append(len(faces))
                faces.append((a, b, b+layer, a+layer))
    surface(key, "Ventilated steel shell", points, faces, cast, smooth, caps)
    for x in (-.052, .033):
        sleeve(key, "Rolled shell lip", (x-.0012, x+.0012), .0290, .0312, machine,
               Y, start, PI, 48, .00028)


for part in DATA["partIds"]:
    if not part.startswith("bearing-"):
        group(part)

for key in ("housing", "endbell-front", "endbell-rear", "magnet-n", "magnet-s",
            "brush-holder-positive", "brush-holder-negative", "load-housing"):
    group(key + "--cover", groups[key])

vented_shell("housing", PI)
vented_shell("housing--cover", 0)
block("housing", "Inset serial plate", (-.009, Y+.009, -.0291), (.055,.008,.0011), resin)
for key, span in (("endbell-rear", G["rearEndbellX"]), ("endbell-front", G["frontEndbellX"])):
    for piece, start in ((key, PI), (key+"--cover", 0)):
        sleeve(piece, "Cast end bell", span, G["bearingOuterRadius"], .030, machine, Y, start, PI, 48, .00042)
        lip = span[0] if key.endswith("rear") else span[1]
        sleeve(piece, "Bearing seat register", (lip-.0007, lip+.0007), .007, .012, steel, Y, start, PI, 48, .00018)
        for i in range(2):
            position = radial(lip, .0245, start + PI/4 + PI*i/2, Y)
            bolt(piece, position)

for key, angle, mat in (("magnet-n", 0, north), ("magnet-s", PI, south)):
    half = G["magnetArcRad"] / 2
    start = angle - half if angle == 0 else angle
    for piece, a in ((key, start), (key+"--cover", angle if angle == 0 else angle-half)):
        sleeve(piece, "Segmented ceramic pole", G["magnetX"], G["magnetInnerRadius"],
               G["magnetOuterRadius"], mat, Y, a, half, 32, .00022)
        for x in (-.022, .022):
            sleeve(piece, "Pole shoe key", (x-.0008, x+.0008), .0274, .028, machine, Y, a, half, 24)

left, right = G["shaftX"]
solid("shaft", "Ground rotor shaft", ((left+right)/2,0,0), G["shaftRadius"], right-left, steel, sides=48, chamfer=.00018)
for x in (-.052, .031):
    sleeve("shaft", "Thrust washer", (x-.0006,x+.0006), .003, .0048, bronze, bevel=.0001)
sleeve("armature-core", "Lamination bore", G["coreX"], .003, G["coreHubRadius"], laminate)

for index, coil in enumerate(G["coils"]):
    axis = coil["axisRad"]
    block("armature-core", "Lamination tooth web", (0,.0125,0), (.040,.012,.006), laminate, rotation=axis)
    for layer in range(27):
        x = -.0193 + layer*.001485
        sleeve("armature-core", "Individual silicon-steel lamination", (x-.00069,x+.00069),
               .018, G["coreOuterRadius"], steel if layer % 3 == 0 else laminate,
               start=axis-PI/6, sweep=PI/3, segments=10, bevel=.00007)
    for sign in (-1, 1):
        block("slot-insulation", "Folded slot liner", (0,.0125,sign*.00345), (.042,.0115,.0005), mika, rotation=axis)
        block("slot-insulation", "Slot liner flange", (sign*.0206,.0125,0), (.0005,.0115,.0074), mika, rotation=axis)
    varnish = metal("Enamelled " + coil["id"], coil["color"][1:], .60, .28, .48)
    wire(coil["id"], "Continuous wound turn pack", DATA["windings"][index], .00028, varnish, .00085)
    for route in DATA["coilLeads"]:
        if route["coilId"] == coil["id"]:
            wire(coil["id"], route["id"], route["points"], route["radiusM"], varnish)

sleeve("commutator-hub", "Moulded mica barrel", (-.0495,-.0325), .003, G["commutatorHubRadius"], resin, bevel=.0002)
for i, angle in enumerate(G["segmentCentersRad"]):
    key = f"segment-{i}"
    arc = G["segmentArcRad"]
    sleeve(key, "Copper commutator shoe", G["commutatorX"], G["commutatorHubRadius"],
           G["commutatorRadius"], copper, start=angle-arc/2, sweep=arc, segments=40)
    for sign in (-1, 1):
        sleeve(key, "Copper winding hook", (-.03435,-.03325), .0088, .01035,
               copper, start=angle+sign*PI/9-.035, sweep=.07, segments=4)

for side, beta in G["brushAnglesRad"].items():
    sign, color, z = (1, red, .040) if side == "positive" else (-1, blue, .025)
    key = "brush-" + side
    x = G["brushCenterX"]
    width, arc = G["brushWidthX"], G["brushArcRad"]
    sleeve(key, "Curved graphite contact", (x-width/2,x+width/2), G["commutatorRadius"],
           G["brushOuterRadius"], carbon, Y, beta-arc/2, arc, 12)
    sleeve(key, "Brush braid backing", (x-.0032,x+.0032), .0179, .01835,
           bronze, Y, beta-arc*.4, arc*.8, 10)
    guide = DATA["brushGuide"]
    holder = "brush-holder-" + side
    for direction in (-1, 1):
        piece = holder if direction < 0 else holder+"--cover"
        block(piece, "Guide side", (x+direction*guide["sideCenterXM"], Y, sign*guide["centerRadiusM"]),
              (guide["wallThicknessM"],guide["outerHeightYM"],guide["lengthM"]), resin, .00005)
        block(piece, "Guide deck", (x,Y+direction*guide["roofCenterYM"],sign*guide["centerRadiusM"]),
              (guide["outerWidthXM"],guide["wallThicknessM"],guide["lengthM"]), resin, .00005)
    block(holder, "Insulated holder foot", (-.053,Y,sign*.023), (.006,.011,.018), resin)
    block(holder, "Brush spring seat", (x,Y,sign*.027), (.012,.008,.003), resin)
    points = [(x+.00125*math.cos(t*TAU/20),Y+.00125*math.sin(t*TAU/20),sign*(.018+.007*t/100))
              for t in range(101)]
    wire("brush-spring-"+side, "Helical spring steel", points, .00022, steel)
    key = "terminal-" + side
    solid(key, "Insulated terminal collar", (-.094,G["supplyTopY"]+.002,z), .0023, .004, color, "y", chamfer=.0002)
    solid(key, "Knurled binding post", (-.094,G["terminalContactY"],z), .0009, .0045, bronze, "y", 12, .0001)
    wire("lead-"+side, "Insulated flexible output lead", DATA["externalLeads"][side], .00105, color, .003)

for x in (.052, .062):
    sleeve("coupling", "Machined coupling jaw", (x-.003,x+.003), .003, .008, machine, bevel=.00043)
    bolt("coupling", (x,.008,0), .00125, "y")
sleeve("coupling", "Elastomer spider", (.055,.059), .0032, .0075, rubber, bevel=.00012)
for name, span, radius, mat in (("Dynamometer shaft", G["loadShaftX"], .003, steel),
                               ("Inertia drum", G["loadRotorX"], G["loadRotorRadius"], laminate)):
    solid("load-rotor", name, ((span[0]+span[1])/2,0,0), radius, span[1]-span[0], mat, chamfer=.00024)
for x in (.075,.095):
    sleeve("load-rotor", "Dynamometer rim", (x-.0007,x+.0007), .012, .0243, machine, bevel=.0002)
for x in (.079,.083,.087,.091):
    sleeve("load-rotor", "Circumferential witness turn", (x-.00025,x+.00025), .0239, .02405, cast, segments=48)
block("load-rotor", "Tachometer witness key", (.085,.0244,0), (.018,.001,.003), bronze)

for key, start in (("load-housing", PI), ("load-housing--cover", 0)):
    sleeve(key, "Load module hood", G["loadHousingX"], .026, G["loadHousingRadius"], enamel, Y, start, PI, 52, .0003)
    for x in (.072,.104):
        sleeve(key, "Load module end plate", (x-.0025,x+.0025), .007, .030, machine, Y, start, PI, 42, .00025)
for x in (.072,.104):
    sleeve("load-housing", "Output bearing boss", (x-.0025,x+.0025), .003, .007, steel, Y, bevel=.0002)
    block("load-housing", "Load pedestal", (x,.030,-.007), (.012,.027,.043), enamel, .0012)
    block("load-housing", "Machined load foot", (x,.019,-.007), (.018,.004,.060), machine)
    for z in (-.031,.018):
        bolt("load-housing", (x,.022,z), orientation="y")
for x in (-.046,.024):
    block("motor-mount", "Motor pedestal", (x,.028,-.008), (.011,.023,.045), enamel,.0012)
    sleeve("motor-mount", "Motor cradle", (x-.0055,x+.0055), .030, .035, enamel, Y, PI/2, PI, 36,.00045)
    block("motor-mount", "Cradle foot", (x,.019,-.008), (.025,.004,.057), machine)
    for z in (-.031,.016):
        bolt("motor-mount", (x,.022,z), orientation="y")

block("test-base", "Bead-blasted bench extrusion", (.004,.009,-.005), (.260,.010,.130), machine, .00175)
block("test-base", "Anodized instrument deck", (.004,.0155,-.005), (.254,.003,.124), cast, .001)
for z in (-.067,.057):
    for y in (.0075,.010):
        block("test-base", "Linear extrusion slot", (.004,y,z), (.239,.00075,.0015), resin, .0001)
for x in (-.100,.105):
    for z in (-.052,.044):
        solid("test-base", "Anti-slip isolator", (x,.002,z), .010,.004,rubber,"y",chamfer=.0006)
        bolt("test-base", (x,.018,z), orientation="y")
block("test-base", "Supply extrusion", (-.094,.027,.020), (.045,.021,.043), resin,.0018)
block("test-base", "Supply faceplate", (-.094,.027,.041), (.041,.016,.002), cast,.0008)
block("test-base", "Supply terminal deck", (-.094,.0385,.020), (.046,.002,.044), machine,.00045)
for z in (.025,.040):
    solid("test-base", "Supply insulator", (-.094,.040,z), .0032,.002,resin,"y",chamfer=.0002)
marking("test-base", "Bench identification", "MOTOR LAB", (.066,.012,.0601), .0055)
marking("test-base", "Supply identification", "DC  /  0-12 V", (-.094,.027,.04205), .0039)
marking("test-base", "Deck scale", "PMDC  /  TEST BENCH", (.017,.01705,.052), .0035, True)

# The web renderer binds these shared X-axis assets to each bearing assembly.
# The Blender file also places complete linked bearing assemblies on the bench.
for key in ("bearing-inner-race", "bearing-outer-race", "bearing-cage", "bearing-ball", "bearing-bar"):
    group(key)
for kind in ("inner", "outer"):
    rev("bearing-"+kind+"-race", "Ground raceway", [(p["x"],p["r"]) for p in DATA[kind+"Race"]], steel, segments=96)
sleeve("bearing-inner-race", "Race witness", (G["bearingLength"]/2+.000003,G["bearingLength"]/2+.000009),
       .00332,.00378,blue,start=-.024,sweep=.048,segments=3)
for sign in (-1,1):
    low = sign*B["cageHalfSpacingM"]-B["cageRingThicknessM"]/2
    sleeve("bearing-cage", "Pressed cage ring", (low,low+B["cageRingThicknessM"]), .00480,.00520,bronze,segments=48)
solid("bearing-bar", "Cage separator pin", (0,0,0), B["cageBarRadiusM"], B["cageHalfSpacingM"]*2, bronze, sides=10)
bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=B["ballRadiusM"])
ball = bpy.context.object
ball.name = "Inspection stripe on bearing ball"
ball.parent = groups["bearing-ball"]
ball.data.materials.append(steel)
colors = ball.data.color_attributes.new(name="COLOR_0", type="FLOAT_COLOR", domain="POINT")
for v in ball.data.vertices:
    stripe = abs(v.co.z) < B["ballRadiusM"]*.13
    colors.data[v.index].color = (.105,.22,.30,1) if stripe else (.75,.82,.88,1)
for face in ball.data.polygons:
    face.use_smooth = True
pieces["bearing-ball"].append(ball)


def bake(key):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in pieces[key]:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = pieces[key][0]
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = key + "--surface"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return obj


baked = {key: bake(key) for key in pieces}
# Add authoring-only assembly instances so the source opens as a complete bench.
rotor = group("Rotor assembly")
rotor.location = xyz((0,Y,0))
rotating = ["shaft", "armature-core", "slot-insulation", "coil-a", "coil-b", "coil-c",
            "commutator-hub", "segment-0", "segment-1", "segment-2", "coupling", "load-rotor"]
for key in rotating:
    groups[key].parent = rotor
bearings = bpy.data.collections.new("Bearing assembly instances")
scene.collection.children.link(bearings)


def bearing_instance(key, position, angle):
    obj = baked[key].copy()
    obj.name = key + " instance"
    bearings.objects.link(obj)
    obj.parent = None
    obj.location = xyz(position)
    obj.rotation_euler.x = angle


for x in G["bearingCentersX"]:
    for key in ("bearing-inner-race", "bearing-outer-race", "bearing-cage"):
        bearing_instance(key, (x,Y,0), 0)
    for i in range(B["ballCount"]):
        theta = TAU*i/B["ballCount"]
        bearing_instance("bearing-ball", radial(x,B["pitchRadiusM"],theta,Y), 0)
        bearing_instance("bearing-bar", radial(x,B["pitchRadiusM"],theta+PI/B["ballCount"],Y), 0)

for key in groups:
    if key.endswith("--cover") or key in ("bearing-inner-race","bearing-outer-race","bearing-cage","bearing-ball","bearing-bar"):
        groups[key].hide_viewport = True
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == "VIEW_3D":
            area.spaces.active.region_3d.view_distance = .37
            area.spaces.active.region_3d.view_location = xyz((0,.045,0))
            area.spaces.active.region_3d.view_rotation = Quaternion((.876,.46,.072,.125)).normalized()
            area.spaces.active.shading.color_type = "MATERIAL"

source = ROOT / "assets"
public = ROOT / "public/models"
source.mkdir(exist_ok=True)
public.mkdir(parents=True, exist_ok=True)
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(source / "motor-bench.blend"), compress=True)

# Export part geometry in the same local frames as the runtime nodes.
for key in rotating:
    groups[key].parent = None
for node in groups.values():
    node.hide_viewport = False
bpy.ops.object.select_all(action="DESELECT")
for key, obj in baked.items():
    groups[key].select_set(True)
    obj.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(public / "motor-bench.glb"), export_format="GLB",
                          use_selection=True, export_apply=True, export_texcoords=False,
                          export_animations=False, export_cameras=False, export_lights=False,
                          export_vertex_color="ACTIVE")
