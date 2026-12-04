"""Persistent modeling recipes and isolated replay through the native job pipeline."""

from base64 import b64decode, b64encode
import binascii
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock

from cad_formats import BY_ID, expanded_fcstd_size, input_file, validate_prefix
from native_jobs import JobError, MIB, MIN_FREE_DISK, ROOT, unlinked_path
from mechanism import geometry_of, validate_joints
from drawing_service import drawing_target, vector_sheet_pdf

MAX_BASE = 64 * MIB
MAX_RECIPE = 512 * 1024
MAX_DOCUMENT = 4 * MIB
MAX_BUNDLE = (MAX_BASE + 2) // 3 * 4 + MAX_DOCUMENT + MAX_RECIPE
MAX_DOCUMENTS = 100
MAX_RETAINED = 2 * 1024 * MIB
MAX_BUILD_SECONDS = 38
VALID_ID = re.compile(r'[0-9a-f]{32}\Z')


def encoding(value):
    try:
        data = json.dumps(value, allow_nan=False, separators=(',', ':')).encode('utf-8')
    except (TypeError, ValueError, RecursionError) as error:
        raise JobError(400, 'Modeling data must contain finite JSON values.') from error
    return data


def bounded_json(path, maximum):
    if not unlinked_path(path) or not path.is_file() or path.stat().st_size > maximum:
        raise ValueError('Modeling data is missing or outside its storage budget.')
    return json.loads(path.read_bytes())


def operations_value(operations):
    if (
        type(operations) is not list or len(operations) > 256
        or any(type(item) is not dict for item in operations)
        or len(encoding(operations)) > MAX_RECIPE
    ):
        raise JobError(400, 'A recipe supports up to 256 operations and 512 KiB.')
    drawing_target(operations)
    return operations


def clean_name(name):
    if not isinstance(name, str) or not name.strip() or len(name) > 160 or any(ord(c) < 32 for c in name):
        raise JobError(400, 'A document name must contain 1–160 printable characters.')
    return name.strip()


def material_hint(value):
    if type(value) is not dict or len(encoding(value)) > 8192:
        return None
    name, props, reference = (value.get(key) for key in ('name', 'properties', 'reference'))
    density = value.get('densityKgM3')
    return {
        'name': name if type(name) is str else None,
        'properties': {
            key: val for key, val in props.items() if isinstance(val, str)
        } if type(props) is dict else {},
        'reference': reference if type(reference) is str else None,
        'densityKgM3': density if type(density) in (int, float) and 0 < density < 1e9 else None,
        'provenance': value.get('provenance') if type(value.get('provenance')) is str else None,
    }


def hints_value(hints):
    if type(hints) is not list or len(hints) > 512 or len(encoding(hints)) > MAX_DOCUMENT:
        raise JobError(400, 'Imported component metadata exceeds the modeling budget.')
    result = []
    for entry in hints:
        if type(entry) is not dict:
            raise JobError(400, 'Invalid imported component metadata.')
        label = entry.get('name')
        result.append({
            'name': label[:256] if type(label) is str else None,
            'material': material_hint(entry.get('material')),
            'originalMaterial': material_hint(entry.get('originalMaterial')),
        })
    return result


