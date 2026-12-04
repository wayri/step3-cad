"""FreeCAD solid builder for explicit, locally staged KiCad inputs."""
import hashlib
import json
import math
from pathlib import Path
import sys

import FreeCAD as App
import Part

V = App.Vector
X, Y, Z = V(1,0,0), V(0,1,0), V(0,0,1)


def read(path):
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    json.dumps(value, allow_nan=False)
    return value


def positive(x):
    if isinstance(x, bool) or not math.isfinite(x) or x <= 0:
        raise ValueError("Expected positive finite dimension")
    return x


def mapped(root, name):
    path = Path(name)
    if path.anchor or ".." in path.parts or ":" in name:
        raise ValueError("Expected contained model path")
    path = (root / path).resolve()
    path.relative_to(root)
    if path.suffix.lower() not in (".stp", ".step"):
        raise ValueError("Only staged STEP models supported")
    return path


def prism(points, t):
    vertices = [V(x,y,0) for x,y in points]
    if vertices[-1] != vertices[0]:
        vertices.append(vertices[0])
    face = Part.Face(Part.makePolygon(vertices))
    if not face.isValid():
        raise ValueError("Invalid outline")
    return face.extrude(V(0,0,-t))


def drill(d, t):
    a,b = map(positive,d["size"])
    r, span = min(a,b)/2, abs(a-b)
    h = t+2
    if span:
        s = span/2
        p,q,u,v = V(-s,-r,0),V(s,-r,0),V(s,r,0),V(-s,r,0)
        wire = Part.Wire([Part.makeLine(p,q),Part.Arc(q,V(s+r,0,0),u).toShape(),
                          Part.makeLine(u,v),Part.Arc(v,V(-s-r,0,0),p).toShape()])
        tool = Part.Face(wire).extrude(V(0,0,h))
        tool.rotate(V(), Z, d["angle"] + (90 if b>a else 0))
    else:
        tool = Part.makeCylinder(r,h)
    tool.translate(V(*d["xy"],-t-1))
    return tool


def place(shape, c, m, t):
    result = shape.copy()
    scale = list(map(positive,m["scale"]))
    if scale != [1,1,1]:
        matrix = App.Matrix()
        matrix.scale(V(*scale))
        result = result.transformGeometry(matrix)
    for axis,angle in zip((X,Y,Z),m["rotation"],strict=True):
        result.rotate(V(),axis,-angle)
    result.translate(V(*m["offset"]))
    bottom = c["side"] == "bottom"
    if bottom:
        result.rotate(V(),X,180)
    result.rotate(V(),Z,c["angle"])
    result.translate(V(*c["xy"],-t if bottom else 0))
    return result


def solids(shape):
    parts = shape.Solids
    if not parts or not shape.isValid() or any(s.Volume <= 0 for s in parts):
        raise ValueError("Invalid or empty solid geometry")
    if sum(len(s.Faces) for s in parts) != len(shape.Faces):
        raise ValueError("Model contains non-solid faces")
    return parts


def build(folder):
    root = Path(folder).resolve()
    data = read(root/"extract.json")
    def optional(name):
        path = root/name
        return read(path) if path.exists() else {}
    paths = {key:mapped(root,val) for key,val in optional("models.json").items()}
    options = optional("options.json")
    height = options.get("proxyHeightMm")
    if height is not None:
        positive(height)
    include = options.get("includeDnp",False)
    if type(include) is not bool or set(options)-{"proxyHeightMm","includeDnp"}:
        raise ValueError("Unsupported PCB options")
    t = positive(data["thickness"])
    shapes, owners, cache = [], [], {}
    warnings = data["warnings"]
    warnings.extend(["Substrate only. Copper, plating, masks and silkscreen omitted.",
                     "Edge.Cuts arcs polygonized by KiCad. Board max error is a setting, not a measured deviation.",
                     "Imported solids and placement require review. Full clearance is unverified."])
    def add(parts, kind, source, c=None, digest=None):
        for index,part in enumerate(parts):
            owners.append(dict(kind=kind,source=source,sha256=digest,sourceSolid=index,
                               solidIndex=len(shapes),uuid=c["uuid"] if c else None,
                               ref=c["ref"] if c else "PCB",side=c["side"] if c else None,
                               dnp=c["dnp"] if c else False))
            shapes.append(part)
    tools = [drill(d,t) for d in data["drills"]]
    for outline in data["outlines"]:
        board = prism(outline["outer"],t)
        cuts = [prism(h,t) for h in outline["holes"]] + tools
        if cuts:
            board = board.cut(cuts)
        add(solids(board),"board",data["source"],digest=data["sha256"])
    if not shapes:
        raise ValueError("No board geometry")
    for c in data["components"]:
        if c["side"] not in ("top","bottom"):
            raise ValueError("Unknown side")
        if c["dnp"] and not include:
            c["status"] = "excluded-dnp"
            continue
        loaded = failed = 0
        for m in c["models"]:
            name = m["source"]
            if not m["show"]:
                m["status"] = "hidden"
                continue
            path = paths.get(name)
            if not path or not path.is_file():
                m["status"] = "missing"
                failed += 1
                continue
            try:
                if path not in cache:
                    cache[path] = (Part.read(str(path)),hashlib.sha256(path.read_bytes()).hexdigest())
                shape,digest = cache[path]
                add(solids(place(shape,c,m,t)),"model",name,c,digest)
                m.update(status="loaded",sha256=digest,asset=path.relative_to(root).as_posix())
                loaded += 1
            except Exception as exc:
                m.update(status="invalid",error=str(exc))
                failed += 1
        c["status"] = ("partial" if failed else "loaded") if loaded else "missing"
        if not loaded and height and c["padBounds"]:
            x,y,right,back = c["padBounds"]
            if right>x and back>y:
                z = 0 if c["side"]=="top" else -t-height
                add([Part.makeBox(right-x,back-y,height,V(x,y,z))],"proxy","assumed pad bounds",c)
                c["status"] = "proxy"
        if c["status"] != "loaded":
            warnings.append(c["ref"]+" "+c["status"]+" (incomplete mechanical coverage)")
    compound = Part.makeCompound(shapes)
    compound.exportBrep(str(root/"geometry.brep"))
    compound.exportStep(str(root/"geometry.step"))
    restored = Part.read(str(root/"geometry.brep")).Solids
    if len(restored)!=len(shapes) or any((a.CenterOfMass-b.CenterOfMass).Length>1e-6
                                        or not math.isclose(a.Volume,b.Volume,rel_tol=1e-7)
                                        for a,b in zip(restored,shapes)):
        raise ValueError("BRep ownership round trip failed")
    data.update(owners=owners,options=options,fullClearanceVerified=False)
    (root/"owners.json").write_text(json.dumps(data,allow_nan=False),encoding="utf8")
    return data


if __name__ == "__main__":
    build(sys.argv[1])
