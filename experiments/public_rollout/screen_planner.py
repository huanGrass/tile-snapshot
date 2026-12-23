"""Score observed boards and track the tray without accessing the desktop."""
from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent


class PlannerPause(RuntimeError):
    """The current observation cannot safely be used for another pick."""


class ScreenPlanner:
    def __init__(self, process, stateful, assist=False, template=None, *, live_hint=False):
        self.process = process
        self.stateful = stateful
        self.template = template
        self.history = None
        self.assist = assist
        self.item = None
        self.scores = None
        self.score_mode = None
        self.live_hint = live_hint
        self.rules = None
        self.color_faces = None
        self.symbol_ids = {}

    def _send(self, message):
        self.process.stdin.write(json.dumps(message) + '\n')
        self.process.stdin.flush()

    def _read(self):
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError('选牌进程提前退出')
        return json.loads(line)

    def __call__(self, view, *, inventory=None):
        self.scores = None
        self.score_mode = None
        message = view.message()
        if self.stateful:
            message['pitch'] = view.pitch
        if inventory is not None:
            message.update(items=inventory.available, undoFace=inventory.undo_face,
                           pendingShuffle=inventory.pending_shuffle)
        if self.live_hint:
            if self.history is None and getattr(self, 'start_here', False):
                message['startHere'] = True
            if getattr(self, 'batch', False):
                message['batch'] = True
            if getattr(self, 'confirm_pick', None) is not None:
                message['confirmPick'] = self.confirm_pick
                self.confirm_pick = None
            if self.rules:
                message['rules'] = self.rules
            if self.color_faces is not None:
                message['colorFaces'] = self.color_faces
            if self.symbol_ids:
                # Ranking uses standard symbol order. The UI, inventory and
                # returned card index continue to refer to the original image.
                def label(face):
                    return self.symbol_ids.get(face, face)

                message['tray'] = [label(f) for f in view.tray]
                message['cards'] = [dict(c, face=label(c['face'])) for c in message['cards']]
                if message.get('undoFace'):
                    message['undoFace'] = label(message['undoFace'])
            message['spent'] = sorted(inventory.spent) if inventory else []
            message.setdefault('items', dict.fromkeys(('revive', 'move_out', 'shuffle', 'undo'), True))
        self._send(message)
        result = self._read()
        if isinstance(result, dict):
            if 'error' in result:
                raise PlannerPause(result['error'])
            self.scores = result.pop('scores', None)
            self.score_mode = result.pop('scoreMode', None)
            index = result.pop('index')
        else:
            index = result
        if self.stateful:
            self.item = result.pop('item')
            if self.item and (not self.assist or index is not None or
                              self.item not in ('move_out', 'undo', 'shuffle', 'revive')):
                raise ValueError('Unexpected item proposal')
            self.history = result
            if self.live_hint and inventory and result.get('restoredItems'):
                for name in inventory.available:
                    inventory.available[name] = bool(result['restoredItems'].get(name, False))
            if self.live_hint and inventory and result.get('usedItem'):
                inventory.available[result['usedItem']] = False
        if index is None:
            return None
        if type(index) is not int or not 0 <= index < len(view.cards) or view.cards[index].parents:
            raise ValueError('Planner returned an unobserved or covered target')
        return view.cards[index]

@contextmanager
def planner(history_dir=None, *, live_hint=True, hint_entry=None):
    node = 'node'
    if getattr(sys, 'frozen', False):
        runtime = Path(sys._MEIPASS) / 'runtime' / 'node.exe'
        if not runtime.is_file():
            raise RuntimeError('缺少内置评分程序，请完整解压 Windows 版并保留 _internal 文件夹。')
        node = str(runtime)
    command = [node, str(hint_entry or HERE / 'screen_strategy.mjs'), str(history_dir or '-')]
    # A pythonw launcher has no console handles for the child to inherit.
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL if live_hint and sys.stderr is None else None,
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0) if live_hint else 0,
                          encoding='utf8') as process:
        yield ScreenPlanner(process, True, True, live_hint=True)


def expected_tray(tray, face):
    if len(tray) >= 7:
        raise ValueError('Tray is full')
    if tray.count(face) == 2:
        return tuple(f for f in tray if f != face)
    end = tray.index(face) + 1 if face in tray else len(tray)
    return tray[:end] + (face,) + tray[end:]
