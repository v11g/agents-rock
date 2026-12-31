"""One JSON line with this container's cgroup v2 counters: the Python twin of cgroup-read.cjs."""
import json
import os
import re
from pathlib import Path

DIR = Path(os.environ.get('PERF_CGROUP', '/sys/fs/cgroup'))


def text(name: str):
    try:
        return (DIR / name).read_text()
    except OSError:
        return None


def first(name: str, pattern: str):
    m = re.search(pattern, text(name) or '', re.M)
    return int(m[1]) if m else None


def largest(io, key: str):
    # shortcut: max device, not sum — stacked dm devices repeat bytes; hosts with several independent disks undercount
    if io is None:
        return None
    return max((int(n) for n in re.findall(rf'\b{key}=(\d+)', io)), default=0)


if __name__ == '__main__':
    io = text('io.stat')
    print(json.dumps({
        'memoryCurrent': first('memory.current', r'^(\d+)'),
        'memoryPeak': first('memory.peak', r'^(\d+)'),
        'cpuUsec': first('cpu.stat', r'^usage_usec (\d+)'),
        'ioRead': largest(io, 'rbytes'),
        'ioWrite': largest(io, 'wbytes'),
    }))
