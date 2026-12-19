"""Read exposed card rims from an existing RGB board image.
Input centers and pitch are in image pixels. Only analyze the board patch.
No window, account, stored map or face classification is needed.
"""

import numpy as np


def _measure(image, x, y, pitch, dx):
    unit = pitch / 8
    h, w = image.shape[:2]
    dist = np.arange(int(0.40 * pitch), int(2.97 * pitch))
    xs = round(x) + dist * dx
    dist = dist[(xs >= 0) & (xs < w)]
    if len(dist) < unit * 3:
        return
    xs = round(x) + dist * dx
    band = round(0.27 * pitch)
    y = round(y)
    if y - band < 0 or y + band >= h:
        return
    values = image[y - band : y + band, xs, :3].astype(np.int16)
    # The dim tile fill is nearly uniform. Take a vertical vote to avoid
    # using icon detail, a label or one scanline as a separator.
    match = (np.abs(values - np.array([147, 153, 123])) <= 13).all(axis=2)
    filled = match.mean(axis=0) > 0.70
    runs = np.flatnonzero(np.diff(filled, prepend=False, append=False)).reshape(-1, 2)
    mid = []
    for i, j in runs:
        if j - i < 0.30 * unit:
            continue
        center = float((dist[i] + dist[j - 1]) / 2)
        if not mid and abs(center - 4.5 * unit) > 0.43 * unit:
            continue
        if j - i > 1.02 * unit:
            return
        if mid and not 0.72 * unit <= center - mid[-1] <= 1.28 * unit:
            if center - mid[-1] < 1.8 * unit:
                return
            break
        mid.append(center)
    if len(mid) < 2:
        return
    spacing = float(np.median(np.diff(mid)))
    if abs(spacing - unit) > 0.15 * unit:
        return
    # A frame ending inside the next possible rim only gives a lower bound.
    if dist[-1] < mid[-1] + 1.25 * unit:
        return
    tail = (dist > mid[-1] + 0.65 * unit) & (dist < mid[-1] + 1.25 * unit)
    if not tail.any() or filled[tail].any():
        return
    residual = np.abs(np.diff(mid) / unit - 1).mean()
    confidence = float(np.clip(1 - residual, 0, 1))
    if confidence >= 0.8:
        return dict(count=1 + len(mid), dx=dx, confidence=round(confidence, 3))


def read_rim(image, x, y, pitch):
    if pitch < 40 or not np.isfinite([x, y, pitch]).all():
        return None
    estimates = [
        v for d in (-1, 1) if (v := _measure(np.asarray(image), x, y, pitch, d))
    ]
    return estimates[0] if len(estimates) == 1 else None


def _edge(image, x, y, unit, dx, dy):
    """Scan a narrow line perpendicular to the outer edge of a top tile."""
    # Include the gap between strips. A repeated colour on a wide, flat
    # region or one isolated stripe is not enough to identify a stack.
    dist = np.arange(round(3.6*unit), round(23*unit))
    band = np.arange(-round(2*unit), round(2*unit)+1)[:, None]
    xs, ys = round(x)+dx*dist+dy*band, round(y)+dy*dist+dx*band
    valid = ((xs >= 0) & (ys >= 0) & (xs < image.shape[1]) & (ys < image.shape[0])).all(axis=0)
    dist = dist[valid]
    if not len(dist):
        return []
    rgb = image[ys[:,valid],xs[:,valid],:3].astype(np.int16)
    grey = (np.abs(rgb-[147,153,123]) <= 18).all(axis=2).mean(axis=0)
    green = (np.abs(rgb-[43,153,0]) <= [20,26,22]).all(axis=2).mean(axis=0)
    r, g, b = rgb.transpose(2,0,1)
    blue = ((b>62) & (b-r>43) & (b-g>31)).mean(axis=0)
    pieces = []
    for bolt, fraction in ((False,grey),(True,green)):
        zone = fraction > .67
        runs = np.flatnonzero(np.diff(zone,prepend=False,append=False)).reshape(-1,2)
        for i,j in runs:
            if j-i < (.19 if bolt else .30)*unit:
                continue
            if bolt:
                # A shaded grass icon is also green. Demand the blue seam
                # on the outer side of this specific strip as well.
                if not (blue[j:min(len(blue),j+round(unit))]>.47).any():
                    continue
            center = (dist[i]+dist[j-1])/(2*unit)
            pieces.append((center,(j-i)/unit,bolt))
    result = []
    for center,width,bolt in sorted(pieces):
        expected = 4.5+len(result)
        if center < expected-.76:
            continue
        if width>1.04 or abs(center-expected)>.76:
            break
        if result and not .60 < center-result[-1][0] < 1.40:
            break
        if dist[-1]/unit < center+.68:
            return []
        result.append((center,bolt))
    return result


def read_stack(image, x, y, pitch):
    """Visible run of cards in eighth-tile units, including one right-angle turn."""
    if pitch < 40 or not np.isfinite([x,y,pitch]).all():
        return None
    unit = pitch/8
    axes = ((1,0),(-1,0),(0,1),(0,-1))
    starts = [(d,_edge(image,x,y,unit,*d)) for d in axes]
    starts = [(d,seg) for d,seg in starts if seg]
    if not starts:
        return None
    paths=[]
    for (dx,dy),straight in starts:
        a,b = dx*len(straight),dy*len(straight)
        turn = [(d,_edge(image,x+a*unit,y+b*unit,unit,*d)) for d in axes if d[0]*dx+d[1]*dy==0]
        turns = [(d,seg) for d,seg in turn if seg]
        if len(turns)>1:
            continue
        (u,v),tail = turns[0] if turns else ((0,0),[])
        if len(straight)+len(tail)<2:
            continue
        path = [[i*dx,i*dy] for i in range(len(straight)+1)]
        path.extend([a+i*u,b+i*v] for i in range(1,len(tail)+1))
        bolts = [i+2 for i,(_,bolt) in enumerate(straight+tail) if bolt]
        paths.append(dict(path=path,remaining=len(path),bolts=bolts))
    paths.sort(key=lambda t:t['remaining'], reverse=True)
    if not paths or len(paths)>1 and paths[0]['remaining']==paths[1]['remaining']:
        return None
    return paths[0]
