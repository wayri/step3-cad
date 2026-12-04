"""Run inside FreeCAD's Python environment, one process per CAD operation."""

from array import array
from collections import defaultdict
import json
from math import ceil, hypot, isfinite
from pathlib import Path
import sys
from time import monotonic, sleep

# FreeCAD initializes the module search paths for the native workbenches.
import FreeCAD
import Mesh
import MeshPart
import Part

from cad_formats import BY_ID, EXPORT_FORMATS, load_model, source_file


ENGINE = 'FreeCAD/OpenCascade'
MAX_PARTS = 10_000
MAX_TRIANGLES = 2_000_000
MAX_VERTICES = 6_000_000
MAX_TOPOLOGY = 100_000
MAX_EDGE_POINTS = 1_000_000
MAX_METADATA = 96 * 1024 * 1024
MAX_GAP_PAIRS = 100_000
GAP_SECONDS = 90
CONTACT_TOLERANCE = 1e-7  # mm


class RenderBudgetError(ValueError):
    pass


def write_json(path, value, limit=MAX_METADATA):
    temp = path.with_suffix('.tmp')
    with temp.open('w', encoding='utf-8') as output:
        size = 0
        for chunk in json.JSONEncoder(separators=(',', ':'), allow_nan=False).iterencode(value):
            size += len(chunk)
            if size > limit:
                raise ValueError('Native topology exceeds the metadata size budget.')
            output.write(chunk)
    # A Windows HTTP reader may briefly have the preceding progress file open.
    for attempt in range(8):
        try:
            temp.replace(path)
            return
        except PermissionError:
            if attempt == 7:
                raise
            sleep(.025)


def point(vector, origin=(0, 0, 0)):
    result = [vector.x - origin[0], vector.y - origin[1], vector.z - origin[2]]
    if not all(map(isfinite, result)):
        raise ValueError('STEP contains nonfinite coordinates.')
    return result


def bounds(shape):
    box = shape.optimalBoundingBox(False, False)
    minimum = [box.XMin, box.YMin, box.ZMin]
    maximum = [box.XMax, box.YMax, box.ZMax]
    if not all(isfinite(value) for value in minimum + maximum):
        raise ValueError('STEP contains nonfinite bounds.')
    return minimum, maximum


def components(shape):
    pending = [shape]
    parts = []
    ignored = 0
    while pending:
        current = pending.pop()
        if current.ShapeType == 'Compound':
            pending.extend(reversed(current.childShapes()))
        elif current.ShapeType in {'Solid', 'CompSolid', 'Shell', 'Face'}:
            parts.append(current)
        else:
            ignored += 1
        if len(parts) + len(pending) + ignored > MAX_PARTS:
            raise ValueError(f'STEP exceeds the {MAX_PARTS:,} component budget.')
    if not parts:
        raise ValueError('STEP contains no surfaces to render.')
    return parts, ignored


def index_shapes(shapes):
    indexed = defaultdict(list)
    for index, shape in enumerate(shapes):
        indexed[shape.hashCode()].append((index, shape))
    return indexed


def shape_ids(shapes, index):
    return [
        number for shape in shapes
        for number, candidate in index.get(shape.hashCode(), ())
        if shape.isSame(candidate)
    ]


def edge_data(index, edge, origin, deflection):
    if edge.Degenerated:
        return {
            'id': index, 'points': [point(vertex.Point, origin) for vertex in edge.Vertexes],
            'length': 0, 'type': 'Degenerate',
        }
    curve = edge.Curve
    curve_type = type(curve).__name__
    length = edge.Length
    count = 2 if curve_type == 'Line' else max(8, min(50, ceil(length / deflection) + 1))
    samples = [point(vector, origin) for vector in edge.discretize(Number=count)]
    start, end = edge.FirstParameter, edge.LastParameter
    signature = [point(edge.valueAt(t), origin) for t in (start, (start + end) / 2, end)]
    data = {'id': index, 'points': samples, 'length': length, 'type': curve_type, 'signature': signature}
    if curve_type == 'Line' and len(samples) == 2 and length > 0:
        data['direction'] = [(end - start) / length for start, end in zip(*samples)]
    if curve_type == 'Circle':
        data['radius'] = curve.Radius
        data['axis'] = point(curve.Axis)
    return data


