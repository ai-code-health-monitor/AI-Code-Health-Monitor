import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from analyzer import analyze_code


def test_valid_code():
    result = analyze_code("def add(a, b):\n    return a + b\n")
    assert result["valid"] is True
    assert result["metrics"]["functions"] == 1
    assert result["metrics"]["lines_of_code"] == 2


def test_invalid_code():
    result = analyze_code("def broken(:\n    pass")
    assert result["valid"] is False
    assert "Syntax error" in result["error"]


def test_complex_code_generates_issue():
    source = '''def check(x):\n    if x > 0:\n        if x > 1:\n            if x > 2:\n                if x > 3:\n                    return True\n    return False\n'''
    result = analyze_code(source)
    assert result["valid"] is True
    assert result["metrics"]["max_nesting"] >= 4
    assert len(result["issues"]) >= 1


def test_forest_json_matches_expectations():
    import json
    sys.path.insert(0, str(ROOT / "docs"))
    from forest import Forest
    forest = Forest(json.loads((ROOT / "docs" / "model.json").read_text()))
    tidy = analyze_code("def add(a, b):\n    return a + b\n")
    assert forest.predict(tidy["features"])["label"] == "Healthy"
    messy = {"cyclomatic_complexity": 18, "code_duplication": 5, "unused_variables": 5, "max_nesting": 6,
             "avg_function_length": 40.0, "long_functions": 3, "lines_of_code": 300, "functions": 10, "classes": 2}
    assert forest.predict(messy)["label"] == "Potentially Problematic"


if __name__ == "__main__":
    import pytest
    raise SystemExit(pytest.main([__file__, "-q"]))
