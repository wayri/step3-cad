from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from urllib.parse import parse_qs, unquote, urlsplit
import argparse
import json
import re
import socket

from cad_formats import BY_EXTENSION, EXPORT_FORMATS, validate_prefix
from mech_service import MAX_BUNDLE, MAX_RECIPE, MechService
from ecad_service import EcadService
from native_jobs import JobError, JobManager, MAX_FILE_BYTES, MIB, unlinked_path
from webview_api import MESSAGE_LIMIT, add_api_arguments, configure_api

ROOT = Path(__file__).absolute().parent
ROUTES = {f'/{name}': (ROOT / name, mime) for name, mime in {
    'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8',
    'styles.css': 'text/css; charset=utf-8', 'geometry.mjs': 'text/javascript; charset=utf-8',
    'worker.js': 'text/javascript; charset=utf-8'}.items()}
for name in (
    'units.mjs', 'workspace-search.mjs', 'webview-embed.mjs', 'stl-mesh.mjs', 'scene.mjs', 'selection.mjs', 'interaction.mjs', 'importer.mjs',
    'workspace-history.mjs', 'browser-explode.mjs', 'print-tools.mjs', 'sheet-metal.mjs', 'project-files.mjs', 'updates.mjs',
    'navigation-cube.mjs', 'advanced-measurements.mjs', 'step-preview-topology.mjs',
    'drawing-viewer.mjs', 'drawing-measure.mjs', 'render-panel.mjs', 'mass-properties.mjs', 'motion-gif.mjs', 'print-3mf.mjs', 'blender-glb.mjs',
    'mech-panel.mjs', 'mech-sketch.mjs', 'mech-manipulator.mjs', 'mechanism.mjs', 'mechanism-panel.mjs',
    'step1-archive.mjs', 'inspection-view.mjs', 'review-report.mjs', 'face-profile.mjs', 'edge-finish-panel.mjs', 'appearance.mjs', 'annotations.mjs',
    'section-plane.mjs', 'precision-cursor.mjs', 'ui-icons.mjs', 'explode-planner.mjs', 'disassembly-view.mjs', 'ecad-panel.mjs', 'ecad-workspace.mjs',
    'kicad-pcb-browser.mjs', 'assembly-studio.mjs', 'sim-engine.mjs', 'chrome-motion.mjs',
    'cad-design-engine.mjs', 'color-animation.mjs', 'browser-measurements.mjs', 'dfm-analysis.mjs', 'quick-review.mjs', 'watch-generator.mjs',
):
    ROUTES[f'/{name}'] = (ROOT / name, 'text/javascript; charset=utf-8')
ROUTES['/'] = ROUTES['/index.html']
for name in ('three.module.js', 'three.core.js'):
    ROUTES['/vendor/' + name] = (ROOT / 'vendor/three/build' / name, 'text/javascript; charset=utf-8')
PDFJS = ROOT / 'vendor/pdfjs'
for name in ('pdf.min.mjs', 'pdf.worker.min.mjs'):
    ROUTES['/vendor/pdfjs/build/' + name] = (
        PDFJS / 'build' / name, 'text/javascript; charset=utf-8',
    )
for folder, types in {
    'cmaps': {'.bcmap': 'application/octet-stream'},
    'standard_fonts': {'.pfb': 'application/octet-stream', '.ttf': 'font/ttf'},
    'wasm': {'.wasm': 'application/wasm', '.js': 'text/javascript; charset=utf-8'},
}.items():
    for asset in (PDFJS / folder).glob('*'):
        if asset.suffix in types:
            ROUTES[f'/vendor/pdfjs/{folder}/{asset.name}'] = (asset, types[asset.suffix])
ROUTES['/vendor/TransformControls.js'] = (ROOT / 'vendor/three/examples/jsm/controls/TransformControls.js', 'text/javascript; charset=utf-8')
ROUTES['/vendor/OrbitControls.js'] = (ROOT / 'vendor/three/examples/jsm/controls/OrbitControls.js', 'text/javascript; charset=utf-8')
ROUTES['/engine/step-mesh.js'] = (ROOT / 'engine/step-mesh.js', 'text/javascript; charset=utf-8')
for name, mime in [('occt-import-js.js', 'text/javascript; charset=utf-8'), ('occt-import-js.wasm', 'application/wasm')]:
    ROUTES['/engine/' + name] = (ROOT / 'engine/occt' / name, mime)
