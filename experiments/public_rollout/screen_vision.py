"""Find card faces directly in a client screenshot. No per-level grid or deal."""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from tray_check import SUPPORTED_CLIENT_SIZES, TrayReader
from experiments.public_rollout.blind_rims import read_rim, read_stack
from experiments.public_rollout.screen_markers import marked_face, marked_tiles


SIDE = 16


@dataclass(frozen=True)
class Card:
    x: int
    y: int
    face: int
    parents: tuple[int, ...] = ()
    reserve: bool = False
    blind: bool = False
    marked: bool = field(default=False, kw_only=True)


@dataclass(frozen=True)
class StackCard(Card):
    # A measurement refines the ranking, never the identity of a tile.
    rim: dict | None = field(compare=False, kw_only=True)
    stack: dict | None = field(default=None, compare=False, kw_only=True)


@dataclass(frozen=True)
class Observation:
    cards: tuple[Card, ...]
    tray: tuple[int, ...]
    pitch: int | None = field(default=None, compare=False)

    def message(self):
        return dict(tray=self.tray, cards=[vars(c) for c in self.cards])


def _base_mask(roi, soft=False):
    # A resampled edge blends into the neighbouring outline on small windows.
    # Only loosen the geometry masks. Face matching thresholds stay unchanged.
    if soft:
        return cv2.inRange(roi, (227, 237, 187), (255, 255, 223))
    return cv2.inRange(roi, (239, 249, 199), (251, 255, 211))


