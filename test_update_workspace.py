from pathlib import Path
import subprocess
import tempfile
import unittest

from update_workspace import REPO, stable_commit, upgrade


class Updates(unittest.TestCase):
    def test_invalid_release(self):
        for item in [{'tag_name':'v0.2.15','draft':True}, {'tag_name':'v1.2.3-rc'}, {'tag_name':'../main'}]:
            with self.assertRaises(ValueError):
                stable_commit(lambda path: item)

    def test_local_fast_forward_and_refusals(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            def git(*args):
                return subprocess.check_output(['git', *args],cwd=root,stderr=subprocess.STDOUT).decode().strip()
            git('init','-b','main')
            git('config','user.name','Fixture')
            git('config','user.email','test@example.invalid')
            git('config','commit.gpgsign','false')
            git('remote','add','origin',REPO+'.git')
            def commit(value):
                (root/'example.txt').write_text(value)
                git('add','example.txt')
                git('commit','-m',value)
                return git('rev-parse','HEAD')
            first=commit('initial')
            git('switch','-c','fixture')
            second=commit('next')
            git('switch','main')
            # Keep all traffic in the temporary repository.
            from unittest.mock import patch
            run = subprocess.run
            def local(args,**kwargs):
                if args[1]=='fetch':
                    args = ['.' if x=='origin' else x for x in args]
                return run(args,**kwargs)
            with patch('update_workspace.subprocess.run',local):
                latest=lambda: ('v1.2.3',second)
                (root/'example.txt').write_text('unsaved')
                self.assertIn('clean main',upgrade(root,latest))
                self.assertEqual((root/'example.txt').read_text(),'unsaved')
                (root/'example.txt').write_text('initial')
                self.assertIn('Installed',upgrade(root,latest))
                self.assertEqual((root/'example.txt').read_text(),'next')
                self.assertIn('already installed',upgrade(root,latest))
                self.assertIn('ahead',upgrade(root,lambda: ('v1.2.2',first)))
                self.assertEqual(git('rev-parse','HEAD'),second)
