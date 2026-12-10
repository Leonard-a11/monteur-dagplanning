<?php
// Database (SQLite via PDO) en het datamodel: monteurs, klussen, onderdelen,
// mededelingen en push-abonnementen. Zelfde schema als de Node-versie.

declare(strict_types=1);

const APP_MAP = __DIR__ . '/..';

function dataMap(): string
{
    $map = APP_MAP . '/data';
    if (!is_dir($map)) {
        mkdir($map, 0770, true);
    }
    // Extra slot op de deur, voor het geval de map toch via het web bereikbaar is.
    if (!file_exists("$map/.htaccess")) {
        file_put_contents("$map/.htaccess", "Require all denied\n");
    }
    return $map;
}

/** Instellingen uit data/instellingen.php (wordt bij de eerste start aangemaakt). */
function config(string $sleutel)
{
    static $config = null;
    if ($config === null) {
        $bestand = dataMap() . '/instellingen.php';
        if (!file_exists($bestand)) {
            file_put_contents($bestand, <<<'PHP'
<?php
// Instellingen voor de dagplanning. Pas dit bestand aan via Plesk > Bestanden.
return [
    // Wachtwoord van het plannerscherm. Zolang dit leeg is kan niemand inloggen.
    'planner_wachtwoord' => '',

    // Contactadres voor de pushdiensten van Apple en Google.
    'vapid_contact' => 'mailto:planning@example.com',

    // Alleen ter informatie in de app; het echte tijdstip staat in de geplande taak in Plesk.
    'melding_tijd' => '08:00',

    'tijdzone' => 'Europe/Amsterdam',
];

PHP);
        }
        $config = (array) require $bestand;
    }
    $standaard = [
        'planner_wachtwoord' => '',
        'vapid_contact' => 'mailto:planning@example.com',
        'melding_tijd' => '08:00',
        'tijdzone' => 'Europe/Amsterdam',
    ];
    return $config[$sleutel] ?? $standaard[$sleutel] ?? null;
}

function db(): PDO
{
    static $db = null;
    if ($db) {
        return $db;
    }
    $db = new PDO('sqlite:' . dataMap() . '/planning.db', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_TIMEOUT => 10,
    ]);
    $db->exec('PRAGMA journal_mode = WAL');
    $db->exec('PRAGMA foreign_keys = ON');
    $db->exec(<<<'SQL'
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
  datum        TEXT NOT NULL,
  volgorde     INTEGER NOT NULL DEFAULT 0,
  tijd         TEXT NOT NULL DEFAULT '',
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
  datum TEXT PRIMARY KEY,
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
SQL);
    return $db;
}

/** Eén rij (of null). */
function rij(string $sql, array $params = []): ?array
{
    $s = db()->prepare($sql);
    $s->execute($params);
    $r = $s->fetch();
    return $r === false ? null : $r;
}

/** Alle rijen. */
function rijen(string $sql, array $params = []): array
{
    $s = db()->prepare($sql);
    $s->execute($params);
    return $s->fetchAll();
}

/** Voert een opdracht uit en geeft het aantal gewijzigde rijen terug. */
function voerUit(string $sql, array $params = []): int
{
    $s = db()->prepare($sql);
    $s->execute($params);
    return $s->rowCount();
}

