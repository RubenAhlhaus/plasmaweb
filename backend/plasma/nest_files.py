"""Nest layouts and nested programs: where they live and how they are named.

Layouts are saved as ``<first writable program prefix>/nest/<name>.nest.json``; a nested
program is the ``<name>.ngc`` next to the other programs. The browser builds the content, this
module only picks safe names and paths.
"""

from __future__ import annotations

import os
import re
import tempfile
from typing import Dict, List, Sequence, Union

LAYOUT_SUFFIX = ".nest.json"
NAME_MAX_LENGTH = 64
_NAME_PATTERN = re.compile(r"^[A-Za-z0-9 _.\-]{1,%d}$" % NAME_MAX_LENGTH)


class NestFileError(Exception):
    """A nest file operation was refused. ``code`` is the command error code."""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code


def check_name(name: str) -> str:
    """The name if it only uses ``[A-Za-z0-9 _.-]`` (max 64), else ``invalid_name``."""
    if (
        not isinstance(name, str)
        or not _NAME_PATTERN.match(name)
        or name.startswith(".")
        or name != name.strip()
    ):
        raise NestFileError(
            "invalid_name",
            "Names may only use letters, digits, space, underscore, dot and hyphen "
            f"(max {NAME_MAX_LENGTH}).",
        )
    return name


def program_directory(prefixes: Sequence[str]) -> str:
    """The first program prefix directory we can write to."""
    for prefix in prefixes:
        if os.path.isdir(prefix) and os.access(prefix, os.W_OK):
            return prefix
    raise NestFileError(
        "no_program_directory",
        "No writable [DISPLAY] PROGRAM_PREFIX directory to save into.",
    )


def nest_dir(prefixes: Sequence[str]) -> str:
    """``<first writable program prefix>/nest``, created on demand."""
    path = os.path.join(program_directory(prefixes), "nest")
    try:
        os.makedirs(path, exist_ok=True)
    except OSError as exc:
        raise NestFileError("write_failed", str(exc)) from exc
    return path


def write_atomic(path: str, content: str) -> None:
    """Temp file + ``os.replace`` so a reader never sees half a file."""
    tmp_path = None
    try:
        fd, tmp_path = tempfile.mkstemp(
            dir=os.path.dirname(path), prefix=".lcncgui_", suffix=".tmp", text=False
        )
        try:
            os.write(fd, content.encode("utf-8"))
        finally:
            os.close(fd)
        os.replace(tmp_path, path)
        tmp_path = None
    except OSError as exc:
        raise NestFileError("write_failed", str(exc)) from exc
    finally:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def save_layout(prefixes: Sequence[str], name: str, content: str, overwrite: bool) -> str:
    check_name(name)
    path = os.path.join(nest_dir(prefixes), name + LAYOUT_SUFFIX)
    if os.path.exists(path) and not overwrite:
        raise NestFileError("file_exists", f"A layout named {name!r} already exists.")
    write_atomic(path, content)
    return path


def list_layouts(prefixes: Sequence[str]) -> List[Dict[str, Union[str, float]]]:
    """``[{name, modified}]`` (modified is epoch seconds), newest first."""
    try:
        directory = os.path.join(program_directory(prefixes), "nest")
    except NestFileError:
        return []
    layouts: List[Dict[str, Union[str, float]]] = []
    try:
        entries = os.listdir(directory)
    except OSError:
        return []
    for entry in entries:
        if not entry.endswith(LAYOUT_SUFFIX):
            continue
        name = entry[: -len(LAYOUT_SUFFIX)]
        try:
            check_name(name)
            modified = os.stat(os.path.join(directory, entry)).st_mtime
        except (NestFileError, OSError):
            continue
        layouts.append({"name": name, "modified": modified})
    layouts.sort(key=lambda item: float(item["modified"]), reverse=True)
    return layouts


def read_layout(prefixes: Sequence[str], name: str) -> str:
    check_name(name)
    path = os.path.join(program_directory(prefixes), "nest", name + LAYOUT_SUFFIX)
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read()
    except FileNotFoundError as exc:
        raise NestFileError("not_found", f"No layout named {name!r}.") from exc
    except OSError as exc:
        raise NestFileError("read_failed", str(exc)) from exc


def ngc_path(prefixes: Sequence[str], name: str) -> str:
    check_name(name)
    return os.path.join(program_directory(prefixes), name + ".ngc")
