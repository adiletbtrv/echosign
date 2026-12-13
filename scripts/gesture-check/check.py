"""Run only bundled test cases. No input data or operator credentials required."""

import json
from pathlib import Path
from time import perf_counter

from echosign_ml.contracts import InferenceRequest
from echosign_ml.model import Recognizer
from fastapi import FastAPI, Response

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
directory = Path(__file__).resolve().parents[1] / "private"
model = Recognizer.load(directory)
cases = json.loads((directory / "replay.json").read_text(encoding="utf-8"))


@app.get("/api/check")
def check(response: Response):
    response.headers["Cache-Control"] = "no-store"
    results = []
    for case in cases:
        expected = case["expected"]
        request = InferenceRequest(
            sector="public_service", locale="ru", frames=case["frames"]
        )
        start = perf_counter()
        result = model.predict(request)
        elapsed = round((perf_counter() - start) * 1000, 2)
        ok = result.status == expected["status"]
        if expected["status"] == "translated":
            ok = (
                ok
                and result.glosses == [expected["gloss"]]
                and result.text == expected["ru"]
                and result.translations is not None
                and result.translations.ky == expected["ky"]
            )
        results.append(
            {
                "status": result.status,
                "ok": ok,
                "translations": result.translations,
                "ms": elapsed,
            }
        )
    return {"version": model.manifest.model_version, "results": results}
