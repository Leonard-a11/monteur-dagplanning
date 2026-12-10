// Opent de SQLite-database. Gebruikt better-sqlite3 als die beschikbaar is; anders
// (bv. op gedeelde hosting waar de native module niet installeert) de ingebouwde
// node:sqlite van Node 22.13+, met een klein laagje dat dezelfde API nabootst.

export async function openDatabase(bestand) {
  if (process.env.SQLITE !== 'node') {
    try {
      const { default: Database } = await import('better-sqlite3');
      const db = new Database(bestand);
      db.motor = 'better-sqlite3';
      return db;
    } catch (err) {
      console.warn(`better-sqlite3 niet bruikbaar (${err.code || err.message}); val terug op node:sqlite.`);
    }
  }

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(bestand);
  db.motor = 'node:sqlite';
  db.pragma = (s) => db.exec(`PRAGMA ${s}`);

  // Transacties zoals in better-sqlite3, inclusief nesten (via savepoints).
  let diepte = 0;
  db.transaction = (fn) => (...args) => {
    const naam = `sp${diepte}`;
    db.exec(diepte ? `SAVEPOINT ${naam}` : 'BEGIN');
    diepte++;
    try {
      const r = fn(...args);
      diepte--;
      db.exec(diepte ? `RELEASE ${naam}` : 'COMMIT');
      return r;
    } catch (err) {
      diepte--;
      db.exec(diepte ? `ROLLBACK TO ${naam}; RELEASE ${naam}` : 'ROLLBACK');
      throw err;
    }
  };
  return db;
}
