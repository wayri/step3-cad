"""Local CAD formats and extraction of saved FreeCAD geometry."""

from contextlib import contextmanager
from dataclasses import dataclass
from math import isfinite
from pathlib import Path, PurePosixPath
import re
import shutil
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile


@dataclass(frozen=True)
class Format:
    id: str
    label: str
    extensions: tuple[str, ...]
    kind: str
    exports: bool = True


FORMATS = (
    Format('step', 'STEP', ('.step', '.stp'), 'brep'),
    Format('iges', 'IGES', ('.iges', '.igs'), 'brep'),
    Format('brep', 'OpenCascade BREP', ('.brep', '.brp'), 'brep'),
    Format('fcstd', 'FreeCAD document', ('.fcstd',), 'brep', False),
    Format('stl', 'STL', ('.stl',), 'mesh'),
    Format('obj', 'Wavefront OBJ', ('.obj',), 'mesh'),
)
BY_ID = {item.id: item for item in FORMATS}
BY_EXTENSION = {extension: item for item in FORMATS for extension in item.extensions}
EXPORT_FORMATS = {item.id for item in FORMATS if item.exports}
MAX_ARCHIVE_ENTRIES = 20_000
MAX_ARCHIVE_DIRECTORY = 8 * 1024**2
MAX_DOCUMENT_XML = 16 * 1024**2
MAX_EXPANDED_BYTES = 1024**3
MAX_OBJ_LINE = 4 * 1024**2
STEP_SIGNATURE = re.compile(rb'^(?:\xef\xbb\xbf)?\s*ISO-10303-21;', re.I)
BREP_SIGNATURE = re.compile(rb'^\s*(?:DBRep_DrawableShape|CASCADE Topology V[123])')


def capabilities(available):
    return [
        {
            'id': item.id, 'label': item.label, 'extensions': item.extensions, 'kind': item.kind,
            'import': available, 'export': available and item.exports,
        }
        for item in FORMATS
    ]


def input_file(folder, format_id):
    return folder / ('input' + BY_ID[format_id].extensions[0])


def source_file(folder):
    files = [input_file(folder, item.id) for item in FORMATS]
    sources = [path for path in files if path.is_file()]
    if len(sources) != 1:
        raise ValueError('The job must have exactly one local geometry source.')
    return sources[0]


def validate_prefix(format_id, prefix, size):
    if format_id == 'step':
        if not STEP_SIGNATURE.match(prefix):
            raise ValueError('The upload is missing the ISO-10303-21 STEP signature.')
    elif format_id == 'iges':
        if len(prefix) < 80 or prefix[72:73] != b'S' or not prefix[73:80].strip().isdigit():
            raise ValueError('The upload is missing the IGES Start section record.')
    elif format_id == 'brep':
        if not BREP_SIGNATURE.match(prefix):
            raise ValueError('The upload is missing an ASCII OpenCascade BREP header.')
    elif format_id == 'fcstd':
        if not prefix.startswith(b'PK\x03\x04'):
            raise ValueError('The upload is missing the FreeCAD document ZIP signature.')
    elif format_id == 'stl':
        binary = len(prefix) >= 84 and 84 + 50 * int.from_bytes(prefix[80:84], 'little') == size
        if not binary and not prefix.lstrip().lower().startswith(b'solid'):
            raise ValueError('The upload is missing an ASCII or binary STL header.')
    elif format_id == 'obj' and b'\x00' in prefix:
        raise ValueError('Wavefront OBJ uploads must be text.')


@dataclass
class CADModel:
    format: Format
    parts: list
    info: list
    ignored: int
    warnings: list


def load_model(folder, split_components):
    import Mesh
    import Part

    source = source_file(folder)
    item = BY_EXTENSION[source.suffix]
    if item.id == 'fcstd':
        return load_fcstd(folder, source, item, split_components)
    if item.kind == 'mesh':
        if item.id == 'obj':
            validate_obj(source)
        mesh = Mesh.read(str(source))
        if not mesh.CountFacets:
            raise ValueError('The mesh contains no triangulated surfaces.')
        return CADModel(item, [mesh], [{}], 0, ['STL and OBJ coordinates are interpreted as millimeters.'])
    shape = Part.read(str(source))
    if shape.isNull():
        raise ValueError(f'FreeCAD could not read geometry from this {item.label} file.')
    shapes, ignored = split_components(shape)
    warnings = ['IGES can contain trimmed surfaces without closed solids.'] if item.id == 'iges' else []
    return CADModel(item, shapes, [{} for shape in shapes], ignored, warnings)


