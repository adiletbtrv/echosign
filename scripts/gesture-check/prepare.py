"""Prepare an isolated upload directory. Do not include repository or user secrets."""

import argparse
import json
import shutil
import tempfile
import tomllib
from pathlib import Path

from echosign_ml.contracts import InferenceRequest
from echosign_ml.model import Recognizer

HERE = Path(__file__).resolve().parent
SERVICE = HERE.parents[1] / "apps" / "ml-service"


def prepare(source: Path, target: str) -> Path:
    recognizer = Recognizer.load(source)
    if target == "check":
        cases = json.loads((source / "replay.json").read_text(encoding="utf-8"))
        if (
            len(cases) != 5
            or recognizer.manifest.model_version != "slovo-isolated-4-v1"
        ):
            raise ValueError("Expected the five Slovo v1 check cases")
        for case in cases:
            request = InferenceRequest(
                sector="public_service", locale="ru", frames=case["frames"]
            )
            result = recognizer.predict(request)
            if result.status != case["expected"]["status"]:
                raise ValueError("Replay status mismatch")
    root = Path(tempfile.mkdtemp(prefix="echosign-" + target + "-"))
    (root / "private").mkdir()
    (root / "echosign_ml").mkdir()
    for filename in ("manifest.json", "model.onnx"):
        shutil.copyfile(source / filename, root / "private" / filename)
    for filename in ("__init__.py", "contracts.py", "model.py"):
        shutil.copyfile(
            SERVICE / "echosign_ml" / filename, root / "echosign_ml" / filename
        )
    if target in ("railway", "inference"):
        shutil.copyfile(SERVICE / "echosign_ml/app.py", root / "echosign_ml/app.py")
    if target == "railway":
        shutil.copyfile(SERVICE / "pyproject.toml", root / "pyproject.toml")
        docker = (SERVICE / "Dockerfile").read_text(encoding="utf-8")
        if docker.count("USER inference") != 1:
            raise ValueError("Check the inference Dockerfile before packaging")
        docker = docker.replace(
            "USER inference",
            "COPY private/ ./private/\nENV MODEL_DIR=/app/private\nUSER inference",
        )
        (root / "Dockerfile").write_text(docker, encoding="utf-8")
    else:
        project = tomllib.loads(
            (SERVICE / "pyproject.toml").read_text(encoding="utf-8")
        )
        dependencies = project["project"]["dependencies"]
        (root / "requirements.txt").write_text(
            "\n".join(dep for dep in dependencies if not dep.startswith("uvicorn"))
            + "\n",
            encoding="utf-8",
        )
        (root / ".vercelignore").write_text(".env*\n", encoding="utf-8")
        if target == "inference":
            shutil.copyfile(HERE / "inference.py", root / "app.py")
            config = {
                "framework": "fastapi",
                "functions": {"app.py": {"includeFiles": "private/**"}},
            }
            (root / "vercel.json").write_text(json.dumps(config), encoding="utf-8")
            return root

        (root / "public").mkdir()
        (root / "api").mkdir()
        shutil.copyfile(source / "replay.json", root / "private/replay.json")
        shutil.copyfile(HERE / "index.html", root / "public/index.html")
        assets = SERVICE.parent / "web" / "public"
        shutil.copyfile(assets / "echosign-icon.svg", root / "public/echosign-icon.svg")
        shutil.copytree(assets / "fonts", root / "public/fonts")
        shutil.copyfile(HERE / "check.py", root / "api/check.py")
        config = {
            "framework": None,
            "outputDirectory": "public",
            "functions": {"api/check.py": {"includeFiles": "private/**"}},
            "headers": [
                {
                    "source": "/(.*)",
                    "headers": [
                        {"key": "X-Content-Type-Options", "value": "nosniff"},
                        {"key": "X-Frame-Options", "value": "DENY"},
                        {"key": "Referrer-Policy", "value": "no-referrer"},
                        {"key": "X-Robots-Tag", "value": "noindex, nofollow"},
                        {
                            "key": "Permissions-Policy",
                            "value": "camera=(), microphone=(), geolocation=()",
                        },
                    ],
                }
            ],
        }
        (root / "vercel.json").write_text(json.dumps(config), encoding="utf-8")
    return root


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=["check", "inference", "railway"])
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    print(prepare(args.source, args.target))
