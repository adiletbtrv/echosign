"""Shared validation for bundled gesture checks."""

from echosign_ml.contracts import InferenceResult


def matches(result: InferenceResult, expected: dict) -> bool:
    if result.status != expected["status"]:
        return False
    if result.status != "translated":
        return True
    return (
        result.glosses == [expected["gloss"]]
        and result.text == expected["ru"]
        and result.translations is not None
        and result.translations.ru == expected["ru"]
        and result.translations.ky == expected["ky"]
    )