def mesh_component(folder, index, shape, box, origin, deflection, angular, totals):
    minimum, maximum = box
    shape_faces, shape_edges, shape_vertices = shape.Faces, shape.Edges, shape.Vertexes
    for name, shapes in (
        ('faces', shape_faces), ('edges', shape_edges), ('vertices', shape_vertices)
    ):
        totals[name] += len(shapes)
        if totals[name] > MAX_TOPOLOGY:
            raise ValueError(f'STEP exceeds the {MAX_TOPOLOGY:,} topology {name} budget.')

    positions = array('f')
    indices = array('I')
    faces = []
    edges = []
    vertices = [point(vertex.Point, origin) for vertex in shape_vertices]
    edge_index = index_shapes(shape_edges)
    vertex_index = index_shapes(shape_vertices)
    for edge_id, edge in enumerate(shape_edges):
        data = edge_data(edge_id, edge, origin, deflection)
        totals['edge points'] += len(data['points'])
        if totals['edge points'] > MAX_EDGE_POINTS:
            raise ValueError(f'STEP exceeds the {MAX_EDGE_POINTS:,} edge sample budget.')
        edges.append(data)

    translation = FreeCAD.Vector(*(-value for value in origin))
    for face_id, face in enumerate(shape_faces):
        # MeshPart stores mesh points as float32, so translate the double-precision
        # BRep first. Translating its output would collapse far-origin details.
        mesh = MeshPart.meshFromShape(
            Shape=face.translated(translation),
            LinearDeflection=deflection, AngularDeflection=angular, Relative=False
        )
        if not mesh.CountFacets:
            raise ValueError(f'FreeCAD could not tessellate face {face_id + 1} of component {index + 1}.')
        totals['render vertices'] += mesh.CountPoints
        totals['triangles'] += mesh.CountFacets
        if totals['render vertices'] > MAX_VERTICES or totals['triangles'] > MAX_TRIANGLES:
            raise RenderBudgetError(
                'STEP exceeds the native rendering budget of 2 million triangles or 6 million vertices.'
            )
        vectors, triangles = mesh.Topology
        first = len(indices) // 3
        offset = len(positions) // 3
        try:
            positions.extend(value for vector in vectors for value in point(vector))
        except OverflowError as error:
            raise ValueError('STEP coordinates exceed the Float32 rendering range.') from error
        if not all(isfinite(positions[coordinate]) for coordinate in range(offset * 3, len(positions))):
            raise ValueError('STEP coordinates exceed the Float32 rendering range.')
        indices.extend(offset + corner for triangle in triangles for corner in triangle)
        surface = face.Surface
        face_data = {
            'id': face_id, 'first': first, 'last': len(indices) // 3 - 1,
            'type': type(surface).__name__, 'area': face.Area,
            'edgeIds': shape_ids(face.Edges, edge_index),
            'vertexIds': shape_ids(face.Vertexes, vertex_index),
        }
        if face_data['type'] == 'Plane':
            face_data['normal'] = point(face.normalAt(0, 0))
        if face_data['type'] in {'Cylinder', 'Sphere'}:
            face_data['radius'] = surface.Radius
        if face_data['type'] in {'Cylinder', 'Cone'}:
            face_data['axis'] = point(surface.Axis)
        faces.append(face_data)

    closed = shape.isClosed()
    volume = None
    if shape.ShapeType in {'Solid', 'CompSolid'} and closed and shape.isValid():
        volume = abs(shape.Volume)
    stats = {
        'min': [value - shift for value, shift in zip(minimum, origin)],
        'max': [value - shift for value, shift in zip(maximum, origin)],
        'size': [high - low for low, high in zip(minimum, maximum)],
        'area': shape.Area, 'volume': volume, 'closed': closed,
        'triangles': len(indices) // 3, 'exact': True,
    }
    vertex_count = len(positions) // 3
    index_count = len(indices)
    if sys.byteorder != 'little':
        positions.byteswap()
        indices.byteswap()
    with (folder / f'mesh-{index}.bin').open('wb') as stream:
        positions.tofile(stream)
        indices.tofile(stream)
    return {
        'id': index, 'name': f'Component {index + 1}', 'vertexCount': vertex_count,
        'indexCount': index_count, 'byteLength': vertex_count * 12 + index_count * 4,
        'stats': stats, 'faces': faces, 'vertices': vertices, 'edges': edges,
    }


def box_distance(first, second):
    return hypot(*(
        max(0, a_min - b_max, b_min - a_max)
        for a_min, a_max, b_min, b_max in zip(*first, *second)
    ))


