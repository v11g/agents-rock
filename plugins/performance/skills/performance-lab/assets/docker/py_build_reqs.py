"""Ask the project's build backend which extra requirements a wheel build needs.

Runs offline in the image's hooks stage (project code may run here). Usage: py_build_reqs.py OUT_FILE
"""
import importlib
import sys
import tomllib
from pathlib import Path

LEGACY = "setuptools.build_meta:__legacy__"


def backend(root: Path) -> object:
    path = root / "pyproject.toml"
    system = tomllib.loads(path.read_text()).get("build-system", {}) if path.exists() else {}
    for extra in reversed(system.get("backend-path", [])):
        sys.path.insert(0, str((root / extra).resolve()))
    name, _, attr = system.get("build-backend", LEGACY).partition(":")
    obj = importlib.import_module(name)
    for part in filter(None, attr.split(".")):
        obj = getattr(obj, part)
    return obj


def main(out: Path) -> None:
    hook = getattr(backend(Path.cwd()), "get_requires_for_build_wheel", None)
    out.write_text("".join(f"{req}\n" for req in (hook({}) if hook else [])))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
