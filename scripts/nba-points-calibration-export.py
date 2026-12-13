"""Export the points coefficients from the trusted offline NBA replay directory.

Run replay.py in a fresh copy of the 2026-12-13 cross-season research export,
then invoke this script from that directory. Requires its Python environment
and Node.js. The optional --output path overrides the generated module location.
Only numerical training features and aggregate scores leave the replay directory.
The second snapshot carries forward the same evidence, not new results.
"""
import argparse
from datetime import datetime
import json
import math
import os
from pathlib import Path
import subprocess
import sys

if not __debug__:
    raise RuntimeError("Do not use -O, the archive integrity checks must be enabled")
os.environ["OPENBLAS_NUM_THREADS"] = "1"
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path("adjust").resolve()))
import core as src
import numpy as np

DAYS = ("2026-12-13", "2026-12-14")
TARGET = {"FT": "fullTotal", "FR": "fullMargin", "HT": "halfTotal", "HR": "halfMargin"}
KEYS = ("base", "line", "old", "poolA", "local")
DEFAULT = Path(__file__).resolve().parents[1] / "lib/nba/points-calibration-data.js"


def known(q, day):
    if q["date"] >= day or q["day"] >= day:
        return False
    if q["sc"] == "A":
        return q["mode"] == "opening"
    at = src.outcomes[q["id"]]["availableAt"]
    return bool(at and datetime.fromisoformat(at.replace("Z", "+00:00"))
                < datetime.fromisoformat(day + "T00:00:00+08:00"))


def vector(q):
    # Numerical features only. No identity, price, ticket, stake or timestamps.
    f = src.settle(q, q["pos"])[0] * q["sign"]
    return [q["center"] - q["axis"], q["axis"], q["y"] - q["axis"],
            q["offset"], int(np.sign(f))]


def log_scores(k, qs, variants, pooled):
    # The research mixture learns from the original unprojected score law.
    # The no-tie projection is only used at final full-margin repricing.
    keys = KEYS if pooled and k[0] == "F" else KEYS[:4]
    seen = set()
    logs = np.zeros(5)
    for q, v in zip(qs, variants, strict=True):
        if q["k"] != k or q["id"] in seen or not known(q, DAYS[0]):
            continue
        if v["local"] is None or v["old"] is None or v["poolA"] is None:
            continue
        seen.add(q["id"])
        for j, key in enumerate(keys):
            pred = v["local"] if key == "poolA" and not pooled else v[key]
            prices = src.eng.price(q, pred)
            probs = [p[3] if src.settle(q, s)[0] > 0 else 1-p[3] for s, p in prices.items()]
            logs[j] += np.mean(np.log(probs))
    z = np.exp(logs[:len(keys)] - max(logs[:len(keys)]))
    return logs.tolist(), (z / z.sum()).tolist() + [0.] * (5-len(keys)), len(seen)


def pair_sums(k, qs, variants, anchor, own, history):
    if k[0] == "H":
        return {"n": 0, "numerator": 0., "denominator": 0.}, 1.
    paired, seen = [], set()
    for q, v, a, b in zip(qs, variants, anchor, own, strict=True):
        if q["k"] != k or q["id"] in seen:
            continue
        seen.add(q["id"])
        if known(q, DAYS[0]) and v["local"] is not None and a is not None:
            paired.append([a, b, q["y"]])
    a, b, y = np.asarray(paired).T
    d = b - a
    num, den = float(d @ (y-a)), float(d @ d)
    weight = min(1., max(0., num / den)) if den else 0.
    assert len(paired) == history["paired"]
    assert math.isclose(weight, history["weight"]["points"], abs_tol=1e-12)
    return {"n": len(paired), "numerator": num, "denominator": den}, weight


def shape(k, phase):
    return TARGET[k] + ("_" + phase if k[1] == "T" else "")


def params(k, day, prior, dynamic):
    f = src.mod.params("N", day, k, prior)
    t = {a: f[a] for a in ("coef", "robust", "hit", "delta")}
    t["bias"] = {p: src.huberBias(shape(k, p), TARGET[k], f["delta"])
                 for p in ("early", "mature")}
    t["dynamic"] = dynamic
    return t


