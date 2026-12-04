"""Replay STEP1 recipes in source millimetres. Run in a time-limited native process."""
import ast
import math
import operator
import time

import FreeCAD as App
import Part
from edge_finish import select_edge

V = App.Vector
FUN = {k: getattr(math, k) for k in ('sin','cos','tan','sqrt','exp','log','acos','asin','atan','atan2','pow')}
FUN['abs'] = abs
BIN = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
       ast.Div: operator.truediv, ast.Pow: math.pow}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(x, limit=1e6):
    require(type(x) in (float, int) and abs(x) <= limit, 'Expected finite number within range')
    return float(x)


def vector(x, n=3):
    require(isinstance(x, (list, tuple)) and len(x) == n, 'Invalid coordinate dimension')
    return V(*map(number, x))


def positive(value):
    length = number(value)
    require(length > 1e-6, 'Positive dimension required')
    return length


def expression(source):
    require(isinstance(source, str) and 0 < len(source) <= 256, 'Invalid expression length')
    tree = ast.parse(source.replace('^', '**'), mode='eval')
    require(sum(1 for _ in ast.walk(tree)) <= 96, 'Expression too complex')

    def calc(node, t):
        sub = lambda arg: calc(arg, t)
        if isinstance(node, ast.Constant):
            value = node.value
        elif isinstance(node, ast.Name) and node.id in ('t','pi','e'):
            value = dict(t=t, pi=math.pi, e=math.e)[node.id]
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            value = sub(node.operand) * (-1 if isinstance(node.op, ast.USub) else 1)
        elif isinstance(node, ast.BinOp) and type(node.op) in BIN:
            value = BIN[type(node.op)](sub(node.left), sub(node.right))
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
              and node.func.id in FUN and not node.keywords and len(node.args) <= 2):
            value = FUN[node.func.id](*map(sub, node.args))
        else:
            raise ValueError('Unsupported equation syntax')
        return number(value, 1e15)
    return lambda t: number(calc(tree.body, t))


def samples(c):
    n = c.get('samples', 65)
    require(type(n) is int and 4 <= n <= 512, 'Use 4 to 512 samples')
    lo, hi = number(c.get('t0', 0)), number(c.get('t1', 1))
    require(lo != hi, 'Empty parameter interval')
    funcs = [expression(c.get(k, '0')) for k in 'xyz']
    return [V(*(f(lo+(hi-lo)*i/(n-1)) for f in funcs)) for i in range(n)]


def spline(points):
    closed = (points[-1]-points[0]).Length < 1e-7
    require(all((a-b).Length > 1e-7 for a,b in zip(points, points[1:])), 'Repeated curve samples')
    curve = Part.BSplineCurve()
    curve.interpolate(Points=points[:-1] if closed else points, PeriodicFlag=closed)
    return curve.toShape()


def rounded_profile(world, width, height, radius, slot=False):
    tangent = radius / math.sqrt(2)
    def point(x, y):
        return world(V(x, y, 0))
    def line(a, b):
        return Part.makeLine(point(*a), point(*b))
    def arc(a, mid, b):
        return Part.Arc(point(*a), point(*mid), point(*b)).toShape()

    x = width - radius
    bottom = (radius, 0)
    right = (x, 0)
    top = (x, height)
    left = (radius, height)
    if slot:
        return Part.Wire([line(bottom, right), arc(right, (width, radius), top),
                          line(top, left), arc(left, (0, radius), bottom)])
    y = height - radius
    edges = [
        line(bottom, right),
        arc(right, (x + tangent, radius - tangent), (width, radius)),
        line((width, radius), (width, y)),
        arc((width, y), (x + tangent, y + tangent), top),
        line(top, left),
        arc(left, (radius - tangent, y + tangent), (0, y)),
        line((0, y), (0, radius)),
        arc((0, radius), (radius - tangent, radius - tangent), bottom),
    ]
    return Part.Wire(edges)


