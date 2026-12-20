"""Detect a visible lightning icon and its remaining green timer segments."""
from dataclasses import dataclass, field, replace

import cv2
import numpy as np

from experiments.public_rollout.blind_rims import read_rim, read_stack
from experiments.public_rollout.screen_vision import Card, _striped, reserve_position, stack_mask


@dataclass(frozen=True)
class Lightning(Card):
    gold: int = 0
    stack: dict | None = field(default=None, compare=False, kw_only=True)


def has_lightning_counter(image):
    """Spot the gold objective before the first timed tile is uncovered.

    Work in the calibrated portrait frame. A date by itself has white text
    on black too, so require the blue badge, yellow bolt and slash together.
    """
    width, height = image.size
    if width < 500 or height < 650:
        return False
    band = np.asarray(image.crop((round(.12*width), 94, round(.48*width), 326)))
    white = cv2.inRange(band, (166, 166, 166), (255, 255, 255))
    labels, stats = cv2.connectedComponentsWithStats(white)[1:3]
    for i, (x, y, w, h, area) in enumerate(stats[1:], 1):
        if not (15 <= h <= 30 and .19*h < w < .57*h and .065*h*h < area < .25*h*h):
            continue
        # The slash leans right. The two digits of the goal sit to its right.
        rows, cols = np.where(labels[y:y+h,x:x+w] == i)
        a, b = cols[rows < .35*h], cols[rows > .65*h]
        if not len(a) or not len(b) or a.mean()-b.mean() < .1*h:
            continue
        cx = x + w/2
        if cx < 5.1*h or cx+2.4*h >= band.shape[1] or y < 1.25*h or y+1.65*h >= band.shape[0]:
            continue
        def patch(x0, x1, y0, y1):
            return band[round(y+y0*h):round(y+y1*h), round(cx+x0*h):round(cx+x1*h)]
        def fraction(rgb, lo, hi):
            return cv2.countNonZero(cv2.inRange(rgb, lo, hi)) / (rgb.shape[0]*rgb.shape[1])
        text = patch(-1.65, 2.35, -.38, 1.4)
        if fraction(text, (0,0,0), (52,52,52)) < .59:
            continue
        if any(fraction(patch(left,right,0,1), (157,157,157), (255,255,255)) < .115
               for left, right in ((-1.58,-.42),(.51,1.25),(1.32,2.21))):
            continue
        badge = patch(-5.08, -2.55, -1.13, .54)
        center = patch(-4.46, -3.08, -.82, .94)
        if (fraction(badge, (0,122,175), (96,237,255)) > .095 and
                fraction(center, (218,163,0), (255,255,105)) > .047):
            return True
    return False


def _symbols(rgb, pitch):
    # Follow the two tapered tips and the wide middle bar of the bright
    # yellow glyph. Ignore ordinary yellow bells, corn and covered symbols.
    mask = cv2.inRange(rgb, (235, 215, 18), (255, 255, 175))
    for contour in cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        x, y, w, h = cv2.boundingRect(contour)
        if not (.32*pitch <= w <= .49*pitch and .54*pitch <= h <= .73*pitch):
            continue
        # Exclude disconnected yellow background pixels from the shape tests.
        component = np.zeros((h, w), dtype=np.uint8)
        cv2.drawContours(component, [contour], -1, 255, cv2.FILLED, offset=(-x, -y))
        patch = mask[y:y+h, x:x+w] & component
        top, left, mid, right, bottom = [np.flatnonzero(patch[round(t*h)])
                                         for t in (.09, .33, .50, .65, .90)]
        if not (0 < len(top) < .42*w and len(mid) > .73*w and 0 < len(bottom) < .42*w
                and len(left) and len(right) and top.mean() > left.mean()+.11*w
                and right.mean() > bottom.mean()+.11*w and left.mean() < .42*w
                and right.mean() > .56*w):
            continue
        if .25 < cv2.countNonZero(patch)/(w*h) < .5:
            yield round(x+w*.53), round(y+h*.49)


def is_lightning(cell, size):
    h, w = cell.shape[:2]
    return any(abs(x-w/2) < .10*size and abs(y-h/2) < .10*size
               for x, y in _symbols(cell, size))


def tray_symbol(image, box, i):
    left, top, right, bottom = box
    size = (right-left)/7
    cell = image.crop((round(left+i*size), top, round(left+(i+1)*size), bottom))
    return 17 if is_lightning(np.asarray(cell), size) else None


def observe_lightning(image, view):
    pitch = view.pitch
    rgb = np.asarray(image.crop((64, 280, image.width-64, image.height-396)))
    dark = None
    extra = []
    for x, y in _symbols(rgb, pitch):
        X, Y = x+64, y+280
        if any(not c.parents and abs(c.x-X) < .82*pitch and abs(c.y-Y) < .82*pitch
               for c in view.cards):
            continue
        # Sample both sides, clear of the icon. A full bar lasts four moves.
        r, d = round(.42*pitch), round(.32*pitch)
        if min(x,y,rgb.shape[1]-x,rgb.shape[0]-y) < r:
            continue
        sides = np.concatenate((rgb[y-r:y+r, x-r:x-d], rgb[y-r:y+r, x+d:x+r]), axis=1)
        green = cv2.inRange(sides, (36, 212, 0), (115, 255, 25))
        fraction = (np.count_nonzero(green,axis=1) > green.shape[1]*.6).mean()
        timer = min(4, round(fraction*4))
        base = cv2.inRange(sides, (228, 241, 173), (255, 255, 223))
        biscuit = cv2.inRange(sides, (235, 177, 60), (255, 232, 130))
        # The darker green base does not add time to a lightning tile.
        dark_green = cv2.inRange(sides, (36, 190, 0), (115, 211, 25))
        if not timer and cv2.countNonZero(base | biscuit | dark_green) < base.size*.63:
            continue
        reserve = reserve_position(image, X, Y)
        # Timed tiles are detected after ordinary tops. They still move by
        # one eighth of a tile on a stack, including vertical stacks.
        blind = False
        if not reserve:
            if dark is None:
                dark = stack_mask(rgb, image.info.get('small_snapshot') is True)
            blind = _striped(dark, x, y, pitch) or read_rim(rgb, x, y, pitch) is not None
        stack = read_stack(rgb, x, y, pitch) if blind else None
        extra.append(Lightning(X,Y,17,reserve=reserve,blind=blind,gold=0 if reserve else timer,stack=stack))
    if not extra:
        return view
    # New tops precede every covered observation. Keep all parent indices
    # valid and never treat a card under a timer as immediately available.
    n = next((i for i,c in enumerate(view.cards) if c.parents),len(view.cards))
    cards = [*view.cards[:n], *extra]
    for c in view.cards[n:]:
        blockers = [p if p<n else p+len(extra) for p in c.parents]
        blockers.extend(n+i for i,t in enumerate(extra) if not t.reserve
                        and abs(t.x-c.x)<.88*pitch and abs(t.y-c.y)<.88*pitch)
        cards.append(replace(c,parents=tuple(blockers)))
    return replace(view,cards=tuple(cards))
