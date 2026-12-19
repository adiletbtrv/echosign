"""Train and report an isolated-sign baseline using pre-split runtime windows."""

import argparse
import json
from collections import Counter
from hashlib import sha256
from pathlib import Path
from time import perf_counter
from typing import Annotated, Literal

import numpy as np
from onnx import TensorProto, checker, helper, numpy_helper
from pydantic import Field, HttpUrl
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score

from .contracts import Confidence, InferenceRequest, Model, Version
from .model import (
    FEATURE_COUNT,
    INPUT_NAME,
    OUTPUT_NAME,
    Label,
    Manifest,
    Recognizer,
    features,
)


class TrainingConfig(Model):
    model_version: Version
    source: HttpUrl
    license: Annotated[str, Field(min_length=1)]
    confidence_threshold: Annotated[Confidence, Field(gt=0)]
    labels: Annotated[list[Label], Field(min_length=2)]


class Sample(InferenceRequest):
    signer: Annotated[str, Field(min_length=1)]
    sample_id: Annotated[str, Field(min_length=1)]
    split: Literal["train", "calibration", "test"]
    gloss: Version | None


def load_samples(path: Path, labels: set[str]) -> dict[str, list[Sample]]:
    samples = {"train": [], "calibration": [], "test": []}
    splits_by_signer = {}
    ids = set()
    windows = set()
    with path.open(encoding="utf-8") as source:
        for line in source:
            sample = Sample.model_validate_json(line)
            vector = features(sample.frames)
            if not vector.any():
                raise ValueError("Training and evaluation samples must contain usable landmarks")
            key = sha256(vector.tobytes()).hexdigest()
            if sample.sample_id in ids or key in windows:
                raise ValueError("Duplicate sample ID or features")
            if splits_by_signer.setdefault(sample.signer, sample.split) != sample.split:
                raise ValueError("Signer overlap between splits")
            if sample.gloss is None and sample.split == "train":
                raise ValueError("Train split must contain only known glosses")
            if sample.gloss is not None and sample.gloss not in labels:
                raise ValueError("Unknown glosses must be labeled null")
            ids.add(sample.sample_id)
            windows.add(key)
            samples[sample.split].append(sample)
    for split, group in samples.items():
        if {sample.gloss for sample in group if sample.gloss is not None} != labels:
            raise ValueError(f"Split {split} requires every model gloss")
    return samples


def matrix(samples: list[Sample]) -> np.ndarray:
    return np.stack([features(sample.frames) for sample in samples])


def parameters(model: LogisticRegression) -> tuple[np.ndarray, np.ndarray]:
    weights = model.coef_.T
    bias = model.intercept_
    if len(model.classes_) == 2 and bias.size == 1:
        weights = np.column_stack((np.zeros(FEATURE_COUNT), weights[:, 0]))
        bias = np.array([0.0, bias[0]])
    return weights, bias


def calibration_temperature(logits: np.ndarray, targets: np.ndarray) -> float:
    def loss(temperature: float) -> float:
        scaled = logits / temperature
        scaled -= scaled.max(axis=1, keepdims=True)
        log_sum = np.log(np.exp(scaled).sum(axis=1))
        return float(np.mean(log_sum - scaled[np.arange(len(targets)), targets]))

    return min(np.geomspace(0.2, 10, 81), key=loss)


def export(weights: np.ndarray, bias: np.ndarray) -> bytes:
    graph = helper.make_graph(
        [
            helper.make_node("MatMul", [INPUT_NAME, "weights"], ["projected"]),
            helper.make_node("Add", ["projected", "bias"], ["logits"]),
            helper.make_node("Softmax", ["logits"], [OUTPUT_NAME], axis=1),
        ],
        "EchoSign isolated signs",
        [helper.make_tensor_value_info(INPUT_NAME, TensorProto.FLOAT, [1, FEATURE_COUNT])],
        [helper.make_tensor_value_info(OUTPUT_NAME, TensorProto.FLOAT, [1, bias.size])],
        [
            numpy_helper.from_array(weights.astype(np.float32), "weights"),
            numpy_helper.from_array(bias.astype(np.float32), "bias"),
        ],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=9)
    checker.check_model(model)
    return model.SerializeToString()


def evaluation(recognizer: Recognizer, samples: list[Sample]) -> dict:
    known = [sample for sample in samples if sample.gloss is not None]
    labels = [label.gloss for label in recognizer.manifest.labels]
    expected = [sample.gloss for sample in known]
    top1 = [labels[int(recognizer.probabilities(features(s.frames)).argmax())] for s in known]
    latency = []
    results = {}
    for sample in samples:
        start = perf_counter()
        results[sample.sample_id] = recognizer.predict(sample)
        latency.append((perf_counter() - start) * 1000)
    unknown = [results[sample.sample_id] for sample in samples if sample.gloss is None]
    translated = [result for result in results.values() if result.status == "translated"]
    accepted_known = [
        sample for sample in known if results[sample.sample_id].status == "translated"
    ]
    return {
        "model_version": recognizer.manifest.model_version,
        "samples": len(samples),
        "signers": len({sample.signer for sample in samples}),
        "samples_per_gloss": dict(Counter(expected)),
        "top1_correct_per_gloss": dict(Counter(
            gloss for gloss, predicted in zip(expected, top1, strict=True) if gloss == predicted
        )),
        "top1_accuracy": accuracy_score(expected, top1),
        "macro_f1": f1_score(expected, top1, labels=labels, average="macro", zero_division=0),
        "unknown_samples": len(unknown),
        "unknown_false_acceptance": (
            sum(result.status == "translated" for result in unknown) / len(unknown)
            if unknown else None
        ),
        "translation_coverage": len(translated) / len(samples),
        "accepted_known_accuracy": (
            sum(
                results[sample.sample_id].glosses == [sample.gloss] for sample in accepted_known
            ) / len(accepted_known)
            if accepted_known else None
        ),
        "local_inference_latency_ms": {
            "p50": float(np.percentile(latency, 50)),
            "p95": float(np.percentile(latency, 95)),
        },
    }


def train(config_path: Path, samples_path: Path, output: Path) -> None:
    config = TrainingConfig.model_validate_json(config_path.read_bytes())
    labels = {label.gloss: label for label in config.labels}
    if len(labels) != len(config.labels):
        raise ValueError("Glosses must be unique")
    samples = load_samples(samples_path, set(labels))
    fit = samples["train"]
    model = LogisticRegression(max_iter=1000, random_state=0).fit(
        matrix(fit), [sample.gloss for sample in fit]
    )
    weights, bias = parameters(model)
    calibration = [sample for sample in samples["calibration"] if sample.gloss is not None]
    classes = model.classes_.tolist()
    targets = np.array([classes.index(sample.gloss) for sample in calibration])
    temperature = calibration_temperature(matrix(calibration) @ weights + bias, targets)
    weights_bytes = export(weights / temperature, bias / temperature)
    manifest = Manifest(
        **config.model_dump(exclude={"labels"}),
        labels=[labels[gloss] for gloss in classes],
        onnx_sha256=sha256(weights_bytes).hexdigest(),
    )
    output.mkdir(parents=True)
    (output / "model.onnx").write_bytes(weights_bytes)
    (output / "manifest.json").write_text(manifest.model_dump_json(indent=2), encoding="utf-8")
    report = evaluation(Recognizer.load(output), samples["test"])
    report["calibration_temperature"] = float(temperature)
    (output / "evaluation.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("samples", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    train(args.config, args.samples, args.output)
