import json
from hashlib import sha256

import numpy as np
import pytest

from echosign_ml.model import (
    GEOMETRY_WIDTHS,
    MOTION_WIDTHS,
    Label,
    Manifest,
    Recognizer,
    geometry_features,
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


@pytest.mark.parametrize(
    ("widths", "encoding"), [(MOTION_WIDTHS, "pose_v3"), (GEOMETRY_WIDTHS, "pose_v4")]
)
def test_motion_scores_match_each_classifier(tmp_path, widths, encoding):
    rng = np.random.default_rng(9)
    vectors = rng.normal(size=(32, sum(widths))).astype(np.float32)
    parts = np.split(vectors, np.cumsum(widths)[:-1], axis=1)
    classifiers = tuple(fit_class(x[:3], x[3:20], x[20:30], 0.1) for x in parts)
    weights = export([], np.array([]), classifiers)
    manifest = Manifest(
        model_version=encoding,
        source="https://example.test/",
        license="fixture",
        encoding=encoding,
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


def test_geometry_invariant_to_mirroring_slot_order_and_missing_hands():
    rng = np.random.default_rng(31)
    points = rng.uniform(0.2, 0.8, (4, 15, 2, 21, 3)).astype(np.float32)
    points[0, :, 1] = np.nan
    points[1, :, 1, 0, 1] = points[1, :, 0, 0, 1]
    points[2, 4:7] = np.nan
    points[3] = 0
    vectors = geometry_features(points)
    assert vectors.shape == (4, sum(GEOMETRY_WIDTHS))
    assert np.isfinite(vectors).all()
    np.testing.assert_array_equal(vectors[0, : sum(GEOMETRY_WIDTHS[:2])], 0)
    np.testing.assert_array_equal(vectors[3], 0)
    swapped = points.copy()
    swapped[:, ::2] = points[:, ::2, ::-1]
    np.testing.assert_allclose(geometry_features(swapped), vectors, atol=1e-6)
    swapped[..., 0] = 1 - swapped[..., 0]
    np.testing.assert_allclose(geometry_features(swapped), vectors, atol=1e-5)


def test_number_speed_does_not_bridge_missing_frames():
    points = np.full((2, 15, 2, 21, 3), np.nan, dtype=np.float32)
    points[:, :, 0] = 0
    points[:, :, 0, :, 1] = np.linspace(0.7, 0.5, 21)
    points[:, 8:, 0, :, 0] = 0.25
    points[1, 7] = np.nan
    parts = np.split(geometry_features(points), np.cumsum(GEOMETRY_WIDTHS)[:-1], axis=1)
    for number in parts[2:]:
        assert number[0, -2] > 0
        np.testing.assert_array_equal(number[1, -2:], 0)


def test_rejection_margin_uses_only_background_scores_and_floor():
    rng = np.random.default_rng(8)
    positive = rng.normal(1, 0.1, (8, 4))
    negative = rng.normal(-1, 0.1, (30, 4))
    background = np.vstack([positive[:4], negative[:4]])
    classifier, cutoff = fit_class(positive, negative, background, 0.4, rank=3, floor=0)
    scores = classifier.decision_function(background)
    assert cutoff == pytest.approx(sorted(scores)[-3])
    _, cutoff = fit_class(positive, negative, negative[:4], 0.4, floor=0.25)
    assert cutoff == 0.25
    with pytest.raises(ValueError, match="calibration"):
        fit_class(positive, negative, background, 0.4, rank=9)
