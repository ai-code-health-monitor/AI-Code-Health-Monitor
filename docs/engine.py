"""Glue used by the browser page: analyze code, classify it, return JSON."""
import json
from analyzer import analyze_code
from forest import Forest

_forest = None


def load(model_json_text):
    global _forest
    _forest = Forest.from_json(model_json_text)


def run(source):
    result = analyze_code(source)
    if result.get("valid"):
        result["ai"] = _forest.predict(result["features"])
    return json.dumps(result)
