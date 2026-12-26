# Ein Projekt im Dashboard richtig zeigen

Diese Anleitung gilt für Menschen und für jedes KI-Werkzeug. Du kannst sie als Ganzes in einen Chat geben.

Das Projekte-Dashboard ist eine selbst gehostete Seite im Tailnet. Sie zeigt jedes Projekt mit Bild, Stand, Knopf, Neuigkeiten und Ideen. Alles, was ein Projekt über sich sagt, steht in der Datei `dashboard.json` zuoberst in seinem GitHub-Repo. Das Dashboard liest sie von selbst, mit Token alle fünf Minuten, ohne Token stündlich. Es braucht dafür weder MCP noch Zugang zum Tailnet.

## Ein Projekt einrichten

1. Das Projekt verstehen: README, Oberfläche, Adresse, Releases, `docker-compose.yml` oder `compose.yaml`. Nichts erfinden. Was sich nicht herausfinden lässt, weglassen.
2. Bilder nach `docs/dashboard/` legen, siehe «Bilder».
3. `dashboard.json` zuoberst im Repo anlegen, siehe «Die Datei».
4. Den Abschnitt «Damit es aktuell bleibt» in die Anweisungsdatei des Repos übernehmen.
5. Die Prüfung unten ausführen, bis sie «Alles gut» meldet.
6. Auf dem üblichen Weg des Repos committen. Das Dashboard liest den **Standard-Branch**: Vor dem Merge erscheint nichts.
7. Sagen, was im Dashboard selbst einzutragen ist, siehe «Einmal im Dashboard eintragen». Das geht nicht über die Datei.

## Die Datei

```json
{
  "status": "live",
  "version": "1.8",
  "summary": "Trainingsplaner mit KI-Coach für Kraft, Ausdauer und Dehnen.",
  "description": "Ein Plan für alles, was du trainierst. Der Coach passt ihn an deinen Fortschritt an.",
  "people": "Mia",
  "color": "#6f1fa8",
  "cover": "docs/dashboard/titelbild.jpg",
  "screenshots": [
    { "file": "docs/dashboard/start.png", "title": "Heutige Einheit" }
  ],
  "news": [
    { "date": "2026-12-25", "title": "Fertige Trainingspläne zur Auswahl", "body": "21 Pläne lassen sich direkt starten, auch ohne Coach." }
  ]
}
```

Alle Felder sind freiwillig. Was fehlt, bleibt im Dashboard, wie es ist.

| Feld | Regel |
|---|---|
| `status` | `idea` (nur geplant), `building` (im Bau), `live` (läuft und lässt sich benutzen), `paused` (ruht). Bestimmt die Reihe auf der Startseite. |
| `version` | höchstens 40 Zeichen, ohne «v» davor |
| `summary` | ein Satz: was es ist und für wen. Erlaubt sind 200 Zeichen, auf den Kacheln haben etwa 80 Platz. |
| `description` | zwei bis vier kurze Absätze, getrennt durch `\n\n`, reiner Text ohne Markdown, höchstens 10 000 Zeichen |
| `people` | wer daran arbeitet, mit Komma getrennt, höchstens 200 Zeichen, keine E-Mail-Adressen |
| `color` | genau sechs Stellen, `#6f1fa8`. Die Hauptfarbe der App. Färbt den Hauptknopf, die Schriftfarbe darauf wählt das Dashboard. |
| `cover` | Pfad im Repo zum Titelbild, kein Link |
| `screenshots` | bis zu 12, je `file` (Pfad im Repo) und `title` (was man sieht) |
| `news` | die neuste zuoberst, je `date` (`2026-12-25`), `title` (höchstens 100 Zeichen) und `body` |

Ein Fehler in den Texten, und die ganze Datei wird nicht übernommen. Fehlt nur ein Bild, wird der Rest übernommen. Beides steht im Dashboard unter «Neues».

Texte auf Deutsch, mit ss statt ß. Alle im Tailnet sehen Texte und Bilder, auch bei einem privaten Repo: keine Schlüssel, Passwörter, internen Adressen oder privaten Daten.

