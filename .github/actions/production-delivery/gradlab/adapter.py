"""Fixed Modal operations. No GitHub or Infisical access is available here."""

import contextlib
import json
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from retirement import _modal_json, parse_protected_app_names, retire_unreferenced_modal_apps


def operate(req):
    environment = "gradlab-eval"
    if req["verify_only"]:
        rows = _modal_json("app", "list", "--env", environment, "--json")
        if not isinstance(rows, list):
            raise RuntimeError("Modal app listing was invalid")
        return "verified"

    import modal
    name = "gradlab-eval-v3-"+req["source_sha"][:12]
    os.environ.update(GRADLAB_MODAL_EVAL_RUNTIME_IMAGE=req["runtime_image_ref"],
                      GRADLAB_EXPECTED_SOURCE_SHA=req["source_sha"])
    deploy = req["deploy_required"]
    if not deploy:
        try:
            modal.Function.from_name(name, "evaluate_checkpoint", environment_name=environment).hydrate()
        except modal.exception.NotFoundError:
            deploy = True
    if req["cleanup_authorized"]:
        retire_unreferenced_modal_apps(
            protected_app_names=parse_protected_app_names(req["protected_modal_apps_json"]),
            target_app_name=name)
    if deploy:
        subprocess.run([sys.executable, "-I", "-B", "-m", "modal", "deploy", "--env",
                        environment, "evaluator.py"], check=True, capture_output=True, timeout=1000)
    return json.dumps(modal.Function.from_name(name,"startup_probe",environment_name=environment).remote())


if __name__=="__main__":
    credentials, request = json.load(sys.stdin)
    if set(credentials)!={"MODAL_TOKEN_ID","MODAL_TOKEN_SECRET"}:
        sys.exit(1)
    with tempfile.TemporaryDirectory() as home:
        os.environ.update(credentials, MODAL_ENVIRONMENT="gradlab-eval", HOME=home)
        with contextlib.redirect_stdout(sys.stderr):
            output = operate(request)
        print(output)