for name in ('sample.step', 'cube.step', 'benchmark-pin-array.step'):
    ROUTES['/fixtures/' + name] = (ROOT / 'fixtures' / name, 'application/step')
ROUTES['/fixtures/engineering-sample.dxf'] = (ROOT / 'fixtures/engineering-sample.dxf', 'application/dxf')
ROUTES['/fixtures/engineering-sample.pdf'] = (ROOT / 'fixtures/engineering-sample.pdf', 'application/pdf')
for name in ('assembly', 'gearbox', 'drawing'):
    ROUTES[f'/fixtures/demo-{name}.webp'] = (ROOT / 'fixtures' / f'demo-{name}.webp', 'image/webp')
for name, mime in (('gearbox.step', 'application/step'),
                   ('gearbox.fcstd', 'application/octet-stream')):
    ROUTES['/fixtures/' + name] = (ROOT / 'fixtures' / name, mime)

CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-src 'self'; frame-ancestors 'none'"
WORKSPACE_CSP = CSP.replace("connect-src 'self'", "connect-src 'self' https://api.github.com https://raw.githubusercontent.com")
JOB_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})(?:/(gap|mesh/([0-9]{1,5})))?\Z')
CANCEL_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})/cancel\Z')
DISASSEMBLY_CANCEL_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})/disassembly/cancel\Z')
DISASSEMBLY_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})/disassembly\Z')
MEASURE_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})/measure\Z')
EXPORT_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})/export\Z')
RENDER_ROUTE = re.compile(r'/api/jobs/([0-9a-f]{32})/render(?:/(image|cancel))?\Z')
ECAD_ROOT = '/api/ecad/projects'
ECAD_CHANGES = {'revision-preview', 'revision-apply', 'candidate-preview', 'candidate-apply'}
ECAD_ROUTE = re.compile(r'/api/ecad/projects/([0-9a-f]{32})(?:/(build|mechanical|review|manifest|board\.step|mechanical-report|original|revision-preview|revision-apply|candidate-preview|candidate-apply))?\Z')
ECAD_REVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; worker-src blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
MECH_ROOT = '/api/mech/documents'
MECH_ROUTE = re.compile(r'/api/mech/documents/([0-9a-f]{32})(?:/(operations|edge-preview|download|drawing\.pdf))?\Z')
MEASURE_KINDS = ('area', 'curvature', 'thickness', 'thinness')
UPLOAD_SECONDS = 300
WEBVIEW_API = '/api/webview/v1'


def webview_origin(value):
    try:
        address = urlsplit(value)
        host = address.hostname or ''
        port = address.port
        authority = host + (f':{port}' if port is not None else '')
        if (value == f'{address.scheme}://{authority}'
                and re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', host)
                and port not in (0, 80 if address.scheme == 'http' else 443)
                and (address.scheme == 'https' or
                     (address.scheme == 'http' and host in ('localhost', '127.0.0.1')))):
            return value
    except ValueError:
        pass
    raise argparse.ArgumentTypeError('Provide an exact HTTPS origin or an HTTP localhost or 127.0.0.1 origin.')


def safe_file(path):
    return unlinked_path(path) and path.is_file()


EXT_ORIGIN = re.compile(r'^(?:chrome|moz)-extension://[a-z0-9-]+$')