## Neuigkeiten

Die neuste Neuigkeit aller Projekte ist das grosse Bild auf der Startseite. Darum:

- Schreiben, was die Leute bemerken, nicht, was am Code geändert wurde. «Pläne funktionieren jetzt ohne Internet», nicht «Service Worker eingebaut».
- Der Titel sagt es allein, möglichst unter 40 Zeichen. `body` ist ein Satz mehr dazu.
- Nur für Sichtbares. Aufräumen, Tests und kleine Korrekturen sind keine Neuigkeit.
- Datum und Titel eines bestehenden Eintrags nie ändern, sonst erscheint er ein zweites Mal. Ein geänderter `body` wird nicht übernommen. Alte Einträge dürfen aus der Datei verschwinden, im Dashboard bleiben sie. Gelesen werden die ersten 50.

## Bilder

- **Titelbild:** 1600 × 1000 Pixel (16:10), JPEG oder WebP, unter 300 KB. Das Dashboard verkleinert nichts, und das Bild lädt auf dem Handy.
- Das Motiv gehört in die Mitte mit viel Rand: Je nach Stelle wird auf 16:9 und auf dem Handy auf ein Quadrat zugeschnitten.
- Keine Schrift im Bild, der Name steht darunter. Am besten das App-Symbol oder ein klares Motiv auf der Projektfarbe, sonst ein guter Ausschnitt der App. Es muss auf hellem und auf dunklem Grund stehen können, also ohne durchsichtigen Hintergrund.
- **Screenshots:** zwei bis fünf, die wichtigsten Ansichten, ohne Browserrahmen, alle in derselben Grösse und im selben Erscheinungsbild. Handy etwa 390 × 844 in doppelter Auflösung, Rechner etwa 1440 × 900. Mit Beispieldaten aufnehmen, nie mit echten Fotos, Namen oder Nachrichten.
- Erlaubt sind JPEG, PNG und WebP bis 15 MB, kein SVG. Echte Bilder der App verwenden, nichts zeigen, was es nicht gibt. Bilder müssen normal im Repo liegen, nicht in Git LFS.
- Ohne `cover` zeichnet das Dashboard ein ruhiges Muster in der Projektfarbe. Das ist besser als ein schlechtes Bild.

Webseiten lassen sich mit Playwright aufnehmen, Android-Apps im Emulator mit `adb exec-out screencap -p > start.png`. Geht beides nicht, die Person um Bilder bitten und die Felder so lange weglassen.

## Einmal im Dashboard eintragen

Das kann nur eine Person mit Bearbeitungsrecht, auf der Seite unter «Neu», «Projekt»:

- **Name** und **GitHub-Repo** (`name/repo`).
- **Adresse**, falls es im Tailnet läuft. Daraus werden «Öffnen» und die Anzeige «Online». Steht es trotz laufender App auf «Offline», unter «Mehr Einstellungen» eine Adresse zum Prüfen eintragen, die das NAS selbst erreicht.
- **Compose-Stack**, falls es auf dem NAS in Docker läuft: der Projektname von Compose, etwa `sport-app`. Es ist `name:` in der Compose-Datei, sonst meist der Ordnername.
- **APK:** nichts eintragen, wenn sie an einem GitHub-Release hängt. Das Dashboard nimmt sie aus dem neusten Release mit einer `.apk`-Datei, auch bei privaten Repos. Sonst Link eintragen oder Datei hochladen.
- **Privates Repo:** Das GitHub-Token des Dashboards muss es lesen dürfen. Auf GitHub beim Fine-grained Token unter «Repository access» das Repo ergänzen, mit «Contents: Read-only».

## Prüfung

Im Ordner des Repos ausführen, braucht nur Python 3:

