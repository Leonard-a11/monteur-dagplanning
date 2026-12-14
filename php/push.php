<?php
// Web Push (RFC 8030/8291/8292) in pure PHP: VAPID-ondertekening (ES256) en
// aes128gcm-versleuteling met alleen de openssl-extensie. Geen Composer nodig.

declare(strict_types=1);

require_once __DIR__ . '/db.php';

// SubjectPublicKeyInfo-kop voor een ongecomprimeerde P-256-sleutel (gevolgd door 65 bytes).
const P256_SPKI_KOP = '3059301306072a8648ce3d020106082a8648ce3d030107034200';

function p256PubNaarPem(string $ruw): string
{
    $der = hex2bin(P256_SPKI_KOP) . $ruw;
    return "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
}

/** @return array{0: OpenSSLAsymmetricKey, 1: string} privésleutel en ruwe publieke sleutel (65 bytes) */
function nieuwP256(): array
{
    $sleutel = openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
    if (!$sleutel) {
        throw new RuntimeException('Kon geen EC-sleutel maken: ' . openssl_error_string());
    }
    $ec = openssl_pkey_get_details($sleutel)['ec'];
    $pub = "\x04" . str_pad($ec['x'], 32, "\0", STR_PAD_LEFT) . str_pad($ec['y'], 32, "\0", STR_PAD_LEFT);
    return [$sleutel, $pub];
}

/** VAPID-sleutels: bij de eerste keer aangemaakt en in de database bewaard. */
function vapid(): array
{
    static $v = null;
    if ($v) {
        return $v;
    }
    $json = instelling('vapid_php', function () {
        [$sleutel, $pub] = nieuwP256();
        openssl_pkey_export($sleutel, $pem);
        return json_encode(['publicKey' => base64url($pub), 'privatePem' => $pem]);
    });
    return $v = json_decode($json, true);
}

function vapidPublicKey(): string
{
    return vapid()['publicKey'];
}

/** DER-handtekening (SEQUENCE van twee INTEGERs) naar ruwe r||s van 64 bytes. */
function derNaarRuw(string $der): string
{
    $pos = 2;
    if (ord($der[1]) & 0x80) {
        $pos += ord($der[1]) & 0x7f;
    }
    $uit = '';
    for ($i = 0; $i < 2; $i++) {
        $pos++; // 0x02
        $len = ord($der[$pos++]);
        $int = substr($der, $pos, $len);
        $pos += $len;
        $int = ltrim($int, "\0");
        $uit .= str_pad($int, 32, "\0", STR_PAD_LEFT);
    }
    return $uit;
}

function vapidJwt(string $endpoint): string
{
    $u = parse_url($endpoint);
    $aud = $u['scheme'] . '://' . $u['host'] . (isset($u['port']) ? ':' . $u['port'] : '');
    $kop = base64url(json_encode(['typ' => 'JWT', 'alg' => 'ES256']));
    $claims = base64url(json_encode([
        'aud' => $aud,
        'exp' => time() + 12 * 3600,
        'sub' => (string) config('vapid_contact'),
    ], JSON_UNESCAPED_SLASHES));
    $data = "$kop.$claims";
    if (!openssl_sign($data, $der, vapid()['privatePem'], OPENSSL_ALGO_SHA256)) {
        throw new RuntimeException('Ondertekenen mislukt: ' . openssl_error_string());
    }
    return $data . '.' . base64url(derNaarRuw($der));
}

/** Versleutelt $payload voor één abonnement (RFC 8291, aes128gcm). */
function versleutel(string $payload, string $p256dh, string $auth, ?string $salt = null, ?array $eigen = null): string
{
    $uaPub = base64urlDecode($p256dh);
    $authGeheim = base64urlDecode($auth);
    if (strlen($uaPub) !== 65 || strlen($authGeheim) < 16) {
        throw new InvalidArgumentException('Ongeldige sleutels in abonnement');
    }
    [$asPriv, $asPub] = $eigen ?? nieuwP256();
    $ecdh = openssl_pkey_derive(openssl_pkey_get_public(p256PubNaarPem($uaPub)), $asPriv, 32);
    if ($ecdh === false) {
        throw new RuntimeException('ECDH mislukt: ' . openssl_error_string());
    }
    $ikm = hash_hkdf('sha256', $ecdh, 32, "WebPush: info\0" . $uaPub . $asPub, $authGeheim);
    $salt ??= random_bytes(16);
    $cek = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
    $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);
    $versleuteld = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag);
    return $salt . pack('N', 4096) . chr(65) . $asPub . $versleuteld . $tag;
}

