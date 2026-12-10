"""Read-only step3 CAD tools over MCP stdio, using only the Python standard library."""
import argparse
from collections import Counter
from dataclasses import dataclass
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
import json
from math import isfinite
from pathlib import Path
import re
import sys
from typing import Callable
from zipfile import BadZipFile, ZIP_STORED, ZipFile

MIB = 1024**2
MESSAGE_LIMIT = 64 * 1024
LOCAL_ID = r'[0-9a-f]{32}'
PROJECT_ALIAS = r'[A-Za-z0-9_-]{1,64}'
OPERATION_NAME = r'[a-z][a-z0-9_.]{0,63}'
WEBVIEW_TOOL = 'step3c_webview'
WEBVIEW_PROTOCOL = 1
WEBVIEW_RESULT_LIMIT = 32 * 1024
VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26')


def reject_constant(value):
    raise ValueError(f'Invalid JSON number {value}.')


def finite_float(value):
    result = float(value)
    return result if isfinite(result) else reject_constant(value)


def json_value(data):
    return json.loads(data.decode('utf-8'), parse_constant=reject_constant, parse_float=finite_float)


def inspect_project(path, *, include_view=False):
    with path.open('rb') as stream:
        if stream.seek(0, 2) > 8 * MIB + 4 * MIB + 1024:
            raise ValueError('Project exceeds the inspection project archive size limit.')
        stream.seek(0)
        with ZipFile(stream) as archive:
            members = archive.infolist()
            if [item.filename for item in members] != ['manifest.json', 'assembly.step']:
                raise ValueError('Expected the inspection project manifest and STEP member.')
            if any(item.compress_type != ZIP_STORED or not 0 < item.file_size <= limit
                   for item, limit in zip(members, (4 * MIB, 8 * MIB))):
                raise ValueError('Project members are outside inspection project storage limits.')
            manifest = json_value(archive.read(members[0]))
            if not isinstance(manifest, dict):
                raise ValueError('Invalid inspection project manifest.')
            source, view = manifest.get('source'), manifest.get('view')
            if (manifest.get('format') not in ('STEP3', 'STEP1') or type(manifest.get('version')) is not int
                    or manifest['version'] != 1 or manifest.get('units') != 'mm'
                    or not isinstance(source, dict) or source.get('member') != 'assembly.step'
                    or not isinstance(source.get('name'), str) or not isinstance(view, dict)):
                raise ValueError('Invalid version 1 inspection project manifest.')
            digest = sha256(archive.read(members[1])).hexdigest()
            if digest != source.get('sha256'):
                raise ValueError('STEP source hash does not match the manifest.')
    section = view.get('section')
    finishes = view.get('appearance')
    review = view.get('review')
    review_views = review.get('views') if isinstance(review, dict) else None
    if review is not None and (not isinstance(review_views, list) or not 1 <= len(review_views) <= 24
                               or any(not isinstance(item, dict) or not isinstance(item.get('name'), str)
                                      or not 1 <= len(item['name']) <= 80 for item in review_views)):
        raise ValueError('Invalid saved review gallery.')
    report = {
        'format': manifest['format'], 'version': 1, 'units': 'mm',
        'source': {'name': source['name'], 'sha256': digest, 'bytes': members[1].file_size},
        'view': {
            'name': view.get('name'), 'decoder': view.get('decoder'), 'filter': view.get('filter'),
            'section': {key: section.get(key) for key in ('enabled', 'axis', 'offsets', 'flip')}
            if isinstance(section, dict) else None,
            'finishOverrides': len(finishes) if isinstance(finishes, list) else 0,
            **({'reviewViews': [item['name'] for item in review_views]} if review_views else {}),
        },
    }
    return (report, view) if include_view else report


def string_schema(pattern):
    return {'type': 'string', 'pattern': f'^{pattern}$'}


def object_schema(properties, required=()):
    return {'type': 'object', 'properties': properties, 'required': list(required), 'additionalProperties': False}


def valid_arguments(value, schema):
    fields = schema['properties']
    if not isinstance(value, dict) or value.keys() - fields.keys() or set(schema['required']) - value.keys():
        return False
    for key, item in value.items():
        field = fields[key]
        kind = field['type']
        if kind == 'string' and (not isinstance(item, str) or re.fullmatch(field['pattern'], item) is None):
            return False
        if kind == 'integer' and (type(item) is not int or not field['minimum'] <= item <= field['maximum']):
            return False
        if kind == 'object' and not isinstance(item, dict):
            return False
        if kind == 'boolean' and type(item) is not bool:
            return False
    return True


