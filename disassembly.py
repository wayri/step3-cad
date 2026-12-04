"""Rigid sequential removal screening in source axes, mm. No elastic or mate solver."""
import math
from time import monotonic

import FreeCAD
import Part

V = FreeCAD.Vector
EPS = 1e-6
WORLD = ((1., 0., 0.), (0., 1., 0.), (0., 0., 1.))


class Limit(Exception):
    pass


def bounds(shape):
    b = shape.optimalBoundingBox(False, False)
    return ((b.XMin, b.XMax), (b.YMin, b.YMax), (b.ZMin, b.ZMax))


def interval(a, b, axis, travel):
    """Closed interval where moving and stationary bounding boxes can meet."""
    lo, hi = 0., travel
    for (x, y), (u, v), d in zip(a, b, axis):
        left, right = u-y-EPS, v-x+EPS
        if d == 0:
            if left > 0 or right < 0:
                return None
        else:
            p, q = left/d, right/d
            lo, hi = max(lo, min(p, q)), min(hi, max(p, q))
            if lo > hi:
                return None
    return lo, hi


def features(shape, origin, tick):
    found = []
    for index, face in enumerate(shape.Faces):
        tick()
        s = face.Surface
        if not isinstance(s, Part.Cylinder):
            continue
        u, v, w, z = face.ParameterRange
        uv = ((u+v)/2, (w+z)/2)
        p = face.valueAt(*uv)
        axis = s.Axis
        center = s.Center + axis * ((p-s.Center).dot(axis))
        inner = face.normalAt(*uv).dot(p-center) < 0
        span = abs(v-u)
        found.append(dict(type='hole' if inner else 'shaft', face=index,
                          confidence='medium' if span >= math.pi else 'low',
                          axis=list(axis), point=list(center-origin), radius=s.Radius,
                          length=abs(z-w), arcRadians=span, mates=[]))
        # A short open annular sector can be a retaining ring or an ordinary cutout.
        if inner and math.pi < span < 2*math.pi-.02 and abs(z-w) < s.Radius*.5:
            found.append(dict(type='clip', confidence='low', face=index, axis=list(axis),
                              reason='Thin open annular sector', mates=[]))
    return found


def hook_profiles(shape, tick):
    """Look for two consecutive reflex corners bounding a thin straight web."""
    for index, face in enumerate(shape.Faces):
        tick()
        if not isinstance(face.Surface, Part.Plane):
            continue
        wire = face.OuterWire
        if not all(isinstance(e.Curve, Part.Line) for e in wire.Edges):
            continue
        points = [v.Point for v in wire.OrderedVertexes]
        if len(points) < 8:
            continue
        normal = face.normalAt(0, 0)
        area = sum((p-points[0]).cross(q-points[0]).dot(normal)
                   for p, q in zip(points, points[1:]+points[:1]))
        if area < 0:
            points.reverse()
        for k, p in enumerate(points):
            tick()
            q = points[(k+1) % len(points)]
            arm = q-p
            if arm.Length <= EPS:
                continue
            inward = normal.cross(arm)/arm.Length
            if ((points[k-1]-p).dot(inward) >= -EPS or
                    (points[(k+2) % len(points)]-q).dot(inward) >= -EPS):
                continue
            mid = (p+q)*.5
            if (face.isInside(mid+inward*(arm.Length*.01), EPS, True)
                    and not face.isInside(mid+inward*(arm.Length*.25), EPS, True)):
                yield index, inward, Part.makeLine(p, q)


def directions(shape, found, tick):
    cylinders = [f for f in found if f['type'] in ('hole', 'shaft')]
    if cylinders:
        # A matched mounting line outranks incidental cross-drilling and fillets.
        def rank(f):
            return (bool(f['mates']), bool(f['mates']) and f['type'] == 'hole',
                    f['arcRadians'] >= math.pi, f['radius']*f['arcRadians']*f['length'])
        source = [max(cylinders, key=rank)['axis']]
    else:
        source = [f['axis'] for f in found if f['type'] == 'clip']
        for face in sorted(shape.Faces, key=lambda f: -f.Area):
            tick()
            if isinstance(face.Surface, Part.Plane):
                source.append(list(face.normalAt(0, 0)))
    axes = []
    for a in source:
        if not any(abs(V(*a).dot(V(*b))) > 1-1e-10 for b in axes):
            axes.extend([list(a), [-x for x in a]])
        if len(axes) >= 24:
            break
    return axes or [list(a) for d in reversed(WORLD) for a in (d, tuple(-x for x in d))]


