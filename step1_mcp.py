"""Read-only STEP1 tools over MCP stdio, using only the Python standard library."""
import argparse
from collections import Counter
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
import json
from math import isfinite
from pathlib import Path
import re
import sys
from zipfile import BadZipFile, ZIP_STORED, ZipFile

MIB = 1024**2
MESSAGE_LIMIT = 64 * 1024
DOCUMENT_ID = r'[0-9a-f]{32}'
PROJECT_ALIAS = r'[A-Za-z0-9_-]{1,64}'
VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26')


def reject_constant(value):
    raise ValueError(f'Invalid JSON number {value}.')


def finite_float(value):
    result = float(value)
    return result if isfinite(result) else reject_constant(value)


def json_value(data):
    return json.loads(data.decode('utf-8'), parse_constant=reject_constant, parse_float=finite_float)


def inspect_project(path):
    with path.open('rb') as stream:
        if stream.seek(0, 2) > 8 * MIB + MIB // 2 + 1024:
            raise ValueError('Project exceeds the STEP1 archive size limit.')
        stream.seek(0)
        with ZipFile(stream) as archive:
            members = archive.infolist()
            if [item.filename for item in members] != ['manifest.json', 'assembly.step']:
                raise ValueError('Expected the STEP1 v1 manifest and STEP member.')
            if any(item.compress_type != ZIP_STORED or not 0 < item.file_size <= limit
                   for item, limit in zip(members, (MIB // 2, 8 * MIB))):
                raise ValueError('Project members are outside STEP1 v1 storage limits.')
            manifest = json_value(archive.read(members[0]))
            if not isinstance(manifest, dict):
                raise ValueError('Invalid STEP1 manifest.')
            source, view = manifest.get('source'), manifest.get('view')
            if (manifest.get('format') not in ('STEP3', 'STEP1') or type(manifest.get('version')) is not int
                    or manifest['version'] != 1 or manifest.get('units') != 'mm'
                    or not isinstance(source, dict) or source.get('member') != 'assembly.step'
                    or not isinstance(source.get('name'), str) or not isinstance(view, dict)):
                raise ValueError('Invalid STEP1 v1 manifest.')
            digest = sha256(archive.read(members[1])).hexdigest()
            if digest != source.get('sha256'):
                raise ValueError('STEP source hash does not match the manifest.')
    section = view.get('section')
    finishes = view.get('appearance')
    return {
        'format': manifest['format'], 'version': 1, 'units': 'mm',
        'source': {'name': source['name'], 'sha256': digest, 'bytes': members[1].file_size},
        'view': {
            'name': view.get('name'), 'decoder': view.get('decoder'), 'filter': view.get('filter'),
            'section': {key: section.get(key) for key in ('enabled', 'axis', 'offsets', 'flip')}
            if isinstance(section, dict) else None,
            'finishOverrides': len(finishes) if isinstance(finishes, list) else 0,
        },
    }


def tool(name, description, **patterns):
    return {
        'name': name, 'description': description,
        'inputSchema': {
            'type': 'object', 'properties': {
                key: {'type': 'string', 'pattern': f'^{pattern}$'} for key, pattern in patterns.items()
            },
            'required': list(patterns), 'additionalProperties': False,
        },
        'annotations': {'readOnlyHint': True, 'openWorldHint': False},
    }


class Step1Tools:
    def __init__(self, projects, port):
        self.projects, self.port = projects, port
        self.tools = {
            'list_projects': (tool('list_projects', 'List portable projects explicitly shared with STEP1 MCP.'),
                              lambda: {'projects': sorted(projects)}),
            'inspect_project': (tool('inspect_project', 'Verify a shared STEP1 archive and summarize its saved view.',
                                     alias=PROJECT_ALIAS), self.inspect),
        }
        if port is not None:
            self.tools.update(
                list_documents=(tool('list_documents', 'List saved mech Step documents from the local engine.'),
                                lambda: self.get('/api/mech/documents')),
                inspect_document=(tool('inspect_document', 'Summarize a saved CAD recipe and linked drawing.',
                                       id=DOCUMENT_ID), self.document),
            )

    def inspect(self, alias):
        if alias not in self.projects:
            raise ValueError('Unknown shared project alias.')
        return inspect_project(self.projects[alias])

    def get(self, route):
        # Use a fixed loopback address and HTTPConnection to avoid proxies and redirects.
        connection = HTTPConnection('127.0.0.1', self.port, timeout=5)
        try:
            connection.request('GET', route)
            with connection.getresponse() as response:
                if response.status != 200:
                    raise ValueError(f'Local STEP1 server returned HTTP {response.status}.')
                data = response.read(5 * MIB + 1)
                if len(data) > 5 * MIB:
                    raise ValueError('Local STEP1 metadata exceeds the MCP read limit.')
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
        fields = definition['inputSchema']['properties']
        if (not isinstance(arguments, dict) or fields.keys() != arguments.keys()
                or any(not isinstance(arguments[key], str)
                       or re.fullmatch(field['pattern'], arguments[key]) is None for key, field in fields.items())):
            return {'isError': True, 'content': [{'type': 'text', 'text': 'Invalid tool arguments.'}]}
        try:
            document = invoke(**arguments)
            return {'structuredContent': document, 'content': [{'type': 'text', 'text': json.dumps(document)}]}
        except (OSError, HTTPException):
            message = 'STEP1 could not read the shared archive or contact the configured local engine.'
        except (BadZipFile, RuntimeError, KeyError, TypeError, RecursionError):
            message = 'STEP1 received unreadable project or document metadata.'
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
            response = rpc_error(None, -32700, 'Message exceeds the STEP1 MCP size limit.')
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
                  'serverInfo': {'name': 'step1', 'version': '0.1.0'}, 'capabilities': {'tools': {}}}
    elif method == 'ping':
        result = {}
    elif phase != 'ready':
        return phase, rpc_error(identifier, -32000, 'Initialize the STEP1 MCP session first.')
    elif method == 'tools/list':
        result = {'tools': [definition for definition, _ in tools.tools.values()]}
    elif method == 'tools/call':
        name = params.get('name')
        if not isinstance(name, str) or name not in tools.tools:
            return phase, rpc_error(identifier, -32602, 'Unknown STEP1 tool.')
        result = tools.call(name, params.get('arguments', {}))
    else:
        return phase, rpc_error(identifier, -32601, 'Method not found.')
    return phase, {'jsonrpc': '2.0', 'id': identifier, 'result': result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', action='append', default=[], metavar='ALIAS=FILE.step3')
    parser.add_argument('--port', type=int, help='Enable saved-document reads on this loopback STEP1 port.')
    args = parser.parse_args()
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error('--port must be between 1 and 65535')
    projects = {}
    for argument in args.project:
        alias, _, filename = argument.partition('=')
        path = Path(filename)
        if (not re.fullmatch(PROJECT_ALIAS, alias) or alias in projects
                or path.suffix.lower() not in ('.step3', '.step1') or not path.is_file()):
            parser.error('--project needs a unique alias and an existing .step3 or .step1 file')
        projects[alias] = path.resolve(strict=True)
    serve(Step1Tools(projects, args.port), sys.stdin.buffer, sys.stdout.buffer)


if __name__ == '__main__':
    main()
