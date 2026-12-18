import json
from hashlib import sha256

import numpy as np
import pytest

from echosign_ml.model import (
    MOTION_WIDTHS,
    Label,
    Manifest,
    Recognizer,
    motion_features,
)

pytest.importorskip("onnx")
pytest.importorskip("sklearn")

from echosign_ml.train_slovo import export, fit_class, training_windows


def test_adjacent_windows_only_use_selected_recordings(tmp_path):
    path = tmp_path / "landmarks.json"
    frames = [{"hand 1": [{"x": i / 100, "y": 0, "z": 0}] * 21} for i in range(27)]
    path.write_text(json.dumps({"other": frames, "train": frames}))
    source = np.full((2, 15, 2, 21, 3), np.nan, np.float32)
    source[1, :, 0, :, :] = 0
    source[1, :, 0, :, 0] = np.arange(6, 21)[:, None] / 100
    args = (path, np.array(["other", "train"]), source, np.array([False, True]))
    windows, parents = training_windows(*args)
    assert parents.tolist() == [1] * 4
    np.testing.assert_allclose(windows[:, 0, 0, 0, 0], [0, 0.03, 0.09, 0.12])
    frames[2]["hand 3"] = []
    path.write_text(json.dumps({"train": frames}))
    assert len(training_windows(*args)[0]) == 3
    source[1, 0, 0, 0, 0] = 0.9
    with pytest.raises(ValueError, match="mismatch"):
        training_windows(*args)


def test_pair_motion_ignores_slot_order_and_distinguishes_opening():
    points = np.zeros((1, 15, 2, 21, 3), dtype=np.float32)
    points[..., 1] = np.linspace(0.6, 0.4, 21)
    points[:, :, 0, :, 0] = np.linspace(0.2, 0.45, 15)[:, None]
    points[:, :, 1, :, 0] = 1 - points[:, :, 0, :, 0]
    points[:, 6:9, 1] = np.nan
    features = motion_features(points)
    assert features.shape == (1, sum(MOTION_WIDTHS))
    assert np.isfinite(features).all()
    swapped = points.copy()
    swapped[:, ::2] = points[:, ::2, ::-1]
    np.testing.assert_allclose(features, motion_features(swapped), atol=1e-6)
    swapped[..., 0] = 1 - swapped[..., 0]
    np.testing.assert_allclose(features, motion_features(swapped), atol=1e-6)
    close = slice(MOTION_WIDTHS[0], sum(MOTION_WIDTHS[:2]))
    assert not np.allclose(
        features[:, close], motion_features(points[:, ::-1])[:, close]
    )
    points[:, :, 1] = np.nan
    np.testing.assert_array_equal(motion_features(points)[:, close], 0)
    points[:] = 0
    np.testing.assert_array_equal(motion_features(points), 0)


def test_motion_scores_match_each_classifier(tmp_path):
    rng = np.random.default_rng(9)
    vectors = rng.normal(size=(32, sum(MOTION_WIDTHS))).astype(np.float32)
    parts = np.split(vectors, np.cumsum(MOTION_WIDTHS)[:-1], axis=1)
    classifiers = tuple(fit_class(x[:3], x[3:20], x[20:30], 0.1) for x in parts)
    weights = export([], np.array([]), classifiers)
    manifest = Manifest(
        model_version="test-v3",
        source="https://example.test/",
        license="fixture",
        encoding="pose_v3",
        background_logit=True,
        minimum_frames=12,
        confidence_threshold=0.7,
        labels=[
            Label(gloss=g, translations={"ru": g, "ky": g}, sectors={"banking"})
            for g in ["HOW_MANY", "CLOSE", "TWO", "THREE"]
        ],
        onnx_sha256=sha256(weights).hexdigest(),
    )
    (tmp_path / "manifest.json").write_text(manifest.model_dump_json())
    (tmp_path / "model.onnx").write_bytes(weights)
    model = Recognizer.load(tmp_path)
    for idx in [0, 31]:
        probs = model.probabilities(vectors[idx])
        for i, (classifier, cutoff) in enumerate(classifiers):
            expected = (
                6 * (classifier.decision_function(parts[i][idx : idx + 1])[0] - cutoff)
                + 0.84
            )
            assert np.log(probs[i] / probs[-1]) == pytest.approx(expected, abs=1e-4)
