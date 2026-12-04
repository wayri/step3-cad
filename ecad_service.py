"""Persist source-bound KiCad review projects and publish native workspace jobs."""

from base64 import b64decode
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import RLock

from cad_formats import BY_ID, expanded_fcstd_size, input_file
from ecad_github import (
    MAX_BYTES, MAX_FILES, MAX_FILE_BYTES, MIB, MODEL, SHEET, STANDARD_MODEL,
    dependency, fetch_project, model_dependency, project_path, quoted_values,
)
from native_jobs import JobError, MAX_OUTPUT_BYTES, MIN_FREE_DISK, ROOT, unlinked_path

PROJECT_ID = re.compile(r'[0-9a-f]{32}')
MAX_PROJECTS = 32
MAX_MANIFEST = 16 * MIB
MAX_ASSET = 128 * MIB
MAX_STORAGE = 2 * 1024 * MIB
SOURCE_SUFFIX = '.kicad_pcb'
REVIEW_ROOT = ROOT / 'optional-kicad-review'
KICAD_PYTHON = Path(os.environ.get('STEP1_KICAD_PYTHON',
    str(Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'KiCad/10.0/bin/python.exe')))
REVIEW_NAMES = {'review.html', 'review-manifest.json'}
BUILD_NAMES = {'board.step', 'mechanical-report.json'}


def read_json(path, limit=MAX_MANIFEST):
    if not unlinked_path(path) or not path.is_file() or not 1 <= path.stat().st_size <= limit:
        raise ValueError(f'Invalid or unavailable {path.name}.')
    return json.loads(path.read_bytes())


def write_json(path, value):
    payload = json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2).encode('utf-8')
    if len(payload) > MAX_MANIFEST:
        raise JobError(413, 'The KiCad project manifest exceeded its size budget.')
    staged = path.with_suffix('.tmp')
    staged.write_bytes(payload)
    os.replace(staged, path)


def stage_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('xb') as output:
        output.write(data)


def require_object(value):
    if not isinstance(value, dict):
        raise JobError(400, 'Provide a JSON object for this KiCad operation.')
    return value


def valid_options(value):
    value = {} if value is None else require_object(value)
    if value.keys() - {'includeDnp', 'proxyHeightMm'}:
        raise JobError(400, 'Unknown KiCad geometry option.')
    include = value.get('includeDnp', False)
    height = value.get('proxyHeightMm')
    if type(include) is not bool or (height is not None and (
            type(height) not in {int, float} or not 0 < height <= 100)):
        raise JobError(400, 'Select a proxy height between 0 and 100 mm and a Boolean DNP policy.')
    return {'includeDnp': include, 'proxyHeightMm': height}


def valid_placement(value):
    value = require_object(value)
    translation = value.get('translation')
    rotation = require_object(value.get('rotation'))
    axis = rotation.get('axis')
    angle = rotation.get('angleDegrees')
    if (not isinstance(translation, list) or len(translation) != 3
            or any(type(item) not in {int, float} or not -1e5 <= item <= 1e5 for item in translation)
            or axis != [0, 0, 1] or type(angle) not in {int, float} or not -360 <= angle <= 360):
        raise JobError(400, 'Provide a bounded millimetre translation and a Z-axis yaw in degrees.')
    return {'translation': translation, 'rotation': {'axis': [0, 0, 1], 'angleDegrees': angle}}


def valid_tray(value):
    limits = {'wallMm': (0.5, 30), 'clearanceMm': (0.1, 50)}
    if (not isinstance(value, dict) or set(value) != set(limits) or
            any(type(value[key]) not in {int, float} or not low <= value[key] <= high
                for key, (low, high) in limits.items())):
        raise JobError(400, 'Use a tray wall of 0.5–30 mm and clearance of 0.1–50 mm.')
    return value


def check_paths(paths):
    seen = {}
    for path in paths:
        pieces = path.split('/')
        for end in range(1, len(pieces) + 1):
            part = '/'.join(pieces[:end])
            key = part.casefold()
            is_file = end == len(pieces)
            previous = seen.setdefault(key, (part, is_file))
            if previous != (part, is_file):
                raise JobError(400, 'KiCad project paths collide on this filesystem.')


