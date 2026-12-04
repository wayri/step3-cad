"""Build one bounded STEP1 recipe in a disposable native-job staging directory."""

import json
from pathlib import Path
import sys


from cad_formats import load_model
from mech_kernel import replay, section_metadata
from native_engine import components, convert, write_json
from drawing_projection import project_sheet
import Part


def write_finish_preview(stage, shape):
    import MeshPart
    center = shape.optimalBoundingBox(False, False).Center
    local = shape.translated(-center)
    mesh = MeshPart.meshFromShape(Shape=local, LinearDeflection=0.08, AngularDeflection=0.18, Relative=False)
    if not 1 <= mesh.CountFacets <= 30000:
        raise ValueError('Finish preview exceeds the 30,000-triangle display limit.')
    points, facets = mesh.Topology
    write_json(stage / 'result.json', {
        'origin': list(center),
        'positions': [round(value, 6) for point in points for value in point],
        'indices': [index for face in facets for index in face],
    }, 4 * 1024**2)


def load_base(folder, hints):
    model = load_model(folder, components)
    if len(model.parts) > 512:
        raise ValueError('A modeling document supports up to 512 imported components.')
    result = {}
    for index, (shape, info) in enumerate(zip(model.parts, model.info)):
        hint = hints[index] if index < len(hints) else {}
        object_id = f'base_{index}'
        result[object_id] = {
            'shape': shape,
            'name': hint.get('name') or info.get('name') or info.get('label') or f'Component {index + 1}',
            'kind': 'solid' if shape.Solids else 'surface',
            'material': hint.get('material') or info.get('material'),
            'originalMaterial': hint.get('originalMaterial'),
        }
    return result


def build(stage, request):
    original = load_base(stage / 'base', request['hints']) if request['hasBase'] else {}
    objects = replay(original, request['operations'])
    if preview_target := request.get('previewTarget'):
        write_finish_preview(stage, objects[preview_target]['shape'])
        return
    if len(objects) > 512:
        raise ValueError('A modeling document supports up to 512 objects.')
    used_profiles = {
        operation.get('profile') for operation in request['operations']
        if operation.get('op') in {'extrude', 'cut', 'revolve'}
    }
    used_tools = {
        operation.get('tool') for operation in request['operations']
        if operation.get('op') in {'union', 'subtract', 'intersect'}
    }
    summary, parts, owners = [], [], []
    for object_id, item in objects.items():
        description = {key: item.get(key) for key in ('name', 'kind', 'material', 'originalMaterial')}
        description['id'] = object_id
        description.update(section_metadata(item))
        summary.append(description)
        description['visible'] = bool(item['shape'].Faces) and not (
            item['kind'] == 'sketch' and object_id in used_profiles
        ) and object_id not in used_tools
        if item['kind'] == 'curve':
            description['points'] = [[p.x, p.y, p.z] for p in item['shape'].discretize(Number=129)]
        if description['visible']:
            pieces, _ = components(item['shape'])
            parts.extend(pieces)
            owners.extend([description] * len(pieces))
    if len(parts) > 1024:
        raise ValueError('A derived model supports up to 1024 renderable components.')
    if parts:
        source = stage / 'input.brep'
        shape = Part.makeCompound(parts) if len(parts) > 1 else parts[0]
        shape.exportBrep(str(source))
        if source.stat().st_size > 64 * 1024**2:
            raise ValueError('Derived BREP exceeds the 64 MiB modeling limit.')
        convert(stage, include_gap=False)
        metadata_path = stage / 'metadata.json'
        metadata = json.loads(metadata_path.read_bytes())
        if len(metadata['meshes']) != len(owners):
            raise ValueError('The derived model changed component count during native import.')
        for mesh, owner in zip(metadata['meshes'], owners):
            mesh.update(
                objectId=owner['id'], name=owner['name'], material=owner['material'],
                originalMaterial=owner['originalMaterial'],
                sectionFrame=owner['sectionFrame'], sectionBounds=owner['sectionBounds'],
            )
        write_json(metadata_path, metadata)
        write_json(stage / 'gap.json', {
            'state': 'error',
            'message': 'Automatic clearance search is skipped for modeling rebuilds.',
        })
    drawing = None
    if target := request.get('drawingTarget'):
        drawing = {'target': target, 'state': 'unresolved', 'message': 'The drawing body is missing or hidden.'}
        selected = next((item for item in summary if item['id'] == target and item['visible'] and item['kind'] == 'solid'), None)
        if selected:
            try:
                drawing = {'target': target, 'state': 'ready', 'objectName': selected['name'],
                           'views': project_sheet(objects[target]['shape'])}
            except (ImportError, ValueError, RuntimeError) as error:
                drawing['message'] = 'Drawing unavailable: ' + str(error)[:240]
    write_json(stage / 'result.json', {'objects': summary, 'hasGeometry': bool(parts), 'drawing': drawing}, 4 * 1024**2)


if __name__ == '__main__':
    stage = Path(sys.argv[1])
    try:
        build(stage, json.loads((stage / 'request.json').read_bytes()))
    except Exception as error:
        write_json(stage / 'result.json', {'error': str(error)[:500]})
        sys.exit(1)
