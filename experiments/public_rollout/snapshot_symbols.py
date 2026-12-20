"""Learn anonymous tile faces from user-supplied images and cache them locally."""
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile

import cv2
import numpy as np

from experiments.public_rollout.screen_lightning import is_lightning, observe_lightning, tray_symbol
from experiments.public_rollout.screen_markers import marked_tiles
from experiments.public_rollout.snapshot_layout import fit_frame
from experiments.public_rollout.screen_vision import ScreenVision, _base_mask, _pitch
from tray_check import _STRIPS, green_tray_box

LIMIT = 16
SHAPE = (32, 32, 3)
FACE_BYTES = 32 * 32 * 3
MAGIC = b'TileSnapshot\x01'


def _intact(ref):
    """A normal light base may be split by the icon, not into many shards."""
    if ref[6:-6, 6:-6].std(axis=(0, 1)).max() < 7:
        return False
    # During a move an icon can shrink inside an otherwise normal tile.
    # A miniature must not take the last slot in the permanent library.
    core = ref[3:-3, 3:-3].astype(np.float32)
    if (np.linalg.norm(core-(147, 153, 123), axis=2) > 22).mean() < .26:
        return False
    rim = cv2.inRange(ref, (137, 142, 112), (153, 153, 129))
    contours = cv2.findContours(rim, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    pieces = [(w, h) for _, _, w, h in map(cv2.boundingRect, contours) if w*h >= 16]
    return len(pieces) <= 3 and any(max(w, h) >= 25 for w, h in pieces)


def _same_face(a, b):
    # The tray and board can cut off opposite edges of the same icon. Test
    # both directions so the match does not depend on which was seen first.
    for full, sample in ((a, b), (b, a)):
        core = sample[4:-4, 4:-4]
        error = cv2.matchTemplate(full, core, cv2.TM_SQDIFF).min() / core.size
        if error < 23**2:
            return True
        if error < 33**2:
            # A tray sample can be slightly smaller than a board sample.
            # A stricter match after scaling prevents counting it twice.
            for size in (22, 26, 20, 28):
                scaled = cv2.resize(core, (size, size))
                if cv2.matchTemplate(full, scaled, cv2.TM_SQDIFF).min() < scaled.size * 15**2:
                    return True
    return False


def _add_face(refs, ref):
    if _intact(ref) and not any(_same_face(old, ref) for old in refs):
        refs.append(ref)


class SymbolLibrary:
    """One append-only face numbering shared by the two image sources."""

    def __init__(self, folder):
        self.path = Path(folder) / 'symbols-v1.bin'
        self.refs = []
        self.warning = ''
        self.dirty = False
        try:
            # Only fixed-size RGB samples are allowed. Bound the read and check
            # integrity before exposing a persisted label to a board session.
            with self.path.open('rb') as stream:
                data = stream.read(len(MAGIC) + 32 + LIMIT * FACE_BYTES + 1)
            digest = data[len(MAGIC):len(MAGIC)+32]
            pixels = data[len(MAGIC)+32:]
            if (not data.startswith(MAGIC) or not pixels or len(pixels) % FACE_BYTES
                    or len(pixels) > LIMIT * FACE_BYTES or sha256(pixels).digest() != digest):
                raise ValueError('invalid template data')
            array = np.frombuffer(pixels, dtype=np.uint8).reshape(-1, *SHAPE)
            if array.max() > 153:
                raise ValueError('invalid brightness')
            # Repair legacy caches before assigning face IDs to a new session.
            # The map contains only geometry. Never renumber a running game.
            for ref in array:
                _add_face(self.refs, ref)
            self.dirty = len(self.refs) != len(array)
            if self.dirty:
                self.warning = '已过滤异常模板'
        except FileNotFoundError:
            pass
        except ValueError:
            self.warning = '模板损坏，重新收集'
        except OSError:
            self.warning = '模板读取失败'

    def accept(self, refs):
        # Save only after the caller has accepted a usable board. Failed writes
        # leave the previous file intact and retry on the next valid frame.
        if len(refs) > len(self.refs):
            self.refs = list(refs)
            self.dirty = True
        if not self.dirty or not self.refs:
            return
        pixels = np.stack(self.refs).tobytes()
        tmp = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=self.path.parent, prefix='.symbols-', delete=False) as f:
                tmp = Path(f.name)
                f.write(MAGIC + sha256(pixels).digest() + pixels)
            tmp.replace(self.path)
            self.dirty = False
            self.warning = ''
        except OSError:
            self.warning = '未保存，稍后重试'
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass


