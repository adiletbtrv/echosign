from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal

import numpy as np
import onnxruntime as ort
from numpy.typing import NDArray
from pydantic import Field, HttpUrl, model_validator

from .contracts import (
    Confidence,
    InferenceRequest,
    InferenceResult,
    Model,
    Sector,
    Translations,
    Version,
    Window,
)

FRAME_COUNT = 15
HAND_SIZE = 67
FEATURE_COUNT = FRAME_COUNT * HAND_SIZE * 2
INPUT_NAME = "landmarks"
OUTPUT_NAME = "probabilities"


class Label(Model):
    gloss: Version
    translations: Translations
    sectors: Annotated[set[Sector], Field(min_length=1)]


class Manifest(Model):
    model_version: Version
    source: HttpUrl
    license: Annotated[str, Field(min_length=1)]
    onnx_sha256: Annotated[str, Field(pattern="^[a-f0-9]{64}$")]
    confidence_threshold: Annotated[Confidence, Field(gt=0)]
    labels: Annotated[list[Label], Field(min_length=2)]
    encoding: Literal["landmarks_v1", "pose_v1"] = "landmarks_v1"
    background_logit: bool = False
    minimum_frames: Annotated[int, Field(ge=1, le=FRAME_COUNT)] = 1

    @model_validator(mode="after")
    def unique_glosses(self):
        if len({label.gloss for label in self.labels}) != len(self.labels):
            raise ValueError("Glosses must be unique")
        return self


# Joint pairs follow the landmark order of MediaPipe Hands.
PARENTS = (0, 1, 2, 3, 0, 5, 6, 7, 0, 9, 10, 11, 0, 13, 14, 15, 0, 17, 18, 19)


def pose_features(points: NDArray[np.float32]) -> NDArray[np.float32]:
    return _encode_pose(points)[0]


def _encode_pose(
    points: NDArray[np.float32],
) -> tuple[NDArray[np.float32], NDArray[np.bool_]]:
    """Three temporal bins of finger directions, normalized shape and wrist position."""
    wrist = points[..., 0, :]
    root = points - wrist[..., None, :]
    scale = np.linalg.norm(root, axis=-1).max(axis=-1)
    edge = points[..., 1:, :] - points[..., PARENTS, :]
    edge /= np.maximum(np.linalg.norm(edge, axis=-1, keepdims=True), 1e-6)
    root /= np.maximum(scale[..., None, None], 1e-6)
    shape = (*scale.shape, -1)
    values = np.concatenate(
        [edge.reshape(shape), root.reshape(shape) * 1.3, wrist * 5], axis=-1
    )
    valid = np.isfinite(scale) & (scale >= 1e-5)
    values[~valid] = 0
    order = np.argsort(np.where(valid, wrist[..., 0], np.inf), axis=2, kind="stable")
    values = np.take_along_axis(values, order[..., None], axis=2)
    vectors = values.reshape(len(points), 3, 5, -1).mean(axis=2).reshape(len(points), -1)
    return vectors, valid.any(axis=2)


def window_points(frames: Window) -> NDArray[np.float32]:
    points = np.full((1, FRAME_COUNT, 2, 21, 3), np.nan, dtype=np.float32)
    for index, frame in enumerate(frames):
        for slot, hand in enumerate((frame.left, frame.right)):
            if hand is not None:
                points[0, index, slot] = hand
    return points


def features(frames: Window) -> NDArray[np.float32]:
    points = window_points(frames)
    wrist = points[..., 0, :]
    centered = points - wrist[..., None, :]
    scale = np.linalg.norm(centered, axis=-1).max(axis=-1)
    present = np.isfinite(scale) & (scale >= 1e-5)
    result = np.zeros((*scale.shape, HAND_SIZE), dtype=np.float32)
    result[present, :63] = (centered[present] / scale[present, None, None]).reshape(-1, 63)
    result[present, 63:66] = wrist[present]
    result[present, -1] = 1
    return result.reshape(FEATURE_COUNT)


class Recognizer:
    def __init__(self, manifest: Manifest, session: ort.InferenceSession):
        self.manifest = manifest
        self.session = session

    @classmethod
    def load(cls, directory: Path):
        manifest = Manifest.model_validate_json((directory / "manifest.json").read_bytes())
        weights = (directory / "model.onnx").read_bytes()
        if sha256(weights).hexdigest() != manifest.onnx_sha256:
            raise ValueError("Model checksum mismatch")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        session = ort.InferenceSession(weights, options, providers=["CPUExecutionProvider"])
        inputs = session.get_inputs()
        if len(inputs) != 1 or inputs[0].name != INPUT_NAME or inputs[0].type != "tensor(float)":
            raise ValueError("Model must have one float landmarks input")
        recognizer = cls(manifest, session)
        width = 3 * 2 * 126 if manifest.encoding == "pose_v1" else FEATURE_COUNT
        recognizer.probabilities(np.zeros(width, dtype=np.float32))
        return recognizer

    def probabilities(self, vector: NDArray[np.float32]) -> NDArray[np.float32]:
        probabilities = np.asarray(
            self.session.run([OUTPUT_NAME], {INPUT_NAME: vector[None, :]})[0]
        )
        if (
            probabilities.shape != (1, len(self.manifest.labels) + int(self.manifest.background_logit))
            or not np.isfinite(probabilities).all()
            or not ((probabilities >= 0) & (probabilities <= 1)).all()
            or not np.isclose(probabilities.sum(), 1.0, atol=1e-4)
        ):
            raise ValueError("Model must return one probability per manifest label")
        return probabilities[0]

    def predict(self, request: InferenceRequest) -> InferenceResult:
        if self.manifest.encoding == "pose_v1":
            points = window_points(request.frames)
            vectors, masks = _encode_pose(points)
            vector, visible = vectors[0], masks[0]
        else:
            vector = features(request.frames)
            visible = vector.reshape(FRAME_COUNT, 2, HAND_SIZE)[:, :, -1].any(axis=1)
        if not vector.any():
            return InferenceResult(status="no_hands")
        probabilities = self.probabilities(vector)
        index = int(probabilities[:len(self.manifest.labels)].argmax())
        label = self.manifest.labels[index]
        confidence = float(probabilities[index])
        result = {
            "confidence": confidence,
            "modelVersion": self.manifest.model_version,
        }
        if request.sector not in label.sectors:
            return InferenceResult(status="uncertain", reason="out_of_scope", **result)
        if (
            confidence < self.manifest.confidence_threshold
            or (self.manifest.background_logit and probabilities[-1] >= confidence)
            or visible.sum() < self.manifest.minimum_frames
        ):
            return InferenceResult(status="uncertain", reason="low_confidence", **result)
        return InferenceResult(
            status="translated",
            text=getattr(label.translations, request.locale),
            translations=label.translations,
            glosses=[label.gloss],
            **result,
        )
