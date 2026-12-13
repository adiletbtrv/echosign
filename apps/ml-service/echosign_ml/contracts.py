from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Locale = Literal["ru", "ky"]
Sector = Literal["public_service", "healthcare", "banking"]
Coordinate = Annotated[float, Field(strict=True, ge=-2, le=2, allow_inf_nan=False)]
Point = tuple[Coordinate, Coordinate, Coordinate]
Hand = Annotated[list[Point], Field(min_length=21, max_length=21)]
Confidence = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Version = Annotated[str, Field(min_length=1, max_length=64)]
Phrase = Annotated[str, Field(min_length=1, max_length=1000)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Frame(Model):
    left: Hand | None
    right: Hand | None
    tMs: Annotated[int, Field(strict=True, ge=0, lt=500)] | None = None


Window = Annotated[list[Frame], Field(min_length=15, max_length=15)]


class InferenceRequest(Model):
    sector: Sector
    locale: Locale
    frames: Window


class Translations(Model):
    ru: Phrase
    ky: Phrase


class InferenceResult(Model):
    status: Literal["translated", "uncertain", "no_hands"]
    text: str | None = None
    translations: Translations | None = None
    glosses: list[Version] = Field(default_factory=list)
    confidence: Confidence | None = None
    reason: Literal["low_confidence", "out_of_scope"] | None = None
    modelVersion: Version | None = None
