"""Bounded, local Cycles previews for completed STEP import jobs."""

import atexit
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import uuid


MAX_TRIANGLES = 350_000
MAX_VERTICES = 1_050_000
RESOLUTIONS = (384, 512, 768, 1024)
SAMPLES = (8, 16, 24, 32)
FINISHES = ('original', 'aluminum', 'plastic')
MAX_COMPONENTS = 1024
TIMEOUT_SECONDS = 120
DISK_RESERVE = 100 * 1024 ** 3
SCENE_SCRIPT = Path(__file__).with_name('render_scene.py').resolve()
IMAGE_NAME = 'studio-render.png'
LOCK = threading.Lock()
ACTIVE = None
RESULTS = {}


def blender_executable():
    override = os.environ.get('STEP_INSPECT_BLENDER')
    if override:
        path = Path(override)
        return path.resolve() if path.is_file() else None
    found = shutil.which('blender')
    if found:
        return Path(found).resolve()
    root = Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'Blender Foundation'
    candidates = (path for path in root.glob('Blender */blender.exe') if path.is_file())
    return max(candidates, key=lambda path: path.stat().st_mtime, default=None)


def capabilities():
    return {
        'available': blender_executable() is not None,
        'engine': 'Blender Cycles',
        'maxTriangles': MAX_TRIANGLES,
        'resolutions': list(RESOLUTIONS),
        'samples': list(SAMPLES),
        'finishes': list(FINISHES),
        'timeoutSeconds': TIMEOUT_SECONDS,
    }


def scalar(value, minimum, maximum, name):
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise ValueError(f'Invalid render {name}.')
    return value


def vector(value, name, minimum=-1e40, maximum=1e40):
    if not isinstance(value, list) or len(value) != 3:
        raise ValueError(f'Invalid render {name}.')
    return [scalar(component, minimum, maximum, name) for component in value]


