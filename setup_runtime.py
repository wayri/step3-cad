"""Stage pinned browser dependencies for the public STEP1 source tree."""
from hashlib import sha256
import json
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
THREE_VERSION = '0.171.0'
THREE_ASSETS = (
    'LICENSE', 'build/three.module.js', 'build/three.core.js',
    'examples/jsm/controls/OrbitControls.js', 'examples/jsm/controls/TransformControls.js',
)


def stage(three, pdf, target, pdf_manifest):
    package = json.loads((three / 'package.json').read_text(encoding='utf-8'))
    if package['name'] != 'three' or package['version'] != THREE_VERSION:
        raise ValueError(f'Expected Three.js {THREE_VERSION}')
    manifest = json.loads(pdf_manifest.read_text(encoding='utf-8'))
    files = {f'three/{name}': three / name for name in THREE_ASSETS}
    for name, digest in manifest['files'].items():
        source = pdf / name
        if sha256(source.read_bytes()).hexdigest() != digest:
            raise ValueError(f'PDF.js checksum mismatch: {name}')
        files[f'pdfjs/{name}'] = source
    for name, source in files.items():
        output = target / name
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, output)


if __name__ == '__main__':
    modules = ROOT / '.runtime/node_modules'
    stage(modules / 'three', modules / 'pdfjs-dist', ROOT / 'vendor', ROOT / 'licenses/pdfjs-files.json')
