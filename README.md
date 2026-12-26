# Projekte-Dashboard

Zeigt deine Projekte im Tailnet: was läuft und unter welcher Adresse, APKs, GitHub-Repos, Neuigkeiten und Ideen, über die alle abstimmen.

Frontend und Backend sind getrennt, jedes hat sein eigenes Image:

| Dienst | Ordner | Aufgabe |
|---|---|---|
| `web` | `frontend/` | nginx: liefert die Seite aus und reicht Anfragen an die API weiter |
| `api` | `backend/` | Node.js und SQLite: Daten, Rechte, GitHub, Schnittstelle für Claude |
| `container-status` | `backend/collector.js` | schreibt auf, welche Container laufen; als einziger Teil mit Zugang zu Docker, dafür ohne Netz |

GitHub Actions prüft jede Änderung und baut auf `main` beide Images. Das NAS lädt sie fertig herunter, es braucht nur `compose.yaml` und `.env`. Alle Daten liegen im Docker-Volume `data`.

## Einrichten auf dem NAS

Voraussetzung: Docker mit Compose, und Tailscale mit MagicDNS und HTTPS-Zertifikaten.

1. `compose.yaml` und `.env.example` in einen Ordner auf dem NAS legen, `.env.example` in `.env` umbenennen. Mit dem Compose-Plugin von OpenMediaVault: den Inhalt beider Dateien in eine neue Compose-Datei und ihre Umgebung einfügen.
2. Starten:

   ```sh
   sudo docker compose up -d
   ```

3. Im Tailnet freigeben. Port 8443, damit 443 für andere Dienste frei bleibt:

   ```sh
   sudo tailscale serve --bg --https=8443 http://127.0.0.1:8090
   ```

   Der Befehl zeigt die Adresse an, etwa `https://nas.dein-tailnet.ts.net:8443`.
4. Die Adresse öffnen. Oben steht dein Tailscale-Login. Trage ihn in `.env` bei `EDITORS` ein und starte noch einmal mit `sudo docker compose up -d`.
5. Oben rechts auf «Neu» dein erstes Projekt eintragen. Mit einer Adresse steht dort «Online» und der Knopf «Öffnen».

Auf dem Handy: im Browser-Menü «Zum Startbildschirm hinzufügen».

Rückgängig machen: `sudo tailscale serve --https=8443 off` und `sudo docker compose down`. Die Daten bleiben dabei im Volume.

## Container-Status

Bei einem Projekt unter «Bearbeiten» den Namen seines Compose-Stacks eintragen, etwa `sport-app`. Die Projektseite zeigt dann, welche Container laufen und seit wann. Steht einer, sieht man das auch auf der Startseite. Es ist nur eine Anzeige: Starten und stoppen geht nicht. Container, die ohne Fehler zu Ende gelaufen sind und nicht neu starten sollen, etwa Migrationen, erscheinen nicht.

Wer Zugang zu Docker hat, kann auf dem NAS alles. Darum hat ihn nur der Dienst `container-status`, und der ist an kein Netz angeschlossen. Er schreibt Name, Image, Zustand und Ports in eine Datei, nie die Umgebungsvariablen. Wer das nicht will, löscht den Dienst in `compose.yaml`; der Rest läuft ohne ihn.

## Wer darf was

| | Ansehen, APK laden | Ideen, Stimmen, «Übernehme ich» | Projekte und Neuigkeiten |
|---|---|---|---|
| Alle im Tailnet | ja | ja | nein |
| Logins in `EDITORS` | ja | ja | ja |

Es gibt kein Passwort: Tailscale sagt dem Dashboard, wer da ist. Darum hören Frontend und Backend nur auf `127.0.0.1`. **Gib die Ports 8090 und 8091 nicht direkt frei**, sonst könnte sich jemand als dich ausgeben. Programme, die auf dem NAS selbst laufen, können das ohnehin.
Verwende `tailscale serve`, nicht `tailscale funnel`: Funnel stellt die Seite ins offene Internet.

Aus einer Idee wird ein Projekt: die Idee antippen, dann «Projekt daraus machen». Titel, Text und wer daran arbeitet stehen schon im Formular, und die Idee gehört danach samt Stimmen zum neuen Projekt. Den Knopf sehen nur Logins in `EDITORS`, und nur bei offenen Ideen ohne Projekt.

