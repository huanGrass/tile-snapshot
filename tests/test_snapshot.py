"""One button press requests one image. All tests use synthetic or supplied frames."""
import os
from hashlib import sha256
from dataclasses import replace
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

os.environ.setdefault('QT_QPA_PLATFORM', 'offscreen')
from PIL import Image
import numpy as np
from PySide6.QtWidgets import QApplication

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from experiments.public_rollout import snapshot as ui
from experiments.public_rollout import snapshot_symbols as symbols
from experiments.public_rollout import screen_vision as vision
from experiments.public_rollout.screen_lightning import Lightning
from tray_check import TrayReader, _STRIPS, green_tray_box


def synthetic():
    # Paint three matching bright tiles, each with a simple two-colour emblem.
    from PIL import ImageDraw
    image = Image.new('RGB', (916, 1653), (58, 163, 140))
    draw = ImageDraw.Draw(image)
    draw.rectangle((58, 1280, 858, 1419), fill=(85, 81, 77))
    for x in (250, 430, 610):
        draw.rectangle((x-41, 457, x+41, 539), fill=(245, 255, 205))
        draw.ellipse((x-25, 473, x+25, 523), fill=(224, 70, 31))
        draw.rectangle((x-10, 488, x+10, 508), fill=(20, 38, 111))
    return image


