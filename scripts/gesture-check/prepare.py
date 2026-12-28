"""Prepare an isolated upload directory. Do not include repository or user secrets."""

import argparse
import json
import shutil
import tempfile
import tomllib
from html import escape
from pathlib import Path
from string import Template

from echosign_ml.contracts import InferenceRequest
from echosign_ml.model import Recognizer
from replay import matches

HERE = Path(__file__).resolve().parent
SERVICE = HERE.parents[1] / "apps" / "ml-service"
CHECK_GLOSSES = {
    "slovo-isolated-4-v1": {"HOW_MANY", "CLOSE", "THREE"},
    "slovo-isolated-4-v4": {"HOW_MANY", "CLOSE", "TWO", "THREE"},
    "slovo-isolated-4-v3": {"HOW_MANY", "CLOSE", "TWO", "THREE"},
    "slovo-isolated-4-v2": {"HOW_MANY", "CLOSE", "TWO", "THREE"},
}


def check_cases(source: Path, recognizer: Recognizer) -> list[dict]:
    cases = json.loads((source / "replay.json").read_text(encoding="utf-8"))
    glosses = CHECK_GLOSSES.get(recognizer.manifest.model_version)
    if glosses is None:
        raise ValueError("Unsupported Slovo check version")
    translated = [
        case["expected"]["gloss"]
        for case in cases
        if case["expected"]["status"] == "translated"
    ]
    statuses = sorted(
        case["expected"]["status"]
        for case in cases
        if case["expected"]["status"] != "translated"
    )
    if sorted(translated) != sorted(glosses) or statuses != ["no_hands", "uncertain"]:
        raise ValueError("Expected one replay per required gloss and rejection status")
    for case in cases:
        request = InferenceRequest(
            sector="public_service", locale="ru", frames=case["frames"]
        )
        if not matches(recognizer.predict(request), case["expected"]):
            raise ValueError(f"Replay mismatch for {case['expected']}")
    return cases


def check_page(source: Path, recognizer: Recognizer, cases: list[dict]) -> str:
    version = recognizer.manifest.model_version
    report = json.loads((source / "evaluation.json").read_text(encoding="utf-8"))
    if (
        report["model_version"] != version
        or report["onnx_sha256"] != recognizer.manifest.onnx_sha256
    ):
        raise ValueError("Evaluation must describe the bundled model")
    rows = []
    for case in cases:
        expected = case["expected"]
        status = expected["status"]
        if status == "translated":
            rows.append(
                f'<li><div lang="ru">{escape(expected["ru"])}'
                f'<small lang="ky">{escape(expected["ky"])}</small></div></li>'
            )
        elif status == "uncertain":
            rows.append(
                '<li><div><span data-copy="uncertain">Неизвестный жест</span>'
                '<small data-copy="refused">Отказ от перевода</small></div></li>'
            )
        else:
            rows.append(
                '<li><div><span data-copy="noHands">Руки вне кадра</span>'
                '<small data-copy="notTranslated">Без перевода</small></div></li>'
            )
    test = report["splits"]["test"]
    return Template((HERE / "index.html").read_text(encoding="utf-8")).substitute(
        version=escape(version),
        rows="\n".join(rows),
        clips=f"{test['clips']:,}".replace(",", "&nbsp;"),
        signers=test["signers"],
        known=report["known"],
        correct=report["known_accepted_correct"],
        unknown=f"{report['unknown']:,}".replace(",", "&nbsp;"),
        false_accepts=report["false_accepts"],
    )


def prepare(source: Path, target: str) -> Path:
    recognizer = Recognizer.load(source)
    if target == "check":
        cases = check_cases(source, recognizer)
        page = check_page(source, recognizer, cases)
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
        (root / "public/index.html").write_text(page, encoding="utf-8")
        shutil.copyfile(HERE / "replay.py", root / "echosign_ml/replay.py")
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
