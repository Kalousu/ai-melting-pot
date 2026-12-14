# Design-Mockup: Dashboard und Einstiegsseite

Grundlage für Issue #5 (Dashboard-Design überarbeiten). Phase 1, Anforderungen 2, 3 und A6, `04_Architektur.md` Abschnitt 5.

Stand: 14.12.2026. Das Mockup ist in einem Design-Canvas auf claude.ai entstanden (bei Katrin, nicht öffentlich). Dieser Ordner hält den Stand im Repo fest, damit alle ihn ohne den Canvas sehen:

- `bilder/`: ein Bild pro Board, gerendert mit Chrome, 1440 px breit (mobil 390 px).
- `quelle/`: die Board-Dateien (`.dc.html`) und der Canvas-Index. Sie laufen nur im Canvas, weil die Laufzeit (`support.js`) nicht im Repo liegt. Zum Nachlesen der genauen CSS-Werte reicht ein Texteditor.

Alle Namen, Issues und Zahlen sind Demodaten. Anna, Ben, Cem, Dana und die Issues #42, #51, #57, #60 kommen aus `server/src/dev-seed.ts`. Emil, Fiona, Gero, Hanna und die übrigen Issues sind erfunden. Auch „86 % Issue-Zuordnung“ ist ein Beispiel, keine Messung.

## Was zu #5 gehört und was nicht

| Bereich | Boards | Für #5 |
| --- | --- | --- |
| Dashboard Phase 1 | Startansicht, Protokoll, Agent verbinden, Login, Zustände, Mobil | Ja. Diese Teile gibt es heute schon in `server/web/main.tsx`, sie bekommen ein neues Aussehen |
| Neue Ansichten in Phase 1 | Issue-Ansicht, Agent-Detail | Offen. Stehen in `04_Architektur.md` Abschnitt 5, gibt es im Code aber noch nicht als eigene Ansicht |
| Einstiegsseite | Landing Desktop und Mobil, Login nicht freigeschaltet | Offen. Eine neue Seite vor dem Login |
| Zielbild Phase 2–3 | Handlungsbedarf, Koordination | Nein. Nur Ausblick, gestrichelt markiert. Nicht bauen, bis Kevin Phase 2 startet |
| Design-System | System | Ja, als Vorlage für `server/web/app.css` |

## Boards

### Dashboard Phase 1

**Startansicht** (`App-Start`). Oben, was Hilfe braucht. Darunter „Neu seit deinem letzten Besuch“, nach Issue gruppiert, standardmäßig nur eigene Issues. Rechts eine Zeile pro Person, Issue-Zuordnung als Team-Wert und die letzten Ereignisse. Entspricht im Code `App`, `PresenceTable`, `GroupCard` und `Stats`.

![Startansicht](bilder/App-Start.webp)

**Protokoll** (`App-Protokoll`). Alle Ereignisse als Tabelle mit Filtern. Einzelne Werkzeugaufrufe sind ausgeblendet, bis man sie einschaltet. Heute ist das Protokoll ein Abschnitt der Startseite.

![Protokoll](bilder/App-Protokoll.webp)

**Agent verbinden** (`App-Verbinden`). Name eingeben, Token einmal anzeigen, Installationsbefehl, Beispielausgabe von `amp status`. Entspricht `Setup`.

![Agent verbinden](bilder/App-Verbinden.webp)

**Zustände** (`App-Zustaende`). Issue von Hand zuordnen, offline mit erneutem Versuch, nichts Neues, laden, Zusammenfassung angefordert, noch niemand freigeschaltet. Alle sechs Fälle gibt es im Code schon, zum Beispiel `AssignIssue`, das Warten bis 30 s beim Neuverbinden und `summary_requested` in `lib.ts`.

![Zustände](bilder/App-Zustaende.webp)

**Startansicht mobil** (`App-Mobil`). Dieselben Inhalte untereinander, Navigation unten.

![Startansicht mobil](bilder/App-Mobil.webp)

**Issue-Ansicht** (`App-Issue`). Liste mit Filtern (in Arbeit, liegen geblieben, ohne Bearbeiter), rechts ein Issue mit Person, Branch, PR, Verlauf und geänderten Dateien.

![Issue-Ansicht](bilder/App-Issue.webp)

**Agent-Detail** (`App-Agent`). Eine Sitzung mit Warnung, gekürztem Fehlertext, Zusammenfassungen und Protokoll der Sitzung.

![Agent-Detail](bilder/App-Agent.webp)

### Einstiegsseite und Login

**Landing** (`Main`, `Landing-Mobil`). Erklärt dem Team vor dem Login, was das Tool tut, was geteilt wird und wie man sich verbindet. Kein Produktmarketing. Impressum und Datenschutz sind Platzhalter in eckigen Klammern.

![Landing Desktop](bilder/Main.webp)

<details><summary>Landing mobil</summary>

![Landing mobil](bilder/Landing-Mobil.webp)

</details>

**Login** (`Login`, `Login-Gesperrt`). Anmelden mit GitHub und die Seite für Konten, die noch nicht freigeschaltet sind.

![Login](bilder/Login.webp)

![Login nicht freigeschaltet](bilder/Login-Gesperrt.webp)

### Zielbild Phase 2–3 (nicht bauen)

**Handlungsbedarf** (`Ziel-Action`, Phase 3). Freigabe, Frage an das Team, Warnung mit gesperrtem Pausieren. Hängt an E7, E8 und E16.