def patterned(start, end):
    # Distinct synthetic emblems on a 4x4 grid; no game imagery.
    import random
    from PIL import ImageDraw
    image = Image.new('RGB', (916, 1653), (58, 163, 140))
    draw = ImageDraw.Draw(image)
    draw.rectangle((58, 1280, 858, 1419), fill=(85, 81, 77))
    for i, face in enumerate(range(start, end)):
        x, y = 235+(i%4)*135, 445+(i//4)*135
        draw.rectangle((x-41, y-41, x+41, y+41), fill=(245, 255, 205))
        rng = random.Random(face)
        for j in range(16):
            a, b = x-30+(j%4)*15, y-30+(j//4)*15
            draw.rectangle((a, b, a+14, b+14), fill=rng.choice(
                [(246, 23, 78), (26, 37, 251), (13, 181, 81), (0, 0, 0)]))
    return image


class SnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def test_stacked_reserve_wins_over_board_scale_and_keeps_the_three_columns(self):
        from PIL import ImageDraw
        for w, h in vision.SUPPORTED_CLIENT_SIZES:
            with self.subTest(size=(w, h)):
                frame = Image.new('RGB', (w, h), (58, 163, 140))
                draw = ImageDraw.Draw(frame)
                row, mid = h-453, w//2
                for x in (mid-98, mid, mid+98):
                    draw.rectangle((x-45, row-58, x+44, row+32), fill=(245, 255, 205))
                for dx in (-98, 0, 98):
                    self.assertTrue(vision.reserve_position(frame, mid+dx, row-15))
                    self.assertTrue(vision.reserve_position(frame, mid+dx, row))
                for x, y in ((mid+45, row-15), (mid, row-45), (mid-220, row-15)):
                    self.assertFalse(vision.reserve_position(frame, x, y))
                # Two separate scales detect the same physical tops. The board
                # scale places the row just outside the old 14-pixel limit.
                icons = np.zeros((16, 32, 32, 3), dtype=np.uint8)
                reader = vision.ScreenVision(layered=True, verified=True, refs=icons)
                tops = [((mid+dx-64)*16/92-8, (row-15-280)*16/92-8, f)
                        for dx, f in ((-96, 10), (0, 2), (101, 2))]
                local = [(x+24*16/98, 1+16*16/98, f) for x, f in ((3, 10), (19, 2), (35, 2))]
                with patch.object(TrayReader, 'read', return_value=()), \
                        patch.object(vision, '_pitch', return_value=92), \
                        patch.object(vision, '_bright', side_effect=[tops, local]):
                    result = reader.observe(frame)
                self.assertEqual([c.face for c in result.cards], [10, 2, 2])
                self.assertTrue(all(c.reserve and not c.blind for c in result.cards))
                self.assertEqual([c.x for c in result.cards], [mid-98, mid, mid+98])

    def test_revive_recognizes_left_shifted_reserve_after_frame_scaling(self):
        from PIL import ImageDraw
        frame = Image.new('RGB', (900, 1681), (58, 163, 140))
        draw = ImageDraw.Draw(frame)
        centers = (328, 426, 524)
        for x in centers:
            draw.rectangle((x-45, 1166, x+44, 1255), fill=(245, 255, 205))
        local = [((x-261)*16/98-8, 64*16/98-8, face) for x, face in zip(centers, (6, 14, 13))]
        with patch.object(vision, '_bright', return_value=local):
            cards = vision._reserve_tops(frame, None)
        self.assertEqual([(c.x, c.face) for c in cards], list(zip(centers, (6, 14, 13))))
        self.assertTrue(all(c.reserve for c in cards))
        stacked = Image.new('RGB', frame.size, (58, 163, 140))
        stacked.paste(frame, (0, -9))
        upper = [((x-261)*16/98-8, 55*16/98-8, face) for x, face in zip(centers, (1, 8, 8))]
        with patch.object(vision, '_bright', return_value=upper):
            cards = vision._reserve_tops(stacked, None)
        self.assertEqual([(c.x, c.y, c.face) for c in cards], [(328,1202,1), (426,1202,8), (524,1202,8)])

    def test_restart_after_move_out_covers_revive(self):
        card = vision.Card
        board = tuple(card(180+135*(i%5), 500+135*(i//5), i+1) for i in range(15))
        def row(faces, y):
            return tuple(card(328+98*i, y, face, reserve=True) for i, face in enumerate(faces))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)/'maps'
            game = ui.SnapshotSession(root, None)
            try:
                for i in range(7):
                    game.recommend(view=vision.Observation(board[i:], tuple(range(1,i+1)), 90))
                revived = board[7:]+row((1,2,3), 1212)
                game.recommend(view=vision.Observation(revived, (4,5,6,7), 90))
                self.assertEqual(game.choose.history['usedItem'], 'revive')
            finally:
                game.close()
            moved = vision.Observation(board[7:]+row((4,5,6), 1203), (7,), 90)
            resumed = ui.SnapshotSession(root, None)
            try:
                resumed.recommend(view=moved)
                self.assertEqual(resumed.choose.history['steps'], 7)
                self.assertEqual(resumed.choose.history['usedItem'], 'move_out')
                self.assertEqual(resumed.inventory.used, {'revive', 'move_out'})
            finally:
                resumed.close()

    def test_move_out_over_revive_then_pick_the_upper_reserve_once(self):
        card = vision.Card
        board = (card(230, 490, 6), card(470, 490, 4), card(640, 490, 2))
        def reserved(faces, y):
            return tuple(card(366+i*98, y, f, reserve=True) for i, f in enumerate(faces))
        original = reserved((6, 6, 7), 1212)
        upper = reserved((10, 2, 2), 1197)
        tray = (14, 13, 7)
        with tempfile.TemporaryDirectory() as folder, patch.object(ui, 'observe') as read, \
                patch.object(ui, 'item_buttons', return_value=(True,)*3) as buttons:
            panel = ui.Preview(folder=folder, capture=synthetic)
            def snap(row, hand):
                read.return_value = vision.Observation(board+row, hand, 92), []
                panel.snap.click()
                self.assertIsNotNone(panel.hint, panel.detail.text())
                self.assertFalse(panel.game.choose.history.get('outOfSync'))
            try:
                panel.game.inventory.available['revive'] = False
                snap(original, (10, 2, 2)+tray)
                buttons.return_value = (False, True, True)
                snap(upper, tray)
                self.assertEqual(panel.game.choose.history['usedItem'], 'move_out')
                snap(upper, tray)
                self.assertEqual(panel.game.choose.history['steps'], 0)
                self.assertEqual(panel.game.inventory.used, {'revive', 'move_out'})
                uncovered = (original[0], *upper[1:])
                snap(uncovered, tray+(10,))
                snap(uncovered, tray+(10,))
                self.assertEqual(panel.game.choose.history['steps'], 1)
                self.assertEqual(panel.game.inventory.used, {'revive', 'move_out'})
            finally:
                panel.close()

    def test_same_step_recolor_and_late_reveal_are_scored_once(self):
        import json
        first = tuple(vision.Card(125+105*i, 480, face)
                      for i, face in enumerate((10, 9, 9, 14, 11, 11, 11)))
        hands = [(), (10,), (10,9), (10,9,9), (10,9,9,14), (10,9,9,14,11),
                 (10,9,9,14,11,11), (10,9,9,14)]
        marker = vision.Card(230, 780, 3, marked=True)
        rest = (marker, vision.Card(405,780,9), vision.Card(575,780,7), vision.Card(735,780,14))
        late = vision.Card(755,525,9)
        with tempfile.TemporaryDirectory() as folder:
            session = ui.SnapshotSession(Path(folder), None)
            def see(cards, tray):
                session.view = vision.Observation(cards, tray, 92)
                session.inventory.observe(session.view, (True,)*3)
                return session.recommend()
            try:
                for n, hand in enumerate(hands):
                    self.assertEqual(see(first[n:]+rest, hand).progress, f'{n} 步')
                path, = Path(folder).glob('manual*.json')
                old_count = session.choose.history['known']
                rotated = (replace(marker, face=5), *rest[1:])
                for cards in (rotated, (late,*rotated), (*rotated,late)):
                    hint = see(cards, hands[-1])
                    self.assertEqual(hint.progress, '7 步')
                    self.assertIsNotNone(hint.target)
                    self.assertFalse(session.choose.history.get('outOfSync'))
                    self.assertEqual(session.choose.history['cleared'], 3)
                    self.assertTrue(session.choose.history['learning'])
                    self.assertEqual(session.choose.history['colorKnown'], 1)
                self.assertEqual(session.choose.history['known'], old_count+1)
                saved = json.loads(path.read_text(encoding='utf8'))
                self.assertEqual((saved['rounds'],len(saved['nodes'])), (1,old_count+1))
                self.assertEqual(see(rotated, (10,14)).progress, '8 步')
                self.assertEqual(session.choose.history['cleared'], 6)
            finally:
                session.close()

    def test_unverified_image_has_no_advice_or_side_effects_then_recovers(self):
        c = vision.Card
        mark = c(460,500,4,marked=True)
        rest = (c(280,500,9), mark, c(640,500,7))
        opening = (c(100,500,11), *rest)
        capture = Mock(return_value=synthetic())
        with tempfile.TemporaryDirectory() as folder, patch.object(ui, 'observe') as read, \
                patch.object(ui, 'item_buttons',return_value=(True,)*3) as buttons:
            panel = ui.Preview(folder=folder, capture=capture)
            def snap(cards, hand, refs=()):
                read.return_value = vision.Observation(cards,hand,90), refs
                panel.snap.click()
                self.assertIsNotNone(panel.hint, panel.detail.text())
            try:
                snap(opening, ())
                snap(rest, (11,))
                self.assertTrue(panel.board.badges)
                path, = (Path(folder)/'maps').glob('manual*.json')
                saved = path.read_bytes()
                verified = panel.game.view
                # No clear, missing survivor, distant addition, changed ordinary
                # icon, unexpected reserve and a skipped pickup respectively.
                bad = [((rest[0],replace(mark,face=5),rest[2]),(11,)),
                       (rest[1:],(11,)), (rest+(c(800,810,3),),(11,)),
                       ((replace(rest[0],face=10),*rest[1:]),(11,)),
                       (rest+(c(100,545,8,reserve=True),),(11,)), (rest,(11,2,2))]
                buttons.return_value = (False, True, True)
                for cards, hand in bad:
                    snap(cards, hand, [np.zeros((32,32,3),np.uint8)])
                    self.assertEqual(panel.summary.text(), '请重新截图')
                    self.assertIn('等待核对', panel.state.text())
                    self.assertEqual(panel.hint.progress, '已确认 1 步')
                    self.assertIsNone(panel.hint.target)
                    self.assertIsNone(panel.hint.item)
                    self.assertTrue(all(score is None for score in panel.hint.scores))
                    self.assertFalse(panel.board.badges)
                    self.assertEqual(len(panel.board.scene().items()), 1)
                    self.assertIs(panel.game.view, verified)
                    self.assertEqual(panel.game.watch.last, verified)
                    self.assertTrue(all(panel.game.inventory.available.values()))
                    self.assertFalse(panel.symbols.refs)
                    self.assertEqual(path.read_bytes(),saved)
                panel.profile.setCurrentIndex(panel.profile.findData('color'))
                self.assertEqual(panel.summary.text(), '请重新截图')
                buttons.return_value = (True,)*3
                snap(rest+(c(145,545,8),), (11,))
                self.assertEqual(panel.hint.progress,'1 步')
                self.assertTrue(panel.board.badges)
                self.assertTrue(all(ctrl.isEnabled() for ctrl in panel.controls.values()))
                self.assertEqual(capture.call_count, len(bad)+3)
            finally:
                panel.close()

    def test_redeal_blind_stack_jitter_and_two_distinct_opening_picks(self):
        c = vision.Card
        board = (c(180,450,3), c(315,450,2), c(450,450,4), c(585,450,5),
                 c(180,675,6), c(315,675,7), c(450,675,8), c(585,675,9))
        stack = c(180,540,12,blind=True)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)/'maps'
            for shift, count in ((0, 1), (7, 1), (7, 2)):
                game = ui.SnapshotSession(root, None)
                try:
                    side = (replace(stack, x=stack.x+shift),)
                    game.recommend(view=vision.Observation(board+side, (), 90))
                    if shift:
                        self.assertTrue(game.choose.history['prior'])
                    view = vision.Observation(board[count:]+side, (3,2)[:count], 90)
                    self.assertEqual(game.recommend(view=view).progress, f'{count} 步')
                finally:
                    game.close()

    def test_matching_map_waits_for_a_missing_known_reveal_before_writing(self):
        c = vision.Card
        start = (c(130,500,5), c(360,500,3), c(560,500,4))
        exposed = (*start[1:],c(175,545,7))
        with tempfile.TemporaryDirectory() as folder:
            for run in (1,2):
                session = ui.SnapshotSession(folder,None)
                try:
                    session.view = vision.Observation(start,(),90)
                    session.recommend()
                    if run==2:
                        path, = Path(folder).glob('manual*.json')
                        saved = path.read_bytes()
                        session.view = vision.Observation(start[1:],(5,),90)
                        self.assertIsNone(session.recommend().target)
                        self.assertEqual(session.choose.history['steps'],0)
                        self.assertEqual(path.read_bytes(),saved)
                    session.view = vision.Observation(exposed,(5,),90)
                    hint = session.recommend()
                    self.assertEqual(hint.progress,'1 步')
                    self.assertTrue(session.choose.history['learning'])
                    self.assertEqual(session.choose.history['prior'],run-1)
                finally:
                    session.close()

    def test_midgame_mismatch_preserves_the_last_verified_view(self):
        session = ui.SnapshotSession(None,None)
        try:
            cards = (vision.Card(200,500,5), vision.Card(410,500,7))
            session.view = vision.Observation(cards,(11,),90)
            session.recommend()
            session.view = vision.Observation((replace(cards[0],face=2),cards[1]),(11,),90)
            self.assertIsNone(session.recommend().target)
            self.assertTrue(session.choose.history['outOfSync'])
            session.view = vision.Observation(cards[1:],(11,5),90)
            self.assertEqual(session.recommend().progress,'接入后 1 步')
        finally:
            session.close()

    def test_visible_marker_sets_automatic_profile_before_first_pick(self):
        from PIL import ImageDraw
        import json
        frame = Image.new('RGB', (928, 1665), (58, 163, 140))
        frame.paste(synthetic(), (6, 10))
        draw = ImageDraw.Draw(frame)
        # An additional matching symbol with an independent frame.
        draw.rectangle((298, 728, 382, 812), fill=(248, 209, 0))
        draw.rectangle((302, 732, 378, 770), fill=(221, 245, 255))
        draw.rectangle((302, 771, 378, 808), fill=(147, 209, 222))
        draw.rectangle((299, 815, 381, 822), fill=(235, 144, 0))
        draw.ellipse((315, 745, 365, 795), fill=(224, 70, 31))
        draw.rectangle((330, 760, 350, 780), fill=(20, 38, 111))
        with tempfile.TemporaryDirectory() as folder:
            lib = symbols.SymbolLibrary(folder)
            session = ui.SnapshotSession(Path(folder)/'maps', lib)
            try:
                first = session.score(frame)
                again = session.score(frame)
                info = session.choose.history
                self.assertEqual(session.rules, 'auto')
                self.assertEqual((info['profile'], info['colorKnown'], info['steps']), ('color', 1, 0))
                tops = [c for c in first.view.cards if not c.parents]
                self.assertEqual(len(tops), 4)
                self.assertEqual(sum(c.marked for c in tops), 1)
                self.assertEqual({c.face for c in tops}, {1})
                self.assertEqual(len(lib.refs), 1)
                self.assertEqual(first.target, again.target)
                record, = (Path(folder)/'maps').glob('manual*.json')
                data = json.loads(record.read_text(encoding='utf8'))
                self.assertEqual(len(data['world']['colors']), 1)
                self.assertEqual(data['rounds'], 1)
            finally:
                session.close()

    def test_marker_requires_frame_base_and_two_tone_background(self):
        from experiments.public_rollout.screen_markers import marked_tiles
        for pitch in (81, 90, 91):
            rgb = np.zeros((180, 180, 3), np.uint8)
            center = 90
            r = round(pitch*.46)
            area = slice(center-r, center+r)
            inner = slice(center-r+4, center+r-4)
            rgb[area, area] = (248, 208, 0)
            rgb[inner, inner] = (221, 245, 255)
            rgb[center:center+r-4, inner] = (147, 209, 222)
            self.assertFalse(list(marked_tiles(rgb, pitch)))
            rgb[center+round(.50*pitch):center+round(.58*pitch), area] = (235, 144, 0)
            self.assertEqual(len(list(marked_tiles(rgb, pitch))), 1)
            for color in ((245, 255, 205), (221, 245, 255), (147, 209, 222)):
                rgb[inner, inner] = color
                self.assertFalse(list(marked_tiles(rgb, pitch)))

    def test_marker_between_rows_keeps_its_face_when_the_orange_foot_is_clipped(self):
        from experiments.public_rollout.screen_markers import marked_tiles
        for pitch in (81, 90, 92):
            center = 90
            r = round(pitch*.46)
            side = slice(center-r, center+r)
            inside = slice(center-r+4, center+r-4)
            foot = slice(center+round(.50*pitch), center+round(.59*pitch))
            for clip in (0, 1, 2):
                rgb = np.zeros((180,180,3), np.uint8)
                rgb[side,side] = (248,208,0)
                rgb[inside,inside] = (221,245,255)
                rgb[center:center+r-4,inside] = (147,209,222)
                rgb[foot,side] = (235,144,0)
                if clip:
                    rgb[foot,center:center+r] = (245,255,205)
                if clip == 2:
                    rgb[foot,center-r:center] = (147,153,123)
                    rgb[center-r:center-r+5,side] = (117,154,21)
                before = rgb.copy()
                tiles = list(marked_tiles(rgb, pitch))
                self.assertEqual(len(tiles), 1, (pitch, clip))
                self.assertLessEqual(max(abs(tiles[0][i]-center) for i in (0,1)), 2)
                self.assertTrue(np.array_equal(rgb, before))
                self.assertFalse(list(marked_tiles((rgb*.6).astype('uint8'), pitch)))
                rgb[:,center-r:center] = 0
                self.assertFalse(list(marked_tiles(rgb, pitch)))

    def test_two_framed_rows_when_the_lower_frame_hides_the_upper_foot(self):
        from experiments.public_rollout.screen_markers import marked_tiles
        for pitch in (81, 90, 92):
            center, top = 90, 75
            r = round(.46*pitch)
            side = slice(center-r, center+r)
            inside = slice(center-r+4, center+r-4)
            rgb = np.zeros((250, 180, 3), np.uint8)
            for y in (top, top+pitch):
                rgb[y-r:y+r,side] = (248,208,0)
                rgb[y-r+4:y,inside] = (221,245,255)
                rgb[y:y+r-4,inside] = (147,209,222)
            rgb[y+round(.5*pitch):y+round(.58*pitch),side] = (235,144,0)
            hits = sorted(y for x, y, _ in marked_tiles(rgb, pitch))
            self.assertEqual(len(hits), 2, (pitch, hits))
            self.assertLessEqual(abs(hits[0]-top), 2)
            self.assertLessEqual(abs(hits[1]-top-pitch), 2)
            rgb[top:top+r-4,inside] = (245,255,205)
            self.assertEqual(len(list(marked_tiles(rgb, pitch))), 1)

    def test_newly_visible_upper_frame_checks_tray_alignment_and_duplicate_captures(self):
        c = vision.Card
        rest = (c(739,348,4),c(553,533,5),c(739,578,13),c(553,764,14),
                c(418,809,7),c(739,1084,3))
        pick = c(464,576,6,marked=True)
        upper = c(464,484,2,marked=True)
        for shift, late in ((0,False), (-2,False), (0,True)):
            session = ui.SnapshotSession(None, None)
            def see(cards, hand):
                view = vision.Observation(cards, hand, 92)
                hint = session.recommend(view=view)
                return session.choose.history, hint
            try:
                hand, after = (13,9), (13,9,6)
                see((*rest,pick), hand)
                for invalid, tray in ((replace(upper,marked=False),after),
                                      (replace(upper,x=430),after), (replace(upper,y=457),after),
                                      (upper,(13,9,2))):
                    history, hint = see((*rest,invalid),tray)
                    self.assertTrue(history['outOfSync'])
                    self.assertIsNone(hint.target)
                    self.assertEqual(history['verifiedSteps'],0)
                if late:
                    history, _ = see(rest, after)
                    self.assertEqual(history['steps'],1)
                for _ in range(2):
                    history, hint = see((*rest,replace(upper,y=upper.y+shift)), after)
                    self.assertFalse(history.get('outOfSync'))
                    self.assertEqual(history['steps'],1)
                    self.assertEqual(history['colorKnown'],2)
                    self.assertIsNotNone(hint.target)
            finally:
                session.close()

    def test_shaded_neighbour_hides_top_rail_but_not_a_missing_blue_face(self):
        from experiments.public_rollout.screen_markers import marked_tiles
        for pitch in (81, 90, 92):
            center, r = 90, round(pitch*.46)
            rgb = np.zeros((180,180,3),np.uint8)
            side = slice(center-r,center+r)
            inside = slice(center-r+4,center+r-4)
            rgb[side,side] = (248,208,0)
            rgb[inside,inside] = (221,245,255)
            rgb[center:center+r-4,inside] = (147,209,222)
            rgb[center+round(.5*pitch):center+round(.58*pitch),side] = (235,144,0)
            rgb[center-pitch//2-2:center-r+7,side] = (68,98,11)
            for start in (center-r,center+r-4):
                rgb[center-13:center+13,start:start+4] = (248,246,132)
            self.assertEqual(len(list(marked_tiles(rgb,pitch))),1)
            self.assertFalse(list(marked_tiles((rgb*.6).astype('uint8'),pitch)))
            rgb[center:center+r-4,inside] = (245,255,205)
            self.assertFalse(list(marked_tiles(rgb,pitch)))

    def test_repeated_hidden_marker_keeps_scoring_and_delays_only_map_writes(self):
        c = vision.Card
        cover = c(460, 580, 9)
        marker = c(460, 534, 4, marked=True)
        a, b, d, e = (c(150,760,3), c(290,760,13), c(550,760,2), c(730,760,7))
        opening = (cover,a,b,d,e)
        with tempfile.TemporaryDirectory() as folder:
            def send(cards, hand):
                hint = session.recommend(view=vision.Observation(cards,hand,92))
                self.assertFalse(session.choose.history.get('outOfSync'))
                return hint
            session = ui.SnapshotSession(Path(folder),None)
            try:
                send(opening,())
                send((marker,a,b,d,e),(9,))
            finally:
                session.close()
            path, = Path(folder).glob('manual*.json')
            original = path.read_bytes()
            session = ui.SnapshotSession(Path(folder),None)
            try:
                send(opening,())
                send((a,b,d,e),(9,))
                self.assertEqual(send((b,d,e),(9,3)).progress,'2 步')
                self.assertEqual(path.read_bytes(),original)
                self.assertEqual(send((marker,d,e),(9,3,13)).progress,'3 步')
                self.assertNotEqual(path.read_bytes(),original)
                self.assertTrue(session.choose.history['learning'])
            finally:
                session.close()

    def learned_opening(self, folder):
        cards = tuple(vision.Card(233+135*(i%4),505+135*(i//4),1+i//3) for i in range(12))
        old = ui.SnapshotSession(Path(folder)/'maps',None)
        try:
            for i in range(10):
                old.view = vision.Observation(cards[i:],(i//3+1,)*(i%3),90)
                self.assertEqual(old.recommend().progress, f'{i} 步')
        finally:
            old.close()
        return cards

    def test_daily_first_round_uses_visible_corners_and_accepts_two_picks(self):
        c = vision.Card
        top = (c(360,450,2), c(360,540,1), c(585,540,1), c(720,540,1),
               c(360,630,3), c(225,810,2), c(585,810,3), c(720,810,4))
        dim = (c(315,495,5,(0,1)), c(405,495,6,(0,1)),
               c(315,585,7,(1,4)), c(405,585,8,(1,4)))
        start = vision.Observation(top+dim, (), 90)
        after = vision.Observation(
            (c(315,495,5), c(405,495,6))+top[2:]+
            (c(315,585,7,(4,)), c(405,585,8,(4,))), (1,2), 90)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'maps'
            session = ui.SnapshotSession(path, None)
            try:
                self.assertEqual(session.recommend(view=start).target, top[1])
                self.assertEqual(session.choose.history['prior'], 0)
                self.assertEqual(session.choose.history['sequence'], [1,0])
                self.assertEqual(session.recommend(view=after).progress, '2 步')
                self.assertEqual(session.choose.history['accepted'], 2)
            finally:
                session.close()
            resumed = ui.SnapshotSession(path, None)
            try:
                self.assertEqual(resumed.recommend(view=after).progress, '2 步')
                self.assertIn('restoredItems', resumed.choose.history)
            finally:
                resumed.close()

    def test_batch_first_pick_exposes_only_one_of_two_predicted_tops(self):
        c = vision.Card
        top = (c(360,270,2), c(360,540,1), c(585,540,1), c(720,540,1),
               c(360,630,3), c(225,810,2), c(585,810,3), c(720,810,4))
        dim = (c(315,495,5,(1,)), c(405,495,6,(1,)),
               c(315,585,7,(1,4)), c(405,585,8,(1,4)))
        after = top[:1]+(c(315,495,5),)+top[2:4]+top[5:]+(c(315,585,7), c(405,585,8))
        with tempfile.TemporaryDirectory() as folder:
            session = ui.SnapshotSession(Path(folder)/'maps', None)
            try:
                session.recommend(view=vision.Observation(top+dim, (), 90))
                self.assertEqual(session.choose.history['sequence'], [1, 4])
                session.recommend(view=vision.Observation(after[1:], (1,3), 90))
                self.assertTrue(session.choose.history['outOfSync'])
                result = session.recommend(view=vision.Observation(after, (1,3), 90))
                self.assertEqual(result.progress, '2 步')
                self.assertEqual(session.choose.history['accepted'], 2)
            finally:
                session.close()

    def test_inference_does_not_cross_a_single_corner_or_a_special_profile(self):
        c = vision.Card
        tops = (c(360,450,2), c(360,540,1), c(585,540,1), c(720,540,1),
                c(360,630,3), c(225,810,2), c(585,810,3), c(720,810,4))
        dim = (c(315,495,5,(0,1)), c(405,495,6,(0,1)),
               c(315,585,7,(1,4)), c(405,585,8,(1,4)))
        for profile in ('auto', 'world', 'color', 'gold'):
            with self.subTest(profile=profile), tempfile.TemporaryDirectory() as folder:
                session = ui.SnapshotSession(Path(folder)/'maps', None)
                try:
                    session.rules = profile
                    cards = tops+(dim[:1] if profile=='auto' else dim)
                    session.recommend(view=vision.Observation(cards, (), 90))
                    self.assertFalse(session.choose.history.get('sequence'))
                finally:
                    session.close()

    def test_batch_reads_pixels_and_resumes_before_the_last_pick(self):
        blank, source = patterned(0, 0), patterned(0, 4)
        icons = [source.crop((193+135*i, 403, 277+135*i, 487)) for i in range(4)]
        tiles, hand = list(range(12)), []

        def capture():
            img = blank.copy()
            for j in tiles:
                img.paste(icons[j//3], (193+(j%4)*135, 403+(j//4)*135))
            for t, face in enumerate(hand):
                img.paste(icons[face].resize((112,112)), (64+t*113,1292))
            return img

        def remove(tile):
            tiles.remove(tile)
            hand.append(tile//3)
            if hand.count(tile//3) == 3:
                hand[:] = [face for face in hand if face != tile//3]

        with tempfile.TemporaryDirectory() as folder:
            panel = ui.Preview(folder=folder, capture=capture)
            try:
                for i in range(12):
                    panel.snap.click()
                    self.assertEqual(panel.hint.progress, f'{i} 步')
                    remove(i)
            finally:
                panel.close()
            tiles[:] = range(12)
            for attempts in ((0,3,2,1,0), (0,3)):
                panel = ui.Preview(folder=folder, capture=capture)
                try:
                    for count in attempts:
                        if count:
                            history = panel.game.choose.history
                            order = history.get('sequence') or [panel.hint.view.cards.index(panel.hint.target)]
                            self.assertGreaterEqual(len(order), count)
                            for j in [tiles[n] for n in order[:count]]:
                                remove(j)
                        panel.snap.click()
                        self.assertIsNotNone(panel.hint, panel.detail.text())
                        self.assertEqual(panel.hint.progress, f'{12-len(tiles)} 步')
                finally:
                    panel.close()
            self.assertEqual(len(tiles), 3)

    def test_batch_preview_toggle_partial_and_undo(self):
        import json
        with tempfile.TemporaryDirectory() as folder, patch.object(ui,'observe') as read, \
                patch.object(ui,'item_buttons',return_value=(True,)*3) as buttons:
            cards = self.learned_opening(folder)
            panel = ui.Preview(folder=folder,capture=Mock(side_effect=synthetic))
            def snap(board,tray):
                read.return_value = vision.Observation(board,tray,90), []
                panel.snap.click()
                self.assertIsNotNone(panel.hint,panel.detail.text())
            try:
                snap(cards,())
                self.assertEqual(panel.game.choose.history['sequence'],[0,1,2])
                self.assertEqual(len(panel.board.numbers),3)
                panel.board.show_scores(1)
                self.assertTrue(all(n.isVisible() for n in panel.board.numbers))
                panel.batch.click()
                self.assertFalse(panel.board.numbers)
                self.assertEqual(panel.hint.target,cards[0])
                panel.batch.click()
                self.assertEqual(len(panel.board.numbers),3)
                panel.capture.assert_called_once()
                self.assertEqual(panel.hint.progress,'0 步')
                snap(cards[2:],(1,1))
                self.assertEqual(panel.game.choose.history['accepted'],2)
                self.assertEqual(panel.hint.progress,'2 步')
                self.assertEqual(panel.game.inventory.before_pick.tray,(1,))
                self.assertEqual(panel.game.inventory.undo_face,1)
                snap(cards[2:],(1,1))
                self.assertEqual(panel.hint.progress,'2 步')
                buttons.return_value=(True,False,True)
                snap(cards[1:],(1,))
                self.assertEqual(panel.hint.progress,'1 步')
                self.assertEqual(panel.game.inventory.used,{'undo'})
                path=Path(folder)/'maps'/'round-v1.json'
                self.assertEqual(json.loads(path.read_text())['steps'],1)
            finally:
                panel.close()

    def test_batch_rejects_unrelated_changes_then_accepts_original_triple(self):
        import json
        with tempfile.TemporaryDirectory() as folder:
            cards=self.learned_opening(folder)
            root=Path(folder)/'maps'
            game=ui.SnapshotSession(root,None)
            try:
                game.view=vision.Observation(cards,(),90)
                game.recommend()
                self.assertEqual(game.choose.history['sequence'],[0,1,2])
                paths=list(root.glob('*.json'))
                saved=[p.read_bytes() for p in paths]
                # The proposed two picks fit the tray, another top vanished too.
                game.view=vision.Observation(cards[2:-1],(1,1),90)
                self.assertIsNone(game.recommend().target)
                self.assertTrue(game.choose.history['outOfSync'])
                self.assertEqual(saved,[p.read_bytes() for p in paths])
                game.view=vision.Observation(cards[3:],(),90)
                self.assertEqual(game.recommend().progress,'3 步')
                self.assertEqual(game.choose.history['accepted'],3)
                log=json.loads((root/'round-v1.json').read_text())
                self.assertEqual([e['tray'] for e in log['events']],[[],[1],[1,1],[]])
            finally:
                game.close()

    def test_batch_recovers_top_revealed_by_first_pick_of_triple(self):
        with tempfile.TemporaryDirectory() as folder:
            cards = self.learned_opening(folder)
            root = Path(folder)/'maps'
            extras = (vision.Card(cards[0].x-45, cards[0].y, 8),
                      vision.Card(cards[0].x+45, cards[0].y, 5))
            final = vision.Observation(cards[3:]+extras, (), 90)
            game = ui.SnapshotSession(root, None)
            try:
                game.recommend(view=vision.Observation(cards, (), 90))
                self.assertEqual(game.choose.history['sequence'], [0, 1, 2])
                unrelated = vision.Observation(cards[3:-1]+extras, (), 90)
                game.recommend(view=unrelated)
                self.assertTrue(game.choose.history['outOfSync'])
                self.assertEqual(game.recommend(view=final).progress, '3 步')
                self.assertEqual(game.choose.history['accepted'], 3)
                self.assertEqual(game.recommend(view=final).progress, '3 步')
            finally:
                game.close()
            resumed = ui.SnapshotSession(root, None)
            try:
                self.assertEqual(resumed.recommend(view=final).progress, '3 步')
                self.assertIn('restoredItems', resumed.choose.history)
            finally:
                resumed.close()

    def test_batch_restart_before_and_after_triple(self):
        with tempfile.TemporaryDirectory() as folder:
            cards=self.learned_opening(folder)
            for n in (0,3,3,6):
                game=ui.SnapshotSession(Path(folder)/'maps',None)
                try:
                    game.view=vision.Observation(cards[n:],(),90)
                    self.assertEqual(game.recommend().progress,f'{n} 步')
                    if n:
                        self.assertTrue(game.choose.history.get('restoredItems'))
                    self.assertEqual(game.choose.history['prior'],1)
                finally:
                    game.close()

    def test_batch_does_not_force_a_single_different_pick(self):
        with tempfile.TemporaryDirectory() as folder:
            cards=self.learned_opening(folder)
            game=ui.SnapshotSession(Path(folder)/'maps',None)
            try:
                game.view=vision.Observation(cards,(),90)
                game.recommend()
                self.assertEqual(len(game.choose.history['sequence']),3)
                game.view=vision.Observation(cards[:-1],(4,),90)
                self.assertEqual(game.recommend().progress,'1 步')
                self.assertFalse(game.choose.history.get('accepted'))
                self.assertEqual(game.inventory.used,set())
            finally:
                game.close()

    def test_pick_confirmation_restart_and_isolated_preview(self):
        from PySide6.QtCore import Qt
        from PySide6.QtTest import QTest
        import json
        c = vision.Card
        cards = (c(225,490,3), c(455,490,3), c(680,490,4), c(360,790,8))
        with tempfile.TemporaryDirectory() as folder, patch.object(ui,'observe') as read, \
                patch.object(ui,'item_buttons',return_value=(True,)*3):
            saved=Path(folder)/'maps'/'round-v1.json'
            def snap(board,hand):
                read.return_value=vision.Observation(board,hand,92), []
                panel.snap.click()
                self.assertIsNotNone(panel.hint,panel.detail.text())
            panel=ui.Preview(folder=folder,capture=synthetic)
            panel.show()
            self.app.processEvents()
            try:
                snap(cards,())
                panel.correct('revive', False)
                initial=saved.read_bytes()
                snap(cards,(3,))
                self.assertEqual(len(panel.board.candidates),2)
                self.assertIsNone(panel.hint.target)
                panel.confirm_repeat(3)
                self.assertEqual(saved.read_bytes(),initial)
                point=panel.board.mapFromScene(panel.board.candidates[1][0].center())
                QTest.mouseClick(panel.board.viewport(),Qt.MouseButton.LeftButton,pos=point)
                self.assertEqual(panel.hint.progress,'1 步')
                self.assertFalse(panel.board.candidates)
                self.assertFalse(panel.game.inventory.available['revive'])
                self.assertEqual(json.loads(saved.read_text())['events'][-1]['confirmPick'],1)
                before=saved.read_bytes()
                snap(cards,(3,4,8))
                self.assertEqual(panel.summary.text(),'请重新截图')
                panel.once.click()
                self.assertIsNotNone(panel.file_session)
                self.assertIsNotNone(panel.hint.target)
                self.assertEqual(saved.read_bytes(),before)
                self.assertEqual(panel.game.view.tray,(3,))
                snap(cards,(3,4,8))
                panel.resume_here.click()
                self.assertEqual(panel.hint.progress,'接入后 0 步')
                self.assertFalse(panel.game.inventory.available['revive'])
                snap(cards[:-1],(3,4,8,8))
                self.assertEqual(panel.hint.progress,'接入后 1 步')
                self.assertEqual(saved.read_bytes(),before)
            finally:
                panel.close()
            panel=ui.Preview(folder=folder,capture=synthetic)
            try:
                snap(cards,(3,))
                self.assertIn('已恢复本局',panel.detail.text())
                self.assertEqual(panel.hint.progress,'1 步')
                self.assertEqual(panel.game.inventory.used,{'revive'})
                snap(cards[:-1],(3,8))
                self.assertEqual(panel.hint.progress,'2 步')
                snap(cards[:-1],(3,8))
                self.assertEqual(panel.hint.progress,'2 步')
                path, = (Path(folder)/'maps').glob('manual*.json')
                self.assertEqual(json.loads(path.read_text())['rounds'],1)
            finally:
                panel.close()

    def test_data_follows_launcher_and_survives_relocation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            tool = root / '截图 工具'
            tool.mkdir()
            with patch.object(sys, 'argv', [str(tool / 'picture_hint.py')]):
                panel = ui.Preview()
                try:
                    self.assertEqual(panel.symbols.path, tool / 'data' / 'symbols-v1.bin')
                    self.assertEqual(panel.game.folder, tool / 'data' / 'maps')
                    panel.display(synthetic(), imported=True)
                    self.assertTrue(panel.symbols.path.is_file())
                finally:
                    panel.close()
            moved = tool.rename(root / 'portable')
            with patch.object(sys, 'argv', [str(moved / 'main.py')]):
                panel = ui.Preview()
                try:
                    self.assertEqual(len(panel.symbols.refs), 1)
                    self.assertEqual(panel.game.folder, moved / 'data' / 'maps')
                finally:
                    panel.close()

    def scaled_board(self, occupied=0):
        from PIL import ImageDraw
        frame = patterned(0, 8)
        refs = symbols._extend(frame, [])
        draw = ImageDraw.Draw(frame)
        draw.rounded_rectangle((46,1274,869,1443), 14, fill=(105,101,96))
        draw.rectangle((64,1292,851,1403), fill=(85,81,77))
        for i in range(occupied):
            tile = Image.fromarray((refs[i]/.6).astype(np.uint8)).resize((112,112))
            frame.paste(tile, (round(64+788*i/7),1292))
        for x in (192, 458, 724):
            draw.rectangle((x-68,1518,x+68,1619), fill=(35,158,240))
        return frame, refs

    def test_green_tray_alignment_and_occupancy_across_client_sizes(self):
        frame, refs = self.scaled_board(7)
        reader = TrayReader(range(1, 9), refs)
        for size, (left, top, right, bottom) in _STRIPS.items():
            for shift in (-6, 1):
                box = left, top + shift, right, bottom + shift
                image = Image.new('RGB', size, (195, 254, 139))
                image.paste((124, 205, 36), (left, box[1] - 12, right, box[1]))
                image.paste((87, 168, 28), box)
                for n in range(8):
                    with self.subTest(size=size, shift=shift, n=n):
                        if n:
                            a = round(left + (right-left)*(n-1)/7)
                            b = round(left + (right-left)*n/7)
                            tile = Image.fromarray((refs[n-1]/.6).astype(np.uint8))
                            image.paste(tile.resize((b-a, bottom-top)), (a, box[1]))
                        self.assertEqual(green_tray_box(image), box)
                        self.assertEqual(reader.read(image), tuple(range(1, n+1)))
        self.assertIsNone(green_tray_box(frame))
        self.assertEqual(reader.read(frame), tuple(range(1, 8)))

    def test_green_tray_learns_an_icon_missing_on_board_and_rejects_gaps(self):
        frame, refs = self.scaled_board()
        ref = symbols._extend(patterned(12, 13), [])[0]
        tile = Image.fromarray((ref/.6).astype(np.uint8)).resize((112, 112))
        frame.paste((124, 205, 36), (64, 1274, 852, 1286))
        frame.paste((87, 168, 28), (64, 1286, 852, 1398))
        frame.paste(tile, (64, 1286))
        view, learned = symbols.observe(frame, [])
        self.assertEqual(len(view.tray), 1)
        self.assertTrue(symbols._same_face(learned[view.tray[0]-1], ref))
        reader = TrayReader(range(1, len(learned)+1), learned)
        frame.paste(tile, (289, 1286))
        self.assertIsNone(reader.read(frame))
        for color in ((90, 174, 177), (200, 237, 105), (0, 0, 0)):
            frame.paste(color, (64, 1286, 852, 1398))
            self.assertIsNone(reader.read(frame))

    def test_scaled_clients_with_occupied_tray_and_controls(self):
        for n in (0, 1, 3, 6):
            source, refs = self.scaled_board(n)
            for size in ((936,1673), (458,827), (720,1299), (1374,2480), (1832,3306)):
                with self.subTest(n=n, size=size):
                    image = source.resize(size, Image.Resampling.LANCZOS)
                    view, _ = symbols.observe(image, refs)
                    self.assertEqual(view.tray, tuple(range(1,n+1)))
                    self.assertEqual(len([c for c in view.cards if not c.parents]), 8)
                    self.assertEqual(ui.item_buttons(ui.fit_frame(image)), (True,)*3)

    def test_scaled_window_switch_and_import_keep_annotations_and_progress(self):
        source, _ = self.scaled_board()
        with tempfile.TemporaryDirectory() as folder:
            panel = ui.Preview(folder=folder, capture=lambda:frame)
            try:
                for size in ((458,827), (916,1653), (1374,2480), (458,827)):
                    frame = source.resize(size, Image.Resampling.LANCZOS)
                    panel.snap.click()
                    self.assertIsNotNone(panel.hint, panel.detail.text())
                    self.assertIsNotNone(panel.hint.target)
                    self.assertEqual(panel.hint.progress, '0 步')
                    self.assertEqual(len(panel.board.badges), 8)
                    self.assertEqual(len(panel.symbols.refs), 8)
                    self.assertIn(f'{size[0]}×{size[1]}', panel.stamp.text())
                    self.assertEqual(panel.board.scene().width(), panel.frame.width)
                    self.assertEqual(panel.board.scene().height(), panel.frame.height)
                    self.assertLess(abs(panel.board.badges[0].x()-panel.hint.target.x), 1)
                before = panel.game.view
                photo = Path(folder)/'portrait.png'
                frame.save(photo)
                panel.show_picture(photo)
                self.assertIsNotNone(panel.hint.target)
                self.assertIs(panel.game.view, before)
                self.assertTrue(panel.file_session)
            finally:
                panel.close()

    def test_tray_anchor_with_vertical_margins_and_invalid_frames(self):
        board, refs = self.scaled_board(3)
        padded = Image.new('RGB', (916,1853), (252,252,252))
        padded.paste(board,(0,200))
        view, _ = symbols.observe(padded, refs)
        self.assertEqual(view.tray, (1,2,3))
        self.assertEqual(len([c for c in view.cards if not c.parents]), 8)
        for size in ((1200,700), (180,360), (936,1673)):
            with self.assertRaises(ValueError):
                ui.fit_frame(Image.new('RGB', size, (58,163,140)))
        with tempfile.TemporaryDirectory() as folder:
            panel = ui.Preview(folder=folder, capture=lambda:frame)
            try:
                frame = board.resize((458,827))
                panel.snap.click()
                self.assertIsNotNone(panel.hint)
                before = panel.game.view
                frame = Image.new('RGB', (458,827), (58,163,140))
                panel.snap.click()
                self.assertIsNone(panel.hint)
                self.assertFalse(panel.board.numbers)
                self.assertEqual(len(panel.board.scene().items()), 0)
                self.assertIs(panel.game.view, before)
            finally:
                panel.close()

    def test_miniature_cannot_fill_the_template_library(self):
        refs = symbols._extend(patterned(0,16), [])
        mini = np.full_like(refs[0], (147,153,123))
        mini[9:23,9:23] = np.asarray(Image.fromarray(refs[0]).resize((14,14), Image.Resampling.BOX))
        self.assertFalse(symbols._intact(mini))
        with tempfile.TemporaryDirectory() as folder:
            saved = symbols.SymbolLibrary(folder)
            raw = np.stack([*refs[:15],mini]).tobytes()
            saved.path.write_bytes(symbols.MAGIC+sha256(raw).digest()+raw)
            repaired = symbols.SymbolLibrary(folder)
            self.assertEqual(len(repaired.refs),15)
            self.assertTrue(repaired.dirty)
            view, updated = symbols.observe(patterned(0,16),repaired.refs)
            self.assertEqual(len(view.cards),16)
            repaired.accept(updated)
            np.testing.assert_array_equal(symbols.SymbolLibrary(folder).refs,refs)

    def test_capture_closed_even_on_failure(self):
        win = Mock(title=ui.TITLE, width=916, height=1653)
        desk = Mock()
        desk.list_windows.return_value = [win]
        with patch.object(ui, 'WgcWindowCapture') as source, patch.object(ui, 'Win32WindowReader', return_value=desk):
            shot = ui.capture_once()
            self.assertIs(shot, desk.capture_client.return_value)
            desk.capture_client.assert_called_once_with(win)
            source.return_value.close.assert_called_once()
            desk.capture_client.side_effect = ui.DesktopWindowsError('not available')
            with self.assertRaises(ValueError):
                ui.capture_once()
            self.assertEqual(source.return_value.close.call_count, 2)
            desk.list_windows.return_value = [win, win]
            with self.assertRaises(ValueError):
                ui.capture_once()
            self.assertEqual(desk.capture_client.call_count, 2)
            self.assertEqual(source.return_value.close.call_count, 3)

    def test_only_explicit_capture_reads_a_window(self):
        with tempfile.TemporaryDirectory() as folder:
            frame = synthetic()
            capture = Mock(return_value=frame)
            panel = ui.Preview(capture=capture, folder=folder)
            try:
                panel.show()
                self.app.processEvents()
                capture.assert_not_called()
                panel.snap.click()
                capture.assert_called_once_with()
                self.assertIsNotNone(panel.hint, panel.detail.text())
                self.assertIsNotNone(panel.hint.target)
                first = panel.hint.target
                self.assertEqual(len(panel.board.badges), 3)
                for limit, shown in ((1, 1), (0, 3), (3, 3)):
                    panel.score_range.group.button(limit).click()
                    self.assertEqual(sum(b.isVisible() for b in panel.board.badges), shown)
                panel.resize(730, 684)
                panel.zoom.click()
                panel.new_game.click()
                panel.controls['shuffle'].click()
                self.app.processEvents()
                self.assertEqual(panel.hint.target, first)
                capture.assert_called_once_with()
                panel.snap.click()
                self.assertEqual(capture.call_count, 2)
                self.assertTrue(panel.game.watch.waiting)
                self.assertFalse(panel.game.inventory.available['shuffle'])
                self.assertIn('0 步', panel.steps)
                photo = Path(folder) / 'test.png'
                frame.save(photo)
                panel.show_picture(photo)
                self.assertIsNotNone(panel.hint)
                self.assertFalse(panel.game.inventory.available['shuffle'])
                self.assertEqual(capture.call_count, 2)
                self.assertFalse([w for w in QApplication.topLevelWidgets() if w.isVisible() and w is not panel])
                capture.return_value = Image.new('RGB', frame.size)
                panel.snap.click()
                self.assertIsNone(panel.hint)
                self.assertFalse(panel.board.badges)
                self.assertEqual(len(panel.board.scene().items()), 1)
                self.assertEqual(list(Path(folder).rglob('*.png')), [photo])
            finally:
                panel.close()

    def test_strategy_switch_reuses_the_current_frame_and_keeps_sessions_separate(self):
        with tempfile.TemporaryDirectory() as folder:
            capture = Mock(return_value=synthetic())
            panel = ui.Preview(folder=folder, capture=capture)
            try:
                panel.snap.click()
                self.assertIsNotNone(panel.hint, panel.detail.text())
                self.assertEqual(panel.game.choose.history['profile'], 'learning')
                for key in ('ordinary', 'world', 'color', 'gold', 'auto'):
                    panel.profile.setCurrentIndex(panel.profile.findData(key))
                    self.assertIsNotNone(panel.hint, panel.detail.text())
                    history = panel.game.choose.history
                    self.assertEqual(history['profile'], 'learning' if key == 'auto' else key)
                    self.assertEqual((history['steps'], history['collected']), (0, 0))
                panel.display(synthetic(), imported=True)
                panel.profile.setCurrentIndex(panel.profile.findData('world'))
                self.assertEqual(panel.file_session.choose.history['profile'], 'world')
                self.assertEqual(panel.game.choose.history['profile'], 'learning')
                capture.assert_called_once_with()
                panel.snap.click()
                self.assertEqual(panel.game.choose.history['profile'], 'world')
                self.assertEqual(panel.game.choose.history['steps'], 0)
                self.assertEqual(capture.call_count, 2)
            finally:
                panel.close()

    def test_tray_guard_waits_for_all_four_resources_and_keeps_the_confirmed_history(self):
        c = vision.Card
        cards = [c(460,610,6), c(370,610,7), c(550,610,8), c(460,520,9), c(460,700,10),
                 c(280,610,11), c(640,610,12), c(190,970,5), c(730,970,5),
                 c(415,565,13,(0,1,3)), c(505,565,14,(0,2,3)), c(415,655,15,(0,1,4)),
                 c(505,655,16,(0,2,4)), c(460,970,5), c(190,430,1), c(730,430,2),
                 c(190,790,3), c(730,790,4)]
        with tempfile.TemporaryDirectory() as folder:
            session = ui.SnapshotSession(Path(folder), None)
            try:
                tray = ()
                for step in range(5):
                    session.view = vision.Observation(tuple(cards), tray, 90)
                    session.inventory.observe(session.view, (True,)*3)
                    hint = session.recommend()
                    self.assertEqual(session.choose.history['steps'], step)
                    self.assertFalse(session.choose.history['checked'])
                    if step == 4:
                        self.assertEqual(hint.target.face, 13)
                        break
                    self.assertEqual(hint.target.face, 6+step)
                    tray = (*tray, hint.target.face)
                    j = cards.index(hint.target)
                    cards = [replace(card, parents=tuple(p-int(p>j) for p in card.parents if p != j))
                             for i, card in enumerate(cards) if i != j]
                for mask in reversed(range(16)):
                    session.inventory.available = {k: bool(mask & (1<<i)) for i,k in enumerate(ui.ITEMS)}
                    hint = session.recommend()
                    history = session.choose.history
                    self.assertEqual(history['steps'], 4)
                    self.assertEqual(history['checked'], mask == 0)
                    if mask:
                        self.assertFalse(history['rerouted'])
                self.assertTrue(history['rerouted'])
                self.assertEqual(hint.target.face, 5)
                self.assertIsNotNone(hint.scores[session.view.cards.index(hint.target)])
                self.assertIsNone(hint.scores[next(i for i, card in enumerate(cards) if card.face == 13)])
            finally:
                session.close()

    def test_tenth_flash_does_not_hide_an_immediate_clear(self):
        c = vision.Card
        timers = tuple(Lightning(200+108*(i%5), 400+108*(i//5), 17, gold=4) for i in range(10))
        picks = tuple(c(200+108*(i%5), 700+108*(i//5), 1+i//2) for i in range(6))
        triple = c(524, 938, 1)
        session = ui.SnapshotSession(None, None)
        try:
            session.inventory.available['revive'] = False
            for i in range(10):
                session.recommend(view=vision.Observation(
                    timers[i:]+picks+(triple,), (17,)*(i%3), 92), counter=True)
            for i in range(1,7):
                tray = tuple(p.face for p in picks[:i])
                hint = session.recommend(view=vision.Observation(
                    timers[9:]+picks[i:]+(triple,), tray, 92), counter=True)
            self.assertEqual(session.choose.history['collected'], 9)
            self.assertEqual(hint.target, triple)
            self.assertIsNone(hint.item)
        finally:
            session.close()

    def test_reward_can_expose_another_flash_one_stack_step_away(self):
        c = vision.Card
        timers = tuple(Lightning(200+108*(i%5), 400+108*(i//5), 17, gold=3) for i in range(9))
        top = Lightning(220, 740, 17, gold=1, blind=True)
        tail = Lightning(231, 740, 17, gold=0, blind=True)
        rest = tuple(c(380+i*108, 850, 1+i) for i in range(4))
        game = ui.SnapshotSession(None,None)
        try:
            for i in range(10):
                game.recommend(view=vision.Observation(
                    timers[i:]+(top,)+rest, (17,)*(i%3), 92), counter=True)
            game.recommend(view=vision.Observation((tail,)+rest, (), 92), counter=True)
            self.assertEqual(game.choose.history['collected'],10)
            self.assertTrue(game.choose.history['paid'])
        finally:
            game.close()

    def test_turning_stack_recognizes_flash_only_with_a_blue_seam(self):
        from experiments.public_rollout.blind_rims import read_stack
        rgb = np.full((720, 840, 3), (65, 166, 142), dtype=np.uint8)
        for i in range(5):
            y = 396 - 54 - 12*i
            rgb[y-4:y+4, 372:468] = (147, 153, 123)
        for i in range(4):
            x = 420 - 54 - 12*i
            rgb[288:384, x-4:x+4] = (147, 153, 123)
        x = 420 - 54 - 12*2
        rgb[288:384, x-4:x+4] = (43, 153, 0)
        for blue in (False, True):
            if blue:
                rgb[288:384, x-6:x-4] = (13, 40, 89)
            for n in range(4):
                image = np.rot90(rgb, n)
                px, py = ((420,396),(396,419),(419,323),(323,420))[n]
                result = read_stack(image, px, py, 96)
                if blue:
                    self.assertEqual((result['remaining'],result['bolts']), (10,[9]))
                else:
                    self.assertFalse(result and result['bolts'])

    def test_stack_memory_keeps_geometry_without_flash_between_games(self):
        import json
        c = vision.Card
        stack = dict(remaining=4, path=[[0,0],[0,-1],[0,-2],[1,-2]], bolts=[2])
        top = vision.StackCard(181, 410, 1, blind=True, rim=None, stack=stack)
        others = tuple(c(310+108*(i%4), 512+108*(i//4), i+2) for i in range(12))
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)/'maps'
            game=ui.SnapshotSession(root, None)
            try:
                game.recommend(view=vision.Observation((top, *others), (), 92), counter=True)
                self.assertEqual(game.choose.history['visibleStacks'][0]['bolt'], 2)
                file,=root.glob('manual-v1-*.json')
                saved=json.loads(file.read_bytes())
                self.assertEqual(saved['world']['stacks'][0]['path'],stack['path'])
                self.assertNotIn('bolts',file.read_text())
                self.assertEqual(game.choose.history['collected'],0)
                view=vision.Observation((Lightning(181,399,17,blind=True,gold=4), *others), (1,), 92)
                game.recommend(view=view, counter=True)
                self.assertEqual(game.choose.history['visibleStacks'][0]['remaining'],3)
            finally:
                game.close()
            new=ui.SnapshotSession(root,None)
            try:
                other=vision.Observation((c(181,410,6,blind=True), *others), (), 92)
                new.recommend(view=other, counter=True)
                r=new.choose.history['visibleStacks'][0]
                self.assertEqual((r['remaining'],r['bolt'],r['measured']), (4,None,False))
            finally:
                new.close()

    def test_bonus_restores_separate_run_without_changing_confirmed_geometry(self):
        timers=tuple(Lightning(200+108*(i%5),400+108*(i//5),17,gold=4) for i in range(10))
        rest=tuple(vision.Card(200+108*(i%5),750+108*(i//5),1+i//3) for i in range(9))
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)/'maps'
            session=ui.SnapshotSession(root,None)
            try:
                for step in range(10):
                    view=vision.Observation(timers[step:]+rest,(17,)*(step%3),92)
                    session.recommend(view=view,counter=True)
                    self.assertEqual(session.choose.history['collected'],step)
                file,=root.glob('manual-v1-*.json')
                before=file.read_bytes()
                session.recommend(view=vision.Observation(rest,(),92),counter=True)
                self.assertTrue(session.choose.history['paid'])
                after=vision.Observation(rest[1:],(1,),92)
                self.assertEqual(session.recommend(view=after,counter=True).progress,'11 步')
                import json
                report=json.loads(file.read_bytes())
                old=json.loads(before)
                for key in ('nodes','corners','reveals','anchor','rounds'):
                    self.assertEqual(report.get(key),old.get(key))
                self.assertNotIn('layout',report)
                self.assertEqual(len(report['world']['runs'][0]),11)
                saved=file.read_bytes()
            finally:
                session.close()
            resumed=ui.SnapshotSession(root,None)
            try:
                self.assertEqual(resumed.recommend(view=after,counter=True).progress,'11 步')
                self.assertIn('restoredItems',resumed.choose.history)
                self.assertTrue(resumed.choose.history['paid'])
                self.assertEqual(file.read_bytes(),saved)
            finally:
                resumed.close()

    def test_lightning_on_pale_and_dark_green_tiles_ignores_disconnected_yellow(self):
        from experiments.public_rollout import screen_lightning as lightning
        empty = vision.Observation((), (), 96)
        # A synthetic tapered shape with a wide middle and separate yellow flecks.
        mask = np.zeros((60, 40), dtype=bool)
        for y in range(27):
            mask[y, 29-y:40-y] = True
        mask[27:33] = True
        mask |= mask[::-1, ::-1].copy()
        mask[5, :14] = True
        for color in ((244, 255, 193), (75, 195, 0)):
            pixels = np.full((96, 96, 3), color, dtype=np.uint8)
            pixels[18:78, 28:68][mask] = (255, 240, 50)
            frame = Image.new('RGB', (916, 1653), (58, 163, 140))
            frame.paste(Image.fromarray(pixels), (300, 460))
            top, = lightning.observe_lightning(frame, empty).cards
            self.assertEqual((top.face, top.gold), (17, 0))
            frame.paste(Image.fromarray((pixels*.6).astype(np.uint8)), (300, 460))
            self.assertFalse(lightning.observe_lightning(frame, empty).cards)

    def test_lightning_stack_rims_in_all_four_directions(self):
        from experiments.public_rollout import screen_lightning as lightning
        empty = vision.Observation((), (), 96)
        # Simulate the detected symbol centre. Only edge and timer pixels
        # are needed, no template or game image.
        for rotation in range(4):
            for stripes in (0, 1, 3):
                pixels = np.full((192, 192, 3), (58, 163, 140), dtype=np.uint8)
                pixels[50:142, 50:142] = (60, 240, 10)
                for off in range(stripes):
                    start = 146 + 12*off
                    pixels[52:140, start:start+8] = (147, 153, 123)
                frame = Image.new('RGB', (916, 1653), (58, 163, 140))
                frame.paste(Image.fromarray(np.rot90(pixels, rotation)), (264, 360))
                with patch.object(lightning, '_symbols', return_value=[(296, 176)]):
                    board = lightning.observe_lightning(frame, empty)
                self.assertEqual(len(board.cards), 1)
                top = board.cards[0]
                self.assertEqual((top.face, top.gold, top.blind), (17, 4, stripes == 3))

    def test_lightning_stack_with_fading_edges_matches_only_a_known_site(self):
        c = vision.Card
        others = tuple(c(233+135*(i%4), 505+135*(i//4), i+1) for i in range(1, 12))
        def view(top, tray):
            return vision.Observation((top, *others), tray, 90)
        start = view(c(233, 505, 1, blind=True), ())
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)/'maps'
            old = ui.SnapshotSession(root, None)
            try:
                old.recommend(view=start)
                old.recommend(view=view(c(233, 494, 2, blind=True), (1,)))
                old.recommend(view=view(c(233, 483, 3, blind=True), (1, 2)))
                self.assertEqual(old.choose.history['steps'], 2)
            finally:
                old.close()
            session = ui.SnapshotSession(root, None)
            try:
                session.recommend(view=start, counter=True)
                self.assertTrue(session.choose.history['prior'])
                saved = {p: p.read_bytes() for p in root.glob('*.json')}
                wrong = view(Lightning(244, 505, 17, gold=4), (1,))
                self.assertIsNone(session.recommend(view=wrong, counter=True).target)
                self.assertTrue(session.choose.history['outOfSync'])
                self.assertEqual(saved, {p: p.read_bytes() for p in root.glob('*.json')})
                timer = view(Lightning(233, 494, 17, gold=4), (1,))
                self.assertEqual(session.recommend(view=timer, counter=True).progress, '1 步')
                last = view(c(233, 483, 4), (1, 17))
                self.assertEqual(session.recommend(view=last, counter=True).progress, '2 步')
                self.assertEqual(session.choose.history['collected'], 1)
            finally:
                session.close()
            resumed = ui.SnapshotSession(root, None)
            try:
                self.assertEqual(resumed.recommend(view=last, counter=True).progress, '2 步')
                self.assertIn('restoredItems', resumed.choose.history)
                self.assertEqual(resumed.choose.history['collected'], 1)
            finally:
                resumed.close()

    def test_counter_starts_gold_before_any_lightning_tile(self):
        from PIL import ImageDraw
        frame = patterned(0, 6)
        draw = ImageDraw.Draw(frame)
        draw.rectangle((200, 200, 370, 255), fill='black')
        for l, r in ((240, 253), (285, 293), (300, 314)):
            draw.rectangle((l, 219, r, 240), fill='white')
        draw.line((266, 240, 272, 219), fill='white', width=3)
        self.assertFalse(ui.has_lightning_counter(frame))
        draw.rectangle((165, 199, 207, 227), fill=(28, 180, 230))
        draw.rectangle((182, 207, 192, 230), fill=(255, 224, 38))
        self.assertTrue(ui.has_lightning_counter(frame))
        with tempfile.TemporaryDirectory() as folder:
            panel = ui.Preview(folder=folder, capture=lambda: frame)
            try:
                panel.snap.click()
                self.assertIsNotNone(panel.hint, panel.detail.text())
                for _ in range(2):
                    result = panel.game.choose.history
                    self.assertEqual(result['profile'], 'gold')
                    self.assertFalse(result.get('sequence'))
                    self.assertEqual(result['steps'], 0)
                    panel.game.recommend()
            finally:
                panel.close()

    def test_late_top_and_first_lightning_after_an_old_batch(self):
        with tempfile.TemporaryDirectory() as folder:
            cards = self.learned_opening(folder)
            root = Path(folder)/'maps'
            timer = Lightning(cards[2].x, cards[2].y-45, 17, gold=4)
            def after(extra):
                return vision.Observation(cards[3:]+(extra, timer), (), 90)
            valid = after(vision.Card(cards[1].x-45, cards[1].y, 8))
            session = ui.SnapshotSession(root, None)
            try:
                session.recommend(view=vision.Observation(cards, (), 90))
                self.assertEqual(session.choose.history['sequence'], [0, 1, 2])
                saved = {p: p.read_bytes() for p in root.glob('*.json')}
                invalid = after(vision.Card(150, 1050, 8))
                self.assertIsNone(session.recommend(view=invalid, counter=True).target)
                self.assertTrue(session.choose.history['outOfSync'])
                self.assertEqual(saved, {p: p.read_bytes() for p in root.glob('*.json')})
                self.assertEqual(session.recommend(view=valid, counter=True).progress, '3 步')
                result = session.choose.history
                self.assertEqual(result['accepted'], 3)
                self.assertEqual(result['profile'], 'gold')
                self.assertFalse(result.get('sequence'))
            finally:
                session.close()
            resumed = ui.SnapshotSession(root, None)
            try:
                self.assertEqual(resumed.recommend(view=valid, counter=True).progress, '3 步')
                self.assertIn('restoredItems', resumed.choose.history)
            finally:
                resumed.close()

    def test_gold_requires_an_observed_pick_and_never_increments_on_rescore(self):
        cards = tuple(vision.Card(200+90*i, 500, i+1) for i in range(6))
        timer = Lightning(200, 340, 17, gold=2)
        session = ui.SnapshotSession(None, None)
        try:
            for step, view in enumerate((vision.Observation((timer, *cards), (), 90),
                                         vision.Observation(cards, (17,), 90))):
                session.view = view
                session.inventory.observe(view, (True,)*3)
                for rule in ('auto', 'ordinary', 'world', 'gold'):
                    session.rules = rule
                    session.recommend()
                    history = session.choose.history
                    self.assertEqual(history['profile'], 'gold')
                    self.assertEqual((history['collected'], history['steps']), (step, step))
        finally:
            session.close()

    def test_rim_count_needs_visible_stripes_on_one_side(self):
        rgb = np.zeros((160, 480, 3), np.uint8)
        for dx, count in ((-1, 6), (1, 9)):
            for i in range(count-1):
                x = 240 + dx*(45+10*i)
                rgb[52:108, x-3:x+4] = (147, 153, 123)
            rim = vision.read_rim(rgb, 240, 80, 80)
            if dx < 0:
                self.assertEqual((rim['dx'], rim['count']), (-1, 6))
            else:
                self.assertIsNone(rim)
        rgb[:, :240] = 0
        self.assertEqual(vision.read_rim(rgb, 240, 80, 80)['count'], 9)
        self.assertIsNone(vision.read_rim(rgb[:, :360], 240, 80, 80))

    def test_rolling_positions_survive_a_restart_without_symbol_numbers(self):
        import json
        tile = vision.Card
        first = (tile(125, 500, 2), tile(215, 500, 2), tile(305, 500, 2),
                 tile(395, 500, 14), tile(485, 500, 15), tile(575, 500, 10))
        def sample(rgb):
            return np.full((32, 32, 3), rgb, dtype=np.uint8)
        refs = [sample((133, 15, 12)) for _ in range(13)]
        refs.extend([sample((68, 124, 18)), sample((151, 88, 25))])
        ids, rotating = symbols.scoring_labels(refs)
        self.assertEqual(len(set(ids.values())), len(refs))
        self.assertEqual(rotating, sorted([ids[14], ids[15]]))
        self.assertEqual(ids[1], symbols.scoring_labels(refs[:1])[0][1])
        with tempfile.TemporaryDirectory() as folder:
            lib = symbols.SymbolLibrary(folder)
            lib.refs = refs
            game = ui.SnapshotSession(folder, lib)
            try:
                for i in range(4):
                    cards = first[i:] if i < 3 else (replace(first[3], face=15), replace(first[4], face=14), first[5])
                    game.view = vision.Observation(cards, (2,) * (i % 3), 90)
                    game.recommend()
                    self.assertEqual(game.choose.history['steps'], i)
                info = game.choose.history
                self.assertEqual((info['profile'], info['colorKnown'], info['cleared']), ('color', 2, 3))
                game.recommend()
                self.assertEqual(game.choose.history['steps'], 3)
            finally:
                game.close()
            path, = Path(folder).glob('manual-*.json')
            saved = json.loads(path.read_text(encoding='utf8'))
            self.assertEqual(len(saved['world']['colors']), 2)
            self.assertNotIn('face', path.read_text(encoding='utf8'))
            # Same locations, a different numbering and a different deal.
            lib.refs = refs[::-1]
            again = ui.SnapshotSession(folder, lib)
            try:
                again.view = vision.Observation(tuple(replace(c, face=1+i%2)
                                                     for i, c in enumerate(first)), (), 90)
                again.recommend()
                info = again.choose.history
                self.assertTrue(info['matched'])
                self.assertEqual((info['profile'], info['colorKnown'], info['steps']), ('color', 2, 0))
                self.assertTrue(all(again.inventory.available.values()))
            finally:
                again.close()

    def test_blind_depth_is_learned_before_scoring_and_follows_undo(self):
        left = vision.StackCard(200, 800, 4, blind=True, rim=dict(count=6, dx=-1, confidence=.94))
        right = vision.StackCard(520, 800, 5, blind=True, rim=dict(count=9, dx=1, confidence=.98))
        main = (vision.Card(100, 400, 1), vision.Card(620, 400, 3))
        opening = vision.Observation((*main, left, right), (), 80)
        next_left = replace(left, x=190, face=7, rim=dict(count=5, dx=-1, confidence=.92))
        after = vision.Observation((*main, next_left, right), (4,), 80)
        with tempfile.TemporaryDirectory() as folder:
            for attempt in range(2):
                game = ui.SnapshotSession(folder, None)
                game.rules = 'color'
                try:
                    for i, view in enumerate([opening, after] if not attempt else [opening, after, opening]):
                        game.view = view
                        hint = game.recommend()
                        info = game.choose.history
                        self.assertEqual(info['depthActive'], bool(attempt))
                        self.assertEqual(info['steps'], int(i == 1))
                        self.assertEqual([s['remaining'] for s in info['stacks']], [5 if i == 1 else 6, 9])
                        self.assertIn('已计分' if attempt else '仅记录', hint.memory)
                        self.assertEqual(len(hint.scores), len(view.cards))
                        self.assertIn(hint.target, view.cards)
                finally:
                    game.close()

    def test_single_picture_does_not_learn_a_map(self):
        with tempfile.TemporaryDirectory() as folder:
            panel = ui.Preview(folder=folder)
            try:
                panel.display(synthetic(), imported=True)
                self.assertIsNotNone(panel.hint, panel.detail.text())
                self.assertIsNone(panel.game.choose)
                self.assertEqual(list(Path(folder).iterdir()), [panel.symbols.path])
                self.assertFalse((Path(folder) / 'maps').exists())
            finally:
                panel.close()

    def test_partial_collection_then_match_only_across_restarts(self):
        with tempfile.TemporaryDirectory() as folder:
            first = ui.Preview(folder=folder)
            try:
                first.display(patterned(0, 8), imported=True)
                self.assertEqual(len(first.symbols.refs), 8)
                self.assertIn('8/16', first.symbol_count.text())
                cache = first.symbols.path
                original = cache.read_bytes()
            finally:
                first.close()
            second = ui.Preview(folder=folder, capture=lambda: patterned(8, 16))
            try:
                self.assertEqual(len(second.symbols.refs), 8)
                second.display(patterned(0, 8), imported=True)
                self.assertEqual(cache.read_bytes(), original)
                second.snap.click()
                self.assertEqual(len(second.symbols.refs), 16)
                self.assertIn('16/16', second.symbol_count.text())
                self.assertEqual([c.face for c in second.hint.view.cards if not c.parents],
                                 list(range(9, 17)))
            finally:
                second.close()
            full = ui.Preview(folder=folder)
            try:
                self.assertIn('仅匹配', full.symbol_state.text())
                with patch.object(symbols, 'samples', side_effect=AssertionError('unexpected learning')), \
                        patch.object(Path, 'replace', side_effect=AssertionError('unexpected write')):
                    full.display(patterned(0, 16), imported=True)
                    self.assertIsNotNone(full.hint, full.detail.text())
                    self.assertEqual([c.face for c in full.hint.view.cards if not c.parents],
                                     list(range(1, 17)))
            finally:
                full.close()

    def test_repair_ambiguous_duplicate_and_fragmented_templates_on_restart(self):
        board = patterned(0, 5)
        faces = symbols._extend(board, [])
        base = faces[0]
        tile = Image.fromarray((base/.6).clip(0, 255).astype('uint8')).resize((112, 112))
        board.paste(tile, (64, 1292))
        shifted = np.rint(base*.8 + np.roll(base, 1, axis=0)*.2).astype('uint8')
        cracked = base.copy()
        cracked[::10] = cracked[:, ::10] = 0
        old = faces + [cracked, shifted]
        reader = TrayReader(range(1, len(old)+1), old)
        self.assertIsNone(reader.read(board))
        self.assertEqual(reader.problem_slot, 1)
        with tempfile.TemporaryDirectory() as tmp:
            path = symbols.SymbolLibrary(tmp).path
            raw = np.stack(old).tobytes()
            path.write_bytes(symbols.MAGIC + sha256(raw).digest() + raw)
            panel = ui.Preview(folder=tmp)
            try:
                self.assertEqual(len(panel.symbols.refs), 5)
                self.assertTrue(panel.symbols.dirty)
                self.assertFalse(symbols._intact(cracked))
                self.assertTrue(symbols._same_face(base, shifted))
                self.assertTrue(symbols._same_face(shifted, base))
                panel.display(board, imported=True)
                self.assertIsNotNone(panel.hint, panel.detail.text())
                self.assertEqual(panel.hint.view.tray, (1,))
                self.assertFalse(panel.symbols.dirty)
                np.testing.assert_array_equal(symbols.SymbolLibrary(tmp).refs, faces)
            finally:
                panel.close()

    def test_original_icon_recovers_bright_tile_after_all_grid_votes_miss(self):
        board = patterned(0, 2)
        refs = np.stack(symbols._extend(board, []))
        roi = np.asarray(board)[280:-396, 64:-64].copy()
        # The neighbouring tile's foot hides six rows at the top edge.
        roi[124:130,130:213] = (64, 97, 13)
        box = (130, 130, 83, 77)
        for pitch in (89, 90, 91, 92):
            with self.subTest(pitch=pitch), patch.object(vision, '_bright', return_value=[]):
                cards = []
                vision._missing_tops(roi, None, [box], cards, pitch, refs)
                self.assertEqual([c.face for c in cards], [1])
                self.assertLess(abs(cards[0].y-445), 5)
                vision._missing_tops(roi, None, [box], cards, pitch, refs)
                self.assertEqual(len(cards), 1)

    def test_no_grid_votes_cannot_revive_covered_missing_or_ambiguous_icons(self):
        board = patterned(0, 2)
        lib = np.stack(symbols._extend(board, []))
        roi = np.asarray(board)[280:-396, 64:-64].copy()
        dim = roi.copy()
        dim[124:207, 130:213] = (roi[124:207, 130:213]*.6).astype(np.uint8)
        hidden = roi.copy()
        hidden[124:207, 130:213] = (58,163,140)
        cut = roi.copy()
        cut[124:136, 130:142] = (147,153,123)
        for frame, refs in [(dim, lib), (hidden, lib), (cut, lib), (roi, lib[[0,0]])]:
            cards = []
            with patch.object(vision, '_bright', return_value=[]):
                vision._missing_tops(frame, None, [(130,124,83,83)], cards, 90, refs)
            self.assertFalse(cards)

    def test_single_scale_candidate_requires_confirmation_from_original_pixels(self):
        image = patterned(0, 2)
        refs = np.stack(symbols._extend(image, []))
        roi = np.asarray(image)[280:-396, 64:-64]
        # The bright rim is shortened by an adjacent shadow. Only one grid
        # size recovers the icon, so the crop must corroborate its identity.
        boxes = [(130, 128, 83, 78)]
        for face, expected in [(1, 1), (2, 0)]:
            cards = []
            with patch.object(vision, '_bright', side_effect=[[], [(22, 21, face)], []]):
                vision._missing_tops(roi, None, boxes, cards, 91, refs)
            self.assertEqual(len(cards), expected)

    def test_failed_save_does_not_replace_old_cache_then_retries(self):
        with tempfile.TemporaryDirectory() as folder:
            panel = ui.Preview(folder=folder)
            try:
                panel.display(patterned(0, 4), imported=True)
                original = panel.symbols.path.read_bytes()
                with patch.object(Path, 'replace', side_effect=PermissionError()):
                    panel.display(patterned(4, 8), imported=True)
                self.assertIn('未保存', panel.symbol_state.text())
                self.assertIsNotNone(panel.hint)
                self.assertEqual(panel.symbols.path.read_bytes(), original)
                self.assertEqual(list(Path(folder).iterdir()), [panel.symbols.path])
                panel.display(patterned(4, 8), imported=True)
                self.assertFalse(panel.symbols.warning)
                self.assertEqual(len(symbols.SymbolLibrary(folder).refs), 8)
            finally:
                panel.close()

    def test_bad_file_and_unreadable_frame_cannot_supply_templates(self):
        with tempfile.TemporaryDirectory() as folder:
            cache = symbols.SymbolLibrary(folder).path
            cache.write_bytes(symbols.MAGIC + bytes(32 + symbols.FACE_BYTES))
            panel = ui.Preview(folder=folder)
            try:
                self.assertIn('损坏', panel.symbol_state.text())
                frame = patterned(0, 4)
                frame.paste((0, 0, 0), (0, 1260, frame.width, frame.height))
                panel.display(frame, imported=True)
                self.assertIsNone(panel.hint)
                self.assertEqual(len(panel.symbols.refs), 0)
                panel.display(synthetic(), imported=True)
                self.assertEqual(len(symbols.SymbolLibrary(folder).refs), 1)
                self.assertFalse(panel.symbols.warning)
            finally:
                panel.close()


if __name__ == '__main__':
    unittest.main()
