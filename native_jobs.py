"""Bounded local native job lifecycle and resource checks."""

from contextlib import contextmanager
from dataclasses import dataclass
import ctypes
import json
import os
from pathlib import Path
import secrets
import shutil
import stat
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from time import monotonic

from cad_formats import BY_ID, capabilities, expanded_fcstd_size, input_file

MIB = 1024**2
GIB = 1024**3
ENGINE = 'FreeCAD/OpenCascade'
MAX_FILE_BYTES = 2 * GIB
MAX_JOBS = 3
MAX_JOB_DISK_BYTES = 16 * GIB
MIN_FREE_DISK = 100 * GIB
MAX_NATIVE_SECONDS = 25 * 60
MAX_MEASUREMENT_SECONDS = 25
MAX_OUTPUT_BYTES = 512 * MIB
MAX_EXPORT_SECONDS = 180
MAX_EXPORT_BYTES = 512 * MIB
ROOT = Path(__file__).absolute().parent


class JobError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def unlinked_path(path):
    for part in (path, *path.parents):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or (
            getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            return False
    return True


def available_memory():
    if os.name == 'nt':
        class MemoryStatus(ctypes.Structure):
            _fields_ = [('length', ctypes.c_uint32), ('load', ctypes.c_uint32)] + [
                (name, ctypes.c_uint64) for name in (
                    'total_physical', 'available_physical', 'total_pagefile', 'available_pagefile',
                    'total_virtual', 'available_virtual', 'available_extended_virtual',
                )
            ]

        status = MemoryStatus()
        status.length = ctypes.sizeof(status)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            raise OSError('Could not determine available physical memory.')
        return status.available_physical
    return os.sysconf('SC_AVPHYS_PAGES') * os.sysconf('SC_PAGE_SIZE')


def native_python(override=None):
    if override:
        path = Path(override).expanduser().absolute()
        return path if path.is_file() else None
    program_roots = [Path.home() / 'AppData' / 'Local' / 'Programs']
    local = os.environ.get('LOCALAPPDATA')
    if local:
        program_roots.insert(0, Path(local) / 'Programs')
    for programs in program_roots:
        preferred = programs / 'FreeCAD 1.1' / 'bin' / 'python.exe'
        if preferred.is_file():
            return preferred
        versions = sorted(programs.glob('FreeCAD */bin/python.exe'), reverse=True)
        if versions:
            return versions[0]
    return None


def child_environment(folder):
    environment = os.environ.copy()
    for variable in ('TEMP', 'TMP', 'TMPDIR'):
        environment[variable] = str(folder)
    environment['PYTHONDONTWRITEBYTECODE'] = '1'
    return environment


@dataclass
class Job:
    id: str
    folder: Path
    input_bytes: int
    format_id: str = 'step'
    process: subprocess.Popen | None = None
    thread: Thread | None = None
    state: str = 'queued'
    message: str = 'Receiving CAD file…'
    cancel_requested: bool = False
    gap_error: str | None = None
    expanded_bytes: int = 0
    disassembly_cache: dict | None = None

    @property
    def source(self):
        return input_file(self.folder, self.format_id)


class JobManager:
    def __init__(self, directory=ROOT / 'jobs', executable=None):
        self.directory = directory.absolute()
        self.executable = native_python(executable)
        self.jobs = {}
        self.active = None
        self.measurement = None
        self.closed = False
        self.lock = Lock()
        if not unlinked_path(self.directory):
            raise ValueError('Native job storage must use a direct local directory.')
        self.directory.mkdir(exist_ok=True)
        self.available = self.probe() if self.executable else False

    def probe(self):
        try:
            with TemporaryDirectory(prefix='native-probe-', dir=self.directory) as scratch:
                result = subprocess.run(
                    [str(self.executable), '-B', '-c', 'import FreeCAD, Part, Mesh, MeshPart'],
                    timeout=20, **self.process_options(self.directory, Path(scratch))
                )
                return result.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False

    def process_options(self, folder, scratch):
        return {
            'cwd': folder, 'env': child_environment(scratch), 'stdin': subprocess.DEVNULL,
            'stdout': subprocess.DEVNULL, 'stderr': subprocess.DEVNULL,
            'creationflags': subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
        }

    def capabilities(self):
        return {
            'native': self.available, 'maxFileBytes': MAX_FILE_BYTES, 'engine': ENGINE,
            'formats': capabilities(self.available),
        }

    def guard_memory(self, input_bytes):
        estimated_bytes = input_bytes * 24 + 512 * MIB
        try:
            available = available_memory()
        except (OSError, ValueError):
            raise JobError(503, 'Available physical memory could not be verified.') from None
        if estimated_bytes > available * .6:
            raise JobError(
                413, f'Native import needs approximately {estimated_bytes / GIB:.1f} GiB within '
                f'60% of currently available RAM ({available / GIB:.1f} GiB).'
            )

    def retained_bytes(self):
        total = 0
        pending = [self.directory]
        while pending:
            for path in pending.pop().iterdir():
                if not unlinked_path(path):
                    continue
                if path.is_dir():
                    pending.append(path)
                elif path.is_file():
                    total += path.stat().st_size
        return total

    def reserve(self, input_bytes, format_id='step'):
        if not self.available:
            raise JobError(503, 'FreeCAD/OpenCascade native import is unavailable.')
        if not 1 <= input_bytes <= MAX_FILE_BYTES:
            raise JobError(413, 'The native CAD upload must be between 1 byte and 1 GiB.')
        with self.lock:
            if self.closed or self.active or self.measurement:
                raise JobError(409, 'The local geometry engine is busy. Try again after the active job stops.')
            self.guard_memory(input_bytes)
            if not unlinked_path(self.directory):
                raise JobError(503, 'Native job storage must use a direct local directory.')
            if shutil.disk_usage(self.directory).free - (input_bytes * 8 + 256 * MIB) < MIN_FREE_DISK:
                raise JobError(507, 'Native import would cross the 100 GiB workspace drive reserve.')
            while len(self.jobs) >= MAX_JOBS:
                oldest = next(iter(self.jobs))
                if not self.remove(self.jobs[oldest]):
                    raise JobError(409, 'The oldest studio render is still stopping. Try again shortly.')
                del self.jobs[oldest]
            if self.retained_bytes() + input_bytes + MAX_OUTPUT_BYTES > MAX_JOB_DISK_BYTES:
                raise JobError(507, 'Native job storage exceeds its 8 GiB budget.')
            job_id = secrets.token_hex(16)
            directory = self.directory / job_id
            directory.mkdir()
            job = Job(job_id, directory, input_bytes, format_id)
            self.active = job
            self.jobs[job_id] = job
            return job

    def remove(self, job, keep_output=False):
        # Each job path is the exact directory created by reserve.
        if job.folder.parent != self.directory or not unlinked_path(job.folder) or not job.folder.is_dir():
            return True
        if not keep_output:
            from render_service import discard_render

            try:
                discarded = discard_render(job.folder)
            except OSError:
                discarded = False
            if not discarded:
                return False
        scratch = job.folder / 'scratch'
        if scratch.is_dir() and unlinked_path(scratch) and scratch.resolve().parent == job.folder.resolve():
            # This subtree was given to this job's worker as TEMP/TMP/TMPDIR.
            try:
                shutil.rmtree(scratch)
            except OSError:
                pass
        for path in job.folder.iterdir():
            if keep_output and (
                path.name in {'metadata.json', 'gap.json', job.source.name, 'measurement-frame.json'}
                or path.name.startswith('mesh-')
            ):
                continue
            if path.name in {
                job.source.name, 'progress.json', 'progress.tmp', 'disassembly-progress.json', 'disassembly-progress.tmp', 'metadata.json', 'metadata.tmp',
                'gap.json', 'gap.tmp', 'error.json', 'error.tmp',
                'measurement-frame.json', 'measurement-frame.tmp',
            } or path.name.startswith('mesh-'):
                try:
                    path.unlink()
                except OSError:
                    continue
        if not keep_output:
            try:
                job.folder.rmdir()
            except OSError:
                pass
        return True

    def abort_upload(self, job):
        with self.lock:
            if self.active is job:
                self.active = None
            self.jobs.pop(job.id, None)
            self.remove(job)

    def start(self, job):
        with self.lock:
            job.message = 'Waiting for FreeCAD…'
            job.thread = Thread(target=self.run, args=(job,), daemon=True)
            job.thread.start()

    @staticmethod
    def read_status(path, limit=64 * 1024):
        try:
            if unlinked_path(path) and path.stat().st_size <= limit:
                return json.loads(path.read_bytes())
        except (OSError, ValueError):
            pass
        return {}

    def run(self, job):
        error = None
        try:
            with self.lock:
                if job.cancel_requested:
                    return
                if job.format_id == 'fcstd':
                    job.expanded_bytes = expanded_fcstd_size(job.source)
                self.guard_work(job)
                job.state = 'running'
                job.message = 'Starting the local geometry engine…'
                scratch = job.folder / 'scratch'
                scratch.mkdir()
                job.process = subprocess.Popen(
                    [str(self.executable), '-B', str(ROOT / 'native_engine.py'), str(job.folder)],
                    **self.process_options(job.folder, scratch)
                )
            exit_code = job.process.wait(timeout=MAX_NATIVE_SECONDS)
            if exit_code:
                error = 'The native geometry engine exited before finishing.'
        except subprocess.TimeoutExpired:
            self.stop_process(job)
            job.process.wait()
            error = 'Native geometry processing exceeded 15 minutes.'
        except (JobError, OSError, ValueError) as exception:
            error = str(exception)
        finally:
            with self.lock:
                if (job.folder / 'metadata.json').is_file():
                    job.state = 'ready'
                    if job.cancel_requested:
                        job.gap_error = 'Gap analysis cancelled.'
                    elif not (job.folder / 'gap.json').is_file():
                        job.gap_error = error or 'Native geometry analysis returned no gap result.'
                else:
                    job.state = 'cancelled' if job.cancel_requested else 'error'
                    failure = self.read_status(job.folder / 'error.json')
                    job.message = (
                        'Native import cancelled.' if job.cancel_requested else
                        failure.get('message') or error or 'Native geometry processing returned no meshes.'
                    )
                self.remove(job, keep_output=job.state == 'ready')
                if self.active is job:
                    self.active = None

    @staticmethod
    def stop_process(job):
        if job.process is not None and job.process.poll() is None:
            try:
                job.process.kill()
            except ProcessLookupError:
                pass

    def cancel(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise JobError(404, 'Native job not found.')
            if self.active is job:
                job.cancel_requested = True
                self.stop_process(job)

    def get(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise JobError(404, 'Native job not found.')
            return job

    def status(self, job):
        with self.lock:
            if (job.folder / 'metadata.json').is_file():
                return {'state': 'ready', 'progress': 100, 'message': 'Native model ready.'}
            progress = self.read_status(job.folder / 'progress.json')
            return {
                'state': job.state, 'message': progress.get('message', job.message),
                'progress': progress.get('progress', 0),
            }

    def gap(self, job):
        with self.lock:
            result = self.read_status(job.folder / 'gap.json')
            if result:
                return result
            if job.gap_error or job.state in {'error', 'cancelled'}:
                return {
                    'state': 'cancelled' if job.cancel_requested else 'error',
                    'message': job.gap_error or job.message,
                }
            return {'state': 'running', 'message': 'Computing OpenCascade BRep distances…'}

    @contextmanager
    def operation(self, job, request, timeout, description, target=None):
        with self.lock:
            if self.jobs.get(job.id) is not job or job.state not in {'running', 'ready'}:
                raise JobError(404, 'Native model not found.')
            if self.closed or self.active or self.measurement:
                raise JobError(409, 'The local geometry engine is busy. Try again shortly.')
            if not unlinked_path(job.source) or not job.source.is_file():
                raise JobError(410, 'The native geometry source is unavailable. Open the CAD file again.')
            output_budget = MAX_EXPORT_BYTES if target else 0
            self.guard_work(job, output_budget)
            scratch = job.folder / 'scratch'
            scratch.mkdir()
            try:
                process = subprocess.Popen(
                    [
                        str(self.executable), '-B', str(ROOT / 'native_engine.py'), str(job.folder),
                        json.dumps(request, separators=(',', ':'), allow_nan=False),
                    ],
                    **self.process_options(job.folder, scratch),
                )
            except OSError:
                self.remove(job, keep_output=True)
                raise
            self.measurement = job, process
            self.measurement_kind = request.get('kind')
            self.measurement_started = monotonic()
        try:
            try:
                if target:
                    self.wait_export(process, target, timeout)
                code = process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise JobError(504, f'Native {description} exceeded {timeout} seconds.') from None
            result = self.read_status(scratch / 'measurement.json', 1024 * 1024 if request.get('kind') == 'disassembly' else 64 * 1024)
            if code or not result:
                raise JobError(500, f'The native geometry engine returned no {description}.')
            if result.get('state') == 'error':
                raise JobError(422, result['message'])
            yield result
        finally:
            with self.lock:
                self.remove(job, keep_output=not self.closed)
                self.measurement = None
                self.measurement_kind = None

    def guard_work(self, job, output_budget=0):
        self.guard_memory(max(job.input_bytes, job.expanded_bytes))
        scratch_budget = job.expanded_bytes + output_budget
        if shutil.disk_usage(self.directory).free - (job.input_bytes * 8 + 256 * MIB + scratch_budget) < MIN_FREE_DISK:
            raise JobError(507, 'Native CAD processing would cross the 100 GiB workspace drive reserve.')
        if scratch_budget and self.retained_bytes() + scratch_budget > MAX_JOB_DISK_BYTES:
            raise JobError(507, 'Native job storage exceeds its 8 GiB budget.')

    @staticmethod
    def wait_export(process, target, timeout):
        from time import monotonic

        deadline = monotonic() + timeout
        while process.poll() is None:
            if target.is_file() and target.stat().st_size > MAX_EXPORT_BYTES:
                process.kill()
                process.wait()
                raise JobError(413, 'The native export exceeds the 192 MiB output budget.')
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(process.args, timeout)
            try:
                process.wait(timeout=min(.1, remaining))
            except subprocess.TimeoutExpired:
                pass

    def disassembly_status(self, job):
        with self.lock:
            running = bool(self.measurement and self.measurement[0] is job and getattr(self, 'measurement_kind', None) == 'disassembly')
            if running:
                result = self.read_status(job.folder / 'disassembly-progress.json')
                return dict(result, state='running', seconds=round(monotonic()-self.measurement_started, 1))
            if job.disassembly_cache is not None:
                result = job.disassembly_cache
                return {'state': 'ready', 'completed': len(result.get('plan', [])), 'total': len(result.get('parts', []))-1}
            return {'state': 'idle'}

    def cancel_disassembly(self, job):
        with self.lock:
            if self.measurement and self.measurement[0] is job and getattr(self, 'measurement_kind', None) == 'disassembly':
                process = self.measurement[1]
                if process.poll() is None:
                    process.kill()
                    return {'state': 'cancelled'}
            return {'state': 'idle'}

    def disassembly(self, job, overrides=None, refresh=False):
        if not refresh and not overrides and job.disassembly_cache is not None:
            return job.disassembly_cache
        with self.operation(job, {'kind': 'disassembly', 'overrides': overrides or {}}, 210, 'disassembly analysis') as result:
            if not overrides:
                job.disassembly_cache = result
            return result

    def measure(self, job, request):
        with self.operation(job, request, MAX_MEASUREMENT_SECONDS, 'measurement') as result:
            return result

    @contextmanager
    def export(self, job, format_id):
        item = BY_ID[format_id]
        if BY_ID[job.format_id].kind == 'mesh' and item.kind != 'mesh':
            raise JobError(422, 'Mesh sources can be exported as STL or OBJ.')
        target = job.folder / 'scratch' / ('model' + item.extensions[0])
        with self.operation(job, {'format': format_id}, MAX_EXPORT_SECONDS, 'export', target):
            if not unlinked_path(target) or not target.is_file() or target.stat().st_size == 0:
                raise JobError(500, 'The native geometry engine returned no export file.')
            if target.stat().st_size > MAX_EXPORT_BYTES:
                raise JobError(413, 'The native export exceeds the 192 MiB output budget.')
            yield target

    def close(self):
        with self.lock:
            self.closed = True
            active = self.active
            if active:
                active.cancel_requested = True
                self.stop_process(active)
            if self.measurement and self.measurement[1].poll() is None:
                try:
                    self.measurement[1].kill()
                except ProcessLookupError:
                    pass
        if active and active.thread:
            active.thread.join(timeout=5)
        with self.lock:
            for job in self.jobs.values():
                if job is not self.active and (not self.measurement or job is not self.measurement[0]):
                    self.remove(job)
