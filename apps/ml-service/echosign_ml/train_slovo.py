"""Fit a conservative four-word Slovo recognizer. Keep the test split out of calibration."""

import argparse
import json
from collections import Counter
from hashlib import sha256
from pathlib import Path
from time import perf_counter

import numpy as np
from onnx import TensorProto, checker, helper, numpy_helper
from sklearn.metrics import accuracy_score, f1_score
from sklearn.svm import SVC

from .contracts import InferenceRequest
from .convert_slovo import HAND_ORDER, WINDOW, encode_window, iter_landmarks
from .model import (
    GEOMETRY_WIDTHS,
    INPUT_NAME,
    OUTPUT_NAME,
    Label,
    Manifest,
    Recognizer,
    geometry_features,
)

# The candidate list fixes the signer split before vocabulary selection on calibration.
CANDIDATES = (
    "Привет!",
    "помочь",
    "сколько",
    "благодарность",
    "цена",
    "ждать",
    "открыть",
    "закрыть",
    "один",
    "два",
    "три",
    "время",
)
VOCABULARY = {
    "сколько": ("HOW_MANY", "Сколько?", "Канча?"),
    "закрыть": ("CLOSE", "Закрыть", "Жабуу"),
    "два": ("TWO", "Два", "Эки"),
    "три": ("THREE", "Три", "Үч"),
}
SECTORS = {"banking", "healthcare", "public_service"}


def signer_split(signers: np.ndarray, labels: np.ndarray) -> np.ndarray:
    """Stratify by class counts without ever dividing a signer's clips."""
    users, inverse = np.unique(signers, return_inverse=True)
    groups = [inverse[labels == word] for word in CANDIDATES]
    rng = np.random.default_rng(276)
    best_score = -np.inf
    for _ in range(6000):
        assignment = rng.choice(3, len(users), p=[0.55, 0.20, 0.25])
        counts = np.array([np.bincount(assignment[g], minlength=3) for g in groups])
        score = (
            np.minimum(counts - [7, 3, 4], 0).sum()
            - 0.03 * np.abs(counts - [10, 4, 5]).sum()
        )
        if score > best_score:
            best_score, best = score, assignment
    result = best[inverse]
    for word in VOCABULARY:
        if len(np.unique(result[labels == word])) != 3:
            raise ValueError(f"Missing split for {word}")
    return result


def fit_class(
    positive: np.ndarray,
    negative: np.ndarray,
    background: np.ndarray,
    gamma: float,
    *,
    rank: int = 2,
    floor: float = 0.25,
) -> tuple[SVC, float]:
    """Train against the closest competing poses, then limit calibration false accepts."""
    nearest = np.minimum.reduce([np.sum((negative - p) ** 2, axis=1) for p in positive])
    hard = negative[np.argsort(nearest, kind="stable")[:1200]]
    classifier = SVC(C=10, gamma=gamma, class_weight={1: 3})
    classifier.fit(
        np.vstack([positive, hard]), np.r_[np.ones(len(positive)), np.zeros(len(hard))]
    )
    scores = classifier.decision_function(background)
    if rank < 1 or len(scores) < rank or floor < 0:
        raise ValueError("Invalid background calibration")
    return classifier, max(floor, float(np.sort(scores)[-rank]))


def class_nodes(
    name: str, features: str, classifier: SVC, cutoff: float, tensors: list, nodes: list
) -> str:
    """Export libsvm's binary RBF decision function using standard ONNX operators."""

    def constant(suffix, value):
        key = name + suffix
        tensors.append(numpy_helper.from_array(np.asarray(value, np.float32), key))
        return key

    def op(kind, suffix, inputs, **attrs):
        key = name + suffix
        nodes.append(helper.make_node(kind, inputs, [key], **attrs))
        return key

    delta = op(
        "Sub", "_delta", [features, constant("_support", classifier.support_vectors_)]
    )
    distance = op("ReduceSumSquare", "_distance", [delta], axes=[1], keepdims=0)
    exponent = op("Mul", "_kernel", [distance, constant("_gamma", [-classifier.gamma])])
    kernel = op("Exp", "_similarity", [exponent])
    weighted = op(
        "MatMul", "_sum", [constant("_dual", classifier.dual_coef_ * 6), kernel]
    )
    # With rejection at -8, the 0.70 softmax gate requires a gap of log(7/3).
    bias = 6 * (classifier.intercept_[0] - cutoff) - 8 + 0.84
    return op("Add", "_score", [weighted, constant("_bias", [[bias]])])


