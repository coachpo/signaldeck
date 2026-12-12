"""The supported, closed JSON Schema 2020-12 contract dialect."""

from __future__ import annotations

import copy
import json
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from fractions import Fraction
from typing import Any, NoReturn

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError, ValidationError
from jsonschema.protocols import Validator
from jsonschema.validators import extend

DIALECT = "https://json-schema.org/draft/2020-12/schema"
SCHEMA_SUBSET_VERSION = "signaldeck.schema/1"
ANNOTATED_SCHEMA_VERSION = "signaldeck.schema/2"
SCHEMA_VERSION_KEY = "x-signaldeck-schema"
SNAPSHOT_CONTEXT = object()
_COMMON = {"$schema", "type", "title", "description", "enum", "const"}
_TYPED = {
    "object": {"properties", "required", "unevaluatedProperties", "minProperties", "maxProperties"},
    "array": {"items", "minItems", "maxItems", "uniqueItems"},
    "string": {"minLength", "maxLength"},
    "integer": {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"},
    "number": {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"},
    "boolean": set(),
    "null": set(),
}


def _multiple_of(
    validator: Validator, step: int | float, value: Any, _schema: Any
) -> Iterator[ValidationError]:
    # Compare the decimal numbers carried by JSON, not the quotient of two binary floats.
    if validator.is_type(value, "number") and Fraction(str(value)) % Fraction(str(step)):
        yield ValidationError("Value is not a multiple of the declared step")


_ValueValidator = extend(Draft202012Validator, {"multipleOf": _multiple_of})


@dataclass(frozen=True)
class Diagnostic:
    code: str
    path: str
    message: str
    line: int | None = None
    column: int | None = None


class DomainValidationError(ValueError):
    def __init__(self, diagnostics: list[Diagnostic]):
        self.diagnostics = diagnostics
        super().__init__("; ".join(f"{item.path}: {item.message}" for item in diagnostics))


def reject(code: str, path: str, message: str) -> NoReturn:
    raise DomainValidationError([Diagnostic(code, path, message)])


def encode_finite_json(value: Any, path: str) -> str:
    """Reject overflow before JSON-mode model serialization can turn it into null."""
    try:
        return json.dumps(value, allow_nan=False)
    except (TypeError, ValueError):
        reject("invalid_value", path, "Value must be finite JSON")


def storable_numbers(value: Any) -> Any:
    """Match JSONB's expansion of serialized decimal exponents, not binary mantissas."""
    if isinstance(value, float):
        if value == 0:
            return 0.0
        return int(Decimal(str(value))) if value.is_integer() and abs(value) >= 1e16 else value
    if isinstance(value, dict):
        return {key: storable_numbers(child) for key, child in value.items()}
    if isinstance(value, list):
        return [storable_numbers(child) for child in value]
    return value


def json_equal(left: Any, right: Any) -> bool:
    """Compare JSON values without treating a boolean as the number 0 or 1."""
    if type(left) is bool or type(right) is bool:
        return left is right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return bool(storable_numbers(left) == storable_numbers(right))
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(
            json_equal(a, b) for a, b in zip(left, right, strict=True)
        )
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(
            json_equal(left[key], right[key]) for key in left
        )
    return bool(left == right)


def validate_schema(schema: dict[str, Any], path: str = "$", *, stored: bool = False) -> None:
    """Reject unsupported keywords rather than letting validators ignore them."""
    if not isinstance(schema, dict):
        reject("invalid_schema", path, "Schema must be an object")
    if any(not isinstance(key, str) for key in schema):
        reject("invalid_schema", path, "Schema field names must be strings")
    kind = schema.get("type")
    if not isinstance(kind, str) or kind not in _TYPED:
        reject("invalid_schema", path + ".type", "A single supported type is required")
    version = schema.get(SCHEMA_VERSION_KEY, SCHEMA_SUBSET_VERSION)
    if not isinstance(version, str) or version not in {
        SCHEMA_SUBSET_VERSION,
        ANNOTATED_SCHEMA_VERSION,
    }:
        reject("unsupported_schema", path + "." + SCHEMA_VERSION_KEY, "Unsupported schema version")
    annotations = {"default", "examples"} if version == ANNOTATED_SCHEMA_VERSION else set()
    unknown = set(schema) - _COMMON - _TYPED[kind] - {SCHEMA_VERSION_KEY} - annotations
    if unknown:
        reject("unsupported_schema", path + "." + sorted(unknown)[0], "Unsupported schema keyword")
    if "$schema" in schema and schema["$schema"] != DIALECT:
        reject("unsupported_schema", path + ".$schema", "Only JSON Schema 2020-12 is supported")
    try:
        json.dumps(schema, allow_nan=False)
        Draft202012Validator.check_schema(schema)
    except (SchemaError, TypeError, ValueError):
        reject("invalid_schema", path, "Invalid JSON Schema constraint")
    if kind == "object":
        if schema.get("unevaluatedProperties", False) is not False:
            reject("open_schema", path, "Object schemas are closed")
        properties = schema.get("properties", {})
        if "$artifact" in properties:
            reject(
                "reserved_schema_field",
                path + ".properties.$artifact",
                "Field is reserved for internal artifact references",
            )
        for key, child in properties.items():
            validate_schema(child, f"{path}.properties.{key}", stored=stored)
        if set(schema.get("required", [])) - set(properties):
            reject("invalid_schema", path + ".required", "Required fields must exist in properties")
    if kind == "array":
        if "items" not in schema:
            reject("invalid_schema", path + ".items", "Array item schema is required")
        validate_schema(schema["items"], path + ".items", stored=stored)
    if "default" in schema:
        _validate_prepared_value(
            _close_schema(schema), schema["default"], path + ".default", stored_annotation=stored
        )
    if "examples" in schema:
        if not isinstance(schema["examples"], list):
            reject("invalid_schema", path + ".examples", "Examples must be an array")
        for index, example in enumerate(schema["examples"]):
            _validate_prepared_value(
                _close_schema(schema), example, f"{path}.examples.{index}", stored_annotation=stored
            )


def materialize_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Make the dialect's implicit object closure explicit for external validators."""
    validate_schema(schema)
    return _close_schema(schema, keep_dialect=True)


def _close_schema(schema: dict[str, Any], *, keep_dialect: bool = False) -> dict[str, Any]:
    result = copy.deepcopy(schema)
    if not keep_dialect:
        # A nested $schema makes jsonschema switch back to the stock validator.
        # The dialect has already been checked and must remain in external tool schemas.
        result.pop("$schema", None)
    if result["type"] == "object":
        result["unevaluatedProperties"] = False
        result["properties"] = {
            key: _close_schema(value, keep_dialect=keep_dialect)
            for key, value in result.get("properties", {}).items()
        }
    elif result["type"] == "array":
        result["items"] = _close_schema(result["items"], keep_dialect=keep_dialect)
    return result


def validate_value(schema: dict[str, Any], value: Any, path: str = "$") -> None:
    validate_schema(schema)
    _validate_prepared_value(_close_schema(schema), value, path)


def _validate_prepared_value(
    prepared: dict[str, Any], value: Any, path: str, *, stored_annotation: bool = False
) -> None:
    encode_finite_json(value, path)
    validator = _ValueValidator(storable_numbers(prepared))
    errors = sorted(validator.iter_errors(storable_numbers(value)), key=lambda e: str(e.path))
    if errors:
        # Frozen revisions may contain annotations accepted by the former binary step check.
        # Never use that check for submitted manifests or execution values.
        if (
            stored_annotation
            and all(error.validator == "multipleOf" for error in errors)
            and Draft202012Validator(prepared).is_valid(value)
        ):
            return
        # Validator messages include input values; expose only structural locations and rules.
        raise DomainValidationError(
            [
                Diagnostic(
                    "invalid_value",
                    path + "".join(f".{part}" for part in error.absolute_path),
                    f"Value violates {error.validator} constraint",
                )
                for error in errors
            ]
        )
