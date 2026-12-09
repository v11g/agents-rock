"""pkg_files.py <dist>: {"ownPackages", "packageRoots"} of an installed distribution, read from its RECORD.

packageRoots lists every .py file the dist installed (relative to site-packages); ownPackages their top-level names.
"""
import json
import sys
from importlib.metadata import distribution
from pathlib import PurePosixPath


def own_files(dist: str) -> list:
    """Scripts (../bin), metadata and bytecode are left out."""
    paths = [PurePosixPath(str(f)) for f in distribution(dist).files or []]
    return sorted(str(p) for p in paths if p.suffix == '.py' and '..' not in p.parts and '__pycache__' not in p.parts)


if __name__ == '__main__':
    files = own_files(sys.argv[1])
    tops = sorted({PurePosixPath(f).parts[0].removesuffix('.py') for f in files})
    print(json.dumps({'ownPackages': tops, 'packageRoots': files}))
