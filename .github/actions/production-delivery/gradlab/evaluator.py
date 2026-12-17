"""Fixed serialized wrappers. The image provides the evaluator at remote runtime."""

import os
from pathlib import Path

import modal

image_ref = os.environ["GRADLAB_MODAL_EVAL_RUNTIME_IMAGE"]
revision = os.environ["GRADLAB_EXPECTED_SOURCE_SHA"]
name = "gradlab-eval-v3-"+revision[:12]
image = modal.Image.from_registry(image_ref.removeprefix("docker:")).env(
    {"GRADLAB_MODAL_EVAL_RUNTIME_IMAGE":image_ref})
app = modal.App(name)


@app.function(name="evaluate_checkpoint", image=image, cpu=8.0, memory=4096, min_containers=0,
              buffer_containers=0, max_containers=10, scaledown_window=60, retries=0, timeout=3600,
              startup_timeout=120, single_use_containers=False, include_source=False, serialized=True)
def evaluate_checkpoint(payload: dict) -> dict:
    from gradlab.modal_eval_worker import execute_attempt
    return execute_attempt(payload, cache_root=Path("/tmp/gradlab-rom-cache"))


@app.function(name="startup_probe", image=image, cpu=0.125, memory=128, min_containers=0,
              buffer_containers=0, max_containers=1, retries=0, timeout=30, startup_timeout=120,
              single_use_containers=True, include_source=False, serialized=True)
def startup_probe() -> dict:
    from gradlab.runtime_contract import runtime_contract
    return {**runtime_contract(runtime_image_ref=image_ref), "app_name":name,
            "source_deployment":revision, "presigned_object_transport":True}
