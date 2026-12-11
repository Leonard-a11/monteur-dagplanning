# Dagplanning monteurs

Vervangt het dagelijkse A4'tje uit Excel/PowerPoint. De planner vult per dag per monteur de klussen en mee te nemen onderdelen in. Elke monteur ziet zijn eigen planning op de telefoon en krijgt op werkdagen om **08:00** een melding.

> Dit is de **PHP-versie** (branch `php`): draait op elk gewoon webhostingpakket met PHP 8.1+, zonder Node.js. De Node.js-versie staat op `main`.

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
- **🖨️ Afdrukken → Totaaloverzicht**: een afdrukpagina (ook op te slaan als PDF) met alle monteurs en hun klussen, gevolgd door de picklijst voor het magazijn. Afdrukken doe je 's ochtends, of aan het eind van de dag voor morgen (eerst op *Morgen* klikken). Er zijn ook losse indelingen: *alleen overzicht*, *per monteur een pagina* (om mee te geven, met afvinkvakjes) en *alleen picklijst*. Via *⋯* druk je één monteur af.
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

## Online zetten op Plesk (bijv. Cloud86)

Werkt op elk Plesk-pakket met PHP 8.1 of hoger (met de standaardextensies pdo_sqlite, openssl en curl). Geen Node.js nodig.

1. **Subdomein aanmaken**, bijv. `planning.jullie-bedrijf.nl`, en een gratis **Let's Encrypt**-certificaat aanzetten. HTTPS is verplicht voor pushmeldingen.
2. **Bestanden erop zetten** via *Git* in Plesk: koppel deze repo, kies branch **`php`** en laat hem uitrollen naar de map van het subdomein.
3. **Document root** van het subdomein op `<map van het subdomein>/public` zetten (*Hosting* › *Hostinginstellingen*). Zo zijn de code en de database niet via het web bereikbaar.
4. **Wachtwoord instellen.** Open de site één keer; daarna staat er `data/instellingen.php`. Open dat bestand in Plesk › *Bestanden* en vul `planner_wachtwoord` (en eventueel `vapid_contact`) in.
5. **Ochtendmelding instellen.** Log in op het plannerscherm, ga naar **👷 Monteurs** › *⚙️ Instelling voor de ochtendmelding* en kopieer de URL. Ga in Plesk naar **Geplande taken** › *Taak toevoegen* › type **URL ophalen**, plak de URL en kies *Cron-stijl* `0 8 * * 1-5` (werkdagen 08:00). Let op de tijdzone van de taak. Er gaat nooit meer dan één ochtendmelding per dag uit.

### Instellingen (`data/instellingen.php`)

| Instelling | Standaard | Uitleg |
|---|---|---|
| `planner_wachtwoord` | *(leeg)* | Wachtwoord van het plannerscherm. Zolang dit leeg is kan niemand inloggen. |
| `vapid_contact` | `mailto:planning@example.com` | Contactadres voor de pushdiensten van Apple en Google |
| `melding_tijd` | `08:00` | Alleen ter informatie in de app; het echte tijdstip staat in de geplande taak |
| `tijdzone` | `Europe/Amsterdam` | |

De sleutels voor pushmeldingen (VAPID) worden bij de eerste start automatisch aangemaakt en in de database bewaard. Gooi de database dus niet weg, anders moeten alle monteurs de meldingen opnieuw aanzetten.

**Back-up:** kopieer `data/planning.db` (in Plesk: Bestandsbeheer, of neem de map mee in de Plesk-back-up).

## Techniek

- `public/`: de webmap. Planner (`index.html`, `planner.js`), monteur-app (`monteur.html`, `monteur.js`), service worker (`sw.js`), zonder build-stap. `.htaccess` stuurt `/api/…` naar `api.php` en `/m/<token>` naar de monteur-app.
- `php/app.php`: de API, login van de planner (ondertekende cookie) en de cron-URL
- `php/db.php`: SQLite (PDO) en het datamodel: monteurs, klussen, onderdelen, mededelingen en push-abonnementen
- `php/afdruk.php`: afdrukken (totaaloverzicht, per monteur, picklijst) als printklare pagina; via *Opslaan als PDF* in het afdrukvenster maak je er een PDF van
- `php/push.php`: Web Push (VAPID + aes128gcm) in pure PHP met openssl; verlopen abonnementen worden automatisch opgeruimd
- `data/`: database en instellingen (niet in Git)
- Huisstijl: kleuren, logo en foto's komen van hevotec.nl; lettertype Hanken Grotesk (open source, OFL)
- Cache: de webserver laat CSS en JS een week cachen. Verhoog bij een wijziging het `?v=…` achter `styles.css`, `planner.js` en `monteur.js` in `index.html` en `monteur.html`
- `scripts/maak-iconen.mjs`: genereert de app-iconen opnieuw
