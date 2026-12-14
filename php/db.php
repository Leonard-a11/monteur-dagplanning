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
CREATE TABLE IF NOT EXISTS afwezig (
  monteur_id INTEGER NOT NULL REFERENCES monteurs(id) ON DELETE CASCADE,
  datum      TEXT NOT NULL,
  reden      TEXT NOT NULL DEFAULT 'Vrij',
  PRIMARY KEY (monteur_id, datum)
);
SQL);
    // Kolommen die later zijn toegevoegd (bestaande databases bijwerken).
    $kolommen = array_column($db->query('PRAGMA table_info(klussen)')->fetchAll(), 'name');
    foreach (['telefoon', 'werkbon', 'opmerking_monteur', 'eindtijd'] as $kolom) {
        if (!in_array($kolom, $kolommen, true)) {
            $db->exec("ALTER TABLE klussen ADD COLUMN $kolom TEXT NOT NULL DEFAULT ''");
        }
    }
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
    $afwezigStmt = db()->prepare('SELECT reden FROM afwezig WHERE monteur_id = ? AND datum = ?');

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
                'eindtijd' => $k['eindtijd'],
                'klant' => $k['klant'],
                'adres' => $k['adres'],
                'omschrijving' => $k['omschrijving'],
                'telefoon' => $k['telefoon'],
                'werkbon' => $k['werkbon'],
                'opmerking_monteur' => $k['opmerking_monteur'],
                'gedaan' => (bool) $k['gedaan'],
                'onderdelen' => $onderdelen,
            ];
        }
        $afwezigStmt->execute([$m['id'], $datum]);
        $reden = $afwezigStmt->fetchColumn();
        $uit[] = ['id' => (int) $m['id'], 'naam' => $m['naam'], 'afwezig' => $reden === false ? null : $reden, 'klussen' => $klussen];
    }

    $med = rij('SELECT tekst FROM mededelingen WHERE datum = ?', [$datum]);
    return ['datum' => $datum, 'mededeling' => $med['tekst'] ?? '', 'monteurs' => $uit];
}

function slaKlusOp(array $klus): int
{
    return transactie(function () use ($klus) {
        $id = isset($klus['id']) && $klus['id'] ? (int) $klus['id'] : null;
        $velden = array_map(
            fn ($v) => trim((string) ($klus[$v] ?? '')),
            ['tijd', 'eindtijd', 'klant', 'adres', 'omschrijving', 'telefoon', 'werkbon']
        );
        $monteurId = (int) $klus['monteur_id'];
        $datum = (string) $klus['datum'];
        $opnieuwPlaatsen = !$id;

        if ($id) {
            $oud = rij('SELECT monteur_id, datum FROM klussen WHERE id = ?', [$id]);
            if (!$oud) {
                throw new RuntimeException('Onbekende klus');
            }
            // Verplaatst naar andere monteur of dag: op tijd in diens lijst zetten.
            $opnieuwPlaatsen = (int) $oud['monteur_id'] !== $monteurId || $oud['datum'] !== $datum;
            voerUit(
                'UPDATE klussen SET tijd = ?, eindtijd = ?, klant = ?, adres = ?, omschrijving = ?, telefoon = ?, werkbon = ?, monteur_id = ?, datum = ? WHERE id = ?',
                [...$velden, $monteurId, $datum, $id]
            );
        } else {
            voerUit(
                'INSERT INTO klussen (tijd, eindtijd, klant, adres, omschrijving, telefoon, werkbon, monteur_id, datum, volgorde) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
                [...$velden, $monteurId, $datum]
            );
            $id = (int) db()->lastInsertId();
        }
        if ($opnieuwPlaatsen) {
            plaatsOpTijd($id);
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

/** "08:30" / "8.30" → minuten; vrije tekst ("ochtend") → null. */
function minuten(?string $t): ?int
{
    return preg_match('/^\s*(\d{1,2})[:.](\d{2})/', (string) $t, $m) ? (int) $m[1] * 60 + (int) $m[2] : null;
}

function zetVolgorde(array $ids): void
{
    $upd = db()->prepare('UPDATE klussen SET volgorde = ? WHERE id = ?');
    foreach (array_values($ids) as $n => $id) {
        $upd->execute([$n + 1, $id]);
    }
}

/** Zet klus $id op de juiste plek in de lijst van die monteur/dag (op tijd, anders achteraan). */
function plaatsOpTijd(int $id): void
{
    $k = rij('SELECT monteur_id, datum, tijd FROM klussen WHERE id = ?', [$id]);
    $lijst = rijen('SELECT id, tijd FROM klussen WHERE datum = ? AND monteur_id = ? AND id <> ? ORDER BY volgorde, id',
        [$k['datum'], $k['monteur_id'], $id]);
    $mijn = minuten($k['tijd']);
    $i = count($lijst);
    if ($mijn !== null) {
        foreach ($lijst as $n => $x) {
            $t = minuten($x['tijd']);
            if ($t !== null && $t > $mijn) {
                $i = $n;
                break;
            }
        }
    }
    $ids = array_map(fn ($x) => (int) $x['id'], $lijst);
    array_splice($ids, $i, 0, [$id]);
    zetVolgorde($ids);
}

/** Sorteer alle klussen van een monteur op een dag op tijd (zonder tijd: achteraan, volgorde behouden). */
function sorteerOpTijd(string $datum, int $monteurId): void
{
    transactie(function () use ($datum, $monteurId) {
        $lijst = rijen('SELECT id, tijd FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id', [$datum, $monteurId]);
        foreach ($lijst as $n => &$x) {
            $x['sleutel'] = [minuten($x['tijd']) ?? 1e9, $n];
        }
        unset($x);
        usort($lijst, fn ($a, $b) => $a['sleutel'] <=> $b['sleutel']);
        zetVolgorde(array_map(fn ($x) => (int) $x['id'], $lijst));
    });
}

/** Bekende klanten (laatst gebruikte adres/telefoon), voor automatisch aanvullen. */
function klanten(): array
{
    return rijen("SELECT klant, adres, telefoon FROM klussen k
        WHERE klant <> '' AND id = (SELECT MAX(id) FROM klussen WHERE klant = k.klant)
        ORDER BY klant COLLATE NOCASE LIMIT 2000");
}

/** "08:00–10:30", of alleen de begintijd, of "tot 10:30". */
function tijdTekst(array $k): string
{
    $van = trim((string) ($k['tijd'] ?? ''));
    $tot = trim((string) ($k['eindtijd'] ?? ''));
    if ($van !== '' && $tot !== '') {
        return $van . "–" . $tot;
    }
    return $van !== '' ? $van : ($tot !== '' ? "tot $tot" : '');
}