def tool_definition(name, description, schema):
    return {
        'name': name, 'description': description, 'inputSchema': schema,
        'annotations': {'readOnlyHint': True, 'openWorldHint': False},
    }


def tool(name, description, **patterns):
    properties = {key: string_schema(pattern) for key, pattern in patterns.items()}
    return tool_definition(name, description, object_schema(properties, patterns))


@dataclass(frozen=True)
class Operation:
    summary: str
    schema: dict
    capability: dict
    invoke: Callable


class WebView:
    def __init__(self, handlers, document_ids, job_ids):
        self.handlers = handlers
        self.document_ids = frozenset(document_ids)
        self.job_ids = frozenset(job_ids)
        page = object_schema({
            'offset': {'type': 'integer', 'minimum': 0, 'maximum': 65535, 'default': 0},
            'limit': {'type': 'integer', 'minimum': 1, 'maximum': 20, 'default': 10},
        })
        local_id = object_schema({'id': string_schema(LOCAL_ID)}, ('id',))
        index = {'type': 'integer', 'minimum': 0, 'maximum': 65535}
        alias = string_schema(PROJECT_ALIAS)
        archive = {'engine': 'portable archive', 'formats': ['.step3', '.step1'], 'fidelity': 'stored metadata'}
        document = {'engine': 'mech Step', 'fidelity': 'stored recipe and drawing metadata',
                    'requires': 'loopback viewer and an explicitly shared document ID'}
        native = {'engine': 'FreeCAD/OpenCascade or FreeCAD Mesh', 'fidelity': 'native import and display tessellation metadata',
                  'requires': 'loopback viewer and an explicitly shared job ID'}
        gap = {'engine': 'FreeCAD/OpenCascade', 'fidelity': 'BRep distances for the imported pose',
               'requires': 'loopback viewer and an explicitly shared job with a native BRep gap result',
               'limitations': 'The job reports work limits and contact tolerance. Mesh inputs lack a BRep gap result.'}
        scoped = {'engine': 'MCP session', 'fidelity': 'configured source identifiers'}
        self.operations = {
            'catalog.list': Operation('List operations and configured availability.', page, scoped, self.list_operations),
            'catalog.describe': Operation('Get one operation schema and capability.',
                                          object_schema({'name': string_schema(OPERATION_NAME)}, ('name',)),
                                          scoped, self.describe_operation),
            'scope.list': Operation('List the identifiers shared with this session.', page, scoped, self.list_scope),
            'project.inspect': Operation('Verify a portable archive hash and summarize its saved view.',
                                         object_schema({'alias': string_schema(PROJECT_ALIAS)}, ('alias',)),
                                         {**archive, 'requires': 'explicitly shared project alias'}, handlers.inspect),
            'project.review': Operation('Read one saved review camera, section and annotation summary.',
                                        object_schema({'alias': alias, 'index': index,
                                                       'includeMarkup': {'type': 'boolean'}}, ('alias', 'index')),
                                        {**archive, 'requires': 'explicitly shared project alias'}, self.project_review),
            'document.inspect': Operation('Summarize a saved recipe and its linked drawing.', local_id, document, self.document),
            'job.status': Operation('Summarize a native import job and its display geometry.', local_id, native, self.job_status),
            'job.gap': Operation('Read the native static gap result, when available.', local_id, gap, self.job_gap),
            'job.faces': Operation('Page through face IDs, surface types and areas on one shared native part.',
                                   object_schema({'id': string_schema(LOCAL_ID), 'part': index, **page['properties']}, ('id','part')),
                                   native, self.job_faces),
            'project.reviews': Operation('Find saved review indexes, names and annotation counts.',
                                         object_schema({'alias': alias, **page['properties']}, ('alias',)),
                                         {**archive, 'requires': 'explicitly shared project alias'}, self.project_reviews),
            'job.parts': Operation('Page through shared native job part IDs and geometry summaries.',
                                   object_schema({'id': string_schema(LOCAL_ID), **page['properties']}, ('id',)),
                                   native, self.job_parts),
        }

    def availability(self, name):
        if name.startswith('job.'):
            return 'configured' if self.job_ids else 'unconfigured'
        if name.startswith('document.'):
            return 'configured' if self.document_ids else 'unconfigured'
        if name.startswith('project.'):
            return 'configured' if self.handlers.projects else 'unconfigured'
        return 'ready'

    @staticmethod
    def page(items, offset, limit):
        end = offset + limit
        return {'items': items[offset:end], 'nextOffset': end if end < len(items) else None}

    def list_operations(self, offset=0, limit=10):
        items = [{'name': name, 'summary': spec.summary, 'availability': self.availability(name)}
                 for name, spec in self.operations.items()]
        return {'protocol': WEBVIEW_PROTOCOL, **self.page(items, offset, limit)}

    def describe_operation(self, name):
        spec = self.operations.get(name)
        if spec is None:
            raise ValueError('Unknown WebView operation. Use catalog.list to see supported operations.')
        return {'name': name, 'summary': spec.summary, 'inputSchema': spec.schema,
                'capability': {**spec.capability, 'readOnly': True, 'availability': self.availability(name)}}

    def list_scope(self, offset=0, limit=10):
        sources = (('project', self.handlers.projects), ('document', self.document_ids), ('job', self.job_ids))
        items = [{'kind': kind, 'id': identifier} for kind, identifiers in sources for identifier in sorted(identifiers)]
        return self.page(items, offset, limit)

    def document(self, id):
        if id not in self.document_ids:
            raise ValueError('Document ID is outside the shared WebView scope.')
        return self.handlers.document(id)

    def get_job(self, identifier, suffix=''):
        if identifier not in self.job_ids:
            raise ValueError('Job ID is outside the shared WebView scope.')
        return self.handlers.get('/api/jobs/' + identifier + suffix)

    def job_status(self, id):
        status = self.get_job(id)
        result = {'id': id, **{key: status[key] for key in ('state', 'progress', 'message')}}
        metadata = status.get('metadata')
        if isinstance(metadata, dict):
            keys = ('engine', 'sourceFormat', 'geometryKind', 'triangleCount', 'tessellation', 'warnings', 'origin')
            result['geometry'] = {key: metadata[key] for key in keys if key in metadata}
            result['geometry']['partCount'] = len(metadata['meshes'])
        return result

    def job_gap(self, id):
        gap = self.get_job(id, '/gap')
        result = {**gap, 'id': id}
        if gap['state'] == 'ready':
            result.update(units='mm', witnessFrame='job-local')
        return result

    def saved_reviews(self, alias):
        report, current = self.handlers.inspect(alias, include_view=True)
        return report, current.get('review', {}).get('views', [current])

    def project_reviews(self, alias, offset=0, limit=10):
        report, views = self.saved_reviews(alias)
        page = self.page(views, offset, limit)
        page['items'] = [{'index': index, 'name': view.get('name') or 'Inspection view',
                          'annotationCount': len(view.get('annotations', []))}
                         for index, view in enumerate(page['items'], start=offset)]
        return {'sourceSha256': report['source']['sha256'], 'total': len(views), **page}

    def project_review(self, alias, index, includeMarkup=False):
        report, views = self.saved_reviews(alias)
        if not 0 <= index < len(views):
            raise ValueError('Saved review index is out of range.')
        view = views[index]
        marks = view.get('annotations', [])
        result = {'index': index, 'sourceSha256': report['source']['sha256'], 'units': 'mm',
                  'name': view.get('name') or 'Inspection view', 'decoder': view.get('decoder'), 'camera': view.get('camera'),
                  'section': view.get('section'), 'hiddenComponents': len(view.get('hidden', [])),
                  'selected': view.get('selected'), 'annotationCount': len(marks),
                  'labels': [mark['text'] for mark in marks if mark.get('kind') == 'text']}
        if includeMarkup:
            result['annotations'] = marks
        return result

    def job_geometry(self, id):
        metadata = self.get_job(id).get('metadata')
        if not isinstance(metadata, dict):
            raise ValueError('The native job geometry is not ready.')
        return metadata

    def job_parts(self, id, offset=0, limit=10):
        metadata = self.job_geometry(id)
        parts = metadata['meshes']
        page = self.page(parts, offset, limit)
        page['items'] = [{'id': part['id'], 'name': part.get('name'), 'faces': len(part.get('faces', [])),
                          'sizeMm': part.get('stats', {}).get('size')}
                         for part in page['items']]
        return {'id': id, 'total': len(parts), 'units': 'mm', 'geometryKind': metadata.get('geometryKind'), **page}

    def job_faces(self, id, part, offset=0, limit=10):
        metadata = self.job_geometry(id)
        mesh = next((entry for entry in metadata['meshes'] if entry['id'] == part), None)
        if mesh is None:
            raise ValueError('Part ID was not found in this native job.')
        faces = mesh.get('faces', [])
        result = self.page(faces, offset, limit)
        result['items'] = [{'id': face['id'], 'type': face['type'], 'areaMm2': face.get('area'),
                            'planar': face['type'] == 'Plane',
                            'edges': len(face.get('edgeIds', []))} for face in result['items']]
        return {'id': id, 'part': part, 'total': len(faces), 'units': 'mm',
                'fidelity': 'native face metadata', **result}

    def dispatch(self, operation, args=None):
        spec = self.operations.get(operation)
        if spec is None:
            raise ValueError('Unknown WebView operation. Use catalog.list to see supported operations.')
        arguments = {} if args is None else args
        if not valid_arguments(arguments, spec.schema):
            raise ValueError('Invalid WebView arguments. Use catalog.describe for the operation schema.')
        if self.availability(operation) == 'unconfigured':
            raise ValueError('WebView operation is unconfigured. No sources of this type were shared.')
        return spec.invoke(**arguments)


