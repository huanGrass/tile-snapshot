"""Find a visible recoloring frame independently of the symbol drawn inside."""
from collections import deque

import cv2
import numpy as np


def _frame_centers(roi, pitch):
    """The row underneath can cover part or all of the orange foot."""
    orange = cv2.inRange(roi, (214, 125, 0), (255, 160, 24))
    contours = cv2.findContours(orange, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    for x, y, w, h in map(cv2.boundingRect, contours):
        if not (.76*pitch <= w <= 1.02*pitch and .035*pitch <= h <= .13*pitch):
            continue
        if cv2.countNonZero(orange[y:y+h, x:x+w]) < .59*w*h:
            continue
        yield x + (w-1)/2, y + (h-1)/2 - .54*pitch
    # Locate the lower gold rail, then require evidence of the clipped
    # foot or the next tile directly underneath. Never infer a hidden face.
    yellow = cv2.inRange(roi, (199, 146, 0), (255, 255, 45))
    rail = cv2.morphologyEx(yellow, cv2.MORPH_OPEN, np.ones((1, round(.69*pitch) | 1), np.uint8))
    contours = cv2.findContours(rail, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    for x, y, w, h in map(cv2.boundingRect, contours):
        if not (.76*pitch <= w <= 1.02*pitch and h <= .08*pitch):
            continue
        start, stop = y+round(.06*pitch), y+round(.14*pitch)
        area = roi[start:stop, x:x+w]
        if not area.size:
            continue
        base = orange[start:stop, x:x+w]
        tile = cv2.inRange(area, (234, 244, 192), (255, 255, 222))
        dim = cv2.inRange(area, (140, 145, 114), (155, 165, 134))
        if (base | tile | dim).any(axis=0).mean() < .60:
            continue
        yield x+(w-1)/2, y+(h-1)/2-.45*pitch


def marked_tiles(roi, pitch):
    """Yield each verified bright frame once, independent of neighboring rows."""
    if pitch < 40:
        return
    found = []
    candidates = deque(_frame_centers(roi, pitch))
    while candidates:
        cx, cy = candidates.popleft()
        if any(max(abs(cx-x), abs(cy-y)) < .25*pitch for x, y in found):
            continue
        r = .5*pitch
        if min(cx, cy, roi.shape[1]-cx, roi.shape[0]-cy) < r-2:
            continue
        # Check the thin gold lines at native resolution. Interpolating a
        # one-pixel rail with the dark outline can erase a whole side.
        x0, y0 = round(cx - (pitch-1)/2), round(cy - (pitch-1)/2)
        if min(x0, y0) < 0:
            continue
        patch = roi[y0:y0+pitch, x0:x0+pitch]
        if patch.shape[:2] != (pitch, pitch):
            continue
        gold = cv2.inRange(patch, (199, 146, 0), (255, 255, 45))
        # The moving highlight turns part of a thin gold edge pale yellow.
        # Only count those pixels as a continuation of an actual gold edge.
        shine = cv2.inRange(patch, (204, 191, 46), (255, 255, 149))
        band, pad = round(.10*pitch), round(.15*pitch)
        def rail(edge, light):
            strong = (edge.max(axis=0) > 0).mean()
            # A single continuous line must run through the edge band.
            return strong >= .63 or (strong >= .36 and
                ((edge | light) > 0).mean(axis=1).max() >= .72)
        if not (rail(gold[-band:, pad:-pad], shine[-band:, pad:-pad]) and
                rail(gold[pad:-pad, :band].T, shine[pad:-pad, :band].T) and
                rail(gold[pad:-pad, -band:].T, shine[pad:-pad, -band:].T)):
            continue
        # Both lit and covered neighbours can hide the top rail. A dark
        # lip only counts with the other three rails and a bright blue face.
        top = patch[:band, pad:-pad]
        green = cv2.inRange(top, (89, 115, 0), (148, 179, 46))
        lip = cv2.inRange(top, (214, 125, 0), (255, 160, 24))
        shaded = cv2.inRange(top, (55, 79, 0), (88, 114, 31)) | cv2.inRange(
            top, (125, 72, 0), (161, 100, 18))
        if (gold[:band, pad:-pad] | green | lip | shaded).any(axis=0).mean() < .63:
            continue
        sky = cv2.inRange(patch, (202, 227, 237), (237, 255, 255))
        water = cv2.inRange(patch, (128, 189, 203), (172, 231, 243))
        # Require both halves of the blue background. Ignore the precise
        # waterline so that small animation and scaling shifts do not matter.
        inner = slice(band, -band)
        mid = pitch//2
        if (cv2.countNonZero(sky[band:mid, inner]) < .024*pitch*pitch or
                cv2.countNonZero(water[mid:-band, inner]) < .024*pitch*pitch):
            continue
        # Replace only the decoration in this in-memory matching sample.
        # Keep the source screenshot and the user's saved templates unchanged.
        patch = cv2.getRectSubPix(roi, (pitch, pitch), (cx, cy))
        blue = cv2.inRange(patch, (127, 183, 196), (237, 255, 255))
        blue[:band] = blue[-band:] = 255
        blue[:, :band] = blue[:, -band:] = 255
        patch[blue != 0] = (245, 255, 205)
        found.append((cx, cy))
        # A second blue tile can hide the orange foot of the one above it.
        # The extra candidate still has to pass every rail and colour test.
        if cy >= 1.5*pitch-2:
            candidates.append((cx, cy-pitch))
        yield round(cx), round(cy), patch


def marked_face(patch, library):
    """Use the ordinary icon library. Never give a frame its own face ID."""
    thumb = cv2.resize(patch, (32, 32), interpolation=cv2.INTER_AREA)
    sample = np.rint(thumb * .6).astype(np.uint8)
    errors = [cv2.matchTemplate(sample, ref[4:-4, 4:-4], cv2.TM_SQDIFF).min()
              for ref in library]
    rms = np.sqrt(np.maximum(errors, 0) / (24*24*3))
    first, second = np.argsort(rms)[:2]
    if rms[first] < 24 and rms[second]-rms[first] > 6:
        return int(first)+1
    return None
