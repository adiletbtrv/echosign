import json
from types import SimpleNamespace

import pytest
from echosign_ml.contracts import InferenceResult
from prepare import check_cases, check_page


def fixtures(tmp_path):
    frames = [{"left": None, "right": None}] * 15
    expected = [
        {"status": "uncertain"},
        {"status": "translated", "gloss": "TWO", "ru": "Два", "ky": "Эки"},
        {"status": "no_hands"},
        {"status": "translated", "gloss": "CLOSE", "ru": "Закрыть", "ky": "Жабуу"},
        {"status": "translated", "gloss": "THREE", "ru": "Три", "ky": "Үч"},
        {"status": "translated", "gloss": "HOW_MANY", "ru": "Сколько?", "ky": "Канча?"},
    ]
    cases = [{"frames": frames, "expected": item} for item in expected]
    (tmp_path / "replay.json").write_text(json.dumps(cases), encoding="utf-8")
    return cases


def recognizer_for(cases, *, wrong_translation=False):
    verdicts = iter(case["expected"] for case in cases)

    def predict(_):
        expected = next(verdicts)
        if expected["status"] != "translated":
            return InferenceResult(status=expected["status"])
        return InferenceResult(
            status="translated",
            modelVersion="slovo-isolated-4-v2",
            text=expected["ru"],
            translations={
                "ru": expected["ru"],
                "ky": "?" if wrong_translation else expected["ky"],
            },
            glosses=[expected["gloss"]],
            confidence=0.99,
        )

    return SimpleNamespace(
        predict=predict,
        manifest=SimpleNamespace(
            model_version="slovo-isolated-4-v2", onnx_sha256="123"
        ),
    )


def test_v2_accepts_shuffled_cases_and_renders_release_metrics(tmp_path):
    cases = fixtures(tmp_path)
    model = recognizer_for(cases)
    assert check_cases(tmp_path, model) == cases
    report = {
        "model_version": model.manifest.model_version,
        "onnx_sha256": model.manifest.onnx_sha256,
        "known": 23,
        "known_accepted_correct": 12,
        "unknown": 4753,
        "false_accepts": 10,
        "splits": {"test": {"clips": 4776, "signers": 53}},
    }
    path = tmp_path / "evaluation.json"
    path.write_text(json.dumps(report), encoding="utf-8")
    html = check_page(tmp_path, model, cases)
    assert html.count("<li>") == 6
    assert '<li><div lang="ru">Два<small lang="ky">Эки</small></div></li>' in html
    assert '<option value="ky" lang="ky">Кыргызча</option>' in html
    assert '<option value="en" lang="en">English</option>' in html
    assert 'data-copy="uncertain"' in html
    assert 'data-version="slovo-isolated-4-v2"' in html
    assert "12 из 23" in html
    assert "10 из 4&nbsp;753" in html

    report["onnx_sha256"] = "other"
    path.write_text(json.dumps(report), encoding="utf-8")
    with pytest.raises(ValueError, match="Evaluation must describe the bundled model"):
        check_page(tmp_path, model, cases)


def test_v2_rejects_duplicate_gloss(tmp_path):
    cases = fixtures(tmp_path)
    cases[1] = cases[-1]
    (tmp_path / "replay.json").write_text(json.dumps(cases), encoding="utf-8")
    with pytest.raises(ValueError, match="Expected one replay"):
        check_cases(tmp_path, recognizer_for(cases))


def test_v2_rejects_wrong_kyrgyz_translation(tmp_path):
    cases = fixtures(tmp_path)
    with pytest.raises(ValueError, match="Replay mismatch"):
        check_cases(tmp_path, recognizer_for(cases, wrong_translation=True))
