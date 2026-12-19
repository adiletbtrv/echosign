from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from echosign_ml.app import create_app
from echosign_ml.model import Manifest, Recognizer


class ProbabilitySession:
    def __init__(self, values):
        self.values = values

    def run(self, _outputs, inputs):
        assert inputs["landmarks"].dtype == np.float32
        return [np.asarray([self.values], dtype=np.float32)]


def configure(monkeypatch, values):
    manifest = Manifest.model_validate({
        "model_version": "test-only",
        "source": "https://example.test/dataset",
        "license": "Test fixture",
        "onnx_sha256": "0" * 64,
        "confidence_threshold": 0.8,
        "labels": [
            {"gloss": "HELLO", "translations": {"ru": "Привет", "ky": "Салам"},
             "sectors": ["banking"]},
            {"gloss": "THANKS", "translations": {"ru": "Спасибо", "ky": "Рахмат"},
             "sectors": ["banking", "healthcare"]},
        ],
    })
    monkeypatch.setattr(
        Recognizer, "load", lambda _directory: Recognizer(manifest, ProbabilitySession(values))
    )


def payload(sector="banking", present=True):
    hand = [[index / 100, 0.2, 0.0] for index in range(21)] if present else None
    return {"sector": sector, "locale": "ky", "frames": [
        {"left": hand, "right": None, "tMs": (index * 1000) // 30} for index in range(15)
    ]}


def test_empty_input_and_missing_model():
    with TestClient(create_app("")) as client:
        assert client.get("/health").status_code == 200
        assert client.get("/ready").status_code == 503
        response = client.post("/v1/inference", json=payload(present=False))
        assert response.json() == {
            "status": "no_hands", "text": None, "translations": None, "glosses": [],
            "confidence": None, "reason": None, "modelVersion": None,
        }
        assert client.post("/v1/inference", json=payload()).status_code == 503


def test_model_returns_both_languages(monkeypatch):
    configure(monkeypatch, [0.95, 0.05])
    with TestClient(create_app("test")) as client:
        assert client.get("/ready").json()["modelVersion"] == "test-only"
        response = client.post("/v1/inference", json=payload())
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "translated"
        assert body["text"] == "Салам"
        assert body["translations"] == {"ru": "Привет", "ky": "Салам"}
        assert body["glosses"] == ["HELLO"]

        out_of_scope = client.post("/v1/inference", json=payload(sector="healthcare")).json()
        assert out_of_scope["status"] == "uncertain"
        assert out_of_scope["reason"] == "out_of_scope"
        assert out_of_scope["translations"] is None


def test_low_confidence_omits_text(monkeypatch):
    configure(monkeypatch, [0.55, 0.45])
    with TestClient(create_app("test")) as client:
        body = client.post("/v1/inference", json=payload()).json()
        assert body["status"] == "uncertain"
        assert body["reason"] == "low_confidence"
        assert body["text"] is None


def test_bad_coordinates_are_never_echoed():
    data = payload()
    data["frames"][0]["left"][0][0] = "private-example"
    with TestClient(create_app("")) as client:
        response = client.post("/v1/inference", json=data)
        assert response.status_code == 422
        assert response.json() == {"code": "INVALID_WINDOW"}


def test_invalid_artifact_remains_unready(tmp_path: Path):
    (tmp_path / "manifest.json").write_text("{}", encoding="utf-8")
    with TestClient(create_app(str(tmp_path))) as client:
        assert client.get("/ready").status_code == 503


def test_bad_model_output_fails_closed(monkeypatch):
    configure(monkeypatch, [0.9, 0.9])
    with TestClient(create_app("test")) as client:
        response = client.post("/v1/inference", json=payload())
        assert response.status_code == 503