## Private GitHub-Repos

Öffentliche Repos gehen ohne Token, werden dann aber nur stündlich gelesen. Für private Repos:

1. Auf GitHub unter Settings, Developer settings, Personal access tokens, **Fine-grained tokens** ein Token erstellen.
2. Bei «Repository access» die Repos wählen, die im Dashboard stehen sollen. Wer oft neue Repos anlegt, nimmt «All repositories»: Dann erscheint jedes neue Repo von selbst, sonst muss es hier jedes Mal ergänzt werden. Lesen kann das Token sie nur, ändern nicht.
3. Bei «Permissions» nur **Contents: Read-only** wählen («Metadata» kommt von selbst dazu).
4. Das Token in `.env` bei `GITHUB_TOKEN` eintragen, dann `docker compose up -d`.

Das Dashboard liest die Repos dann alle fünf Minuten. Alle im Tailnet sehen, wann zuletzt etwas geändert wurde, und können die APK aus dem neuesten Release laden, auch bei privaten Repos. Die Texte der Commits bleiben bei privaten Repos verborgen, ausser du schaltest sie beim Projekt unter «Mehr Einstellungen» ein. Das Token verlässt das NAS nur Richtung GitHub.

## Neues Repo anlegen und Leute einladen

Im Projektformular, oder später in den Einstellungen beim Projekt, «Bestehendes Repo verknüpfen» oder «Neues Repo anlegen» wählen. Mit einem Token stehen beim Verknüpfen die eigenen Repos zur Auswahl. Bei einem neuen Repo schlägt das Dashboard `name/repo` aus dem Projektnamen vor und führt nach dem Speichern zu GitHub. Name, Beschreibung und «Private» stehen dort schon, es fehlt nur noch «Create repository». Zurück im Dashboard sieht es selbst nach, ob das Repo da ist.

Danach, oder später auf der Projektseite über «Leute einladen», zeigt es alle, die das Dashboard schon einmal geöffnet haben, mit ihrem GitHub-Namen zum Kopieren, und führt zur Einladungsseite des Repos. Jede Person trägt ihren GitHub-Namen einmal ein, in den Einstellungen (oben rechts der Anfangsbuchstabe); Bearbeiter können das auch für andere tun. Den eigenen Namen auf dem Dashboard ändert man am selben Ort, voreingestellt ist der aus Tailscale. Pro Tailscale-Login gibt es einen GitHub-Namen, darum braucht jede Person ihr eigenes Tailscale-Konto.

Angelegt und eingeladen wird auf GitHub, mit der Anmeldung der Person, die klickt. Das Dashboard braucht dafür kein Schreibrecht. Aus dem Repo entfernen geht ebenfalls nur auf GitHub.

## Claude und andere Apps verbinden

**Claude Code auf einem Gerät im Tailnet.** Oben rechts auf deinen Anfangsbuchstaben tippen, «App verbinden» wählen und den angezeigten Befehl ausführen. Danach genügt zum Beispiel: «Schreib eine Neuigkeit zur Sport App ins Dashboard.»

**Claude in der Cloud** (Handy, Browser) erreicht das Tailnet nicht. Dafür liest das Dashboard die Datei `dashboard.json` zuoberst im Repo:

```json
{
  "status": "live",
  "version": "1.8",
  "summary": "Ein Satz zum Projekt.",
  "color": "#6f1fa8",
  "cover": "docs/titelbild.jpg",
  "screenshots": [{ "file": "docs/start.png", "title": "Startseite" }],
  "news": [{ "date": "2026-12-25", "title": "Was neu ist", "body": "Ein Satz mehr dazu." }]
}
```

Alles ist freiwillig, möglich sind auch `description` und `people`. `status` ist `idea`, `building`, `live` oder `paused`. Übernommen wird die Datei, wenn sie sich ändert; was du dazwischen von Hand änderst, bleibt bis dahin stehen.

`cover` und `screenshots` sind Pfade im selben Repo (JPEG, PNG oder WebP, je höchstens 15 MB, bis zu 12 Screenshots). Gut sind Titelbilder um 1600 × 1000 Pixel und unter 300 KB: Das Dashboard verkleinert Bilder aus dem Repo nicht. Ändert sich ein Bild im Repo, holt das Dashboard es von selbst neu. `color` färbt den Hauptknopf und das gezeichnete Bild von Projekten ohne Titelbild. Fehlt ein Bild, steht das unter «Neues». Alle im Tailnet sehen diese Bilder, auch wenn das Repo privat ist.

