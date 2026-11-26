"""list-files.py <root>: JSON list of files under root (relative, '/'-separated), as the image holds them."""
import json
import os
import sys

SKIP = {'node_modules', '.venv', 'site-packages'}
SYSTEM = {'/perf-lib', '/proc', '/sys', '/dev'}
MAX = 20000


def keep_dir(top: str, name: str) -> bool:
    return name not in SKIP and not name.startswith('.') and os.path.join(top, name) not in SYSTEM


def regular(path: str) -> bool:
    return os.path.isfile(path) and not os.path.islink(path)


def walk(root: str) -> list:
    out = []
    for top, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if keep_dir(top, d)]
        paths = [os.path.join(top, f) for f in files]
        out += [os.path.relpath(p, root).replace(os.sep, '/') for p in paths if regular(p)]
        if len(out) >= MAX:
            break
    return sorted(out[:MAX])


if __name__ == '__main__':
    print(json.dumps(walk(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else '/'))))
