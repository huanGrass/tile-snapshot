"""Check Windows packaging without opening a game or starting a real child."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from experiments.public_rollout.screen_planner import planner


class LauncherTests(unittest.TestCase):
    def test_packaged_scorer_uses_bundled_node_and_has_no_console(self):
        with TemporaryDirectory(prefix='test 分数 ') as tmp, \
                patch.object(sys, 'frozen', True, create=True), \
                patch.object(sys, '_MEIPASS', tmp, create=True), \
                patch('subprocess.Popen') as popen, patch.object(sys, 'stderr', None):
            runtime = Path(tmp) / 'runtime' / 'node.exe'
            runtime.parent.mkdir()
            runtime.touch()
            with planner():
                pass
            args, kwargs = popen.call_args
            self.assertEqual(args[0][0], str(runtime))
            self.assertEqual(kwargs['creationflags'], getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)

    def test_incomplete_package_does_not_start_another_node(self):
        with TemporaryDirectory() as tmp, \
                patch.object(sys, 'frozen', True, create=True), \
                patch.object(sys, '_MEIPASS', tmp, create=True), \
                patch('subprocess.Popen') as popen:
            with self.assertRaisesRegex(RuntimeError, '完整解压'):
                with planner():
                    self.fail('Expected a missing runtime')
            popen.assert_not_called()