def validate_obj(source):
    # FreeCAD must never get a directive that opens another file or invokes a command.
    # Accept the polygonal subset and discard no geometry directives implicitly.
    allowed = {b'v', b'vt', b'vn', b'f', b'o', b'g', b's', b'usemtl'}
    with source.open('rb') as stream:
        while line := stream.readline(MAX_OBJ_LINE + 1):
            tokens = line.lstrip().split(None, 1)
            if len(line) > MAX_OBJ_LINE or b'\x00' in line or line.rstrip().endswith(b'\\'):
                raise ValueError('OBJ lines exceed the supported polygonal text format.')
            if tokens and not tokens[0].startswith(b'#') and tokens[0] not in allowed:
                raise ValueError('OBJ import supports polygon geometry without external material libraries.')


def validate_zip_directory(source):
    # Bound the central directory before ZipFile reads it into memory.
    import struct

    with source.open('rb') as stream:
        stream.seek(-min(source.stat().st_size, 65_577), 2)
        tail = stream.read()
    position = tail.rfind(b'PK\x05\x06')
    header = tail[position:position + 22] if position >= 0 else b''
    if len(header) != 22:
        raise ValueError('The FreeCAD archive is missing a ZIP directory.')
    disk, directory_disk, disk_entries, entries, size, _, comment = struct.unpack('<4H2IH', header[4:])
    if (
        disk or directory_disk or disk_entries != entries or entries > MAX_ARCHIVE_ENTRIES
        or size > MAX_ARCHIVE_DIRECTORY or comment != len(tail) - position - 22
        or (position >= 20 and tail[position - 20:position - 16] == b'PK\x06\x07')
    ):
        raise ValueError('The FreeCAD ZIP directory exceeds its archive budget.')


@contextmanager
def fcstd_archive(source):
    try:
        validate_zip_directory(source)
        with ZipFile(source) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_ARCHIVE_ENTRIES or sum(entry.file_size for entry in entries) > MAX_EXPANDED_BYTES:
                raise ValueError('The expanded FreeCAD document exceeds its archive budget.')
            members = {}
            for entry in entries:
                path = PurePosixPath(entry.filename)
                if (
                    path.is_absolute() or '..' in path.parts or '\\' in entry.filename
                    or ':' in entry.filename or entry.flag_bits & 1 or entry.filename in members
                ):
                    raise ValueError('The FreeCAD document contains an unsafe ZIP entry.')
                members[entry.filename] = entry
            doc = members.get('Document.xml')
            if doc is None or doc.file_size > MAX_DOCUMENT_XML:
                raise ValueError('The FreeCAD document is missing bounded Document.xml metadata.')
            xml_bytes = archive.read(doc)
            # FreeCAD's XML writer emits UTF-8. Reject other byte encodings and
            # declarations that could introduce entity expansion.
            xml = xml_bytes.decode('utf-8-sig')
            if '\x00' in xml or re.search(r'<!\s*(?:DOCTYPE|ENTITY)\b', xml, re.I):
                raise ValueError('FreeCAD document XML declarations are unsupported.')
            document = ElementTree.fromstring(xml)
            if document.tag != 'Document':
                raise ValueError('The FreeCAD metadata has an unexpected root element.')
            yield archive, members, document
    except (BadZipFile, ElementTree.ParseError, UnicodeError, NotImplementedError) as error:
        raise ValueError('The FreeCAD document archive could not be read.') from error


def expanded_fcstd_size(source):
    validate_zip_directory(source)
    try:
        with ZipFile(source) as archive:
            size = sum(entry.file_size for entry in archive.infolist())
    except BadZipFile as error:
        raise ValueError('The FreeCAD document archive could not be read.') from error
    if size > MAX_EXPANDED_BYTES:
        raise ValueError('The expanded FreeCAD document exceeds its archive budget.')
    return size


def properties(node):
    return {prop.get('name'): prop for prop in node.findall('./Properties/Property')}


def text_value(props, key, default=''):
    element = props[key].find('String') if key in props else None
    return element.get('value', default)[:1024] if element is not None else default


def material_data(props):
    from FreeCAD import Units

    values = {}
    reference = None
    for key in ('Material', 'ShapeMaterial', 'MaterialName', 'Density'):
        prop = props.get(key)
        if prop is None:
            continue
        for item in prop.findall('./Map/Item')[:128]:
            values[item.get('key', '')[:100]] = item.get('value', '')[:1024]
        raw = text_value(props, key)
        if raw:
            values[key] = raw
        if (element := prop.find('PropertyMaterial')) is not None:
            reference = element.get('uuid', '')[:100] or reference
        if (quantity := prop.find('Float')) is not None and key == 'Density':
            raw = quantity.get('value', '')[:100]
            if raw:
                values[key] = raw
    if not values and not reference:
        return None
    density = None
    raw_density = next((value for key, value in values.items() if key.casefold() == 'density'), None)
    if raw_density:
        try:
            candidate = float(Units.Quantity(raw_density).getValueAs('kg/m^3'))
            if isfinite(candidate) and candidate > 0:
                density = candidate
        except (ValueError, RuntimeError, TypeError):
            pass
    return {
        'name': values.get('Name') or values.get('MaterialName') or values.get('Material'),
        'properties': values, 'reference': reference, 'densityKgM3': density,
        'provenance': 'FreeCAD saved object properties',
    }


