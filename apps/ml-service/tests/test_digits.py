from hashlib import sha256

import numpy as np
import pytest

from echosign_ml.contracts import InferenceRequest
from echosign_ml.model import (
    FINGER_WIDTH,
    POSE_WIDTH,
    Label,
    Manifest,
    Recognizer,
    finger_features,
    window_points,
)

pytest.importorskip("onnx")
pytest.importorskip("sklearn")
from echosign_ml.train_slovo import export, fit_digit


def request(visible=15):
    hand = [[0.4 + i / 100, 0.6 - i / 80, 0] for i in range(21)]
    return InferenceRequest(
        sector="banking",
        locale="ky",
        frames=[
            {"left": hand if i < visible else None, "right": None} for i in range(15)
        ],
    )


def test_number_features_ignore_mirroring_slots_and_missing_hands():
    points = window_points(request(12).frames)
    original = finger_features(points)
    flipped = points[:, :, ::-1].copy()
    flipped[..., 0] = 1 - flipped[..., 0]
    np.testing.assert_allclose(finger_features(flipped), original, atol=1e-5)
    flipped[:, :, 0] = 0
    np.testing.assert_allclose(finger_features(flipped), original, atol=1e-5)
    np.testing.assert_array_equal(
        finger_features(window_points(request(0).frames)), np.zeros((1, FINGER_WIDTH))
    )


def test_digit_export_matches_svm_and_rejects_short_windows(tmp_path):
    positive = finger_features(window_points(request().frames))
    negative = np.random.default_rng(7).normal(size=(25, FINGER_WIDTH))
    svm, cutoff = fit_digit(positive, negative[:20], negative[20:], 0.25)
    assert sum(svm.decision_function(negative[20:]) > cutoff) <= 2
    weights = export([np.zeros((1, POSE_WIDTH))], np.array([1.0]), ((svm, cutoff),))
    manifest = Manifest(
        model_version="test-v2",
        source="https://example.test/",
        license="fixture",
        encoding="pose_v2",
        background_logit=True,
        minimum_frames=12,
        confidence_threshold=0.7,
        labels=[
            Label(gloss=g, translations={"ru": g, "ky": g + "-ky"}, sectors={"banking"})
            for g in ["OTHER", "TWO"]
        ],
        onnx_sha256=sha256(weights).hexdigest(),
    )
    (tmp_path / "manifest.json").write_text(
        manifest.model_dump_json(), encoding="utf-8"
    )
    (tmp_path / "model.onnx").write_bytes(weights)
    model = Recognizer.load(tmp_path)
    for row in np.vstack([positive, negative[20:]]):
        probs = model.probabilities(np.r_[np.ones(POSE_WIDTH), row].astype(np.float32))
        expected = 6 * (svm.decision_function(row[None])[0] - cutoff) + 0.84
        assert np.log(probs[1] / probs[2]) == pytest.approx(expected, abs=1e-4)
    assert model.predict(request(12)).text == "TWO-ky"
    assert model.predict(request(11)).status == "uncertain"
    assert model.predict(request(0)).status == "no_hands"
