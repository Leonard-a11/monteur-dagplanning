# Dagplanning monteurs

Vervangt het dagelijkse A4'tje uit Excel/PowerPoint. De planner vult per dag per monteur de klussen en mee te nemen onderdelen in. Elke monteur ziet zijn eigen planning op de telefoon en krijgt op werkdagen om **08:00** een melding.

## Wat zit erin

**Voor de planner** (`/`, met wachtwoord):
- Per dag een overzicht van alle monteurs met hun klussen: tijd, klant, adres, telefoon, werkbonnummer, werkzaamheden en onderdelen.
- Onderdelen typ je als losse regels, bijv. `2x filter F7` of `10m koperbuis 15mm`.
- **Bekende klanten aanvullen**: typ de klantnaam, en adres en telefoon worden uit eerdere klussen ingevuld.
- **Klus verplaatsen** naar een andere monteur of dag (in het klusformulier). Klussen staan automatisch op tijd; anders gebruik je *⋯ → Sorteer op tijd*.
- **Afwezig melden** (vrij, ziek, cursus) per monteur per dag via *⋯*. Die monteur krijgt dan geen melding.
- **Terugmeldingen** van monteurs (💬, bijv. "klant niet thuis") zie je direct bij de klus.
- **Kopieer van vorige werkdag**, voor iedereen of per monteur.
- **Mededeling voor iedereen**, bijv. "vrijdag toolbox om 15:00".
- **Melding nu sturen** na een wijziging tijdens de dag.
- **🖨️ Afdrukken → Totaaloverzicht**: een PDF met alle monteurs en hun klussen, gevolgd door de picklijst voor het magazijn. Afdrukken doe je 's ochtends, of aan het eind van de dag voor morgen (eerst op *Morgen* klikken). Er zijn ook losse indelingen: *alleen overzicht*, *per monteur een pagina* (om mee te geven, met afvinkvakjes) en *alleen picklijst*. Via *⋯* druk je één monteur af.
- Je ziet wat monteurs hebben afgevinkt en wie de meldingen aan heeft staan (🔔/🔕).
- **👷 Monteurs**: monteurs toevoegen, de persoonlijke link kopiëren of via WhatsApp sturen, inactief maken of een nieuwe link maken.

**Voor de monteur** (persoonlijke link `/m/…`, geen wachtwoord nodig):
- Planning van **vandaag** en **morgen**.
- **Inladen**: een afvinklijst met alle onderdelen van de dag.
- Klussen afvinken als ze gedaan zijn; het adres opent direct de navigatie en het telefoonnummer belt direct.
- **💬 Opmerking voor de planning** per klus, bijv. "onderdeel te kort".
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

## Online zetten op Plesk (bijv. Cloud86)

Werkt op elk Plesk-pakket met de **Node.js**-extensie, en kost niets extra.

1. **Subdomein aanmaken**, bijv. `planning.jullie-bedrijf.nl`, en een gratis **Let's Encrypt**-certificaat aanzetten. HTTPS is verplicht voor pushmeldingen.
2. **Bestanden uploaden** naar de map van het subdomein, bijv. via *Git* in Plesk (koppel deze repo) of via Bestandsbeheer. De map `node_modules` en `data` hoef je niet mee te sturen.
3. **Node.js** openen bij het subdomein:
   - Node.js-versie: de nieuwste (minimaal 20; 22 of hoger aanbevolen)
   - Document Root: `/public` (pad van het subdomein + `/public`)
   - Application Root: de map van het subdomein
   - Application Startup File: `app.cjs`
   - Omgevingsvariabelen: `PLANNER_WACHTWOORD` = een sterk wachtwoord, en `VAPID_CONTACT` = `mailto:planning@jullie-bedrijf.nl`
   - Klik **NPM install** en daarna **Enable Node.js** / **Restart App**.
4. **Ochtendmelding instellen.** Plesk zet de app stil als er even niemand komt, en dan mist hij de interne melding van 08:00. Daarom:
   - Log in op het plannerscherm, ga naar **👷 Monteurs** → *⚙️ Instelling voor de ochtendmelding* en kopieer de URL.
   - Ga in Plesk naar **Geplande taken** → *Taak toevoegen* → type **URL ophalen**, plak de URL en kies *Cron-stijl* `0 8 * * 1-5` (werkdagen 08:00).
   - Let op de tijdzone van de taak in Plesk. Er gaat nooit meer dan één ochtendmelding per dag uit, ook als zowel de app zelf als de geplande taak hem verstuurt.

Lukt `NPM install` niet door `better-sqlite3`? Dan gebruikt de app automatisch de ingebouwde SQLite van Node (Node 22.13 of hoger). Dat staat in de log als `node:sqlite`.

## Online zetten met Docker (Fly.io, eigen server of NAS)

```bash
fly launch --no-deploy --copy-config        # kies een unieke app-naam
fly volumes create planning_data --region ams --size 1
fly secrets set PLANNER_WACHTWOORD='kies-een-sterk-wachtwoord' VAPID_CONTACT='mailto:planning@jullie-bedrijf.nl'
fly deploy
```

Elke host die een Docker-container met een blijvende schijf kan draaien werkt ook. Zet `DATA_DIR` op die schijf.

### Instellingen (omgevingsvariabelen)

| Variabele | Standaard | Uitleg |
|---|---|---|
| `PLANNER_WACHTWOORD` | *(tijdelijk, staat in de log)* | Wachtwoord van het plannerscherm. **Altijd instellen.** |
| `MELDING_TIJD` | `08:00` | Tijdstip van de ochtendmelding |
| `MELDING_DAGEN` | `1-5` | Dagen in cron-notatie (`1-5` = ma t/m vr, `1-6` = ma t/m za) |
| `TIJDZONE` | `Europe/Amsterdam` | |
| `VAPID_CONTACT` | `mailto:planning@example.com` | Contactadres voor de pushdiensten van Apple en Google |
| `DATA_DIR` | `./data` | Map voor de database |
| `CRON_SLEUTEL` | *(automatisch)* | Geheime sleutel in de URL voor de geplande taak |
| `PORT` | `3000` | |

De sleutels voor pushmeldingen (VAPID) worden bij de eerste start automatisch aangemaakt en in de database bewaard. Gooi de database dus niet weg, anders moeten alle monteurs de meldingen opnieuw aanzetten.

**Back-up:** kopieer `data/planning.db` (in Plesk: Bestandsbeheer, of neem de map mee in de Plesk-back-up).

## Techniek

- `app.cjs`: startbestand voor Plesk/Passenger
- `src/server.js`: Express-API, login van de planner (ondertekende cookie), de cron-taak voor 08:00 en de cron-URL
- `src/sqlite.js`: opent de database met better-sqlite3, of anders de ingebouwde node:sqlite
- `src/db.js`: SQLite (better-sqlite3) en het datamodel: monteurs, klussen, onderdelen, mededelingen en push-abonnementen
- `src/push.js`: Web Push (VAPID); verlopen abonnementen worden automatisch opgeruimd
- `src/afdruk.js`: PDF-afdruk (pdfkit)
- `public/`: planner (`index.html`, `planner.js`), monteur-app (`monteur.html`, `monteur.js`) en service worker (`sw.js`), zonder build-stap
- `scripts/maak-iconen.mjs`: genereert de app-iconen opnieuw
