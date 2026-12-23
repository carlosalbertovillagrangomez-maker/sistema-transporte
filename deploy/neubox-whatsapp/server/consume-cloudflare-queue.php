<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

if (PHP_SAPI!=='cli') { http_response_code(404); exit; }
ini_set('display_errors','0');
foreach (['Support','Http','Config','GoogleCredentials','Firestore','Consent','Webhook','CloudflareQueue'] as $name) { require __DIR__."/$name.php"; }
try {
    $config=Config::load(dirname(__DIR__).'/private',dirname(__DIR__).'/public');
    $http=new CurlTransport();
    $credentials=new GoogleCredentials($config,$http);
    requireThat($credentials->mode()==='service_account',503,'Se requiere la cuenta de servicio renovable');
    $repo=new Firestore($http,$credentials);
    $result=(new CloudflareQueue($config,$http,new Webhook($config,$repo)))->drain();
    echo jsonEncode($result).PHP_EOL;
    exit($result['healthy'] ? 0 : 1);
} catch (\Throwable) {
    // No tokens, payloads or provider response details in cron output.
    echo "{\"healthy\":false,\"error\":\"QUEUE_NOT_READY\"}\n";
    exit(1);
}
