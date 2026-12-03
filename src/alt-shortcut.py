"""Observe bare double-Alt releases without grabbing or changing keyboard input.

Only gesture/readiness/modifier state leaves this process. No key text is decoded,
stored, or logged. Uses Linux evdev through the standard library (no pip package).
"""
import fcntl
import glob
import json
import os
import select
import struct
import sys
import time

ALT = {56, 100}
MODIFIERS = {29, 42, 54, 56, 97, 100, 125, 126}
EVENT = struct.Struct('@llHHi')


class DoubleAlt:
    def __init__(self, keys=None):
        self.keys = ALT if keys is None else keys
        self.pressed = set()
        self.candidate = None
        self.last = None
        self.cooldown = 0

    def reset(self):
        self.pressed.clear()
        self.candidate = self.last = None

    def feed(self, device, code, value, now):
        key = (device, code)
        if value == 2:
            return False
        if value == 1:
            if key in self.pressed:
                return False
            if not self.pressed and code in self.keys and now >= self.cooldown:
                self.candidate = (key, now)
            else:
                self.candidate = self.last = None
            self.pressed.add(key)
            return False
        if value != 0:
            return False
        self.pressed.discard(key)
        if not self.candidate or self.candidate[0] != key:
            return False
        _, started = self.candidate
        self.candidate = None
        if self.pressed or now - started > 0.35:
            self.last = None
            return False
        if self.last and self.last[0] == key and 0 <= started - self.last[1] <= 0.4:
            self.last = None
            self.cooldown = now + 0.4
            return True
        self.last = (key, now)
        return False


def ioctl_read(fd, number, size):
    data = bytearray(size)
    fcntl.ioctl(fd, 0x80000000 | (size << 16) | (ord('E') << 8) | number, data)
    return data


def has_bit(data, bit):
    return bool(data[bit // 8] & (1 << (bit % 8)))


def emit(**payload):
    print(json.dumps(payload), flush=True)


def main():
    devices = {}
    mode = next((arg.split('=', 1)[1] for arg in sys.argv if arg.startswith('--mode=')), 'double-alt')
    detector = DoubleAlt({'double-alt': ALT, 'double-ctrl': {29, 97}, 'custom': set()}[mode])
    next_scan = 0
    last_state = None
    test_only = '--test-device-only' in sys.argv and os.environ.get('VOXTUX_TEST') == '1'
    while True:
        if time.monotonic() >= next_scan:
            next_scan = time.monotonic() + 2
            for name in glob.glob('/dev/input/event*'):
                if name in devices:
                    continue
                fd = None
                try:
                    sys_device = '/sys/class/input/' + os.path.basename(name) + '/device'
                    virtual = '/devices/virtual/' in os.path.realpath(sys_device)
                    if test_only and not virtual:
                        continue
                    if virtual:
                        with open(sys_device + '/name') as source:
                            if not (test_only and source.read().strip() == 'VoxTux shortcut test'):
                                continue
                    fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
                    caps = ioctl_read(fd, 0x21, 96)  # EVIOCGBIT(EV_KEY)
                    if not (has_bit(caps, 30) and any(has_bit(caps, code) for code in ALT)):
                        os.close(fd)
                        continue
                    devices[name] = fd
                    # Keys held before the listener started must not form a tap.
                    held = ioctl_read(fd, 0x18, 96)  # EVIOCGKEY
                    detector.pressed.update((name, code) for code in range(768) if has_bit(held, code))
                except OSError:
                    if fd is not None:
                        devices.pop(name, None)
                        os.close(fd)
        ready, _, _ = select.select(list(devices.values()), [], [], 0.1)
        for name, fd in list(devices.items()):
            if fd not in ready:
                continue
            try:
                raw = os.read(fd, EVENT.size * 64)
                if not raw:
                    raise OSError('Keyboard disconnected')
                for offset in range(0, len(raw), EVENT.size):
                    seconds, micros, kind, code, value = EVENT.unpack_from(raw, offset)
                    if kind == 0 and code == 3:  # SYN_DROPPED: discard gesture, resync keys.
                        detector.reset()
                        for other, handle in devices.items():
                            held = ioctl_read(handle, 0x18, 96)
                            detector.pressed.update((other, key) for key in range(768) if has_bit(held, key))
                        break
                    if kind == 1 and detector.feed(name, code, value, seconds + micros / 1000000):
                        emit(toggle=True)
            except OSError:
                os.close(fd)
                del devices[name]
                detector.candidate = detector.last = None
                detector.pressed = {key for key in detector.pressed if key[0] != name}
        state = (len(devices), any(code in MODIFIERS for _, code in detector.pressed))
        if state != last_state:
            emit(keyboards=state[0], modifiers=state[1])
            last_state = state


if __name__ == '__main__':
    try:
        main()
    except (BrokenPipeError, KeyboardInterrupt):
        pass
