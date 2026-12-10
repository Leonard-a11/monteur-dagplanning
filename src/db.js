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
`);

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

  return {
    datum,
    mededeling: db.prepare('SELECT tekst FROM mededelingen WHERE datum = ?').get(datum)?.tekst || '',
    monteurs: monteurs.map((m) => ({
      ...m,
      klussen: klussenStmt.all(datum, m.id).map((k) => ({
        ...k,
        gedaan: !!k.gedaan,
        onderdelen: onderdelenStmt.all(k.id).map((o) => ({ ...o, ingeladen: !!o.ingeladen })),
      })),
    })),
  };
}

export const slaKlusOp = db.transaction((klus) => {
  let id = klus.id;
  const velden = [klus.tijd || '', klus.klant || '', klus.adres || '', klus.omschrijving || ''];
  if (id) {
    db.prepare(
      'UPDATE klussen SET tijd = ?, klant = ?, adres = ?, omschrijving = ?, monteur_id = ?, datum = ? WHERE id = ?'
    ).run(...velden, klus.monteur_id, klus.datum, id);
  } else {
    const volgorde =
      db.prepare('SELECT COALESCE(MAX(volgorde), 0) + 1 AS v FROM klussen WHERE datum = ? AND monteur_id = ?')
        .get(klus.datum, klus.monteur_id).v;
    id = db.prepare(
      'INSERT INTO klussen (tijd, klant, adres, omschrijving, monteur_id, datum, volgorde) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(...velden, klus.monteur_id, klus.datum, volgorde).lastInsertRowid;
  }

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
