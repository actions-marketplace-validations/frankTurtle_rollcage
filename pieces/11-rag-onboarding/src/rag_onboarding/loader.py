"""Read source files into numbered lines."""

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class SourceFile:
    """`path` is `<folder name>/<relative path>` (or the file name for a file source), the form
    citations print."""

    path: str
    lines: list[str]


def _wanted(file: Path, extensions: frozenset[str]) -> bool:
    return file.suffix in extensions or file.name in extensions


def load_files(roots: Iterable[Path], extensions: frozenset[str]) -> list[SourceFile]:
    """Load wanted text files under each root, sorted by path. Undecodable files are skipped.

    A root may be a folder or a single file. Paths are relative to the root's parent folder, so a
    file source `README.md` cites as `README.md` and a folder `docs` as `docs/<file>`.
    """
    out: list[SourceFile] = []
    for root in roots:
        if root.is_file():
            files = [root]
        elif root.is_dir():
            files = sorted(p for p in root.rglob("*") if p.is_file() and _wanted(p, extensions))
        else:
            raise FileNotFoundError(f"source not found: {root}")
        for file in files:
            try:
                text = file.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            rel = file.relative_to(root.parent).as_posix()
            out.append(SourceFile(path=rel, lines=text.splitlines()))
    return sorted(out, key=lambda f: f.path)
