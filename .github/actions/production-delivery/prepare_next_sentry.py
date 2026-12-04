"""Copy native Debug-ID assets for the shared handoff without changing the build."""

import hashlib
import json
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import unquote

REFERENCE = re.compile(rb"^//[#@] sourceMappingURL=([^/\\\s]+\.map)[ \t]*$", re.M)
SAFE_NAME = re.compile(r"[A-Za-z0-9_@.-]+\.map")
WORKFLOW_ROUTE_SHIMS = {
    "app/.well-known/workflow/v1/flow/route.js",
    "app/.well-known/workflow/v1/webhook/[token]/route.js",
}


def copy_pairs(server, destination):
    destination.mkdir()
    for script in sorted(server.rglob("*.js")):
        if not script.is_file() or script.resolve() != script:
            continue
        with script.open("rb") as source:
            source.seek(max(0, script.stat().st_size - 8192))
            matches = REFERENCE.findall(source.read(8192))
        copied_name = re.sub(r"[^A-Za-z0-9_@.-]", "_", script.name)
        sidecar = script.with_suffix(".js.map")
        output_map_name = copied_name + ".map"
        if matches:
            reference = matches[-1].decode("ascii")
            decoded = unquote(reference)
            if "/" not in decoded and "\\" not in decoded:
                referenced = script.with_name(decoded)
                if referenced.is_file():
                    sidecar = referenced
            if SAFE_NAME.fullmatch(reference):
                output_map_name = reference
        if not sidecar.is_file() or sidecar.resolve() != sidecar:
            continue
        name = script.relative_to(server).as_posix()
        if name in WORKFLOW_ROUTE_SHIMS:
            # The Workflow SDK emits unmapped forwarding routes after the compiler hook.
            source_map = json.loads(sidecar.read_bytes())
            if (
                source_map.get("version") == 3
                and source_map.get("sources") == []
                and source_map.get("sections") == []
                and source_map.get("mappings") in (None, "")
            ):
                continue
        # Turbopack allows brackets in chunk names. Use safe names without
        # modifying the Debug IDs or the JavaScript bytes Vercel deploys.
        key = hashlib.sha256(name.encode()).hexdigest()
        pair = destination / key
        pair.mkdir()
        shutil.copyfile(script, pair / copied_name)
        shutil.copyfile(sidecar, pair / output_map_name)


if __name__ == "__main__":
    copy_pairs(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]))
