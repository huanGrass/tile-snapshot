"""Presentation of the manual scoring panel. No game or capture access."""
from PySide6.QtCore import QByteArray, QSize, Qt
from PySide6.QtGui import QIcon, QPainter, QPixmap
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import QButtonGroup, QFrame, QHBoxLayout, QPushButton


def svg(body, bounds='0 0 24 24'):
    return QByteArray(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{bounds}">{body}</svg>'.encode())


def icon(body):
    # Render small glyphs at a high density for mixed-DPI Windows monitors.
    pixmap = QPixmap(72, 72)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    QSvgRenderer(svg(body)).render(painter)
    painter.end()
    pixmap.setDevicePixelRatio(3)
    return QIcon(pixmap)


def outline(path, color='#53766d'):
    return icon(f'<path d="{path}" fill="none" stroke="{color}" stroke-width="2" '
                'stroke-linejoin="round" stroke-linecap="round"/>')


def illustration():
    # The same mark doubles as the taskbar icon. The artwork has no game assets.
    return '''
        <g transform="rotate(-16 33 33)">
          <rect x="14" y="13" width="37" height="42" rx="9" fill="#419e78"/>
          <rect x="14" y="10" width="37" height="41" rx="9" fill="#81d4a7"/>
        </g>
        <g transform="rotate(12 49 33)">
          <rect x="29" y="13" width="40" height="43" rx="10" fill="#218467"/>
          <rect x="29" y="9" width="40" height="43" rx="10" fill="#fffef6" stroke="#218467" stroke-width="2"/>
          <path d="M49 17 L53.2 25.5 L62.5 27 L55.7 33.5 L57.4 43 L49 38.5
                   L40.6 43 L42.3 33.5 L35.5 27 L44.8 25.5 Z"
                fill="#ffce57" stroke="#e8a728" stroke-width="1.4" stroke-linejoin="round"/>
        </g>
        <path d="M9 2 Q10 8 16 9 Q10 10 9 16 Q8 10 2 9 Q8 8 9 2" fill="#1b9473"/>
        <path d="M73 41 Q74 46 79 47 Q74 48 73 53 Q72 48 67 47 Q72 46 73 41" fill="#eab340"/>
    '''


class ScoreRange(QFrame):
    """Choose the number of visible scores without touching the planner."""
    def __init__(self):
        super().__init__()
        self.setObjectName('scoreRange')
        self.setAccessibleName('牌面评分')
        self.setStyleSheet("""
            QFrame#scoreRange {background:#edf3f0;border-radius:9px}
            QPushButton {font:13px "Microsoft YaHei UI";padding:0;border:none;
                         color:#47655b;background:transparent;border-radius:7px}
            QPushButton:hover {background:#dcebe4}
            QPushButton:checked {background:#16765a;color:white;font-weight:bold}
            QPushButton:checked:focus {border:1px solid #82c6b1}
        """)
        row = QHBoxLayout(self)
        row.setContentsMargins(3, 3, 3, 3)
        row.setSpacing(1)
        self.group = QButtonGroup(self)
        for limit, text in ((0, '显示全部'), (3, '显示前三'), (1, '显示最优')):
            button = QPushButton(text)
            button.setCheckable(True)
            button.setFixedHeight(28)
            button.setCursor(Qt.CursorShape.PointingHandCursor)
            self.group.addButton(button, limit)
            row.addWidget(button, 1)
        self.group.button(3).setChecked(True)
        self.setToolTip('只改变牌面上显示的分数数量。金框红标始终指向首选。')