def checked_local_files(body):
    files = body.get('files')
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
        raise JobError(400, f'Provide between 1 and {MAX_FILES} KiCad project files.')
    supplied = {}
    total = 0
    for item in files:
        item = require_object(item)
        path = project_path(item.get('path'))
        content = item.get('content')
        if path in supplied:
            raise JobError(400, 'A KiCad project path was supplied more than once.')
        maximum = min(MAX_FILE_BYTES, MAX_BYTES - total)
        if not isinstance(content, str) or not 1 <= len(content) <= (maximum + 2) // 3 * 4:
            raise JobError(413, 'KiCad input exceeded the file or byte intake limit.')
        try:
            data = b64decode(content, validate=True)
        except ValueError as error:
            raise JobError(400, 'KiCad files must contain valid base64 data.') from error
        if not 1 <= len(data) <= maximum:
            raise JobError(413, 'KiCad input exceeded the file or byte intake limit.')
        supplied[path] = data
        total += len(data)
    return supplied


def safe_review_inputs(board, files, diagnostics):
    """Portable Web Export follows model and sheet paths; admit only staged paths."""
    for source in quoted_values(MODEL, files[board]):
        standard = STANDARD_MODEL.fullmatch(source)
        if '\\' not in source and not Path(source).drive and not source.startswith('/'):
            if model_dependency(board, source) or (standard and model_dependency(board, standard[1])):
                continue
        diagnostics.append('2D review skipped because a PCB model uses an unsupported or external path.')
        return None
    root_sheet = PurePosixPath(board).with_suffix('.kicad_sch').as_posix()
    if root_sheet not in files:
        diagnostics.append('The same-name root schematic was not supplied. PCB review remains available.')
        return False
    found = {root_sheet}
    folded = {path.casefold() for path in files}
    pending = [root_sheet]
    for sheet in pending:
        for source in quoted_values(SHEET, files[sheet]):
            child = dependency(sheet, source, {'.kicad_sch'})
            if child is None or '\\' in source:
                diagnostics.append('Schematic review omitted because a sheet path leaves the staged source scope.')
                return False
            if child not in files and child.casefold() not in folded:
                diagnostics.append(f'Missing schematic sheet: {child}')
            if child in files and child not in found:
                found.add(child)
                pending.append(child)
            elif child not in files and child.casefold() in folded:
                diagnostics.append('Schematic review omitted because a sheet path differs in case from its source.')
                return False
    return True