```sh
python3 - <<'PY'
import datetime, json, os, re
bad, tip = [], []
d = json.load(open('dashboard.json', encoding='utf-8'))
if d.get('status', 'live') not in ('idea', 'building', 'live', 'paused'): bad.append('status ist ungültig')
for k, n in dict(version=40, summary=200, description=10000, people=200, color=7).items():
    v = d.get(k)
    if v is not None and (not isinstance(v, str) or len(v.strip()) > n): bad.append(f'{k}: Text mit höchstens {n} Zeichen erwartet')
if d.get('color') and not re.fullmatch(r'#[0-9a-fA-F]{6}', str(d['color'])): bad.append('color braucht die Form #6f1fa8')
seen, last = set(), None
for n in d.get('news', []):
    title, date = n.get('title'), n.get('date')
    try: day = datetime.date.fromisoformat(date)
    except (TypeError, ValueError): bad.append(f'news: Datum fehlt oder ist falsch: {title}'); continue
    if not isinstance(title, str) or not 0 < len(title.strip()) <= 100: bad.append(f'news: Titel mit 1 bis 100 Zeichen erwartet: {title}')
    if not isinstance(n.get('body', ''), str) or len(n.get('body', '')) > 5000: bad.append(f'news: body ist ungültig: {title}')
    if (date, title) in seen: bad.append(f'news: doppelt: {title}')
    if last and day > last: bad.append('news: die neuste gehört zuoberst')
    if day > datetime.date.today(): tip.append(f'news: Datum liegt in der Zukunft: {title}')
    seen.add((date, title)); last = day
shots = d.get('screenshots', [])
if len(shots) > 12: bad.append('mehr als 12 Screenshots')
for what, p in [('cover', d.get('cover'))] + [('screenshots', s if isinstance(s, str) else s.get('file')) for s in shots]:
    if what == 'cover' and not p: continue
    if not isinstance(p, str) or any(x in ('', '.', '..') for x in p.split('/')) or not os.path.isfile(p): bad.append(f'{what}: {p} fehlt oder ist kein Pfad im Repo'); continue
    h, size = open(p, 'rb').read(12), os.path.getsize(p)
    if not (h[:3] == b'\xff\xd8\xff' or h[:4] == b'\x89PNG' or (h[:4] == b'RIFF' and h[8:] == b'WEBP')): bad.append(f'{what}: {p} ist kein JPEG, PNG oder WebP')
    if size > 15 * 2**20: bad.append(f'{what}: {p} ist grösser als 15 MB')
    elif size > (300 if what == 'cover' else 600) * 1024: tip.append(f'{what}: {p} ist mit {size // 1024} KB schwer, besser kleiner')
print('\n'.join(['FEHLER ' + b for b in bad] + ['Hinweis ' + t for t in tip]) or 'Alles gut')
PY
```

Danach das Titelbild und die Screenshots selbst ansehen, auch das Titelbild als Quadrat zugeschnitten. Spätestens fünf Minuten nach dem Merge steht das Projekt richtig im Dashboard. Sonst dort unter «Neues» nachsehen: Ein Fehler in der Datei steht da mit Grund. Zeigt die Projektseite «GitHub (nicht lesbar)», fehlt dem Token das Repo.

## Damit es aktuell bleibt

Dieser Abschnitt gehört in die Anweisungsdatei des Repos, damit jedes KI-Werkzeug daran denkt:

```md
## Projekte-Dashboard

`dashboard.json` zuoberst im Repo beschreibt dieses Projekt im Projekte-Dashboard. Im selben Commit oder Pull Request nachführen:

- Ist eine Änderung für die Leute sichtbar, die das Projekt benutzen: unter `news` zuoberst einen Eintrag mit `date` (JJJJ-MM-TT), kurzem `title` und einem Satz als `body` ergänzen. Schreiben, was sie bemerken, nicht, was am Code geändert wurde.
- `version` und `status` (`idea`, `building`, `live`, `paused`) stimmen, `summary` und `description` auch.
- Datum und Titel bestehender Einträge nie ändern, sonst erscheinen sie doppelt.
- Hat sich das Aussehen sichtbar geändert: Bilder unter `cover` und `screenshots` neu aufnehmen, unter denselben Pfaden. Titelbild 1600 × 1000, unter 300 KB, ohne Schrift.
- Texte auf Deutsch, mit ss. Alle im Tailnet sehen sie: keine Schlüssel, internen Adressen oder privaten Daten. Beispieldaten in Bildern.
- Aufräumen, Tests und kleine Korrekturen brauchen keinen Eintrag.
```