def minimum_gap(shapes, boxes, origin):
    result = {
        'state': 'ready', 'method': ENGINE + ' BRep', 'minimum': None,
        'minimumPositive': None, 'contacts': 0, 'complete': True, 'evaluatedPairs': 0,
        'totalPairs': len(shapes) * (len(shapes) - 1) // 2, 'contactToleranceMm': CONTACT_TOLERANCE,
    }
    started = monotonic()
    order = sorted(range(len(shapes)), key=lambda index: boxes[index][0][0])
    for i, a in enumerate(order):
        for j in range(i + 1, len(order)):
            if monotonic() - started > GAP_SECONDS:
                return {
                    **result, 'complete': False,
                    'message': 'Gap analysis reached its work budget. Results cover evaluated pairs only.',
                }
            b = order[j]
            best = result['minimumPositive']
            cutoff = float('inf') if best is None else best['distance'] + CONTACT_TOLERANCE
            # The x-sorted sweep stops once every remaining box is farther away.
            if boxes[b][0][0] - boxes[a][1][0] > cutoff:
                break
            if box_distance(boxes[a], boxes[b]) > cutoff:
                continue
            if result['evaluatedPairs'] >= MAX_GAP_PAIRS:
                return {
                    **result, 'complete': False,
                    'message': 'Gap analysis reached its pair budget. Results cover evaluated pairs only.',
                }
            distance, points, _ = shapes[a].distToShape(shapes[b])
            if not isfinite(distance) or distance < 0:
                raise ValueError('OpenCascade returned an invalid gap distance.')
            result['evaluatedPairs'] += 1
            if distance <= CONTACT_TOLERANCE:
                result['contacts'] += 1
                distance = 0.0
            observation = {'a': a, 'b': b, 'distance': distance, 'pointA': None, 'pointB': None}
            if points:
                observation.update(pointA=point(points[0][0], origin), pointB=point(points[0][1], origin))
            if result['minimum'] is None or distance < result['minimum']['distance']:
                result['minimum'] = observation
            if distance > 0 and (best is None or distance < best['distance']):
                result['minimumPositive'] = observation
    return result


def progress(folder, percent, message):
    write_json(folder / 'progress.json', {'progress': percent, 'message': message})


def tessellate(folder, shapes, boxes, origin, deflection, angular, coarse_retry=False):
    totals = defaultdict(int)
    meshes = []
    last_progress = -1
    action = 'Tessellating at lower detail' if coarse_retry else 'Tessellating'
    for index, part in enumerate(shapes):
        percent = 20 + 75 * index // len(shapes)
        if percent != last_progress:
            progress(folder, percent, f'{action}: component {index + 1} of {len(shapes)}…')
            last_progress = percent
        meshes.append(mesh_component(folder, index, part, boxes[index], origin, deflection, angular, totals))
    return meshes, totals['triangles']


def convert(folder, *, include_gap=True):
    source = source_file(folder)
    source_bytes = source.stat().st_size
    progress(folder, 8, 'Reading local CAD geometry in FreeCAD…')
    model = load_model(folder, components)
    if model.format.kind == 'mesh':
        convert_mesh(folder, model)
        return
    shapes = model.parts
    boxes = [bounds(part) for part in shapes]
    origin = [
        min(box[0][axis] for box in boxes) / 2 + max(box[1][axis] for box in boxes) / 2
        for axis in range(3)
    ]
    deflection, angular = (.5, .5) if source_bytes > 128 * 1024**2 else (.15, .3)
    coarse_retry = False
    try:
        meshes, triangles = tessellate(folder, shapes, boxes, origin, deflection, angular)
    except RenderBudgetError:
        coarse_retry = True
        deflection *= 4
        angular = .6
    if coarse_retry:
        meshes, triangles = tessellate(folder, shapes, boxes, origin, deflection, angular, coarse_retry=True)
    write_json(folder / 'measurement-frame.json', {
        'origin': origin, 'linearDeflectionMm': deflection,
    })
    for mesh, info in zip(meshes, model.info):
        mesh.update(info)
    write_json(folder / 'metadata.json', {
        'engine': ENGINE, 'origin': origin, 'triangleCount': triangles, 'meshes': meshes,
        'sourceFormat': model.format.id, 'geometryKind': model.format.kind, 'warnings': model.warnings,
        'exportFormats': sorted(EXPORT_FORMATS),
        'tessellation': {
            'linearDeflectionMm': deflection, 'angularDeflectionRad': angular, 'coarseRetry': coarse_retry,
        },
        'ignoredNonSurfaceComponents': model.ignored,
    })
    del meshes
    if include_gap:
        write_json(folder / 'gap.json', minimum_gap(shapes, boxes, origin))


