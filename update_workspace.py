"""Opt-in fast-forward updates for clean step3 CAD source installations."""
import json
from pathlib import Path
import re
import subprocess
from urllib.request import Request, urlopen

REPO = 'https://github.com/wayri/step3-cad'
API = 'https://api.github.com/repos/wayri/step3-cad'


def metadata(path):
    request = Request(API + path, headers={'Accept': 'application/vnd.github+json'})
    with urlopen(request, timeout=8) as response:
        return json.loads(response.read(1024 * 1024))


def stable_commit(read=metadata):
    release = read('/releases/latest')
    tag = release.get('tag_name')
    if release.get('draft') or release.get('prerelease') or not re.fullmatch(r'v\d+\.\d+\.\d+', tag or ''):
        raise ValueError('No stable release found')
    obj = read('/git/ref/tags/' + tag)['object']
    if obj['type'] != 'commit' or not re.fullmatch('[0-9a-f]{40}', obj['sha']):
        raise ValueError('Release needs manual verification')
    return tag, obj['sha']


def upgrade(root, resolve=stable_commit):
    root = Path(root).resolve()
    if not (root / '.git').exists():
        return 'An official Git checkout is required for automatic installation.'

    def git(*args):
        return subprocess.run(['git', *args], cwd=root, stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=45, check=True).stdout.strip()

    if git('remote', 'get-url', 'origin') not in (REPO.encode(), (REPO+'.git').encode()):
        return 'Skipped update for a nonstandard remote.'
    if git('branch', '--show-current') != b'main' or git('status', '--porcelain'):
        return 'Skipped update. Use a clean main branch.'
    before = git('rev-parse', 'HEAD').decode()
    tag, revision = resolve()
    if before == revision:
        return tag+' is already installed.'
    git('fetch', '--no-tags', '--no-recurse-submodules', 'origin', revision)
    if git('merge-base', before, revision).decode() != before:
        return 'Local history is ahead or divergent. No changes made.'
    if git('diff', '--name-only', before, revision, '--', 'setup_runtime.py', 'licenses/pdfjs-files.json'):
        return 'Browser dependencies changed. Follow the release setup instructions.'
    if git('rev-parse', 'HEAD').decode() != before or git('branch','--show-current') != b'main' or git('status','--porcelain'):
        return 'Workspace changed during the check. Update skipped.'
    git('merge', '--ff-only', '--no-overwrite-ignore', revision)
    return 'Installed '+tag


def run():
    import os
    import sys
    root = Path(__file__).resolve().parent
    try:
        print(upgrade(root), flush=True)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print('Update unavailable ('+type(error).__name__+'). Starting the local workspace.', flush=True)
    os.execv(sys.executable, [sys.executable, '-B', str(root/'server.py'), *sys.argv[1:]])


if __name__ == '__main__':
    run()
