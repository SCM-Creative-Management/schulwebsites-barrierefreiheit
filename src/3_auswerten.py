"""Wertet den Lauf aus und fasst ihn zusammen.

Aufruf: python3 src/3_auswerten.py daten/schulen.csv ergebnisse/lauf.jsonl [ergebnisse/wiederholung.jsonl]

- Ein Fehler zählt, wenn er mit oder ohne Cookie-Fenster gefunden wurde.
- Gelingt die Messung in der Wiederholung, ersetzt sie den Ausfall aus dem ersten Lauf.
- Aussortiert werden Seiten, die nicht die Website der Schule zeigen (von Hand geprüft, siehe daten/aussortiert.csv).
Schreibt ergebnisse/zahlen.json und, ohne Namen einzelner Schulen, die offenen Daten in offene-daten/.
"""
import collections, csv, json, statistics, sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

WURZEL = Path(__file__).resolve().parent.parent
OFFEN = WURZEL / "offene-daten"
KLEINSTE_GRUPPE = 30  # darunter keine Prozentwerte
LISTE = WURZEL / "daten" / "aussortiert.csv"  # Spalten schulnummer, grund; von Hand gepflegt, darf fehlen
NICHT_WERTEN = {r["schulnummer"]: r["grund"] for r in csv.DictReader(open(LISTE, encoding="utf-8"))} if LISTE.exists() else {}
schulen = {s["schulnummer"]: s for s in csv.DictReader(open(sys.argv[1], encoding="utf-8"))}


def runde(a, b, stellen=1):
    """Prozentwert, kaufmännisch gerundet (Python rundet 81,25 sonst auf 81,2)"""
    return str((Decimal(100 * a) / b).quantize(Decimal(1).scaleb(-stellen), ROUND_HALF_UP))


def lies(datei):
    letzte = {}
    for zeile in open(datei, encoding="utf-8"):
        r = json.loads(zeile)
        letzte[r["website"]] = r
    return list(letzte.values())


def regeln(seite, nur_erste=False):
    if not seite or "verstoesse" not in seite:
        return None
    m = {}
    for v in seite["verstoesse"] + ([] if nur_erste else seite.get("ohne_ebene", {}).get("verstoesse", [])):
        m[v["regel"]] = max(m.get(v["regel"], 0), v["anzahl"])
    return m


websites = lies(sys.argv[2])
nachgeholt = 0
if len(sys.argv) > 3:
    for neu in lies(sys.argv[3]):
        if regeln(neu.get("start")) is None:
            continue
        alt = [r for r in websites if regeln(r.get("start")) is None and set(r["schulnummern"]) & set(neu["schulnummern"])]
        if alt:
            websites = [r for r in websites if r not in alt] + [neu]
            nachgeholt += 1

gut, raus, ausfall, wcag = [], [], [], {}
for r in websites:
    for s in ("start", "mobil", "unter"):
        for v in (r.get(s) or {}).get("verstoesse", []):
            wcag.setdefault(v["regel"], sorted(f"{t[4]}.{t[5]}.{t[6:]}" for t in v["wcag"]))
    if regeln(r.get("start")) is None:
        ausfall.append(r)
    elif any(n in NICHT_WERTEN for n in r["schulnummern"]):
        raus.append(r)
    else:
        seiten = [r.get(s) for s in ("start", "mobil", "unter")]
        r["_start"] = regeln(r["start"])
        r["_alle"] = set().union(*(regeln(s) or {} for s in seiten))
        r["_erste"] = set().union(*(regeln(s, True) or {} for s in seiten))
        gut.append(r)

N = len(gut)
zaehle = lambda f, liste=None: sum(bool(f(r)) for r in (gut if liste is None else liste))
hat = lambda regel: lambda r: regel in r["_alle"]
fehler = collections.Counter(x for r in gut for x in r["_alle"])
fehler = collections.Counter(dict(sorted(fehler.items(), key=lambda x: (-x[1], x[0]))))  # feste Reihenfolge bei Gleichstand
top3 = [k for k, _ in fehler.most_common(3)]
arten = collections.Counter(len(r["_alle"]) for r in gut)


def gruppe(feld):
    g = collections.defaultdict(list)
    for r in gut:
        for n in r["schulnummern"]:
            g[schulen[n][feld]].append(r)
    return {k: dict(schulen=len(v), mindestens_ein_fehler=zaehle(lambda r: r["_alle"], v), **{x: zaehle(hat(x), v) for x in top3})
            for k, v in sorted(g.items())}


