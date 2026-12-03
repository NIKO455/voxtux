import importlib.util
import io
import os
from pathlib import Path
import re
import resource
import time
import unittest
import wave

import numpy as np

spec = importlib.util.spec_from_file_location('parakeet', Path(__file__).resolve().parents[1] / 'src/parakeet.py')
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)


def wav(samples, channels=1, rate=16000):
    output = io.BytesIO()
    with wave.open(output, 'wb') as audio:
        audio.setnchannels(channels)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes((np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes())
    return output.getvalue()


class AudioTests(unittest.TestCase):
    def test_reject_wrong_format_truncation_and_excess_duration(self):
        for value in [b'not wav', wav(np.ones(100), channels=2), wav(np.ones(100), rate=8000), wav(np.ones(100))[:-8]]:
            with self.assertRaises((ValueError, wave.Error, EOFError)):
                engine.read_audio(value)
        oversized = bytearray(wav(np.zeros(100)))
        oversized[40:44] = (901 * 32000).to_bytes(4, 'little')
        with self.assertRaises(ValueError):
            engine.read_audio(oversized)

    def test_quiet_input_normalises_but_silence_stays_silent(self):
        signal = np.sin(np.arange(16000) * 0.1).astype(np.float32) * 0.02
        restored = engine.read_audio(wav(signal))
        self.assertAlmostEqual(float(np.max(np.abs(restored))), 0.8, places=4)
        self.assertEqual(float(np.max(np.abs(engine.read_audio(wav(np.zeros(16000)))))), 0)

    def test_long_audio_splits_at_pauses_without_dropping_or_duplicating_samples(self):
        # Realistic phrase breaks at 15 s; require exact reconstruction.
        samples = np.ones(46 * 16000, dtype=np.float32) * 0.2
        samples[15 * 16000:16 * 16000] = 0
        samples[30 * 16000:31 * 16000] = 0
        parts = list(engine.segments(samples))
        self.assertGreaterEqual(len(parts), 3)
        self.assertTrue(all(0 < len(part) <= 20 * 16000 for part in parts))
        self.assertEqual(float(parts[0][-1]), 0)
        self.assertEqual(float(parts[1][-1]), 0)
        np.testing.assert_array_equal(np.concatenate(parts), samples)
        continuous = list(engine.segments(np.ones(50 * 16000, dtype=np.float32) * 0.2))
        self.assertTrue(all(len(part) <= 20 * 16000 for part in continuous))
        self.assertEqual(sum(map(len, continuous)), 50 * 16000)


@unittest.skipUnless(os.environ.get('PARAKEET_REAL_TEST') == '1', 'Real model test is opt-in')
class RecognitionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        started = time.monotonic()
        cls.recognizer = engine.load_recognizer(Path('/models/parakeet-v3'), 4)
        cls.samples = engine.read_audio(Path('/samples/jfk.wav').read_bytes())
        print(f'Model load: {time.monotonic() - started:.2f}s', flush=True)

    def test_real_speech_quiet_speech_and_silence(self):
        for signal in [self.samples, engine.read_audio(wav(self.samples * 0.02))]:
            text = engine.transcribe(self.recognizer, signal).lower()
            self.assertIn('ask not what your country can do for you', text)
            self.assertIn('ask what you can do for your country', text)
        self.assertEqual(engine.transcribe(self.recognizer, np.zeros(32000, dtype=np.float32)), '')

    def test_long_recording_preserves_every_repeated_phrase(self):
        silence = np.zeros(16000, dtype=np.float32)
        samples = np.concatenate([np.concatenate([self.samples, silence]) for _ in range(4)])
        started = time.monotonic()
        text = engine.transcribe(self.recognizer, samples)
        words = re.sub(r'[^a-z ]', '', text.lower())
        self.assertEqual(words.count('ask not what your country can do for you'), 4, text)
        self.assertEqual(words.count('ask what you can do for your country'), 4, text)
        print(f'Long speech: {len(samples)/16000:.1f}s audio, {time.monotonic()-started:.2f}s inference; peak RSS {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024:.0f} MiB', flush=True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
