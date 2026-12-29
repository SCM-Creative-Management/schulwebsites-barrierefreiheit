"""Liest die offene Liste „Schulen in Berlin“ und schreibt daten/schulen.csv.

Telefon, Fax und E-Mail der Schulen werden nicht übernommen.
Aufruf: python3 src/1_schulen_vorbereiten.py <berliner-schulen.csv>
Quelle: Senatsverwaltung für Bildung, Jugend und Familie, CC BY,
https://www.berlin.de/sen/bildung/service/daten/berliner-schulen--2026.csv
"""
import csv
import io
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

ZIEL = Path(__file__).resolve().parent.parent / "daten" / "schulen.csv"
FELDER = ["schulnummer", "schulname", "schulart", "traeger", "bezirk", "website", "status"]


def bereinige(url: str) -> tuple[str, str]:
    """Gibt (Adresse, Status) zurück. Status: ok, leer, ungueltig."""
    u = re.sub(r"\s+", "", url or "")
    if not u:
        return "", "leer"
    if not re.match(r"(?i)https?://", u):
        u = "https://" + u.lstrip("/")
    s = urlsplit(u)
    host = (s.hostname or "").lower()
    if not re.fullmatch(r"([a-z0-9äöüß-]+\.)+[a-z]{2,}", host):
        return u, "ungueltig"
    pfad = s.path or "/"
    return f"{s.scheme.lower()}://{host}{pfad}" + (f"?{s.query}" if s.query else ""), "ok"


def main() -> None:
    roh = Path(sys.argv[1]).read_bytes()
    try:
        text = roh.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = roh.decode("cp1252")
    trenner = ";" if text.split("\n")[0].count(";") > text.split("\n")[0].count(",") else ","
    zeilen = []
    for r in csv.DictReader(io.StringIO(text), delimiter=trenner):
        url, status = bereinige(r["Website"])
        zeilen.append(dict(schulnummer=r["Schulnummer"].strip(), schulname=r["Schulname"].strip(), schulart=r["Schulart"].strip(),
                           traeger=r["Traeger"].strip(), bezirk=r["Bezirk"].strip(), website=url, status=status))
    # Mehrere Schulen können sich eine Website teilen: sie wird nur einmal geprüft
    mehrfach = Counter(z["website"].rstrip("/") for z in zeilen if z["status"] == "ok")
    with ZIEL.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, FELDER)
        w.writeheader()
        w.writerows(zeilen)
    print(len(zeilen), "Schulen,", dict(Counter(z["status"] for z in zeilen)))
    print("eigene Adressen:", len(mehrfach), "| mehrfach genutzt:", {u: n for u, n in mehrfach.items() if n > 1})
    hosts = Counter(re.sub(r"^www\.", "", urlsplit(z["website"]).hostname or "") for z in zeilen if z["status"] == "ok")
    print("häufigste Hosts:", hosts.most_common(12))
    print("http statt https:", sum(z["website"].startswith("http://") for z in zeilen), "| ungültig:", [z["website"] for z in zeilen if z["status"] == "ungueltig"])


main()
