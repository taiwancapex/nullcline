"""批改作業：python grade.py 學生檔案.csv [更多檔案或資料夾 ...]
只需要 Python 3.9 以上，不用安裝套件。印出每題的公尺數、和基準的比值，以及總分（越低越好）。"""
import csv
import math
import sys
from pathlib import Path

HERE = Path(__file__).parent
csv.field_size_limit(10**7)


class BadPlan(Exception):
    pass


def metres(a, b):
    square = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2
    root = math.isqrt(square)
    return root + 1 if square - root * root > root else root


def numbers(text, what):
    parts = text.split()
    if not parts or not all(p.isascii() and p.isdigit() and len(p) <= 6 for p in parts):
        raise BadPlan(f"{what}必須是用空格隔開的廠址編號")
    return [int(p) for p in parts]


def measure(plan, sites, max_bases, max_stops):
    if plan.count("|") != 1:
        raise BadPlan("格式應為「基地|路線;路線;...」")
    left, right = plan.split("|")
    bases = numbers(left, "基地")
    if len(bases) > max_bases or len(set(bases)) != len(bases):
        raise BadPlan(f"最多 {max_bases} 個不重複的基地")
    if not all(1 <= b <= len(sites) for b in bases):
        raise BadPlan("基地編號不在這一題的廠址裡")
    home, seen, total = [sites[b - 1] for b in bases], set(), 0
    for text in right.split(";"):
        stops = numbers(text, "路線")
        if len(stops) > max_stops:
            raise BadPlan(f"有一條路線超過 {max_stops} 站")
        for s in stops:
            if not 1 <= s <= len(sites):
                raise BadPlan(f"沒有 {s} 號廠址")
            if s in seen:
                raise BadPlan(f"{s} 號廠址走了兩次")
            seen.add(s)
        way = [sites[s - 1] for s in stops]
        total += min(metres(h, way[0]) + metres(way[-1], h) for h in home)
        total += sum(metres(a, b) for a, b in zip(way, way[1:]))
    if len(seen) != len(sites):
        raise BadPlan(f"還有 {len(sites) - len(seen)} 個廠址沒走到")
    return total


def load(folder=HERE):
    sites = {}
    with open(folder / "sites.csv", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            sites.setdefault(r["id"], []).append((int(r["x"]), int(r["y"])))
    with open(folder / "instances.csv", encoding="utf-8-sig", newline="") as f:
        return [(r["id"], sites[r["id"]], int(r["max_bases"]), int(r["max_stops"]), int(r["baseline_metres"])) for r in csv.DictReader(f)]


def grade(path, instances):
    """[(題號, 公尺數或 None, 比值或錯誤訊息)], 總分或 None"""
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            rows = [((r.get("id") or "").strip(), (r.get("plan") or "").strip()) for r in csv.DictReader(f)]
    except (UnicodeDecodeError, csv.Error) as e:
        return [("-", None, f"檔案讀不出來，請存成 UTF-8 的 CSV（{type(e).__name__}）")], None
    plans, out = dict(rows), []
    for key, sites, bases, stops, baseline in instances:
        try:
            if key not in plans:
                raise BadPlan("缺這一題")
            if sum(k == key for k, _ in rows) > 1:
                raise BadPlan("這一題出現兩次")
            m = measure(plans[key], sites, bases, stops)
            out.append((key, m, m / baseline))
        except BadPlan as e:
            out.append((key, None, str(e)))
    ok = [r[2] for r in out if r[1] is not None]
    return out, 100 * math.fsum(ok) / len(ok) if len(ok) == len(out) else None


def main(args):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    files = [f for a in map(Path, args) for f in (sorted(a.glob("*.csv")) if a.is_dir() else [a])]
    if not files:
        print(__doc__)
        return 2
    instances, board = load(), []
    for f in files:
        rows, total = grade(f, instances)
        print(f"\n{f.name}")
        for key, m, note in rows:
            print(f"  第 {key} 題  " + (f"{m:>12,} 公尺  {100 * note:7.2f}" if m is not None else f"無效：{note}"))
        print(f"  總分 {total:.4f}" if total is not None else "  總分：無，請先修正無效的題目")
        board.append((total is None, total or 0, f.name))
    if len(files) > 1:
        print("\n排名")
        for i, (bad, total, name) in enumerate(sorted(board), 1):
            print(f"  {i:>3}. {name}  " + ("無效" if bad else f"{total:.4f}"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