def export(
    prototypes: list[np.ndarray],
    radii: np.ndarray,
    classifiers: tuple[tuple[SVC, float], ...] = (),
) -> bytes:
    """Combine optional templates and per-class RBF scores with a rejection logit."""
    if not np.isfinite(radii).all() or (radii <= 0).any():
        raise ValueError("Invalid calibration distances")
    tensors = []
    nodes = []
    scores = []
    widths = [model.n_features_in_ for model, _ in classifiers]
    inputs = [f"features_{i}" for i in range(len(widths))]
    if prototypes:
        widths.insert(0, prototypes[0].shape[1])
        inputs.insert(0, "pose")
    width = sum(widths)
    tensors.append(numpy_helper.from_array(np.array(widths, np.int64), "widths"))
    nodes.append(helper.make_node("Split", [INPUT_NAME, "widths"], inputs, axis=1))
    for i, (template, radius) in enumerate(zip(prototypes, radii, strict=True)):
        name = f"class_{i}"
        tensors.extend(
            [
                numpy_helper.from_array(template.astype(np.float32), name),
                numpy_helper.from_array(
                    np.asarray([-8 / radius], np.float32), name + "_scale"
                ),
            ]
        )
        nodes.extend(
            [
                helper.make_node("Sub", ["pose", name], [name + "_diff"]),
                helper.make_node(
                    "ReduceSumSquare", [name + "_diff"], [name + "_d"], axes=[1]
                ),
                helper.make_node("ReduceMin", [name + "_d"], [name + "_min"], axes=[0]),
                helper.make_node(
                    "Mul", [name + "_min", name + "_scale"], [name + "_score"]
                ),
            ]
        )
        scores.append(name + "_score")
    for i, (classifier, cutoff) in enumerate(classifiers):
        scores.append(
            class_nodes(f"svm_{i}", f"features_{i}", classifier, cutoff, tensors, nodes)
        )
    tensors.append(numpy_helper.from_array(np.array([[-8]], np.float32), "reject"))
    nodes.extend(
        [
            helper.make_node("Concat", [*scores, "reject"], ["scores"], axis=1),
            helper.make_node("Softmax", ["scores"], [OUTPUT_NAME], axis=1),
        ]
    )
    graph = helper.make_graph(
        nodes,
        "EchoSign Slovo isolated signs",
        [helper.make_tensor_value_info(INPUT_NAME, TensorProto.FLOAT, [1, width])],
        [
            helper.make_tensor_value_info(
                OUTPUT_NAME, TensorProto.FLOAT, [1, len(scores) + 1]
            )
        ],
        tensors,
    )
    model = helper.make_model(
        graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=9
    )
    checker.check_model(model)
    return model.SerializeToString()


def window(points: np.ndarray) -> list[dict]:
    # These are source detection slots. The encoder treats their order as immaterial.
    return [
        {
            key: hand.astype(float).round(4).tolist()
            if np.isfinite(hand).all()
            else None
            for key, hand in zip(("left", "right"), frame, strict=True)
        }
        for frame in points
    ]


def evaluate(
    recognizer: Recognizer, frames, labels, vectors, test, output: Path | None = None
) -> dict:
    """Evaluate through the exported runtime, saving only private replay fixtures locally."""
    words = list(VOCABULARY)
    actual, predicted, accepted, timings = [], [], [], []
    errors = Counter()
    cases = {}
    for i in np.flatnonzero(test):
        truth = labels[i]
        payload = window(frames[i])
        request = InferenceRequest(sector="public_service", locale="ru", frames=payload)
        start = perf_counter()
        result = recognizer.predict(request)
        timings.append((perf_counter() - start) * 1000)
        if truth in VOCABULARY:
            actual.append(truth)
            predicted.append(words[recognizer.probabilities(vectors[i])[:-1].argmax()])
            if result.status == "translated":
                gloss, ru, ky = VOCABULARY[truth]
                correct = result.glosses == [gloss]
                accepted.append((truth, correct))
                if correct:
                    cases.setdefault(
                        gloss,
                        {
                            "frames": payload,
                            "expected": {
                                "status": "translated",
                                "gloss": gloss,
                                "ru": ru,
                                "ky": ky,
                            },
                        },
                    )
        elif result.status == "translated":
            errors[result.glosses[0]] += 1
        elif result.status == "uncertain":
            cases.setdefault(
                "unknown", {"frames": payload, "expected": {"status": "uncertain"}}
            )
    cases["empty"] = {
        "frames": [{"left": None, "right": None}] * 15,
        "expected": {"status": "no_hands"},
    }
    if output is not None:
        (output / "replay.json").write_text(
            json.dumps(list(cases.values()), ensure_ascii=False), encoding="utf-8"
        )
    negatives = int(test.sum()) - len(actual)
    false_accepts = errors.total()
    return {
        "known": len(actual),
        "unknown": negatives,
        "closed_set_top1": accuracy_score(actual, predicted),
        "closed_set_macro_f1": f1_score(actual, predicted, average="macro"),
        "known_accepted": len(accepted),
        "known_accepted_correct": sum(int(c) for _, c in accepted),
        "known_coverage": len(accepted) / len(actual),
        "false_accepts": false_accepts,
        "unknown_false_acceptance": false_accepts / negatives,
        "per_gloss": {
            VOCABULARY[word][0]: {
                "examples": actual.count(word),
                "false_accepts": errors[VOCABULARY[word][0]],
                "accepted": sum(int(w == word) for w, _ in accepted),
                "correct_accepted": sum(int(w == word and c) for w, c in accepted),
            }
            for word in words
        },
        "predict_ms": dict(
            zip(("p50", "p95"), np.percentile(timings, [50, 95]).tolist(), strict=True)
        ),
    }


