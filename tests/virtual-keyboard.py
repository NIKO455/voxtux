"""Disposable uinput keyboard for desktop integration tests only."""
import fcntl
import os
import struct
import sys
import time

fd = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
fcntl.ioctl(fd, 0x40045564, 1)
for key in (15, 29, 30, 32, 42, 56, 97, 100, 125, 126):
    fcntl.ioctl(fd, 0x40045565, key)
os.write(fd, struct.pack('80sHHHHi', b'VoxTux shortcut test', 3, 0x1234, 0x5678, 1, 0) + bytes(64 * 4 * 4))
fcntl.ioctl(fd, 0x5501)


def key(code, value):
    # Let the kernel timestamp events for each reader's configured clock.
    os.write(fd, struct.pack('@llHHi', 0, 0, 1, code, value))
    os.write(fd, struct.pack('@llHHi', 0, 0, 0, 0, 0))
    time.sleep(0.04)


try:
    print('ready', flush=True)
    for line in sys.stdin:
        command = line.strip()
        alt = 29 if command == 'ctrl-double' else 100 if command == 'right-double' else 56
        if command in ('double', 'right-double', 'ctrl-double'):
            for _ in range(2):
                key(alt, 1)
                key(alt, 0)
        elif command == 'single':
            key(alt, 1)
            key(alt, 0)
        elif command == 'chord':
            key(alt, 1)
            key(42, 1)
            key(42, 0)
            key(alt, 0)
        elif command in ('super-custom', 'super-test'):
            key(125, 1)
            key(56, 1)
            if command == 'super-test':
                key(29, 1)
            key(32, 1)
            key(32, 0)
            if command == 'super-test':
                key(29, 0)
            key(56, 0)
            key(125, 0)
        print('done', flush=True)
finally:
    fcntl.ioctl(fd, 0x5502)
    os.close(fd)
