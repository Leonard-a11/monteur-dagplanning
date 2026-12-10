<?php
// TIJDELIJK: controle van de push-versleuteling. Wordt na de test weer verwijderd.
require_once __DIR__ . '/../php/push.php';
header('Content-Type: application/json');
$sleutel = instelling('cron_sleutel', fn () => base64url(random_bytes(18)));
if (!hash_equals($sleutel, (string) ($_GET['sleutel'] ?? ''))) { http_response_code(403); exit; }
$b = json_decode((string) file_get_contents('php://input'), true);
echo json_encode([
    'php' => PHP_VERSION,
    'body' => base64url(versleutel($b['payload'], $b['p256dh'], $b['auth'])),
    'jwt' => vapidJwt('https://fcm.googleapis.com/fcm/send/x'),
    'k' => vapidPublicKey(),
]);