**Neues Projekt einrichten:** [docs/neues-projekt.md](docs/neues-projekt.md) erklärt alles Schritt für Schritt, mit Regeln für Bilder und Texte und einer Prüfung. Sie gilt auch für Codex, Cursor, Copilot, Gemini und andere KI-Werkzeuge.

Damit Claude daran denkt, gehört das in die `CLAUDE.md` des Repos:

```md
Wenn eine Änderung für die Leute sichtbar ist, die das Projekt benutzen: in `dashboard.json` zuoberst unter `news`
einen Eintrag mit Datum, kurzem Titel und einem Satz ergänzen, auf Deutsch, und `version` und `status` nachführen.
Datum und Titel bestehender Einträge nicht ändern. Ändert sich das Aussehen sichtbar, die Bilder unter `cover` und `screenshots` neu aufnehmen.
```

**Andere Apps** rufen mit einem Schlüssel (`Authorization: Bearer pd_…`) diese Adressen auf:

| | | Inhalt (JSON) |
|---|---|---|
| `GET` | `/api/state` | alles, was die Seite zeigt |
| `PATCH` | `/api/projects/ID` | `status`, `version`, `summary`, `description`, `people`, `color` |
| `POST` | `/api/projects/ID/updates` | `title`, `body` |
| `POST` | `/api/ideas` | `title`, `body`, `projectId` |
| `POST` | `/api/ideas/ID/take` | `on`: `true` oder `false` |
| `POST` | `/api/ideas/ID/status` | `status`: `open`, `progress`, `solved` |

Ein Schlüssel handelt in deinem Namen und mit deinen Rechten, kann aber nichts löschen und keine Adressen ändern.

## Sichern und aktualisieren

Sichern, in eine Datei im aktuellen Ordner:

```sh
docker compose stop
docker run --rm -v projects-dashboard_data:/data -v "$PWD":/backup alpine tar czf /backup/dashboard-sicherung.tgz -C /data .
docker compose start
```

Aktualisieren: `sudo docker compose up -d` lädt die neuesten Images und startet sie. Die Daten bleiben. Zurück auf einen früheren Stand: in `compose.yaml` `latest` durch `sha-…` ersetzen, die Stände stehen auf GitHub unter Packages.

## Wenn etwas nicht geht

- **«Tailscale hat nicht gesagt, wer du bist»**: Die Seite wurde nicht über die `https://…ts.net`-Adresse geöffnet, oder das Gerät ist in Tailscale mit einem Tag angemeldet statt mit einer Person.
- **Ein Projekt steht auf «Offline», läuft aber**: Unter «Mehr Einstellungen» eine «Adresse zum Prüfen» eintragen, die das NAS selbst erreicht, etwa `http://127.0.0.1:8080`.
- **Port 8090 ist besetzt**: In `.env` `PORT` ändern und bei `tailscale serve` denselben Port angeben. Für 8091 genügt `API_PORT`.
- **Die Seite lädt, aber «Das Dashboard antwortet nicht»**: Das Backend läuft nicht, siehe `docker compose ps`.
- Meldungen: `docker compose logs`, für einen Teil allein etwa `docker compose logs api`

## Entwickeln

Node 24, keine Abhängigkeiten. Beides bauen und ohne Tailscale ausprobieren, auch mit Docker Desktop:

```sh
docker compose -f compose.yaml -f test/compose.yaml up -d --build   # http://localhost:18090
node --test test/zusammen.test.mjs                                  # beide Container zusammen
docker compose -f compose.yaml -f test/compose.yaml run --rm --build browser   # alle Funktionen im Browser
node test/tempo.mjs                                                 # wie schnell es mit 200 Projekten ist
cd backend && npm test                                              # nur das Backend
```

Aufräumen: `docker compose -p projekte-dashboard-test down -v`. Im Test gilt jeder Besuch als Mia, darum gehört `test/compose.yaml` nie auf das NAS.
Schrift: Archivo, SIL Open Font License (`frontend/public/fonts/OFL.txt`).