def predict(q, market):
    """Check exported numbers by independently evaluating the center formula."""
    line, base = q["axis"], q["center"]
    x = base - line
    edge = line if q["offset"] else q["b"] * q["sign"] - .5*np.sign(q["tail"]*q["sign"])
    phase = "early" if q["shape"].endswith("_early") else "mature"
    _, grid, errs = src.residual(q["shape"], q["target"])

    def lin(b):
        return b[0] + b[1]*x + b[2]*line

    local = line + lin(market["local"]["coef"])
    values = []
    for model in ("pooled", "local"):
        t = market[model]
        ridge = line + lin(t["coef"])
        v = [base, line, line + market["old"]*x, ridge, local]
        mix = .5 * (ridge + sum(a*b for a, b in zip(t["dynamic"], v, strict=True)))
        robust = line + lin(t["robust"]) - t["bias"][phase]
        hit = edge - np.interp(1-1/(1+math.exp(-lin(t["hit"]))), grid, errs)
        values.append(sorted((mix, robust, hit))[1])
    return values[0] + market["pointsWeight"] * (values[1] - values[0])


def generate():
    src.mod.method = "anchor"
    src.mod.reset("anchor")
    qs = src.pools["N"]
    variants = src.mod.variants("N")
    data = {x: src.get2(x)["N"] for x in ("anchor", "own", "points")}
    history, frozen = src.get2("history"), src.read("models")
    dates = [q for q in src.base["N"] if known(q, DAYS[0])]
    assert all(known(q, DAYS[0]) == known(q, DAYS[1]) for q in qs), "Rebuild the second snapshot separately"
    # Both Taipei cutoffs see exactly the same archived results.
    through = max(q["date"] for q in dates)
    available = max(src.outcomes[q["id"]]["availableAt"] for q in dates)
    training, snapshots = {}, {day: {"through": through, "availableThrough": available, "markets": {}}
                               for day in DAYS}
    for k in TARGET:
        prior = [q for q in src.base["A"] if q["k"] == k and known(q, DAYS[0])]
        current = [q for q in dates if q["k"] == k]
        assert len(prior) == (433 if k.startswith("F") else 0)
        assert len({q["id"] for q in prior + current}) == len(prior) + len(current)
        hist = history.get("A/" + k + "/" + DAYS[0])
        if hist:
            assert hist["now"] == len(current) and hist["past"] == len(prior)
        sums, weight = pair_sums(k, qs, variants, data["anchor"], data["own"], hist)
        lp, wp, m = log_scores(k, qs, variants, True)
        ll, wl, n = log_scores(k, qs, variants, False)
        assert m == n
        training[k] = {"prior": list(map(vector, prior)), "current": list(map(vector, current)),
                       "points": sums, "logs": {"pooled": lp, "local": ll}, "dynamicCount": n}
        for day in DAYS:
            local = src.fit("N", day, k, None)
            p = "A" if prior else None
            model = {"localCount": len(current), "priorCount": len(prior), "old": local["old"],
                     "pointsWeight": weight, "pooled": params(k, day, p, wp),
                     "local": params(k, day, None, wl)}
            snapshots[day]["markets"][k] = model
            if day == DAYS[0]:
                f = frozen[f"anchor/N/{k}/{day}/{p or 'only'}"]
                assert all(model["pooled"][x] == f[x] for x in ("coef", "robust", "hit", "delta"))
            if not prior:
                assert model["pooled"] == model["local"]
    assert snapshots[DAYS[0]] == snapshots[DAYS[1]]
    for k in TARGET:
        m = snapshots[DAYS[0]]["markets"][k]
        errors = [abs(predict(q, m) - c) for q, c in zip(qs, data["points"], strict=True)
                  if q["k"] == k and q["day"] == DAYS[0]]
        assert errors and max(errors) < 1e-9
        print(k, m["localCount"], m["priorCount"], training[k]["dynamicCount"],
              m["pointsWeight"], "verified", len(errors), "max error", max(errors))
    return {"season": 2027, "timeZone": "Asia/Taipei", "snapshots": snapshots, "training": training}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT)
    args = parser.parse_args()
    payload = json.dumps(generate(), allow_nan=False).encode()
    # Hash the same shortest round-trip number representation the JS runtime reads.
    script = """
const data=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
data.sha256=require('node:crypto').createHash('sha256').update(JSON.stringify(data)).digest('hex');
process.stdout.write(JSON.stringify(data));
"""
    js = subprocess.run(["node", "-e", script], input=payload, check=True, capture_output=True).stdout.decode()
    text = ("// Generated by scripts/nba-points-calibration-export.py from the frozen NBA replay.\n"
            "// Prior-season photos have no verified timestamp or period. Both cutoffs share the same evidence.\n"
            "export const pointsCalibrationData = " + js + ";\n")
    args.output.write_text(text, encoding="utf-8")
    print("SHA-256", json.loads(js)["sha256"])


if __name__ == "__main__":
    main()
