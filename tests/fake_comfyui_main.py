"""A stand-in for ComfyUI's main.py, so the E2E harness can be tested without a host.

It implements only what the harness uses: startup arguments, loading the node package from
--base-directory, /system_stats, /object_info, /prompt (with the refusals the host checks look for),
/history, LoadImage, EmptyLatentImage, SaveImage, a node's `ui` output and, for a class with
HAS_INTERMEDIATE_OUTPUT, its replay when the node is answered from the cache, the package's own routes,
their /api copies, /view for an input file, the package's web directory, a `folder_paths` with the user
directory, and IS_CHANGED in the cache key. Passing against it says nothing about a real host.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import inspect
import json
import os
import sys
import types
import uuid
from pathlib import Path

import numpy as np
import torch
from aiohttp import web
from PIL import Image


def load_nodes(package_dir: Path, routes):
    server = types.ModuleType("server")
    server.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=routes))
    sys.modules["server"] = server
    spec = importlib.util.spec_from_file_location(
        "fake_host_pack", package_dir / "__init__.py", submodule_search_locations=[str(package_dir)]
    )
    package = importlib.util.module_from_spec(spec)
    sys.modules["fake_host_pack"] = package
    spec.loader.exec_module(package)
    return package.NODE_CLASS_MAPPINGS


def executor(classes: dict, inputs: Path, outputs: Path):
    """`execute(prompt)`: the `ui` of each node of a prompt, with a cache that lasts as long as the function."""
    cache: dict = {}

    def signature(prompt: dict, node_id: str) -> str:
        node = prompt[node_id]
        values = {
            name: signature(prompt, value[0]) if isinstance(value, list) else value
            for name, value in node["inputs"].items()
        }
        if node["class_type"] == "LoadImage":
            values["bytes"] = hashlib.sha256((inputs / values["image"]).read_bytes()).hexdigest()
        cls = classes.get(node["class_type"])
        if cls is not None:
            values["is_changed"] = cls.IS_CHANGED(None, node["inputs"]["preset"], node["inputs"]["raw_settings"])
        return json.dumps([node_id, node["class_type"], values], sort_keys=True)

    def execute(prompt: dict) -> dict:
        results: dict = {}
        saved: dict = {}
        for node_id, node in prompt.items():
            values = node["inputs"]
            if node["class_type"] == "LoadImage":
                pixels = np.asarray(Image.open(inputs / values["image"]).convert("RGB"), dtype=np.float32) / 255.0
                results[node_id] = (torch.from_numpy(pixels.copy())[None],)
            elif node["class_type"] == "SaveImage":
                source, slot = values["images"]
                image = results[source][slot][0].numpy()
                name = f"{values['filename_prefix']}_00001_.png"
                Image.fromarray(np.clip(255.0 * image, 0, 255).astype(np.uint8)).save(outputs / name)
                saved[node_id] = {"images": [{"filename": name, "subfolder": "", "type": "output"}]}
            else:
                key = signature(prompt, node_id)
                executed = key not in cache
                if executed:
                    instance = classes[node["class_type"]]()
                    links = {name: results[link[0]][link[1]] for name, link in values.items() if isinstance(link, list)}
                    cache[key] = instance.apply(
                        preset=values["preset"], raw_settings=values["raw_settings"], unique_id=node_id, **links
                    )
                results[node_id] = cache[key]["result"]
                # The host's rule when the whole prompt comes from the cache (execution.py:849-856 at ComfyUI
                # 8211077f): a node that did not execute sends its cached `ui` again only when its class has
                # HAS_INTERMEDIATE_OUTPUT. Not modeled: a cached node the host does visit sends it whatever the
                # flag (execution.py:469).
                flagged = getattr(classes[node["class_type"]], "HAS_INTERMEDIATE_OUTPUT", False)
                if cache[key]["ui"] and (executed or flagged):
                    saved[node_id] = cache[key]["ui"]
        return saved

    return execute


def numba_standin() -> None:
    """Write the way numba's `cache=True` does, so the harness's numba redirect can be tested without a real host.

    Numba writes a temporary file next to the compiled source and then replaces the index file with it. Here the source's
    directory is the fake checkout's (this file is copied there as main.py) and NUMBA_CACHE_DIR, when set, moves the write.
    FAKE_NUMBA_INTO_CHECKOUT=1 ignores NUMBA_CACHE_DIR: the defect the harness's check must catch. Replacing a file inside an
    existing directory changes that directory's mtime, which is the real case of a checkout that already has a `__pycache__`.
    """
    configured = os.environ.get("NUMBA_CACHE_DIR")
    forced = os.environ.get("FAKE_NUMBA_INTO_CHECKOUT") == "1"
    target = Path(configured) if configured and not forced else Path(__file__).parent / "__pycache__"
    target.mkdir(parents=True, exist_ok=True)
    temporary = target / "standin.nbi.tmp"
    temporary.write_bytes(b"index")
    os.replace(temporary, target / "standin.nbi")
    print(f"FAKE-NUMBA NUMBA_CACHE_DIR={configured or '-'}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    names = ("--base-directory", "--user-directory", "--input-directory", "--output-directory", "--listen")
    for name in (*names, "--database-url"):
        parser.add_argument(name, required=True)
    parser.add_argument("--port", type=int, required=True)
    options, _ = parser.parse_known_args()
    numba_standin()
    base, inputs, outputs = map(Path, (options.base_directory, options.input_directory, options.output_directory))

    package_dir = base / "custom_nodes" / "ComfyUI-FilmHouse"
    folder_paths = types.ModuleType("folder_paths")
    folder_paths.get_user_directory = lambda: options.user_directory
    sys.modules["folder_paths"] = folder_paths
    routes = web.RouteTableDef()
    classes = load_nodes(package_dir, routes)
    print(f"Import times for custom nodes:\n   0.0 seconds: {package_dir}", flush=True)
    history: dict = {}

    def node_errors(prompt: dict) -> dict:
        """The host's rules for a link's type and for VALIDATE_INPUTS, as far as the host checks use them."""
        core_outputs = {"LoadImage": ("IMAGE", "MASK"), "EmptyLatentImage": ("LATENT",)}
        errors: dict = {}
        for node_id, node in prompt.items():
            cls = classes.get(node["class_type"])
            if cls is None:
                continue
            declared = {**cls.INPUT_TYPES()["required"], **cls.INPUT_TYPES().get("optional", {})}
            arguments = inspect.getfullargspec(cls.VALIDATE_INPUTS).args
            found = []
            for name, value in node["inputs"].items():
                if not isinstance(value, list) or "input_types" in arguments:
                    continue
                source = prompt[value[0]]["class_type"]
                received = (core_outputs.get(source) or classes[source].RETURN_TYPES)[value[1]]
                if received != declared[name][0]:
                    found.append({"type": "return_type_mismatch", "details": f"{name}, {received} mismatch"})
            verdict = cls.VALIDATE_INPUTS(preset=node["inputs"]["preset"], raw_settings=node["inputs"]["raw_settings"])
            if verdict is not True:
                found.append({"type": "custom_validation_failed", "details": f"preset - {verdict}"})
            if found:
                errors[node_id] = {"errors": found}
        return errors

    execute = executor(classes, inputs, outputs)

    @routes.get("/system_stats")
    async def system_stats(request):
        return web.json_response({"system": {"argv": sys.argv}, "devices": []})

    @routes.get("/object_info")
    async def object_info(request):
        return web.json_response(
            {
                name: {"input": cls.INPUT_TYPES(), "output": cls.RETURN_TYPES, "output_name": cls.RETURN_NAMES}
                for name, cls in classes.items()
            }
        )

    @routes.post("/prompt")
    async def queue_prompt(request):
        prompt = (await request.json())["prompt"]
        errors = node_errors(prompt)
        if errors:
            body = {"error": {"type": "prompt_outputs_failed_validation"}, "node_errors": errors}
            return web.json_response(body, status=400)
        prompt_id = uuid.uuid4().hex
        outputs_by_node = execute(prompt)
        history[prompt_id] = {"outputs": outputs_by_node, "status": {"status_str": "success", "completed": True}}
        return web.json_response({"prompt_id": prompt_id, "node_errors": {}})

    @routes.get("/history/{prompt_id}")
    async def get_history(request):
        prompt_id = request.match_info["prompt_id"]
        return web.json_response({prompt_id: history[prompt_id]} if prompt_id in history else {})

    @routes.get("/view")
    async def view(request):
        return web.FileResponse(inputs / Path(request.query["filename"]).name)

    @routes.get("/scripts/api.js")
    async def api_script(request):
        return web.Response(text="export const api = {};", content_type="text/javascript")

    app = web.Application()
    # As server.py: every route once more under /api.
    mirrored = web.RouteTableDef()
    for route in routes:
        mirrored.route(route.method, "/api" + route.path)(route.handler, **route.kwargs)
    app.add_routes(mirrored)
    app.add_routes(routes)
    app.router.add_static("/extensions/" + package_dir.name, package_dir / "web")
    web.run_app(app, host=options.listen, port=options.port, print=None)


if __name__ == "__main__":
    main()
