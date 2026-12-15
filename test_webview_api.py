import argparse
from contextlib import redirect_stderr
from hashlib import sha256
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from io import StringIO
import json
from pathlib import Path
from secrets import token_urlsafe
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

from server import Handler
from step1_mcp import MESSAGE_LIMIT, WEBVIEW_RESULT_LIMIT
from webview_api import TOKEN_ENV, add_api_arguments, configure_api


ROOT = Path(__file__).resolve().parent
ROUTE = '/api/webview/v1'
TOKEN = token_urlsafe(32)
JOB_ID = 'a' * 32


def settings(server, *options):
    parser = argparse.ArgumentParser()
    add_api_arguments(parser)
    return configure_api(server, parser.parse_args(options), parser)


def archive(path, view_name):
    source = b'ISO-10303-21;\nEND-ISO-10303-21;'
    manifest = {'format': 'STEP3', 'version': 1, 'units': 'mm', 'view': {'name': view_name},
                'source': {'member': 'assembly.step', 'name': 'fixture.step', 'sha256': sha256(source).hexdigest()}}
    with ZipFile(path, 'w') as project:
        project.writestr('manifest.json', json.dumps(manifest))
        project.writestr('assembly.step', source)


class WebViewApiTests(unittest.TestCase):
    def test_requires_explicit_opt_in_and_valid_startup_configuration(self):
        server = SimpleNamespace(server_address=('127.0.0.1', 8769), server_port=8769)
        # Avoid clearing unrelated process variables, including empty Git settings on Windows.
        with patch('webview_api.os', environ={TOKEN_ENV: TOKEN}):
            self.assertIsNone(settings(server))
            self.assertIsNotNone(settings(server, '--webview-api'))
            for options in (('--webview-job', JOB_ID),
                            ('--webview-api', '--webview-job', '*'),
                            ('--webview-api', '--webview-document', 'A' * 32),
                            ('--webview-api', '--webview-project', 'fixture=absent.step3')):
                with self.subTest(options=options), redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                    settings(server, *options)
            external = SimpleNamespace(server_address=('0.0.0.0', 8769), server_port=8769)
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                settings(external, '--webview-api')
        for token in ('', 'short-token', '!' * 43):
            with patch('webview_api.os', environ={TOKEN_ENV: token}), redirect_stderr(StringIO()) as error:
                with self.assertRaises(SystemExit):
                    settings(server, '--webview-api')
                if token:
                    self.assertNotIn(token, error.getvalue())

    def test_loopback_scope_shared_dispatch_and_request_boundaries(self):
        gap = {'state': 'ready', 'minimumPositive': {'distance': 1.25}}
        with TemporaryDirectory(dir=ROOT, prefix='webview-api-') as folder:
            fixture, large = Path(folder) / 'fixture.step3', Path(folder) / 'large.step3'
            archive(fixture, 'Connector fit')
            archive(large, 'x' * WEBVIEW_RESULT_LIMIT)
            with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
                with patch('webview_api.os', environ={TOKEN_ENV: TOKEN}):
                    server.webview_api = settings(server, '--webview-api', '--webview-job', JOB_ID,
                                                  '--webview-project', f'fixture={fixture}',
                                                  '--webview-project', f'large={large}')
                server.jobs = SimpleNamespace(get=Mock(return_value=object()), gap=Mock(return_value=gap))
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    self.exercise_requests(server)
                finally:
                    server.shutdown()
                    thread.join(timeout=3)

    def exercise_requests(self, server):
        def request(payload=None, *, auth=(f'Bearer {TOKEN}',), path=ROUTE, method='POST', host=None,
                    origin=None, content_type='application/json'):
            body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            client = HTTPConnection('127.0.0.1', server.server_port, timeout=5)
            try:
                client.putrequest(method, path, skip_host=host is not None)
                if host is not None:
                    client.putheader('Host', host)
                if origin is not None:
                    client.putheader('Origin', origin)
                for value in auth:
                    client.putheader('Authorization', value)
                client.putheader('Content-Type', content_type)
                client.putheader('Content-Length', str(len(body)))
                client.endheaders(body)
                with client.getresponse() as reply:
                    self.assertIsNone(reply.getheader('Access-Control-Allow-Origin'))
                    self.assertEqual(reply.getheader('Cache-Control'), 'no-store')
                    data = reply.read()
                    self.assertNotIn(TOKEN.encode(), data)
                    return reply.status, json.loads(data)
            finally:
                client.close()

        catalog = {'operation': 'catalog.list'}
        status, value = request(catalog)
        self.assertEqual(status, 200)
        operations = {item['name']: item['availability'] for item in value['result']['items']}
        self.assertEqual(operations['project.inspect'], 'configured')
        self.assertEqual(operations['document.inspect'], 'unconfigured')
        status, value = request({'operation': 'project.inspect', 'args': {'alias': 'fixture'}})
        self.assertEqual(status, 200)
        self.assertEqual(value['result']['view']['name'], 'Connector fit')
        self.assertNotIn(str(ROOT), json.dumps(value))
        status, value = request({'operation': 'project.reviews', 'args': {'alias': 'fixture'}})
        self.assertEqual(status, 200)
        self.assertEqual(value['result']['items'], [{'index': 0, 'name': 'Connector fit', 'annotationCount': 0}])
        invalid_payloads = ({'operation': 'project.inspect', 'args': {'alias': 'absent'}},
                            {'operation': 'project.inspect', 'args': {'alias': 'large'}},
                            {'operation': 'project.inspect', 'args': {'path': 'fixture.step3'}},
                            {'operation': 'catalog.list', 'args': {'limit': True}},
                            {'operation': ['catalog.list']}, {'operation': 'catalog.list', 'args': None},
                            {'operation': 'catalog.list', 'token': TOKEN}, [catalog])
        for index, payload in enumerate(invalid_payloads):
            with self.subTest(index=index):
                self.assertEqual(request(payload)[0], 400)

        self.assertEqual(request({'operation': 'job.gap', 'args': {'id': 'b' * 32}})[0], 400)
        server.jobs.get.assert_not_called()
        status, value = request({'operation': 'job.gap', 'args': {'id': JOB_ID}})
        self.assertEqual(status, 200)
        self.assertEqual(value['result']['witnessFrame'], 'job-local')
        server.jobs.get.assert_called_once_with(JOB_ID)

        for auth in ((), ('Bearer ' + token_urlsafe(32),), (f'Bearer {TOKEN}', f'Bearer {TOKEN}'),
                     (TOKEN,), (f'Other {TOKEN}',)):
            self.assertEqual(request(catalog, auth=auth)[0], 401)
        self.assertEqual(request(catalog, path=ROUTE + '?unexpected=1')[0], 400)
        self.assertEqual(request(catalog, method='GET')[0], 405)
        self.assertEqual(request(catalog, origin='https://remote.invalid')[0], 403)
        self.assertEqual(request(catalog, host='remote.invalid')[0], 403)
        self.assertEqual(request(catalog, content_type='text/plain')[0], 415)
        self.assertEqual(request(b' ' * (MESSAGE_LIMIT + 1))[0], 413)
        server.webview_api = None
        self.assertEqual(request(catalog)[0], 404)


if __name__ == '__main__':
    unittest.main()
