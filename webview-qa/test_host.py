from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from types import SimpleNamespace
import os
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import Handler
from step1_mcp import Step1Tools
from webview_api import WebViewApi

with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as viewer:
    class Parent(BaseHTTPRequestHandler):
        def do_GET(self):
            routes = {
                '/': ('text/html', b'<!doctype html><div id="host" style="width:900px;height:650px"></div>'),
                '/sdk.js': ('text/javascript', (ROOT / 'webview-sdk/index.js').read_bytes()),
                '/sample.step': ('application/step', (ROOT / 'fixtures/sample.step').read_bytes()),
                '/drawing.dxf': ('application/dxf', (ROOT / 'fixtures/engineering-sample.dxf').read_bytes()),
            }
            if self.path not in routes:
                self.send_error(404)
                return
            content_type, body = routes[self.path]
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_): pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Parent) as parent:
        site = f'http://127.0.0.1:{parent.server_port}'
        addr = f'http://127.0.0.1:{viewer.server_port}'
        viewer.webview_origins = {site, addr}
        viewer.jobs = SimpleNamespace(capabilities=lambda: {'native': False})
        viewer.mech = SimpleNamespace(list=lambda: [])
        viewer.webview_api = WebViewApi(os.environ['STEP3C_WEBVIEW_TOKEN'], Step1Tools({}, viewer.server_port, ([], [])))
        Thread(target=viewer.serve_forever, daemon=True).start()
        print(f'{site} {addr}', flush=True)
        parent.serve_forever()
