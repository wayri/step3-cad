"""Source-bound drafts for reviewed KiCad and mechanical changes."""
from collections import Counter
from hashlib import sha256
from pathlib import Path
from secrets import token_hex
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic

from ecad_service import (MAX_FILE_BYTES, MIB, PROJECT_ID, ROOT, JobError, read_json,
                          require_object, stage_file, unlinked_path, write_json)


class EcadChanges:
    def __init__(self, service):
        self.service = service
        self.drafts = {}

    def files(self, folder, manifest):
        files = {}
        for entry in manifest['files']:
            path = folder / 'source' / entry['path']
            if not unlinked_path(path) or not path.is_file() or path.stat().st_size != entry['size']:
                raise JobError(410, 'A saved KiCad source is unavailable or changed.')
            data = path.read_bytes()
            if sha256(data).hexdigest() != entry['sha256']:
                raise JobError(410, 'A saved KiCad source no longer matches the recorded hash.')
            files[entry['path']] = data
        return files

    def run(self, stage, script, args, output):
        if not self.service.kicad_python.is_file():
            raise JobError(503, 'The KiCad runtime is unavailable.')
        scratch = stage / 'runtime'
        scratch.mkdir(exist_ok=True)
        command = [str(self.service.kicad_python), '-I', '-B', str(ROOT / script), *map(str, args)]
        try:
            proc = subprocess.run(command, timeout=30,
                                  **self.service.jobs.process_options(stage, scratch))
            result = read_json(output)
        except subprocess.TimeoutExpired as error:
            raise JobError(504, 'KiCad review exceeded the allowed runtime.') from error
        except (OSError, ValueError) as error:
            raise JobError(422, 'KiCad could not validate the board for review.') from error
        if proc.returncode:
            raise JobError(422, str(result.get('error', result.get('message', 'KiCad rejected the change.')))[:700])
        return result

    def extract(self, stage, files, board):
        stage.mkdir()
        for path, data in files.items():
            stage_file(stage / 'source' / path, data)
        output = stage / 'extract.json'
        return self.run(stage, 'ecad_extract.py', [stage / 'source', board, output], output)

    def drc(self, stage, source, candidate):
        cli = self.service.kicad_python.with_name('kicad-cli.exe')
        if not cli.is_file():
            return {'state': 'unavailable', 'message': 'KiCad CLI is unavailable.'}
        reports = {}
        for label in ('before', 'after'):
            if label == 'after':
                # Preserve the project's basename and rules in this disposable copy.
                source.write_bytes(candidate)
            output = stage / (label + '-drc.json')
            try:
                subprocess.run([str(cli), 'pcb', 'drc', '--format', 'json', '--severity-all',
                                '--output', str(output), str(source)], check=True, timeout=30,
                               **self.service.jobs.process_options(source.parent, stage / 'runtime'))
                reports[label] = read_json(output, 4*MIB)
            except (OSError, ValueError, subprocess.SubprocessError):
                return {'state': 'unavailable', 'message': f'Native KiCad DRC did not finish for the {label} board.'}
        def findings(report):
            result = Counter()
            for group in ('violations', 'unconnected_items'):
                for row in report.get(group, []):
                    items = tuple(sorted(item.get('uuid') or item.get('description', '')
                                         for item in row.get('items', [])))
                    result[(group, row['severity'], row['type'], items or (row['description'],))] += 1
            return result
        def summary(values):
            groups = Counter()
            for (group, severity, kind, _), count in values.items():
                groups[(group, severity, kind)] += count
            return [{'group': group, 'severity': severity, 'type': kind, 'count': count}
                    for (group, severity, kind), count in sorted(groups.items())]
        before, after = (findings(reports[label]) for label in ('before', 'after'))
        return {'state': 'completed', 'before': summary(before), 'after': summary(after),
                'added': summary(after-before), 'removed': summary(before-after),
                'message': 'KiCad DRC compared saved geometry and rules. Routing and zone fills are unchanged.'}

    @staticmethod
    def stamp(project):
        return (project.get('geometry') or {}).get('jobId'), project['files']

    def request(self, identifier, action, request):
        request = require_object(request)
        with self.service.lock:
            for key, draft in list(self.drafts.items()):
                if monotonic() > draft['expires']:
                    del self.drafts[key]
            folder, project = self.service.load(identifier)
            kind, operation = action.split('-')
            if operation == 'apply':
                return self.apply(folder, project, kind, request)
            return self.preview(folder, project, kind, request)

    def preview(self, folder, project, kind, request):
        files = self.files(folder, project)
        board = project['boardPath']
        draft = {'kind': kind, 'base': self.stamp(project), 'expires': monotonic()+900}
        self.service.guard_storage(192*MIB)
        with TemporaryDirectory(prefix='change-review-', dir=self.service.directory) as tmp:
            stage = Path(tmp)
            if kind == 'revision':
                if set(request) != {'projectId'} or request['projectId'] == project['id']:
                    raise JobError(400, 'Choose a different saved board revision.')
                if not project.get('mechanical'):
                    raise JobError(409, 'Attach an enclosure before reviewing a board revision.')
                target_folder, target = self.service.load(request['projectId'])
                next_files = self.files(target_folder, target)
                from ecad_revision import compare_boards
                before = self.extract(stage / 'before', files, board)
                after = self.extract(stage / 'after', next_files, target['boardPath'])
                report = compare_boards(before, after)
                report['sourceFilesChanged'] = sorted(
                    path for path in files.keys() | next_files.keys() if files.get(path) != next_files.get(path))
                report['baseBoardSha256'] = sha256(files[board]).hexdigest()
                report['nextBoardSha256'] = sha256(next_files[target['boardPath']]).hexdigest()
                draft.update(target=target['id'], targetStamp=self.stamp(target))
                summary = 'Apply this board revision to the linked enclosure and rerun clearance checks.'
            else:
                if set(request) != {'footprints', 'outline'}:
                    raise JobError(400, 'Provide footprint placements and an optional replacement outline.')
                for path, data in files.items():
                    stage_file(stage / 'source' / path, data)
                source = stage / 'source' / board
                candidate = stage / 'candidate.kicad_pcb'
                params, output = stage / 'proposal.json', stage / 'result.json'
                write_json(params, request)
                report = self.run(stage, 'ecad_candidate.py', [source, candidate, params, output], output)
                if not candidate.is_file() or not 1 <= candidate.stat().st_size <= MAX_FILE_BYTES:
                    raise JobError(422, 'The generated board exceeds the KiCad intake budget.')
                draft['board'] = candidate.read_bytes()
                if sha256(draft['board']).hexdigest() != report.get('candidateSha256'):
                    raise JobError(422, 'The generated board does not match the review report.')
                report['drc'] = self.drc(stage, source, draft['board'])
                summary = 'Save the reviewed KiCad changes as a new local board candidate.'
            draft.update(report=report, id=token_hex(16))
        # Keep only the latest draft per project, and bound the memory used by board candidates.
        self.drafts.pop(project['id'], None)
        if len(self.drafts) >= 4:
            del self.drafts[next(iter(self.drafts))]
        self.drafts[project['id']] = draft
        return {'proposalId': draft['id'], 'summary': summary, 'report': report}

    def apply(self, folder, project, kind, request):
        proposal = request.get('proposalId')
        if set(request) != {'proposalId'} or not isinstance(proposal, str) or not PROJECT_ID.fullmatch(proposal):
            raise JobError(400, 'Choose a reviewed proposal.')
        draft = self.drafts.get(project['id'])
        if not draft or draft['id'] != proposal or draft['kind'] != kind or draft['base'] != self.stamp(project):
            raise JobError(409, 'The proposal is stale. Preview the changes again.')
        files = self.files(folder, project)
        board = project['boardPath']
        next_source = project['source']
        blobs = {}
        diagnostics = []
        if kind == 'revision':
            target_folder, target = self.service.load(draft['target'])
            if self.stamp(target) != draft['targetStamp']:
                raise JobError(409, 'The candidate project changed. Preview the revision again.')
            files, board, next_source = self.files(target_folder, target), target['boardPath'], target['source']
            blobs = {entry['path']: entry['gitBlob'] for entry in target['files'] if 'gitBlob' in entry}
            diagnostics = target.get('diagnostics', [])
        else:
            files[board] = draft['board']
            blobs = {entry['path']: entry['gitBlob'] for entry in project['files']
                     if entry['path'] != board and 'gitBlob' in entry}
        mechanical = project.get('mechanical') or {}
        tray = mechanical.get('tray')
        enclosure = None if tray else self.service.enclosure_snapshot(folder, project)
        placement = mechanical.get('placement')
        source = dict(next_source) if kind == 'revision' else {'kind': 'reviewed-candidate', 'base': next_source}
        source['parentProjectId'] = project['id']
        if kind == 'revision':
            source['importProjectId'] = draft['target']

        def build(staged, manifest):
            manifest['changeReview'] = {'kind': kind, 'proposalId': proposal, 'report': draft['report']}
            return self.service.rebuild(staged, manifest, manifest['options'], enclosure, placement, tray)

        result = self.service.create(board, files, blobs, source, diagnostics, project['options'], prepare=build)
        del self.drafts[project['id']]
        return result