class EcadService:
    def __init__(self, jobs, directory=ROOT / 'ecad-projects', *, review_root=REVIEW_ROOT,
                 kicad_python=KICAD_PYTHON, transport=None):
        self.jobs = jobs
        self.directory = Path(directory).absolute()
        self.review_root = Path(review_root)
        self.kicad_python = Path(kicad_python)
        self.transport = transport
        self.lock = RLock()
        if not unlinked_path(self.directory):
            raise ValueError('KiCad projects require a direct local directory.')
        self.directory.mkdir(exist_ok=True)
        from ecad_changes import EcadChanges
        self.changes = EcadChanges(self)

    def project_folders(self):
        return sorted(path for path in self.directory.iterdir() if PROJECT_ID.fullmatch(path.name)
                      and unlinked_path(path) and path.is_dir())

    def load(self, identifier):
        if not isinstance(identifier, str) or not PROJECT_ID.fullmatch(identifier):
            raise JobError(404, 'KiCad project not found.')
        folder = self.directory / identifier
        try:
            manifest = read_json(folder / 'project.json')
        except (ValueError, OSError) as error:
            raise JobError(404, 'KiCad project not found.') from error
        if not isinstance(manifest, dict) or manifest.get('id') != identifier:
            raise JobError(404, 'KiCad project not found.')
        return folder, manifest

    def get(self, identifier):
        return self.load(identifier)[1]

    def list(self):
        projects = []
        for path in self.project_folders():
            try:
                manifest = self.get(path.name)
            except JobError as error:
                if error.code != 404:
                    raise
                continue
            projects.append({key: manifest[key] for key in ('id', 'boardPath', 'source')})
        return projects

    def original(self, identifier, path=None):
        folder, manifest = self.load(identifier)
        path = manifest['boardPath'] if path is None else project_path(path)
        if path not in {entry['path'] for entry in manifest['files']}:
            raise JobError(404, 'Original KiCad source file not found.')
        result = folder / 'source' / path
        if not unlinked_path(result) or not result.is_file():
            raise JobError(404, 'Original KiCad source file not found.')
        return result

    def asset(self, identifier, name):
        folder, manifest = self.load(identifier)
        if name in REVIEW_NAMES:
            path = folder / name
        elif name in BUILD_NAMES and manifest.get('geometry'):
            revision = manifest['geometry'].get('jobId', '')
            if not PROJECT_ID.fullmatch(revision):
                raise JobError(404, 'KiCad asset not found.')
            path = folder / revision / name
        else:
            raise JobError(404, 'KiCad asset not found.')
        if not unlinked_path(path) or not path.is_file() or path.stat().st_size > MAX_ASSET:
            raise JobError(404, 'KiCad asset not found.')
        return path

    def create_local(self, body):
        body = require_object(body)
        board = project_path(body.get('boardPath'))
        options = valid_options(body.get('options'))
        files = checked_local_files(body)
        return self.create(board, files, {}, {'kind': 'local'}, [], options)

    def create_github(self, body):
        body = require_object(body)
        options = valid_options(body.get('options'))
        return self.create(*fetch_project(body, self.transport), options)

    def create(self, board, files, blobs, source, diagnostics, options, prepare=None):
        if board not in files or not board.lower().endswith(SOURCE_SUFFIX):
            raise JobError(400, 'Select the saved .kicad_pcb included in this KiCad project.')
        if not files[board].lstrip(b'\xef\xbb\xbf \t\r\n').startswith(b'(kicad_pcb'):
            raise JobError(422, 'The selected file is not a native KiCad board.')
        check_paths(files)
        entries = []
        for path, data in sorted(files.items()):
            entry = {'path': path, 'size': len(data), 'sha256': sha256(data).hexdigest()}
            if path in blobs:
                entry['gitBlob'] = blobs[path]
            entries.append(entry)
        identifier = secrets.token_hex(16)
        root_sheet = PurePosixPath(board).with_suffix('.kicad_sch').as_posix()
        manifest = {'id': identifier, 'boardPath': board, 'source': source, 'files': entries,
                    'schematicPath': root_sheet if root_sheet in files else None, 'options': options,
                    'diagnostics': diagnostics, 'geometry': None}
        with self.lock, TemporaryDirectory(prefix='intake-', dir=self.directory) as scratch:
            estimated = sum(entry['size'] for entry in entries) + MAX_ASSET
            self.guard_storage(estimated)
            if len(self.project_folders()) >= MAX_PROJECTS:
                raise JobError(507, 'The local KiCad project count reached its storage limit.')
            staged = Path(scratch) / identifier
            try:
                for path, content in files.items():
                    stage_file(staged / 'source' / path, content)
            except OSError as error:
                raise JobError(422, 'The KiCad source paths could not be staged safely.') from error
            manifest['review'] = self.review(staged, board, files, diagnostics)
            manifest['diagnostics'] = list(dict.fromkeys(diagnostics))[:200]
            write_json(staged / 'project.json', manifest)
            result = prepare(staged, manifest) if prepare else manifest
            staged.rename(self.directory / identifier)
        return result

    def guard_storage(self, budget):
        if shutil.disk_usage(self.directory).free - budget < MIN_FREE_DISK:
            raise JobError(507, 'The KiCad project would cross the 100 GiB workspace drive reserve.')
        retained = 0
        pending = self.project_folders()
        while pending:
            for item in pending.pop().iterdir():
                if not unlinked_path(item):
                    continue
                if item.is_dir():
                    pending.append(item)
                elif item.is_file():
                    retained += item.stat().st_size
                    if retained + budget > MAX_STORAGE:
                        raise JobError(507, 'The local KiCad project storage reached its 2 GiB limit.')

    def review(self, staged, board, files, diagnostics):
        status = {'available': False, 'manifestAvailable': False, 'includesSchematic': False}
        if not (self.review_root / 'portable_web_export_plugin' / 'cli.py').is_file():
            diagnostics.append('WayriCAD Portable Web Export is unavailable.')
            return status
        sheets = safe_review_inputs(board, files, diagnostics)
        if sheets is None:
            return status
        with TemporaryDirectory(prefix='web-review-', dir=staged) as scratch:
            # The exporter scans the same-name schematic even with --no-schematic.
            source = staged / 'source' / board
            if not sheets:
                source = Path(scratch) / source.name
                source.write_bytes(files[board])
            command = [str(self.kicad_python), '-I', '-B', '-c',
                       'import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); '
                       'runpy.run_module("portable_web_export_plugin.cli",run_name="__main__")',
                       str(self.review_root), str(source), str(staged / 'review.html'), '--no-3d',
                       '--manifest', str(staged / 'review-manifest.json')]
            if not sheets:
                command.append('--no-schematic')
            process_options = self.jobs.process_options(staged, Path(scratch))
            environment = process_options['env']
            for key in list(environment):
                if key.upper().startswith('KICAD') or key.upper() == 'KISYS3DMOD':
                    del environment[key]
            try:
                subprocess.run(command, check=True, timeout=18, **process_options)
                review_manifest = read_json(staged / 'review-manifest.json', 4 * MIB)
                html = staged / 'review.html'
                if not 1 <= html.stat().st_size <= MAX_ASSET:
                    raise ValueError('Review HTML exceeded the artifact budget.')
                status.update(available=True, manifestAvailable=True, includesSchematic=sheets,
                              viewer=review_manifest.get('viewer'))
            except (subprocess.SubprocessError, ValueError, OSError):
                for name in REVIEW_NAMES:
                    (staged / name).unlink(missing_ok=True)
                diagnostics.append('WayriCAD could not create the bounded 2D review export.')
        return status

    def mechanical(self, identifier, jobId, placement, tray=None):
        placement = valid_placement(placement)
        if tray is not None:
            tray = valid_tray(tray)
            if jobId is not None:
                raise JobError(400, 'Choose either a generated tray or an existing enclosure.')
        if jobId is not None and (not isinstance(jobId, str) or not PROJECT_ID.fullmatch(jobId)):
            raise JobError(400, 'Select a valid enclosure workspace job.')
        with self.lock:
            folder, manifest = self.load(identifier)
            enclosure = None
            if jobId is not None:
                enclosure_job = self.jobs.get(jobId)
                if BY_ID[enclosure_job.format_id].kind != 'brep':
                    raise JobError(422, 'Select an enclosure with native solid geometry.')
                status = self.jobs.status(enclosure_job)
                path = enclosure_job.source
                if status['state'] != 'ready' or not unlinked_path(path) or not path.is_file():
                    raise JobError(409, 'The enclosure source is unavailable.')
                with self.jobs.lock:
                    if self.jobs.jobs.get(jobId) is not enclosure_job or not path.is_file():
                        raise JobError(409, 'The enclosure source is unavailable.')
                    if not 1 <= path.stat().st_size <= MAX_BYTES:
                        raise JobError(413, 'The enclosure source exceeds the 64 MiB limit.')
                    enclosure = (path.read_bytes(), enclosure_job.format_id, jobId)
            elif tray is None and not manifest.get('mechanical'):
                raise JobError(400, 'Choose an enclosure job before running a mechanical check.')
            return self.rebuild(folder, manifest, manifest['options'], enclosure, placement, tray)

    def build(self, identifier, options=None):
        with self.lock:
            folder, manifest = self.load(identifier)
            options = manifest['options'] if options is None else valid_options(options)
            return self.rebuild(folder, manifest, options)

    def worker(self, job, command, stage, timeout, description):
        manager = self.jobs
        config = stage / 'config'
        config.mkdir(exist_ok=True)
        process_options = manager.process_options(stage, config)
        process_options['env']['KICAD_CONFIG_HOME'] = str(config)
        process_options['env']['XDG_CONFIG_HOME'] = str(config)
        with manager.lock:
            if manager.closed or job.cancel_requested:
                raise JobError(409, 'The KiCad geometry operation was stopped.')
            manager.guard_work(job)
            job.state = 'running'
            job.message = description
            job.process = subprocess.Popen(command, **process_options)
        try:
            code = job.process.wait(timeout=timeout)
        except subprocess.TimeoutExpired as error:
            job.process.kill()
            job.process.wait()
            raise JobError(504, f'{description} exceeded the {timeout}-second native limit.') from error
        if job.cancel_requested:
            raise JobError(409, 'The KiCad geometry operation was cancelled.')
        if code:
            raise JobError(422, f'{description} failed (exit {code}).')

    def enclosure_snapshot(self, folder, manifest):
        previous = manifest.get('mechanical')
        if previous:
            revision = manifest['geometry']['jobId']
            format_id = previous['enclosure']['format']
            source = input_file(folder / revision / 'enclosure', format_id)
            if not unlinked_path(source) or not source.is_file() or not 1 <= source.stat().st_size <= MAX_BYTES:
                raise JobError(410, 'The saved enclosure source is unavailable.')
            content = source.read_bytes()
            if sha256(content).hexdigest() != previous['enclosure']['sha256']:
                raise JobError(410, 'The saved enclosure no longer matches its recorded hash.')
            return (content, format_id, previous['enclosure']['sourceJobId'])
        return None

    def rebuild(self, folder, manifest, options, enclosure=None, placement=None, tray=None):
        if not self.kicad_python.is_file():
            raise JobError(503, 'The KiCad PCB extraction runtime is unavailable.')
        manager = self.jobs
        previous = manifest.get('mechanical')
        if enclosure is None and tray is None:
            tray = (previous or {}).get('tray')
            if tray is None:
                enclosure = self.enclosure_snapshot(folder, manifest)
        if enclosure or tray:
            self.guard_storage(MAX_BYTES + MAX_ASSET + MAX_OUTPUT_BYTES)
            placement = placement if placement is not None else previous['placement']
        else:
            self.guard_storage(MAX_ASSET + MAX_OUTPUT_BYTES)
        estimate = sum(entry['size'] for entry in manifest['files'])
        if enclosure:
            estimate += len(enclosure[0])
        job = manager.reserve(estimate, 'brep')
        published = False
        try:
            stage = job.folder / 'scratch'
            stage.mkdir()
            files = {entry['path']: entry for entry in manifest['files']}
            for path, entry in files.items():
                source = folder / 'source' / path
                if not unlinked_path(source) or not source.is_file() or source.stat().st_size != entry['size']:
                    raise JobError(410, 'A saved KiCad source file is unavailable or changed.')
                content = source.read_bytes()
                if sha256(content).hexdigest() != entry['sha256']:
                    raise JobError(410, 'A saved KiCad source file no longer matches its recorded hash.')
                stage_file(stage / 'source' / path, content)
            board = manifest['boardPath']
            self.worker(job, [str(self.kicad_python), '-I', '-B', str(ROOT / 'ecad_extract.py'),
                              str(stage / 'source'), board, str(stage / 'extract.json')], stage, 25, 'KiCad PCB extraction')
            extracted = read_json(stage / 'extract.json')
            models = {}
            for component in extracted['components']:
                for model in component['models']:
                    raw = model['source']
                    path = model_dependency(board, raw)
                    if path in files and PurePosixPath(path).suffix.lower() in {'.step', '.stp'}:
                        models[raw] = 'source/' + path
            write_json(stage / 'models.json', models)
            write_json(stage / 'options.json', options)
            native = [str(manager.executable), '-B']
            self.worker(job, [*native, str(ROOT / 'ecad_geometry.py'), str(stage)], stage, 60,
                        'PCB substrate and component geometry')
            result = read_json(stage / 'owners.json')
            owners = result['owners']
            geometry = stage / 'geometry.brep'
            manifest['mechanical'] = None
            checks = None
            if enclosure or tray:
                content, format_id, source_id = enclosure if enclosure else (None, 'brep', None)
                target = input_file(stage / 'enclosure', format_id)
                target.parent.mkdir()
                if tray:
                    write_json(stage / 'tray.json', tray)
                else:
                    target.write_bytes(content)
                    if format_id == 'fcstd':
                        job.expanded_bytes = expanded_fcstd_size(target)
                write_json(stage / 'placement.json', placement)
                self.worker(job, [*native, str(ROOT / 'ecad_mechanical.py'), str(stage)], stage, 65,
                            'PCB and enclosure clearance check')
                geometry = stage / 'combined.brep'
                owners = read_json(stage / 'combined-owners.json')['owners']
                checks = read_json(stage / 'clearance-report.json', MIB)
                manifest['mechanical'] = {'placement': placement, 'checks': checks, 'enclosure': {
                    'format': format_id, 'sha256': checks['enclosureSha256'], 'size': target.stat().st_size, 'sourceJobId': source_id,
                }}
                if tray:
                    manifest['mechanical']['tray'] = tray
            if not 1 <= geometry.stat().st_size <= MAX_ASSET:
                raise JobError(413, 'Native KiCad geometry exceeds the artifact budget.')
            shutil.copyfile(geometry, job.source)
            self.worker(job, [*native, '-c', 'import sys; sys.path.insert(0,sys.argv[1]); '
                              'from native_engine import convert; from pathlib import Path; '
                              'convert(Path(sys.argv[2]),include_gap=False)', str(ROOT), str(job.folder)],
                        stage, 55, 'KiCad workspace tessellation')
            data = read_json(job.folder / 'metadata.json', 96 * MIB)
            meshes = data['meshes']
            data['warnings'] = result['warnings']
            data['ecad'] = {'projectId': manifest['id'], 'source': manifest['source'],
                            'boardPath': manifest['boardPath'], 'frame': result['frame']}
            if len(meshes) != len(owners) or any(owner.get('solidIndex') != index for index, owner in enumerate(owners)):
                raise JobError(422, 'KiCad solid ownership did not match the generated workspace meshes.')
            for mesh, owner in zip(meshes, owners):
                mesh['color']={'board':[.12,.40,.29],'model':[.65,.70,.75],'proxy':[.90,.60,.25],'enclosure':[.42,.52,.65]}.get(owner['kind'],[.65,.70,.75])
                mesh.update(name=owner.get('name') or owner.get('ref') or 'KiCad part', ecadUuid=owner.get('uuid'),
                            ecadReference=owner.get('ref'), ecadKind=owner['kind'], ecadSource=owner.get('source'),
                            objectId=('ecad:'+manifest['id']+':'+owner['uuid']) if owner.get('uuid') else None)
            # Native metadata may exceed the project manifest limit.
            temporary_metadata = job.folder / 'metadata.tmp'
            temporary_metadata.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding='utf-8')
            if temporary_metadata.stat().st_size > 96 * MIB:
                raise JobError(413, 'KiCad workspace metadata exceeded its budget.')
            os.replace(temporary_metadata, job.folder / 'metadata.json')
            write_json(job.folder / 'gap.json', {'state': 'unavailable', 'message': 'Use the PCB enclosure clearance check.'})
            manifest['options'] = options
            manifest['geometry'] = {'jobId': job.id, 'components': result['components'], 'frame': result['frame'],
                                    'kicad': result['kicad'], 'warnings': result['warnings'],
                                    'owners': owners, 'stepAvailable': True}
            with TemporaryDirectory(prefix='build-', dir=folder) as scratch:
                artifact = Path(scratch) / job.id
                artifact.mkdir()
                step = stage / 'geometry.step'
                if not 1 <= step.stat().st_size <= MAX_ASSET:
                    raise JobError(413, 'The PCB STEP export exceeded its artifact budget.')
                shutil.copyfile(step, artifact / 'board.step')
                if enclosure or tray:
                    shutil.copytree(stage / 'enclosure', artifact / 'enclosure')
                    shutil.copyfile(stage / 'clearance-report.json', artifact / 'mechanical-report.json')
                with manager.lock:
                    if manager.closed or job.cancel_requested:
                        raise JobError(409, 'The KiCad geometry operation was stopped.')
                    destination = folder / job.id
                    artifact.rename(destination)
                    try:
                        write_json(folder / 'project.json', manifest)
                    except (JobError, OSError):
                        destination.rename(artifact)
                        raise
                    job.input_bytes = job.source.stat().st_size
                    job.state = 'ready'
                    manager.remove(job, keep_output=True)
                    manager.active = None
                    published = True
            return {'project': manifest, 'job': {'id': job.id}, 'checks': checks}
        except (ValueError, OSError, KeyError, TypeError) as error:
            raise JobError(422, f'KiCad geometry could not be published: {error}') from error
        finally:
            if not published:
                manager.abort_upload(job)
