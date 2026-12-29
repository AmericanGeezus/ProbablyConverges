"""Evidence carried with an assumed, borrowed, derived, or edited model value."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Provenance(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["borrowed", "derived", "assumed", "user-entered"]
    source: str | None = None
    conditions: str = Field(min_length=1, max_length=2000)
    rationale: str = Field(min_length=1, max_length=2000)
