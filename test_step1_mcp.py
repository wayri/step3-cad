import hashlib
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from zipfile import ZipFile

from mech_service import MechService
from native_jobs import Job, JobManager
from server import Handler


ROOT = Path(__file__).resolve().parent


class Step1McpTests(unittest.TestCase):
    def run_stdio(self, requests, *options):
        messages = [dict(jsonrpc='2.0', method=method, params=params,
                         **({'id': id_} if id_ is not None else {})) for id_, method, params in requests]
        result = subprocess.run(
            [sys.executable, '-B', str(ROOT / 'step1_mcp.py'), *options],
            input=''.join(json.dumps(item) + '\n' for item in messages),
            text=True, capture_output=True, check=True, timeout=10,
        )
        self.assertEqual(result.stderr, '')
        responses = {item['id']: item for item in map(json.loads, result.stdout.splitlines())}
        self.assertEqual(list(responses), [id_ for id_, _, _ in requests if id_ is not None])
        return responses

    def webview(self, calls, *options):
        requests = [
            ('init', 'initialize', {'protocolVersion': '2025-11-25'}),
            (None, 'notifications/initialized', {}),
            ('tools', 'tools/list', {}),
        ]
        requests.extend((key, 'tools/call', {'name': 'step3c_webview', 'arguments': value})
                        for key, value in calls.items())
        replies = self.run_stdio(requests, '--webview', *options)
        self.assertEqual(replies['init']['result']['serverInfo']['name'], 'step3c_webview')
        advertised = replies['tools']['result']['tools']
        self.assertEqual([item['name'] for item in advertised], ['step3c_webview'])
        self.assertEqual(list(advertised[0]['inputSchema']['properties']), ['operation', 'args'])
        self.assertTrue(advertised[0]['annotations']['readOnlyHint'])
        self.assertEqual(advertised[0]['outputSchema']['type'], 'object')
        return {key: replies[key]['result'] for key in calls}

    def test_stdio_discovers_tools_checks_hash_and_scopes_project_access(self):
        with tempfile.TemporaryDirectory(dir=ROOT, prefix='mcp-projects-') as folder:
            project = Path(folder) / 'fixture.step1'
            tampered = Path(folder) / 'tampered.step1'
            current = Path(folder) / 'current.step3'
            source = b'ISO-10303-21;\nEND-ISO-10303-21;'
            manifest = {
                'format': 'STEP1', 'version': 1, 'units': 'mm',
                'source': {'member': 'assembly.step', 'name': 'fixture.step', 'sha256': hashlib.sha256(source).hexdigest()},
                'view': {'name': 'Fit check', 'section': {'axis': 'y', 'enabled': True}, 'appearance': [{}]},
            }
            for path, content in [(project, source), (tampered, source + b' ')]:
                with ZipFile(path, 'w') as archive:
                    archive.writestr('manifest.json', json.dumps(manifest))
                    archive.writestr('assembly.step', content)
            with ZipFile(current, 'w') as archive:
                archive.writestr('manifest.json', json.dumps({**manifest, 'format': 'STEP3'}))
                archive.writestr('assembly.step', source)
            multiple = Path(folder) / 'multiple.step3'
            first_view = {**manifest['view'], 'annotations': [{'kind': 'text', 'text': 'Check the edge'}]}
            second_view = {**manifest['view'], 'name': 'Opposite face'}
            with ZipFile(multiple, 'w') as archive:
                gallery = {**manifest['view'], 'review': {'views': [first_view, second_view]}}
                archive.writestr('manifest.json', json.dumps({**manifest, 'format': 'STEP3', 'view': gallery}))
                archive.writestr('assembly.step', source)
            requests = [
                (1, 'initialize', {'protocolVersion': '2025-11-25'}),
                (None, 'notifications/initialized', {}),
                (2, 'tools/list', {}),
                (3, 'tools/call', {'name': 'list_projects'}),
                (4, 'tools/call', {'name': 'inspect_project', 'arguments': {'alias': 'fixture'}}),
                (5, 'tools/call', {'name': 'inspect_project', 'arguments': {'alias': 'tampered'}}),
                (6, 'tools/call', {'name': 'inspect_project', 'arguments': {'alias': '../other'}}),
                (7, 'tools/call', {'name': 'inspect_project', 'arguments': {'alias': 'current'}}),
            ]
            responses = self.run_stdio(requests, '--project', f'fixture={project}',
                                       '--project', f'tampered={tampered}', '--project', f'current={current}')
            self.assertEqual(responses[1]['result']['protocolVersion'], '2025-11-25')
            self.assertEqual(responses[1]['result']['serverInfo']['name'], 'step1')
            tools = responses[2]['result']['tools']
            self.assertEqual([item['name'] for item in tools], ['list_projects', 'inspect_project'])
            self.assertTrue(all(item['annotations']['readOnlyHint'] for item in tools))
            self.assertEqual(responses[3]['result']['structuredContent']['projects'], ['current', 'fixture', 'tampered'])
            report = responses[4]['result']['structuredContent']
            self.assertEqual(report['view']['finishOverrides'], 1)
            self.assertEqual(report['view']['section']['axis'], 'y')
            self.assertIn('hash', responses[5]['result']['content'][0]['text'])
            self.assertTrue(responses[6]['result']['isError'])
            new_report = responses[7]['result']['structuredContent']
            self.assertEqual(new_report['format'], 'STEP3')
            self.assertEqual(report['format'], 'STEP1')
            self.assertEqual(new_report['source'], report['source'])
            unified = self.webview({
                'reviews': {'operation': 'project.reviews', 'args': {'alias': 'current'}},
                'past_end': {'operation': 'project.reviews', 'args': {'alias': 'current', 'offset': 1}},
                'gallery': {'operation': 'project.reviews', 'args': {'alias': 'gallery', 'limit': 1}},
                'gallery_next': {'operation': 'project.reviews', 'args': {'alias': 'gallery', 'offset': 1}},
                'gallery_detail': {'operation': 'project.review', 'args': {'alias': 'gallery', 'index': 0, 'includeMarkup': True}},
                'review': {'operation': 'project.review', 'args': {'alias': 'current', 'index': 0}},
                'absent_review': {'operation': 'project.review', 'args': {'alias': 'current', 'index': 1}},
                'legacy': {'operation': 'project.inspect', 'args': {'alias': 'fixture'}},
                'current': {'operation': 'project.inspect', 'args': {'alias': 'current'}},
                'unshared': {'operation': 'project.inspect', 'args': {'alias': 'tampered'}},
                'path': {'operation': 'project.inspect', 'args': {'alias': '../tampered.step1'}},
            }, '--project', f'fixture={project}', '--project', f'current={current}', '--project', f'gallery={multiple}')
            self.assertEqual(unified['review']['structuredContent']['section']['axis'], 'y')
            self.assertEqual(unified['reviews']['structuredContent']['items'], [
                {'index': 0, 'name': new_report['view']['name'], 'annotationCount': 0}])
            self.assertEqual(unified['past_end']['structuredContent']['items'], [])
            gallery = unified['gallery']['structuredContent']
            self.assertEqual(gallery['nextOffset'], 1)
            self.assertEqual(gallery['items'][0]['annotationCount'], 1)
            self.assertEqual(unified['gallery_next']['structuredContent']['items'], [
                {'index': 1, 'name': 'Opposite face', 'annotationCount': 0}])
            self.assertEqual(unified['gallery_detail']['structuredContent']['annotations'], first_view['annotations'])
            self.assertNotIn('annotations', unified['review']['structuredContent'])
            self.assertTrue(unified['absent_review']['isError'])
            self.assertEqual(unified['legacy']['structuredContent'], report)
            self.assertEqual(unified['current']['structuredContent'], new_report)
            self.assertTrue(unified['unshared']['isError'])
            self.assertTrue(unified['path']['isError'])

    def test_webview_pages_catalog_and_validates_operation_arguments(self):
        results = self.webview({
            'page': {'operation': 'catalog.list', 'args': {'limit': 2}},
            'next': {'operation': 'catalog.list', 'args': {'offset': 2, 'limit': 20}},
            'schema': {'operation': 'catalog.describe', 'args': {'name': 'job.gap'}},
            'empty_scope': {'operation': 'scope.list'},
            'unknown': {'operation': 'model.make_up_operation'},
            'invalid_envelope': {'operation': 'catalog.list', 'args': []},
            'extra': {'operation': 'catalog.list', 'args': {'unexpected': 1}},
            'bool_limit': {'operation': 'catalog.list', 'args': {'limit': True}},
            'large_limit': {'operation': 'catalog.list', 'args': {'limit': 21}},
            'missing': {'operation': 'job.gap'},
            'unconfigured': {'operation': 'job.gap', 'args': {'id': 'a' * 32}},
        })
        first = results['page']['structuredContent']
        second = results['next']['structuredContent']
        self.assertEqual(first['protocol'], 1)
        self.assertEqual(first['nextOffset'], 2)
        self.assertIsNone(second['nextOffset'])
        self.assertEqual([item['name'] for item in first['items'] + second['items']], [
            'catalog.list', 'catalog.describe', 'scope.list', 'project.inspect', 'project.review', 'document.inspect', 'job.status', 'job.gap', 'job.faces',
            'project.reviews', 'job.parts',
        ])
        self.assertNotIn('inputSchema', second['items'][-1])
        described = results['schema']['structuredContent']
        self.assertEqual(described['inputSchema']['required'], ['id'])
        self.assertEqual(described['capability']['availability'], 'unconfigured')
        self.assertIn('BRep distances', described['capability']['fidelity'])
        self.assertEqual(results['empty_scope']['structuredContent'], {'items': [], 'nextOffset': None})
        for key in ('unknown', 'invalid_envelope', 'extra', 'bool_limit', 'large_limit', 'missing', 'unconfigured'):
            self.assertTrue(results[key]['isError'], key)
        self.assertIn('unconfigured', results['unconfigured']['content'][0]['text'])

    def test_webview_reuses_viewer_reads_and_denies_unshared_ids_before_http(self):
        seen = []

        class RecordingHandler(Handler):
            def do_GET(self):
                seen.append(self.path)
                super().do_GET()

        document_id, hidden_id, job_id, mesh_id, other_job_id = (char * 32 for char in 'abcde')
        metadata = {'sourceFormat': 'step', 'geometryKind': 'brep', 'triangleCount': 24, 'meshes': [{'id': 0, 'faces': [{'id': 0, 'type': 'Plane', 'area': 25, 'edgeIds': [0, 1, 2, 3]}, {'id': 1, 'type': 'Cylinder'}]}, {'id': 1}]}
        gap = {'state': 'ready', 'method': 'FreeCAD/OpenCascade BRep', 'minimumPositive': {'distance': 1.25, 'a': 0, 'b': 1},
               'complete': False, 'evaluatedPairs': 1, 'totalPairs': 3, 'contactToleranceMm': 0.01}
        with tempfile.TemporaryDirectory(dir=ROOT, prefix='mcp-viewer-') as folder:
            root = Path(folder)
            jobs = JobManager(root / 'jobs', executable=root / 'absent.exe')
            mech = MechService(jobs, root / 'documents')
            for identifier, name in ((document_id, 'Bracket review'), (hidden_id, 'Unshared document')):
                directory = mech.directory / identifier
                directory.mkdir()
                (directory / 'document.json').write_text(json.dumps({
                    'id': identifier, 'name': name, 'revision': 2, 'baseFormat': 'step',
                    'objects': [{'kind': 'solid'}], 'operations': [{'op': 'extrude'}],
                    'drawing': {'state': 'ready', 'title': 'Bracket drawing'},
                }), encoding='utf-8')
            for identifier in (job_id, mesh_id, other_job_id):
                directory = jobs.directory / identifier
                directory.mkdir()
                (directory / 'metadata.json').write_text(json.dumps(metadata), encoding='utf-8')
                content = gap if identifier != mesh_id else {'state': 'unavailable', 'message': 'BRep required.'}
                (directory / 'gap.json').write_text(json.dumps(content), encoding='utf-8')
                jobs.jobs[identifier] = Job(identifier, directory, 100, state='ready')
            with ThreadingHTTPServer(('127.0.0.1', 0), RecordingHandler) as http:
                http.jobs, http.mech = jobs, mech
                thread = Thread(target=http.serve_forever, daemon=True)
                thread.start()
                try:
                    results = self.webview({
                        'scope': {'operation': 'scope.list'},
                        'document': {'operation': 'document.inspect', 'args': {'id': document_id}},
                        'hidden_document': {'operation': 'document.inspect', 'args': {'id': hidden_id}},
                        'status': {'operation': 'job.status', 'args': {'id': job_id}},
                        'faces': {'operation': 'job.faces', 'args': {'id': job_id, 'part': 0, 'limit': 1}},
                        'parts': {'operation': 'job.parts', 'args': {'id': job_id, 'limit': 1}},
                        'hidden_parts': {'operation': 'job.parts', 'args': {'id': other_job_id}},
                        'gap': {'operation': 'job.gap', 'args': {'id': job_id}},
                        'mesh_gap': {'operation': 'job.gap', 'args': {'id': mesh_id}},
                        'hidden_job': {'operation': 'job.gap', 'args': {'id': other_job_id}},
                        'route': {'operation': 'job.gap', 'args': {'id': job_id + '/render/image'}},
                        'schema': {'operation': 'catalog.describe', 'args': {'name': 'job.gap'}},
                    }, '--port', str(http.server_port), '--document-id', document_id, '--job-id', job_id, '--job-id', mesh_id)
                finally:
                    http.shutdown()
                    thread.join(timeout=3)
        for key in ('document', 'status', 'faces', 'gap', 'mesh_gap'):
            self.assertFalse(results[key].get('isError'), results[key])
        self.assertEqual(seen, [f'/api/mech/documents/{document_id}', f'/api/jobs/{job_id}',
                                f'/api/jobs/{job_id}', f'/api/jobs/{job_id}', f'/api/jobs/{job_id}/gap', f'/api/jobs/{mesh_id}/gap'])
        parts = results['parts']['structuredContent']
        self.assertEqual((parts['total'], parts['nextOffset'], parts['items'][0]['faces']), (2, 1, 2))
        faces = results['faces']['structuredContent']
        self.assertEqual(faces['items'], [{'id': 0, 'type': 'Plane', 'areaMm2': 25, 'planar': True, 'edges': 4}])
        self.assertEqual(faces['nextOffset'], 1)
        scope = results['scope']['structuredContent']['items']
        self.assertEqual(scope, [{'kind': 'document', 'id': document_id}, {'kind': 'job', 'id': job_id},
                                 {'kind': 'job', 'id': mesh_id}])
        self.assertEqual(results['document']['structuredContent']['operations'], {'extrude': 1})
        self.assertEqual(results['document']['structuredContent']['drawing']['title'], 'Bracket drawing')
        geometry = results['status']['structuredContent']['geometry']
        self.assertEqual((geometry['partCount'], geometry['triangleCount'], geometry['sourceFormat']), (2, 24, 'step'))
        self.assertNotIn('meshes', geometry)
        self.assertEqual(results['gap']['structuredContent'], {**gap, 'id': job_id, 'units': 'mm', 'witnessFrame': 'job-local'})
        self.assertEqual(results['mesh_gap']['structuredContent']['state'], 'unavailable')
        self.assertEqual(results['schema']['structuredContent']['capability']['availability'], 'configured')
        for key in ('hidden_document', 'hidden_job', 'hidden_parts', 'route'):
            self.assertTrue(results[key]['isError'], key)


if __name__ == '__main__':
    unittest.main()