def group_placement(props):
    import FreeCAD

    prop = props.get('Placement')
    value = prop.find('PropertyPlacement') if prop is not None else None
    if value is None:
        return FreeCAD.Placement()
    origin = [float(value.get(key, '0')) for key in ('Px', 'Py', 'Pz')]
    rotation = [float(value.get(f'Q{i}', '1' if i == 3 else '0')) for i in range(4)]
    if not all(map(isfinite, origin + rotation)):
        raise ValueError('FreeCAD group placement contains nonfinite values.')
    return FreeCAD.Placement(FreeCAD.Vector(*origin), FreeCAD.Rotation(*rotation))


def visible(props):
    element = props['Visibility'].find('Bool') if 'Visibility' in props else None
    return element is None or element.get('value', '').lower() not in {'0', 'false'}


def saved_material(props, data):
    direct = material_data(props)
    link = props['Material'].find('Link') if 'Material' in props else None
    linked = data.get(link.get('value')) if link is not None else None
    if linked is not None and (material := material_data(linked)):
        material['name'] = material['name'] or text_value(linked, 'Label')
        material['provenance'] = 'FreeCAD saved material object properties'
        return material
    return direct


def load_fcstd(folder, source, item, split_components):
    import FreeCAD
    import Part

    shapes, metadata, warnings = [], [], []
    ignored = 0
    scratch_parent = folder / 'scratch' if (folder / 'scratch').is_dir() else folder
    with fcstd_archive(source) as (archive, members, document), TemporaryDirectory(
        prefix='fcstd-', dir=scratch_parent
    ) as temporary:
        data = {node.get('name'): properties(node) for node in document.findall('./ObjectData/Object')}
        types = {obj.get('name'): obj.get('type') for obj in document.findall('./Objects/Object')}
        if len(data) > 10_000:
            raise ValueError('FreeCAD document exceeds its 10,000 object budget.')
        parents = {}
        for name, props in data.items():
            if 'Group' in props:
                for child in props['Group'].findall('./LinkList/Link'):
                    parents.setdefault(child.get('value'), name)
        archive_shape = Path(temporary) / 'saved.brep'
        for name, props in data.items():
            shape_prop = props.get('Shape')
            if shape_prop is None:
                if types.get(name) in {'App::Link', 'App::LinkElement', 'Mesh::Feature'}:
                    ignored += 1
                continue
            part = shape_prop.find('Part')
            saved = part.get('file') if part is not None else None
            if not saved:
                continue
            if saved not in members or PurePosixPath(saved).suffix not in {'.brp', '.brep'}:
                raise ValueError('A FreeCAD shape references an unsupported saved BREP entry.')
            if not visible(props):
                continue
            ancestors = []
            parent = parents.get(name)
            while parent in data:
                if parent == name or parent in ancestors or len(ancestors) >= 100:
                    raise ValueError('The FreeCAD object tree contains an invalid group hierarchy.')
                ancestors.append(parent)
                parent = parents.get(parent)
            if any(not visible(data[parent]) for parent in ancestors):
                continue
            if any(
                types.get(parent) == 'PartDesign::Body'
                and (data[parent].get('Shape') is not None)
                for parent in ancestors
            ):
                continue
            placement = FreeCAD.Placement()
            for parent in reversed(ancestors):
                if types.get(parent) == 'App::Part':
                    placement = placement.multiply(group_placement(data[parent]))
            with archive.open(saved) as blob, archive_shape.open('wb') as output:
                header = blob.read(256)
                validate_prefix('brep', header, members[saved].file_size)
                output.write(header)
                shutil.copyfileobj(blob, output, length=1024**2)
            shape = Part.read(str(archive_shape))
            if shape.isNull():
                ignored += 1
                continue
            shape.Placement = placement.multiply(shape.Placement)
            if not shape.Faces:
                ignored += 1
                continue
            pieces, skipped = split_components(shape)
            label = text_value(props, 'Label', name) or name
            material = saved_material(props, data)
            assembly_path = [text_value(data[parent], 'Label', parent) for parent in reversed(ancestors)]
            for number, piece in enumerate(pieces, 1):
                shapes.append(piece)
                info = {'name': label if len(pieces) == 1 else f'{label} ({number})', 'assemblyPath': assembly_path}
                if material:
                    info['material'] = material
                metadata.append(info)
            ignored += skipped
            if len(shapes) > 10_000:
                raise ValueError('The FreeCAD document exceeds the component budget.')
    if not shapes:
        raise ValueError('The FreeCAD document has no visible saved BREP surfaces.')
    if ignored:
        warnings.append('Unsupported or non-surface FreeCAD objects were omitted.')
    return CADModel(item, shapes, metadata, ignored, warnings)