def convert_mesh(folder, model):
    mesh = model.parts[0]
    if mesh.CountFacets > MAX_TRIANGLES or mesh.CountPoints > MAX_VERTICES:
        raise RenderBudgetError('Mesh exceeds the rendering budget of 2 million triangles or 6 million vertices.')
    box = mesh.BoundBox
    minimum = [box.XMin, box.YMin, box.ZMin]
    maximum = [box.XMax, box.YMax, box.ZMax]
    origin = [low / 2 + high / 2 for low, high in zip(minimum, maximum)]
    vertices, triangles = mesh.Topology
    positions = array('f', (value for vector in vertices for value in point(vector, origin)))
    if not all(map(isfinite, positions)):
        raise ValueError('Mesh coordinates exceed the Float32 rendering range.')
    indices = array('I', (corner for triangle in triangles for corner in triangle))
    if sys.byteorder != 'little':
        positions.byteswap()
        indices.byteswap()
    with (folder / 'mesh-0.bin').open('wb') as output:
        positions.tofile(output)
        indices.tofile(output)
    closed = mesh.isSolid()
    if not closed:
        model.warnings.append('Open mesh: a closed printable volume is not established. Check and repair it before slicing.')
    stats = {
        'min': [value - shift for value, shift in zip(minimum, origin)],
        'max': [value - shift for value, shift in zip(maximum, origin)],
        'size': [high - low for low, high in zip(minimum, maximum)],
        'area': mesh.Area, 'volume': abs(mesh.Volume) if closed else None,
        'closed': closed, 'triangles': mesh.CountFacets, 'exact': False,
    }
    write_json(folder / 'metadata.json', {
        'engine': 'FreeCAD Mesh', 'sourceFormat': model.format.id, 'geometryKind': 'mesh',
        'origin': origin, 'triangleCount': mesh.CountFacets, 'warnings': model.warnings,
        'exportFormats': ['obj', 'stl'], 'ignoredNonSurfaceComponents': 0,
        'meshes': [{
            'id': 0, 'name': model.format.label + ' mesh', 'stats': stats,
            'vertexCount': mesh.CountPoints, 'indexCount': len(indices),
            'byteLength': len(positions) * 4 + len(indices) * 4,
            'faces': [], 'vertices': [], 'edges': [],
        }],
    })
    write_json(folder / 'gap.json', {
        'state': 'unavailable', 'message': 'Exact component clearance requires BREP geometry.',
    })


def export_model(folder, format_id):
    if format_id not in EXPORT_FORMATS:
        raise ValueError('Unsupported CAD export format.')
    model = load_model(folder, components)
    target = folder / 'scratch' / ('model' + BY_ID[format_id].extensions[0])
    if model.format.kind == 'mesh':
        if BY_ID[format_id].kind != 'mesh':
            raise ValueError('Mesh sources can be exported as STL or OBJ.')
        model.parts[0].write(str(target))
        return
    shape = model.parts[0] if len(model.parts) == 1 else Part.makeCompound(model.parts)
    if BY_ID[format_id].kind == 'mesh':
        mesh = MeshPart.meshFromShape(Shape=shape, LinearDeflection=.05 if format_id == 'stl' else .15,
                                      AngularDeflection=.15 if format_id == 'stl' else .3, Relative=False)
        if mesh.CountFacets > MAX_TRIANGLES or mesh.CountPoints > MAX_VERTICES:
            raise RenderBudgetError('Mesh export exceeds the tessellation budget.')
        mesh.write(str(target))
    else:
        writer = {
            'step': shape.exportStep, 'iges': shape.exportIges,
            'brep': shape.exportBrep,
        }
        writer[format_id](str(target))


if __name__ == '__main__':
    directory = Path(sys.argv[1])
    if len(sys.argv) > 2:
        from native_measurements import measure_job

        output = directory / 'scratch' / 'measurement.json'
        request = {}
        try:
            request = json.loads(sys.argv[2])
            if request.get('kind') == 'disassembly':
                from disassembly import analyze
                model = load_model(directory, components)
                if model.format.kind == 'mesh':
                    raise ValueError('Removal collision checks require native solid geometry.')
                frame = json.loads((directory / 'measurement-frame.json').read_text(encoding='utf-8'))
                def report(value):
                    write_json(directory / 'disassembly-progress.json', dict(value, state='running'), limit=64 * 1024)
                report({'completed': 0, 'total': max(0, len(model.parts)-1), 'checks': 0, 'stage': 'Detecting mounting features'})
                result = analyze(model.parts, frame['origin'], overrides=request.get('overrides'), max_seconds=180, max_pairs=60000, progress=report)
                result['state'] = 'ready'
            elif 'format' in request:
                export_model(directory, request['format'])
                result = {'state': 'ready'}
            else:
                result = measure_job(directory, request)
        except Exception as error:
            result = {
                'state': 'error', 'message': str(error)[:768] or 'Native operation failed.',
            }
        write_json(output, result, limit=1024 * 1024 if request.get('kind') == 'disassembly' else 64 * 1024)
        sys.exit()
    try:
        convert(directory)
    except Exception as error:
        status = {'state': 'error', 'message': str(error)[:768] or 'Native geometry processing failed.'}
        target = 'gap.json' if (directory / 'metadata.json').exists() else 'error.json'
        write_json(directory / target, status)
        sys.exit(1)
