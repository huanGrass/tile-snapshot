"""A user-triggered still-image scorer. There is no continuous capture loop."""
from __future__ import annotations

from contextlib import ExitStack
from copy import copy, deepcopy
from dataclasses import replace
from datetime import datetime
from pathlib import Path
import sys

from PIL import Image
from PySide6.QtCore import Qt, QRectF, QSize, Signal
from PySide6.QtGui import QBrush, QColor, QFont, QImage, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import (QApplication, QComboBox, QFileDialog, QFrame, QGraphicsScene,
                               QGraphicsView, QHBoxLayout, QLabel, QPushButton,
                               QStackedLayout, QVBoxLayout, QWidget)

from experiments.public_rollout.screen_advice import OpeningWatch, advise
from experiments.public_rollout.screen_items import ITEMS, ItemTracker, item_buttons
from experiments.public_rollout.screen_lightning import has_lightning_counter
from experiments.public_rollout.screen_marks import draw_marks, draw_warning
from experiments.public_rollout.screen_planner import planner
from experiments.public_rollout.screen_vision import Card, Observation
from experiments.public_rollout.snapshot_layout import check_size, fit_frame
from experiments.public_rollout.screen_widgets import ScoreRange, icon, illustration, outline
from experiments.public_rollout.snapshot_symbols import LIMIT, SymbolLibrary, observe, scoring_labels
from kezhi.platform.window_capture import WgcWindowCapture
from kezhi.platform.window_reader import DesktopWindowsError, Win32WindowReader

TITLE = '羊了个羊：星球'
PROFILES = {'auto': '自动判断', 'ordinary': '普通 / 每日', 'world': '大世界',
            'color': '大世界 · 变色', 'gold': '金牌'}
PROFILE_NAMES = {**PROFILES, 'learning': '学习中 · 宽搜索'}


def capture_once():
    """Read one exact game window, never the monitor or another app."""
    capture = WgcWindowCapture()
    try:
        desk = Win32WindowReader(capture=capture)
        matches = [w for w in desk.list_windows() if w.title == TITLE]
        if not matches:
            raise ValueError(f'请打开「{TITLE}」，保持窗口展开后再截图。')
        if len(matches) != 1:
            raise ValueError('发现多个游戏窗口，请只保留一个再截图。')
        win = matches[0]
        check_size((win.width, win.height))
        return desk.capture_client(win)
    except DesktopWindowsError as exc:
        raise ValueError('无法截取游戏窗口，请还原窗口或打开本地图片。') from exc
    finally:
        capture.close()