def sketch(o):
    origin = vector(o.get('origin',[0,0,0]))
    x,y = {'XY':(V(1,0,0),V(0,1,0)), 'XZ':(V(1,0,0),V(0,0,1)),
           'YZ':(V(0,1,0),V(0,0,1))}[o.get('plane','XY')]
    world = lambda p: origin+x*p.x+y*p.y
    kind = o['kind']
    if kind == 'circle':
        r = positive(o['radius'])
        wire = Part.Wire([Part.makeCircle(r,origin,x.cross(y))])
    elif kind == 'ellipse':
        a, b = positive(o['radiusX']), positive(o['radiusY'])
        if a == b:
            edge = Part.makeCircle(a, origin, x.cross(y))
        else:
            major, minor = (x*a, y*b) if a > b else (y*b, -x*a)
            edge = Part.Ellipse(origin + major, origin + minor, origin).toShape()
        wire = Part.Wire([edge])
    elif kind in ('rounded-rectangle', 'slot'):
        w, h = positive(o['width']), positive(o['height'])
        if kind == 'slot':
            require(w - h > 1e-6, 'Slot length must exceed its width')
            wire = rounded_profile(world, w, h, h/2, slot=True)
        else:
            r = positive(o['radius'])
            require(min(w, h) - 2*r > 1e-6, 'Corner radius must be less than half each side')
            wire = rounded_profile(world, w, h, r)
    elif kind == 'equation':
        points = samples(o['curve'])
        require(all(abs(p.z)<1e-8 for p in points), 'Profile requires local z=0')
        wire = Part.Wire([spline(list(map(world,points)))])
    else:
        if kind == 'rectangle':
            w,h = positive(o['width']),positive(o['height'])
            pts = [[0,0],[w,0],[w,h],[0,h]]
        elif kind == 'regular-polygon':
            radius = positive(o['radius'])
            sides = o['sides']
            require(type(sides) is int and 3 <= sides <= 128, 'Use 3 to 128 sides')
            pts = [[radius*math.cos(math.tau*i/sides), radius*math.sin(math.tau*i/sides)]
                   for i in range(sides)]
        else:
            require(kind == 'polygon', 'Unknown sketch type')
            pts = o['points']
        require(3 <= len(pts) <= 512, 'Expected 3 to 512 vertices')
        points = [world(vector(p,2)) for p in pts]
        if (points[-1]-points[0]).Length > 1e-7:
            points.append(points[0])
        wire = Part.makePolygon(points)
    require(wire.isClosed(), 'Profile must close')
    face = Part.Face(wire)
    require(face.Area > 1e-12, 'Empty profile')
    if face.normalAt(0,0).dot(x.cross(y)) < 0:
        face.reverse()
    return face


def primitive(o):
    origin = vector(o.get('origin', [0, 0, 0]))
    kind = o['kind']
    if kind in ('box', 'wedge'):
        w, d, h = (positive(o[key]) for key in ('width', 'depth', 'height'))
        if kind == 'box':
            return Part.makeBox(w, d, h, origin)
        # Open CASCADE tapers its wedge along local Y. Map that axis to world Z.
        wedge = Part.makeWedge(0, 0, 0, 0, 0, w, h, d, d, 0)
        wedge.rotate(V(0, 0, 0), V(1, 0, 0), 90)
        wedge.translate(origin + V(0, d, 0))
        return wedge
    r = positive(o['radius'])
    if kind == 'sphere':
        return Part.makeSphere(r, origin)
    if kind == 'torus':
        tube = positive(o['tubeRadius'])
        require(r - tube > 1e-6, 'Major radius must exceed the tube radius')
        return Part.makeTorus(r, tube, origin)
    h = positive(o['height'])
    if kind == 'cylinder':
        return Part.makeCylinder(r, h, origin)
    require(kind == 'cone', 'Unknown solid primitive')
    top = number(o.get('topRadius', 0))
    require(top == 0 or top > 1e-6, 'Top radius must be zero or a positive dimension')
    require(top != r, 'Use a cylinder when both radii are equal')
    return Part.makeCone(r, top, h, origin)


