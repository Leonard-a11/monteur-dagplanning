<?php
// TIJDELIJK: controle van de push-versleuteling. Wordt na de test weer verwijderd.
require_once __DIR__ . '/../php/push.php';
header('Content-Type: application/json');
$b = json_decode((string) file_get_contents('php://input'), true);
if (!$b) { http_response_code(400); exit; }
echo json_encode([
    'php' => PHP_VERSION,
    'body' => base64url(versleutel((string) $b['payload'], (string) $b['p256dh'], (string) $b['auth'])),
    'jwt' => vapidJwt('https://example.invalid/push/x'),
    'k' => vapidPublicKey(),
]);
