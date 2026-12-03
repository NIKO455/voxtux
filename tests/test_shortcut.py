import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location('shortcut', pathlib.Path(__file__).resolve().parents[1] / 'src/alt-shortcut.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class GestureTests(unittest.TestCase):
    def setUp(self):
        self.detector = module.DoubleAlt()

    def tap(self, at, code=56, duration=0.05, device='keyboard'):
        self.assertFalse(self.detector.feed(device, code, 1, at))
        return self.detector.feed(device, code, 0, at + duration)

    def test_left_and_right_alt_trigger_once_on_second_release(self):
        for code in (56, 100):
            self.setUp()
            self.assertFalse(self.tap(1, code))
            self.assertTrue(self.tap(1.2, code))
            self.assertFalse(self.tap(1.3, code))

    def test_custom_mode_disables_alt_and_ctrl_preset_uses_both_ctrl_keys(self):
        self.detector = module.DoubleAlt(set())
        self.assertFalse(self.tap(1))
        self.assertFalse(self.tap(1.2))
        for code in (29, 97):
            self.detector = module.DoubleAlt({29, 97})
            self.assertFalse(self.tap(1))
            self.assertFalse(self.tap(1.2))
            self.assertFalse(self.tap(2, code))
            self.assertTrue(self.tap(2.2, code))

    def test_slow_taps_holds_repeats_and_mixed_alt_do_not_trigger(self):
        self.tap(1)
        self.assertFalse(self.tap(2))
        self.assertFalse(self.tap(2.2, duration=0.6))
        self.assertFalse(self.tap(3))
        self.assertFalse(self.tap(3.2, code=100))
        self.detector.feed('keyboard', 100, 1, 3.4)
        self.assertFalse(self.detector.feed('keyboard', 100, 2, 3.9))
        self.assertFalse(self.detector.feed('keyboard', 100, 0, 4.1))

    def test_alt_tab_and_intervening_keys_cancel_sequence(self):
        for other in (15, 30, 29, 42, 125):
            self.setUp()
            self.tap(1)
            self.detector.feed('keyboard', 56, 1, 1.2)
            self.detector.feed('keyboard', other, 1, 1.21)
            self.detector.feed('keyboard', other, 0, 1.22)
            self.assertFalse(self.detector.feed('keyboard', 56, 0, 1.25))
            self.assertFalse(self.tap(1.4))

    def test_already_held_modifier_other_keyboard_and_disconnect(self):
        self.detector.feed('other', 29, 1, 0.9)
        self.tap(1)
        self.assertFalse(self.tap(1.2))
        self.detector.reset()
        self.tap(2)
        self.assertFalse(self.tap(2.2, device='other'))
        self.detector.reset()
        self.assertFalse(self.tap(2.4, device='other'))


if __name__ == '__main__':
    unittest.main()