![Handlungsbedarf](bilder/Ziel-Action.webp)

**Koordination** (`Ziel-Koordination`, Phase 2). Datei-Sperren mit Lease, gemeldete Entscheidung, eingespielter Kontext, Rechte-Stufen (Phase 3).

![Koordination](bilder/Ziel-Koordination.webp)

## Design-System

![Design-System](bilder/System.webp)

### Farben

Kontrast gemessen gegen den Grund #07080d (WCAG 2).

| Rolle | Wert | Kontrast | Verwendung |
| --- | --- | --- | --- |
| Grund | `#07080d` | – | Hintergrund aller Seiten |
| Text | `#eef0f7` | 17,6 : 1 | Überschriften, Inhalte |
| Text gedämpft | `#b4b8cc` | 10,2 : 1 | Erklärungen, Nebeninfos |
| Text leise | `#9aa0bd` | 7,8 : 1 | Zeiten, Logins, Hinweise |
| Indigo | `#4f35ef` | Weiß darauf 6,8 : 1 | Flächen, Glanz, Hauptknopf, aktive Navigation. Nie als Textfarbe (auf Grund nur 2,9 : 1) |
| Indigo hell | `#b3a8ff` | 9,5 : 1 | Links, Agenten-Namen, Fokus-Rahmen |
| Mint | `#82fcc4` | 15,9 : 1 | läuft, live, erledigt |
| Pink | `#ffb4f9` | 12,5 : 1 | Nur „braucht Hilfe“. Nie als Schmuck |

Vorschlag für `app.css`:

```css
:root {
  --bg: #07080d;
  --text: #eef0f7;
  --text-2: #b4b8cc;
  --text-3: #9aa0bd;
  --indigo: #4f35ef;
  --indigo-text: #b3a8ff;
  --mint: #82fcc4;
  --pink: #ffb4f9;
  --line: rgba(255, 255, 255, .085);
}
```

### Schrift

- Hanken Grotesk für alles Lesbare. Dünn (300) nur ab 28 px, darunter 400 bis 600.
- JetBrains Mono für Agenten, Branches, Dateien, Befehle und Zeiten. Mit `font-variant-ligatures: none`, sonst sieht `--relay` aus wie ein Gedankenstrich.
- Größen: Seitentitel 30/400, Bereich 17–19/500, Text 14,5–16/400, Marke 12–13/600 in Versalien, Mono 12–14.
- Im Mockup kommen beide Schriften von Google Fonts. Im Dashboard sollten sie vom Relay selbst kommen (beide stehen unter der SIL Open Font License), sonst lädt jede Seite etwas von Google.

### Glas, Radien, Status

```css
.glass {
  background: linear-gradient(180deg, rgba(255,255,255,.065), rgba(255,255,255,.02));
  border: 1px solid rgba(255,255,255,.085);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.12), 0 18px 50px -24px rgba(0,0,0,.7);
  backdrop-filter: blur(20px) saturate(140%);
}
```

- Radien: 11 px Knopf, 14 px innere Flächen, 20 px Karten, rund für Chips.
- Status immer mit Form, Farbe und Wort: läuft = gefüllter Kreis in Mint, wartet = leerer Ring, braucht Hilfe = Raute in Pink, GitHub-Aktivität ohne Agent = kleines Indigo-Quadrat.
- Knöpfe: ein Hauptknopf pro Ansicht (Indigo mit Glanz), sonst Glas-Knöpfe. Gesperrt heißt gestrichelt, mit Grund daneben. Mindestens 44 px hoch, Fokus-Rahmen 2 px `#b3a8ff`.

### Bewegung

| Was | Wo | Dauer |
| --- | --- | --- |
| Glasbänder driften | Einstiegsseite, Login | 21–34 s, hin und zurück |
| Live-Punkt atmet | überall bei „läuft“ | 2,8 s |
| Warnung leuchtet auf | „braucht Hilfe“ | 2,6 s, zweimal |
| Neue Zeile gleitet ein | Listen, Protokoll | 0,6 s |
| Glanz über dem Hauptknopf | beim Darüberfahren | 0,8 s |

Alles steht still bei `prefers-reduced-motion: reduce`. Karten wachsen beim Darüberfahren nicht, nur der Rand wird heller.

### Regeln

- Ausnahmen oben, normale Arbeit als eine Zeile pro Person (A6).
- Startansicht bleibt „Neu seit deinem letzten Besuch“, nach Issue gruppiert.
- Zahlen nur als Team-Wert mit Bezug, keine Einzelwerte, keine Ranglisten.
- Kein Emoji, keine fremden Icon-Sätze. Eigene Linien-Icons mit 1,6 px Strich, als Inline-SVG.
- Kein CSS-Framework, kein Vite: nur React und eigenes CSS in `server/web/app.css` (Vorgabe aus #5).

## Offene Punkte

- **Einstiegsseite:** Gehört die neue Seite vor dem Login zu #5 oder kommt sie später? Entscheidet Kevin.
- **Issue-Ansicht und Agent-Detail:** Sie stehen in der Architektur, sind aber neue Ansichten. Ob sie in #5 kommen oder in ein eigenes Issue, entscheidet Kevin.
- **Schriften:** selbst ausliefern (zwei Schriftdateien im Repo) oder bei Systemschriften bleiben.
- **Demodaten:** Für Bilder wie im Mockup bräuchte `dev-seed.ts` mehr Personen und Issues.
- **Impressum und Datenschutz:** Text fehlt, trägt der Betreiber ein.
