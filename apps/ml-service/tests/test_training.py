import json

import pytest

pytest.importorskip("onnx")
pytest.importorskip("sklearn")

from fastapi.testclient import TestClient

from echosign_ml.app import create_app
from echosign_ml.train import train


def test_train_evaluate_and_serve_an_onnx_artifact(tmp_path):
    config_path = tmp_path / "config.json"
    samples_path = tmp_path / "samples.jsonl"
    output = tmp_path / "artifact"
    config_path.write_text(json.dumps({
        "model_version": "fixture",
        "source": "https://example.com/test-fixture",
        "license": "Generated coordinates for a pipeline test",
        "confidence_threshold": 0.5,
        "labels": [
            {
                "gloss": gloss,
                "translations": {"ru": gloss, "ky": gloss},
                "sectors": ["public_service"],
            }
            for gloss in ("forward", "backward")
        ],
    }), encoding="utf-8")

    requests = []
    samples = []
    for split_id, split in enumerate(("train", "calibration", "test")):
        for sign, gloss in ((1, "forward"), (-1, "backward")):
            hand = [[split_id * 0.1 + sign * point * 0.01, 0, 0] for point in range(21)]
            request = {
                "sector": "public_service",
                "locale": "ru",
                "frames": [{"left": hand, "right": None}] * 15,
            }
            requests.append(request)
            samples.append(json.dumps({
                **request,
                "sample_id": f"{split}-{gloss}",
                "signer": f"fixture-{split}",
                "split": split,
                "gloss": gloss,
            }))
    samples_path.write_text("\n".join(samples), encoding="utf-8")

    train(config_path, samples_path, output)

    report = json.loads((output / "evaluation.json").read_text(encoding="utf-8"))
    assert report["samples"] == 2
    assert report["signers"] == 1
    assert report["unknown_false_acceptance"] is None

    with TestClient(create_app(str(output))) as client:
        assert client.get("/ready").json() == {"status": "ready", "modelVersion": "fixture"}
        response = client.post("/v1/inference", json=requests[-2])
        assert response.status_code == 200
        assert response.json()["glosses"] == ["forward"]

    (output / "model.onnx").write_bytes(b"tampered")
    with TestClient(create_app(str(output))) as client:
        assert client.get("/ready").status_code == 503
