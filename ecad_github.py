"""Read a bounded KiCad dependency set from one public GitHub revision."""

from base64 import b64decode
from hashlib import sha1
import json
from pathlib import PurePosixPath
import re
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from native_jobs import JobError

MIB = 1024 ** 2
MAX_BYTES = 64 * MIB
MAX_FILE_BYTES = 16 * MIB
MAX_FILES = 200
SUFFIXES = {'.kicad_pcb', '.kicad_sch', '.kicad_pro', '.kicad_mod', '.kicad_sym', '.step', '.stp', '.wrl'}
SHA = re.compile(r'[0-9a-f]{40}')
INVALID_PART = re.compile(r'[:*?"<>|\\\x00-\x1f\x7f]')
DEVICE = re.compile(r'(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?', re.I)
MODEL = re.compile(r'\(model\s+"((?:\\.|[^"\\])*)"')
SHEET = re.compile(r'\(property\s+"Sheetfile"\s+"((?:\\.|[^"\\])*)"', re.I)
STANDARD_MODEL = re.compile(r'\$\{(?:KICAD\d+_3DMODEL_DIR|KISYS3DMOD)\}/(.+)')


def project_path(value):
    if (not isinstance(value, str) or not 1 <= len(value) <= 240
            or any(not part or part in {'.', '..'} or part.endswith(('.', ' '))
                   or INVALID_PART.search(part) or DEVICE.fullmatch(part)
                   for part in value.split('/'))):
        raise JobError(400, 'Provide a valid project-relative path with forward slashes.')
    path = PurePosixPath(value)
    if path.suffix.lower() not in SUFFIXES and path.name != 'model-manifest.json':
        raise JobError(400, 'That file type is outside the KiCad project intake scope.')
    return value


def dependency(parent, source, suffixes):
    try:
        source = source.replace('\\', '/')
        if '${' in source or source.startswith('/') or PurePosixPath(source).suffix.lower() not in suffixes:
            return None
        project_path(source)
        return project_path((PurePosixPath(parent).parent / source).as_posix())
    except JobError:
        return None


def quoted_values(pattern, value):
    return tuple(dict.fromkeys(
        match.replace(r'\"', '"').replace(r'\\', '\\')
        for match in pattern.findall(value.decode('utf-8', errors='replace'))
    ))


def model_dependency(board, source):
    return dependency(board, source.removeprefix('${KIPRJMOD}/'), {'.step', '.stp', '.wrl'})


def github_source(body):
    raw_url = body.get('url')
    if not isinstance(raw_url, str) or len(raw_url) > 600 or any(char.isspace() for char in raw_url):
        raise JobError(400, 'Provide a public GitHub repository or PCB file URL.')
    try:
        url = urlsplit(raw_url)
    except ValueError as error:
        raise JobError(400, 'Invalid GitHub URL.') from error
    if url.scheme != 'https' or url.netloc.lower() != 'github.com' or url.query or url.fragment:
        raise JobError(400, 'Use an HTTPS github.com repository or PCB file URL.')
    parts = [unquote(part) for part in url.path.strip('/').split('/')]
    if (len(parts) < 2 or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9-]{0,38}', parts[0])
            or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', parts[1]) or parts[1] in {'.', '..'}):
        raise JobError(400, 'The GitHub owner or repository name is invalid.')
    owner, repo = parts[:2]
    repo = repo.removesuffix('.git')
    if not repo or repo in {'.', '..'}:
        raise JobError(400, 'The GitHub repository name is invalid.')
    requested_ref = body.get('ref')
    if requested_ref is not None and not isinstance(requested_ref, str):
        raise JobError(400, 'The supplied GitHub ref is invalid.')
    ref = requested_ref or 'HEAD'
    board = body.get('boardPath')
    if board is not None and not isinstance(board, str):
        raise JobError(400, 'The supplied GitHub boardPath is invalid.')
    board = board or None
    if len(parts) > 2:
        if len(parts) < 5 or parts[2] != 'blob':
            raise JobError(400, 'Use a repository root or a GitHub PCB blob URL.')
        if requested_ref:
            ref_parts = ref.split('/')
            if parts[3:3+len(ref_parts)] == ref_parts:
                url_board = '/'.join(parts[3+len(ref_parts):])
            elif parts[3] == ref:
                url_board = '/'.join(parts[4:])
            else:
                raise JobError(400, 'The provided GitHub ref does not match the PCB URL.')
        else:
            ref = parts[3]
            url_board = '/'.join(parts[4:])
        if board is not None and board != url_board:
            raise JobError(400, 'The boardPath does not match the PCB URL.')
        board = url_board
    if (not isinstance(ref, str) or not re.fullmatch(r'[A-Za-z0-9_./-]{1,240}', ref)
            or any(part in {'', '.', '..'} or part.startswith('.') or part.endswith('.')
                   or part.endswith('.lock') for part in ref.split('/'))):
        raise JobError(400, 'The supplied GitHub ref is invalid.')
    if board is not None and not project_path(board).lower().endswith('.kicad_pcb'):
        raise JobError(400, 'Select a .kicad_pcb file.')
    return owner, repo, ref, board


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


