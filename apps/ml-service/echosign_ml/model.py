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
    encoding: Literal["landmarks_v1", "pose_v1", "pose_v2", "pose_v3", "pose_v4"] = (
        "landmarks_v1"
    )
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
    vectors = (
        values.reshape(len(points), 3, 5, -1).mean(axis=2).reshape(len(points), -1)
    )
    return vectors, valid.any(axis=2)


POSE_WIDTH = 3 * 2 * 126
FINGER_WIDTH = 124


def finger_features(points: NDArray[np.float32]) -> NDArray[np.float32]:
    """Mirror-normalized hand shape, temporal spread and wrist motion for numerals."""
    wrist = points[..., 0, :]
    root = points - wrist[..., None, :]
    scale = np.linalg.norm(root, axis=-1).max(axis=-1)
    valid = np.isfinite(scale) & (scale >= 1e-5)
    # The raised hand carries the number. Ignore the resting hand and detector order.
    index = np.argmin(np.where(valid, wrist[..., 1], np.inf), axis=2)
    hand = np.take_along_axis(root, index[..., None, None, None], axis=2).squeeze(2)
    hand /= np.maximum(
        np.take_along_axis(scale, index[..., None], axis=2)[..., None], 1e-5
    )
    hand[..., 0] *= np.where(hand[..., 5, 0] < hand[..., 17, 0], -1, 1)[..., None]
    tips = hand[..., [0, 4, 8, 12, 16, 20, 5, 9, 13, 17], :]
    i, j = np.triu_indices(tips.shape[-2], 1)
    distances = np.linalg.norm(tips[..., i, :] - tips[..., j, :], axis=-1)
    values = np.concatenate(
        [distances, tips[..., 1:6, :].reshape(*index.shape, -1)], axis=-1
    )
    mask = valid.any(2)
    values[~mask] = 0
    count = np.maximum(mask.sum(1, keepdims=True), 1).astype(np.float32)
    mean = values.sum(1) / count
    spread = np.sqrt((((values - mean[:, None]) ** 2) * mask[..., None]).sum(1) / count)
    raised = np.take_along_axis(wrist, index[..., None, None], axis=2).squeeze(2)
    raised[~mask] = 0
    center = raised.sum(1) / count
    motion = np.sqrt(
        (((raised - center[:, None]) ** 2) * mask[..., None]).sum(1) / count
    )
    adjacent = valid.all(2) & (np.abs(wrist[..., 0, 1] - wrist[..., 1, 1]) < 0.18)
    return np.hstack(
        [
            mean,
            spread,
            center[:, 1:2] * 1.5,
            motion[:, :2] * 6,
            adjacent.sum(1, keepdims=True) / count,
        ]
    ).astype(np.float32)


# One descriptor per class, in vocabulary order.
MOTION_WIDTHS = (70, 36, 39, 31)
GEOMETRY_WIDTHS = (89, 46, 41, 33)


def _stats(values, mask):
    """Invalid frames do not contribute to either moment."""
    values = np.where(mask[..., None], values, 0)
    count = np.maximum(mask.sum(1, keepdims=True), 1).astype(np.float32)
    mean = values.sum(1) / count
    spread = np.sqrt((((values - mean[:, None]) ** 2) * mask[..., None]).sum(1) / count)
    return mean, spread


def _unit(vectors: NDArray[np.float32]) -> NDArray[np.float32]:
    return vectors / np.maximum(np.linalg.norm(vectors, axis=-1, keepdims=True), 1e-5)


def _speed(values, mask):
    # A missed detection breaks the trajectory. Never bridge the gap.
    return _stats(np.abs(np.diff(values, axis=1)), mask[:, 1:] & mask[:, :-1])[0]


def _palm_axes(root):
    forward = _unit(root[..., 9, :])
    normal = _unit(np.cross(root[..., 5, :], root[..., 17, :]))
    across = _unit(root[..., 5, :] - root[..., 17, :])
    return np.concatenate(
        [forward[..., 1:], np.abs(forward[..., :1]), np.abs(normal), across[..., 1:]],
        axis=-1,
    )


def _finger_posture(root, tips, reach, spread):
    bases = root[..., [2, 5, 9, 13, 17], :]
    direction = tips - bases
    alignment = (_unit(direction) * _unit(bases)).sum(-1)
    fingers = root[..., 1:, :].reshape(*root.shape[:-2], 5, 4, 3)
    length = np.linalg.norm(np.diff(fingers, axis=-2), axis=-1).sum(-1)
    extension = np.linalg.norm(direction, axis=-1) / np.maximum(length, 1e-5)
    return np.concatenate([alignment, extension, reach, spread], axis=-1)