/** Voert $fn uit in een transactie (nesten mag: dan doet alleen de buitenste de commit). */
function transactie(callable $fn)
{
    $db = db();
    if ($db->inTransaction()) {
        return $fn();
    }
    $db->beginTransaction();
    try {
        $r = $fn();
        $db->commit();
        return $r;
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
}

function base64url(string $bytes): string
{
    return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
}

function base64urlDecode(string $s): string
{
    return (string) base64_decode(strtr($s, '-_', '+/'), true);
}

function instelling(string $sleutel, ?callable $maakAan = null): ?string
{
    $r = rij('SELECT waarde FROM instellingen WHERE sleutel = ?', [$sleutel]);
    if ($r) {
        return $r['waarde'];
    }
    if (!$maakAan) {
        return null;
    }
    $waarde = $maakAan();
    voerUit('INSERT OR IGNORE INTO instellingen (sleutel, waarde) VALUES (?, ?)', [$sleutel, $waarde]);
    return rij('SELECT waarde FROM instellingen WHERE sleutel = ?', [$sleutel])['waarde'];
}

function nieuwToken(): string
{
    return base64url(random_bytes(18));
}

function vandaag(int $offsetDagen = 0): string
{
    $d = new DateTimeImmutable('now', new DateTimeZone((string) config('tijdzone')));
    return $d->modify("$offsetDagen day")->format('Y-m-d');
}

/** Volledige dagplanning, gegroepeerd per monteur. */
function dagplanning(string $datum, ?int $monteurId = null): array
{
    $monteurs = $monteurId
        ? rijen('SELECT id, naam FROM monteurs WHERE id = ?', [$monteurId])
        : rijen('SELECT id, naam FROM monteurs WHERE actief = 1 ORDER BY volgorde, naam');

    $klussenStmt = db()->prepare('SELECT * FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id');
    $onderdelenStmt = db()->prepare('SELECT * FROM onderdelen WHERE klus_id = ? ORDER BY id');

    $uit = [];
    foreach ($monteurs as $m) {
        $klussenStmt->execute([$datum, $m['id']]);
        $klussen = [];
        foreach ($klussenStmt->fetchAll() as $k) {
            $onderdelenStmt->execute([$k['id']]);
            $onderdelen = array_map(fn ($o) => [
                'id' => (int) $o['id'],
                'klus_id' => (int) $o['klus_id'],
                'aantal' => $o['aantal'],
                'naam' => $o['naam'],
                'ingeladen' => (bool) $o['ingeladen'],
            ], $onderdelenStmt->fetchAll());
            $klussen[] = [
                'id' => (int) $k['id'],
                'monteur_id' => (int) $k['monteur_id'],
                'datum' => $k['datum'],
                'volgorde' => (int) $k['volgorde'],
                'tijd' => $k['tijd'],
                'klant' => $k['klant'],
                'adres' => $k['adres'],
                'omschrijving' => $k['omschrijving'],
                'gedaan' => (bool) $k['gedaan'],
                'onderdelen' => $onderdelen,
            ];
        }
        $uit[] = ['id' => (int) $m['id'], 'naam' => $m['naam'], 'klussen' => $klussen];
    }

    $med = rij('SELECT tekst FROM mededelingen WHERE datum = ?', [$datum]);
    return ['datum' => $datum, 'mededeling' => $med['tekst'] ?? '', 'monteurs' => $uit];
}

function slaKlusOp(array $klus): int
{
    return transactie(function () use ($klus) {
        $id = isset($klus['id']) && $klus['id'] ? (int) $klus['id'] : null;
        $velden = [
            (string) ($klus['tijd'] ?? ''),
            (string) ($klus['klant'] ?? ''),
            (string) ($klus['adres'] ?? ''),
            (string) ($klus['omschrijving'] ?? ''),
        ];
        $monteurId = (int) $klus['monteur_id'];
        $datum = (string) $klus['datum'];

        if ($id) {
            voerUit(
                'UPDATE klussen SET tijd = ?, klant = ?, adres = ?, omschrijving = ?, monteur_id = ?, datum = ? WHERE id = ?',
                [...$velden, $monteurId, $datum, $id]
            );
        } else {
            $volgorde = (int) rij(
                'SELECT COALESCE(MAX(volgorde), 0) + 1 AS v FROM klussen WHERE datum = ? AND monteur_id = ?',
                [$datum, $monteurId]
            )['v'];
            voerUit(
                'INSERT INTO klussen (tijd, klant, adres, omschrijving, monteur_id, datum, volgorde) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [...$velden, $monteurId, $datum, $volgorde]
            );
            $id = (int) db()->lastInsertId();
        }

        // Onderdelen vervangen, maar "ingeladen"-status behouden voor ongewijzigde regels.
        $oud = [];
        foreach (rijen('SELECT naam, aantal, ingeladen FROM onderdelen WHERE klus_id = ?', [$id]) as $o) {
            $oud[$o['aantal'] . '|' . $o['naam']] = (int) $o['ingeladen'];
        }
        voerUit('DELETE FROM onderdelen WHERE klus_id = ?', [$id]);
        $ins = db()->prepare('INSERT INTO onderdelen (klus_id, aantal, naam, ingeladen) VALUES (?, ?, ?, ?)');
        foreach ((array) ($klus['onderdelen'] ?? []) as $o) {
            $naam = trim((string) ($o['naam'] ?? ''));
            if ($naam === '') {
                continue;
            }
            $aantal = trim((string) ($o['aantal'] ?? ''));
            $ins->execute([$id, $aantal, $naam, $oud["$aantal|$naam"] ?? 0]);
        }
        return $id;
    });
}

/** Kopieer klussen (zonder afvinkstatus) van de ene dag naar de andere. */
function kopieerDag(string $van, string $naar, ?int $monteurId = null): int
{
    return transactie(function () use ($van, $naar, $monteurId) {
        $klussen = $monteurId
            ? rijen('SELECT * FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id', [$van, $monteurId])
            : rijen('SELECT * FROM klussen WHERE datum = ? ORDER BY volgorde, id', [$van]);
        foreach ($klussen as $k) {
            $onderdelen = rijen('SELECT aantal, naam FROM onderdelen WHERE klus_id = ?', [$k['id']]);
            slaKlusOp(['id' => null, 'datum' => $naar, 'onderdelen' => $onderdelen] + $k);
        }
        return count($klussen);
    });
}
