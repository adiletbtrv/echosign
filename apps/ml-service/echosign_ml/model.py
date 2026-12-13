from hashlib import sha256
from pathlib import Path
from typing import Annotated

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

    @model_validator(mode="after")
    def unique_glosses(self):
        if len({label.gloss for label in self.labels}) != len(self.labels):
            raise ValueError("Glosses must be unique")
        return self


def features(frames: Window) -> NDArray[np.float32]:
    result = np.zeros((FRAME_COUNT, 2, HAND_SIZE), dtype=np.float32)
    for index, frame in enumerate(frames):
        for slot, hand in enumerate((frame.left, frame.right)):
            if hand is None:
                continue
            points = np.asarray(hand, dtype=np.float32)
            centered = points - points[0]
            scale = np.linalg.norm(centered, axis=1).max()
            if scale < 1e-5:
                continue
            result[index, slot, :63] = (centered / scale).reshape(-1)
            result[index, slot, 63:66] = points[0]
            result[index, slot, -1] = 1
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
        recognizer.probabilities(np.zeros(FEATURE_COUNT, dtype=np.float32))
        return recognizer

    def probabilities(self, vector: NDArray[np.float32]) -> NDArray[np.float32]:
        probabilities = np.asarray(
            self.session.run([OUTPUT_NAME], {INPUT_NAME: vector[None, :]})[0]
        )
        if (
            probabilities.shape != (1, len(self.manifest.labels))
            or not np.isfinite(probabilities).all()
            or not ((probabilities >= 0) & (probabilities <= 1)).all()
            or not np.isclose(probabilities.sum(), 1.0, atol=1e-4)
        ):
            raise ValueError("Model must return one probability per manifest label")
        return probabilities[0]

    def predict(self, request: InferenceRequest) -> InferenceResult:
        vector = features(request.frames)
        if not vector.any():
            return InferenceResult(status="no_hands")
        probabilities = self.probabilities(vector)
        index = int(probabilities.argmax())
        label = self.manifest.labels[index]
        confidence = float(probabilities[index])
        result = {
            "confidence": confidence,
            "modelVersion": self.manifest.model_version,
        }
        if request.sector not in label.sectors:
            return InferenceResult(status="uncertain", reason="out_of_scope", **result)
        if confidence < self.manifest.confidence_threshold:
            return InferenceResult(status="uncertain", reason="low_confidence", **result)
        return InferenceResult(
            status="translated",
            text=getattr(label.translations, request.locale),
            translations=label.translations,
            glosses=[label.gloss],
            **result,
        )
