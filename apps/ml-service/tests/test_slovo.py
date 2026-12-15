from hashlib import sha256
from io import StringIO

import numpy as np
import pytest

from echosign_ml import convert_slovo
from echosign_ml.contracts import InferenceRequest
from echosign_ml.model import Label, Manifest, Recognizer, pose_features, window_points

pytest.importorskip("onnx")
pytest.importorskip("sklearn")

from echosign_ml.train_slovo import CANDIDATES, export, signer_split


def test_stream_json_across_chunks(monkeypatch):
    monkeypatch.setattr(convert_slovo, "BUFFER_SIZE", 4)
    raw = '{"first": [{"hand 1": []}], "second": []}'
    assert list(convert_slovo.iter_landmarks(StringIO(raw))) == [
        ("first", [{"hand 1": []}]),
        ("second", []),
    ]
    for broken in [raw[:-1], raw + "!", '{"bad": 1}', '{"x": [']:
        with pytest.raises(ValueError):
            list(convert_slovo.iter_landmarks(StringIO(broken)))


def test_group_assignment_is_disjoint_and_reproducible():
    signers = np.repeat(np.arange(16), len(CANDIDATES))
    labels = np.tile(CANDIDATES, 16)
    groups = signer_split(signers, labels)
    assert set(groups) == {0, 1, 2}
    for user in np.unique(signers):
        assert len(set(groups[signers == user])) == 1
    np.testing.assert_array_equal(groups, signer_split(signers, labels))


def sample(direction, *, reverse=False, count=15):
    hand = [[0.5 + direction * i / 100, 0.3, 0] for i in range(21)]
    frames = []
    for i in range(15):
        visible = hand if i < count else None
        frames.append(
            {
                "left": None if reverse else visible,
                "right": visible if reverse else None,
            }
        )
    return InferenceRequest(sector="banking", locale="ky", frames=frames)


def test_pose_model_rejects_unseen_and_partial_windows(tmp_path):
    poses = [pose_features(window_points(sample(d).frames)) for d in [1, -1]]
    poses[0] = np.vstack([poses[0], pose_features(window_points(sample(1, count=11).frames))])
    weights = export(poses, np.array([10.0, 10.0]))
    labels = [
        Label(
            gloss=key, translations={"ru": key, "ky": key + "-ky"}, sectors={"banking"}
        )
        for key in ["one", "two"]
    ]
    manifest = Manifest(
        model_version="pose-test",
        source="https://example.test/",
        license="fixture",
        encoding="pose_v1",
        background_logit=True,
        minimum_frames=12,
        confidence_threshold=0.7,
        labels=labels,
        onnx_sha256=sha256(weights).hexdigest(),
    )
    (tmp_path / "model.onnx").write_bytes(weights)
    (tmp_path / "manifest.json").write_text(
        manifest.model_dump_json(), encoding="utf-8"
    )
    model = Recognizer.load(tmp_path)
    assert model.predict(sample(1, reverse=True)).text == "one-ky"
    assert model.predict(sample(-1)).glosses == ["two"]
    assert model.predict(sample(1, count=0)).status == "no_hands"
    assert model.predict(sample(1, count=7)).status == "uncertain"
    padded = sample(1, count=11)
    for frame in padded.frames[11:]:
        frame.left = [(0.0, 0.0, 0.0)] * 21
    assert model.predict(padded).status == "uncertain"
    unknown = sample(1)
    for frame in unknown.frames:
        frame.left = [(0.5, 0.3 + i / 100, 0.0) for i in range(21)]
    rejected = model.predict(unknown)
    assert rejected.status == "uncertain"
    assert rejected.text is None and not rejected.glosses
    manifest.background_logit = False
    (tmp_path / "manifest.json").write_text(
        manifest.model_dump_json(), encoding="utf-8"
    )
    with pytest.raises(ValueError, match="probability"):
        Recognizer.load(tmp_path)


def test_two_hands_are_order_invariant():
    a = window_points(sample(1).frames)
    a[:, :, 1] = window_points(sample(-1).frames)[:, :, 0]
    a[:, :, 1, :, 0] += 0.2
    np.testing.assert_allclose(pose_features(a), pose_features(a[:, :, ::-1]))


@pytest.mark.parametrize("reverse", [False, True])
def test_degenerate_hand_does_not_change_visible_hand_encoding(reverse):
    clean = window_points(sample(1, reverse=reverse).frames)
    with_degenerate = clean.copy()
    with_degenerate[:, :, 0 if reverse else 1] = 0
    np.testing.assert_array_equal(pose_features(clean), pose_features(with_degenerate))