## Mit anderen KI-Werkzeugen

`dashboard.json` ist eine gewöhnliche Datei. Jedes Werkzeug, das Dateien im Repo ändern kann, hält das Projekt damit aktuell. Es muss nur die Anweisung oben lesen.

Den Abschnitt **einmal** in `AGENTS.md` zuoberst im Repo schreiben. Die anderen Dateien verweisen darauf, damit nichts doppelt gepflegt wird:

| Werkzeug | Was es braucht |
|---|---|
| Codex, Cursor, Copilot Coding Agent, Windsurf, Jules, Cline, opencode | nichts, sie lesen `AGENTS.md` |
| Claude Code | in `CLAUDE.md` eine Zeile `@AGENTS.md`. Neuere Versionen lesen `AGENTS.md` auch selbst, aber nur ohne `CLAUDE.md`. |
| Gemini CLI | in `.gemini/settings.json`: `{ "context": { "fileName": ["AGENTS.md", "GEMINI.md"] } }` |
| Copilot im Chat von VS Code | `AGENTS.md` in den Einstellungen einschalten, oder den Abschnitt in `.github/copilot-instructions.md` |
| Aider | in `.aider.conf.yml`: `read: AGENTS.md` |
| ChatGPT, Gemini und andere im Browser, ohne Zugang zum Repo | diese Anleitung und die aktuelle `dashboard.json` in den Chat geben, die fertige Datei zurück ins Repo legen und die Prüfung ausführen |

Bestehende Dateien ergänzen, nicht ersetzen. Eine Einstellungsdatei nur für Werkzeuge anlegen, die im Projekt benutzt werden. Stand Dezember 2026, die Werkzeuge ändern sich. Liest eines die Datei nicht, in seiner Dokumentation nach «AGENTS.md» suchen.

**Neue Projekte mit einem anderen Werkzeug einrichten:** ihm diese ganze Anleitung geben und schreiben: «Richte dieses Repo nach der Anleitung für das Projekte-Dashboard ein.»

**Direkt ins Dashboard schreiben, ohne Repo:** geht nur auf einem Gerät im Tailnet. Im Dashboard oben rechts auf den Anfangsbuchstaben tippen und «App verbinden» wählen. Der Schlüssel kommt in eine Umgebungsvariable, nie in ein Repo. Damit gehen Neuigkeiten, Texte, Stand und Ideen, aber keine Bilder, keine Adressen und kein Löschen.

- MCP über HTTP: `https://ADRESSE:8443/mcp` mit dem Kopf `Authorization: Bearer pd_…`. Codex in `~/.codex/config.toml`:

  ```toml
  [mcp_servers.projekte]
  url = "https://ADRESSE:8443/mcp"
  bearer_token_env_var = "DASHBOARD_KEY"
  ```

  Gemini CLI in `~/.gemini/settings.json` unter `mcpServers`: `"projekte": { "httpUrl": "https://ADRESSE:8443/mcp", "headers": { "Authorization": "Bearer pd_…" } }`.
- Ohne MCP, mit jedem Skript. Die `ID` steht in `GET /api/state`:

  ```sh
  curl -X POST "https://ADRESSE:8443/api/projects/ID/updates" \
    -H "Authorization: Bearer $DASHBOARD_KEY" -H "Content-Type: application/json" \
    -d '{"title":"Pläne funktionieren ohne Internet","body":"Auch im Keller."}'
  ```

Hat ein Projekt eine `dashboard.json`, dort schreiben und nicht zusätzlich direkt, sonst steht die Neuigkeit doppelt.
