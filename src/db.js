import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './sqlite.js';

export const appMap = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR || path.join(appMap, 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const db = await openDatabase(path.join(dataDir, 'planning.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS instellingen (
  sleutel TEXT PRIMARY KEY,
  waarde  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS monteurs (
  id        INTEGER PRIMARY KEY,
  naam      TEXT NOT NULL,
  token     TEXT NOT NULL UNIQUE,
  actief    INTEGER NOT NULL DEFAULT 1,
  volgorde  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS klussen (
  id           INTEGER PRIMARY KEY,
  monteur_id   INTEGER NOT NULL REFERENCES monteurs(id) ON DELETE CASCADE,
  datum        TEXT NOT NULL,             -- YYYY-MM-DD
  volgorde     INTEGER NOT NULL DEFAULT 0,
  tijd         TEXT NOT NULL DEFAULT '',  -- vrije tekst, bv. "08:30" of "ochtend"
  klant        TEXT NOT NULL DEFAULT '',
  adres        TEXT NOT NULL DEFAULT '',
  omschrijving TEXT NOT NULL DEFAULT '',
  gedaan       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_klussen_datum ON klussen(datum, monteur_id);

CREATE TABLE IF NOT EXISTS onderdelen (
  id         INTEGER PRIMARY KEY,
  klus_id    INTEGER NOT NULL REFERENCES klussen(id) ON DELETE CASCADE,
  aantal     TEXT NOT NULL DEFAULT '',
  naam       TEXT NOT NULL,
  ingeladen  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_onderdelen_klus ON onderdelen(klus_id);

CREATE TABLE IF NOT EXISTS mededelingen (
  datum TEXT PRIMARY KEY,                 -- algemene mededeling voor iedereen
  tekst TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_abonnementen (
  id         INTEGER PRIMARY KEY,
  monteur_id INTEGER NOT NULL REFERENCES monteurs(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  aangemaakt TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS afwezig (
  monteur_id INTEGER NOT NULL REFERENCES monteurs(id) ON DELETE CASCADE,
  datum      TEXT NOT NULL,
  reden      TEXT NOT NULL DEFAULT 'Vrij',
  PRIMARY KEY (monteur_id, datum)
);
`);

// Kolommen die later zijn toegevoegd (bestaande databases bijwerken).
for (const [tabel, kolom, def] of [
  ['klussen', 'telefoon', "TEXT NOT NULL DEFAULT ''"],
  ['klussen', 'werkbon', "TEXT NOT NULL DEFAULT ''"],
  ['klussen', 'opmerking_monteur', "TEXT NOT NULL DEFAULT ''"],
]) {
  const bestaat = db.prepare(`PRAGMA table_info(${tabel})`).all().some((c) => c.name === kolom);
  if (!bestaat) db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${def}`);
}

export function instelling(sleutel, maakAan) {
  const rij = db.prepare('SELECT waarde FROM instellingen WHERE sleutel = ?').get(sleutel);
  if (rij) return rij.waarde;
  if (!maakAan) return null;
  const waarde = maakAan();
  db.prepare('INSERT INTO instellingen (sleutel, waarde) VALUES (?, ?)').run(sleutel, waarde);
  return waarde;
}

export const nieuwToken = () => crypto.randomBytes(18).toString('base64url');

/** Volledige dagplanning, gegroepeerd per monteur. */
export function dagplanning(datum, monteurId = null) {
  const monteurs = monteurId
    ? db.prepare('SELECT id, naam FROM monteurs WHERE id = ?').all(monteurId)
    : db.prepare('SELECT id, naam FROM monteurs WHERE actief = 1 ORDER BY volgorde, naam').all();

  const klussenStmt = db.prepare(
    'SELECT * FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id'
  );
  const onderdelenStmt = db.prepare('SELECT * FROM onderdelen WHERE klus_id = ? ORDER BY id');
  const afwezigStmt = db.prepare('SELECT reden FROM afwezig WHERE monteur_id = ? AND datum = ?');

  return {
    datum,
    mededeling: db.prepare('SELECT tekst FROM mededelingen WHERE datum = ?').get(datum)?.tekst || '',
    monteurs: monteurs.map((m) => ({
      ...m,
      afwezig: afwezigStmt.get(m.id, datum)?.reden || null,
      klussen: klussenStmt.all(datum, m.id).map((k) => ({
        ...k,
        gedaan: !!k.gedaan,
        onderdelen: onderdelenStmt.all(k.id).map((o) => ({ ...o, ingeladen: !!o.ingeladen })),
      })),
    })),
  };
}

/** "08:30" / "8.30" → minuten; vrije tekst ("ochtend") → null. */
const minuten = (t) => {
  const m = /^\s*(\d{1,2})[:.](\d{2})/.exec(t || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Zet klus `id` op de juiste plek in de lijst van die monteur/dag (op tijd, anders achteraan). */
function plaatsOpTijd(id) {
  const k = db.prepare('SELECT monteur_id, datum, tijd FROM klussen WHERE id = ?').get(id);
  const lijst = db.prepare('SELECT id, tijd FROM klussen WHERE datum = ? AND monteur_id = ? AND id <> ? ORDER BY volgorde, id')
    .all(k.datum, k.monteur_id, id);
  const mijn = minuten(k.tijd);
  let i = lijst.length;
  if (mijn !== null) {
    const later = lijst.findIndex((x) => minuten(x.tijd) !== null && minuten(x.tijd) > mijn);
    if (later >= 0) i = later;
  }
  lijst.splice(i, 0, { id });
  const upd = db.prepare('UPDATE klussen SET volgorde = ? WHERE id = ?');
  lijst.forEach((x, n) => upd.run(n + 1, x.id));
}

/** Sorteer alle klussen van een monteur op een dag op tijd (zonder tijd: achteraan, volgorde behouden). */
export const sorteerOpTijd = db.transaction((datum, monteurId) => {
  const lijst = db.prepare('SELECT id, tijd FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id').all(datum, monteurId);
  lijst.sort((a, b) => (minuten(a.tijd) ?? 1e9) - (minuten(b.tijd) ?? 1e9));
  const upd = db.prepare('UPDATE klussen SET volgorde = ? WHERE id = ?');
  lijst.forEach((x, n) => upd.run(n + 1, x.id));
});

export const slaKlusOp = db.transaction((klus) => {
  let id = klus.id;
  const tekst = (v) => String(v ?? '').trim();
  const velden = [klus.tijd, klus.klant, klus.adres, klus.omschrijving, klus.telefoon, klus.werkbon].map(tekst);
  let opnieuwPlaatsen = !id;
  if (id) {
    const oud = db.prepare('SELECT monteur_id, datum, volgorde FROM klussen WHERE id = ?').get(id);
    if (!oud) throw new Error('Onbekende klus');
    // Verplaatst naar andere monteur of dag: achteraan diens lijst zetten.
    opnieuwPlaatsen = oud.monteur_id !== Number(klus.monteur_id) || oud.datum !== klus.datum;
    db.prepare(
      'UPDATE klussen SET tijd = ?, klant = ?, adres = ?, omschrijving = ?, telefoon = ?, werkbon = ?, monteur_id = ?, datum = ? WHERE id = ?'
    ).run(...velden, klus.monteur_id, klus.datum, id);
  } else {
    id = db.prepare(
      'INSERT INTO klussen (tijd, klant, adres, omschrijving, telefoon, werkbon, monteur_id, datum, volgorde) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)'
    ).run(...velden, klus.monteur_id, klus.datum).lastInsertRowid;
  }
  if (opnieuwPlaatsen) plaatsOpTijd(id);

  // Onderdelen vervangen, maar "ingeladen"-status behouden voor ongewijzigde regels.
  const oud = new Map(
    db.prepare('SELECT naam, aantal, ingeladen FROM onderdelen WHERE klus_id = ?').all(id)
      .map((o) => [`${o.aantal}|${o.naam}`, o.ingeladen])
  );
  db.prepare('DELETE FROM onderdelen WHERE klus_id = ?').run(id);
  const ins = db.prepare('INSERT INTO onderdelen (klus_id, aantal, naam, ingeladen) VALUES (?, ?, ?, ?)');
  for (const o of klus.onderdelen || []) {
    if (!o.naam?.trim()) continue;
    const aantal = (o.aantal || '').trim();
    const naam = o.naam.trim();
    ins.run(id, aantal, naam, oud.get(`${aantal}|${naam}`) || 0);
  }
  return id;
});

/** Kopieer klussen (zonder afvinkstatus) van de ene dag naar de andere. */
export const kopieerDag = db.transaction((van, naar, monteurId = null) => {
  const klussen = db.prepare(
    `SELECT * FROM klussen WHERE datum = ? ${monteurId ? 'AND monteur_id = ?' : ''} ORDER BY volgorde, id`
  ).all(...(monteurId ? [van, monteurId] : [van]));
  for (const k of klussen) {
    const onderdelen = db.prepare('SELECT aantal, naam FROM onderdelen WHERE klus_id = ?').all(k.id);
    slaKlusOp({ ...k, id: null, datum: naar, onderdelen });
  }
  return klussen.length;
});

/** Bekende klanten (laatst gebruikte adres/telefoon), voor automatisch aanvullen. */
export function klanten() {
  return db.prepare(`
    SELECT klant, adres, telefoon FROM klussen k
    WHERE klant <> '' AND id = (SELECT MAX(id) FROM klussen WHERE klant = k.klant)
    ORDER BY klant COLLATE NOCASE
    LIMIT 2000
  `).all();
}

/** Totaallijst van onderdelen voor de dag (picklijst magazijn), per monteur. */
export function picklijst(plan) {
  return plan.monteurs
    .filter((m) => m.klussen.some((k) => k.onderdelen.length))
    .map((m) => ({
      naam: m.naam,
      regels: m.klussen.flatMap((k) =>
        k.onderdelen.map((o) => ({ aantal: o.aantal, naam: o.naam, klant: k.klant || k.adres, ingeladen: o.ingeladen }))
      ),
    }));
}