def _motion(
    points: NDArray[np.float32],
    *,
    geometry: bool = False,
) -> tuple[NDArray[np.float32], NDArray[np.bool_]]:
    """Pool finger extension, opposition and relative motion without tracking hand IDs."""
    wrist = points[..., 0, :]
    root = points - wrist[..., None, :]
    scale = np.linalg.norm(root, axis=-1).max(axis=-1)
    valid = np.isfinite(scale) & (scale >= 1e-5)
    root /= np.maximum(scale[..., None, None], 1e-5)
    root[~valid] = 0
    tips = root[..., 4::4, :]
    bend = np.linalg.norm(tips - root[..., [2, 5, 9, 13, 17], :], axis=-1)
    reach = np.linalg.norm(tips, axis=-1)
    spread = np.linalg.norm(np.diff(tips, axis=-2), axis=-1)
    thumb = np.linalg.norm(tips[..., :1, :] - root[..., [5, 9, 13, 17], :], axis=-1)
    shape = np.concatenate([bend, reach, spread, thumb], axis=-1)

    # Pool only synchronous detections for two-handed signs.
    pair = valid.all(2)
    dx = np.sign(wrist[:, :, 1, 0] - wrist[:, :, 0, 0])
    inward = (tips[:, :, 0, :, 0] - tips[:, :, 1, :, 0]) * dx[..., None] / 2
    elevation = tips[..., 1].mean(2)
    direction = np.concatenate([inward, elevation, spread.mean(2)], axis=-1)
    mean, deviation = _stats(direction, pair)
    shape_mean, _ = _stats(shape.mean(2), pair)
    depth, _ = _stats(tips[..., 2].mean(2), pair)
    gap = np.abs(wrist[:, :, 0, :2] - wrist[:, :, 1, :2])
    contact = np.linalg.norm(
        points[:, :, 0, 4::4, :2] - points[:, :, 1, 4::4, :2], axis=-1
    )
    distances = np.concatenate([gap * 3, contact], axis=-1)
    diff = np.diff(distances, axis=1)
    diff[~(pair[:, 1:] & pair[:, :-1])] = 0
    how_many = np.hstack(
        [
            mean,
            deviation,
            diff.mean(1) * 5,
            np.abs(diff).mean(1) * 5,
            shape_mean,
            mean[:, 5:10],
            depth,
        ]
    )
    # Missing either endpoint must not look like a closing movement.
    first = _stats(distances[:, :6], pair[:, :6])[0]
    last = _stats(distances[:, -6:], pair[:, -6:])[0]
    delta = (last - first) * ((pair[:, :6].any(1) & pair[:, -6:].any(1))[:, None])
    close = np.hstack(
        [shape_mean, mean[:, 5:10] * 2, mean[:, :5], delta, pair.mean(1, keepdims=True)]
    )

    # Numbers are signed with the raised hand. The thumb distinguishes TWO from THREE.
    index = np.argmin(np.where(valid, wrist[..., 1], np.inf), axis=2)
    hand = np.take_along_axis(shape, index[..., None, None], axis=2).squeeze(2)
    raised = np.take_along_axis(wrist, index[..., None, None], axis=2).squeeze(2)
    # A height tie must not turn detector slot swaps into wrist motion.
    tied = pair & (gap[..., 1] == 0)
    hand[tied] = shape[tied].mean(1)
    raised[tied] = wrist[tied].mean(1)
    visible = valid.any(2)
    avg, variation = _stats(hand, visible)
    _, movement = _stats(raised, visible)
    adjacent = pair & (gap[..., 1] < 0.18)
    motion = np.hstack([movement[:, :2] * 6, adjacent.mean(1, keepdims=True)])
    two = np.hstack([avg, variation, motion])
    three = np.hstack(
        [avg[:, :10], avg[:, 14:], variation[:, :10], variation[:, 14:], motion]
    )
    if geometry:
        # Question gestures combine moving fingers with relatively still wrists.
        axes = _palm_axes(root).mean(2)
        orientation, _ = _stats(axes, pair)
        posture = _finger_posture(root, tips, reach, spread)
        _, flex = _stats(posture.mean(2), pair)
        positions = np.concatenate(
            [gap * 3, contact * 3, wrist[..., :2].mean(2) * 4], axis=-1
        )
        gap_mean, drift = _stats(positions, pair)
        stillness = np.hstack(
            [drift[:, :2], drift[:, -2:], drift[:, 2:7].mean(1, keepdims=True)]
        )
        tips_z = tips[..., 2].mean(2)
        _, depth_spread = _stats(tips_z, pair)
        how_many = np.hstack(
            [
                shape_mean,
                gap_mean[:, :2],
                stillness * 4,
                orientation,
                deviation[:, :10],
                depth_spread,
                deviation[:, 10:],
                flex,
                mean[:, 5:10] * 0.5,
                depth * 0.5,
                _speed(axes, pair) * 4,
            ]
        )
        close = np.hstack([close, gap_mean[:, :2], orientation])

        # A static number and a moving sign can share the same handshape.
        speed = _speed(raised[..., :2] * 6, visible) * 2
        # Double the squared distance contribution without duplicating columns.
        two[:, 10:14] *= np.sqrt(2.0)
        three[:, -3:-1] *= np.sqrt(2.0)
        two = np.hstack([two, speed])
        three = np.hstack([three, speed])
    return np.hstack([how_many, close, two, three]).astype(np.float32), visible


