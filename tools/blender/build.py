"""
Entry point for the asset build. Run through Blender, not Python:

    blender --background --factory-startup --python tools/blender/build.py -- \
        --out src/assets/models --only tank

Each model is built in its own fresh scene and exported to one `.glb`. The
`.glb` files are build output, not source: the scripts under `models/` are the
source of truth, and deleting the output directory costs one rebuild.
"""

from __future__ import annotations

import argparse
import importlib
import os
import sys
import traceback

# Blender runs this file directly, so its own directory is not importable yet.
HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import ironreach  # noqa: E402  (must follow the sys.path fix above)

MODELS = ("tank", "scout", "artillery", "rifleman")


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="src/assets/models")
    parser.add_argument("--only", default="")
    args = parser.parse_args(argv)

    wanted = [m for m in args.only.split(",") if m] or list(MODELS)
    unknown = [m for m in wanted if m not in MODELS]
    if unknown:
        ironreach.log(f"FAIL unknown model(s): {', '.join(unknown)}")
        return 1

    failures = 0
    for name in wanted:
        try:
            ironreach.reset()
            module = importlib.import_module(f"models.{name}")
            importlib.reload(module)
            # A model may return extras — a turret pivot, say — to be carried
            # inside the exported file rather than restated in the renderer.
            extras = module.build() or {}
            path = os.path.abspath(os.path.join(args.out, f"{name}.glb"))
            counts = ironreach.export(path, extras=extras)
            total = sum(counts.values())
            # Only the slots this model actually uses; listing all nine would
            # bury the one that matters.
            detail = " ".join(
                f"{slot}={counts[slot]}" for slot in ironreach.SLOTS if counts.get(slot)
            )
            size = os.path.getsize(path) // 1024
            ironreach.log(f"OK {name}: {total} tris ({detail}) -> {size} KB")
            if counts.get(ironreach.CHASSIS, 0) == 0:
                ironreach.log(f"WARN {name}: chassis slot is empty")
        except Exception:  # noqa: BLE001 - report every model, fail at the end
            failures += 1
            ironreach.log(f"FAIL {name}")
            traceback.print_exc()

    ironreach.log(f"DONE {len(wanted) - failures}/{len(wanted)} built")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
