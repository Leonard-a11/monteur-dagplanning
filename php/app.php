<?php
// API van de dagplanning. Alle verzoeken naar /api/... en /m/<token>/manifest.webmanifest
// komen via public/.htaccess hier binnen. Zelfde routes als de Node-versie.

declare(strict_types=1);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/push.php';
require_once __DIR__ . '/afdruk.php';

date_default_timezone_set((string) config('tijdzone'));

header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer'); // monteur-links bevatten een token
header('Cache-Control: no-store');

const SESSIE_DUUR = 30 * 24 * 3600;

/** Tekst inkorten op tekens (niet bytes), ook zonder mbstring. */
function kort(string $s, int $start, int $lengte): string
{
    return function_exists('mb_substr') ? mb_substr($s, $start, $lengte) : (string) iconv_substr($s, $start, $lengte, 'UTF-8');
}

function json($data, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fout(string $tekst, int $status = 400): void
{
    json(['fout' => $tekst], $status);
}

function body(): array
{
    static $b = null;
    return $b ??= (array) (json_decode((string) file_get_contents('php://input'), true) ?: []);
}

function isHttps(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https'
        || (int) ($_SERVER['SERVER_PORT'] ?? 0) === 443;
}

function isDatum($d): bool
{
    return is_string($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) === 1;
}

function sessieGeheim(): string
{
    return instelling('sessie_geheim', fn () => bin2hex(random_bytes(32)));
}

function onderteken(string $s): string
{
    return base64url(hash_hmac('sha256', $s, sessieGeheim(), true));
}

function isIngelogd(): bool
{
    $c = $_COOKIE['sessie'] ?? '';
    [$verloopt, $handtekening] = array_pad(explode('.', $c, 2), 2, '');
    return $verloopt !== '' && hash_equals(onderteken($verloopt), $handtekening) && (int) $verloopt > time();
}

function alleenPlanner(): void
{
    if (!isIngelogd()) {
        fout('Niet ingelogd', 401);
    }
}

function cronSleutel(): string
{
    return instelling('cron_sleutel', fn () => base64url(random_bytes(18)));
}

// ---------- Routering ----------
$methode = $_SERVER['REQUEST_METHOD'];
$pad = rawurldecode((string) parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH));

/** Geeft de groepen terug als $methode en $pad overeenkomen, anders null. */
function route(string $m, string $patroon): ?array
{
    global $methode, $pad;
    if ($methode !== $m || !preg_match('#^' . $patroon . '$#', $pad, $g)) {
        return null;
    }
    array_shift($g);
    return $g;
}

