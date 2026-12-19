"""Turn one user-observed board into recommendations. No UI or window access."""
from __future__ import annotations

from dataclasses import dataclass
from experiments.public_rollout.screen_items import ITEMS
from experiments.public_rollout.screen_marks import manual_advice, tray_warning
from experiments.public_rollout.screen_planner import PlannerPause
from experiments.public_rollout.screen_vision import Card, Observation
from kezhi.platform.window_reader import WindowInfo


@dataclass(frozen=True)
class Hint:
    text: str
    window: WindowInfo | None = None
    view: Observation | None = None
    scores: tuple = ()
    target: Card | None = None
    notice: str = ''
    used: frozenset | None = None
    memory: str = ''
    matched: bool = False
    new_opening: bool = False
    progress: str = ''
    item: str | None = None
    memory_state: str = ''


def learning_status(history):
    steps = history.get('verifiedSteps', history.get('steps', 0))
    progress = f'{steps} 步'
    if history.get('issue'):
        return progress, '学习暂停', history['issue']
    if history.get('outOfSync'):
        return f'已确认 {steps} 步', '学习暂停', '未能确认上一步，已保留原有记录'
    if not history.get('learning'):
        return f'接入后 {steps} 步', '未匹配', '中途接入，下一局从空槽开局开始学习'
    if history.get('paid'):
        return progress, '已保留领奖前地图', '只沿用能核对的遮挡关系，领奖后的变化不写入跨局地图。'
    known = history['known']
    if history.get('complete'):
        return progress, '完整地图', f'已记全图 {known} 个牌位和遮挡关系'
    state = '已匹配同图' if history.get('matched') else '正在学习'
    covered = history.get('covered', 0)
    note = f'已记 {known} 个牌位，含 {covered} 张暗牌'
    visible = [row for row in history.get('stacks', ()) if row['visible']]
    if visible and len({row['direction'] for row in visible}) == len(visible):
        counts = '  '.join(('左' if row['direction'] < 0 else '右') + str(row['remaining'])
                           for row in sorted(visible, key=lambda r: r['direction']))
        mode = '已计分' if history.get('depthActive') else '仅记录'
        note += f'\n盲堆估计  {counts}  ·  {mode}'
    return progress, state, note


class OpeningWatch:
    """Keep evidence across focus changes. An empty tray alone is inconclusive."""

    def __init__(self):
        self.waiting = False
        self.ended = self.fresh = False
        self.last = self.level = None
        self.buttons = (None, None, None)

    def observe(self, view, buttons, level):
        old = self.last
        ready = [c for c in view.cards if not c.parents and not c.reserve]
        candidate = (not view.tray and len(ready) >= 2 and not any(c.reserve for c in view.cards)
                     and False not in buttons)
        fresh = False
        advancing = self.level == 'first' and level == 'second'
        if candidate and (not advancing or self.ended):
            if self.ended or (self.level == 'second' and level == 'first'):
                fresh = True
            elif old is None:
                fresh = self.waiting and all(buttons)
            else:
                prior = [c for c in old.cards if not c.parents and not c.reserve]
                margin = (view.pitch or 90) * .13
                same = sum(any(c.face == n.face and abs(c.x-n.x) < margin and abs(c.y-n.y) < margin
                               for n in ready) for c in prior)
                unchanged = len(ready) == len(prior) == same
                # A player can press the button after the new deal was seen.
                # Keep that evidence only while the opening stays on screen.
                if unchanged:
                    fresh = self.fresh and not old.tray
                elif all(buttons):
                    # A normal pick, including a triple, leaves the other
                    # exposed tops in place. An undo may re-cover neighbors.
                    smaller = min(len(ready), len(prior))
                    redealt = len(ready) > len(prior) + 3 or (
                        smaller - same >= 2 and same * 2 < smaller)
                    # A recoloring after a triple can replace several
                    # symbols at once without starting a new game.
                    clear = (len(old.tray) == 2 and old.tray[0] == old.tray[1] and
                             any(c.face == old.tray[0] for c in prior) and
                             sum(any(abs(c.x-n.x) < margin and abs(c.y-n.y) < margin for n in ready)
                                 for c in prior) >= len(prior)-1)
                    fresh = False in self.buttons or (redealt and not clear)
        self.fresh = fresh
        self.ended = False
        self.last, self.buttons = view, buttons
        self.level = level or self.level
        return self.waiting and fresh


def advise(choose, inventory, window, view):
    target = choose(view, inventory=inventory)
    item = choose.item
    history = choose.history or {}
    matched = history.get('matched', False)
    progress, state, memory = learning_status(history)
    inventory.suggested = item
    scores = tuple(choose.scores)
    notice = ''
    if item:
        notice = f'建议使用「{ITEMS[item]}」'
        message = notice
    elif target:
        value = scores[view.cards.index(target)]
        count = sum(not card.parents for card in view.cards)
        message = f'可选 {count} 张    ·    推荐牌 {value:.2f} 分'
        if len(view.tray) == 6 and view.tray.count(target.face) != 2:
            if not inventory.available['revive']:
                raise PlannerPause('复活已用')
            notice = '第七张将满槽 · 取牌后需复活'
            message += '\n复活路线，请先确认游戏可提供复活。'
        elif history.get('checked') and history.get('risk'):
            notice = history['risk']
        elif choose.score_mode == 'revive':
            notice = '当前路线预计需要复活'
        elif not history.get('checked') and not history.get('complete') and len(view.tray) == 5 and not inventory.available['revive']:
            # Keep the conservative manual guard when no recovery remains.
            if not any(inventory.available.values()):
                target, scores = manual_advice(view, scores, target)
                if target:
                    message = f'可选 {count} 张    ·    推荐牌 {scores[view.cards.index(target)]:.2f} 分'
                else:
                    notice = message = tray_warning(view)
    else:
        notice = message = history.get('risk') or tray_warning(view) or '暂未找到可推荐的操作'
    return Hint(message, window, view, scores, target, notice, inventory.used, memory, matched,
                progress=progress, item=item, memory_state=state)