/** @return int HTTP-statuscode van de pushdienst (0 bij netwerkfout) */
function stuurPush(array $abo, array $payload): int
{
    $body = versleutel(json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $abo['p256dh'], $abo['auth']);
    $ch = curl_init($abo['endpoint']);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $body,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/octet-stream',
            'Content-Encoding: aes128gcm',
            'TTL: ' . (6 * 3600),
            'Urgency: high',
            'Authorization: vapid t=' . vapidJwt($abo['endpoint']) . ', k=' . vapidPublicKey(),
        ],
    ]);
    $antwoord = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    if ($status >= 300 || $antwoord === false) {
        error_log("Push mislukt ($status): " . ($antwoord === false ? curl_error($ch) : substr((string) $antwoord, 0, 300)));
    }
    curl_close($ch);
    return $status;
}

function stuurNaarMonteur(int $monteurId, array $payload): int
{
    $verstuurd = 0;
    foreach (rijen('SELECT * FROM push_abonnementen WHERE monteur_id = ?', [$monteurId]) as $a) {
        try {
            $status = stuurPush($a, $payload);
        } catch (Throwable $e) {
            error_log("Push naar monteur $monteurId mislukt: " . $e->getMessage());
            continue;
        }
        if ($status >= 200 && $status < 300) {
            $verstuurd++;
        } elseif ($status === 404 || $status === 410) {
            // Abonnement bestaat niet meer (app verwijderd / meldingen uitgezet).
            voerUit('DELETE FROM push_abonnementen WHERE id = ?', [$a['id']]);
        }
    }
    return $verstuurd;
}

/**
 * Stuur iedere monteur (of één monteur) een melding met de planning van $datum.
 * Monteurs zonder klussen op die dag krijgen niets, tenzij er een algemene mededeling is.
 */
function verstuurDagmeldingen(string $datum, ?int $monteurId = null, bool $gewijzigd = false): array
{
    $plan = dagplanning($datum, $monteurId);
    $resultaat = [];
    foreach ($plan['monteurs'] as $m) {
        if ($m['afwezig']) {
            continue; // vrij/ziek: geen melding
        }
        if (!$m['klussen'] && !$plan['mededeling']) {
            continue;
        }
        $aantalK = count($m['klussen']);
        $aantalO = array_sum(array_map(fn ($k) => count($k['onderdelen']), $m['klussen']));
        $delen = [];
        if ($aantalK) {
            $delen[] = "$aantalK " . ($aantalK === 1 ? 'klus' : 'klussen');
        }
        if ($aantalO) {
            $delen[] = "$aantalO " . ($aantalO === 1 ? 'onderdeel' : 'onderdelen') . ' meenemen';
        }
        $eerste = $m['klussen'][0] ?? null;
        $regels = [$delen ? implode(', ', $delen) : 'Geen klussen gepland'];
        if ($eerste) {
            $regels[] = 'Eerste: ' . implode(' – ', array_filter([tijdTekst($eerste), $eerste['klant'] ?: $eerste['adres']]));
        }
        if ($plan['mededeling']) {
            $regels[] = '📢 ' . $plan['mededeling'];
        }
        $token = rij('SELECT token FROM monteurs WHERE id = ?', [$m['id']])['token'];
        $verstuurd = stuurNaarMonteur($m['id'], [
            'url' => "/m/$token",
            'title' => $gewijzigd ? "Planning gewijzigd, {$m['naam']}" : "Goedemorgen {$m['naam']}",
            'body' => implode("\n", $regels),
            'tag' => "planning-$datum",
            'datum' => $datum,
        ]);
        $resultaat[] = ['monteur' => $m['naam'], 'verstuurd' => $verstuurd];
    }
    return $resultaat;
}

/** De dagelijkse ochtendmelding: hooguit één keer per dag. */
function verstuurOchtendmelding(): array
{
    $datum = vandaag();
    $claim = voerUit(
        "INSERT INTO instellingen (sleutel, waarde) VALUES ('laatste_ochtendmelding', ?)
         ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde WHERE waarde <> excluded.waarde",
        [$datum]
    );
    if (!$claim) {
        return ['datum' => $datum, 'overgeslagen' => 'vandaag al verstuurd'];
    }
    return ['datum' => $datum, 'resultaat' => verstuurDagmeldingen($datum)];
}
