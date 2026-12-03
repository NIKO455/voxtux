"""Offline NVIDIA Parakeet TDT 0.6B V3 via sherpa-onnx. WAV in, text out."""
import argparse
import io
import json
import sys
import threading
import wave
from pathlib import Path

MAX_SECONDS = 900
RATE = 16000


def read_audio(data):
    import numpy as np
    with wave.open(io.BytesIO(data), 'rb') as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) != (1, 2, RATE, 'NONE'):
            raise ValueError('Audio must be 16 kHz mono 16-bit PCM WAV.')
        frames = audio.getnframes()
        if frames > MAX_SECONDS * RATE:
            raise ValueError('Audio must be 15 minutes or shorter.')
        pcm = audio.readframes(frames)
        if len(pcm) != frames * 2:
            raise ValueError('Incomplete WAV audio.')
    samples = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
    if samples.size:
        peak = float(np.max(np.abs(samples)))
        # The ONNX frontend is sensitive to quiet input. Normalise actual audio,
        # leaving digital silence untouched, before finding phrase boundaries.
        if 0.00015 < peak < 0.8:
            samples *= 0.8 / peak
    return samples


def segments(samples):
    """Bound encoder memory; choose quiet phrase boundaries, retain every sample."""
    import numpy as np
    start = 0
    maximum = 20 * RATE
    while len(samples) - start > maximum:
        low = start + 12 * RATE
        stop = start + maximum
        frame = RATE // 50  # 20 ms
        frames = samples[low:stop].reshape(-1, frame)
        energy = np.mean(frames * frames, axis=1)
        # Prefer a sustained pause (100 ms), not a single quiet waveform sample.
        smoothed = np.convolve(energy, np.ones(5) / 5, mode='valid')
        quiet = np.flatnonzero(smoothed < 0.0001)
        index = int(quiet[-1]) if quiet.size else int(np.argmin(smoothed))
        end = low + (index + 2) * frame
        yield samples[start:end]
        start = end
    if start < len(samples):
        yield samples[start:]


def load_recognizer(directory, threads):
    import sherpa_onnx
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(directory / 'encoder.int8.onnx'),
        decoder=str(directory / 'decoder.int8.onnx'),
        joiner=str(directory / 'joiner.int8.onnx'),
        tokens=str(directory / 'tokens.txt'),
        model_type='nemo_transducer',
        num_threads=threads,
        decoding_method='greedy_search',
        provider='cpu',
    )


def transcribe(recognizer, samples, cancelled=None):
    import numpy as np
    text = []
    for part in segments(samples):
        if cancelled and cancelled.is_set():
            return ''
        if np.max(np.abs(part)) < 0.00015:
            continue
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, part)
        recognizer.decode_stream(stream)
        text.append(stream.result.text.strip())
    return ' '.join(item for item in text if item)


def worker(recognizer):
    """Length-framed WAV input; the reader can cancel between decoding segments."""
    print(json.dumps({'ready': True, 'protocol': 1}), flush=True)
    thread = None
    active_id = None
    cancelled = threading.Event()

    def decode(identifier, audio, event):
        try:
            text = transcribe(recognizer, read_audio(audio), event)
            result = {'id': identifier, 'text': '' if event.is_set() else text}
        except Exception as error:
            result = {'id': identifier, 'error': str(error)}
        print(json.dumps(result), flush=True)

    try:
        while True:
            header = sys.stdin.buffer.readline(4097)
            if not header:
                break
            if len(header) > 4096 or not header.endswith(b'\n'):
                raise ValueError('Invalid worker header.')
            request = json.loads(header)
            if 'cancel' in request:
                if request['cancel'] == active_id:
                    cancelled.set()
                continue
            size = request.get('bytes')
            if type(size) is not int or not 44 <= size <= MAX_SECONDS * RATE * 2 + 1024 * 1024:
                raise ValueError('Invalid audio length.')
            audio = sys.stdin.buffer.read(size)
            if len(audio) != size:
                raise ValueError('Incomplete worker audio.')
            if thread:
                thread.join()
            active_id = request['id']
            cancelled = threading.Event()
            thread = threading.Thread(target=decode, args=(active_id, audio, cancelled))
            thread.start()
            audio = None  # Only the decoder owns samples until this request ends.
    finally:
        cancelled.set()
        if thread:
            thread.join()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model-dir', type=Path, default=Path('/models/parakeet-v3'))
    parser.add_argument('--threads', type=int, default=4, choices=range(1, 9))
    parser.add_argument('--worker', action='store_true')
    args = parser.parse_args()
    if args.worker:
        worker(load_recognizer(args.model_dir, args.threads))
        return
    data = sys.stdin.buffer.read(MAX_SECONDS * RATE * 2 + 1024 * 1024 + 1)
    if len(data) > MAX_SECONDS * RATE * 2 + 1024 * 1024:
        raise ValueError('Audio file is too large.')
    samples = read_audio(data)
    recognizer = load_recognizer(args.model_dir, args.threads)
    print(transcribe(recognizer, samples), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'Parakeet: {error}', file=sys.stderr)
        sys.exit(1)