zahlen = dict(
    schulen_liste=len(schulen), schulen_mit_adresse=sum(s["status"] == "ok" for s in schulen.values()),
    websites=len(websites), nachgeholt=nachgeholt, ausfall=len(ausfall), aussortiert=len(raus),
    aussortiert_gruende=collections.Counter(next(NICHT_WERTEN[n] for n in r["schulnummern"] if n in NICHT_WERTEN) for r in raus),
    gewertet=N, schulen_gewertet=sum(len(r["schulnummern"]) for r in gut),
    unterseite=zaehle(lambda r: regeln(r.get("unter")) is not None),
    mindestens_ein_fehler=zaehle(lambda r: r["_alle"]), start_fehler=zaehle(lambda r: r["_start"]),
    median_arten=statistics.median(len(r["_alle"]) for r in gut), arten={str(k): arten[k] for k in sorted(arten)},
    top3=top3, nur_top3=zaehle(lambda r: r["_alle"] and r["_alle"] <= set(top3)),
    fehler=dict(fehler.most_common()), wcag=wcag,
    erste_messung={k: zaehle(lambda r: k in r["_erste"]) for k in top3} | {"mindestens_ein_fehler": zaehle(lambda r: r["_erste"])},
    cookie_ebene=zaehle(lambda r: r["start"].get("ebenen", 0)),
    link_barrierefreiheit=zaehle(lambda r: r["start"].get("link_barrierefreiheit")),
    ohne_https=zaehle(lambda r: r["start"]["ziel"].startswith("http://")),
    gruppen={f: gruppe(f) for f in ("bezirk", "schulart", "traeger")},
    kleinste_gruppe=KLEINSTE_GRUPPE,
)
(WURZEL / "ergebnisse").mkdir(exist_ok=True)
(WURZEL / "ergebnisse" / "zahlen.json").write_text(json.dumps(zahlen, ensure_ascii=False, indent=1), encoding="utf-8")

# Offene Daten: nur zusammengefasst, ohne einzelne Schulen
OFFEN.mkdir(parents=True, exist_ok=True)
namen = json.load(open(WURZEL / "node_modules" / "axe-core" / "locales" / "de.json", encoding="utf-8"))["rules"]
anteil = runde
with open(OFFEN / "fehler.csv", "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    w.writerow(["regel", "beschreibung", "wcag", "websites_mit_fehler", "websites_gewertet", "anteil_prozent"])
    for k, v in fehler.most_common():
        w.writerow([k, namen.get(k, {}).get("help", ""), " ".join(wcag.get(k, [])), v, N, anteil(v, N)])
with open(OFFEN / "gruppen.csv", "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    w.writerow(["merkmal", "gruppe", "schulen_gewertet"] + [f"{x}_{y}" for x in ["mindestens_ein_fehler", *top3] for y in ("schulen", "prozent")])
    for feld, g in zahlen["gruppen"].items():
        for k, v in g.items():
            gross = v["schulen"] >= KLEINSTE_GRUPPE
            w.writerow([feld, k, v["schulen"]] + [z for x in ["mindestens_ein_fehler", *top3] for z in ((v[x], anteil(v[x], v["schulen"])) if gross else ("", ""))])

p = lambda a: f"{a} von {N} ({runde(a, N)} %)"
print("Websites", len(websites), "| nachgeholt", nachgeholt, "| Ausfall", len(ausfall), "| aussortiert", len(raus), "| gewertet", N, "| Schulen", zahlen["schulen_gewertet"])
for k in ("mindestens_ein_fehler", "start_fehler", "nur_top3", "link_barrierefreiheit", "ohne_https", "cookie_ebene", "unterseite"):
    print(f"{k:24}", p(zahlen[k]))
print("nur erste Messung (mit Cookie-Fenster)", {k: p(v) for k, v in zahlen["erste_messung"].items()})
print("Fehlerarten je Website", dict(sorted(arten.items())), "Median", zahlen["median_arten"])
for k, v in fehler.most_common():
    print(f"  {k:30} {p(v):24} {' '.join(wcag.get(k, [])):14} {namen.get(k, {}).get('help', '-')}")
for feld, g in zahlen["gruppen"].items():
    print(feld)
    for k, v in g.items():
        print(f"  {k:30} n={v['schulen']:4}", {x: runde(v[x], v["schulen"]) for x in ["mindestens_ein_fehler", *top3]})