class Handler(BaseHTTPRequestHandler):
    timeout = 45

    def extension_origin(self):
        origins = self.headers.get_all('Origin', ())
        if len(origins) == 1 and EXT_ORIGIN.fullmatch(origins[0]):
            return origins[0]
        return None

    def headers_allowed(self, require_origin=False):
        hosts = self.headers.get_all('Host', ())
        origins = self.headers.get_all('Origin', ())
        if len(hosts) != 1 or len(origins) > 1:
            return False
        port = self.server.server_port
        host = hosts[0].lower()
        valid_hosts = {f'localhost:{port}', f'127.0.0.1:{port}'}
        if port == 80:
            valid_hosts |= {'localhost', '127.0.0.1'}
        if host not in valid_hosts:
            return False
        if origins and EXT_ORIGIN.fullmatch(origins[0]):
            return True
        return origins == ['http://' + host] if origins else not require_origin

    def do_OPTIONS(self):
        ext = self.extension_origin()
        if not ext or not self.headers_allowed():
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', ext)
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-File-Name')
        self.send_header('Vary', 'Origin')
        self.end_headers()

    def bounded_headers(self):
        lengths = [len(key) + len(value) for key, value in self.headers.items()]
        if len(self.path) > 2048 or max(lengths, default=0) > 6144 or sum(lengths) > 16 * 1024:
            raise JobError(431, 'Request headers exceed the local viewer limit.')

    def response_headers(self, code, mime, size, attachment=None, csp=None):
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(size))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', csp or CSP)
        self.send_header('X-Content-Type-Options', 'nosniff')
        ext = self.extension_origin()
        if ext:
            self.send_header('Access-Control-Allow-Origin', ext)
            self.send_header('Vary', 'Origin')
        if code == 401:
            self.send_header('WWW-Authenticate', 'Bearer')
        if attachment:
            self.send_header('Content-Disposition', f'attachment; filename="{attachment}"')
        self.end_headers()

    def response_json(self, code, value):
        data = json.dumps(value, separators=(',', ':')).encode('utf-8')
        self.response_headers(code, 'application/json; charset=utf-8', len(data))
        if self.command != 'HEAD':
            self.wfile.write(data)

    def response_file(self, path, mime, prefix=b'', suffix=b'', attachment=None, csp=None):
        try:
            if not safe_file(path):
                raise FileNotFoundError(path)
            stream = path.open('rb')
        except OSError:
            raise JobError(404, 'Local file or job output not found.') from None
        with stream:
            self.response_headers(200, mime, path_size(stream) + len(prefix) + len(suffix), attachment, csp)
            if self.command != 'HEAD':
                self.wfile.write(prefix)
                for chunk in iter(lambda: stream.read(MIB), b''):
                    self.wfile.write(chunk)
                self.wfile.write(suffix)

    def get(self, path):
        if path == '/webview':
            query = parse_qs(self.path.partition('?')[2], keep_blank_values=True)
            candidates = query.get('parentOrigin', [])
            origins = getattr(self.server, 'webview_origins', ())
            if len(query) != 1 or len(candidates) != 1 or candidates[0] not in origins:
                raise JobError(403, 'The parent origin is not configured for this WebView.')
            origin = candidates[0]
            local_origins = {f'http://{host}:{self.server.server_port}' for host in ('localhost', '127.0.0.1')}
            if self.server.server_port == 80:
                local_origins.update(('http://localhost', 'http://127.0.0.1'))
            if origin in local_origins:
                raise JobError(403, 'WebView requires a separate parent origin.')
            self.response_file(*ROUTES['/index.html'], csp=CSP.replace("frame-ancestors 'none'", 'frame-ancestors ' + origin))
            return
        if path == ECAD_ROOT:
            self.response_json(200, self.server.ecad.list())
            return
        if match := ECAD_ROUTE.fullmatch(path):
            service, identifier, action = self.server.ecad, match[1], match[2]
            if action in ('build','mechanical') or action in ECAD_CHANGES:
                raise JobError(405, 'Use POST for a KiCad build or mechanical check.')
            if action in (None,'manifest'):
                self.response_json(200, service.get(identifier))
            elif action == 'review':
                from ecad_review import adapt
                path = service.asset(identifier,'review.html')
                document = adapt(path.read_text(encoding='utf8'),identifier,
                                 service.get(identifier).get('geometry',{}).get('components',[]))
                self.response_headers(200,'text/html; charset=utf-8',len(document),csp=ECAD_REVIEW_CSP)
                if self.command != 'HEAD':
                    self.wfile.write(document)
            elif action == 'board.step':
                self.response_file(service.asset(identifier,'board.step'), 'application/step', attachment='pcb-assembly.step')
            elif action == 'mechanical-report':
                self.response_file(service.asset(identifier,'mechanical-report.json'), 'application/json', attachment='pcb-mechanical-check.json')
            elif action == 'original':
                self.response_file(service.original(identifier),'application/octet-stream',attachment='original.kicad_pcb')
            return
        if path == MECH_ROOT:
            self.response_json(200, self.server.mech.list())
            return
        if match := MECH_ROUTE.fullmatch(path):
            if match[2] in {'operations', 'edge-preview'}:
                raise JobError(405, 'Use POST for a modeling recipe update or preview.')
            if match[2] == 'download':
                data = self.server.mech.download(match[1])
                self.response_headers(200, 'application/json; charset=utf-8', len(data), 'model.mechstep.json')
                if self.command != 'HEAD':
                    self.wfile.write(data)
            elif match[2] == 'drawing.pdf':
                data = self.server.mech.drawing_pdf(match[1])
                self.response_headers(200, 'application/pdf', len(data), 'drawing.pdf')
                if self.command != 'HEAD':
                    self.wfile.write(data)
            else:
                self.response_json(200, self.server.mech.get(match[1]))
            return
        if path == '/api/capabilities':
            result = self.server.jobs.capabilities()
            result['renderer'] = renderer().capabilities()
            self.response_json(200, result)
            return
        if match := DISASSEMBLY_ROUTE.fullmatch(path):
            manager = self.server.jobs
            self.response_json(200, manager.disassembly_status(manager.get(match[1])))
            return
        if match := RENDER_ROUTE.fullmatch(path):
            if match[2] == 'cancel':
                raise JobError(405, 'Use POST to cancel a studio render.')
            job = self.server.jobs.get(match[1])
            service = renderer()
            if match[2] == 'image':
                try:
                    image = service.render_image(job.folder)
                except FileNotFoundError:
                    raise JobError(404, 'Studio render image is unavailable.') from None
                self.response_file(image, 'image/png')
            else:
                self.response_json(200, service.render_status(job.folder))
            return
        match = JOB_ROUTE.fullmatch(path)
        if not match:
            entry = ROUTES.get(path)
            if not entry:
                raise JobError(404, 'Local route not found.')
            self.response_file(*entry, csp=WORKSPACE_CSP if path in ('/', '/index.html') else None)
            return
        job = self.server.jobs.get(match[1])
        if match[2] == 'gap':
            self.response_json(200, self.server.jobs.gap(job))
            return
        status = self.server.jobs.status(job)
        if match[3] is not None:
            if status['state'] != 'ready' or str(int(match[3])) != match[3]:
                raise JobError(404, 'Native mesh not found.')
            self.response_file(job.folder / f'mesh-{match[3]}.bin', 'application/octet-stream')
        elif status['state'] == 'ready':
            meta = json.dumps(status).encode('utf-8')[:-1] + b',"metadata":'
            self.response_file(
                job.folder / 'metadata.json', 'application/json; charset=utf-8', meta, b'}'
            )
        else:
            self.response_json(200, status)

    def body_length(self, maximum, required=True):
        if self.headers.get_all('Transfer-Encoding'):
            raise JobError(400, 'Transfer-Encoding is unavailable for local job requests.')
        values = self.headers.get_all('Content-Length', ())
        if not values and not required:
            return 0
        if not values:
            raise JobError(411, 'Content-Length is required for the local request.')
        if len(values) != 1 or not re.fullmatch(r'[0-9]{1,10}', values[0]):
            raise JobError(400, 'Invalid Content-Length.')
        length = int(values[0])
        if length > maximum or (required and length == 0):
            raise JobError(413, 'Request body is outside the local upload size limit.')
        return length

    def validate_file_name(self):
        values = self.headers.get_all('X-File-Name', ())
        if len(values) != 1 or len(values[0]) > 3072:
            raise JobError(400, 'A CAD file name is required.')
        try:
            name = unquote(values[0], encoding='utf-8', errors='strict')
        except UnicodeError:
            raise JobError(400, 'Invalid CAD file name.') from None
        if (
            not name or len(name) > 255
            or any(character in '/\\' or ord(character) < 32 for character in name)
            or re.search(r'%(?![a-fA-F0-9]{2})', values[0])
        ):
            raise JobError(400, 'Invalid CAD file name.')
        item = BY_EXTENSION.get(Path(name).suffix.lower())
        if not item:
            raise JobError(400, 'Unsupported CAD file extension.')
        return item

    def receive_step(self, output, remaining):
        Handler.receive_model(self, output, remaining, 'step')

    def receive_model(self, output, remaining, format_id):
        prefix = bytearray()
        size = remaining
        expected = min(remaining, 256)
        deadline = monotonic() + UPLOAD_SECONDS
        while remaining:
            if monotonic() > deadline:
                raise JobError(408, 'The local CAD upload exceeded five minutes.')
            # read1 lets the deadline and disconnect checks run between socket reads.
            chunk = self.rfile.read1(min(remaining, MIB))
            if not chunk:
                raise JobError(400, 'CAD upload ended early.')
            if len(prefix) < expected:
                prefix.extend(chunk[:expected - len(prefix)])
                if len(prefix) == expected:
                    try:
                        validate_prefix(format_id, prefix, size)
                    except ValueError as error:
                        raise JobError(415, str(error)) from None
            output.write(chunk)
            remaining -= len(chunk)

    def post(self, path):
        if path == ECAD_ROOT+'/local':
            self.response_json(201, self.server.ecad.create_local(self.json_request(90*MIB)))
            return
        if path == ECAD_ROOT+'/github':
            self.response_json(201, self.server.ecad.create_github(self.json_request(8192)))
            return
        match = ECAD_ROUTE.fullmatch(path)
        if match and match[2] in ECAD_CHANGES:
            result = self.server.ecad.changes.request(match[1], match[2], self.json_request(64*1024))
            self.response_json(200,result)
            return
        if match and match[2] in ('build','mechanical'):
            request = self.json_request(4096)
            if match[2] == 'build':
                if set(request)-{'options'}:
                    raise JobError(400,'Build accepts only PCB model options.')
                result = self.server.ecad.build(match[1],request.get('options'))
            else:
                if set(request)-{'jobId','placement','tray'} or 'placement' not in request:
                    raise JobError(400,'Mechanical check requires a placement and optional enclosure job.')
                args = (match[1],request.get('jobId'),request['placement'])
                result = self.server.ecad.mechanical(*args, tray=request['tray']) if 'tray' in request else self.server.ecad.mechanical(*args)
            self.response_json(200,result)
            return
        if path == MECH_ROOT:
            self.response_json(201, self.server.mech.create(self.json_request(MAX_RECIPE)))
            return
        if path == MECH_ROOT + '/import':
            self.response_json(201, self.server.mech.import_document(self.json_request(MAX_BUNDLE)))
            return
        if (match := MECH_ROUTE.fullmatch(path)) and match[2] == 'operations':
            request = self.json_request(MAX_RECIPE + 1024)
            self.response_json(200, self.server.mech.replace(match[1], request))
            return
        if match and match[2] == 'edge-preview':
            self.response_json(200, self.server.mech.preview_finish(match[1], self.json_request(4096)))
            return
        if path == '/api/jobs':
            item = self.validate_file_name()
            content_type = 'application/step' if item.id == 'step' else 'application/octet-stream'
            if self.headers.get_all('Content-Type', ()) != [content_type]:
                raise JobError(415, f'Use {content_type} for the local {item.label} upload.')
            length = self.body_length(MAX_FILE_BYTES)
            manager = self.server.jobs
            job = manager.reserve(length, item.id)
            try:
                with job.source.open('xb') as output:
                    self.receive_model(output, length, item.id)
                self.response_json(202, {'id': job.id})
                self.wfile.flush()
            except BaseException:
                manager.abort_upload(job)
                raise
            manager.start(job)
            return
        if match := DISASSEMBLY_CANCEL_ROUTE.fullmatch(path):
            if self.json_request(1024):
                raise JobError(400, 'Cancellation requires an empty object.')
            manager = self.server.jobs
            self.response_json(202, manager.cancel_disassembly(manager.get(match[1])))
            return
        if match := DISASSEMBLY_ROUTE.fullmatch(path):
            request = self.json_request(16384)
            overrides = request.get('overrides', {})
            if (set(request) - {'overrides', 'refresh'} or type(request.get('refresh', False)) is not bool or type(overrides) is not dict or len(overrides) > 128
                or any(not key.isdecimal() or len(key) > 5 or int(key) >= 10000 or type(axis) is not list or len(axis) != 3
                       or any(type(v) not in (int, float) or not -1e6 <= v <= 1e6 for v in axis)
                       or sum(v*v for v in axis) < 1e-18 for key, axis in overrides.items())):
                raise JobError(400, 'Removal overrides require component IDs and finite nonzero XYZ vectors.')
            manager = self.server.jobs
            self.response_json(200, manager.disassembly(manager.get(match[1]), overrides, request.get('refresh', False)))
            return
        measurement = MEASURE_ROUTE.fullmatch(path)
        if measurement:
            self.post_measurement(measurement[1])
            return
        if export := EXPORT_ROUTE.fullmatch(path):
            self.post_export(export[1])
            return
        if match := RENDER_ROUTE.fullmatch(path):
            self.post_render(match[1], match[2])
            return
        if path == '/api/documents/pdf':
            self.post_pdf()
            return
        match = CANCEL_ROUTE.fullmatch(path)
        if not match:
            raise JobError(405, 'POST is unavailable for this route.')
        self.body_length(1024, required=False)
        self.server.jobs.cancel(match[1])
        self.response_json(202, {'id': match[1]})

    def json_request(self, maximum):
        if self.headers.get_all('Content-Type', ()) != ['application/json']:
            raise JobError(415, 'Use application/json for this local operation.')
        length = self.body_length(maximum)
        raw = self.rfile.read(length)
        try:
            request = json.loads(raw.decode('utf-8')) if len(raw) == length else None
        except (ValueError, RecursionError):
            request = None
        if type(request) is not dict:
            raise JobError(400, 'A JSON object is required.')
        return request

    def post_measurement(self, job_id):
        request = self.json_request(1024)
        if (
            type(request) is not dict or request.keys() != {'kind', 'part', 'face', 'point'}
            or request['kind'] not in MEASURE_KINDS
            or any(type(request[key]) is not int or not 0 <= request[key] < 100_000 for key in ('part', 'face'))
            or type(request['point']) is not list or len(request['point']) != 3
            or any(type(value) not in (float, int) or not -3.5e38 <= value <= 3.5e38 for value in request['point'])
        ):
            raise JobError(400, 'A measurement requires a kind, component ID, face ID, and centered XYZ in mm.')
        manager = self.server.jobs
        self.response_json(200, manager.measure(manager.get(job_id), request))

    def post_export(self, job_id):
        request = self.json_request(1024)
        if request.keys() != {'format'} or type(request['format']) is not str or request['format'] not in EXPORT_FORMATS:
            raise JobError(400, 'Choose a supported CAD export format.')
        manager = self.server.jobs
        with manager.export(manager.get(job_id), request['format']) as target:
            self.response_file(target, 'application/octet-stream', attachment=target.name)

    def post_render(self, job_id, action):
        service = renderer()
        job = self.server.jobs.get(job_id)
        if action == 'cancel':
            self.body_length(1024, required=False)
            self.response_json(202, service.cancel_render(job.folder))
            return
        if action:
            raise JobError(409, 'Studio rendering requires a ready native model.')
        request = self.json_request(4096)
        try:
            manager = self.server.jobs
            with manager.lock:
                if manager.jobs.get(job.id) is not job or not safe_file(job.folder / 'metadata.json'):
                    raise JobError(409, 'Studio rendering requires a ready native model.')
                result = service.start_render(job.folder, request)
        except ValueError as error:
            raise JobError(400, str(error)) from None
        except RuntimeError as error:
            raise JobError(409, str(error)) from None
        self.response_json(202, result)

    def post_pdf(self):
        from drawing_service import MAX_PDF_REQUEST_BYTES, handle_pdf

        try:
            pdf = handle_pdf(self.json_request(MAX_PDF_REQUEST_BYTES))
        except ValueError as error:
            raise JobError(400, str(error)) from None
        self.response_headers(200, 'application/pdf', len(pdf), 'drawing.pdf')
        self.wfile.write(pdf)

    def respond(self):
        try:
            self.bounded_headers()
            # Match the raw URL path, without percent decoding or canonicalization.
            path = self.path.partition('?')[0]
            job_post = self.command == 'POST' and (
                path == '/api/jobs' or CANCEL_ROUTE.fullmatch(path) is not None
                or MEASURE_ROUTE.fullmatch(path) is not None or EXPORT_ROUTE.fullmatch(path) is not None
                or RENDER_ROUTE.fullmatch(path) is not None or path == '/api/documents/pdf'
                or path in {MECH_ROOT, MECH_ROOT + '/import'} or MECH_ROUTE.fullmatch(path) is not None
            )
            if not self.headers_allowed(require_origin=job_post):
                raise JobError(403, 'Only same-origin loopback requests are allowed.')
            if path == WEBVIEW_API:
                api = getattr(self.server, 'webview_api', None)
                if api is None:
                    raise JobError(404, 'WebView API is disabled.')
                if self.command != 'POST':
                    raise JobError(405, 'Use POST for WebView API operations.')
                if '?' in self.path:
                    raise JobError(400, 'Send WebView arguments in the request body.')
                self.response_json(200, api.call(self))
            elif self.command == 'POST':
                self.post(path)
            else:
                self.get(path)
        except JobError as error:
            try:
                self.response_json(error.code, {'error': str(error)})
                if self.path.partition('?')[0] == WEBVIEW_API and self.close_connection:
                    # Windows can reset a socket with unread request bytes. Send
                    # the rejection first, then discard at most one bounded body.
                    self.wfile.flush()
                    try:
                        self.connection.shutdown(socket.SHUT_WR)
                        self.connection.settimeout(0.1)
                        self.connection.recv(MESSAGE_LIMIT + 1)
                    except OSError:
                        pass
            except (ConnectionError, TimeoutError):
                pass
        except (ConnectionError, TimeoutError):
            pass
        except OSError:
            try:
                self.response_json(500, {'error': 'Local CAD job storage is unavailable.'})
            except (ConnectionError, TimeoutError):
                pass

    def do_GET(self): self.respond()
    def do_HEAD(self): self.respond()
    def do_POST(self): self.respond()

    def log_message(self, format, *args):
        # Avoid logging uploaded names, job IDs, or arbitrary request URLs.
        pass


def path_size(stream):
    stream.seek(0, 2)
    length = stream.tell()
    stream.seek(0)
    return length


def renderer():
    import render_service
    return render_service

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Serve step3 CAD on loopback only')
    parser.add_argument('--port', type=int, default=8769)
    parser.add_argument('--freecad-python', help='Path to a FreeCAD Python executable')
    parser.add_argument('--webview-origin', type=webview_origin, action='append', default=[],
                        help='Allow this exact parent origin to embed /webview. Repeat to allow additional origins.')
    add_api_arguments(parser)
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    try:
        server.webview_origins = frozenset(args.webview_origin)
        server.webview_api = configure_api(server, args, parser)
        server.jobs = JobManager(executable=args.freecad_python)
        server.mech = MechService(server.jobs)
        server.ecad = EcadService(server.jobs)
        print(f'step3 CAD: http://localhost:{server.server_port}/', flush=True)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if hasattr(server, 'jobs'):
            server.jobs.close()
