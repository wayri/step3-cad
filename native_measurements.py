"""On-demand measurements of trimmed faces and solid boundaries in FreeCAD."""

import json
from math import hypot, isfinite

import FreeCAD
import Part

from native_engine import CONTACT_TOLERANCE, ENGINE, bounds, components, point
from cad_formats import load_model


class MeasurementError(ValueError):
    pass


def project_to_face(face, position, tolerance):
    distance, pairs, _ = Part.Vertex(position).distToShape(face)
    if not pairs or not isfinite(distance) or distance > tolerance:
        raise MeasurementError('The selected point could not be located on the native face.')
    return pairs[0][1], distance


def face_parameters(face, position):
    parameters = face.Surface.parameter(position)
    if not all(map(isfinite, parameters)):
        raise MeasurementError('The selected point has no finite surface parameters.')
    return parameters


def curvature(face, position):
    surface = face.Surface
    try:
        if isinstance(surface, Part.Sphere):
            # Spheres have analytic curvature even at a parameterization pole.
            values = (-1 / surface.Radius,) * 2
        else:
            values = face.curvatureAt(*face_parameters(face, position))
    except (ValueError, RuntimeError, Part.OCCError):
        raise MeasurementError('Curvature is undefined at the selected point.') from None
    if len(values) != 2 or not all(map(isfinite, values)):
        raise MeasurementError('Curvature is undefined at the selected point.')
    orientation = -1 if face.Orientation == 'Reversed' else 1
    values = sorted(value * orientation for value in values)
    radii = [1 / abs(value) if value and isfinite(1 / value) else None for value in values]
    return {
        'value': max(values, key=abs), 'unit': '1/mm',
        'principalCurvatures': values, 'principalRadii': radii,
        'details': 'Principal curvatures at the exact surface point, signed relative to the face normal.',
    }


def solid_for_face(solids, face):
    if len(solids) == 1:
        return solids[0]
    adjacent = [solid for solid in solids if any(face.isSame(item) for item in solid.Faces)]
    if len(adjacent) != 1:
        raise MeasurementError('Wall thickness requires a face belonging to one closed solid.')
    return adjacent[0]


def thickness(solid, face, position, ray_length):
    tolerance = CONTACT_TOLERANCE
    try:
        surface = face.Surface
        normal = (
            position - surface.Center if isinstance(surface, Part.Sphere)
            else face.normalAt(*face_parameters(face, position))
        )
        if not isfinite(normal.Length) or normal.Length == 0:
            raise MeasurementError('The face normal is undefined at the selected point.')
        # Resolve orientation on an owning solid, including reversed or cavity faces.
        normal = normal / normal.Length
        step = tolerance * 4
        inward = position - normal * step
        outward = position + normal * step
        inside_inward = solid.isInside(inward, tolerance, False)
        inside_outward = solid.isInside(outward, tolerance, False)
        if inside_inward == inside_outward:
            raise MeasurementError('The wall interior is ambiguous at the selected point.')
        direction = -normal if inside_inward else normal
        ray = Part.makeLine(position, position + direction * ray_length)
        intersections = sorted(
            (vertex.Point - position).dot(direction)
            for vertex in solid.section(ray).Vertexes
        )
        for index, distance in enumerate(intersections):
            if not isfinite(distance) or distance <= step:
                continue
            # A tangent touch does not end the wall. Check the open interval
            # after this intersection, before the following distinct crossing.
            following = next(
                (value for value in intersections[index + 1:] if value - distance > step),
                ray_length,
            )
            beyond = position + direction * ((distance + following) / 2)
            if not solid.isInside(beyond, tolerance, False):
                return {
                    'value': distance, 'unit': 'mm', 'pointA': point(position),
                    'pointB': point(position + direction * distance),
                    'details': 'Distance to the first exit along the inward face normal of the same solid.',
                }
    except (RuntimeError, Part.OCCError):
        raise MeasurementError('OpenCascade could not measure thickness along the selected normal.') from None
    raise MeasurementError('No opposing wall was found along the selected normal.')


def sampled_thinness(faces, solids, face, position, ray_length):
    """Probe the clicked point plus a fixed UV grid on up to 16 faces."""
    sample_count = min(16, len(faces))
    candidates = [(face, position)]
    for index in range(sample_count):
        sample_face = faces[index * len(faces) // sample_count]
        u_min, u_max, v_min, v_max = sample_face.ParameterRange
        for u, v in ((.25, .25), (.25, .75), (.75, .25), (.75, .75)):
            try:
                sample = sample_face.valueAt(u_min + u * (u_max - u_min), v_min + v * (v_max - v_min))
                if sample_face.isInside(sample, CONTACT_TOLERANCE, False):
                    candidates.append((sample_face, sample))
            except (RuntimeError, Part.OCCError):
                continue

    best = None
    valid = 0
    for sample_face, sample in candidates:
        try:
            solid = solid_for_face(solids, sample_face)
            result = thickness(solid, sample_face, sample, ray_length)
        except MeasurementError:
            continue
        valid += 1
        if best is None or result['value'] < best['value']:
            best = result
    if best is None:
        raise MeasurementError('No sampled surface point produced a wall thickness.')
    return {
        **best, 'sampled': True, 'sampleCount': len(candidates), 'validSampleCount': valid,
        'sampledFaceCount': sample_count, 'scope': 'component',
        'details': f'Smallest wall thickness among {valid} successful probes of {len(candidates)} sample points.',
    }


def measure(shape, request, tolerance):
    faces = shape.Faces
    if not 0 <= request['face'] < len(faces):
        raise MeasurementError('The selected native face was not found.')
    face = faces[request['face']]
    kind = request['kind']
    position, projection = project_to_face(face, FreeCAD.Vector(*request['point']), tolerance)
    result = {
        'state': 'ready', 'kind': kind, 'method': ENGINE + ' BRep', 'pointA': point(position),
        'pointB': None, 'projectionDistanceMm': projection,
    }
    if kind == 'area':
        return {**result, 'value': face.Area, 'unit': 'mm²', 'details': 'Area of the trimmed native face.'}
    if kind == 'curvature':
        return {**result, **curvature(face, position)}
    solids = shape.Solids
    if not solids or not shape.isValid() or not all(solid.isClosed() for solid in solids):
        raise MeasurementError('Wall thickness requires a valid, closed solid.')
    minimum, maximum = bounds(shape)
    ray_length = 2 * hypot(*(high - low for low, high in zip(minimum, maximum)))
    if kind == 'thinness':
        return {**result, **sampled_thinness(faces, solids, face, position, ray_length)}
    solid = solid_for_face(solids, face)
    return {**result, **thickness(solid, face, position, ray_length)}


def measure_job(directory, request):
    model = load_model(directory, components)
    if model.format.kind != 'brep':
        raise MeasurementError('Exact native measurements require BREP geometry.')
    frame = json.loads((directory / 'measurement-frame.json').read_bytes())
    parts = model.parts
    if not 0 <= request['part'] < len(parts):
        raise MeasurementError('The selected native component was not found.')
    translation = FreeCAD.Vector(*(-value for value in frame['origin']))
    # Use the same centered coordinate system as native tessellation.
    centered = parts[request['part']].translated(translation)
    tolerance = max(
        CONTACT_TOLERANCE,
        2 * frame['linearDeflectionMm'] + max(map(abs, request['point'])) * 2**-21,
    )
    return measure(centered, request, tolerance)
