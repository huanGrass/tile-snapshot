"""Observe completed item effects in stable game frames, independently of recommendations."""
from collections import Counter

import numpy as np

from experiments.public_rollout.screen_planner import expected_tray


ITEMS = {'revive': '复活', 'move_out': '移出', 'undo': '撤回', 'shuffle': '洗牌'}
BUTTONS = ('move_out', 'undo', 'shuffle')


def item_buttons(image):
    """Blue stays bright after claiming an item. Its used state is half as bright."""
    states = []
    for fraction in (.21, .50, .79):
        x = round(image.width * fraction)
        patch = image.crop((x - 66, image.height - 130, x + 66, image.height - 45))
        r, g, b = np.asarray(patch).transpose(2, 0, 1)
        bright = ((r < 70) & (g > 130) & (g < 195) & (b > 218)).mean()
        dim = ((r < 45) & (g > 60) & (g < 103) & (b > 101) & (b < 154)).mean()
        states.append(True if bright > .25 else False if dim > .25 else None)
    return tuple(states)


def _reserve(view):
    return sorted(c.face for c in view.cards if c.reserve and not c.parents)


def _tops(view):
    return [c for c in view.cards if not c.parents]


def _transferred(before, after, move_spent):
    # A normal triple can also turn six into four. Demand the three new reserve
    # tops, including their faces, not just the change in tray length.
    old, new = before.tray, after.tray
    moved = _reserve(after)
    if len(moved) != 3:
        return None
    if len(old) >= 3 and old[3:] == new and sorted(old[:3]) == moved:
        return 'revive' if len(old) == 7 else 'move_out'
    if move_spent or moved == _reserve(before):
        return None
    # A last ordinary pick can also be missed before the player moves out.
    if 2 <= len(old) <= 5 and len(new) == len(old) - 2:
        for card in _tops(before):
            hand = expected_tray(old, card.face)
            if len(hand) == len(old) + 1 and hand[3:] == new and sorted(hand[:3]) == moved:
                return 'move_out'
    # Two fast picks can skip the stable six-slot observation. Match the
    # actual seven tiles and their insertion order, even across an ad.
    if len(old) in (5, 6) and len(new) == 4:
        missing = list((Counter(new) + Counter(moved) - Counter(old)).elements())
        if len(missing) != 7 - len(old):
            return None
        for order in (missing, missing[::-1]):
            if not any(c.face == order[0] for c in _tops(before)):
                continue
            full = old
            for face in order:
                full = expected_tray(full, face)
            if len(full) == 7 and full[3:] == new and sorted(full[:3]) == moved:
                return 'revive'
    return None


def _shuffled(before, after):
    if before.tray != after.tray or _reserve(before) != _reserve(after):
        return False
    old = [c for c in _tops(before) if not c.reserve]
    new = [c for c in _tops(after) if not c.reserve]
    if len(old) != len(new) or len(old) < 3:
        return False
    changed = 0
    for c in old:
        other = next((n for n in new if abs(n.x-c.x) < 12 and abs(n.y-c.y) < 12), None)
        if other is None:
            return False
        # Several framed symbols can finish rotating after the tray settles.
        # Only other positions are evidence of a shuffle with unreadable buttons.
        changed += c.face != other.face and not (c.marked and other.marked)
    return changed >= 3 and changed * 2 >= len(old)


class ItemTracker:
    """One budget per panel. A recommendation never commits an action."""

    def __init__(self):
        self.available = dict.fromkeys(ITEMS, True)
        self.reset_observations()

    def reset_observations(self):
        self.previous = self.before_pick = None
        self.undo_face = None
        self.buttons = (None,) * len(BUTTONS)
        self.pending_shuffle = False
        self.suggested = None
        self.spent = set()

    @property
    def used(self):
        return frozenset(k for k, available in self.available.items() if not available)

    def observe(self, view, buttons):
        before = self.previous
        self.previous = view
        # The very first observation is a baseline, even when starting mid-game.
        spent = {name for name, old, new in zip(BUTTONS, self.buttons, buttons)
                 if old is True and new is False}
        self.spent = spent
        self.buttons = tuple(old if new is None else new for old, new in zip(self.buttons, buttons))
        if before is None:
            return
        if view == before and not spent:
            return

        transfer = _transferred(before, view, 'move_out' in spent)
        if transfer:
            spent.add(transfer)
        if not spent and self.undo_face and self.before_pick and view.tray == self.before_pick.tray:
            # Returning to the pre-pick tray and restoring that tile is an undo.
            original = _tops(self.before_pick)
            visible = _tops(view)
            if len(visible) == len(original) and all(
                    any(n.face == c.face and abs(n.x-c.x) < 12 and abs(n.y-c.y) < 12
                        for n in visible) for c in original):
                spent.add('undo')
        if not spent and buttons[2] is None and _shuffled(before, view):
            spent.add('shuffle')

        if spent or view.tray != before.tray:
            self.pending_shuffle = ('undo' in spent and self.suggested == 'undo'
                                    and self.available['shuffle'])
            self.undo_face = self.before_pick = None
            if not spent and len(view.tray) == len(before.tray) + 1 and len(view.tray) < 7:
                added = list((Counter(view.tray) - Counter(before.tray)).elements())
                if (len(added) == 1 and expected_tray(before.tray, added[0]) == view.tray
                        and any(c.face == added[0] for c in _tops(before))):
                    self.undo_face = added[0]
                    self.before_pick = before
        for name in spent:
            self.available[name] = False
        self.suggested = None