def consists_of(shape, kinds):
    if shape.ShapeType in kinds:
        return True
    return shape.ShapeType == 'Compound' and all(
        consists_of(child, kinds) for child in shape.childShapes()
    )


def solidify(shape):
    require(shape.Faces and consists_of(shape, ('Face', 'Shell')),
            'Select an object made only of shell faces')
    count = len(shape.Faces)
    if shape.ShapeType != 'Shell' or not shape.isClosed():
        shape.sewShape()
    shells = shape.Shells
    require(len(shells) == 1 and len(shells[0].Faces) == count and shells[0].isClosed()
            and shells[0].isValid(), 'Sewing must produce one valid closed shell')
    result = Part.makeSolid(shells[0])
    if result.Volume < 0:
        result.reverse()
    result.check(True)
    return result


def section_metadata(item):
    """Object-local native bounds and local-to-source matrix in Three.js order."""
    frame = item.get('_frame', App.Placement())
    local = item['shape'].copy()
    local.Placement = frame.inverse().multiply(local.Placement)
    b = local.optimalBoundingBox(False, False)
    m = frame.toMatrix().A
    return dict(sectionFrame=[m[4*r+c] for c in range(4) for r in range(4)],
                sectionBounds=[b.XMin,b.YMin,b.ZMin,b.XMax,b.YMax,b.ZMax])


def geometry(d,o):
    op = o['op']
    get = lambda key: d[o[key]]['shape'].copy()
    if op == 'sketch':
        return sketch(o)
    if op == 'curve':
        return spline(samples(o['curve']))
    if op == 'ruled':
        return Part.makeRuledSurface(*(spline(samples(o[k])) for k in ('a','b')))
    if op == 'duplicate':
        return get('source')
    if op == 'primitive':
        return primitive(o)
    if op == 'edge-finish':
        shape = get('id')
        require(shape.ShapeType == 'Solid', 'Choose an edge on a single solid')
        edge = select_edge(shape, o.get('edge'))
        amount = positive(o.get('amount'))
        builders = {'fillet': shape.makeFillet, 'chamfer': shape.makeChamfer}
        require(o.get('kind') in builders, 'Choose Fillet or Chamfer')
        try:
            result = builders[o['kind']](amount, [edge])
        except Exception as error:
            raise ValueError('The finish could not be built. Try a smaller value or another edge.') from error
        if not result.isNull() and result.ShapeType == 'Compound' and len(result.Solids) == 1 and consists_of(result, ('Solid',)):
            result = result.Solids[0]
        require(not result.isNull() and result.ShapeType == 'Solid' and result.isValid() and result.Volume > 0,
                'The finish did not produce a valid solid')
        return result
    if op == 'solidify':
        faces = o.get('faces', [])
        require(type(faces) is list and len(faces) <= 255 and all(
            type(key) is str and key in d and key != o['id'] for key in faces
        ) and len(set(faces)) == len(faces), 'Choose distinct additional surface objects')
        target = get('id')
        shape = Part.makeCompound([target, *(d[key]['shape'].copy() for key in faces)]) if faces else target
        return solidify(shape)
    if op in ('union', 'subtract', 'intersect'):
        require(o['id'] != o['tool'], 'Select two different solids')
        target, tool = get('id'), get('tool')
        require(all(s.Solids and consists_of(s, ('Solid', 'CompSolid')) for s in (target, tool)),
                'Select two solids')
        combine = {'union': target.fuse, 'subtract': target.cut, 'intersect': target.common}[op]
        result = combine(tool).removeSplitter()
        require(consists_of(result, ('Solid', 'CompSolid')), 'Boolean must produce only solid geometry')
        return result
    if op == 'revolve':
        origin = vector(o.get('origin',[0,0,0]))
        axis = vector(o.get('axis',[0,0,1]))
        angle = number(o.get('angle',360),360)
        require(axis.Length > 1e-9, 'Zero rotation axis')
    require(op in ('extrude','cut','revolve'), 'Unknown operation')
    face = get('profile')
    require(face.ShapeType == 'Face' and isinstance(face.Surface, Part.Plane), 'Select a planar profile')
    if op == 'revolve':
        require(abs(angle)>1e-7, 'Zero sweep')
        return face.revolve(origin,axis,angle)
    depth = number(o['depth'])
    require(abs(depth)>1e-7, 'Zero depth')
    tool = face.extrude(face.normalAt(0,0)*depth)
    if op == 'extrude':
        return tool
    require(o.get('target',o['id']) == o['id'], 'Cut must replace target')
    target = get('id')
    result = target.cut(tool)
    require(result.Volume < target.Volume, 'Cut removed no material')
    return result


