<?php
declare(strict_types=1);

// Serve the webhook through the existing handler without an Apache rewrite.
$_SERVER['REQUEST_URI'] = '/api/whatsapp/webhook';
require __DIR__ . '/index.php';