class GitHubTransport:
    def __init__(self):
        self.opener = build_opener(NoRedirect())
        self.deadline = monotonic() + 45

    def __call__(self, path, limit):
        request = Request('https://api.github.com' + path, headers={
            'Accept': 'application/vnd.github+json', 'User-Agent': 'STEP1 local review',
        })
        try:
            remaining = self.deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError()
            with self.opener.open(request, timeout=min(8, remaining)) as response:
                payload = bytearray()
                while len(payload) <= limit:
                    if monotonic() >= self.deadline:
                        raise TimeoutError()
                    chunk = response.read1(min(65536, limit + 1 - len(payload)))
                    if not chunk:
                        break
                    payload.extend(chunk)
        except HTTPError as error:
            if error.code == 404:
                raise JobError(404, 'GitHub could not find that public repository, revision, or object.') from error
            if error.code in {403, 429}:
                raise JobError(429, 'GitHub denied public access or limited unauthenticated requests.') from error
            raise JobError(502, f'GitHub returned HTTP {error.code}.') from error
        except (URLError, OSError) as error:
            raise JobError(502, 'Could not complete a connection to the public GitHub API.') from error
        if len(payload) > limit:
            raise JobError(413, 'GitHub response exceeded its intake limit.')
        try:
            value = json.loads(payload)
        except (ValueError, RecursionError) as error:
            raise JobError(502, 'GitHub returned invalid JSON.') from error
        if not isinstance(value, dict):
            raise JobError(502, 'GitHub returned an invalid response object.')
        return value


def checked_sha(value):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise JobError(502, 'GitHub returned an invalid Git object ID.')
    return value


def fetch_project(body, transport=None):
    owner, repo, ref, board = github_source(body)
    transport = transport or GitHubTransport()
    api = f'/repos/{owner}/{repo}'
    commit = transport(f'{api}/commits/{quote(ref, safe="")}', 4 * MIB)
    pin = checked_sha(commit.get('sha'))
    detail = commit.get('commit')
    tree = detail.get('tree') if isinstance(detail, dict) else None
    tree_id = checked_sha(tree.get('sha') if isinstance(tree, dict) else None)
    listing = transport(f'{api}/git/trees/{tree_id}?recursive=1', 8 * MIB)
    entries = listing.get('tree')
    if listing.get('truncated') is not False or not isinstance(entries, list):
        raise JobError(413, 'GitHub could not provide a complete repository path listing.')
    blobs = {entry['path']: entry for entry in entries if isinstance(entry, dict)
             and isinstance(entry.get('path'), str) and entry.get('type') == 'blob'
             and entry.get('mode') in {'100644', '100755'}}
    if board is None:
        choices = sorted(path for path in blobs if path.lower().endswith('.kicad_pcb'))
        roots = [path for path in choices if '/' not in path]
        if len(roots) == 1:
            choices = roots
        if len(choices) != 1:
            raise JobError(400, 'Choose a PCB blob URL or provide boardPath. Found: ' + ', '.join(choices[:8]))
        board = project_path(choices[0])
    if board not in blobs:
        raise JobError(404, 'The selected PCB file is missing at the pinned GitHub revision.')

    files, git_blobs, diagnostics = {}, {}, []
    total = 0

    def fetch(path):
        nonlocal total
        if path in files:
            return files[path]
        entry = blobs.get(path)
        if entry is None:
            return None
        size = entry.get('size')
        if (type(size) is not int or not 1 <= size <= MAX_FILE_BYTES
                or total + size > MAX_BYTES or len(files) >= MAX_FILES):
            raise JobError(413, 'Pinned KiCad dependencies exceeded the file or byte budget.')
        object_id = checked_sha(entry.get('sha'))
        blob = transport(f'{api}/git/blobs/{object_id}', size * 2 + 65536)
        try:
            data = b64decode(''.join(blob['content'].split()), validate=True) if blob.get('encoding') == 'base64' else b''
        except (KeyError, AttributeError, ValueError) as error:
            raise JobError(502, 'GitHub returned an unreadable Git blob.') from error
        actual = sha1(f'blob {len(data)}\0'.encode('ascii') + data).hexdigest()
        if len(data) != size or blob.get('sha') != object_id or actual != object_id:
            raise JobError(502, 'Downloaded file did not match its pinned Git blob hash.')
        files[path], git_blobs[path] = data, object_id
        total += size
        return data

    board_data = fetch(board)
    board_file = PurePosixPath(board)
    fetch(board_file.with_suffix('.kicad_pro').as_posix())
    fetch((board_file.parent / 'model-manifest.json').as_posix())
    root_sheet = board_file.with_suffix('.kicad_sch').as_posix()
    queued = [root_sheet]
    seen = {root_sheet}
    for sheet in queued:
        data = fetch(sheet)
        if data is None:
            diagnostics.append(f'Missing pinned schematic sheet: {sheet}')
            continue
        for source in quoted_values(SHEET, data):
            child = dependency(sheet, source, {'.kicad_sch'})
            if child is None:
                diagnostics.append(f'Skipped unsupported sheet reference in {sheet}.')
            elif child not in seen:
                if len(seen) >= MAX_FILES:
                    raise JobError(413, 'The schematic hierarchy exceeded the file budget.')
                seen.add(child)
                queued.append(child)

    for source in quoted_values(MODEL, board_data):
        target = model_dependency(board, source)
        if target is not None and fetch(target) is None:
            diagnostics.append(f'Missing pinned PCB model: {target}')

    pin_url = f'https://github.com/{owner}/{repo}/blob/{pin}/{quote(board, safe="/")}'
    return board, files, git_blobs, {'kind': 'github', 'url': pin_url, 'commit': pin, 'ref': ref}, diagnostics[:200]