try {
    // ---------- Inloggen ----------
    if (route('POST', '/api/login') !== null) {
        $wachtwoord = (string) config('planner_wachtwoord');
        if ($wachtwoord === '') {
            fout('Er is nog geen wachtwoord ingesteld. Vul planner_wachtwoord in in data/instellingen.php (Plesk › Bestanden).', 503);
        }
        // Simpele rem tegen raden: na een fout wacht de volgende poging minstens 1 seconde.
        $laatsteFout = (float) (instelling('laatste_loginfout') ?? 0);
        $wacht = $laatsteFout + 1 - microtime(true);
        if ($wacht > 0) {
            usleep((int) (min($wacht, 1) * 1e6));
        }
        if (!hash_equals($wachtwoord, (string) (body()['wachtwoord'] ?? ''))) {
            voerUit("INSERT INTO instellingen (sleutel, waarde) VALUES ('laatste_loginfout', ?)
                     ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde", [(string) microtime(true)]);
            sleep(1);
            fout('Onjuist wachtwoord', 401);
        }
        $verloopt = (string) (time() + SESSIE_DUUR);
        setcookie('sessie', $verloopt . '.' . onderteken($verloopt), [
            'expires' => time() + SESSIE_DUUR, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax', 'secure' => isHttps(),
        ]);
        json(['ok' => true]);
    }

    if (route('POST', '/api/logout') !== null) {
        setcookie('sessie', '', ['expires' => 1, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax', 'secure' => isHttps()]);
        json(['ok' => true]);
    }

    if (route('GET', '/api/sessie') !== null) {
        json([
            'ingelogd' => isIngelogd(),
            'vandaag' => vandaag(),
            'meldingTijd' => config('melding_tijd'),
            'tijdzone' => config('tijdzone'),
            'indelingen' => INDELINGEN,
        ]);
    }

    // ---------- Planner: monteurs ----------
    if (route('GET', '/api/monteurs') !== null) {
        alleenPlanner();
        $lijst = rijen('SELECT m.*, (SELECT COUNT(*) FROM push_abonnementen p WHERE p.monteur_id = m.id) AS apparaten
                        FROM monteurs m ORDER BY m.actief DESC, m.volgorde, m.naam');
        json(array_map(fn ($m) => [
            'id' => (int) $m['id'], 'naam' => $m['naam'], 'token' => $m['token'],
            'actief' => (bool) $m['actief'], 'volgorde' => (int) $m['volgorde'], 'apparaten' => (int) $m['apparaten'],
        ], $lijst));
    }

    if (route('POST', '/api/monteurs') !== null) {
        alleenPlanner();
        $naam = trim((string) (body()['naam'] ?? ''));
        if ($naam === '') {
            fout('Naam is verplicht');
        }
        $volgorde = (int) rij('SELECT COALESCE(MAX(volgorde), 0) + 1 AS v FROM monteurs')['v'];
        voerUit('INSERT INTO monteurs (naam, token, volgorde) VALUES (?, ?, ?)', [$naam, nieuwToken(), $volgorde]);
        json(['id' => (int) db()->lastInsertId()]);
    }

    if (($g = route('PATCH', '/api/monteurs/(\d+)')) !== null) {
        alleenPlanner();
        $m = rij('SELECT * FROM monteurs WHERE id = ?', [$g[0]]);
        if (!$m) {
            fout('Onbekende monteur', 404);
        }
        $b = body();
        $naam = trim((string) ($b['naam'] ?? $m['naam'])) ?: $m['naam'];
        $actief = array_key_exists('actief', $b) ? (bool) $b['actief'] : (bool) $m['actief'];
        $volgorde = array_key_exists('volgorde', $b) ? (int) $b['volgorde'] : (int) $m['volgorde'];
        voerUit('UPDATE monteurs SET naam = ?, actief = ?, volgorde = ? WHERE id = ?', [$naam, $actief ? 1 : 0, $volgorde, $m['id']]);
        json(['ok' => true]);
    }

    if (($g = route('POST', '/api/monteurs/(\d+)/nieuwe-link')) !== null) {
        alleenPlanner();
        // Oude link werkt daarna niet meer; meldingen op oude apparaten stoppen ook.
        voerUit('UPDATE monteurs SET token = ? WHERE id = ?', [nieuwToken(), $g[0]]);
        voerUit('DELETE FROM push_abonnementen WHERE monteur_id = ?', [$g[0]]);
        json(['ok' => true]);
    }

    if (($g = route('DELETE', '/api/monteurs/(\d+)')) !== null) {
        alleenPlanner();
        voerUit('DELETE FROM monteurs WHERE id = ?', [$g[0]]);
        json(['ok' => true]);
    }

    // ---------- Planner: planning ----------
    if (($g = route('GET', '/api/planning/([^/]+)')) !== null) {
        alleenPlanner();
        if (!isDatum($g[0])) {
            fout('Ongeldige datum');
        }
        json(dagplanning($g[0]));
    }

    if (($g = route('PUT', '/api/mededeling/([^/]+)')) !== null) {
        alleenPlanner();
        if (!isDatum($g[0])) {
            fout('Ongeldige datum');
        }
        $tekst = trim((string) (body()['tekst'] ?? ''));
        if ($tekst !== '') {
            voerUit('INSERT INTO mededelingen (datum, tekst) VALUES (?, ?) ON CONFLICT(datum) DO UPDATE SET tekst = excluded.tekst', [$g[0], $tekst]);
        } else {
            voerUit('DELETE FROM mededelingen WHERE datum = ?', [$g[0]]);
        }
        json(['ok' => true]);
    }

    if (route('POST', '/api/klussen') !== null) {
        alleenPlanner();
        $k = body();
        if (!isDatum($k['datum'] ?? null) || empty($k['monteur_id'])) {
            fout('Datum en monteur zijn verplicht');
        }
        if (!rij('SELECT 1 FROM monteurs WHERE id = ?', [(int) $k['monteur_id']])) {
            fout('Onbekende monteur');
        }
        json(['id' => slaKlusOp($k)]);
    }

    if (($g = route('DELETE', '/api/klussen/(\d+)')) !== null) {
        alleenPlanner();
        voerUit('DELETE FROM klussen WHERE id = ?', [$g[0]]);
        json(['ok' => true]);
    }

    if (($g = route('POST', '/api/klussen/(\d+)/verplaats')) !== null) {
        alleenPlanner();
        $k = rij('SELECT * FROM klussen WHERE id = ?', [$g[0]]);
        if (!$k) {
            fout('Onbekende klus', 404);
        }
        $lijst = array_map('intval', array_column(
            rijen('SELECT id FROM klussen WHERE datum = ? AND monteur_id = ? ORDER BY volgorde, id', [$k['datum'], $k['monteur_id']]),
            'id'
        ));
        $i = array_search((int) $k['id'], $lijst, true);
        $j = $i + ((body()['richting'] ?? '') === 'omhoog' ? -1 : 1);
        if ($j >= 0 && $j < count($lijst)) {
            [$lijst[$i], $lijst[$j]] = [$lijst[$j], $lijst[$i]];
            transactie(function () use ($lijst) {
                foreach ($lijst as $n => $id) {
                    voerUit('UPDATE klussen SET volgorde = ? WHERE id = ?', [$n + 1, $id]);
                }
            });
        }
        json(['ok' => true]);
    }

    if (route('POST', '/api/kopieer') !== null) {
        alleenPlanner();
        $b = body();
        if (!isDatum($b['van'] ?? null) || !isDatum($b['naar'] ?? null)) {
            fout('Ongeldige datum');
        }
        json(['gekopieerd' => kopieerDag($b['van'], $b['naar'], empty($b['monteur_id']) ? null : (int) $b['monteur_id'])]);
    }

    if (route('POST', '/api/sorteer') !== null) {
        alleenPlanner();
        $b = body();
        if (!isDatum($b['datum'] ?? null) || empty($b['monteur_id'])) {
            fout('Datum en monteur zijn verplicht');
        }
        sorteerOpTijd($b['datum'], (int) $b['monteur_id']);
        json(['ok' => true]);
    }

    if (route('GET', '/api/klanten') !== null) {
        alleenPlanner();
        json(klanten());
    }

    if (($g = route('PUT', '/api/afwezig/([^/]+)/(\d+)')) !== null) {
        alleenPlanner();
        if (!isDatum($g[0])) {
            fout('Ongeldige datum');
        }
        $reden = kort(trim((string) (body()['reden'] ?? '')), 0, 60);
        if ($reden !== '') {
            voerUit('INSERT INTO afwezig (monteur_id, datum, reden) VALUES (?, ?, ?)
                     ON CONFLICT(monteur_id, datum) DO UPDATE SET reden = excluded.reden', [(int) $g[1], $g[0], $reden]);
        } else {
            voerUit('DELETE FROM afwezig WHERE monteur_id = ? AND datum = ?', [(int) $g[1], $g[0]]);
        }
        json(['ok' => true]);
    }

    // ---------- Afdrukken (printklare pagina; opslaan als PDF kan via het afdrukvenster) ----------
    if (($g = route('GET', '/api/afdruk/([^/]+)')) !== null) {
        if (!isIngelogd()) {
            http_response_code(401);
            header('Content-Type: text/plain; charset=utf-8');
            exit('Niet ingelogd. Log eerst in op de planning.');
        }
        if (!isDatum($g[0])) {
            fout('Ongeldige datum');
        }
        $indeling = array_values(array_filter(explode(',', (string) ($_GET['indeling'] ?? '')), fn ($s) => isset(INDELINGEN[$s])));
        header('Content-Type: text/html; charset=utf-8');
        echo maakAfdruk($g[0], $indeling ?: ['totaal'], empty($_GET['monteur']) ? null : (int) $_GET['monteur']);
        exit;
    }

    if (route('POST', '/api/melding') !== null) {
        alleenPlanner();
        $b = body();
        $datum = $b['datum'] ?? vandaag();
        if (!isDatum($datum)) {
            fout('Ongeldige datum');
        }
        json(['resultaat' => verstuurDagmeldingen($datum, empty($b['monteur_id']) ? null : (int) $b['monteur_id'], true)]);
    }

    // ---------- Ochtendmelding via Plesk "Geplande taak" ----------
    if (route('GET', '/api/cron/ochtendmelding') !== null) {
        if (!hash_equals(cronSleutel(), (string) ($_GET['sleutel'] ?? ''))) {
            fout('Onjuiste sleutel', 403);
        }
        json(verstuurOchtendmelding());
    }

    if (route('GET', '/api/cron-url') !== null) {
        alleenPlanner();
        $host = $_SERVER['HTTP_HOST'] ?? 'localhost';
        json(['url' => (isHttps() ? 'https' : 'http') . "://$host/api/cron/ochtendmelding?sleutel=" . cronSleutel()]);
    }

    // ---------- Monteur (via persoonlijke link) ----------
    if (preg_match('#^/api/m/([^/]+)(/.*)$#', $pad, $mg)) {
        $monteur = rij('SELECT * FROM monteurs WHERE token = ? AND actief = 1', [$mg[1]]);
        if (!$monteur) {
            fout('Deze link is niet (meer) geldig. Vraag de planning om een nieuwe.', 404);
        }
        $mid = (int) $monteur['id'];
        $sub = $mg[2];

        if ($methode === 'GET' && $sub === '/planning') {
            $datum = isDatum($_GET['datum'] ?? null) ? $_GET['datum'] : vandaag();
            $plan = dagplanning($datum, $mid);
            json([
                'datum' => $datum,
                'vandaag' => vandaag(),
                'naam' => $monteur['naam'],
                'mededeling' => $plan['mededeling'],
                'klussen' => $plan['monteurs'][0]['klussen'] ?? [],
                'afwezig' => $plan['monteurs'][0]['afwezig'] ?? null,
                'meldingTijd' => config('melding_tijd'),
            ]);
        }

        if ($methode === 'POST' && preg_match('#^/klus/(\d+)$#', $sub, $x)) {
            $n = voerUit('UPDATE klussen SET gedaan = ? WHERE id = ? AND monteur_id = ?', [empty(body()['gedaan']) ? 0 : 1, $x[1], $mid]);
            json(['ok' => $n > 0], $n ? 200 : 404);
        }

        if ($methode === 'POST' && preg_match('#^/klus/(\d+)/opmerking$#', $sub, $x)) {
            $tekst = kort(trim((string) (body()['tekst'] ?? '')), 0, 1000);
            $n = voerUit('UPDATE klussen SET opmerking_monteur = ? WHERE id = ? AND monteur_id = ?', [$tekst, $x[1], $mid]);
            // rowCount is 0 als de tekst niet veranderde; dan alleen controleren of de klus van deze monteur is.
            $ok = $n > 0 || rij('SELECT 1 FROM klussen WHERE id = ? AND monteur_id = ?', [$x[1], $mid]);
            json(['ok' => (bool) $ok], $ok ? 200 : 404);
        }

        if ($methode === 'POST' && preg_match('#^/onderdeel/(\d+)$#', $sub, $x)) {
            $n = voerUit(
                'UPDATE onderdelen SET ingeladen = ? WHERE id = ? AND klus_id IN (SELECT id FROM klussen WHERE monteur_id = ?)',
                [empty(body()['ingeladen']) ? 0 : 1, $x[1], $mid]
            );
            json(['ok' => $n > 0], $n ? 200 : 404);
        }

        if ($methode === 'GET' && $sub === '/vapid') {
            json(['sleutel' => vapidPublicKey()]);
        }

        if ($methode === 'POST' && $sub === '/push') {
            $s = body();
            if (empty($s['endpoint']) || empty($s['keys']['p256dh']) || empty($s['keys']['auth'])
                || !preg_match('#^https://#', (string) $s['endpoint'])) {
                fout('Ongeldig abonnement');
            }
            voerUit(
                'INSERT INTO push_abonnementen (monteur_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
                 ON CONFLICT(endpoint) DO UPDATE SET monteur_id = excluded.monteur_id, p256dh = excluded.p256dh, auth = excluded.auth',
                [$mid, $s['endpoint'], $s['keys']['p256dh'], $s['keys']['auth']]
            );
            json(['ok' => true]);
        }

        if ($methode === 'POST' && $sub === '/push/test') {
            $r = verstuurDagmeldingen(vandaag(), $mid);
            json(['verstuurd' => $r[0]['verstuurd'] ?? 0]);
        }
    }

    // Persoonlijk manifest, zodat "Zet op beginscherm" de eigen link opent.
    if (($g = route('GET', '/m/([^/]+)/manifest\.webmanifest')) !== null) {
        $m = rij('SELECT naam FROM monteurs WHERE token = ?', [$g[0]]);
        if (!$m) {
            http_response_code(404);
            exit;
        }
        header('Content-Type: application/manifest+json; charset=utf-8');
        echo json_encode([
            'name' => "Dagplanning – {$m['naam']}",
            'short_name' => 'Dagplanning',
            'start_url' => "/m/{$g[0]}",
            'scope' => '/',
            'display' => 'standalone',
            'background_color' => '#f4f4f1',
            'theme_color' => '#fdc600',
            'icons' => [
                ['src' => '/icons/hevotec-192.png', 'sizes' => '192x192', 'type' => 'image/png'],
                ['src' => '/icons/hevotec-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'any maskable'],
            ],
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    fout('Niet gevonden', 404);
} catch (Throwable $e) {
    error_log('Dagplanning: ' . $e);
    fout('Er ging iets mis op de server', 500);
}
