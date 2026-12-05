"""Real Rust/WebKit/PipeWire checks; --pointer also takes temporary desktop focus."""
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
import wave

ROOT = Path(__file__).resolve().parents[1]
BINARY = os.environ.get('VOXTUX_BINARY', '/app/bin/voxtux')
SAMPLE = os.environ.get('WHISPER_SAMPLE', '/samples/jfk.wav')
POINTER = '--pointer' in sys.argv
REPEATS = 4 if '--long' in sys.argv else 1
COSMIC = POINTER and 'COSMIC' in os.environ.get('XDG_CURRENT_DESKTOP', '').upper() and bool(os.environ.get('VOXTUX_TEST_CONTAINER_NAME'))


def wait_for(check, description, timeout=35):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError('Timed out: ' + description)


def words(text):
    return re.findall(r"[a-z]+", text.lower())


with tempfile.TemporaryDirectory(prefix='voxtux-rust-test-') as directory:
    profile = Path(directory)
    sock = profile / 'control.sock'
    old_entry = {'id': str(uuid.uuid4()), 'text': 'Saved before the Rust migration.',
                 'createdAt': '2026-01-01T00:00:00Z', 'duration': 2,
                 'model': 'Parakeet V3', 'source': 'Microphone', 'kind': 'microphone'}
    (profile / 'history.json').write_text(json.dumps({
        'version': 1, 'settings': {'speechModel': 'parakeet-v3', 'backend': 'bundled',
                                 'autoPaste': POINTER, 'copyOnComplete': POINTER},
        'entries': [old_entry]}))
    sink = f'voxtux_rust_{os.getpid()}'
    module = subprocess.check_output(['pactl', 'load-module', 'module-null-sink',
                                     f'sink_name={sink}', 'rate=16000', 'channels=1'], text=True).strip()
    log = open(profile / 'app.log', 'w+')
    app = player = pointer = keyboard = None
    custom_file = Path.home() / '.config/cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom'
    custom_original = custom_file.read_bytes() if COSMIC and custom_file.exists() else None
    custom_mode = custom_file.stat().st_mode & 0o777 if custom_original is not None else 0o600
    custom_installed = None
    speech = SAMPLE
    if REPEATS > 1:
        speech = str(profile / 'long-fixture.wav')
        with wave.open(SAMPLE, 'rb') as source, wave.open(speech, 'wb') as target:
            target.setparams(source.getparams())
            phrase = source.readframes(source.getnframes())
            silence = bytes(source.getframerate() * source.getsampwidth() * source.getnchannels())
            target.writeframes((phrase + silence) * REPEATS)

    def call(action, value=None):
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(12)
            client.connect(str(sock))
            client.sendall((json.dumps({'action': action, 'value': value}) + '\n').encode())
            response = json.loads(client.makefile().readline())
        assert response['ok'], response.get('error')
        return response.get('data')

    def inspect():
        return call('test-inspect')

    def script(code):
        return call('test-script', code)

    def command(child, text):
        child.stdin.write(text + '\n'); child.stdin.flush()
        assert child.stdout.readline().strip() == 'done'

    def move(x, y):
        for _ in range(50):
            p = inspect()['panel']['pointer']
            assert p, 'Native surface has not observed the test pointer'
            if abs(x - p['x']) < 4 and abs(y - p['y']) < 4:
                return
            command(pointer, f"move {round((x - p['x']) * .45)} {round((y - p['y']) * .45)}")
            time.sleep(.07)
        raise AssertionError('Pointer could not reach the native control')

    try:
        env = {**os.environ, 'VOXTUX_TEST': '1', 'VOXTUX_TEST_DATA': directory,
               'VOXTUX_TEST_SINK': sink, 'GDK_BACKEND': 'wayland'}
        if COSMIC:
            env['VOXTUX_TEST_COSMIC'] = '1'
        app = subprocess.Popen([BINARY, '--background'], env=env, stdout=log, stderr=log)
        wait_for(lambda: sock.exists() or app.poll() is not None, 'application startup')
        assert app.poll() is None, 'Rust app exited during startup'
        assert inspect()['entries'] == [old_entry]
        # The background window is intentionally unmapped. WebKit omits the
        # unpainted scroll area from innerText, so inspect its actual DOM text.
        wait_for(lambda: 'Good ' in script("document.getElementById('content')?.textContent || ''"), 'dashboard rendering')
        assert script("getComputedStyle(document.querySelector('.sidebar')).display") == 'flex'
        for page in ('history', 'models', 'audio', 'settings', 'transcribe', 'dashboard'):
            script(f"document.querySelector('[data-page={page}]').click(); 'clicked'")
            assert script("document.getElementById('content').textContent.length > 20") == 'true'
        script("document.querySelector('[data-page=settings]').click(); document.getElementById('recorder-buttons').value='left'; document.getElementById('recorder-buttons').dispatchEvent(new Event('change',{bubbles:true})); 'changed'")
        wait_for(lambda: inspect()['settings']['finishOnLeft'], 'dashboard-to-Rust settings bridge')
        call('settings', {'finishOnLeft': False})
        print('PASS: actual WebKit dashboard, all pages, preference bridge and preserved legacy history.', flush=True)
        if '--ui-only' in sys.argv:
            call('quit'); app.wait(timeout=10)
            assert json.loads((profile / 'history.json').read_text())['entries'] == [old_entry]
            print('PASS: clean shutdown and persisted history.', flush=True)
        else:
            if POINTER:
                call('show-main')
                time.sleep(1)
                screenshot = call('test-snapshot')
                results = Path(os.environ.get('VOXTUX_TEST_RESULTS', '/tmp/test-results'))
                results.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(screenshot, results / 'rust-dashboard.png')
                call('test-hide')
                pointer = subprocess.Popen(['python3', str(ROOT / 'tests/virtual-pointer.py')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
                assert pointer.stdout.readline().strip() == 'ready'
                keyboard = subprocess.Popen(['python3', str(ROOT / 'tests/virtual-keyboard.py')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
                assert keyboard.stdout.readline().strip() == 'ready'
                call('test-target'); time.sleep(.5)
                command(pointer, 'move -20000 -20000'); time.sleep(.15)
                command(pointer, 'move 200 200'); time.sleep(.15)
                wait_for(lambda: inspect()['panel']['pointer'], 'native pointer delivery', 5)
                monitor = inspect()['panel']['monitor']
                move(monitor['x'] + 180, monitor['y'] + 230); command(pointer, 'click')
                wait_for(lambda: inspect()['panel']['targetFocused'], 'temporary insertion target focus')
                wait_for(lambda: inspect()['shortcutAvailable'], 'Rust evdev listener')
                command(keyboard, 'double')
            else:
                call('toggle')
            wait_for(lambda: inspect()['phase'] == 'recording', 'PipeWire recording')
            player = subprocess.Popen(['pw-play', '--target', sink, speech])
            started = time.monotonic()
            wait_for(lambda: inspect()['partialText'], 'live words')
            live_seconds = time.monotonic() - started
            player.wait(timeout=90); player = None
            if POINTER:
                panel = inspect()['panel']['bounds']; move(panel['x'] + 428, panel['y'] + 20)
                finished = time.monotonic(); command(pointer, 'click')
            else:
                finished = time.monotonic(); call('finish'); call('finish')
            result = wait_for(lambda: (s if s['phase'] == 'idle' and len(s['entries']) == 2 and not s['delivering'] else None) if (s := inspect()) else None, 'completed transcription')
            elapsed = time.monotonic() - finished
            text = result['entries'][0]['text']
            expected = 'And so my fellow Americans ask not what your country can do for you ask what you can do for your country'
            assert words(text) == words(expected) * REPEATS, text
            assert result['entries'][1] == old_entry
            assert not result['panel']['visible'], 'Completed bar must already be hidden'
            if POINTER:
                assert result['message'] == 'Inserted at your cursor', result['message']
                assert result['panel']['text'] == text
                assert result['panel']['targetFocused']
                assert not result['mainVisible']
                assert result['panel']['clicks'] == ['finish']
                call('copy', result['entries'][0]['id'])
                assert subprocess.check_output(['wl-paste', '--no-newline'], text=True) == text
            print(f'PASS: live text {live_seconds:.3f}s; finish-to-{"insertion" if POINTER else "saved text"} {elapsed:.3f}s; exact fixture words; no lingering bar.', flush=True)
            if REPEATS > 1:
                baseline_start = time.monotonic()
                call('test-import', speech)
                baseline = wait_for(lambda: (s if s['phase'] == 'idle' and len(s['entries']) == 3 and not s['delivering'] else None) if (s := inspect()) else None, 'full-recording comparison', 90)
                assert words(baseline['entries'][0]['text']) == words(expected) * REPEATS
                print(f'COMPARISON: {result["entries"][0]["duration"]:.1f}s fixture; incremental Finish {elapsed:.3f}s; full-file recognition {time.monotonic() - baseline_start:.3f}s; both preserve all fixture words.', flush=True)
                call('test-remove', baseline['entries'][0]['id'])
            call('toggle'); wait_for(lambda: inspect()['phase'] == 'recording', 'cancel recording')
            if POINTER:
                panel = inspect()['panel']['bounds']; move(panel['x'] + 28, panel['y'] + 20); command(pointer, 'click')
            else:
                call('cancel')
            wait_for(lambda: inspect()['phase'] == 'idle', 'cancel completion')
            assert len(inspect()['entries']) == 2 and not inspect()['panel']['visible']
            if POINTER:
                assert inspect()['panel']['text'] == text
                call('settings', {'shortcut': {'mode': 'double-ctrl'}})
                command(keyboard, 'ctrl-double'); wait_for(lambda: inspect()['phase'] == 'recording', 'customized double-Ctrl start')
                call('cancel')
                if COSMIC:
                    call('settings', {'shortcut': {'mode': 'custom', 'modifiers': ['Super', 'Ctrl', 'Alt'], 'key': 'd'}})
                    custom_installed = custom_file.read_bytes()
                    time.sleep(.5)
                    command(keyboard, 'super-test')
                    wait_for(lambda: inspect()['phase'] == 'recording', 'actual custom COSMIC shortcut')
                    call('cancel')
                    print('PASS: custom Super+Ctrl+Alt+D invokes the isolated Rust test app through COSMIC.', flush=True)
            print('PASS: cancellation discards audio/text and hides the recorder' + ('; double-Ctrl customization works.' if POINTER else '.'), flush=True)
            call('settings', {'autoPaste': False})
            # Cancel real in-flight recognition; a late result must neither
            # enter history nor block a subsequent recording.
            call('test-import', SAMPLE)
            call('cancel')
            time.sleep(.4)
            assert len(inspect()['entries']) == 2 and inspect()['phase'] == 'idle'
            call('toggle'); wait_for(lambda: inspect()['phase'] == 'recording', 'restart after cancelled recognition')
            time.sleep(.7); call('finish')
            wait_for(lambda: inspect()['phase'] == 'error', 'silent recording validation')
            assert len(inspect()['entries']) == 2 and inspect()['panel']['visible']
            call('cancel')
            wait_for(lambda: not inspect()['panel']['visible'], 'error dismissal')
            print('PASS: cancelled recognition cannot save a late result; recording restarts; silence is rejected and errors dismiss.', flush=True)
            call('settings', {'speechModel': 'whisper-base', 'autoPaste': False})
            call('test-import', SAMPLE)
            result = wait_for(lambda: (s if s['phase'] == 'idle' and len(s['entries']) == 3 else None) if (s := inspect()) else None, 'bundled Whisper import', 90)
            assert 'ask not what your country can do for you' in result['entries'][0]['text'].lower()
            assert result['entries'][0]['kind'] == 'file'
            if POINTER:
                assert result['panel']['text'] == text, 'File imports must not type into the target'
            call('test-remove', result['entries'][0]['id'])
            assert len(inspect()['entries']) == 2
            print('PASS: real Whisper import, history deletion, and file-import insertion guard.', flush=True)
    except Exception:
        log.flush(); log.seek(0); print(log.read()[-8000:], file=sys.stderr)
        if app and app.poll() is None:
            try:
                print('TEST STATE:', json.dumps(inspect()), file=sys.stderr)
                print('DASHBOARD:', script("JSON.stringify({text:document.body.innerText, bridge:typeof window.voxtux, url:location.href, scripts:[...document.scripts].map(s=>s.src)})"), file=sys.stderr)
            except Exception:
                pass
        raise
    finally:
        if player:
            player.terminate(); player.wait(timeout=5)
        for child in (keyboard, pointer):
            if child:
                child.stdin.close(); child.wait(timeout=5)
        if custom_installed is not None and app and app.poll() is None:
            unchanged = custom_file.read_bytes() == custom_installed
            call('cancel')
            call('settings', {'shortcut': {'mode': 'double-alt'}})
            # Restore original formatting only if nobody edited the map during
            # the test. Otherwise Rust removes only its own temporary binding.
            if unchanged:
                if custom_original is None:
                    custom_file.unlink()
                else:
                    temporary = custom_file.with_name('custom.voxtux-test-restore')
                    temporary.write_bytes(custom_original)
                    temporary.chmod(custom_mode)
                    temporary.replace(custom_file)
        if app and app.poll() is None:
            app.terminate()
            try:
                app.wait(timeout=10)
            except subprocess.TimeoutExpired:
                app.kill(); app.wait(timeout=5)
        log.close()
        subprocess.run(['pactl', 'unload-module', module], check=True)
