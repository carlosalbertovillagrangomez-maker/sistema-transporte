<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

// CLI-only provisioning; no Meta message send, no scans, and no automatic renewals.
function qaActivationPlan(Config $config,Repository $repo,Transport $http,array $expected): array
{
    $scope=Config::privateJson($config->privatePath('whatsapp-pilot.json'));
    $route=$expected['routeId']; $company=$expected['companyId']; $hash=$expected['phoneHash'];
    requireThat(DispatchPilot::routeId($route)&&DispatchPilot::routeId($company)
        &&preg_match('/^[a-f0-9]{64}$/D',$hash)===1,409,'Identidad de piloto no válida');
    requireThat(($scope['routeId']??null)===$route&&($scope['companyId']??null)===$company,409,'El archivo piloto no coincide');
    $companyDoc=$repo->get('clientes',$company,false)?->data;
    requireThat(($companyDoc['type']??null)==='Empresa'&&($companyDoc['name']??null)===$expected['companyName'],409,'Empresa no coincide');
    requireThat(!$repo->get(BLOCKS,$hash,false),409,'El destinatario tiene una baja de WhatsApp');
    $sender=new DispatchPilot($config,$repo,$http);
    $writes=[]; $checks=[];
    foreach (['passenger'=>DispatchPilot::EVENT,'driver'=>DispatchPilot::DRIVER_EVENT] as $role=>$event) {
        $e=$expected['roles'][$role];
        $notice=$scope['notices'][$event]??[];
        $messageId=$notice['messageId']??null;
        requireThat(($notice['recipientHash']??null)===$hash&&is_string($messageId)
            &&preg_match('/^[a-f0-9]{64}$/D',$messageId)===1,409,'Aviso piloto no coincide');
        $ledger=$repo->get(LEDGER,$messageId,false)?->data;
        requireThat(($ledger['routeId']??null)===$route&&($ledger['companyId']??null)===$company
            &&($ledger['event']??null)===$event&&($ledger['recipientType']??null)===$role
            &&($ledger['recipientHash']??null)===$hash&&($ledger['recipientSuffix']??null)===$expected['suffix']
            &&in_array($ledger['status']??null,['accepted','sent','delivered','read'],true)
            &&is_string($ledger['wamid']??null)&&str_starts_with($ledger['wamid'],'wamid.'),409,'Entrega piloto no confirmada en historial');
        $receipt=$repo->get(CONTROLS,$e['receiptId'],false)?->data;
        $subject=$repo->get(CONTROLS,consentSubject($role,$hash),false)?->data;
        requireThat(is_array($receipt)&&is_array($subject)&&($receipt['active']??null)===true&&($subject['active']??null)===true
            &&($receipt['role']??null)===$role&&($subject['role']??null)===$role
            &&($receipt['phoneHash']??null)===$hash&&($subject['phoneHash']??null)===$hash
            &&($receipt['version']??null)===1&&($subject['version']??null)===1
            &&($receipt['at']??null)===($subject['at']??null)&&is_int($subject['at'])&&$subject['at']>0&&$subject['at']<=nowMillis()
            &&is_string($receipt['eventId']??null)&&preg_match('/^[a-f0-9]{64}$/D',$receipt['eventId'])===1
            &&($subject['eventId']??null)===$receipt['eventId'],409,'Consentimiento vigente no coincide');
        $candidate=$sender->automaticCandidate($route,$company,$hash,$event,$role);
        requireThat($candidate!==null&&$candidate['id']===$messageId&&$candidate['consentEvent']===$receipt['eventId']
            &&($candidate['body']['template']['components'][0]['parameters'][0]['text']??null)===$e['recordName'],409,'La ruta o el contacto del piloto cambió');
        $bindingId='auto_contact_'.digest(jsonEncode([$company,$role,$hash]));
        $fields=['active'=>true,'companyId'=>$company,'role'=>$role,'phoneHash'=>$hash,'recordName'=>$e['recordName'],
            'displayName'=>$expected['displayName'],'consentEvent'=>$receipt['eventId']];
        requireThat(is_string($fields['displayName'])&&trim($fields['displayName'])!==''&&!str_contains($fields['displayName'],'@'),409,'Nombre para aviso no válido');
        $existing=$repo->get(CONTROLS,$bindingId,false);
        if ($existing) {
            foreach ($fields as $key=>$value) { requireThat(array_key_exists($key,$existing->data)&&$existing->data[$key]===$value,409,'Existe una vinculación diferente; no se modifica'); }
        } else { $writes[]=['collection'=>CONTROLS,'id'=>$bindingId,'version'=>null,'fields'=>$fields]; }
        $checks[]=$role;
    }
    requireThat(count($checks)===2,409,'No se verificaron las dos funciones');
    return $writes;
}

