"""Tiny pure-Python Random Forest predictor (no scikit-learn needed in the browser)."""
import json


class Forest:
    def __init__(self, data):
        self.features = data["features"]
        self.classes = data["classes"]
        self.trees = data["trees"]

    @classmethod
    def from_json(cls, text):
        return cls(json.loads(text))

    def _tree_proba(self, tree, x):
        node = 0
        left, right, feat, thr = tree["left"], tree["right"], tree["feature"], tree["threshold"]
        while left[node] != -1:
            node = left[node] if x[feat[node]] <= thr[node] else right[node]
        return tree["proba"][node]

    def predict(self, features):
        x = [features[name] for name in self.features]
        total = [0.0] * len(self.classes)
        for tree in self.trees:
            for i, p in enumerate(self._tree_proba(tree, x)):
                total[i] += p
        total = [t / len(self.trees) for t in total]
        best = max(range(len(total)), key=lambda i: total[i])
        return {
            "class": self.classes[best],
            "label": "Healthy" if self.classes[best] == 0 else "Potentially Problematic",
            "confidence": round(total[best] * 100, 1),
        }
