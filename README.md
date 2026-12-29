# Barrierefreiheit der Websites Berliner Schulen

Programm zur Studie „Wie barrierefrei sind die Websites der Berliner Schulen?“ von SCM Creative Management, Dezember 2026.
Es liest die offene Liste „Schulen in Berlin“, ruft die Websites auf und prüft sie mit [axe-core](https://github.com/dequelabs/axe-core) auf Barrieren, die sich automatisch erkennen lassen (WCAG 2.1, Stufen A und AA).

Studie und offene Daten: https://scm-creative.net/studien/barrierefreiheit-berliner-schulen-2026-12.html

## Voraussetzungen
Node.js ab Version 22.12, Python ab 3.10, Google Chrome.

## Ablauf
1. Liste herunterladen: https://www.berlin.de/sen/bildung/service/daten/berliner-schulen--2026.csv
   (Senatsverwaltung für Bildung, Jugend und Familie, CC BY)
2. Einrichten und prüfen:

```bash
npm ci
mkdir -p daten ergebnisse
python3 src/1_schulen_vorbereiten.py berliner-schulen--2026.csv
KONTAKT=https://ihre-website.de/ node src/2_pruefen.mjs daten/schulen.csv ergebnisse/lauf.jsonl --parallel 3
python3 src/3_auswerten.py daten/schulen.csv ergebnisse/lauf.jsonl
```

Liegt Chrome nicht unter `/usr/bin/google-chrome`, den Pfad mit `CHROME=…` angeben.
Ein abgebrochener Lauf macht beim nächsten Start dort weiter, wo er aufgehört hat.

## Rücksicht auf die Websites
- `KONTAKT` ist Pflicht. Die Adresse steht in jedem Aufruf, damit man Sie erreichen kann.
- Das Programm beachtet die robots.txt, macht Pausen und ruft nie zwei Seiten gleichzeitig auf demselben Host auf.
- Es klickt nichts an, füllt nichts aus und umgeht keine Sperren.
- Gespeichert wird, welche Regel wie oft anschlug, dazu technische Angaben wie Seitentitel und Textlänge.

## Was gemessen wird
- je Website die Startseite am Computer, die Startseite am Handy und eine Unterseite aus dem Menü
- liegt ein Cookie-Fenster über der Seite, zusätzlich eine Messung ohne dieses Fenster
- Seiten, die nicht die Website der Schule zeigen, lassen sich in `daten/aussortiert.csv` eintragen (Spalten `schulnummer,grund`)

Kein Befund heißt nicht barrierefrei: Ein Programm erkennt nur einen Teil der Barrieren.
Ergebnisse einzelner Schulen veröffentlichen wir nicht, deshalb fehlen sie hier.

## Lizenz und Hinweise
Programm: MIT. Verwendete Bibliotheken: axe-core (MPL 2.0), puppeteer-core (Apache 2.0), robots-parser (MIT).
Das Programm ist mit Claude von Anthropic entstanden.