class SnapshotSession:
    """Only consecutive manual captures contribute to map and inventory updates."""
    def __init__(self, folder, symbols, *, start_here=False):
        self.folder = folder
        self.stack = ExitStack()
        self.choose = None
        self.watch = OpeningWatch()
        self.inventory = ItemTracker()
        self.symbols = symbols
        self.view = None
        self.rules = 'auto'
        self.batch = bool(folder)
        self.canvas_size = None
        self.gold_counter = False
        self.start_here = start_here

    def close(self):
        self.stack.close()
        self.choose = None

    def score(self, frame, *, confirm=None):
        frame = fit_frame(frame, self.canvas_size)
        view, refs = observe(frame, self.symbols.refs)
        if view is None:
            raise ValueError('未识别到完整牌面和底槽，请在游戏牌桌上重新截图。')
        if len(view.tray) >= 7:
            raise ValueError('底槽已满，请等三消或复活完成后再截图。')
        if not any(not c.parents for c in view.cards):
            raise ValueError('底槽已识别，暂未找到可选明牌。')
        buttons = item_buttons(frame)
        watch = copy(self.watch)
        if watch.observe(view, buttons, None):
            self.close()
            self.start_here = False
            watch = OpeningWatch()
            watch.observe(view, buttons, None)
            inventory = ItemTracker()
        else:
            inventory = deepcopy(self.inventory)
        # A failed observation must not spend an item, replace the opening
        # reference or add a transitional symbol to the template library.
        inventory.observe(view, buttons)
        if self.choose is not None:
            self.choose.confirm_pick = confirm
        counter = has_lightning_counter(frame)
        hint = self.recommend(view=view, inventory=inventory, refs=refs, counter=counter)
        if not self.choose.history.get('outOfSync'):
            self.watch, self.inventory, self.view = watch, inventory, view
            self.gold_counter = counter
            self.canvas_size = frame.size
            self.symbols.accept(refs)
        return hint

    def recommend(self, *, view=None, inventory=None, refs=None, counter=None):
        if self.choose is None or self.choose.process.poll() is not None:
            self.close()
            entry = Path(__file__).with_name('screen_strategy.mjs')
            self.choose = self.stack.enter_context(planner(self.folder, live_hint=True, hint_entry=entry))
            self.choose.start_here = self.start_here
        if counter is None:
            counter = self.gold_counter
        self.choose.rules = 'gold' if self.rules == 'auto' and counter else self.rules
        self.choose.batch = self.batch
        if self.symbols is not None:
            self.choose.symbol_ids, self.choose.color_faces = scoring_labels(
                self.symbols.refs if refs is None else refs)
        hint = advise(self.choose, inventory or self.inventory, None, view or self.view)
        if self.choose.history.get('outOfSync'):
            return replace(hint, used=self.inventory.used, memory_state='等待核对',
                           memory='已保留上次确认的进度和地图。请等牌面稳定后重新截图。')
        previous = self.choose.history.get('beforeLast')
        if previous and inventory is not None:
            # An undo after several picks returns to the penultimate tray,
            # not the one from the last press of the screenshot button.
            ids = {v: k for k, v in self.choose.symbol_ids.items()}
            face = lambda f: ids.get(f, f)
            tops = tuple(Card(c['x'], c['y'], face(c['face']), reserve=c.get('reserve', False))
                         for c in previous['cards'] if not c['parents'])
            tray = tuple(map(face, previous['tray']))
            inventory.before_pick = inventory.undo_face = None
            if len(view.tray) == len(tray) + 1:
                inventory.before_pick = Observation(tops, tray, view.pitch)
                inventory.undo_face = next((f for f in view.tray if view.tray.count(f) > tray.count(f)), None)
        return hint


