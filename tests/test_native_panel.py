"""Exercise the real GTK overlay on Wayland without recording or taking focus.

Run separately from unit tests; requires GTK3 and GtkLayerShell (in the app image).
"""
import json
import os
from pathlib import Path
import selectors
import subprocess
import time
import unittest


class RecorderLifecycleTest(unittest.TestCase):
    def setUp(self):
        self.child = subprocess.Popen(
            ['/usr/bin/python3', str(Path(__file__).resolve().parents[1] / 'src/native-panel.py')],
            env={**os.environ, 'VOXTUX_TEST': '1', 'GDK_BACKEND': 'wayland'},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, bufsize=1)
        self.reader = selectors.DefaultSelector()
        self.reader.register(self.child.stdout, selectors.EVENT_READ)
        self.addCleanup(self.close)
        self.assertTrue(self.read()['ready'])
        self.sequence = 0

    def close(self):
        self.child.stdin.close()
        try:
            self.child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait(timeout=5)
        self.reader.close()
        self.child.stdout.close()
        self.child.stderr.close()

    def read(self):
        if not self.reader.select(5):
            self.fail('Native recorder did not respond within five seconds')
        line = self.child.stdout.readline()
        self.assertTrue(line, 'Native recorder exited unexpectedly')
        return json.loads(line)

    def send(self, message):
        self.child.stdin.write(json.dumps(message) + '\n')
        self.child.stdin.flush()

    def update(self, phase, message=''):
        self.send({'state': {'phase': phase, 'message': message, 'elapsed': 1,
                             'level': 0, 'partialText': ''}})
        self.sequence += 1
        self.send({'inspect': self.sequence})
        state = self.read()
        self.assertEqual(state['inspection'], self.sequence)
        self.assertEqual(state['phase'], phase)
        return state

    def test_completion_hides_without_waiting_for_success_message(self):
        self.assertTrue(self.update('recording')['visible'])
        self.assertTrue(self.update('stopping')['visible'])
        self.assertTrue(self.update('transcribing')['visible'])
        started = time.monotonic()
        self.assertFalse(self.update('idle', 'Transcription saved')['visible'])
        self.assertFalse(self.update('idle', 'Inserted at your cursor')['visible'])
        self.assertLess(time.monotonic() - started, 0.25,
                        'Completed recorder must dismiss within 250 ms')

    def test_late_delivery_updates_stay_hidden_and_recording_can_restart(self):
        self.update('recording')
        self.assertFalse(self.update('idle', 'Transcription saved')['visible'])
        for message in ('Inserted at your cursor', 'Copied to clipboard', 'Transcription saved'):
            time.sleep(0.05)
            self.assertFalse(self.update('idle', message)['visible'])
        self.assertTrue(self.update('starting')['visible'])
        self.assertTrue(self.update('recording')['visible'])

    def test_error_remains_visible_until_dismissed(self):
        self.update('recording')
        self.assertTrue(self.update('error', 'Microphone unavailable')['visible'])
        self.assertFalse(self.update('idle')['visible'])

    def test_cancel_hides_immediately(self):
        self.assertTrue(self.update('recording')['visible'])
        self.assertFalse(self.update('idle')['visible'])


if __name__ == '__main__':
    unittest.main()
