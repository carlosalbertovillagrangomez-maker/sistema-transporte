<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

ini_set('display_errors','0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

// Keep this directory outside the domain document root. Never allow request parameters to select it.
$private=dirname(__DIR__) . '/private';
$server=dirname(__DIR__) . '/server';
foreach (['Support','Http','Config','GoogleCredentials','Firestore','FirebaseIdentity','Consent','Webhook','CloudflareQueue','DispatchPilot','DispatchAutomation','Sheets'] as $name) { require "$server/$name.php"; }

function reply(int $status, array|string|null $result): never
{
    http_response_code($status);
    if (is_array($result)) { header('Content-Type: application/json; charset=utf-8'); echo jsonEncode($result); }
    elseif (is_string($result)) { header('Content-Type: text/plain; charset=utf-8'); echo $result; }
    exit;
}
function readBody(int $max): string
{
    requireThat((int)($_SERVER['CONTENT_LENGTH'] ?? 0)<=$max,413,'Solicitud demasiado grande');
    $body=file_get_contents('php://input',false,null,0,$max+1);
    requireThat(is_string($body) && strlen($body)<=$max,413,'Solicitud demasiado grande');
    return $body;
}

try {
    $path=parse_url($_SERVER['REQUEST_URI'] ?? '/',PHP_URL_PATH);
    $method=$_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($path==='/api/whatsapp/health' && $method==='GET') {
        reply(200,['ready'=>true,'runtime'=>'neubox-php','outbound'=>false]);
    }
    if (in_array($path,['/api/sheets/leer-publico','/api/sheets/leer-libro'],true)) {
        requireThat($method==='GET',405,'Método no permitido');
        $xlsx=$path==='/api/sheets/leer-libro';
        $sheet=(new Sheets())->export($_GET,$xlsx);
        if (!$xlsx) { reply(200,['csv'=>$sheet]); }
        header('Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        echo $sheet;
        exit;
    }
    requireThat(in_array($path,['/api/whatsapp/sync','/api/whatsapp/consent','/api/whatsapp/webhook'],true),404,'Ruta API inexistente');
    if ($path==='/api/whatsapp/sync') {
        // Cross-platform clients use the same PHP backend and present the same Firebase ID token.
        $origin=$_SERVER['HTTP_ORIGIN'] ?? '';
        if ($origin!=='') {
            $origins=['https://qa-despachador.triplogix.org','https://www.qa-despachador.triplogix.org',
                'https://sistema-transporte-seven.vercel.app','https://localhost','http://localhost','capacitor://localhost'];
            requireThat(in_array($origin,$origins,true),403,'Origen no autorizado');
            header('Access-Control-Allow-Origin: '.$origin);
            header('Vary: Origin');
            header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
            header('Access-Control-Allow-Headers: Authorization, Content-Type');
        }
        if ($method==='OPTIONS') { reply(204,null); }
    }
    if ($path==='/api/whatsapp/consent') {
        header('Access-Control-Allow-Origin: *');
        header('Access-Control-Allow-Methods: POST, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type');
        if ($method==='OPTIONS') { reply(204,null); }
    }
    if ($path==='/api/whatsapp/sync' && $method==='GET') {
        if (($_GET['demo'] ?? '')==='1') {
            $events=['servicio_programado'=>4,'conductor_asignado'=>5,'conductor_en_camino'=>2,'conductor_en_punto'=>2,
                'cambio_horario'=>3,'servicio_cancelado'=>3,'ruta_asignada'=>3,'recordatorio_viaje'=>4];
            $examples=[];
            foreach ($events as $name=>$count) { $examples[]=['template'=>'triplogix_'.$name,'parameters'=>$count]; }
            reply(200,['mode'=>'synthetic','sent'=>0,'demo'=>$examples]);
        }
        if (($_GET['check'] ?? '')!=='1') { reply(200,['status'=>'disabled','sent'=>0]); }
        $settings=Config::load($private,$_SERVER['DOCUMENT_ROOT']);
        $firebaseMode='none';
        try { $firebaseMode=(new GoogleCredentials($settings,new CurlTransport()))->mode(); } catch (ApiError) {}
        $firebase=$firebaseMode!=='none';
        $meta=$settings->secret('metaAccessToken')!=='';
        $hook=$settings->secret('metaAppSecret')!=='' && $settings->secret('webhookVerifyToken')!=='';
        $automationPolicy=$firebaseMode==='service_account' ? DispatchAutomation::policy($settings) : null;
        reply(200,['configured'=>$firebase&&$meta&&$hook,'metaConfigured'=>$meta,'firebaseConfigured'=>$firebase,
            'firebaseMode'=>$firebaseMode,'webhookConfigured'=>$hook,'history'=>$firebase,
            'pilot'=>$firebaseMode==='service_account' && DispatchPilot::available($settings),'live'=>false,
            'automation'=>$automationPolicy!==null,
            'automationDailyLimit'=>$automationPolicy['maxDailyMessages'] ?? null,
            'cloudflareQueueConfigured'=>CloudflareQueue::configured($settings),
            'cloudflareQueueHealthy'=>CloudflareQueue::healthy($settings)]);
    }
    $settings=Config::load($private,$_SERVER['DOCUMENT_ROOT']);
    $transport=new CurlTransport(); $credentials=new GoogleCredentials($settings,$transport); $repo=new Firestore($transport,$credentials);
    if ($path==='/api/whatsapp/webhook') {
        $webhook=new Webhook($settings,$repo);
        if ($method==='GET') { reply(200,$webhook->challenge($_GET)); }
        requireThat($method==='POST',405,'Método no permitido');
        $webhook->receive(readBody(1048576),$_SERVER['HTTP_X_HUB_SIGNATURE_256'] ?? '');
        reply(200,'OK');
    }
    requireThat($method==='POST',405,'Método no permitido');
    if ($path==='/api/whatsapp/consent') {
        requireThat($settings->enabled('receipts') && $settings->enabled('captureConsent'),503,'Captura de consentimiento desactivada');
        reply(200,(new ConsentState($repo))->check(jsonObject(readBody(1024))));
    }
    $session=($_GET['session'] ?? '')==='1';
    $history=($_GET['history'] ?? '')==='1';
    requireThat($session || $history || DispatchPilot::available($settings) || DispatchAutomation::policy($settings)!==null,409,'Envíos reales desactivados');
    $identity=(new FirebaseIdentity($transport,$credentials,$settings))->verify($_SERVER['HTTP_AUTHORIZATION'] ?? '');
    if ($session) {
        reply(200,['verified'=>true,'role'=>'dispatcher','companyCount'=>count($identity['companies'])]);
    }
    $query=jsonObject(readBody(1024)); $route=$query['routeId'] ?? null;
    if (!$history) {
        requireThat($credentials->mode()==='service_account',503,'Se requiere la cuenta de servicio renovable');
        if (($query['action'] ?? null)==='autoDispatch') { reply(200,(new DispatchAutomation($settings,$repo,$transport))->run($identity,$query)); }
        reply(200,(new DispatchPilot($settings,$repo,$transport))->run($identity,$query));
    }
    requireThat(($query['action'] ?? '')==='history' && is_string($route) && preg_match('/^[A-Za-z0-9_-]{10,128}$/D',$route)===1,
        400,'Solicitud inválida');
    $fields=array_flip(['event','recipientType','recipientSuffix','status','attempts','createdAt','acceptedAt','sentAt','deliveredAt','readAt','failedAt']);
    $items=[];
    foreach ($repo->find(LEDGER,'routeId',$route) as $doc) {
        if (in_array($doc->data['companyId'] ?? null,$identity['companies'],true)) {
            $item=array_intersect_key($doc->data,$fields);
            $item['errorCode']=$doc->data['deliveryErrorCode'] ?? $doc->data['errorCode'] ?? null;
            $items[]=$item;
        }
    }
    reply(200,['records'=>$items,'limitReached'=>count($items)===100]);
} catch (ApiError $error) {
    reply($error->status,['error'=>$error->getMessage()]);
} catch (\Throwable) {
    reply(503,['error'=>'Servicio no disponible']);
}
