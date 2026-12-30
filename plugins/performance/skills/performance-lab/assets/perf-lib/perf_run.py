"""perf_run.py --script <file> | --module <name> -- <args>: runs the app as python would, sampling every thread.

cProfile sees only the thread that enabled it, so handlers on worker threads would vanish; this samples
sys._current_frames() every 5 ms instead, the way V8 samples Node. Servers: between /perf/start and /perf/stop
(same files as perf-agent.cjs, key = pid). Scripts (PERF_WINDOW=all): from start to exit.
PERF_WINDOW=time: script time only, no sampler.
"""
import atexit
import json
import os
import runpy
import sys
import threading
import time
from pathlib import Path

DIR = Path(os.environ.get('PERF_DIR', '/perf'))
HERE = os.path.realpath(os.path.dirname(__file__))
KEY = str(os.getpid())
STEP_S = 0.005
UNIT_NS = 10_000_000  # one observation = 10 ms of CPU (intervalMs)
USAGE = 'usage: perf_run.py --script <file> | --module <name> -- <args>'


def cpu_ns(native_id: int) -> int:
    """CPU time of one thread in ns; -1 when it cannot be read. schedstat is exact; stat's utime + stime
    is the fallback (whole clock ticks, so a short request thread would show 0)."""
    task = f'/proc/self/task/{native_id}/'
    try:
        with open(task + 'schedstat') as f:
            return int(f.read().split()[0])
    except OSError:
        pass
    try:
        with open(task + 'stat') as f:
            fields = f.read().rsplit(')', 1)[1].split()
    except OSError:
        return -1
    return (int(fields[11]) + int(fields[12])) * 1_000_000_000 // os.sysconf('SC_CLK_TCK')


class Sampler:
    def __init__(self) -> None:
        self.active = False
        self.closing = False

    def run(self, until) -> None:
        """Samples every STEP_S until until() holds; runs on its own thread, which tick() skips."""
        self.me, self.ticks, self.busy, self.frames = threading.get_ident(), 0, 0, {}
        # Threads alive at the window's start count from now; threads born later count from 0 (keyed by native id,
        # since thread-per-request servers reuse idents at once).
        self.last = {t.native_id: cpu_ns(t.native_id) for t in threading.enumerate()}
        self.active = True
        (DIR / f'{KEY}.started').write_text(KEY)
        while not until():
            self.tick()
            time.sleep(STEP_S)

    def tick(self) -> None:
        """Busy is decided by CPU: a thread waiting in C (sleep, recv) keeps its Python frame on top."""
        self.ticks += 1
        frames = sys._current_frames()
        for t in threading.enumerate():
            if t.ident == self.me or t.ident not in frames:
                continue
            now, before = cpu_ns(t.native_id), self.last.get(t.native_id, 0)
            self.last[t.native_id] = now
            if now > before:
                self.observe(frames[t.ident], (now - before) / UNIT_NS)

    def observe(self, frame, steps: float) -> None:
        """steps: CPU since the last tick in 10 ms units (GIL waits stretch ticks past 5 ms): innermost frame to self,
        each distinct function on the stack once to total."""
        self.busy += steps
        seen, inner = set(), True
        while frame is not None:
            code = frame.f_code
            key = (code.co_filename, code.co_firstlineno, code.co_name)
            row = self.frames.setdefault(key, [0, 0])
            row[0] += steps * inner
            row[1] += steps * (key not in seen)
            seen.add(key)
            frame, inner = frame.f_back, False

    def save(self) -> None:
        # run_path('app.py') compiles __main__ under a relative name; python itself reports it absolute.
        frames = [{'file': k[0] if k[0].startswith('<') else os.path.abspath(k[0]), 'line': k[1], 'name': k[2], 'self': round(v[0], 3), 'total': round(v[1], 3)}
                  for k, v in self.frames.items()]
        data = {'intervalMs': 10, 'ticks': self.ticks, 'busyObservations': round(self.busy, 3), 'frames': frames}
        (DIR / f'{KEY}.samples.json').write_text(json.dumps(data))
        (DIR / f'{KEY}.done').write_text('')
        self.active = False

    def close(self, thread: threading.Thread) -> None:
        """Script window end (atexit): stop the sampler thread, then write from this one."""
        self.closing = True
        thread.join(1)
        self.save()


def serve(sampler: Sampler) -> None:
    """Server window: polls DIR every 100 ms, like perf-agent.cjs."""
    while True:
        time.sleep(0.1)
        if (DIR / 'start').exists() and not (DIR / 'stop').exists():
            sampler.run(lambda: (DIR / 'stop').exists())
            sampler.save()


def start_window() -> None:
    window, sampler = os.environ.get('PERF_WINDOW'), Sampler()
    if window not in ('all', 'time'):
        threading.Thread(target=serve, args=(sampler,), daemon=True).start()
        atexit.register(lambda: sampler.active and (DIR / f'{KEY}.gone').write_text(''))
        return
    if window == 'all':
        thread = threading.Thread(target=sampler.run, args=(lambda: sampler.closing,), daemon=True)
        thread.start()
        atexit.register(sampler.close, thread)
    # Script time, from just before the entry loads to exit; registered last, so it runs first and skips the save.
    t0 = time.monotonic()
    atexit.register(lambda: (DIR / 'script-time.json').write_text(json.dumps({'seconds': time.monotonic() - t0})))


def hand_over(argv: list) -> None:
    """Runs the target exactly like python <script> / python -m <module>, without /perf-lib on sys.path."""
    sys.path[:] = [p for p in sys.path if os.path.realpath(p or '.') != HERE]
    sys.argv = [argv[1], *argv[3:]]
    if argv[0] == '--script':
        sys.path.insert(0, os.path.dirname(os.path.abspath(argv[1])))
        runpy.run_path(argv[1], run_name='__main__')
    else:
        sys.path.insert(0, os.getcwd())
        runpy.run_module(argv[1], run_name='__main__', alter_sys=True)


if __name__ == '__main__':
    args = sys.argv[1:]
    if len(args) < 3 or args[0] not in ('--script', '--module') or args[2] != '--':
        sys.exit(USAGE)
    start_window()
    hand_over(args)
