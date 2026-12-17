"""Load an isolated copy of the node package for tests and tooling.

Importing the package writes default preset files next to its sources, so nothing here imports the
working tree directly: every load goes through a copy in a caller-provided temporary directory.
"""

from __future__ import annotations

import importlib.util
import re
import shutil
import sys
import tempfile
import types
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
PACKAGE_NAME = "filmhouse"
# `.coveragerc` maps this directory name back to the repository root. It must not equal the
# repository folder name: path patterns are case-insensitive on Windows.
COPY_DIR_NAME = "filmhouse_pkg_copy"
PACKAGE_FILES = (
    "__init__.py",
    "filmhouse_nodes.py",
    "_host.py",
    "color_fx_common.py",
    "color_fx_torch.py",
    "filmhouse_schema.py",
    "preset_store.py",
    "utils.py",
)
PACKAGE_DIRS = ("presets", "web")


@dataclass(frozen=True)
class LoadedPackage:
    root: Path
    package: types.ModuleType
    core: types.ModuleType
    fx: types.ModuleType
    fx_torch: types.ModuleType
    utils: types.ModuleType
    schema: types.ModuleType
    routes: object | None

    def node_class(self, node_type: str) -> type:
        for cls in self.package.NODE_CLASS_MAPPINGS.values():
            if cls.NODE_TYPE == node_type:
                return cls
        raise KeyError(node_type)


def upstream_pattern() -> re.Pattern | None:
    """The upstream names, from the git-ignored local file; no tracked file spells them. None when the file is absent."""
    path = REPO_ROOT / ".planning" / "release_names_pattern.txt"
    return re.compile(path.read_text(encoding="utf-8").strip(), re.IGNORECASE) if path.is_file() else None


def copy_package(parent: Path, directory_name: str = COPY_DIR_NAME) -> Path:
    root = Path(parent) / directory_name
    root.mkdir(parents=True)
    for name in PACKAGE_FILES:
        shutil.copy2(REPO_ROOT / name, root / name)
    for name in PACKAGE_DIRS:
        shutil.copytree(REPO_ROOT / name, root / name)
    return root


def _fake_server_module() -> tuple[types.ModuleType, object]:
    from aiohttp import web

    routes = web.RouteTableDef()
    module = types.ModuleType("server")
    module.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=routes))
    return module, routes


def stand_in_model_management(device: str) -> types.ModuleType:
    """Put a `comfy.model_management` in `sys.modules` that answers as ComfyUI does on a GPU host.

    Compute on `device`, IMAGE and MASK on the CPU. For runs that use a GPU without starting ComfyUI.
    """
    import torch

    def free_memory(target):
        if target.type != "cuda":
            return 1 << 40
        stats = torch.cuda.memory_stats(target)
        cached = stats.get("reserved_bytes.all.current", 0) - stats.get("active_bytes.all.current", 0)
        return torch.cuda.mem_get_info(target)[0] + cached

    management = types.ModuleType("comfy.model_management")
    management.get_torch_device = lambda: torch.device(device)
    management.intermediate_device = lambda: torch.device("cpu")
    management.get_free_memory = free_memory
    management.soft_empty_cache = lambda: torch.cuda.empty_cache() if torch.cuda.is_available() else None
    comfy = types.ModuleType("comfy")
    comfy.model_management = management
    sys.modules["comfy"] = comfy
    sys.modules["comfy.model_management"] = management
    return management


def load_package(parent: Path, fake_server: bool = True) -> LoadedPackage:
    """Copy the package under `parent` and import the copy, with or without a fake ComfyUI server."""
    root = copy_package(parent)
    for name in [m for m in sys.modules if m == PACKAGE_NAME or m.startswith(PACKAGE_NAME + ".")]:
        del sys.modules[name]

    previous_server = sys.modules.pop("server", None)
    routes = None
    if fake_server:
        sys.modules["server"], routes = _fake_server_module()

    spec = importlib.util.spec_from_file_location(
        PACKAGE_NAME, root / "__init__.py", submodule_search_locations=[str(root)]
    )
    package = importlib.util.module_from_spec(spec)
    sys.modules[PACKAGE_NAME] = package
    try:
        spec.loader.exec_module(package)
    finally:
        sys.modules.pop("server", None)
        if previous_server is not None:
            sys.modules["server"] = previous_server

    return LoadedPackage(
        root=root,
        package=package,
        core=sys.modules[f"{PACKAGE_NAME}.filmhouse_nodes"],
        fx=sys.modules[f"{PACKAGE_NAME}.color_fx_common"],
        fx_torch=sys.modules[f"{PACKAGE_NAME}.color_fx_torch"],
        utils=sys.modules[f"{PACKAGE_NAME}.utils"],
        schema=sys.modules[f"{PACKAGE_NAME}.filmhouse_schema"],
        routes=routes,
    )


def check_import() -> None:
    """Import the package the way a host without ComfyUI `server` would; raise on any problem."""
    with tempfile.TemporaryDirectory() as tmp:
        loaded = load_package(Path(tmp), fake_server=False)
        if loaded.core.PromptServer is not None:
            raise RuntimeError("a ComfyUI `server` module is importable; this check needs its absence")
        count = len(loaded.package.NODE_CLASS_MAPPINGS)
        if count != 16:
            raise RuntimeError(f"expected 16 node classes, found {count}")
        if set(loaded.package.NODE_DISPLAY_NAME_MAPPINGS) != set(loaded.package.NODE_CLASS_MAPPINGS):
            raise RuntimeError("display-name keys differ from node class keys")
        print(f"import check: {count} node classes, no ComfyUI server")