class MechService:
    def __init__(self, manager, directory=ROOT / 'mech-documents'):
        self.manager = manager
        self.directory = directory.absolute()
        self.lock = Lock()
        if not unlinked_path(self.directory):
            raise ValueError('Modeling storage must use a direct local directory.')
        self.directory.mkdir(exist_ok=True)

    @contextmanager
    def write_lock(self):
        if not self.lock.acquire(blocking=False):
            raise JobError(409, 'A local modeling operation is already running.')
        try:
            path = self.directory / '.lock'
            if not unlinked_path(path):
                raise JobError(503, 'Modeling storage must use a direct local directory.')
            with path.open('a+b') as stream:
                if os.name == 'nt':
                    import msvcrt

                    try:
                        stream.seek(0)
                        msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                    except OSError as error:
                        raise JobError(409, 'Another viewer is editing the local document store.') from error
                else:
                    import fcntl

                    try:
                        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError as error:
                        raise JobError(409, 'Another viewer is editing the local document store.') from error
                yield
        finally:
            self.lock.release()

    def folders(self):
        return [
            entry for entry in self.directory.iterdir()
            if VALID_ID.fullmatch(entry.name) and unlinked_path(entry) and entry.is_dir()
        ]

    def check_storage(self, base_bytes=0, creating=True):
        documents = self.folders()
        if creating and len(documents) >= MAX_DOCUMENTS:
            raise JobError(507, 'The local modeling store supports up to 100 documents.')
        total = 0
        for folder in documents:
            total += sum(path.stat().st_size for path in folder.iterdir() if unlinked_path(path) and path.is_file())
        if total + base_bytes + MAX_DOCUMENT > MAX_RETAINED:
            raise JobError(507, 'The local modeling store exceeds its 2 GiB allowance.')
        if shutil.disk_usage(self.directory).free - (base_bytes * 3 + 256 * MIB) < MIN_FREE_DISK:
            raise JobError(507, 'Modeling storage would cross the 100 GiB workspace drive reserve.')

    def load(self, document_id):
        if not isinstance(document_id, str) or not VALID_ID.fullmatch(document_id):
            raise JobError(404, 'Modeling document not found.')
        folder = self.directory / document_id
        try:
            document = bounded_json(folder / 'document.json', MAX_DOCUMENT)
            if document['id'] != document_id:
                raise ValueError('Invalid modeling document identifier.')
        except (OSError, ValueError, TypeError, KeyError) as error:
            raise JobError(404, 'Modeling document not found or unreadable.') from error
        return folder, document

    @staticmethod
    def public(document):
        drawing = document.get('drawing')
        return {
            **{key: document[key] for key in ('id', 'name', 'revision', 'operations', 'objects')},
            'hasBase': document['baseFormat'] is not None, 'baseFormat': document['baseFormat'],
            'drawing': {key: value for key, value in drawing.items() if key != 'views'} if drawing else None,
        }

    def get(self, document_id):
        return {'document': self.public(self.load(document_id)[1])}

    def drawing_pdf(self, document_id):
        _, document = self.load(document_id)
        drawing = document.get('drawing')
        if not drawing or drawing['state'] != 'ready':
            raise JobError(409, drawing['message'] if drawing else 'Save a linked drawing first.')
        return vector_sheet_pdf(document['name'], document['revision'], drawing)

    def list(self):
        documents = []
        for folder in self.folders():
            try:
                _, item = self.load(folder.name)
            except JobError:
                continue
            documents.append({
                key: item[key] for key in ('id', 'name', 'revision')
            })
        return {'documents': sorted(documents, key=lambda item: (item['name'].casefold(), item['id']))}

    @staticmethod
    def write(path, value):
        payload = encoding(value)
        if len(payload) > MAX_DOCUMENT:
            raise JobError(413, 'Document metadata exceeds the 4 MiB modeling limit.')
        temporary = path.with_name(path.name + '.' + secrets.token_hex(8) + '.tmp')
        try:
            with temporary.open('xb') as stream:
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)

    def snapshot(self, source_job, folder, overrides):
        manager = self.manager
        if not isinstance(source_job, str) or not VALID_ID.fullmatch(source_job):
            raise JobError(400, 'Choose a valid native source job.')
        with manager.lock:
            job = manager.jobs.get(source_job)
            if not job or job.state != 'ready' or not unlinked_path(job.source) or not job.source.is_file():
                raise JobError(409, 'Open a ready native BREP model before starting an imported document.')
            if BY_ID[job.format_id].kind != 'brep':
                raise JobError(422, 'Modeling requires STEP, IGES, BREP, or saved FreeCAD geometry.')
            size = job.source.stat().st_size
            if size > MAX_BASE:
                raise JobError(413, 'A modeling document embeds up to 64 MiB of imported source.')
            self.check_storage(size)
            target = input_file(folder, job.format_id)
            shutil.copyfile(job.source, target)
            try:
                metadata = bounded_json(job.folder / 'metadata.json', 64 * MIB)
                meshes = metadata['meshes']
                known_ids = {str(mesh['id']) for mesh in meshes}
                if overrides.keys() - known_ids:
                    raise JobError(400, 'A material override refers to an unknown source component.')
                hints = hints_value([
                    {
                        'name': mesh.get('name'),
                        'material': overrides.get(str(mesh['id'])) or mesh.get('material'),
                        'originalMaterial': mesh.get('originalMaterial') or (
                            mesh.get('material') if str(mesh['id']) in overrides else None
                        ),
                    }
                    for mesh in meshes
                ])
            except (ValueError, KeyError, TypeError):
                if overrides:
                    raise JobError(422, 'Source component metadata is unavailable for material assignment.') from None
                hints = []
        return job.format_id, hints

    @staticmethod
    def material_overrides(value):
        if type(value) is not dict or len(value) > 512:
            raise JobError(400, 'Use at most 512 source material overrides.')
        result = {}
        for mesh_id, item in value.items():
            if (
                not re.fullmatch(r'[0-9]{1,5}', mesh_id) or type(item) is not dict
                or item.keys() != {'name', 'densityKgM3'}
                or type(item['densityKgM3']) not in (int, float) or not 0 < item['densityKgM3'] <= 1e6
            ):
                raise JobError(400, 'A material override requires a component ID, name, and valid density.')
            result[mesh_id] = {
                'name': clean_name(item['name']), 'densityKgM3': item['densityKgM3'],
                'properties': {}, 'reference': None, 'provenance': 'Assigned in STEP1',
            }
        return result

    def create(self, request):
        if request.keys() - {'name', 'sourceJob', 'materialOverrides'}:
            raise JobError(400, 'A new document accepts a name and an optional native source job with materials.')
        name = clean_name(request.get('name'))
        overrides = self.material_overrides(request.get('materialOverrides', {}))
        if overrides and not request.get('sourceJob'):
            raise JobError(400, 'Material overrides require an imported source job.')
        with self.write_lock(), TemporaryDirectory(prefix='new-', dir=self.directory) as directory:
            staged = Path(directory) / 'document'
            staged.mkdir()
            base_format, hints = (
                self.snapshot(request['sourceJob'], staged, overrides)
                if request.get('sourceJob') is not None else (None, [])
            )
            return self.finish_new(staged, name, [], base_format, hints)

    def import_document(self, bundle):
        if (
            bundle.keys() != {'version', 'name', 'operations', 'base'}
            or type(bundle['version']) is not int or bundle['version'] != 1
        ):
            raise JobError(400, 'Unsupported STEP1 modeling document version.')
        name = clean_name(bundle['name'])
        operations = operations_value(bundle['operations'])
        base = bundle['base']
        with self.write_lock(), TemporaryDirectory(prefix='new-', dir=self.directory) as directory:
            staged = Path(directory) / 'document'
            staged.mkdir()
            base_format, hints = self.restore_base(staged, base)
            return self.finish_new(staged, name, operations, base_format, hints)

    def restore_base(self, folder, base):
        if base is None:
            return None, []
        if (
            type(base) is not dict or base.keys() != {'format', 'data', 'hints'}
            or type(base['format']) is not str or base['format'] not in BY_ID
            or BY_ID[base['format']].kind != 'brep' or type(base['data']) is not str
            or len(base['data']) > (MAX_BASE + 2) // 3 * 4
        ):
            raise JobError(400, 'Invalid embedded BREP source.')
        try:
            data = b64decode(base['data'], validate=True)
            if not 0 < len(data) <= MAX_BASE:
                raise ValueError('Embedded source exceeds the 64 MiB modeling limit.')
            validate_prefix(base['format'], data[:256], len(data))
        except (ValueError, binascii.Error) as error:
            raise JobError(400, 'Invalid embedded BREP source.') from error
        self.check_storage(len(data))
        hints = hints_value(base['hints'])
        input_file(folder, base['format']).write_bytes(data)
        return base['format'], hints

    def finish_new(self, staged, name, operations, base_format, hints):
        self.check_storage(input_file(staged, base_format).stat().st_size if base_format else 0)
        document_id = secrets.token_hex(16)
        document = {
            'id': document_id, 'name': name, 'revision': 0, 'operations': operations,
            'objects': [], 'baseFormat': base_format, 'hints': hints,
        }

        def save():
            self.write(staged / 'document.json', document)
            staged.rename(self.directory / document_id)

        job = self.rebuild(staged, document, save) if operations or base_format else None
        if not (operations or base_format):
            save()
        return self.result(document, job)

    def replace(self, document_id, request):
        if request.keys() != {'revision', 'operations'} or type(request['revision']) is not int:
            raise JobError(400, 'A recipe update requires its current revision and operations.')
        operations = operations_value(request['operations'])
        with self.write_lock():
            folder, document = self.load(document_id)
            self.check_storage(creating=False)
            if request['revision'] != document['revision']:
                raise JobError(409, 'This document was edited elsewhere. Reopen it before saving.')
            previous = document['operations']
            if operations != previous:
                document['revision'] += 1
            document['operations'] = operations

            def save():
                self.write(folder / 'document.json', document)

            if (operations != previous and geometry_of(operations) == geometry_of(previous)
                    and drawing_target(operations) == drawing_target(previous)):
                validate_joints(operations, document['objects'])
                save()
                return {**self.result(document, None), 'geometryUnchanged': True}
            if not operations and not document['baseFormat']:
                document['objects'] = []
                document.pop('drawing', None)
                save()
                return self.result(document, None)
            return self.result(document, self.rebuild(folder, document, save))

    @staticmethod
    def result(document, job):
        return {'document': MechService.public(document), **({'job': job.id} if job else {})}

    def preview_finish(self, document_id, request):
        operation = request.get('operation')
        if (request.keys() != {'revision', 'operation'} or type(request['revision']) is not int
                or type(operation) is not dict or operation.get('op') != 'edge-finish'
                or operation.keys() != {'op', 'kind', 'id', 'edge', 'amount'}
                or type(operation['id']) is not str):
            raise JobError(400, 'A finish preview requires a saved revision and one edge finish.')
        with self.write_lock():
            folder, document = self.load(document_id)
            if request['revision'] != document['revision']:
                raise JobError(409, 'This document changed. Reopen it before previewing the finish.')
            document['operations'] = operations_value([*document['operations'], operation])
            return self.rebuild(folder, document, None, preview_target=operation['id'])

    def download(self, document_id):
        folder, document = self.load(document_id)
        base_format = document['baseFormat']
        base = None
        if base_format:
            source = input_file(folder, base_format)
            if not unlinked_path(source) or not source.is_file() or source.stat().st_size > MAX_BASE:
                raise JobError(410, 'The saved modeling base is unavailable.')
            base = {
                'format': base_format, 'data': b64encode(source.read_bytes()).decode('ascii'),
                'hints': document['hints'],
            }
        return encoding({
            'version': 1, 'name': document['name'], 'operations': document['operations'], 'base': base,
        })

    def rebuild(self, folder, document, save, *, preview_target=None):
        manager = self.manager
        base_format = document['baseFormat']
        if base_format:
            source = input_file(folder, base_format)
            if not unlinked_path(source) or not source.is_file() or source.stat().st_size > MAX_BASE:
                raise JobError(410, 'The saved modeling base is unavailable.')
        job = manager.reserve(MAX_BASE, 'brep')
        published = False
        try:
            scratch = job.folder / 'scratch'
            scratch.mkdir()
            if base_format:
                base_folder = scratch / 'base'
                base_folder.mkdir()
                (base_folder / 'scratch').mkdir()
                shutil.copyfile(source, input_file(base_folder, base_format))
                if base_format == 'fcstd':
                    job.expanded_bytes = expanded_fcstd_size(source)
            (scratch / 'request.json').write_bytes(encoding({
                'hasBase': bool(base_format), 'hints': document['hints'], 'operations': geometry_of(document['operations']),
                'drawingTarget': drawing_target(document['operations']) if preview_target is None else None,
                'previewTarget': preview_target,
            }))
            with manager.lock:
                if manager.closed or job.cancel_requested:
                    raise JobError(409, 'The local modeling operation was stopped.')
                manager.guard_work(job)
                job.state = 'running'
                job.message = 'Replaying the local modeling recipe…'
                job.process = subprocess.Popen(
                    [str(manager.executable), '-B', str(ROOT / 'mech_worker.py'), str(scratch)],
                    **manager.process_options(job.folder, scratch),
                )
            try:
                code = job.process.wait(timeout=MAX_BUILD_SECONDS)
            except subprocess.TimeoutExpired as error:
                job.process.kill()
                job.process.wait()
                raise JobError(504, 'Modeling exceeded the 38-second native geometry limit.') from error
            if job.cancel_requested:
                raise JobError(409, 'The local modeling operation was cancelled.')
            try:
                result = bounded_json(scratch / 'result.json', MAX_DOCUMENT)
            except ValueError as error:
                raise JobError(500, 'The modeling engine returned no result.') from error
            if code or 'error' in result:
                raise JobError(422, result.get('error', 'The native model could not be generated.'))
            if preview_target is not None:
                return result
            document['objects'] = result['objects']
            document['drawing'] = result.get('drawing')
            validate_joints(document['operations'], document['objects'])
            with manager.lock:
                if manager.closed or job.cancel_requested:
                    raise JobError(409, 'The local modeling operation was stopped.')
                if result['hasGeometry']:
                    for path in scratch.iterdir():
                        if path.name in {'input.brep', 'gap.json', 'measurement-frame.json'} or path.name.startswith('mesh-'):
                            path.replace(job.folder / path.name)
                    job.input_bytes = job.source.stat().st_size
                    job.expanded_bytes = 0
                    (scratch / 'metadata.json').replace(job.folder / 'metadata.json')
                save()
                if result['hasGeometry']:
                    job.state = 'ready'
                    manager.remove(job, keep_output=True)
                    manager.active = None
                    published = True
            return job if published else None
        except (ValueError, TypeError) as error:
            raise JobError(422, str(error)) from error
        finally:
            if not published:
                manager.abort_upload(job)