class Step1Tools:
    def __init__(self, projects, port, webview_scope=None):
        self.projects, self.port = projects, port
        self.name = 'step1'
        if webview_scope is not None:
            self.name = WEBVIEW_TOOL
            webview = WebView(self, *webview_scope)
            schema = object_schema({'operation': string_schema(OPERATION_NAME), 'args': {'type': 'object'}}, ('operation',))
            definition = tool_definition(WEBVIEW_TOOL,
                'Use catalog.list to discover step3c WebView operations and catalog.describe with args.name for one schema.', schema)
            definition['outputSchema'] = {'type': 'object'}
            self.tools = {WEBVIEW_TOOL: (definition, webview.dispatch)}
            return
        self.tools = {
            'list_projects': (tool('list_projects', 'List portable projects explicitly shared with step3 CAD MCP.'),
                              lambda: {'projects': sorted(projects)}),
            'inspect_project': (tool('inspect_project', 'Verify a shared inspection project archive and summarize its saved view.',
                                     alias=PROJECT_ALIAS), self.inspect),
        }
        if port is not None:
            self.tools.update(
                list_documents=(tool('list_documents', 'List saved mech Step documents from the local engine.'),
                                lambda: self.get('/api/mech/documents')),
                inspect_document=(tool('inspect_document', 'Summarize a saved CAD recipe and linked drawing.',
                                       id=LOCAL_ID), self.document),
            )

    def inspect(self, alias, *, include_view=False):
        if alias not in self.projects:
            raise ValueError('Unknown shared project alias.')
        return inspect_project(self.projects[alias], include_view=include_view)

    def get(self, route):
        # Use a fixed loopback address and HTTPConnection to avoid proxies and redirects.
        connection = HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            connection.request('GET', route)
            with connection.getresponse() as response:
                if response.status != 200:
                    raise ValueError(f'Local step3 CAD server returned HTTP {response.status}.')
                data = response.read(5 * MIB + 1)
                if len(data) > 5 * MIB:
                    raise ValueError('Local step3 CAD metadata exceeds the MCP read limit.')
                return json_value(data)
        finally:
            connection.close()

    def document(self, id):
        source = self.get('/api/mech/documents/' + id)['document']
        result = {key: source.get(key) for key in ('id', 'name', 'revision', 'hasBase', 'baseFormat')}
        result['objectKinds'] = dict(Counter(item['kind'] for item in source['objects']))
        result['operations'] = dict(Counter(item['op'] for item in source['operations']))
        drawing = source.get('drawing')
        result['drawing'] = {key: drawing.get(key) for key in ('state', 'title')} if drawing else None
        return result

    def call(self, spec, arguments):
        definition, invoke = self.tools[spec]
        if not valid_arguments(arguments, definition['inputSchema']):
            return {'isError': True, 'content': [{'type': 'text', 'text': 'Invalid tool arguments.'}]}
        try:
            document = invoke(**arguments)
            if spec == WEBVIEW_TOOL:
                serialized = json.dumps(document, separators=(',', ':'), allow_nan=False)
                if len(serialized) > WEBVIEW_RESULT_LIMIT:
                    raise ValueError('Result exceeds the WebView response size limit.')
                # Typed MCP clients receive the payload once; text supplies a compact status.
                return {'structuredContent': document, 'content': [{'type': 'text', 'text': 'WebView result available.'}]}
            return {'structuredContent': document, 'content': [{'type': 'text', 'text': json.dumps(document)}]}
        except (OSError, HTTPException):
            message = 'step3 CAD could not read the shared archive or contact the configured local engine.'
        except (BadZipFile, RuntimeError, KeyError, TypeError, RecursionError):
            message = 'step3 CAD received unreadable project or document metadata.'
        except ValueError as error:
            message = str(error)
        return {'isError': True, 'content': [{'type': 'text', 'text': message}]}


