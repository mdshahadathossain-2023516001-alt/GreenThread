"""Output schemas for the three task prompts. Pydantic enforces the stricter rules
(ranges, formats); the JSON schema sent to the API keeps only what structured
outputs accept. A failed validation is retried once (client.structured_call)."""
from __future__ import annotations

import copy
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# keywords the structured-outputs JSON schema does not need; Pydantic checks them instead
_DROP = {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern", "minItems",
         "maxItems", "title", "default", "format"}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BillExtraction(_Strict):
    utility: str | None = Field(description="The company that issued the bill, as printed (e.g. DESCO, Titas, REB)")
    account_no_last4: str | None = Field(pattern=r"^\d{4}$", description="Last four digits of the account number only")
    period_start: date | None = Field(description="Billing period start, YYYY-MM-DD")
    period_end: date | None = Field(description="Billing period end, YYYY-MM-DD")
    units: float | None = Field(ge=0, description="Printed energy consumed in the period")
    unit: Literal["kWh", "m3", "L"] | None = Field(description="kWh for electricity, m3 for gas, L for liquid fuel")
    amount_bdt: float | None = Field(ge=0, description="Total amount payable in Taka")
    # charge lines as printed, before VAT and other fees (meter rent, arrears, rebates)
    energy_charge_bdt: float | None = Field(default=None, ge=0, description="Printed energy charge in Taka, before VAT and fees")
    demand_charge_bdt: float | None = Field(default=None, ge=0, description="Printed demand charge in Taka, before VAT and fees")
    peak_units: float | None = Field(default=None, ge=0, description="Printed peak-hour kWh, if the bill splits them")
    offpeak_units: float | None = Field(default=None, ge=0, description="Printed off-peak kWh, if the bill splits them")
    max_demand_kw: float | None = Field(default=None, ge=0, description="Printed recorded maximum demand in kW")
    confidence: float = Field(ge=0, le=1, description="Probability that every returned field is correct")

    @field_validator("period_end")
    @classmethod
    def _after_start(cls, v, info):
        start = info.data.get("period_start")
        if v and start and v < start:
            raise ValueError("period_end is before period_start")
        return v


class PassportPoint(_Strict):
    text: str = Field(min_length=3, max_length=400)
    source_ref: str = Field(min_length=1, max_length=200, description="JSON path of the payload figure, e.g. emissions.kg_co2e_total")


class PassportText(_Strict):
    summary_en: str = Field(min_length=20, max_length=2000)
    summary_bn: str = Field(min_length=10, max_length=3000)
    points: list[PassportPoint] = Field(min_length=2, max_length=6)


class StandardsAnswer(_Strict):
    answer: str = Field(min_length=1, max_length=4000)
    citations: list[str] = Field(max_length=4, description="Labels of the passages used, e.g. D1")
    found: bool

    @field_validator("citations")
    @classmethod
    def _labels(cls, v):
        for c in v:
            if not (len(c) >= 2 and c[0] == "D" and c[1:].isdigit()):
                raise ValueError(f"citation {c!r} is not a passage label like D1")
        return v


class Topics(_Strict):
    topics: list[str] = Field(max_length=3, description="Zero to three topic tags from the allowed list")


TASK_SCHEMAS = {"bill_extraction": BillExtraction, "passport_writer": PassportText, "standards_qa": StandardsAnswer,
                "topic": Topics}


def api_schema(model: type[BaseModel]) -> dict:
    """The JSON schema for output_config.format: every property required (nullable
    ones as anyOf with null), no additional properties, no range/format keywords."""
    schema = copy.deepcopy(model.model_json_schema())

    def clean(node):
        if isinstance(node, dict):
            for k in list(node):
                if k in _DROP:
                    del node[k]
            if node.get("type") == "object" and "properties" in node:
                node["required"] = list(node["properties"])
                node["additionalProperties"] = False
            for v in node.values():
                clean(v)
        elif isinstance(node, list):
            for v in node:
                clean(v)

    clean(schema)
    return schema