def _pitch(roi, width, soft=False):
    # Pixel sizes of the UI, independent of the number, levels and positions
    # of the cards. A base just inside the outline is about 92% of a card.
    default = 81 if width == 900 else 90
    bases = _base_mask(roi, soft)
    contours, _ = cv2.findContours(bases, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    widths = [w for _, _, w, h in map(cv2.boundingRect, contours)
              if 61 <= w <= 100 and .8*w < h < 1.1*w]
    if len(widths) < 3:
        return default
    size = round(float(np.median(widths)) / .923)
    return default if abs(size - default) <= 2 else size


def _bright(img, icons):
    # Downsampling permits an exhaustive search even for off-grid blind stacks.
    # Prefilter by the four tile corners, then compare the entire central icon.
    bright = (cv2.inRange(img, (195, 207, 146), (255, 255, 230)) |
              cv2.inRange(img, (210, 156, 40), (255, 242, 147))) // 255
    density = cv2.boxFilter(bright, -1, (3, 3), normalize=False)
    h, w = density.shape
    corners = [density[y:y+h-15, x:x+w-15] for y in (2, 13) for x in (2, 13)]
    mask = sum((c >= 4).astype(np.uint8) for c in corners) >= 3
    y, x = np.where(mask)
    if not len(y) or len(y) > 9000:
        return []
    windows = np.lib.stride_tricks.sliding_window_view(img, (14, 14), axis=(0, 1))
    samples = windows[y+1, x+1].transpose(0, 2, 3, 1).reshape(len(y), -1)
    samples = samples.astype(np.float32) * np.float32(.6)
    refs = icons[:, 1:-1, 1:-1].reshape(len(icons), -1)
    dist, index = cv2.batchDistance(samples, refs, cv2.CV_32F, normType=cv2.NORM_L2, K=2)
    dist /= samples.shape[1] ** .5
    matches = np.where((dist[:, 0] < 27) & (dist[:, 1] - dist[:, 0] > 6))[0]
    found = []
    for i in matches[np.argsort(dist[matches, 0])]:
        left, top = int(x[i]), int(y[i])
        if not any(abs(left-u) < 14 and abs(top-v) < 14 for u, v, _ in found):
            found.append((left, top, int(index[i, 0]) + 1))
    return sorted(found, key=lambda t: (t[1], t[0]))


def reserve_position(image, x, y):
    """Recognize centered and quarter-tile left-shifted reserve rows."""
    dx, dy = x - image.width / 2, y - (image.height - 453)
    if abs(dx) < 111 and abs(dy) < 14:
        return True
    # A second transfer raises the tops. Limit the extra area to the
    # three column centers in each layout, away from ordinary board tiles.
    return -33 <= dy < 14 and any(
        abs(dx-center) <= 12 for center in (-122, -98, -24, 0, 74, 98))


def _reserve_tops(image, icons):
    """Check the three reserve columns at their own scale, independent of the board."""
    mid, row = image.width // 2, image.height - 453
    left, top = mid - 189, row - 81
    roi = np.asarray(image.crop((left, top, mid + 165, row + 56)))
    # The exposed light tile base is about 92% of the local pitch. Require
    # a visible base and a matching icon. Never infer a card from an old view.
    bases = _base_mask(roi, image.info.get('small_snapshot') is True)
    contours, _ = cv2.findContours(bases, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    centers = []
    for x, y, w, h in map(cv2.boundingRect, contours):
        if (70 <= w <= 101 and abs(w-h) <= 6 and
                reserve_position(image, left+x+w/2, top+y+h/2)):
            centers.append((x+w/2, y+h/2, w))
    if not centers:
        return []
    scale = SIDE / round(float(np.median([w for _, _, w in centers])) / .923)
    small = cv2.resize(roi, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    found = []
    for x, y, face in _bright(small, icons):
        cx, cy = (x+8)/scale, (y+8)/scale
        if not reserve_position(image, left+cx, top+cy):
            continue
        if any(abs(cx-a) <= 8 and abs(cy-b) <= 8 for a, b, _ in centers):
            found.append(Card(round(left+cx), round(top+cy), face, reserve=True))
    return found


def stack_mask(roi, soft):
    return (cv2.inRange(roi, (132, 138, 108), (162, 168, 138)) if soft else
            cv2.inRange(roi, (143, 149, 119), (151, 157, 127)))


def _striped(dark, x, y, pitch):
    """Two repeated dark edges beside a face are evidence of a blind stack."""
    a, b, half = int(.44*pitch), int(.87*pitch), int(.29*pitch)
    bands = (dark[y-half:y+half, x+a:x+b], dark[y-half:y+half, max(0,x-b):x-a],
             dark[y+a:y+b, x-half:x+half].T, dark[max(0,y-b):y-a, x-half:x+half].T)
    for band in bands:
        solid = band.sum(axis=0) >= 255 * 1.8 * half
        edges = np.flatnonzero(np.diff(solid, prepend=False, append=False))
        starts = edges[::2][(edges[1::2] - edges[::2]) >= 4]
        if len(starts) >= 2 and np.any(abs(np.diff(starts) - pitch/8) < 2):
            return True
    return False


def _partial(img, icons, tops):
    """Use only dark pixels actually exposed beside a detected top card.

    A half-card displacement merely proposes an image crop. Never emit a
    completely covered location or put an inferred face in the click list.
    """
    h, w = img.shape[:2]
    exposed = np.ones((h, w), dtype=bool)
    candidates = set()
    for x, y, _ in tops:
        exposed[y:y+18, x:x+16] = False
        for dx in (-8, 0, 8):
            for dy in (-8, 0, 8):
                u, v = x + dx, y + dy
                if (dx or dy) and 1 <= u <= w-17 and 1 <= v <= h-17:
                    candidates.add((u, v))
    if not candidates:
        return []
    points = sorted(candidates)
    x, y = np.asarray(points).T
    rows = y[:, None, None] + np.arange(2, 14)[None, :, None]
    cols = x[:, None, None] + np.arange(2, 14)[None, None, :]
    mask = exposed[rows, cols].reshape(len(x), -1)
    samples = img[rows, cols].reshape(len(x), -1, 3).astype(np.float32)
    weights = mask.astype(np.float32)
    count = weights.sum(axis=1)
    area = np.maximum(count, 1)[:, None]
    # Compute each distance over exposed pixels only. Expand the squared
    # difference so all 16 templates can be scored with two small products.
    pixels = samples * weights[:, :, None]
    square = (pixels * pixels).sum(axis=1)
    variance = square / area - (pixels.sum(axis=1) / area) ** 2
    refs = icons[:, 2:14, 2:14].reshape(len(icons), -1, 3)
    ref_energy = (refs * refs).sum(axis=2)
    cross = cv2.gemm(pixels.reshape(len(x), -1), refs.reshape(len(icons), -1),
                     -2, None, 0, flags=cv2.GEMM_2_T)
    energy = cv2.gemm(weights, ref_energy, 1, cross, 1, flags=cv2.GEMM_2_T)
    dist = np.sqrt(np.maximum(energy + square.sum(axis=1, keepdims=True), 0) / (3 * area))
    bright = np.count_nonzero((pixels > 170).any(axis=2), axis=1)
    plausible = (count >= 24) & (bright <= .08 * count) & (variance.max(axis=1) >= 144)
    matches = []
    for i in np.flatnonzero(plausible):
        first, second = np.argsort(dist[i])[:2]
        if dist[i, first] >= 21 or dist[i, second] - dist[i, first] <= 7:
            continue
        left, top = points[i]
        blockers = tuple(j for j, (u, v, _) in enumerate(tops)
                         if abs(left-u) < 14 and abs(top-v) < 14)
        if blockers:
            matches.append((float(dist[i, first]), left, top, int(first)+1, blockers))
    accepted = []
    for _, x, y, face, parents in sorted(matches):
        # Conflicting corners do not establish an order between two lower cards.
        if not any(abs(x-u) < 14 and abs(y-v) < 14 for u, v, *_ in accepted):
            accepted.append((x, y, face, parents))
    return accepted


def _quadrants(roi, references, tops, pitch, *, verified=False):
    """Read exposed quadrants independently of the other three corners.

    Bright centers establish the half-tile alignment. Each dark patch must
    independently identify both the symbol and which corner it is. An
    overlap is directed only by a visible patch in the shared area.
    """
    if not tops:
        return []
    scale = 32 / pitch
    image = cv2.resize(roi, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    h, w = image.shape[:2]

    def phase(axis):
        values = np.asarray([2*p[axis] for p in tops])
        # Circular mean, so a one-pixel shift across a cell boundary is small.
        return round(np.angle(np.exp((2j*np.pi/16)*values).sum()) * (16/(2*np.pi))) % 16

    ox, oy = phase(0), phase(1)
    yy, xx = np.mgrid[oy:h-16:16, ox:w-16:16]
    x, y = xx.ravel(), yy.ravel()
    free = (x > 0) & (y > 0)
    owners = {}
    for i, (u, v, _) in enumerate(tops):
        free &= (abs(x+8-(2*u+16)) >= 16) | (abs(y+8-(2*v+16)) >= 16)
        a, b = round((2*u-ox)/16), round((2*v-oy)/16)
        for dx in (0, 1):
            for dy in (0, 1):
                owners[a+dx, b+dy] = i
    x, y = x[free], y[free]
    center = image[y[:, None, None]+np.arange(3, 13)[None, :, None],
                   x[:, None, None]+np.arange(3, 13)[None, None, :]]
    dark = center.max(axis=(1, 2, 3)) < 181
    textured = center[dark].std(axis=(1, 2)).max(axis=1) > 9
    x, y = x[dark], y[dark]
    if not len(x):
        return []
    # A small registration correction is local to this crop. Do not examine
    # the hidden part of a candidate to fill in any missing pixels.
    shifts = np.arange(-1, 2)
    ys = y[:, None, None]+shifts[None, :, None]+np.arange(2, 14)
    xs = x[:, None, None]+shifts[None, :, None]+np.arange(2, 14)
    patches = image[ys[:, :, None, :, None], xs[:, None, :, None, :]]
    samples = patches.reshape(len(x)*9, -1).astype(np.float32)
    diff = cv2.gemm(samples, references, -2, None, 0, flags=cv2.GEMM_2_T)
    diff += (samples*samples).sum(axis=1, keepdims=True)
    diff += (references*references).sum(axis=1)
    scores = np.sqrt(np.maximum(diff.reshape(len(x), 9, -1).min(axis=1), 0) / samples.shape[1])
    hits, extra = {}, {}
    for i, row in enumerate(scores):
        best, other = np.argsort(row)[:2]
        gap = row[other] - row[best]
        if not textured[i]:
            # Two fork corners have strokes only along the outer ring of the
            # 12x12 patch. Require a better fit than a flat patch of the
            # template's mean color, so a blank strip never supplies a face.
            ref = references[best].reshape(12, 12, 3)
            if gap < 4 or row[best] >= .7 * np.sqrt(ref.var(axis=(0, 1)).mean()):
                continue
        strong = row[best] <= 19 and gap >= 4
        if not strong and (not verified or row[best] > 31 or gap < 2.5):
            continue
        q, f = divmod(int(best), 16)
        cell = (int((x[i]-ox)//16), int((y[i]-oy)//16))
        a, b = cell[0]-q%2, cell[1]-q//2
        if not (0 <= ox+16*a <= w-32 and 0 <= oy+16*b <= h-32):
            continue
        # The clear recording also required agreement on the unshadowed
        # interior or a second visible quadrant for weaker edge matches.
        strong |= row[best] <= 23 and gap >= 10
        if not strong and row[best] < 26:
            core = samples[i*9:i*9+9].reshape(9, 12, 12, 3)[:, 1:-1, 1:-1]
            refs = references.reshape(64, 12, 12, 3)[:, 1:-1, 1:-1]
            inner = np.sqrt(((core[:, None]-refs[None])**2).mean(axis=(2, 3, 4))).min(axis=0)
            u, v = np.argsort(inner)[:2]
            strong = u == best and inner[u] < 17 and inner[v] - inner[u] > 7
        (hits if strong else extra).setdefault((a, b, f+1), []).append((float(row[best]), cell))
    for key, parts in extra.items():
        if key in hits or len(parts) >= 2:
            hits.setdefault(key, []).extend(parts)
    # A covered icon must be connected to a known top by observed blockers.
    symbols = {}
    for (a, b, f), patches in sorted(hits.items(), key=lambda e: (-len(e[1]), min(e[1]))):
        if (a, b) in symbols:
            continue
        symbols[a, b] = f
        for _, cell in patches:
            owners[cell] = (a, b)
    edges = {}
    for pos in symbols:
        a, b = pos
        ps = {owners.get((a+dx, b+dy)) for dx in (0, 1) for dy in (0, 1)}
        edges[pos] = ps - {None, pos}
    known, result = {}, []
    for _ in range(len(symbols) if verified else 4):
        layer = [p for p, ps in edges.items() if p not in known and ps and
                 all(isinstance(parent, int) or parent in known for parent in ps)]
        if not layer:
            break
        for pos in sorted(layer, key=lambda p: (p[1], p[0])):
            parents = tuple(sorted(known.get(q, q) for q in edges[pos]))
            a, b = pos
            known[pos] = len(tops)+len(result)
            result.append(((ox+16*a)/2, (oy+16*b)/2, symbols[pos], parents))
    return result


def _measure(roi, default, soft=False):
    """Calibrate the half-tile grid from widely separated face centers."""
    base = _base_mask(roi, soft)
    contours = cv2.findContours(base, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    boxes = list(map(cv2.boundingRect, contours))
    centers = [y+h/2 for _, y, w, h in boxes if default*.84 <= w <= default*1.04 and abs(w-h) < 5]
    spans = []
    for i, a in enumerate(centers):
        for b in centers[:i]:
            distance = 2*abs(a-b)
            steps = round(distance/default)
            if steps >= 3 and abs(distance/steps-default) <= 3.5:
                spans.append(distance/steps)
    return (round(float(np.median(spans))) if len(spans) >= 3 else default), boxes


def _center_match(roi, center, pitch, library):
    """Read a tile interior independently of the downsampled grid search."""
    x, y = center
    tile = cv2.getRectSubPix(roi, (pitch, pitch), (x-64, y-280))
    thumb = cv2.resize(tile, (32, 32), interpolation=cv2.INTER_AREA)
    sample = np.rint(thumb * .6).astype(np.uint8)
    # A neighbouring tile's shadow can shorten the rim and shift its center.
    # Slide the interior across the crop, keeping a margin to the runner-up.
    matches = [cv2.minMaxLoc(cv2.matchTemplate(sample, ref[4:-4, 4:-4], cv2.TM_SQDIFF))
               for ref in library]
    scores = [m[0] for m in matches]
    errors = np.sqrt(np.maximum(scores, 0) / (24*24*3))
    first, second = np.argsort(errors)[:2]
    offset = matches[first][2]
    return int(first)+1, errors[first], errors[second]-errors[first], offset


def _confirm_center(roi, center, pitch, library, face):
    found, error, margin, _ = _center_match(roi, center, pitch, library)
    return found == face and error < 23 and margin > 6


def _read_intact_rim(roi, box, pitch, library, soft):
    # A shadow from the row above can trim the top edge. All three coarse
    # searches use the same corner filter, so all three can miss this tile.
    # Require direct evidence from all four corners and the original icon.
    x, y, w, h = box
    patch = _base_mask(roi[y:y+h, x:x+w], soft)
    d = max(5, round(pitch*.085))
    corners = (patch[:d, :d], patch[:d, -d:], patch[-d:, :d], patch[-d:, -d:])
    if any(cv2.countNonZero(q) < .54*q.size for q in corners):
        return None
    mid = x+w/2+64, y+h/2+280
    reads = []
    for size in (pitch, pitch-2, pitch+2):
        face, error, margin, (dx, dy) = _center_match(roi, mid, size, library)
        if error >= 22 or margin <= 9 or max(abs(dx-4), abs(dy-4)) > 3:
            continue
        reads.append((face, mid[0]+(dx-4)*size/32, mid[1]+(dy-4)*size/32))
    if len(reads) < 2 or len({f for f, _, _ in reads}) != 1:
        return None
    _, xs, ys = zip(*reads)
    if max(max(xs)-min(xs), max(ys)-min(ys)) > pitch*.06:
        return None
    return Card(round(float(np.median(xs))), round(float(np.median(ys))), reads[0][0])


def _missing_tops(roi, icons, boxes, cards, pitch, library, soft=False):
    # Recheck only isolated bright rims missed on the first pass. Require
    # agreement across scales or a separate check of the original crop.
    gaps = []
    for x, y, w, h in boxes:
        if not (.82*pitch <= w <= 1.06*pitch and .8*pitch <= h <= 1.06*pitch and abs(w-h) < 11):
            continue
        u, v = x+w/2+64, y+h/2+280
        if v <= roi.shape[0]+280-90 and not any(
                not c.parents and abs(c.x-u) < 28 and abs(c.y-v) < 28 for c in cards):
            gaps.append(((u, v), (x, y, w, h)))
    if not gaps:
        return
    votes = [[] for _ in gaps]
    for size in (pitch-2, pitch, pitch+2):
        scale = SIDE/size
        small = cv2.resize(roi, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        for x, y, face in _bright(small, icons):
            u, v = round((x+8)/scale+64), round((y+8)/scale+280)
            for j, ((a, b), _) in enumerate(gaps):
                if abs(a-u) < 10 and abs(b-v) < 10:
                    votes[j].append(Card(u, v, face))
    for (gap, box), choices in zip(gaps, votes):
        if not choices:
            recovered = _read_intact_rim(roi, box, pitch, library, soft)
            if recovered and all(max(abs(c.x-recovered.x), abs(c.y-recovered.y)) > .78*pitch
                                 for c in cards if not c.parents):
                cards.append(recovered)
            continue
        if len({c.face for c in choices}) != 1:
            continue
        if len(choices) >= 2 or _confirm_center(roi, gap, pitch, library, choices[0].face):
            cards.append(choices[0])


class ScreenVision:
    client_sizes = SUPPORTED_CLIENT_SIZES

    def __init__(self, *, layered=False, verified=False, refs):
        self.layered = layered
        self.verified = verified
        biscuit = refs.copy()
        biscuit[np.max(np.abs(refs.astype(int) - (147, 153, 123)), axis=3) < 7] = (152, 125, 55)
        self.themes = []
        self.libraries = (refs, biscuit)
        self.problem_slot = None
        for library in self.libraries:
            reader = TrayReader(range(1, 17), library)
            icons = np.stack([cv2.resize(ref, (SIDE, SIDE), interpolation=cv2.INTER_AREA)
                              for ref in library]).astype(np.float32)
            quadrants = np.concatenate([library[:, y:y+12, x:x+12]
                                        for y in (2, 18) for x in (2, 18)])
            self.themes.append((reader, icons, quadrants.reshape(64, -1).astype(np.float32)))

    def _theme_index(self, image):
        if image.size not in self.client_sizes:
            raise ValueError(f'Unsupported client size {image.size}')
        # Sample the rim, not an occupied slot.
        r, g, b = image.getpixel((image.width // 2, image.height - 377))
        return int(r > 175 and g > 105 and r - b > 45)

    def _theme(self, image):
        return self.themes[self._theme_index(image)]

    def read(self, image):
        return self._theme(image)[0].read(image)

    def observe(self, image):
        self.problem_marker = False
        theme = self._theme_index(image)
        reader, icons, quadrants = self.themes[theme]
        tray = reader.read(image)
        self.problem_slot = reader.problem_slot
        if tray is None:
            return None
        rgb = np.asarray(image)
        roi = rgb[280:-396, 64:-64]
        soft = image.info.get('small_snapshot') is True
        pitch = _pitch(roi, image.width, soft)
        scale = SIDE / pitch
        dark = stack_mask(roi, soft)
        img = cv2.resize(roi, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        tops = _bright(img, icons)
        cards = []
        for x, y, face in tops:
            px, py = round((x + 8)/scale + 64), round((y + 8)/scale + 280)
            reserve = reserve_position(image, px, py)
            blind = not reserve and _striped(dark, px - 64, py - 280, pitch)
            cards.append(Card(px, py, face, reserve=reserve, blind=blind))
        for card in _reserve_tops(image, icons):
            # The board scale can shift a centre several pixels. Prefer the
            # independent rim + icon measurement and keep existing indices.
            for i, other in enumerate(cards):
                if abs(other.x-card.x) < 40 and abs(other.y-card.y) < 40:
                    cards[i] = card
                    break
            else:
                cards.append(card)
        if self.layered:
            if self.verified:
                pitch, boxes = _measure(roi, pitch, soft)
                scale = SIDE/pitch
                _missing_tops(roi, icons, boxes, cards, pitch, self.libraries[theme], soft)
                for x, y, patch in marked_tiles(roi, pitch):
                    px, py = x+64, y+280
                    if reserve_position(image, px, py):
                        continue
                    face = marked_face(patch, self.libraries[0])
                    if face is None:
                        self.problem_marker = True
                        return None
                    # Merge before reading corners so this top participates
                    # in occlusion checks and all parent indices stay valid.
                    cards = [c for c in cards if max(abs(c.x-px), abs(c.y-py)) >= .45*pitch]
                    cards.append(Card(px, py, face, marked=True))
                for i, top in enumerate(cards):
                    if top.reserve:
                        continue
                    rim = read_rim(rgb, top.x, top.y, pitch)
                    if rim or top.blind or _striped(dark, top.x-64, top.y-280, pitch):
                        stack = read_stack(rgb, top.x, top.y, pitch)
                        cards[i] = StackCard(top.x, top.y, top.face, blind=True, rim=rim,
                                             marked=top.marked, stack=stack)
            active = [i for i, c in enumerate(cards) if not c.reserve]
            if self.verified:
                positions = [((cards[i].x-64)*scale-8, (cards[i].y-280)*scale-8, cards[i].face)
                             for i in active]
            else:
                positions = [tops[i] for i in active]
            patches = _quadrants(roi, quadrants, positions, pitch, verified=self.verified)
            for x, y, face, parents in patches:
                active.append(len(cards))
                cards.append(Card(round((x+8)/scale+64), round((y+8)/scale+280),
                                  face, tuple(active[p] for p in parents)))
            return Observation(tuple(cards), tray, pitch)
        for x, y, face, parents in _partial(img, icons, tops):
            if not any(cards[p].reserve for p in parents):
                cards.append(Card(round((x + 8)/scale + 64), round((y + 8)/scale + 280),
                                  face, parents))
        return Observation(tuple(cards), tray, pitch)