def samples(frame):
    img = np.asarray(frame)
    roi = img[280:-396, 64:-64]
    soft = frame.info.get('small_snapshot') is True
    pitch = _pitch(roi, frame.width, soft)
    rim = _base_mask(roi, soft)
    contours = cv2.findContours(rim, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    for x, y, w, h in sorted(map(cv2.boundingRect, contours), key=lambda b: (b[1], b[0])):
        if not (.79*pitch <= w <= 1.06*pitch and abs(w-h) < 7):
            continue
        size = round((w+h)/1.846)
        a, b = x+64+(w-size)//2, y+280+(h-size)//2
        yield img[b:b+size, a:a+size]
    # Learn the plain icon even if it is currently visible only in a frame.
    for _, _, patch in marked_tiles(roi, pitch):
        yield patch
    # A type already in the tray can be absent from the exposed board.
    left, top, right, bottom = green_tray_box(frame) or _STRIPS[frame.size]
    for i in range(7):
        a = round(left + i*(right-left)/7)
        b = round(left + (i+1)*(right-left)/7)
        cell = img[top:bottom, a:b]
        if np.ptp(cell[15:-15, 15:-15], axis=(0, 1)).max() < 26:
            break
        # Do not teach the recognizer a tile travelling between two slots.
        rim = cv2.inRange(cell, (223, 235, 179), (255, 255, 225))
        if sum(rim[y:y+10, x:x+10].mean() > 120
               for x in (9, b-a-19) for y in (9, bottom-top-19)) < 3:
            break
        yield cell


def _extend(frame, known):
    refs = list(known)
    for patch in samples(frame):
        # Timed faces have a fixed ID outside the ordinary symbol library.
        if is_lightning(patch, patch.shape[1]):
            continue
        thumb = cv2.resize(patch, (32, 32), interpolation=cv2.INTER_AREA)
        ref = np.rint(thumb * .6).astype(np.uint8)
        _add_face(refs, ref)
        if len(refs) == LIMIT:
            break
    return refs


def _symbol_kind(ref):
    """Estimate the standard symbol order from an anonymous local sample."""
    h, s, v = cv2.split(cv2.cvtColor(ref[4:-4, 4:-4], cv2.COLOR_RGB2HSV))
    hue = h[s > 70]
    green = np.count_nonzero((hue >= 35) & (hue < 55))
    brown = np.count_nonzero((hue >= 10) & (hue < 20))
    red = np.count_nonzero((hue < 10) | (hue >= 140))
    white = np.count_nonzero((s < 49) & (v >= 141))
    blue = np.count_nonzero((hue >= 90) & (hue < 120))
    yellow = np.count_nonzero((hue >= 20) & (hue < 30))
    # The first eight kinds can occur in the recoloring pool.
    if red < 50:
        if green >= 70:
            if yellow >= 100:
                return 3  # corn
            return 6 if white >= 12 else 1  # cabbage or grass
        if brown >= 55:
            if blue >= 55:
                return 8  # brush
            if brown < 160:
                return 5  # fork
            return 4 if yellow >= 55 else 2  # stump or carrot
        if white >= 105 and len(hue) < 50:
            return 7  # wool
        if blue >= 60:
            return 10 if white >= 65 else 16  # salt or glove
        if yellow > 200:
            return 14  # bell
    if np.count_nonzero(hue >= 140) > 65:
        return 12 if np.count_nonzero(hue >= 140) > 260 else 11  # yarn or jelly
    if red >= 50:
        if blue >= 36:
            return 15  # bucket
        return 13 if brown >= 65 else 9  # fire or scissors
    return None


def scoring_labels(refs):
    """Give ties a stable order without renumbering the saved samples.

    Append-only assignment keeps old IDs stable as the library grows. A
    palette collision must never turn two different symbols into a match.
    """
    ids, rotating = {}, []
    free = set(range(1, LIMIT+1))
    for label, ref in enumerate(refs, 1):
        kind = _symbol_kind(ref)
        number = kind if kind in free else max(free)
        free.remove(number)
        ids[label] = number
        if kind is not None and kind <= 8:
            rotating.append(number)
    return ids, sorted(rotating)


def observe(frame, known):
    """Once all faces are present, skip all candidate sampling and deduplication."""
    frame = fit_frame(frame)
    refs = known if len(known) == LIMIT else _extend(frame, known)
    # Repeated out-of-gamut placeholders can never win a unique match.
    library = np.full((LIMIT, *SHAPE), (255, 0, 255), dtype=np.uint8)
    if refs:
        library[:len(refs)] = refs
    vision = ScreenVision(layered=True, verified=True, refs=library)
    for reader, _, _ in vision.themes:
        reader.unknown = tray_symbol
    view = vision.observe(frame)
    if view is None and vision.problem_marker:
        raise ValueError('看到了变色牌，图案还未确认，请等画面稳定后重新截图。')
    if view is None and vision.problem_slot is not None:
        raise ValueError(f'底槽第 {vision.problem_slot} 格的图案无法确认，请在牌落稳后重新截图。')
    if view is not None:
        view = observe_lightning(frame, view)
        if not refs and not view.cards:
            return None, known
    return view, refs if view and view.cards else known