function qaCors(): void
{
    $url='https://qa-despachador.triplogix.org/api/whatsapp/sync?check=1';
    foreach (['https://sistema-transporte-seven.vercel.app','https://localhost','capacitor://localhost'] as $origin) {
        foreach (['GET','OPTIONS'] as $method) {
            $responseHeaders=[]; $received='';
            $headers=['Origin: '.$origin,'Cache-Control: no-cache'];
            if ($method==='OPTIONS') { $headers[]='Access-Control-Request-Method: POST'; $headers[]='Access-Control-Request-Headers: authorization,content-type'; }
            $h=curl_init($url);
            curl_setopt_array($h,[CURLOPT_CUSTOMREQUEST=>$method,CURLOPT_HTTPHEADER=>$headers,
                CURLOPT_CONNECTTIMEOUT=>6,CURLOPT_TIMEOUT=>12,CURLOPT_FOLLOWLOCATION=>false,
                CURLOPT_SSL_VERIFYPEER=>true,CURLOPT_SSL_VERIFYHOST=>2,CURLOPT_PROTOCOLS=>CURLPROTO_HTTPS,
                CURLOPT_HEADERFUNCTION=>static function ($ch,string $line) use (&$responseHeaders): int {
                    if(str_contains($line,':')) { [$k,$v]=explode(':',$line,2); $responseHeaders[strtolower(trim($k))]=trim($v); }
                    return strlen($line);
                },
                CURLOPT_WRITEFUNCTION=>static function($ch,string $chunk) use (&$received): int {
                    if (strlen($received)+strlen($chunk)>8192) { return 0; } $received.=$chunk; return strlen($chunk);
                }]);
            try {
                $ok=curl_exec($h); $status=curl_getinfo($h,CURLINFO_RESPONSE_CODE);
                requireThat($ok!==false&&$status===($method==='GET'?200:204)
                    &&($responseHeaders['access-control-allow-origin']??null)===$origin,503,'CORS no verificado: '.$origin.' '.$method.' HTTP '.(int)$status);
                if ($method==='GET') {
                    $state=jsonObject($received);
                    requireThat(($state['configured']??null)===true&&($state['cloudflareQueueHealthy']??null)===true
                        &&($state['pilot']??null)===true&&($state['automation']??null)===false&&($state['live']??null)===false,
                        503,'Servidor QA no está en el estado esperado');
                } else {
                    $methods=strtolower($responseHeaders['access-control-allow-methods']??'');
                    $allowed=strtolower($responseHeaders['access-control-allow-headers']??'');
                    requireThat(str_contains($methods,'post')&&str_contains($allowed,'authorization')&&str_contains($allowed,'content-type'),
                        503,'Preflight no confirmó los encabezados requeridos');
                }
            } finally { curl_close($h); }
        }
    }
}