def rpc_error(identifier, code, message):
    return {'jsonrpc': '2.0', 'id': identifier, 'error': {'code': code, 'message': message}}


def serve(tools, input_stream, output):
    phase = 'new'
    while line := input_stream.readline(MESSAGE_LIMIT + 1):
        if len(line) > MESSAGE_LIMIT:
            while line and not line.endswith(b'\n'):
                line = input_stream.readline(MESSAGE_LIMIT + 1)
            response = rpc_error(None, -32700, 'Message exceeds the step3 CAD MCP size limit.')
        else:
            try:
                request = json_value(line)
            except (ValueError, RecursionError):
                response = rpc_error(None, -32700, 'Invalid JSON.')
            else:
                phase, response = dispatch(tools, phase, request)
        if response is not None:
            output.write(json.dumps(response, allow_nan=False).encode('utf-8') + b'\n')
            output.flush()


def dispatch(tools, phase, request):
    if (not isinstance(request, dict) or request.get('jsonrpc') != '2.0'
            or not isinstance(request.get('method'), str)
            or ('id' in request and type(request['id']) not in (str, int))):
        return phase, rpc_error(None, -32600, 'Invalid JSON-RPC request.')
    method, identifier, params = request['method'], request.get('id'), request.get('params', {})
    if identifier is None:
        return ('ready' if method == 'notifications/initialized' and phase == 'initializing' else phase), None
    if not isinstance(params, dict):
        return phase, rpc_error(identifier, -32602, 'Expected an object for params.')
    if method == 'initialize' and phase == 'new' and isinstance(params.get('protocolVersion'), str):
        phase = 'initializing'
        requested = params['protocolVersion']
        result = {'protocolVersion': requested if requested in VERSIONS else VERSIONS[0],
                  'serverInfo': {'name': tools.name, 'version': '0.1.0'}, 'capabilities': {'tools': {}}}
    elif method == 'ping':
        result = {}
    elif phase != 'ready':
        return phase, rpc_error(identifier, -32000, 'Initialize the step3 CAD MCP session first.')
    elif method == 'tools/list':
        result = {'tools': [definition for definition, _ in tools.tools.values()]}
    elif method == 'tools/call':
        name = params.get('name')
        if not isinstance(name, str) or name not in tools.tools:
            return phase, rpc_error(identifier, -32602, 'Unknown step3 CAD tool.')
        result = tools.call(name, params.get('arguments', {}))
    else:
        return phase, rpc_error(identifier, -32601, 'Method not found.')
    return phase, {'jsonrpc': '2.0', 'id': identifier, 'result': result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', action='append', default=[], metavar='ALIAS=FILE.step3')
    parser.add_argument('--port', type=int, help='Use this loopback step3 CAD port for viewer reads.')
    parser.add_argument('--webview', action='store_true', help='Expose only the unified step3c_webview tool with explicit source scope.')
    parser.add_argument('--document-id', action='append', default=[], help='Share one saved document ID with --webview.')
    parser.add_argument('--job-id', action='append', default=[], help='Share one native job ID with --webview.')
    args = parser.parse_args()
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error('--port must be between 1 and 65535')
    if args.document_id or args.job_id:
        if not args.webview or args.port is None:
            parser.error('--document-id and --job-id require --webview and --port')
        if any(not re.fullmatch(LOCAL_ID, identifier) for identifier in (*args.document_id, *args.job_id)):
            parser.error('--document-id and --job-id require 32 lower-case hexadecimal characters')
    projects = {}
    for argument in args.project:
        alias, _, filename = argument.partition('=')
        path = Path(filename)
        if (not re.fullmatch(PROJECT_ALIAS, alias) or alias in projects
                or path.suffix.lower() not in ('.step3', '.step1') or not path.is_file()):
            parser.error('--project needs a unique alias and an existing .step3 or .step1 file')
        projects[alias] = path.resolve(strict=True)
    scope = (args.document_id, args.job_id) if args.webview else None
    serve(Step1Tools(projects, args.port, scope), sys.stdin.buffer, sys.stdout.buffer)


if __name__ == '__main__':
    main()