class Board(QGraphicsView):
    confirmed = Signal(int)

    def __init__(self):
        super().__init__()
        self.setScene(QGraphicsScene(self))
        self.setRenderHints(QPainter.RenderHint.SmoothPixmapTransform |
                            QPainter.RenderHint.Antialiasing | QPainter.RenderHint.TextAntialiasing)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setFrameShape(QFrame.Shape.NoFrame)
        self.setMinimumSize(265, 315)
        self.crop = QRectF()
        self.zoom = False
        self.badges = []
        self.candidates = []
        self.numbers = []

    def number_steps(self, view, order):
        for step, index in enumerate(order, 1):
            card = view.cards[index]
            unit = (view.pitch or 90) * (.85 if card.reserve else 1)
            if step > 1:
                shape = QPainterPath()
                shape.addRoundedRect(QRectF(card.x-.46*unit, card.y-.46*unit, .92*unit, .92*unit),
                                     .1*unit, .1*unit)
                for color, weight in [('#083f42', .105), ('#56ebd3', .065)]:
                    self.scene().addPath(shape, QPen(QColor(color), unit*weight)).setZValue(1)
            x, y = card.x-.265*unit, card.y-.265*unit
            radius = unit * (.245 if step == 1 else .215)
            dot = self.scene().addEllipse(x-radius, y-radius, radius*2, radius*2,
                    QPen(QColor('#ffed79' if step == 1 else '#edfffb'), unit*.036),
                    QBrush(QColor('#b52612' if step == 1 else '#00675b')))
            dot.setZValue(5)
            dot.setToolTip(f'第 {step} 步 · 在游戏里手动取牌')
            font = QFont('Segoe UI')
            font.setWeight(QFont.Weight.Bold)
            font.setPixelSize(round(radius*1.58))
            digit = self.scene().addSimpleText(str(step), font)
            digit.setParentItem(dot)
            digit.setBrush(QBrush(QColor('white')))
            digit.setPos(QRectF(x, y, 0, 0).center()-digit.boundingRect().center())
            self.numbers.append(dot)

    def offer_repeat(self, choices, pitch):
        self.candidates = []
        for choice in choices:
            radius = pitch * .44
            box = QRectF(choice['x']-radius, choice['y']-radius, 2*radius, 2*radius)
            border = self.scene().addRect(box, QPen(QColor('#742dce'), 6))
            border.setCursor(Qt.CursorShape.PointingHandCursor)
            border.setToolTip('确认刚才在这个位置取过一张牌')
            self.candidates.append((box, choice['index']))

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton and self.candidates:
            point = self.mapToScene(event.position().toPoint())
            for box, index in self.candidates:
                if box.contains(point):
                    event.accept()
                    self.confirmed.emit(index)
                    return
        super().mousePressEvent(event)

    def fit(self):
        rect = self.crop if self.zoom and not self.crop.isEmpty() else self.scene().sceneRect()
        if not rect.isEmpty():
            self.fitInView(rect, Qt.AspectRatioMode.KeepAspectRatio)
            self.centerOn(rect.center())

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self.fit()

    def draw(self, frame, hint, limit, order=()):
        scene = self.scene()
        self.candidates = []
        self.badges = []
        self.numbers = []
        scene.clear()
        self.crop = QRectF()
        pixels = frame.tobytes()
        native = QImage(pixels, frame.width, frame.height, frame.width*3, QImage.Format.Format_RGB888)
        scene.addPixmap(QPixmap.fromImage(native))
        scene.setSceneRect(0, 0, frame.width, frame.height)
        if hint:
            self.badges, self.crop = draw_marks(scene, hint.view, hint.scores, hint.target,
                                                limit=0, numbered=bool(order))
            self.number_steps(hint.view, order)
            if not hint.target or hint.notice:
                draw_warning(scene, hint.view, hint.notice)
                self.crop = self.crop.united(QRectF(0, 105, frame.width, 80))
            self.show_scores(limit)
        self.fit()

    def show_scores(self, limit):
        for i, badge in enumerate(self.badges):
            badge.setVisible(not limit or i < limit)


STYLE = """
QWidget {color:#163e36; background:#ffffff; font:14px "Microsoft YaHei UI"}
QLabel {background:transparent}
QLabel#title {font-size:23px;font-weight:700}
QLabel#small {color:#5b746d;font-size:13px}
QLabel#heading {font-weight:600}
QLabel#summary {font-size:20px;font-weight:700}
QLabel#detail {font-size:13px}
QLabel#stamp {color:#c6e6da;font-size:13px}
QFrame#stage,QGraphicsView {background:#113b34;border-radius:12px}
QLabel#placeholder {color:#d7eee7;font-size:15px}
QComboBox {padding:4px 8px; border:1px solid #cddfd8;border-radius:7px;min-width:95px}
QPushButton {padding:6px; border:1px solid #cddfd8;border-radius:8px;background:white}
QPushButton:hover {background:#eff8f3;border-color:#7eb59e}
QPushButton:disabled {color:#899e96;background:#f5f8f7}
QPushButton#snap {background:#116b51;color:#fff;font-size:16px;font-weight:600;border:none}
QPushButton#snap:hover {background:#0d5744}
QPushButton#snap:pressed {background:#094235}
QPushButton#item {color:#637871;background:#f5f8f6;font-size:13px}
QPushButton#item:checked {background:#e6f6ee;border-color:#a8d4be;color:#105e48}
QFrame#map {background:#f1f6f4;border-radius:10px}
QPushButton#zoom {color:#e6f8f0;border:1px solid #58847a;padding:3px 9px;
                  background:#204e44;font-size:13px}
QPushButton#zoom:checked {background:#ddf5e8;color:#15543e}
QPushButton#zoom:disabled {color:#91b3a9}
"""


