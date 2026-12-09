"""threads.py <mode>: one or two threads spin while the others wait in C (sleep, recv, Event.wait)."""
import socket
import sys
import threading
import time


def spin():
    end = time.perf_counter() + 0.6
    while time.perf_counter() < end:
        pass


def napper():
    time.sleep(0.6)


def receiver(sock):
    sock.recv(1)


def idler(event):
    event.wait()


def main(mode):
    a, b = socket.socketpair()
    event = threading.Event()
    sides = {'sleep': [(napper, ())], 'recv': [(receiver, (a,))], 'idle': [(idler, (event,))] * 3, 'two': []}[mode]
    spins = [threading.Thread(target=spin) for _ in range(2 if mode == 'two' else 1)]
    others = [threading.Thread(target=f, args=args) for f, args in sides]
    for t in spins + others:
        t.start()
    for t in spins:
        t.join()
    event.set()
    b.send(b'x')
    for t in others:
        t.join()


if __name__ == '__main__':
    main(sys.argv[1])
