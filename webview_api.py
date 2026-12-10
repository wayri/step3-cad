"""Explicitly shared step3 CAD WebView operations over loopback HTTP."""
from hmac import compare_digest
import os
from pathlib import Path
import re

from native_jobs import JobError
from step1_mcp import LOCAL_ID, MESSAGE_LIMIT, PROJECT_ALIAS, WEBVIEW_TOOL, Step1Tools


TOKEN_ENV = 'STEP3C_WEBVIEW_TOKEN'
TOKEN_PATTERN = r'[A-Za-z0-9_-]{32,128}'
BEARER = re.compile(r'(?i:Bearer) (' + TOKEN_PATTERN + ')')


class WebViewApi:
    def __init__(self, token, tools):
        self._token = token
        self._tools = tools

    def call(self, handler):
        headers = handler.headers.get_all('Authorization', ())
        credential = BEARER.fullmatch(headers[0]) if len(headers) == 1 else None
        if credential is None or not compare_digest(credential[1], self._token):
            raise JobError(401, 'A valid WebView bearer token is required.')

        request = handler.json_request(MESSAGE_LIMIT)
        response = self._tools.call(WEBVIEW_TOOL, request)
        if response.get('isError'):
            raise JobError(400, response['content'][0]['text'])
        return {'result': response['structuredContent']}


def add_api_arguments(parser):
    parser.add_argument('--webview-api', action='store_true',
                        help=f'Enable the read-only loopback WebView API with a random bearer in {TOKEN_ENV}.')
    parser.add_argument('--webview-project', action='append', default=[], metavar='ALIAS=FILE.step3',
                        help='Share one portable .step3 or legacy .step1 archive with the WebView API.')
    parser.add_argument('--webview-document', action='append', default=[], metavar='ID',
                        help='Share one saved mech Step document with the WebView API.')
    parser.add_argument('--webview-job', action='append', default=[], metavar='ID',
                        help='Share one native job with the WebView API.')


def configure_api(server, args, parser):
    if not args.webview_api:
        if args.webview_project or args.webview_document or args.webview_job:
            parser.error('WebView source sharing requires --webview-api')
        return None
    if server.server_address[0] != '127.0.0.1':
        parser.error('--webview-api requires binding to 127.0.0.1')
    token = os.environ.get(TOKEN_ENV, '')
    if not re.fullmatch(TOKEN_PATTERN, token):
        parser.error(f'{TOKEN_ENV} must contain a randomly generated 32–128 character base64url token')
    if any(not re.fullmatch(LOCAL_ID, identifier) for identifier in (*args.webview_document, *args.webview_job)):
        parser.error('--webview-document and --webview-job require 32 lower-case hexadecimal characters')

    projects = {}
    for argument in args.webview_project:
        alias, _, filename = argument.partition('=')
        path = Path(filename)
        try:
            if (re.fullmatch(PROJECT_ALIAS, alias) and alias not in projects
                    and path.suffix.lower() in ('.step3', '.step1')):
                resolved = path.resolve(strict=True)
                if resolved.is_file():
                    projects[alias] = resolved
                    continue
        except (OSError, RuntimeError, ValueError):
            pass
        parser.error('--webview-project needs a unique alias and an existing .step3 or .step1 file')

    scope = (args.webview_document, args.webview_job)
    return WebViewApi(token, Step1Tools(projects, server.server_port, scope))
