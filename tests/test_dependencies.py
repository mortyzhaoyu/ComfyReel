from __future__ import annotations

import ast
import re
import sys
import tomllib
from importlib.metadata import packages_distributions
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
COMFY = next(p for p in REPO.parents if (p / "comfy").is_dir() and (p / "requirements.txt").is_file())
SKIP = {"tests", "scripts", "node_modules", "dist", "research", ".worktrees", ".git", ".out", "__pycache__"}
DISTRIBUTIONS = packages_distributions()


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def requirements(path: Path) -> set[str]:
    names = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#")[0].strip()
        if line and not line.startswith("-"):
            names.add(norm(re.split(r"[\s<>=!~;\[@]", line)[0]))
    return names


def imports() -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    for root, dirs, files in REPO.walk():
        dirs[:] = [d for d in dirs if d not in SKIP]
        for path in (root / f for f in files if f.endswith(".py")):
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), str(path))):
                if isinstance(node, ast.Import):
                    names = [a.name for a in node.names]
                elif isinstance(node, ast.ImportFrom) and node.level == 0:
                    names = [node.module]
                else:
                    continue
                for name in names:
                    found.setdefault(name.split(".")[0], set()).add(str(path.relative_to(REPO)))
    return found


def comfy_modules() -> set[str]:
    return {p.stem for p in COMFY.glob("*.py")} | {p.name for p in COMFY.iterdir() if p.is_dir() and any(p.glob("*.py"))}


def distributions(module: str) -> set[str]:
    return {norm(d) for d in DISTRIBUTIONS.get(module, [])}


def own_requirements() -> set[str]:
    return requirements(REPO / "requirements.txt")


def test_requirements_match_pyproject():
    project = tomllib.loads((REPO / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    assert own_requirements() == {norm(re.split(r"[\s<>=!~;\[@]", d)[0]) for d in project.get("dependencies", [])}


def test_every_import_is_provided():
    allowed = requirements(COMFY / "requirements.txt") | own_requirements()
    internal = comfy_modules() | set(sys.stdlib_module_names)
    unknown = {m: sorted(files) for m, files in imports().items() if m not in internal and not distributions(m) & allowed}
    assert not unknown, f"imports not provided by the stdlib, ComfyUI or requirements.txt: {unknown}"


def test_every_requirement_is_imported():
    used = set().union(*(distributions(m) for m in imports()))
    assert not own_requirements() - used, f"unused requirements: {sorted(own_requirements() - used)}"