def validate_settings(settings):
    keys = {'samples', 'resolution', 'finish', 'camera', 'color', 'roughness', 'metalness', 'componentAppearance'}
    if not isinstance(settings, dict) or settings.keys() - keys:
        raise ValueError('Unrecognized render settings.')
    result = {
        'samples': settings.get('samples', 16),
        'resolution': settings.get('resolution', 768),
        'finish': settings.get('finish', 'original'),
    }
    for key, choices in (('samples', SAMPLES), ('resolution', RESOLUTIONS)):
        if type(result[key]) is not int or result[key] not in choices:
            raise ValueError(f'Unsupported render {key}.')
    if result['finish'] not in FINISHES:
        raise ValueError('Unsupported render finish.')
    for key in ('roughness', 'metalness'):
        if key in settings:
            result[key] = scalar(settings[key], 0, 1, key)
    if 'color' in settings:
        result['color'] = vector(settings['color'], 'color', 0, 1)
    if 'componentAppearance' in settings:
        entries = settings['componentAppearance']
        if not isinstance(entries, list) or len(entries) > MAX_COMPONENTS:
            raise ValueError('Invalid component appearance list.')
        parts = {}
        for entry in entries:
            if not isinstance(entry, dict) or set(entry) != {'id', 'tint', 'roughness', 'metalness'}:
                raise ValueError('Invalid component appearance.')
            index, tint = entry['id'], entry['tint']
            if type(index) is not int or not 0 <= index < MAX_COMPONENTS or str(index) in parts:
                raise ValueError('Invalid or duplicate component appearance ID.')
            if tint is not None and (not isinstance(tint, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', tint)):
                raise ValueError('Invalid component color. Use sRGB hex.')
            parts[str(index)] = {
                'tint': tint,
                'roughness': scalar(entry['roughness'], 0, 1, 'component roughness'),
                'metalness': scalar(entry['metalness'], 0, 1, 'component metalness'),
            }
        result['componentAppearance'] = parts
    camera = settings.get('camera')
    if camera is not None:
        if not isinstance(camera, dict) or camera.keys() - {'position', 'target', 'up', 'span', 'aspect'}:
            raise ValueError('Invalid render camera.')
        position = vector(camera.get('position'), 'camera position')
        target = vector(camera.get('target'), 'camera target')
        up = vector(camera.get('up'), 'camera up', -1.001, 1.001)
        back = [p - t for p, t in zip(position, target)]
        length = math.hypot(*back)
        if not length or not math.hypot(*up):
            raise ValueError('Invalid render camera orientation.')
        cosine = sum(value / length * axis for value, axis in zip(back, up)) / math.hypot(*up)
        if abs(cosine) > .999999:
            raise ValueError('Invalid render camera orientation.')
        result['camera'] = {
            'position': position, 'target': target, 'up': up,
            'span': scalar(camera.get('span'), 1e-40, 1e40, 'camera span'),
            'aspect': scalar(camera.get('aspect', 1), .25, 4, 'camera aspect'),
        }
    return result


def validate_meshes(folder):
    with (folder / 'metadata.json').open(encoding='utf-8') as stream:
        meshes = json.load(stream)['meshes']
    vertices = indices = 0
    if not meshes or len(meshes) > MAX_COMPONENTS:
        raise ValueError('The model exceeds the studio renderer component budget.')
    for number, mesh in enumerate(meshes):
        vertex_count, index_count = mesh['vertexCount'], mesh['indexCount']
        if mesh['id'] != number or vertex_count < 3 or index_count < 3 or index_count % 3:
            raise ValueError('The model contains invalid render geometry.')
        vertices += vertex_count
        indices += index_count
        if vertices > MAX_VERTICES or indices > MAX_TRIANGLES * 3:
            raise ValueError(f'The model exceeds the studio renderer budget of {MAX_TRIANGLES:,} triangles.')
        if (folder / f'mesh-{number}.bin').stat().st_size != vertex_count * 12 + index_count * 4:
            raise ValueError('The model contains incomplete render geometry.')
    return len(meshes)


def render_status(job_folder):
    folder = Path(job_folder).resolve()
    with LOCK:
        entry = RESULTS.get(folder)
        if entry:
            return entry['status'].copy()
        if (folder / IMAGE_NAME).is_file():
            return {'state': 'ready'}
        return {'state': 'idle'}


def render_image(job_folder):
    folder = Path(job_folder).resolve()
    with LOCK:
        entry = RESULTS.get(folder)
        path = folder / IMAGE_NAME
        if (entry and entry['status']['state'] != 'ready') or not path.is_file():
            raise FileNotFoundError('No completed studio render.')
        return path


def start_render(job_folder, settings):
    global ACTIVE
    settings = validate_settings(settings)
    executable = blender_executable()
    if executable is None:
        raise RuntimeError('Local Blender executable was not found.')
    folder = Path(job_folder).resolve()
    count = validate_meshes(folder)
    if any(int(index) >= count for index in settings.get('componentAppearance', {})):
        raise ValueError('A component appearance refers to a different model.')
    if shutil.disk_usage(folder).free < DISK_RESERVE + 64 * 1024 ** 2:
        raise RuntimeError('Studio render requires the 100 GiB free-space reserve on the job drive.')
    with LOCK:
        if ACTIVE is not None:
            raise RuntimeError('A studio render is already running.')
        entry = {
            'status': {'state': 'running', 'id': uuid.uuid4().hex},
            'process': None, 'cancelled': threading.Event(),
        }
        RESULTS[folder] = ACTIVE = entry
        thread = threading.Thread(target=run_render, args=(folder, entry, executable, settings), daemon=True)
        entry['thread'] = thread
        thread.start()
        return entry['status'].copy()


def cancel_render(job_folder):
    folder = Path(job_folder).resolve()
    with LOCK:
        entry = RESULTS.get(folder)
        if not entry:
            return {'state': 'idle'}
        if entry is ACTIVE and entry['status']['state'] in {'running', 'cancelling'}:
            stop(entry)
            entry['status']['state'] = 'cancelling'
        return entry['status'].copy()


def discard_render(job_folder):
    """Retire render data before a job folder is removed."""
    folder = Path(job_folder).resolve()
    with LOCK:
        entry = RESULTS.get(folder)
        thread = None
        if entry is not None and entry is ACTIVE:
            stop(entry)
            thread = entry['thread']
    if thread is not None:
        thread.join(timeout=5)
        if thread.is_alive():
            return False
    with LOCK:
        if RESULTS.get(folder) is not entry:
            return False
        RESULTS.pop(folder, None)
        (folder / IMAGE_NAME).unlink(missing_ok=True)
    return True


def stop(entry):
    entry['cancelled'].set()
    process = entry['process']
    if process is not None and process.poll() is None:
        try:
            process.kill()
        except ProcessLookupError:
            pass


@atexit.register
def stop_on_exit():
    with LOCK:
        if ACTIVE is not None:
            stop(ACTIVE)


def run_render(folder, entry, executable, settings):
    global ACTIVE
    state, message = 'error', 'Blender could not complete the studio render.'
    try:
        with tempfile.TemporaryDirectory(prefix='studio-', dir=folder) as directory:
            scratch = Path(directory)
            config = scratch / 'settings.json'
            output = scratch / 'preview.png'
            config.write_text(json.dumps(settings), encoding='utf-8')
            environment = os.environ.copy()
            for name in ('TEMP', 'TMP', 'TMPDIR', 'BLENDER_USER_RESOURCES', 'BLENDER_USER_CONFIG',
                         'BLENDER_USER_SCRIPTS', 'BLENDER_USER_DATAFILES', 'BLENDER_USER_EXTENSIONS',
                         'LOCALAPPDATA', 'APPDATA', 'XDG_CACHE_HOME'):
                environment[name] = directory
            command = [
                str(executable), '--background', '--factory-startup', '--disable-autoexec',
                '--threads', str(min(os.cpu_count() or 1, 4)), '--python-exit-code', '1',
                '--python', str(SCENE_SCRIPT), '--', str(folder), str(config), str(output),
            ]
            with LOCK:
                if entry['cancelled'].is_set():
                    return
                process = entry['process'] = subprocess.Popen(
                    command, cwd=scratch, env=environment, stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                )
            try:
                completed = process.wait(timeout=TIMEOUT_SECONDS)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                message = f'Studio render exceeded {TIMEOUT_SECONDS} seconds.'
            else:
                if completed == 0 and output.is_file():
                    with LOCK:
                        if not entry['cancelled'].is_set():
                            output.replace(folder / IMAGE_NAME)
                            state = 'ready'
                            entry['status']['state'] = state
    except OSError:
        message = 'Could not start Blender or save the studio render.'
    finally:
        with LOCK:
            if entry['cancelled'].is_set():
                state = 'cancelled'
            entry['status']['state'] = state
            if state == 'error':
                entry['status']['message'] = message
            entry['process'] = None
            ACTIVE = None
