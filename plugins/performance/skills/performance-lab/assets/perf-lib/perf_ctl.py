"""perf_ctl.py start|stop|list: the Python twin of perf-ctl.cjs, run outside perf_run.py so it is never sampled."""
import os
import shutil
import sys
import time
from pathlib import Path

DIR = Path(os.environ.get('PERF_DIR', '/perf'))


def wait_for(ok, seconds: float, what: str) -> None:
    end = time.monotonic() + seconds
    while not ok():
        if time.monotonic() > end:
            sys.exit(f'perf_ctl: timed out after {seconds:g} s waiting for {what}')
        time.sleep(0.1)


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def pending() -> list:
    """Keys still sampling: acknowledged, not done or gone, and their process alive."""
    names = {p.name for p in DIR.iterdir()}
    keys = [n[:-len('.started')] for n in names if n.endswith('.started')]
    keys = [k for k in keys if k + '.done' not in names and k + '.gone' not in names]
    return [k for k in keys if alive(int((DIR / f'{k}.started').read_text()))]


def start() -> None:
    """The previous window's files were copied out already; a fresh window starts empty."""
    for p in DIR.iterdir():
        shutil.rmtree(p) if p.is_dir() else p.unlink()
    (DIR / 'start').write_text('')
    wait_for(lambda: any(p.name.endswith('.started') for p in DIR.iterdir()), 10, 'a profiler acknowledgement')


def stop() -> None:
    (DIR / 'start').unlink(missing_ok=True)
    (DIR / 'stop').write_text('')
    wait_for(lambda: not pending(), 30, 'every profile')


COMMANDS = {'start': start, 'stop': stop, 'list': lambda: print('\n'.join(sorted(p.name for p in DIR.iterdir())))}

if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd not in COMMANDS:
        print('usage: perf_ctl.py start|stop|list', file=sys.stderr)
        sys.exit(2)
    COMMANDS[cmd]()
