"""Fit a conservative four-word Slovo recognizer. Keep the test split out of calibration."""

import argparse
import json
from hashlib import sha256
from pathlib import Path
from time import perf_counter

import numpy as np
from onnx import TensorProto, checker, helper, numpy_helper
from sklearn.metrics import accuracy_score, f1_score

from .contracts import InferenceRequest
from .model import INPUT_NAME, OUTPUT_NAME, Label, Manifest, Recognizer, pose_features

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


def export(prototypes: list[np.ndarray], radii: np.ndarray) -> bytes:
    """Softmax over nearest-template scores and a constant rejection logit."""
    if not np.isfinite(radii).all() or (radii <= 0).any():
        raise ValueError("Invalid calibration distances")
    tensors = []
    nodes = []
    scores = []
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
                helper.make_node("Sub", [INPUT_NAME, name], [name + "_diff"]),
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
        [
            helper.make_tensor_value_info(
                INPUT_NAME, TensorProto.FLOAT, [1, prototypes[0].shape[1]]
            )
        ],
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
    recognizer: Recognizer, frames, labels, vectors, test, output: Path
) -> dict:
    """Evaluate through the exported runtime, saving only private replay fixtures locally."""
    words = list(VOCABULARY)
    actual, predicted, accepted, timings = [], [], [], []
    false_accepts = 0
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
            false_accepts += 1
        else:
            cases.setdefault(
                "unknown", {"frames": payload, "expected": {"status": "uncertain"}}
            )
    cases["empty"] = {
        "frames": [{"left": None, "right": None}] * 15,
        "expected": {"status": "no_hands"},
    }
    (output / "replay.json").write_text(
        json.dumps(list(cases.values()), ensure_ascii=False), encoding="utf-8"
    )
    negatives = int(test.sum()) - len(actual)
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
                "accepted": sum(int(w == word) for w, _ in accepted),
                "correct_accepted": sum(int(w == word and c) for w, c in accepted),
            }
            for word in words
        },
        "predict_ms": dict(
            zip(("p50", "p95"), np.percentile(timings, [50, 95]).tolist(), strict=True)
        ),
    }


def train(dataset: Path, output: Path) -> None:
    with np.load(dataset, allow_pickle=False) as source:
        frames, labels, signers = source["frames"], source["labels"], source["signers"]
        if len(set(source["sample_ids"])) != len(labels):
            raise ValueError("Repeated sample ID")
    split = signer_split(signers, labels)
    vectors = np.concatenate(
        [pose_features(batch) for batch in np.array_split(frames, 20)]
    )
    if len({sha256(row.tobytes()).digest() for row in vectors}) != len(labels):
        raise ValueError("Duplicate descriptor")
    background = vectors[(split == 1) & ~np.isin(labels, list(VOCABULARY))]
    templates = [vectors[(split == 0) & (labels == word)] for word in VOCABULARY]
    # Bound the radius for each class with the closest 0.1% of calibration negatives.
    radii = np.array(
        [
            np.quantile(
                np.stack([np.sum((background - t) ** 2, axis=1) for t in group]).min(0),
                0.001,
            )
            for group in templates
        ]
    )
    weights = export(templates, radii)
    manifest = Manifest(
        model_version="slovo-isolated-4-v1",
        encoding="pose_v1",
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
    report = evaluate(
        Recognizer.load(output), frames, labels, vectors, split == 2, output
    )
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
    args = parser.parse_args()
    train(args.dataset, args.output)
