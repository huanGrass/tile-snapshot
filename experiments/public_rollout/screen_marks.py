"""Shared manual-play advice and score badges in client pixels."""
from PySide6.QtCore import QPointF, QRectF, Qt
from PySide6.QtGui import QBrush, QColor, QFont, QPainterPath, QPen, QPolygonF
from PySide6.QtWidgets import QGraphicsSimpleTextItem


def manual_advice(view, scores, target):
    """Keep the planner's scores. In a tight tray, rule out visible dead ends."""
    if target is None or len(view.tray) < 5:
        return target, tuple(scores)
    allowed = []
    for i, (card, value) in enumerate(zip(view.cards, scores, strict=True)):
        if card.parents or value is None or len(view.tray) >= 7:
            allowed.append(None)
            continue
        clears = view.tray.count(card.face) == 2
        if not clears and len(view.tray) == 5:
            # After taking the sixth tile only a triple can save the last slot.
            # Include known tiles that this pick alone will uncover.
            held = (*view.tray, card.face)
            clears = any(j != i and other.face and held.count(other.face) == 2
                         and all(parent == i for parent in other.parents)
                         for j, other in enumerate(view.cards))
        allowed.append(value if clears else None)
    candidates = [(v, c is target, i) for i, (c, v) in enumerate(zip(view.cards, allowed))
                  if v is not None]
    if not candidates:
        return None, tuple(allowed)
    # Retain the policy's tie-break and then prefer the earlier observation.
    index = max(candidates, key=lambda entry: (entry[0], entry[1], -entry[2]))[2]
    return view.cards[index], tuple(allowed)


def tray_warning(view):
    if len(view.tray) == 6:
        return '底槽 6/7 · 没有能立即三消的明牌'
    if len(view.tray) == 5:
        return '底槽 5/7 · 暂未找到两步内能三消的路线'
    return ''


def tray_guidance(view):
    # A screenshot cannot establish whether the revival offer is still available.
    if len(view.tray) == 6:
        return '实录策略优先复活。不能确认可复活时，先别点第七张，可考虑移出。'
    if len(view.tray) == 5:
        return '再拿一张可能只剩最后一格。仅凭明牌无法确认下一步能三消。'
    return ''


def _pill(scene, x, y, label, width, height, font_size, background, outline='', *, numeric=False):
    text = QGraphicsSimpleTextItem(label)
    font = QFont('Segoe UI' if numeric else 'Microsoft YaHei UI')
    font.setPixelSize(round(font_size))
    font.setWeight(QFont.Weight.Bold)
    text.setFont(font)
    bounds = text.boundingRect()
    scale = min(1, (width - height * .38) / bounds.width(), height / bounds.height())
    text.setScale(scale)
    w = min(width, max(height * 1.72, bounds.width() * scale + height * .38))
    shape = QPainterPath()
    shape.addRoundedRect(QRectF(-w / 2, -height / 2, w, height), height * .33, height * .33)
    pen = QPen(QColor(outline), height * .08) if outline else QPen(Qt.PenStyle.NoPen)
    badge = scene.addPath(shape, pen, QBrush(QColor(background)))
    badge.setPos(x, y)
    badge.setZValue(3)
    text.setParentItem(badge)
    text.setBrush(QBrush(QColor('#ffffff')))
    text.setPos(-bounds.center() * scale)
    return badge


def score_label(scene, card, score, size, chosen):
    height = size * (.35 if chosen else .29)
    badge = _pill(scene, card.x, card.y + size * (.31 if chosen else .235), f'{score:.2f}',
                  size * (.88 if chosen else .76), height, size * (.28 if chosen else .215),
                  '#bf2719' if chosen else '#123b35', '#ffdf30' if chosen else '', numeric=True)
    badge.setToolTip(f'综合分 {score:.3f}' + (' · 首选' if chosen else ''))
    return badge


def draw_marks(scene, view, scores, target, *, limit=3, numbered=False):
    """Rank only scored, playable tiles. A zero limit shows every score."""
    badges = []
    size = view.pitch or (81 if scene.width() == 900 else 90)
    region = QRectF()
    labels = []
    for card, value in zip(view.cards, scores, strict=True):
        if card.parents or len(view.tray) >= 7:
            continue
        region = region.united(QRectF(card.x-size/2, card.y-size/2, size, size))
        if value is not None:
            labels.append((card, value))
    if region.isEmpty():
        return badges, QRectF()
    pad_x = max(.35 * size, (5 * size - region.width()) / 2)
    pad_y = max(.35 * size, (5 * size - region.height()) / 2)
    board_rect = region.adjusted(-pad_x, -pad_y, pad_x, pad_y).intersected(scene.sceneRect())
    if target is None:
        return badges, board_rect

    labels.sort(key=lambda pair: (pair[0] is not target, -pair[1]))
    for card, value in labels[:limit or None]:
        badge_size = size * .85 if card.reserve else size
        badges.append(score_label(scene, card, value, badge_size, card is target))

    x, y = target.x, target.y
    if target.reserve:
        size *= .85
    radius = size * .455
    box = QRectF(x-radius, y-radius, 2*radius, 2*radius)
    border = QPainterPath()
    border.addRoundedRect(box, size * .105, size * .105)
    for color, width in [('#682309', .16), ('#ffda24', .105)]:
        scene.addPath(border, QPen(QColor(color), size * width)).setZValue(1)
    if numbered:
        return badges, board_rect
    # The tab stays at the edge, clear of the symbol and adjacent scores.
    top = box.top()
    arrow = QPolygonF([QPointF(x, top+size*.21), QPointF(x-size*.12, top+.06*size),
                       QPointF(x+size*.12, top+.06*size)])
    scene.addPolygon(arrow, QPen(QColor('#ffdf30'), 2), QBrush(QColor('#bf2719'))).setZValue(2)
    _pill(scene, x, top + size * .045, '首选', size * .66, size * .285, size * .20,
          '#bf2719', '#ffdf30')
    return badges, board_rect


def draw_warning(scene, view, notice=''):
    # Only the live overlay needs an in-window warning. Keep all tiles clear.
    warning = notice or tray_warning(view)
    if warning:
        _pill(scene, scene.width() / 2, 144, warning, scene.width() * .71, 54, 27, '#702b19', '#ffda24')