def analyze(shapes, origin, *, max_seconds=600., max_pairs=60000, overrides=None, progress=None):
    if not math.isfinite(max_seconds) or max_seconds <= 0 or type(max_pairs) is not int or max_pairs <= 0:
        raise ValueError('Expected finite positive time and positive integer check budget')
    shapes = list(shapes)
    manual = {}
    if overrides is None:
        overrides = {}
    if not isinstance(overrides, dict) or len(overrides) > 128:
        raise ValueError('Expected at most 128 manual directions')
    for key, a in overrides.items():
        if (not isinstance(key, str) or not key.isascii() or not key.isdigit()
                or len(key) > 9 or str(int(key)) != key or int(key) >= len(shapes)
                or not isinstance(a, (list, tuple)) or len(a) != 3
                or not all(type(x) in (int, float) and math.isfinite(x) for x in a)):
            raise ValueError('Invalid component or direction')
        norm = math.hypot(*a)
        if not math.isfinite(norm) or norm <= 1e-12:
            raise ValueError('Invalid direction length')
        manual[int(key)] = [[x/norm for x in a]]
    deadline = monotonic()+max_seconds
    rows = [dict(id=i, features=[], candidates=[], status='unchecked', blockers=[])
            for i in range(len(shapes))]
    plan = []
    out = dict(parts=rows, plan=plan, fixed=None, checks=0, timedOut=False,
               pairLimitReached=False, complete=False, toleranceMm=EPS,
               samplesPerInterval=0, errors=[], sequential=True,
               limitation='Rigid translations only. Native solid overlap blocks motion. Tangency is allowed when resolved by the kernel. EPS pads bounds and distance proofs, not a manufacturing clearance. Features and coaxial matches are candidates only.')

    stage = 'Preparing geometry'
    next_report = 0.

    def tick(force=False):
        nonlocal next_report
        now = monotonic()
        if now >= deadline:
            out['timedOut'] = True
            raise Limit
        if progress and (force or now >= next_report):
            progress(dict(completed=len(plan), total=len(rows)-1, checks=out['checks'], stage=stage))
            next_report = now+.5

    def charge():
        tick()
        if out['checks'] >= max_pairs:
            out['pairLimitReached'] = True
            raise Limit
        out['checks'] += 1

    def probe(i, j, axis, t, distance=True):
        charge()
        moving = shapes[i].copy()
        moving.translate(V(*axis)*t)
        gap = moving.distToShape(shapes[j])[0] if distance else 0.
        # Boundary distance alone can miss a fully enclosed solid.
        common = moving.common(shapes[j])
        if not math.isfinite(gap) or not common.isValid() or not math.isfinite(common.Volume):
            raise ValueError('Indeterminate native intersection')
        tick()
        return bool(common.Solids), gap

    def boundary_sweep(i, j, axis, lo, hi):
        # Starting disjoint solids can only begin overlapping across a moving
        # boundary. Sweep outward-facing advancing planes over the window.
        # Axially translated cylindrical walls are tangent everywhere. Their
        # advancing rims are covered by adjacent caps or shoulder faces.
        # A separating contact may leave only an EPS-wide padded window.
        # Cover a superset so the kernel can construct a nondegenerate prism.
        hi = max(hi, lo+.001)
        direction = V(*axis)
        faces = []
        for face in shapes[i].Faces:
            tick()
            surface = face.Surface
            if isinstance(surface, Part.Plane):
                faces.append(face)
            elif isinstance(surface, Part.Cylinder):
                # Allow only roundoff in parallel axes, with a separate bound
                # on transverse drift over the entire candidate interval.
                sine = surface.Axis.cross(direction).Length
                if not (sine <= 1e-14 and sine*(hi-lo) <= EPS*1e-3):
                    return None
            else:
                return None
        if not faces:
            return None
        # Initial overlap was excluded before planning. No overlap is
        # possible before lo because the padded boxes are disjoint there.
        for face in faces:
            dot = face.normalAt(0, 0).dot(direction)
            if dot <= 0:
                continue
            if abs(dot) < 1e-9:
                return None
            if interval(bounds(face), boxes[j], axis, hi) is None:
                continue
            charge()
            f = face.copy()
            f.translate(direction*lo)
            prism = f.extrude(direction*(hi-lo))
            if not prism.Solids or not prism.isValid():
                return None
            common = prism.common(shapes[j])
            if not common.isValid() or not math.isfinite(common.Volume):
                return None
            if common.Solids:
                return True
        return False

    def continuous(i, j, axis, lo, hi):
        # A one-face closed spherical solid sweeps a capsule. Its center
        # segment must remain at least one radius from the obstacle boundary.
        # Initial containment is ruled out separately by solid intersection.
        if i in spheres and hi-lo > EPS:
            sphere = spheres[i]
            d = V(*axis)
            charge()
            line = Part.makeLine(sphere.Center+d*lo, sphere.Center+d*hi)
            gap = line.distToShape(shapes[j])[0]
            if not math.isfinite(gap):
                raise ValueError('Invalid capsule distance')
            if gap > sphere.Radius+EPS:
                return False
            if gap < sphere.Radius-EPS:
                return True
            return None
        swept = boundary_sweep(i, j, axis, lo, hi)
        if swept is not None:
            return swept
        mid = (lo+hi)/2
        hit, gap = probe(i, j, axis, mid)
        if hit or gap > (hi-lo)/2+EPS:
            return hit
        # Distance changes by at most the translation length. Every leaf
        # must have a separation certificate. Exhaustion never grants motion.
        stack = [(lo, mid, 1), (mid, hi, 1)]
        while stack:
            left, right, depth = stack.pop()
            center = (left+right)/2
            hit, gap = probe(i, j, axis, center)
            if hit:
                return True
            if gap > (right-left)/2+EPS:
                continue
            if depth >= 16 or right-left <= EPS:
                return None
            stack.extend([(left, center, depth+1), (center, right, depth+1)])
        return False

    if not rows:
        return out
    try:
        boxes = []
        volumes = []
        for shape in shapes:
            tick()
            if shape.ShapeType != 'Solid' or not shape.isValid():
                raise ValueError('Removal screening requires valid individual solids')
            boxes.append(bounds(shape))
            volumes.append(abs(shape.Volume))
            if (not math.isfinite(volumes[-1]) or volumes[-1] <= 0 or
                    not all(math.isfinite(x) for pair in boxes[-1] for x in pair)):
                raise ValueError('Invalid solid volume or bounds')
        fixed = out['fixed'] = max(range(len(rows)), key=volumes.__getitem__)
        rows[fixed]['status'] = 'fixed'
        shift = V(*origin)
        for row, shape in zip(rows, shapes):
            row['features'] = features(shape, shift, tick)
        # Only nearby, axially overlapping, similar-radius internal/external surfaces.
        for i, row in enumerate(rows):
            for j in range(i):
                tick()
                if interval(boxes[i], boxes[j], WORLD[0], 0) is None:
                    continue
                for f in row['features']:
                    for g in rows[j]['features']:
                        tick()
                        if {f['type'], g['type']} != {'hole', 'shaft'}:
                            continue
                        a = V(*f['axis'])
                        d = V(*f['point'])-V(*g['point'])
                        if (abs(a.dot(V(*g['axis']))) >= 1-1e-8 and d.cross(a).Length <= .01
                                and abs(d.dot(a)) < (f['length']+g['length'])/2
                                and abs(f['radius']-g['radius']) <= max(.1, .1*f['radius'])):
                            for feature, other in ((f, j), (g, i)):
                                if other not in feature['mates']:
                                    feature['mates'].append(other)
        for i, row in enumerate(rows):
            for face, axis, edge in hook_profiles(shapes[i], tick):
                for j, support in enumerate(shapes):
                    tick()
                    if i == j or interval(boxes[i], boxes[j], WORLD[0], 0) is None:
                        continue
                    charge()
                    if edge.distToShape(support)[0] <= EPS:
                        row['features'].append(dict(type='clip', confidence='low', face=face,
                            axis=list(axis), mates=[j],
                            reason='Thin reentrant profile touching support. Possible release normal only.'))
                        break
                else:
                    continue
                break
            row['candidates'] = manual[i] if i in manual else directions(shapes[i], row['features'], tick)
        active = set(range(len(rows)))
        spheres = {}
        for i, shape in enumerate(shapes):
            faces = shape.Faces
            if len(faces) == 1 and isinstance(faces[0].Surface, Part.Sphere):
                spheres[i] = faces[0].Surface
        cache = {}
        checked = set()
        pending = sorted(active-{fixed}, key=volumes.__getitem__)
        diagonal = math.sqrt(sum((max(b[k][1] for b in boxes)-min(b[k][0] for b in boxes))**2
                                   for k in range(3)))
        # Exploded endpoints need a visible assembly-scale gap, not merely
        # nonintersection. Reserve it in the checked travel bands as well.
        parking_gap = max(2., diagonal*.04)
        out['parkingGapMm'] = parking_gap
        span = diagonal + 2*parking_gap
        original = boxes[:]
        stage = 'Checking removal paths'
        while pending:
            count = len(pending)
            for i in pending.copy():
                tick(force=True)
                row = rows[i]
                row.update(status='unchecked', blockers=[])
                for j in sorted(active-{i}):
                    key = tuple(sorted((i, j)))
                    tick()
                    if key not in checked and interval(boxes[i], boxes[j], WORLD[0], 0) is not None:
                        hit, _ = probe(i, j, WORLD[0], 0, False)
                        checked.add(key)
                        if hit:
                            for x, y in ((i, j), (j, i)):
                                rows[x].setdefault('initialInterference', []).append(y)
                if row.get('initialInterference'):
                    row.update(status='interference', blockers=row['initialInterference'][:])
                    pending.remove(i)
                    continue
                if not row['candidates']:
                    pending.remove(i)
                    continue
                unresolved = False
                # Reserve successively nearer parking bands for later parts.
                travel = span*(len(active)-1)
                for axis in row['candidates']:
                    nearby = []
                    for j in range(len(rows)):
                        if j == i:
                            continue
                        tick()
                        window = interval(boxes[i], boxes[j], axis, travel)
                        if window is None:
                            continue
                        nearby.append((window, j))
                    for window, j in sorted(nearby):
                        tick()
                        key = (i, j, tuple(axis), window)
                        if j in active and key in cache:
                            swept = cache[key]
                        else:
                            swept = continuous(i, j, axis, *window)
                            if j in active:
                                cache[key] = swept
                        if swept is not False:
                            unresolved |= swept is None
                            if j not in row['blockers']:
                                row['blockers'].append(j)
                            break
                    else:
                        tick()
                        row.update(status='clear', blockers=[])
                        plan.append(dict(id=i, axis=axis, distance=travel, status=row['status']))
                        parked = shapes[i].copy()
                        parked.translate(V(*axis)*travel)
                        shapes[i] = parked
                        boxes[i] = bounds(parked)
                        active.remove(i)
                        pending.remove(i)
                        break
                else:
                    row['status'] = 'unresolved' if unresolved else 'blocked'
            if len(pending) == count:
                break
        # Compact a finished automatic plan backwards. Each earlier endpoint
        # must lie outside every later swept box. Shortening a path preserves
        # clearance against parts still in their original positions.
        if len(active) == 1:
            stage = 'Compacting parking positions'
            later = []
            for move in reversed(plan):
                tick()
                box = original[move['id']]
                axis = move['axis']
                distance = span
                windows = [interval(box, tuple((low-parking_gap, high+parking_gap)
                                              for low, high in obstacle), axis, move['distance'])
                           for obstacle in later]
                for low, high in sorted(w for w in windows if w is not None):
                    if low <= distance <= high:
                        distance = high+1
                move['distance'] = min(distance, move['distance'])
                later.append(tuple((a+min(0, d*move['distance']), b+max(0, d*move['distance']))
                                   for (a, b), d in zip(box, axis)))
        tick()
        out['complete'] = len(active) == 1
    except Limit:
        pass
    except Exception as exc:
        out['errors'].append(str(exc))
    return out