def replay(base, operations):
    require(len(operations)<=256, 'Too many operations')
    deadline = time.monotonic()+60
    d = {k:dict(v) for k,v in base.items()}
    sizes = {k: len(v["shape"].Edges)+len(v["shape"].Faces) for k,v in d.items()}
    for i,o in enumerate(operations):
        try:
            op,k = o['op'],o['id']
            require(isinstance(k,str) and 0<len(k)<=128, 'Invalid object ID')
            edit = op in ('rename','delete','transform','cut','material',
                          'solidify','union','subtract','intersect','edge-finish')
            require((k in d)==edit, 'Missing target or duplicate ID')
            if op == 'delete':
                del d[k], sizes[k]
                continue
            name = o.get('name',d.get(k,{}).get('name',k))
            require(isinstance(name,str) and name.strip() and len(name)<=256, 'Invalid name')
            if op == 'material':
                material = o.get('material')
                d[k].setdefault('_baseMaterial', d[k].get('material'))
                d[k].setdefault('originalMaterial', d[k].get('material'))
                if material is not None:
                    require(isinstance(material, dict) and set(material) == {'name','densityKgM3'}, 'Material requires a name and density')
                    density = number(material['densityKgM3'])
                    require(density > 0 and isinstance(material['name'],str) and 0 < len(material['name']) <= 160, 'Invalid material')
                    material = dict(material, provenance='Assigned in mech Step', properties={})
                else:
                    material = d[k]['_baseMaterial']
                d[k]['material'] = material
                continue
            if op == 'rename':
                d[k]['name'] = name
                continue
            if op == 'transform':
                axis = vector(o.get('axis',[0,0,1]))
                require(axis.Length > 1e-9, 'Zero rotation axis')
                delta = App.Placement(vector(o.get('translation',[0,0,0])),
                                      App.Rotation(axis,number(o.get('angle',0),360)),
                                      vector(o.get('origin',[0,0,0])))
                s = d[k]['shape'].copy()
                s.Placement = delta.multiply(s.Placement)
                d[k]['_frame'] = delta.multiply(d[k].get('_frame',App.Placement()))
            else:
                s = geometry(d,o)
            promoted = (not edit and op != 'duplicate' and s.ShapeType == 'Shell' and s.isClosed())
            if promoted:
                s = solidify(s)
            require(not s.isNull() and s.isValid(), 'Invalid resulting geometry')
            b = s.BoundBox
            for v in (b.XMin,b.YMin,b.ZMin,b.XMax,b.YMax,b.ZMax):
                number(v)
            solid = promoted or op in ('cut','extrude','revolve','primitive','solidify','union','subtract','intersect')
            if solid:
                require(s.Solids and s.Volume>0, 'Expected nonempty solid')
            prev = d.get(o['source'] if op=='duplicate' else k,{})
            if solid:
                kind = 'solid'
            elif edit or op == 'duplicate':
                kind = prev.get('kind','solid')
            else:
                kind = {'ruled':'surface','curve':'curve','sketch':'sketch'}[op]
            d[k] = dict(prev,name=name,shape=s,kind=kind)
            sizes[k] = len(s.Edges)+len(s.Faces)
            if op == 'solidify':
                for key in o.get('faces', []):
                    del d[key], sizes[key]
            require(len(d)<=10000 and sum(sizes.values())<=100000,'Topology limit exceeded')
            require(time.monotonic()<deadline,'Replay timeout')
        except Exception as exc:
            raise ValueError(f'Operation {i+1}: {exc}') from exc
    return d


