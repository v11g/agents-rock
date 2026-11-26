"""Dependency lists for the generic Python image, under the same policy as config.

--mode DIR   packaged | requirements
--deps DIR   what to download: build requires + static [project].dependencies, or -r requirements.txt
--build DIR  [build-system].requires
--check FILE exit 1 on any line that is not a plain "name[extras] specifier"
"""
import re
import sys
import tomllib
from pathlib import Path

OP = r"(===?|~=|!=|<=?|>=?)\s*[\w.*+!-]+"
REQ = re.compile(rf"^[A-Za-z0-9][\w.-]*(\[[\w.,\s-]*\])?\s*({OP}(\s*,\s*{OP})*)?\s*(;[^@]*)?$")
DEFAULT_BUILD = ["setuptools>=40.8.0", "wheel"]


def check(lines: list[str]) -> list[str]:
    for raw in lines:
        line = re.sub(r"(^|\s)#.*$", "", raw).strip()
        if line and not REQ.match(line):
            sys.exit(f"requirement not allowed (plain name[extras] specifier only): {raw.strip()}")
    return lines


def load(root: Path) -> dict:
    path = root / "pyproject.toml"
    return tomllib.loads(path.read_text()) if path.exists() else {}


def mode(root: Path) -> str:
    return "packaged" if "project" in load(root) or (root / "setup.py").exists() else "requirements"


def build_requires(root: Path) -> list[str]:
    return check(load(root).get("build-system", {}).get("requires", DEFAULT_BUILD))


def deps(root: Path) -> list[str]:
    if mode(root) == "requirements":
        return [f"-r {(root / 'requirements.txt').resolve()}"]
    project = load(root).get("project")
    if project is None or "dependencies" in project.get("dynamic", []):
        sys.exit("dependencies are dynamic (setup.py or [project].dynamic): stop and ask the human")
    return build_requires(root) + check(project.get("dependencies", []))


ACTIONS = {
    "--mode": lambda p: [mode(p)],
    "--deps": deps,
    "--build": build_requires,
    "--check": lambda p: check(p.read_text().splitlines()) and [],
}

if __name__ == "__main__":
    out = ACTIONS[sys.argv[1]](Path(sys.argv[2]))
    print("\n".join(out))