def training_windows(
    landmarks: Path,
    sample_ids: np.ndarray,
    frames: np.ndarray,
    selected: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Sample neighboring windows only from the selected training recordings."""
    pending = {sample_ids[i]: i for i in np.flatnonzero(selected)}
    windows, parents = [], []
    with landmarks.open(encoding="utf-8") as source:
        for key, records in iter_landmarks(source):
            if key not in pending:
                continue
            index = pending.pop(key)
            center = (len(records) - WINDOW) // 2
            if center < 0 or not np.array_equal(
                encode_window(records[center : center + WINDOW], key),
                frames[index],
                equal_nan=True,
            ):
                raise ValueError(f"Center window mismatch for {key}")
            for offset in (-6, -3, 3, 6):
                start = center + offset
                if start < 0 or start + WINDOW > len(records):
                    continue
                segment = records[start : start + WINDOW]
                if any(set(frame) - set(HAND_ORDER) for frame in segment):
                    continue
                points = encode_window(segment, key)
                if np.isfinite(points[:, :, 0, 0]).any(1).sum() >= 12:
                    windows.append(points)
                    parents.append(index)
    if pending:
        raise ValueError("Missing training recordings in landmark source")
    if not windows:
        raise ValueError("No additional training windows")
    return np.stack(windows), np.asarray(parents)


# RBF width, rejection rank among calibration negatives, minimum margin.
CALIBRATION = {
    "HOW_MANY": (0.25, 2, 0.0),
    "CLOSE": (0.6, 2, 0.0),
    "TWO": (0.4, 3, 0.0),
    "THREE": (0.25, 2, 0.25),
}


def train(dataset: Path, output: Path, landmarks: Path) -> None:
    with np.load(dataset, allow_pickle=False) as source:
        frames, labels, signers = source["frames"], source["labels"], source["signers"]
        sample_ids = source["sample_ids"]
        if len(set(sample_ids)) != len(labels):
            raise ValueError("Repeated sample ID")
    split = signer_split(signers, labels)
    extra, parents = training_windows(
        landmarks, sample_ids, frames, (split == 0) & np.isin(labels, list(VOCABULARY))
    )
    vectors = np.vstack(
        [geometry_features(batch) for batch in np.array_split(frames, 40)]
    )
    if len({sha256(row.tobytes()).digest() for row in vectors}) != len(labels):
        raise ValueError("Duplicate descriptor")
    unknown = (split == 1) & ~np.isin(labels, list(VOCABULARY))
    augmented = geometry_features(extra)
    classifiers = []
    start = 0
    for word, width in zip(VOCABULARY, GEOMETRY_WIDTHS, strict=True):
        gamma, rank, floor = CALIBRATION[VOCABULARY[word][0]]
        columns = slice(start, start + width)
        positive = vectors[(split == 0) & (labels == word), columns]
        positive = np.vstack([positive, augmented[labels[parents] == word, columns]])
        classifiers.append(
            fit_class(
                positive,
                vectors[(split == 0) & (labels != word), columns],
                vectors[unknown, columns],
                gamma,
                rank=rank,
                floor=floor,
            )
        )
        start += width
    weights = export([], np.array([]), tuple(classifiers))
    manifest = Manifest(
        model_version="slovo-isolated-4-v4",
        encoding="pose_v4",
        background_logit=True,
        minimum_frames=12,
        confidence_threshold=0.70,
        source="https://github.com/hukenovs/slovo",
        license="Slovo, A. Kapitanov et al. https://github.com/hukenovs/slovo/blob/main/license/en_us.pdf",
        onnx_sha256=sha256(weights).hexdigest(),
        labels=[
            Label(gloss=g, translations={"ru": ru, "ky": ky}, sectors=SECTORS)
            for g, ru, ky in VOCABULARY.values()
        ],
    )
    output.mkdir(parents=True, exist_ok=True)
    (output / "model.onnx").write_bytes(weights)
    (output / "manifest.json").write_text(
        manifest.model_dump_json(indent=2), encoding="utf-8"
    )
    recognizer = Recognizer.load(output)
    calibration = evaluate(recognizer, frames, labels, vectors, split == 1)
    print("Calibration", json.dumps(calibration), flush=True)
    report = evaluate(recognizer, frames, labels, vectors, split == 2, output)
    report["extra_training_windows"] = dict(
        Counter(VOCABULARY[label][0] for label in labels[parents])
    )
    report["calibration"] = calibration
    report["model_version"] = manifest.model_version
    report["onnx_sha256"] = manifest.onnx_sha256
    report["splits"] = {
        name: {
            "clips": int((split == i).sum()),
            "signers": len(set(signers[split == i])),
        }
        for i, name in enumerate(("train", "calibration", "test"))
    }
    (output / "evaluation.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--landmarks", type=Path, required=True)
    args = parser.parse_args()
    train(args.dataset, args.output, args.landmarks)
