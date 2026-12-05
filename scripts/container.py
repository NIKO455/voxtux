"""Rootless Podman desktop launcher. No host engine or container socket is shared."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import tempfile

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'localhost/voxtux-desktop:0.2.0'
NAME = 'voxtux-desktop'
LABEL = 'io.voxtux.desktop'


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def capture(args):
    return run(args, capture_output=True, text=True).stdout.strip()


def launch_args(profile=None, test=False):
    uid, gid = os.getuid(), os.getgid()
    runtime = Path(os.environ.get('XDG_RUNTIME_DIR', f'/run/user/{uid}'))
    home = Path.home()
    config = Path(os.environ.get('XDG_CONFIG_HOME', home / '.config'))
    profile = Path(profile) if profile else config / 'VoxTux'
    profile.mkdir(parents=True, exist_ok=True, mode=0o700)
    private_runtime = runtime / ('voxtux-runtime-' + profile.name)
    private_runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    args = ['--hostname=voxtux-desktop', '--userns=keep-id', '--user', f'{uid}:{gid}', '--group-add=keep-groups',
            '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '--read-only', '--pids-limit=512', '--memory=4g', '--shm-size=256m',
            '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m',
            '--tmpfs', '/home/voxtux:rw,nosuid,nodev,mode=1777,size=64m',
            '--volume', f'{private_runtime}:{runtime}:rw',
            '--volume', f'{profile}:/home/voxtux/.config/VoxTux:rw',
            '--env', f'XDG_RUNTIME_DIR={runtime}', '--env', 'XDG_CONFIG_HOME=/home/voxtux/.config',
            '--env', 'XDG_CACHE_HOME=/home/voxtux/.cache',
            '--env', f'VOXTUX_HOST_LAUNCHER={ROOT / "voxtux-container"}']
    for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_ID', 'LANG'):
        if os.environ.get(key):
            args += ['--env', f'{key}={os.environ[key]}']
    if not os.environ.get('XDG_SESSION_ID'):
        session = capture(['loginctl', 'show-session', 'auto', '-p', 'Id', '--value'])
        if session:
            args += ['--env', f'XDG_SESSION_ID={session}']
    wayland = os.environ.get('WAYLAND_DISPLAY', 'wayland-0')
    sockets = [runtime / wayland, runtime / 'pipewire-0', runtime / 'pulse/native',
               runtime / 'at-spi', Path('/run/dbus/system_bus_socket'), Path('/run/systemd/system'), Path('/tmp/.X11-unix')]
    for source in sockets:
        if source.exists():
            args += ['--volume', f'{source}:{source}:ro']
    args += ['--env', f'PULSE_SERVER=unix:{runtime / "pulse/native"}']
    if os.environ.get('XAUTHORITY') and Path(os.environ['XAUTHORITY']).is_file():
        args += ['--volume', f'{os.environ["XAUTHORITY"]}:/tmp/voxtux-xauthority:ro',
                 '--env', 'XAUTHORITY=/tmp/voxtux-xauthority']
    # Session bus enables the tray. It is desktop integration, not engine access.
    if (runtime / 'bus').exists():
        args += ['--volume', f'{runtime / "bus"}:{runtime / "bus"}:ro',
                 '--env', f'DBUS_SESSION_BUS_ADDRESS=unix:path={runtime / "bus"}']
    for device in sorted(Path('/dev/input').glob('event*')):
        try:
            words = (Path('/sys/class/input') / device.name / 'device/capabilities/key').read_text().split()
            caps = sum(int(word, 16) << (64 * index) for index, word in enumerate(reversed(words)))
            if caps & (1 << 30) and caps & ((1 << 56) | (1 << 100)) and os.access(device, os.R_OK):
                args += ['--device', f'{device}:{device}:r']
        except (OSError, ValueError):
            continue
    if test:
        # Native tests use a disposable virtual keyboard, never a real document.
        args += ['--device', '/dev/uinput', '--volume', '/dev/input:/dev/input:ro']
    if 'COSMIC' in os.environ.get('XDG_CURRENT_DESKTOP', '').upper():
        shortcut_dir = config / 'cosmic/com.system76.CosmicSettings.Shortcuts/v1'
        shortcut_dir.mkdir(parents=True, exist_ok=True)
        args += ['--volume', f'{shortcut_dir}:/home/voxtux/.config/cosmic/com.system76.CosmicSettings.Shortcuts/v1:rw']
        defaults = Path('/usr/share/cosmic/com.system76.CosmicSettings.Shortcuts/v1')
        if defaults.exists():
            args += ['--volume', f'{defaults}:{defaults}:ro']
    return args


def main():
    if os.getuid() == 0:
        raise RuntimeError('Run VoxTux as your normal desktop user, without sudo.')
    if sys.argv[1:] == ['--build']:
        run(['podman', 'build', '-f', str(ROOT / 'Containerfile.rust'), '-t', IMAGE, str(ROOT)])
        return
    options = sys.argv[1:]
    test_scripts = {'--test-recording': [], '--test-long': ['--long'], '--test-desktop': ['--pointer'], '--test-audio': [], '--test-pointer': ['--pointer'], '--test-ui': ['--ui-only']}
    if len(options) == 1 and options[0] in test_scripts:
        results = ROOT / 'test-results'
        results.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='voxtux-container-test-') as profile:
            run(['podman', 'run', '--rm', '--name', 'voxtux-desktop-test',
                 *launch_args(profile, test=options[0] in ('--test-pointer', '--test-desktop')),
                 '--env', 'VOXTUX_MODEL=parakeet-v3', '--env', 'VOXTUX_BACKEND=bundled',
                 '--volume', f'{results}:/test-results:rw',
                 '--env', 'VOXTUX_TEST_RESULTS=/test-results',
                 '--env', 'VOXTUX_TEST_CONTAINER_NAME=voxtux-desktop-test',
                 '--entrypoint', 'python3', IMAGE, '/app/scripts/test-rust-desktop.py', *test_scripts[options[0]]])
        return
    if any(arg not in ('--background', '--toggle', '--quit') for arg in options):
        raise RuntimeError('Usage: voxtux-container [--build|--background|--toggle|--quit|--test-recording|--test-long|--test-desktop|--test-audio|--test-pointer|--test-ui]')
    runtime = Path(os.environ.get('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}'))
    with (runtime / 'voxtux-launch.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        existing = subprocess.run(['podman', 'container', 'inspect', NAME], capture_output=True, text=True)
        if existing.returncode == 0:
            info = json.loads(existing.stdout)[0]
            if info.get('Config', {}).get('Labels', {}).get(LABEL) != 'true':
                raise RuntimeError('A different container already uses the name voxtux-desktop.')
            if info['State']['Running']:
                if '--quit' in options:
                    run(['podman', 'stop', '--time', '10', NAME], stdout=subprocess.DEVNULL)
                    return
                if '--background' not in options:
                    run(['podman', 'exec', NAME, '/app/voxtux', *options])
                return
            run(['podman', 'rm', NAME], stdout=subprocess.DEVNULL)
        if '--quit' in options:
            return
        if subprocess.run(['podman', 'image', 'exists', IMAGE]).returncode:
            raise RuntimeError('Build the app first: ./voxtux-container --build')
        run(['podman', 'run', '--detach', '--name', NAME, '--label', f'{LABEL}=true',
             *launch_args(), IMAGE, *options], stdout=subprocess.DEVNULL)
        time.sleep(2)
        state = json.loads(capture(['podman', 'container', 'inspect', NAME]))[0]
        if not state['State']['Running']:
            subprocess.run(['podman', 'logs', '--tail', '20', NAME])
            raise RuntimeError('The app exited during startup; its error is shown above.')
        print('VoxTux is running in Podman.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f'VoxTux: {error}', file=sys.stderr)
        sys.exit(1)
