"""Register a full portrait screenshot to the recognizer's pixel coordinates."""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image

from tray_check import _STRIPS


def check_size(size):
    w, h = size
    # These are resolution / allocation bounds, not a list of device profiles.
    if w < 320 or h < 540 or w * h > 24_000_000 or not 1.35*w <= h <= 2.55*w:
        raise ValueError(f'当前为 {w}×{h}。请使用完整竖屏游戏窗口，保留牌面、底槽和道具栏。')


def _tray(image):
    """Measure the rim, which stays in place as the seven cells fill up."""
    width, height = image.size
    start = int(height*.56)
    band = image.crop((0, start, width, int(height*.94)))
    # A large desktop capture need not feed a full-resolution edge detector.
    ratio = min(1., 1180 / width)
    if ratio < 1:
        band = band.resize((round(width*ratio), round(band.height*ratio)), Image.Resampling.BOX)
    rgb = np.asarray(band)
    # Outline contrast works for both tray themes. The flat colour masks
    # also find unoccupied strips with a very low-contrast outer rim.
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    edges = cv2.Canny(gray, 22, 54)
    neutral = cv2.inRange(rgb, (22, 22, 22), (148, 148, 148))
    cream = cv2.inRange(rgb, (234, 204, 128), (255, 255, 212))
    candidates = []
    for mask in (edges, neutral, cream):
        contours = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
        for c in contours:
            x, y, w, h = cv2.boundingRect(c)
            if not (.64*band.width < w < .995*band.width and .129*w < h < .235*w
                    and abs(x+w/2-band.width/2) < .028*band.width
                    and cv2.contourArea(c) > .86*w*h):
                continue
            x, y, w, h = x/ratio, start+y/ratio, w/ratio, h/ratio
            # The shadow extends below the icons. Register from the upper
            # lip when the whole frame was found, or use the inner strip.
            outer = h/w >= .182
            span = w*.957 if outer else w
            cy = y+.09*w if outer else y+h/2
            if .258*span < height-cy < .61*span:
                candidates.append((w, x+w/2, cy, span))
    if not candidates:
        raise ValueError(f'当前为 {width}×{height}，未定位到完整底槽。请关闭弹窗，等牌面稳定后再截图。')
    _, x, y, span = max(candidates)
    return x, y, span


def fit_frame(image, preferred=None):
    """Use the same pixel space for recognition, history and all annotations."""
    check_size(image.size)
    if image.size in _STRIPS and (preferred is None or image.size == preferred):
        return image
    w, h = image.size
    x, y, span = _tray(image)
    target = preferred or min(_STRIPS, key=lambda s: abs(s[0]/s[1]-w/h))
    left, top, right, bottom = _STRIPS[target]
    tw, th = target
    u, v = (left+right)/2, (top+bottom)/2
    if (abs(tw/w*span-(right-left)) < 14 and abs(th/h*y-v) < 7
            and abs(tw/w*x-u) < 5 and abs(tw*h/(th*w)-1) < .012):
        # Ordinary display scaling. Using exact client bounds avoids a
        # one-pixel change to the inverse transform between captures.
        frame = image.resize(target, Image.Resampling.LANCZOS)
        frame.info['small_snapshot'] = w < .80*tw
        return frame
    # Window decorations and unused margins vary independently of DPI.
    # Anchor at the tray, keeping the tiles square and the reserve aligned.
    scale = (right-left)/span
    if (v-y*scale > 235 or v+(h-y)*scale < th-75 or
            u-x*scale > 62 or u+(w-x)*scale < tw-62):
        raise ValueError('牌桌边缘不完整，请保留全部牌面和底部道具栏后再截图。')
    matrix = np.array([[scale, 0, u-x*scale], [0, scale, v-y*scale]])
    registered = cv2.warpAffine(np.asarray(image), matrix, target, flags=cv2.INTER_CUBIC,
                                borderMode=cv2.BORDER_REPLICATE)
    frame = Image.fromarray(registered)
    frame.info['small_snapshot'] = scale > 1.25
    return frame
