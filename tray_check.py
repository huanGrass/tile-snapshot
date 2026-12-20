"""Read the seven tray icons from an existing RGB frame without scanning the board."""
from __future__ import annotations

import cv2
import numpy as np


# Inner tray strip in physical client pixels, excluding shadows.
_STRIPS = {
    (916, 1653): (64, 1292, 852, 1404),
    (900, 1681): (49, 1315, 851, 1429),
    (928, 1665): (66, 1302, 862, 1416),
    (932, 1669): (68, 1305, 864, 1419),
}
SUPPORTED_CLIENT_SIZES = frozenset(_STRIPS)


def green_tray_box(image):
    """Measure the green upper lip, which stays visible even with seven tiles."""
    left, top, right, bottom = _STRIPS[image.size]
    # The green tray can sit several pixels above the standard tray. Search
    # near the expected top edge and avoid the rounded corners at both ends.
    start = top - 44
    band = np.asarray(image.crop((left + 80, start, right - 80, top + 24)))
    rim = cv2.inRange(band, (105, 185, 18), (143, 225, 56))
    rows = np.flatnonzero(np.count_nonzero(rim, axis=1) >= .85 * rim.shape[1])
    if not 6 <= len(rows) <= 16 or rows[-1] - rows[0] + 1 != len(rows):
        return None
    offset = start + int(rows[-1]) + 1 - top
    return left, top + offset, right, bottom + offset


class TrayReader:
    """Match against the same 60%-brightness RGB face library as the board."""

    def __init__(self, face_ids, dark_faces):
        self.ids = tuple(map(int, face_ids))
        self.problem_slot = None
        self.unknown = None
        icons = [cv2.resize(face, (24, 24), interpolation=cv2.INTER_AREA)
                 for face in dark_faces]
        self.refs = np.ascontiguousarray(
            np.asarray(icons, dtype=np.float32)[:, 3:-3, 3:-3].reshape(len(icons), -1)
        )

    def read(self, image) -> tuple[int, ...] | None:
        """Return left-to-right faces. A moving, obscured or unknown slot is not empty."""
        self.problem_slot = None
        box = _STRIPS.get(image.size)
        if box is None or image.mode != "RGB":
            return None
        green_box = green_tray_box(image)
        faces = self._read_strip(image, green_box or box)
        if faces is None and green_box is None and image.size == (916, 1653):
            # The wider tray sits a few pixels lower at the same client size.
            # Keep the same requirements for all seven slots and never
            # override a successful read of the primary strip.
            faces = self._read_strip(image, (60, 1295, 856, 1408))
        if faces is not None:
            self.problem_slot = None
        return faces

    def _read_strip(self, image, box):
        strip = cv2.resize(np.asarray(image.crop(box)), (7 * 24, 24), interpolation=cv2.INTER_AREA)
        cells = strip.reshape(24, 7, 24, 3).transpose(1, 0, 2, 3)[:, 3:-3, 3:-3]
        cells = np.ascontiguousarray(cells, dtype=np.float32)
        # Empty cells have a nearly uniform interior in each tray theme.
        # Cotton is bright too, but has a shaded outline and a nonuniform centre.
        low = cells.min(axis=(1, 2))
        high = cells.max(axis=(1, 2))
        flat = (high - low).max(axis=1) < 26
        dark = np.abs(low - (85, 81, 77)).max(axis=1) < 12
        biscuit = (low[:, 0] > 238) & (low[:, 1] > 210) & (low[:, 2] > 135) & (low[:, 2] < 210)
        # Require a flat, saturated green interior to exclude shaded icons.
        green = ((low[:, 0] >= 25) & (high[:, 0] <= 150) &
                 (low[:, 1] >= 115) & (high[:, 1] <= 225) &
                 (high[:, 2] <= 65) & (low[:, 1] - high[:, 0] >= 46) &
                 (low[:, 1] - high[:, 2] >= 90))
        empty = flat & (dark | biscuit | green)
        n = 7 - int(empty.sum())
        if flat[:n].any():  # A gap or a solid overlay cannot be a recognized icon.
            return None
        if not n:
            return ()
        samples = cells[:n].reshape(n, -1) * np.float32(0.6)
        distance, index = cv2.batchDistance(samples, self.refs, cv2.CV_32F, normType=cv2.NORM_L2, K=2)
        distance /= self.refs.shape[1] ** 0.5
        uncertain = (distance[:, 0] > 31) | (distance[:, 1] - distance[:, 0] < 6)
        result = [self.ids[i] for i in index[:, 0]]
        if self.unknown is not None:
            for i in np.flatnonzero(uncertain):
                extra = self.unknown(image, box, int(i))
                if extra is not None:
                    result[i] = extra
                    uncertain[i] = False
        if uncertain.any():
            if self.problem_slot is None:
                self.problem_slot = int(np.flatnonzero(uncertain)[0]) + 1
            return None
        return tuple(result)
