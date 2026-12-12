"""MCP validation of published tool values in the independent plugin runtime."""

import json
from decimal import Decimal
from fractions import Fraction
from math import isfinite

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError
from jsonschema.validators import extend


def _multiple_of(validator, step, value, _schema):
    if validator.is_type(value, "number") and Fraction(str(value)) % Fraction(str(step)):
        yield ValidationError("Value is not a multiple of the declared step")


_WireValidator = extend(Draft202012Validator, {"multipleOf": _multiple_of})


def _closed_schema(schema, *, keep_dialect):
    # A nested dialect marker switches jsonschema back to its float validator.
    # Visit only schema nodes, not user data inside const, enum or examples.
    local = dict(schema)
    if "$schema" in local:
        if local["$schema"] != "https://json-schema.org/draft/2020-12/schema":
            raise ValueError("unsupported_schema_dialect")
        if not keep_dialect:
            local.pop("$schema")
    if local.get("type") == "object":
        if local.setdefault("unevaluatedProperties", False) is not False:
            raise ValueError("open_schema")
        local["properties"] = {
            key: _closed_schema(value, keep_dialect=keep_dialect)
            for key, value in local.get("properties", {}).items()
        }
    elif local.get("type") == "array":
        local["items"] = _closed_schema(local["items"], keep_dialect=keep_dialect)
    return local


def _finite_number(value):
    if not isfinite(value):
        raise ValueError("nonfinite_number")
    return value


def validate_request_numbers(body):
    # MCP 1.26 serializes parsed arguments and metadata through JSON mode before
    # dispatch. Check the original cached HTTP body before an overflow can be
    # mistaken for an allowed null in either the arguments or the resource scope.
    def number(token):
        return _finite_number(float(token))

    json.loads(body, parse_float=number, parse_constant=number)


def wire_numbers(value):
    """Use the expanded decimal integer for published schemas and validation only."""
    if isinstance(value, float):
        _finite_number(value)
        if value.is_integer():
            return int(Decimal(str(value)))
    if isinstance(value, list):
        return [wire_numbers(item) for item in value]
    if isinstance(value, dict):
        return {key: wire_numbers(item) for key, item in value.items()}
    return value


class WireValidator:
    def __init__(self, schema):
        self.advertised = _closed_schema(schema, keep_dialect=True)
        self.validator = _WireValidator(wire_numbers(_closed_schema(schema, keep_dialect=False)))

    def is_valid(self, value):
        # JSON Schema's Python number type includes NaN and infinities.
        try:
            normalized = wire_numbers(value)
        except ValueError:
            return False
        return self.validator.is_valid(normalized)