def label(text='', name='small'):
    field = QLabel(text)
    field.setObjectName(name)
    field.setTextFormat(Qt.TextFormat.PlainText)
    field.setWordWrap(True)
    return field


def button(text, callback, name=''):
    btn = QPushButton(text)
    btn.setObjectName(name)
    btn.setCursor(Qt.CursorShape.PointingHandCursor)
    btn.setMinimumHeight(36)
    btn.clicked.connect(callback)
    return btn


class Preview(QWidget):
    def __init__(self, *, capture=capture_once, folder=None):
        super().__init__()
        self.capture = capture
        # Both launchers live in the tool root, independent of the working directory.
        if folder is None:
            launcher = sys.executable if getattr(sys, 'frozen', False) else sys.argv[0]
            folder = Path(launcher).resolve().parent / 'data'
        self.symbols = SymbolLibrary(folder)
        self.game = SnapshotSession(Path(folder) / 'maps', self.symbols)
        self.file_session = None
        self.frame = self.hint = None
        self.setWindowTitle('羊了个羊截图选牌助手 v0.1.6')
        art = icon('<g transform="translate(0 2) scale(.30)">' + illustration() + '</g>')
        self.setWindowIcon(art)
        self.setStyleSheet(STYLE)
        main = QHBoxLayout(self)
        main.setContentsMargins(12, 12, 19, 12)
        main.setSpacing(20)

        stage = QFrame()
        stage.setObjectName('stage')
        left = QVBoxLayout(stage)
        left.setContentsMargins(12, 12, 12, 10)
        self.pages = QStackedLayout()
        self.empty = label('截图后，推荐会显示在这里\n\n也可以打开一张本地图片', 'placeholder')
        self.empty.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.board = Board()
        self.board.confirmed.connect(self.confirm_repeat)
        self.pages.addWidget(self.empty)
        self.pages.addWidget(self.board)
        left.addLayout(self.pages, 1)
        footer = QHBoxLayout()
        self.stamp = label('尚未截图', 'stamp')
        footer.addWidget(self.stamp, 1)
        self.zoom = QPushButton('放大牌区')
        self.zoom.setObjectName('zoom')
        self.zoom.setCursor(Qt.CursorShape.PointingHandCursor)
        self.zoom.setCheckable(True)
        self.zoom.setEnabled(False)
        self.zoom.toggled.connect(self.fit_board)
        footer.addWidget(self.zoom)
        left.addLayout(footer)
        main.addWidget(stage, 1)

        side = QWidget()
        side.setFixedWidth(302)
        main.addWidget(side)
        panel = QVBoxLayout(side)
        panel.setContentsMargins(0, 5, 0, 4)
        panel.setSpacing(8)
        row = QHBoxLayout()
        mark = QLabel()
        mark.setPixmap(art.pixmap(QSize(39, 39)))
        row.addWidget(mark)
        row.addWidget(label('羊了个羊\n截图选牌助手', 'title'), 1)
        self.batch = button('连续推荐  开', self.change_batch, 'item')
        self.batch.setCheckable(True)
        self.batch.setChecked(True)
        self.batch.setMinimumWidth(98)
        self.batch.setToolTip('最多连续推荐 5 步。金牌关逐张推荐。切换不会重新截图。')
        row.addWidget(self.batch)
        panel.addLayout(row)
        self.guide = label('有序号按顺序取牌，只有金框就取一张。')
        panel.addWidget(self.guide)
        row = QHBoxLayout()
        self.snap = button('截图评分', self.take, 'snap')
        self.snap.setIcon(outline('M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0', '#ffffff'))
        self.snap.setIconSize(QSize(20, 20))
        self.snap.setMinimumHeight(45)
        self.open = button('打开图片', self.choose_file)
        self.open.setMinimumHeight(45)
        self.open.setToolTip('只共用图案模板，不改变本局进度、道具和地图记忆')
        row.addWidget(self.snap, 5)
        row.addWidget(self.open, 3)
        panel.addLayout(row)

        self.banner = QFrame()
        banner = QVBoxLayout(self.banner)
        banner.setContentsMargins(14, 11, 14, 12)
        banner.setSpacing(4)
        self.summary = label('', 'summary')
        self.detail = label('', 'detail')
        banner.addWidget(self.summary)
        banner.addWidget(self.detail)
        self.once = button('仅评当前图', self.score_once)
        self.once.setToolTip('只分析这一张图片，保留上次确认的本局进度和地图。')
        self.once.hide()
        self.resume_here = button('从当前图接续', self.start_here)
        self.resume_here.setToolTip('从这张图重新计步，沿用道具勾选，本段不写入跨局地图。')
        self.resume_here.hide()
        actions = QHBoxLayout()
        actions.addWidget(self.once)
        actions.addWidget(self.resume_here)
        banner.addLayout(actions)
        panel.addWidget(self.banner)
        self.status('等待截图', '金框红标表示首选，绿色分数表示备选。')
        row = QHBoxLayout()
        row.addWidget(label('策略', 'heading'))
        self.profile = QComboBox()
        for key, name in PROFILES.items():
            self.profile.addItem(name, key)
        self.profile.setToolTip('自动判断会识别金边蓝底的变色牌。未看到标记时，会参考同图记忆和三消后的变化。')
        self.profile.currentIndexChanged.connect(self.change_rules)
        row.addWidget(self.profile)
        self.strategy_info = label()
        self.strategy_info.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        row.addWidget(self.strategy_info, 1)
        panel.addLayout(row)
        panel.addWidget(label('牌面评分', 'heading'))
        self.score_range = ScoreRange()
        self.score_range.group.idClicked.connect(self.board.show_scores)
        panel.addWidget(self.score_range)
        row = QHBoxLayout()
        row.addWidget(label('可用道具', 'heading'))
        row.addStretch()
        row.addWidget(label('点击修正'))
        panel.addLayout(row)
        row = QHBoxLayout()
        row.setSpacing(5)
        self.controls = {}
        available = icon('<circle cx="12" cy="12" r="11" fill="#188561"/>'
                         '<path d="m6 12 4 4 8-9" fill="none" stroke="white" stroke-width="2.5"/>')
        used = icon('<circle cx="12" cy="12" r="10" fill="none" stroke="#90a59d" stroke-width="2"/>')
        for key, name in ITEMS.items():
            ctrl = button(name, lambda checked, k=key: self.correct(k, checked), 'item')
            ctrl.setCheckable(True)
            ctrl.setIconSize(QSize(15, 15))
            ctrl.toggled.connect(lambda on, b=ctrl: b.setIcon(available if on else used))
            ctrl.setChecked(True)
            ctrl.setToolTip('勾选表示可用，修正后只重算当前图片')
            self.controls[key] = ctrl
            row.addWidget(ctrl, 1)
        panel.addLayout(row)
        row = QHBoxLayout()
        self.progress = label('本局进度  ·  0 步', 'heading')
        self.new_game = button('新一局', self.toggle_wait)
        self.new_game.setMinimumWidth(90)
        row.addWidget(self.progress, 1)
        row.addWidget(self.new_game)
        panel.addLayout(row)
        self.map_box = QFrame()
        self.map_box.setObjectName('map')
        memory = QVBoxLayout(self.map_box)
        memory.setContentsMargins(12, 10, 12, 11)
        self.state = label('跨局地图记忆', 'heading')
        self.memory = label('从空槽开局逐步截图，可学习同图的牌位和遮挡关系。')
        memory.addWidget(self.state)
        memory.addWidget(self.memory)
        panel.addWidget(self.map_box)
        symbols = QHBoxLayout()
        self.symbol_count = label('', 'heading')
        self.symbol_state = label('')
        self.symbol_state.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        symbols.addWidget(self.symbol_count)
        symbols.addStretch()
        symbols.addWidget(self.symbol_state)
        panel.addLayout(symbols)
        self.update_symbols()
        panel.addStretch()
        panel.addWidget(label('模板和地图记忆保存在工具目录的 data 文件夹中。'))
        bounds = self.screen().availableGeometry()
        self.resize(min(852, bounds.width()-48), min(805, bounds.height()-66))

    def status(self, title, text, warn=False):
        self.summary.setText(title)
        self.detail.setText(text)
        color = '#fff2d9' if warn else '#e5f5ec'
        self.banner.setStyleSheet('QFrame {background:' + color + ';border-radius:11px}')

    def fit_board(self, enabled):
        self.zoom.setText('查看全图' if enabled else '放大牌区')
        self.board.zoom = enabled
        self.board.fit()

    def toggle_wait(self):
        self.game.watch.waiting = not self.game.watch.waiting
        self.update_progress()

    def update_symbols(self):
        count = len(self.symbols.refs)
        self.symbol_count.setText(f'图案模板  ·  {count}/{LIMIT}')
        status = '已集齐 · 仅匹配' if count == LIMIT else ('已保存 · 收集中' if count else '等待收集')
        self.symbol_state.setText(self.symbols.warning or status)
        self.symbol_state.setStyleSheet('color:#a44c13' if self.symbols.warning else 'color:#16765a')
        note = ('截图和打开图片共用这套图案模板。集齐后停止收集。\n'
                '关闭工具后移除下列文件可重新收集，不影响地图记忆。\n' + str(self.symbols.path))
        for field in (self.symbol_count, self.symbol_state):
            field.setToolTip(note)

    def update_progress(self):
        waiting = self.game.watch.waiting
        self.new_game.setText('取消等待' if waiting else '新一局')
        if self.file_session:
            self.progress.setText('图片预览 · 独立分析')
        elif waiting:
            self.progress.setText('等待新开 · 请在开局截图')
        else:
            self.progress.setText('本局进度  ·  ' + getattr(self, 'steps', '0 步'))

    def take(self):
        if not self.snap.isEnabled():
            return
        self.snap.setEnabled(False)
        try:
            self.display(self.capture())
        except Exception as exc:
            self.failed(exc)
        finally:
            self.snap.setEnabled(True)

    def choose_file(self):
        path, _ = QFileDialog.getOpenFileName(self, '打开完整游戏截图', '', '图片 (*.png *.bmp *.jpg *.jpeg)')
        if path:
            self.show_picture(path)

    def show_picture(self, path):
        try:
            with Image.open(path) as source:
                check_size(source.size)
                self.display(source.convert('RGB'), imported=True)
        except Exception as exc:
            self.failed(exc)

    def confirm_repeat(self, index):
        if self.file_session or not self.frame or not self.hint or not self.game.choose:
            return
        pending = self.game.choose.history
        if not pending.get('outOfSync') or not any(
                c['index'] == index for c in pending.get('repeatChoices', ())):
            return
        try:
            self.render_hint(self.game.score(self.frame, confirm=index))
            self.update_symbols()
        except Exception as exc:
            self.failed(exc, keep_image=True)

    def start_here(self):
        if self.file_session or not self.hint or not self.game.choose.history.get('outOfSync'):
            return
        trial = SnapshotSession(self.game.folder, self.symbols, start_here=True)
        trial.rules, trial.batch = self.game.rules, self.game.batch
        trial.inventory.available = self.game.inventory.available.copy()
        try:
            hint = trial.score(self.frame)
        except Exception as exc:
            trial.close()
            self.status('无法接续', str(exc), True)
            return
        self.game.close()
        self.game = trial
        self.render_hint(hint)
        self.update_symbols()

    def score_once(self):
        """Read the last still in isolation without committing an uncertain move."""
        if self.file_session or self.frame is None or not self.hint:
            return
        if not self.game.choose.history.get('outOfSync'):
            return
        try:
            view, refs = observe(self.frame, self.symbols.refs)
            if not view or not any(not c.parents for c in view.cards) or len(view.tray) >= 7:
                raise ValueError('本图无法单独核对，请重新截图。')
            trial = self.file_session = SnapshotSession(None, self.symbols)
            trial.view, trial.rules = view, self.profile.currentData()
            trial.gold_counter = has_lightning_counter(self.frame)
            trial.inventory.available = self.game.inventory.available.copy()
            self.new_game.setEnabled(False)
            self.render_hint(trial.recommend(refs=refs))
            self.memory.setText('仅评当前图，未更新进度或地图。点击截图评分可继续核对原局。')
        except Exception as exc:
            self.failed(exc, keep_image=True)

    def display(self, frame, *, imported=False):
        source_size = frame.size
        frame = fit_frame(frame, None if imported else self.game.canvas_size)
        if self.file_session:
            self.file_session.close()
        self.file_session = SnapshotSession(None, self.symbols) if imported else None
        session = self.file_session or self.game
        session.rules = self.profile.currentData()
        self.new_game.setEnabled(not imported)
        self.frame = frame
        self.stamp.setText(('本地图片' if imported else '游戏截图') + datetime.now().strftime('  ·  %H:%M:%S')
                           + f'  ·  {source_size[0]}×{source_size[1]}')
        self.stamp.setToolTip('已按底槽自动适配窗口尺寸' if source_size != frame.size else '原始窗口尺寸')
        self.pages.setCurrentWidget(self.board)
        self.zoom.setEnabled(True)
        try:
            self.render_hint(session.score(frame))
        except Exception as exc:
            self.failed(exc, keep_image=True)
        finally:
            self.update_symbols()

    def render_hint(self, hint):
        self.hint = hint
        session = self.file_session or self.game
        history = session.choose.history
        retry = history.get('outOfSync', False)
        self.once.setVisible(bool(retry and not self.file_session))
        self.resume_here.setVisible(bool(retry and not self.file_session))
        order = history.get('sequence') or ()
        if (retry or self.file_session or not self.game.batch or not hint.target or
                not 2 <= len(order) <= 5 or len(set(order)) != len(order) or
                any(type(i) is not int or not 0 <= i < len(hint.view.cards) or
                    hint.view.cards[i].parents for i in order) or
                hint.view.cards[order[0]] != hint.target):
            order = ()
        self.board.draw(self.frame, None if retry else hint, self.score_range.group.checkedId(), order)
        if retry and history.get('repeatChoices'):
            self.board.offer_repeat(history['repeatChoices'], hint.view.pitch)
            self.status('请核对刚才取牌的位置', hint.notice, True)
        elif retry:
            self.status('请重新截图', hint.notice, True)
        elif hint.target:
            score = hint.scores[hint.view.cards.index(hint.target)]
            count = sum(not c.parents for c in hint.view.cards)
            if order:
                self.status(f'按序取 {len(order)} 张  ·  底槽 {len(hint.view.tray)}/7',
                            hint.notice or '从 1 开始，取完再截图。中途也可截图。', bool(hint.notice))
            else:
                if history['profile'] == 'gold':
                    action = '金牌关逐张截图'
                else:
                    action = '取 1 张再截图' if self.game.batch and not self.file_session else f'可选 {count} 张'
                self.status(f'首选 {score:.2f} 分', hint.notice or f'{action}  ·  底槽 {len(hint.view.tray)}/7', bool(hint.notice))
        else:
            self.status('建议使用' + ITEMS[hint.item] if hint.item else '暂缓取牌',
                        '操作后请重新截图' if hint.item else hint.notice or hint.text, True)
        if history.get('checkpointWarning'):
            self.detail.setText(self.detail.text() + ' ' + history['checkpointWarning'])
        elif history.get('restoredItems'):
            self.detail.setText('已恢复本局 · ' + self.detail.text())
        elif history.get('accepted'):
            self.detail.setText(f"已核对 {history['accepted']} 步 · " + self.detail.text())
        stacks = history.get('visibleStacks') or []
        if not retry and len(stacks) == 2 and stacks[1]['x']-stacks[0]['x'] > hint.view.pitch:
            def stack_text(side, stack):
                result = side + ('约' if not stack['measured'] else '') + str(stack['remaining']) + ' 张'
                if stack.get('bolt'):
                    result += f"（第 {stack['bolt']} 张疑似闪电）"
                return result
            self.guide.setText('盲堆  ' + ' · '.join(stack_text(side, s) for side, s in zip('左右', stacks)))
            self.guide.setToolTip('从当前可点击的一张开始计数。色边只提示本局可能的闪电位置，露出后再确认。')
        else:
            self.guide.setToolTip('')
            self.guide.setText('有序号按顺序取牌，只有金框就取一张。' if self.game.batch else '取一张牌，等动画结束后再截图。')
        active = history['profile']
        self.strategy_info.setText(f"金牌 · {history['collected']}/10" if active == 'gold'
                                   else f"变色位 {history['colorKnown']}" if active == 'color'
                                   else PROFILE_NAMES[active] if session.rules == 'auto' else '')
        for key, ctrl in self.controls.items():
            ctrl.setChecked(session.inventory.available[key])
            ctrl.setEnabled(not retry)
        if self.file_session:
            self.state.setText('跨局地图记忆')
            self.memory.setText('打开图片只分析这一张，不更新本局进度或地图记忆。')
        else:
            self.steps = hint.progress
            self.state.setText('跨局地图记忆  ·  ' + (hint.memory_state or '未匹配'))
            self.memory.setText(hint.memory)
        self.update_progress()

    def change_batch(self, enabled):
        self.game.batch = enabled
        self.batch.setText('连续推荐  开' if enabled else '连续推荐  关')
        self.guide.setText('有序号按顺序取牌，只有金框就取一张。' if enabled else
                           '每取一张牌，等画面稳定后重新截图。')
        if not self.file_session:
            self.rescore(self.game)

    def change_rules(self):
        session = self.file_session or self.game
        session.rules = self.profile.currentData()
        self.rescore(session)

    def correct(self, key, available):
        session = self.file_session or self.game
        session.inventory.available[key] = available
        session.inventory.pending_shuffle = False
        session.inventory.suggested = None
        self.rescore(session)

    def rescore(self, session):
        # A settings change reuses this frame. Never replay a just-observed item.
        if self.hint and not session.choose.history.get('outOfSync'):
            session.inventory.spent.clear()
            try:
                self.render_hint(session.recommend())
            except Exception as exc:
                self.failed(exc, keep_image=True)

    def failed(self, exc, *, keep_image=False):
        self.guide.setText('等画面稳定后再截图。')
        self.guide.setToolTip('')
        self.once.hide()
        self.resume_here.hide()
        self.hint = None
        self.strategy_info.clear()
        if keep_image:
            self.board.draw(self.frame, None, 0)
        else:
            self.frame = None
            self.board.numbers = []
            self.board.candidates = []
            self.board.badges.clear()
            self.board.scene().clear()
            self.pages.setCurrentWidget(self.empty)
            self.stamp.setText('未取得截图')
            self.zoom.setEnabled(False)
        for ctrl in self.controls.values():
            ctrl.setEnabled(False)
        if isinstance(exc, FileNotFoundError) and exc.filename == 'node':
            detail = '找不到评分程序，请安装 Node.js 并重新打开工具。'
        else:
            detail = str(exc) or '请重新截图。'
        self.status('暂时无法评分', detail, True)
        self.update_progress()

    def closeEvent(self, event):
        self.game.close()
        if self.file_session:
            self.file_session.close()
        super().closeEvent(event)


def main():
    app = QApplication(sys.argv)
    panel = Preview()
    panel.show()
    return app.exec()
