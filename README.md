# Dagplanning monteurs

Vervangt het dagelijkse A4'tje uit Excel/PowerPoint. De planner vult per dag per monteur de klussen en mee te nemen onderdelen in. Elke monteur ziet zijn eigen planning op de telefoon en krijgt op werkdagen om **08:00** een melding.

## Wat zit erin

**Voor de planner** (`/`, met wachtwoord):
- Per dag een overzicht van alle monteurs met hun klussen: tijd, klant, adres, werkzaamheden en onderdelen.
- Onderdelen typ je als losse regels, bijv. `2x filter F7` of `10m koperbuis 15mm`.
- **Kopieer van vorige werkdag**, voor iedereen of per monteur.
- **Mededeling voor iedereen**, bijv. "vrijdag toolbox om 15:00".
- **Melding nu sturen** na een wijziging tijdens de dag.
- **Afdrukken**: hetzelfde overzicht als het oude A4'tje.
- Je ziet wat monteurs hebben afgevinkt en wie de meldingen aan heeft staan (🔔/🔕).
- **👷 Monteurs**: monteurs toevoegen, de persoonlijke link kopiëren of via WhatsApp sturen, inactief maken of een nieuwe link maken.

**Voor de monteur** (persoonlijke link `/m/…`, geen wachtwoord nodig):
- Planning van **vandaag** en **morgen**.
- **Inladen**: een afvinklijst met alle onderdelen van de dag.
- Klussen afvinken als ze gedaan zijn; het adres opent direct de navigatie.
- Werkt als app op het beginscherm en toont zonder bereik de laatst geladen planning.

## Monteur aanmelden (eenmalig)

1. Planner: **👷 Monteurs** → monteur toevoegen → **💬 WhatsApp** (of kopieer de link).
2. Monteur opent de link op de telefoon.
   - **iPhone** (iOS 16.4 of nieuwer): in Safari tik je op *Deel* → *Zet op beginscherm*. Open de app daarna via het nieuwe icoon.
   - **Android**: in Chrome tik je op ⋮ → *Toevoegen aan startscherm* (of *App installeren*).
3. Tik in de app op **Meldingen aanzetten** en kies *Toestaan*.

In het monteursoverzicht staat daarna 🔔 bij de naam. Is een telefoon kwijt of is iemand uit dienst, gebruik dan **♻️ Nieuwe link** of **Inactief maken**.

## Lokaal draaien

```bash
npm install
PLANNER_WACHTWOORD=geheim npm start
```

Open http://localhost:3000. Pushmeldingen vereisen HTTPS; alleen `localhost` werkt ook zonder.

## Online zetten (Fly.io, ± €3–5 per maand)

De server moet altijd aan staan, omdat hij zelf om 08:00 de meldingen verstuurt. De gegevens staan in een SQLite-bestand op een volume (`/data`).

```bash
fly launch --no-deploy --copy-config        # kies een unieke app-naam
fly volumes create planning_data --region ams --size 1
fly secrets set PLANNER_WACHTWOORD='kies-een-sterk-wachtwoord' VAPID_CONTACT='mailto:planning@jullie-bedrijf.nl'
fly deploy
```

Elke andere host die een Docker-container met een blijvende schijf kan draaien werkt ook, zoals Railway, Render (betaald plan) of een eigen server of NAS. Zet daar `DATA_DIR` op die schijf.

### Instellingen (omgevingsvariabelen)

| Variabele | Standaard | Uitleg |
|---|---|---|
| `PLANNER_WACHTWOORD` | *(tijdelijk, staat in de log)* | Wachtwoord van het plannerscherm. **Altijd instellen.** |
| `MELDING_TIJD` | `08:00` | Tijdstip van de ochtendmelding |
| `MELDING_DAGEN` | `1-5` | Dagen in cron-notatie (`1-5` = ma t/m vr, `1-6` = ma t/m za) |
| `TIJDZONE` | `Europe/Amsterdam` | |
| `VAPID_CONTACT` | `mailto:planning@example.com` | Contactadres voor de pushdiensten van Apple en Google |
| `DATA_DIR` | `./data` | Map voor de database |
| `PORT` | `3000` | |

De sleutels voor pushmeldingen (VAPID) worden bij de eerste start automatisch aangemaakt en in de database bewaard. Gooi de database dus niet weg, anders moeten alle monteurs de meldingen opnieuw aanzetten.

**Back-up:** kopieer `data/planning.db`, bijv. met `fly ssh sftp get /data/planning.db`.

## Techniek

- `src/server.js`: Express-API, login van de planner (ondertekende cookie) en de cron-taak voor 08:00
- `src/db.js`: SQLite (better-sqlite3) en het datamodel: monteurs, klussen, onderdelen, mededelingen en push-abonnementen
- `src/push.js`: Web Push (VAPID); verlopen abonnementen worden automatisch opgeruimd
- `public/`: planner (`index.html`, `planner.js`), monteur-app (`monteur.html`, `monteur.js`) en service worker (`sw.js`), zonder build-stap
- `scripts/maak-iconen.mjs`: genereert de app-iconen opnieuw