def motion_features(points: NDArray[np.float32]) -> NDArray[np.float32]:
    return _motion(points)[0]


def geometry_features(points: NDArray[np.float32]) -> NDArray[np.float32]:
    return _motion(points, geometry=True)[0]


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
    result[present, :63] = (centered[present] / scale[present, None, None]).reshape(
        -1, 63
    )
    result[present, 63:66] = wrist[present]
    result[present, -1] = 1
    return result.reshape(FEATURE_COUNT)


class Recognizer:
    def __init__(self, manifest: Manifest, session: ort.InferenceSession):
        self.manifest = manifest
        self.session = session

    @classmethod
    def load(cls, directory: Path):
        manifest = Manifest.model_validate_json(
            (directory / "manifest.json").read_bytes()
        )
        weights = (directory / "model.onnx").read_bytes()
        if sha256(weights).hexdigest() != manifest.onnx_sha256:
            raise ValueError("Model checksum mismatch")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        session = ort.InferenceSession(
            weights, options, providers=["CPUExecutionProvider"]
        )
        inputs = session.get_inputs()
        if (
            len(inputs) != 1
            or inputs[0].name != INPUT_NAME
            or inputs[0].type != "tensor(float)"
        ):
            raise ValueError("Model must have one float landmarks input")
        recognizer = cls(manifest, session)
        width = {
            "pose_v1": POSE_WIDTH,
            "pose_v2": POSE_WIDTH + FINGER_WIDTH,
            "pose_v3": sum(MOTION_WIDTHS),
            "pose_v4": sum(GEOMETRY_WIDTHS),
            "landmarks_v1": FEATURE_COUNT,
        }[manifest.encoding]
        recognizer.probabilities(np.zeros(width, dtype=np.float32))
        return recognizer

    def probabilities(self, vector: NDArray[np.float32]) -> NDArray[np.float32]:
        probabilities = np.asarray(
            self.session.run([OUTPUT_NAME], {INPUT_NAME: vector[None, :]})[0]
        )
        if (
            probabilities.shape
            != (1, len(self.manifest.labels) + int(self.manifest.background_logit))
            or not np.isfinite(probabilities).all()
            or not ((probabilities >= 0) & (probabilities <= 1)).all()
            or not np.isclose(probabilities.sum(), 1.0, atol=1e-4)
        ):
            raise ValueError("Model must return one probability per manifest label")
        return probabilities[0]

    def predict(self, request: InferenceRequest) -> InferenceResult:
        if self.manifest.encoding in ("pose_v3", "pose_v4"):
            points = window_points(request.frames)
            vectors, masks = _motion(
                points, geometry=self.manifest.encoding == "pose_v4"
            )
            vector, visible = vectors[0], masks[0]
        elif self.manifest.encoding in ("pose_v1", "pose_v2"):
            points = window_points(request.frames)
            vectors, masks = _encode_pose(points)
            vector, visible = vectors[0], masks[0]
            if self.manifest.encoding == "pose_v2":
                vector = np.concatenate([vector, finger_features(points)[0]])
        else:
            vector = features(request.frames)
            visible = vector.reshape(FRAME_COUNT, 2, HAND_SIZE)[:, :, -1].any(axis=1)
        if not vector.any():
            return InferenceResult(status="no_hands")
        probabilities = self.probabilities(vector)
        index = int(probabilities[: len(self.manifest.labels)].argmax())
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
            return InferenceResult(
                status="uncertain", reason="low_confidence", **result
            )
        return InferenceResult(
            status="translated",
            text=getattr(label.translations, request.locale),
            translations=label.translations,
            glosses=[label.gloss],
            **result,
        )
