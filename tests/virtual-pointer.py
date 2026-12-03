"""Disposable relative pointer for native Wayland desktop integration tests."""
import fcntl
import os
import struct
import sys
import time

fd = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
fcntl.ioctl(fd, 0x40045564, 1)  # EV_KEY
fcntl.ioctl(fd, 0x40045565, 272)  # BTN_LEFT
fcntl.ioctl(fd, 0x40045564, 2)  # EV_REL
for axis in (0, 1):
    fcntl.ioctl(fd, 0x40045566, axis)
fcntl.ioctl(fd, 0x4004556E, 0)  # INPUT_PROP_POINTER
os.write(fd, struct.pack('80sHHHHi', b'VoxTux pointer test', 3, 0x1234, 0x5679, 1, 0) + bytes(256 * 4))
fcntl.ioctl(fd, 0x5501)


def event(kind, code, value):
    # Let the kernel assign a monotonic timestamp. Wall time can stall libinput.
    os.write(fd, struct.pack('@llHHi', 0, 0, kind, code, value))


try:
    time.sleep(0.5)  # Allow libinput to discover this temporary device.
    print('ready', flush=True)
    for line in sys.stdin:
        values = line.split()
        if values[0] == 'move':
            event(2, 0, int(values[1])); event(2, 1, int(values[2])); event(0, 0, 0)
        elif values[0] == 'click':
            event(1, 272, 1); event(0, 0, 0)
            time.sleep(0.08)
            event(1, 272, 0); event(0, 0, 0)
        print('done', flush=True)
finally:
    fcntl.ioctl(fd, 0x5502)
    os.close(fd)
