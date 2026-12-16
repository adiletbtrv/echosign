"""Read the official Slovo landmarks and preserve source IDs for grouped evaluation."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from collections import Counter
from collections.abc import Iterator
from pathlib import Path
from typing import TextIO

import numpy as np

WINDOW = 15
HAND_ORDER = "hand 1", "hand 2"


BUFFER_SIZE = 256 * 1024
MAX_RECORD_SIZE = 8 * 1024 * 1024


def iter_landmarks(source: TextIO) -> Iterator[tuple[str, list[dict]]]:
    """Yield each clip in Slovo's top-level JSON object, without loading the file."""

    decoder = json.JSONDecoder()
    buffer = ""
    offset = 0

    def refill() -> bool:
        nonlocal buffer, offset
        block = source.read(BUFFER_SIZE)
        if not block:
            return False
        buffer = buffer[offset:] + block
        offset = 0
        return True

    def skip_whitespace() -> str:
        nonlocal offset
        while True:
            while offset < len(buffer) and buffer[offset] in " \t\r\n":
                offset += 1
            if offset < len(buffer):
                return buffer[offset]
            if not refill():
                return ""

    def consume(expected: str) -> None:
        nonlocal offset
        if skip_whitespace() != expected:
            raise ValueError(f"Expected {expected!r} in landmarks JSON")
        offset += 1

    def read_value():
        nonlocal offset
        if not skip_whitespace():
            raise ValueError("Unexpected end of landmarks JSON")
        while True:
            try:
                value, end = decoder.raw_decode(buffer, offset)
            except json.JSONDecodeError as exc:
                if len(buffer) - offset >= MAX_RECORD_SIZE or not refill():
                    raise ValueError("Invalid landmarks JSON record") from exc
            else:
                offset = end
                return value

    consume("{")
    if skip_whitespace() != "}":
        while True:
            if skip_whitespace() != '"':
                raise ValueError("Expected clip ID string")
            sample_id = read_value()
            consume(":")
            if skip_whitespace() != "[":
                raise ValueError(f"Expected landmarks array for {sample_id}")
            yield sample_id, read_value()
            if skip_whitespace() != ",":
                break
            consume(",")
    consume("}")
    if skip_whitespace():
        raise ValueError("Extra data after landmarks JSON object")


def encode_window(frame_records: list[dict], sample_id: str) -> np.ndarray:
    encoded = np.full((WINDOW, 2, 21, 3), np.nan, dtype=np.float32)
    for frame_index, frame in enumerate(frame_records):
        if set(frame) - set(HAND_ORDER):
            raise ValueError(f"Unexpected hand keys {list(frame)} in {sample_id}")
        for hand_index, key in enumerate(HAND_ORDER):
            if key not in frame:
                continue
            points = np.array(
                [[point[axis] for axis in "xyz"] for point in frame[key]],
                dtype=np.float32,
            )
            if (
                points.shape == (21, 3)
                and np.isfinite(points).all()
                and np.abs(points).max() <= 2.0
            ):
                encoded[frame_index, hand_index] = np.round(points, 4)
    return encoded


def main(annotations_path: Path, landmarks: Path, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    with annotations_path.open(encoding="utf-8-sig", newline="") as source:
        annotations = {
            row["attachment_id"]: row for row in csv.DictReader(source, delimiter="\t")
        }

    frames = np.empty((len(annotations), WINDOW, 2, 21, 3), dtype=np.float32)
    sample_ids, signers, labels, frame_counts, official_train, starts, hand_counts = (
        [] for _ in range(7)
    )
    seen = set()
    stats = Counter()
    with landmarks.open(encoding="utf-8") as source:
        for sample_id, frame_records in iter_landmarks(source):
            if sample_id in seen:
                raise ValueError(f"Duplicate landmarks key {sample_id}")
            seen.add(sample_id)
            row = annotations.get(sample_id)
            if row is None:
                stats["missing_annotation"] += 1
                continue
            count = len(frame_records)
            annotated_length = int(row["end"]) - int(row["begin"])
            if count != annotated_length:
                stats["frame_count_differs_from_trim_annotation"] += 1
            if count < WINDOW:
                stats["shorter_than_15_frames"] += 1
                continue
            start = (count - WINDOW) // 2
            center = frame_records[start : start + WINDOW]
            if any(set(frame) - set(HAND_ORDER) for frame in center):
                stats["more_than_two_detections_in_center"] += 1
                continue
            encoded = encode_window(center, sample_id)
            present = int(np.isfinite(encoded[:, :, 0, 0]).any(axis=1).sum())
            if present == 0:
                stats["no_hands_in_center_window"] += 1
                continue
            position = len(sample_ids)
            frames[position] = encoded
            sample_ids.append(sample_id)
            signers.append(
                hashlib.sha256(f"slovo:{row['user_id']}".encode()).hexdigest()[:24]
            )
            labels.append(row["text"])
            frame_counts.append(count)
            official_train.append(row["train"] == "True")
            starts.append(start)
            hand_counts.append(present)
            stats["windows"] += 1

    official_train_flags = np.asarray(official_train, dtype=np.bool_)
    signer_array = np.asarray(signers)
    stats["missing_landmarks"] = len(set(annotations) - seen)
    stats["unique_signers"] = len(set(signers))
    stats["unique_labels"] = len(set(labels))
    stats["source_ids_shared_across_original_split"] = len(
        set(signer_array[official_train_flags])
        & set(signer_array[~official_train_flags])
    )
    np.savez(
        output / "windows.npz",
        frames=frames[: len(sample_ids)],
        sample_ids=np.asarray(sample_ids),
        signers=signer_array,
        labels=np.asarray(labels),
        frame_counts=np.asarray(frame_counts, dtype=np.int32),
        official_train=official_train_flags,
        starts=np.asarray(starts, dtype=np.int32),
        hand_counts=np.asarray(hand_counts, dtype=np.int8),
    )
    manifest = {
        "data_source": "https://github.com/hukenovs/slovo#downloads",
        "license": "https://github.com/hukenovs/slovo/blob/main/license/en_us.pdf",
        "recording_time": "FPS and frame timestamps are unavailable in the landmark source",
        "window": "15 consecutive source frames from the center of a trimmed clip",
        "hand_identity": "Unordered detection slots from Slovo, no anatomical hand label",
        "missing_hand": "NaN",
        "stats": dict(stats),
        "label_counts": dict(Counter(labels)),
    }
    (output / "windows-provenance.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(dict(stats))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotations", type=Path)
    parser.add_argument("landmarks", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    main(args.annotations, args.landmarks, args.output)