function qaActivate(array $expected): void
{
    if (PHP_SAPI!=='cli'||($_SERVER['argv'][1]??'')!=='--activar') { throw new \RuntimeException('CLI required'); }
    $private=__DIR__; $base=dirname($private); $server=$base.'/server';
    if (basename($private)!=='private'||basename($base)!=='triplogix-wa-qa'||is_link($private)) { throw new \RuntimeException('Invalid installation path'); }
    foreach (['Support','Http','Config','GoogleCredentials','Firestore','Consent','Webhook','CloudflareQueue','DispatchPilot','DispatchAutomation'] as $name) {
        require_once "$server/$name.php";
    }
    $config=Config::load($private,$base.'/public');
    $settingsPath=$config->privatePath('settings.json');
    $policyPath=$config->privatePath('whatsapp-automation.json');
    $marker=$config->privatePath('automation-qa-once.json');
    $lockPath=$config->privatePath('automation-qa-once.lock');
    requireThat(!is_link($lockPath)&&!is_link($marker)&&!is_link($policyPath),503,'Ruta privada insegura');
    umask(0077);
    $lock=fopen($lockPath,'c');
    requireThat(is_resource($lock),503,'No se pudo abrir bloqueo');
    try {
        requireThat(flock($lock,LOCK_EX|LOCK_NB),503,'Hay otra tarea ejecutándose');
        if (is_file($marker)) {
            $m=Config::privateJson($marker);
            echo (($m['state']??null)==='enabled'?'YA ACTIVADO':'REVISAR ACTIVACION ANTERIOR').PHP_EOL;
            echo 'Automatizacion actual: '.(DispatchAutomation::policy($config)!==null?'true':'false').PHP_EOL;
            echo 'No se modifica ni renueva la politica; elimina el cron.'.PHP_EOL;
            return;
        }
        requireThat(!$config->enabled('automationSend')&&!is_file($policyPath),409,'Ya existe una politica o activacion; no se reemplaza');
        requireThat(DispatchPilot::available($config)&&$config->enabled('captureConsent')&&CloudflareQueue::healthy($config),
            503,'El piloto, consentimiento o cola no estan disponibles');
        $http=new CurlTransport(); $credentials=new GoogleCredentials($config,$http);
        requireThat($credentials->mode()==='service_account',503,'Identidad de Firebase no renovable');
        $repo=new Firestore($http,$credentials);
        qaCors();
        echo "CORS VERCEL Y APK: OK\n";
        $writes=qaActivationPlan($config,$repo,$http,$expected);
        echo "PILOTO Y DOS CONSENTIMIENTOS: OK\n";
        // The marker is written before any provisioning: retries can never reactivate or renew automatically.
        writePrivate($marker,jsonEncode(['state'=>'started','at'=>timestamp()]));
        if ($writes) { $repo->commit($writes); }
        // A second read verifies the protected roster, consent, and original pilot just before activation.
        requireThat(qaActivationPlan($config,$repo,$http,$expected)===[],409,'No se confirmaron las vinculaciones');
        $now=time();
        $policy=['startAt'=>gmdate('Y-m-d\TH:i:s\Z',$now),'expiresAt'=>gmdate('Y-m-d\TH:i:s\Z',$now+7*86400),
            'companyIds'=>[$expected['companyId']],'maxDailyMessages'=>10];
        writePrivate($policyPath,jsonEncode($policy));
        // Merge only the feature flag; keep every existing credential and setting.
        $settings=Config::privateJson($settingsPath);
        requireThat(($settings['automationSend']??false)===false,409,'El modo automatico cambio durante la preparacion');
        $settings['automationSend']=true;
        requireThat(DispatchAutomation::policy(new Config($private,$settings))!==null,503,'Politica de activacion no valida');
        writePrivate($settingsPath,jsonEncode($settings));
        writePrivate($marker,jsonEncode(['state'=>'enabled','at'=>timestamp(),'expiresAt'=>$policy['expiresAt']]));
        echo "ACTIVACION QA: OK\n";
        echo "EMPRESA: ".$expected['companyName']."\n";
        echo "DESTINATARIOS: 1 numero verificado, 2 roles\n";
        echo "LIMITE: 10 intentos automaticos diarios\n";
        echo "CADUCIDAD UTC: ".$policy['expiresAt']."\n";
        echo "MENSAJES ENVIADOS POR ESTE SCRIPT: 0\n";
        echo "Elimina el cron temporal.\n";
    } finally { fclose($lock); }
}

// The distributed private file supplies the verified pilot scope here.
// The generic source is safe to test with synthetic identities.
if (realpath($_SERVER['SCRIPT_FILENAME']??'')===__FILE__) {
    if (PHP_SAPI!=='cli') { http_response_code(404); exit; }
    ini_set('display_errors','0');
    try {
        $expected=json_decode(<<<'QA_SCOPE'
__PERSONALIZED_SCOPE__
QA_SCOPE
        ,true,32,JSON_THROW_ON_ERROR);
        qaActivate($expected);
    } catch (\Throwable $error) {
        // Only internally defined ApiError messages, never raw provider responses or secrets.
        echo "ACTIVACION DETENIDA: ".($error instanceof ApiError?$error->getMessage():'Error de ejecucion seguro').PHP_EOL;
        echo "No repetir una activacion con resultado incierto sin revisar el estado.\n";
        exit(1);
    }
}
