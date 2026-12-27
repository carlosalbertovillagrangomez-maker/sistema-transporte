<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;
use RuntimeException;

foreach (['Support','Http','Config','GoogleCredentials','Firestore','Consent','Webhook','CloudflareQueue','DispatchPilot','DispatchAutomation'] as $name) { require __DIR__."/../server/$name.php"; }
function check(bool $valid, string $message): void { if (!$valid) { throw new RuntimeException($message); } }
final class FakeRepo implements Repository
{
    private array $docs=[];
    private int $version=0;
    public function get(string $collection,string $id,bool $required=true): ?Document { return $this->docs[$collection][$id] ?? null; }
    public function find(string $collection,string $field,string $value,int $limit=100): array
    {
        return array_slice(array_values(array_filter($this->docs[$collection] ?? [],static fn(Document $doc): bool=>($doc->data[$field] ?? null)===$value)),0,$limit);
    }
    public function commit(array $writes): void
    {
        foreach ($writes as $write) {
            ['collection'=>$collection,'id'=>$id,'fields'=>$fields,'version'=>$version]=$write;
            $before=$this->get($collection,$id,false);
            requireThat($before?->version===$version,409,'Conflicto');
        }
        foreach ($writes as $write) {
            ['collection'=>$collection,'id'=>$id,'fields'=>$fields]=$write;
            $before=$this->get($collection,$id,false);
            $this->docs[$collection][$id]=new Document($collection,$id,array_replace($before?->data??[],$fields),(string)++$this->version);
        }
    }
}
$fake=new FakeRepo();
$secret=str_repeat('C',32); $verify=str_repeat('V',32);
$config=new Config('/fixture',['receipts'=>true,'captureConsent'=>true,'metaAppSecret'=>$secret,'webhookVerifyToken'=>$verify]);
$hook=new Webhook($config,$fake);
check($hook->challenge(['hub_mode'=>'subscribe','hub_verify_token'=>$verify,'hub_challenge'=>'142424'])==='142424','Challenge');
try { $hook->receive('{}',''); throw new RuntimeException('Unsigned accepted'); } catch (ApiError $error) { check($error->status===403,'Unsigned rejected'); }
$code=str_repeat('a',32); $number='526140000009';
$body=['object'=>'whatsapp_business_account','entry'=>[['id'=>Config::WABA,'changes'=>[['field'=>'messages','value'=>[
    'metadata'=>['phone_number_id'=>Config::PHONE_ID],
    'messages'=>[['type'=>'text','from'=>$number,'timestamp'=>(string)time(),'id'=>'wamid.fixture',
        'text'=>['body'=>"Acepto recibir avisos operativos de TRIPLOGIX por WhatsApp como conductor. Código: $code"]]],
]]]]]];
function deliver(Webhook $hook,array $body,string $secret): void { $bytes=jsonEncode($body); $hook->receive($bytes,'sha256='.hash_hmac('sha256',$bytes,$secret)); }
$consent=new ConsentState($fake);
$lookup=['role'=>'driver','code'=>$code,'phoneHash'=>digest($number),'action'=>'status'];
check($consent->check($lookup)['state']==='pending','Starts pending');
deliver($hook,$body,$secret);
check($consent->check($lookup)['state']==='active','Verified opt in');
check($consent->check(array_replace($lookup,['phoneHash'=>digest('526140000008')]))['state']==='pending','Wrong number');
check($consent->check(array_replace($lookup,['action'=>'withdraw']))['state']==='inactive','Withdrawal');
deliver($hook,$body,$secret);
check($consent->check($lookup)['state']==='inactive','Duplicate must preserve withdrawal');
$sendId=str_repeat('b',64); createRecord($fake,LEDGER,$sendId,['status'=>'accepted','wamid'=>'wamid.delivery']);
$value=['metadata'=>['phone_number_id'=>Config::PHONE_ID],'statuses'=>[['status'=>'delivered','id'=>'wamid.delivery','timestamp'=>(string)time()]]];
$body['entry'][0]['changes'][0]['value']=$value;
deliver($hook,$body,$secret);
check($fake->get(LEDGER,$sendId)->data['status']==='delivered','Delivery');
$body['entry'][0]['changes'][0]['value']['statuses'][0]['status']='sent';
deliver($hook,$body,$secret);
check($fake->get(LEDGER,$sendId)->data['status']==='delivered','No downgrade');
echo "NEUBOX webhook and consent fixtures passed\n";

$folder=sys_get_temp_dir().'/triplogix-queue-test-'.bin2hex(random_bytes(8));
check(mkdir($folder,0700),'Private queue test directory');
try {
    $queueSettings=['accountId'=>str_repeat('a',32),'queueId'=>str_repeat('b',32),'apiToken'=>str_repeat('T',40)];
    writePrivate($folder.'/cloudflare-queue.json',jsonEncode($queueSettings));
    $config=new Config($folder,['receipts'=>true,'captureConsent'=>true,'metaAppSecret'=>$secret]);
    $repo=new FakeRepo(); $hook=new Webhook($config,$repo);
    $code=str_repeat('c',32); $phone='526140000010';
    $raw=jsonEncode(['object'=>'whatsapp_business_account','entry'=>[['id'=>Config::WABA,'changes'=>[['field'=>'messages','value'=>[
        'metadata'=>['phone_number_id'=>Config::PHONE_ID], 'messages'=>[['type'=>'text','from'=>$phone,'timestamp'=>(string)time(),
        'id'=>'wamid.queue-fixture','text'=>['body'=>"Acepto recibir avisos operativos de TRIPLOGIX por WhatsApp como pasajero. Código: $code"]]],
    ]]]]]]);
    $valid=jsonEncode(['version'=>1,'bodyBase64'=>base64_encode($raw),'signature'=>'sha256='.hash_hmac('sha256',$raw,$secret)]);
    $bad=jsonEncode(['version'=>1,'bodyBase64'=>base64_encode($raw),'signature'=>'sha256='.str_repeat('0',64)]);
    $http=new class($queueSettings) implements Transport {
        public array $pending=[]; public array $acks=[]; public array $retries=[];
        public function __construct(private readonly array $settings) {}
        public function send(string $method,string $url,array $headers=[],?string $body=null): array {
            check($method==='POST' && str_starts_with($url,'https://api.cloudflare.com/client/v4/accounts/'.$this->settings['accountId'].'/queues/'.$this->settings['queueId'].'/messages/'),'Fixed queue endpoint');
            check(in_array('Authorization: Bearer '.$this->settings['apiToken'],$headers,true),'Queue-scoped token');
            if (str_ends_with($url,'/pull')) {
                $result=['message_backlog_count'=>count($this->pending),'messages'=>$this->pending]; $this->pending=[];
            } else {
                $input=jsonObject($body); $this->acks=array_merge($this->acks,$input['acks']); $this->retries=array_merge($this->retries,$input['retries']);
                $result=['ackCount'=>count($input['acks']),'retryCount'=>count($input['retries'])];
            }
            return ['status'=>200,'body'=>jsonEncode(['success'=>true,'result'=>$result])];
        }
    };
    $queue=new CloudflareQueue($config,$http,$hook);
    $http->pending=[['lease_id'=>'valid-lease','body'=>$valid]];
    $result=$queue->drain();
    check($result['healthy'] && $result['processed']===1 && CloudflareQueue::healthy($config),'Queue consumed and zero backlog confirmed');
    check((new ConsentState($repo))->check(['action'=>'status','role'=>'passenger','code'=>$code,'phoneHash'=>digest($phone)])['state']==='active','Queue registered signed consent');
    check($http->acks===[['lease_id'=>'valid-lease']],'Acknowledged verified event');
    $http->pending=[['lease_id'=>'bad-lease','body'=>$bad]];
    $result=$queue->drain();
    check(!$result['healthy'] && $result['retry']===1 && !CloudflareQueue::healthy($config),'Invalid event leaves queue unhealthy');
    check($http->retries===[['lease_id'=>'bad-lease']],'Failed message retained for retry');
    writePrivate($folder.'/cloudflare-queue-status.json',jsonEncode(['account'=>$queueSettings['accountId'],'queue'=>$queueSettings['queueId'],'lastHealthyAt'=>time()-86400]));
    check($queue->drain()['gap'] && !CloudflareQueue::healthy($config),'Retention gap fails closed');
} finally {
    foreach (glob($folder.'/*') as $file) { unlink($file); }
    rmdir($folder);
}
echo "NEUBOX Cloudflare Queue fixtures passed\n";

$folder=sys_get_temp_dir().'/triplogix-google-test-'.bin2hex(random_bytes(8));
check(mkdir($folder,0700),'Private test directory');
try {
    $rsa=openssl_pkey_new(['private_key_bits'=>2048,'private_key_type'=>OPENSSL_KEYTYPE_RSA]);
    check($rsa!==false && openssl_pkey_export($rsa,$pem),'Generate synthetic key');
    $public=openssl_pkey_get_details($rsa)['key'];
    $transport=new class($public) implements Transport {
        public int $requests=0;
        public function __construct(private readonly string $public) {}
        public function send(string $method,string $url,array $headers=[],?string $body=null): array
        {
            $this->requests++;
            check($method==='POST' && $url==='https://oauth2.googleapis.com/token','Fixed OAuth endpoint');
            parse_str($body ?? '',$form);
            check($form['grant_type']==='urn:ietf:params:oauth:grant-type:jwt-bearer','JWT bearer grant');
            [$header,$claim,$signature]=explode('.',$form['assertion']);
            check(openssl_verify("$header.$claim",unbase64url($signature),$this->public,OPENSSL_ALGO_SHA256)===1,'Assertion signature');
            $claim=jsonObject(unbase64url($claim));
            check($claim['aud']===$url && $claim['exp']-$claim['iat']===300,'Bounded assertion');
            return ['status'=>200,'body'=>jsonEncode(['access_token'=>str_repeat('A',32),'token_type'=>'Bearer','expires_in'=>3600])];
        }
    };
    $config=new Config($folder,[]);
    $keyPath=$config->privatePath('google-service-account.json');
    $key=['type'=>'service_account','project_id'=>Config::PROJECT,
        'client_email'=>'triplogix-whatsapp@sistema-transporte-dec9d.iam.gserviceaccount.com',
        'token_uri'=>'https://oauth2.googleapis.com/token','private_key_id'=>str_repeat('b',40),'private_key'=>$pem];
    writePrivate($keyPath,jsonEncode($key));
    $credentials=new GoogleCredentials($config,$transport);
    check($credentials->mode()==='service_account' && $transport->requests===0,'Diagnostic never exchanges credentials');
    check($credentials->token()===str_repeat('A',32),'First token');
    check($credentials->token()===str_repeat('A',32) && $transport->requests===1,'Reuse cached token');
    clearstatcache();
    $cache=$config->privatePath('google-oauth-cache.json');
    check((fileperms($cache) & 0777)===0600,'Private OAuth cache');
    writePrivate($cache,jsonEncode(['key_id'=>$key['private_key_id'],'expires_at'=>time()-1,'access_token'=>str_repeat('X',32)]));
    check($credentials->token()===str_repeat('A',32) && $transport->requests===2,'Expired token renewed');
    writePrivate($keyPath,jsonEncode(array_replace($key,['client_email'=>'incorrect@sistema-transporte-dec9d.iam.gserviceaccount.com'])));
    try { $credentials->token(); throw new RuntimeException('Wrong account accepted'); }
    catch (ApiError $error) { check($error->status===503 && $transport->requests===2,'Wrong account rejected before Google'); }
} finally {
    foreach (glob($folder.'/*') as $file) { unlink($file); }
    rmdir($folder);
}
echo "NEUBOX Google credentials fixtures passed\n";

$folder=sys_get_temp_dir().'/triplogix-pilot-test-'.bin2hex(random_bytes(8));
check(mkdir($folder,0700),'Private pilot test directory');
try {
    $fixtureRepo=new FakeRepo();
    $routeId='ruta-ficticia-001'; $companyId='empresa-prueba-001'; $phone='526140000009';
    $phoneHash=digest($phone); $event='servicio_programado';
    $trip=new \DateTimeImmutable('tomorrow 10:00:00',new \DateTimeZone('America/Chihuahua'));
    $date=$trip->format('Y-m-d'); $time=$trip->format('H:i');
    $p=['name'=>'Pasajero de prueba','phone'=>$phone,'pickupTime'=>$time,'stopAddress'=>'Punto de prueba'];
    $version=jsonEncode([$date,$time,$p['stopAddress']]);
    $id=digest(jsonEncode(['v2',$routeId,$event,'passenger',$phone,$version]));
    $body=['messaging_product'=>'whatsapp','recipient_type'=>'individual','to'=>$phone,'type'=>'template',
        'biz_opaque_callback_data'=>$id,'template'=>['name'=>'triplogix_servicio_programado','language'=>['code'=>'es_MX'],
          'components'=>[['type'=>'body','parameters'=>array_map(static fn($text)=>['type'=>'text','text'=>$text],
              [$p['name'],$trip->format('d/m/Y'),$time,$p['stopAddress']])]]]];
    $scope=['routeId'=>$routeId,'companyId'=>$companyId,'recipientHash'=>$phoneHash,'messageId'=>$id];
    writePrivate($folder.'/whatsapp-pilot.json',jsonEncode($scope));
    createRecord($fixtureRepo,'clientes',$companyId,['type'=>'Empresa','name'=>'Empresa de prueba','users'=>[$p]]);
    createRecord($fixtureRepo,'rutas',$routeId,['clientId'=>$companyId,'client'=>'Empresa de prueba','status'=>'Pendiente',
        'serviceType'=>'Programado','scheduledDate'=>$date,'passengerSchedule'=>[$p]]);
    $transport=new class($body) implements Transport {
        public int $requests=0;
        public function __construct(private readonly array $expected) {}
        public function send(string $method,string $url,array $headers=[],?string $body=null): array
        {
            $this->requests++;
            check($method==='POST' && $url==='https://graph.facebook.com/'.Config::GRAPH.'/'.Config::PHONE_ID.'/messages','Pilot verified URL');
            check(jsonObject($body ?? '')===$this->expected,'Pilot exact approved payload');
            return ['status'=>200,'body'=>'{"messages":[{"id":"wamid.fixture-pilot"}]}'];
        }
    };
    $enabled=['receipts'=>true,'pilotSend'=>true,'metaAppSecret'=>$secret,'webhookVerifyToken'=>$verify,'metaAccessToken'=>str_repeat('T',32)];
    $pilot=new DispatchPilot(new Config($folder,$enabled),$fixtureRepo,$transport);
    $identity=['uid'=>'dispatch-test','companies'=>[$companyId]];
    $query=['action'=>'send','event'=>$event,'routeId'=>$routeId];
    try { $pilot->run(['uid'=>'other','companies'=>[]],$query); throw new RuntimeException('Wrong company allowed'); }
    catch (ApiError $error) { check($error->status===403,'Wrong company denied'); }
    check($pilot->run($identity,$query)['results']===['unapproved'=>1],'Protected consent required');
    createRecord($fixtureRepo,CONTROLS,consentSubject('passenger',$phoneHash),
        ['active'=>true,'role'=>'passenger','phoneHash'=>$phoneHash,'version'=>1]);
    check($pilot->run($identity,$query)['results']===['unapproved'=>1],'Approval required');
    createRecord($fixtureRepo,'whatsappAutorizacionesV2',$id,['status'=>'approved','companyId'=>$companyId,
        'legacyChecked'=>true,'approvedBy'=>'Fixture','consentReference'=>'Fixture','approvedAt'=>timestamp(),
        'consentAt'=>gmdate('Y-m-d\TH:i:s\Z',time()-60),'expiresAt'=>gmdate('Y-m-d\TH:i:s\Z',time()+300),
        'fingerprint'=>digest(jsonEncode([$companyId,$routeId,$event,'passenger',$body]))]);
    check($pilot->run($identity,array_replace($query,['action'=>'inspect']))['eligible']===1 && $transport->requests===0,'Inspection never sends');
    check($pilot->run($identity,$query)['results']===['accepted'=>1],'Pilot accepted');
    check($pilot->run($identity,$query)['results']===['duplicate'=>1] && $transport->requests===1,'Pilot sends once');
    $callback=['object'=>'whatsapp_business_account','entry'=>[['id'=>Config::WABA,'changes'=>[['field'=>'messages','value'=>[
        'metadata'=>['phone_number_id'=>Config::PHONE_ID],'statuses'=>[['id'=>'wamid.fixture-pilot','status'=>'delivered',
            'timestamp'=>(string)time(),'biz_opaque_callback_data'=>$id]],
    ]]]]]];
    deliver(new Webhook(new Config($folder,$enabled),$fixtureRepo),$callback,$secret);
    check($fixtureRepo->get(LEDGER,$id)->data['status']==='delivered','Pilot correlates its delivery');

    $driverId='conductor-prueba-01'; $offer=nowMillis(); $driverEvent=DispatchPilot::DRIVER_EVENT;
    $driverVersion=jsonEncode([$driverId,$offer]);
    $driverNoticeId=digest(jsonEncode(['v2',$routeId,$driverEvent,'driver',$phone,$driverVersion]));
    $driverBody=$body;
    $driverBody['biz_opaque_callback_data']=$driverNoticeId;
    $driverBody['template']['name']='triplogix_ruta_asignada';
    $driverBody['template']['components'][0]['parameters']=array_map(static fn($text)=>['type'=>'text','text'=>$text],
        ['Conductor de prueba',$trip->format('d/m/Y'),$time]);
    $driverTransport=new class($driverBody) implements Transport {
        public int $requests=0;
        public function __construct(private readonly array $expected) {}
        public function send(string $method,string $url,array $headers=[],?string $body=null): array
        {
            $this->requests++;
            check(jsonObject($body ?? '')===$this->expected,'Separate driver proposal payload');
            return ['status'=>200,'body'=>'{"messages":[{"id":"wamid.driver-pilot"}]}'];
        }
    };
    writePrivate($folder.'/whatsapp-pilot.json',jsonEncode(['routeId'=>$routeId,'companyId'=>$companyId,'notices'=>[
        $event=>['recipientHash'=>$phoneHash,'messageId'=>$id],
        $driverEvent=>['recipientHash'=>$phoneHash,'messageId'=>$driverNoticeId],
    ]]));
    createRecord($fixtureRepo,'conductores',$driverId,['name'=>'Conductor de prueba','phone'=>$phone]);
    updateRecord($fixtureRepo,$fixtureRepo->get('rutas',$routeId),['ofertaPara'=>$driverId,'ofertaEstado'=>'Pendiente',
        'ofertaTiempo'=>$offer,'startTime'=>$time]);
    $driverApproval=$fixtureRepo->get('whatsappAutorizacionesV2',$id)->data;
    $driverApproval['fingerprint']=digest(jsonEncode([$companyId,$routeId,$driverEvent,'driver',$driverBody]));
    createRecord($fixtureRepo,'whatsappAutorizacionesV2',$driverNoticeId,$driverApproval);
    $driverPilot=new DispatchPilot(new Config($folder,$enabled),$fixtureRepo,$driverTransport);
    $driverQuery=array_replace($query,['event'=>$driverEvent]);
    check($driverPilot->run($identity,$driverQuery)['results']===['unapproved'=>1] && $driverTransport->requests===0,
        'Passenger consent and the same phone cannot authorize a driver message');
    createRecord($fixtureRepo,CONTROLS,consentSubject('driver',$phoneHash),
        ['active'=>true,'role'=>'driver','phoneHash'=>$phoneHash,'version'=>1]);
    check($driverPilot->run($identity,$driverQuery)['results']===['accepted'=>1],'Driver notice has its own slot');
    check($driverPilot->run($identity,$driverQuery)['results']===['duplicate'=>1] && $driverTransport->requests===1,'Driver proposal sends once');
    updateRecord($fixtureRepo,$fixtureRepo->get('rutas',$routeId),['ofertaEstado'=>'Aceptada']);
    check($driverPilot->run($identity,$driverQuery)['results']===['unapproved'=>1] && $driverTransport->requests===1,
        'No proposal once the offer is accepted');
} finally {
    foreach (glob($folder.'/*') as $file) { unlink($file); }
    rmdir($folder);
}
echo "NEUBOX controlled send fixtures passed\n";

$folder=sys_get_temp_dir().'/triplogix-auto-test-'.bin2hex(random_bytes(8));
check(mkdir($folder,0700),'Private automation test');
try {
    $repo=new FakeRepo(); $company='empresa-auto-001'; $route='ruta-auto-00001'; $driverId='conductor-auto-001';
    $phone='526140000030'; $hash=digest($phone); $eventId=digest('consent-fixture'); 
    $q=['accountId'=>str_repeat('a',32),'queueId'=>str_repeat('b',32),'apiToken'=>str_repeat('T',40)];
    writePrivate($folder.'/cloudflare-queue.json',jsonEncode($q));
    writePrivate($folder.'/cloudflare-queue-status.json',jsonEncode(['queue'=>$q['queueId'],'account'=>$q['accountId'],
        'checkedAt'=>time(),'lastHealthyAt'=>time(),'healthy'=>true]));
    writePrivate($folder.'/whatsapp-automation.json',jsonEncode(['startAt'=>gmdate('Y-m-d\TH:i:s\Z',time()-120),
        'expiresAt'=>gmdate('Y-m-d\TH:i:s\Z',time()+3600),'companyIds'=>[$company],'maxDailyMessages'=>1]));
    $enabled=['automationSend'=>true,'receipts'=>true,'captureConsent'=>true,'metaAccessToken'=>str_repeat('T',32),
        'metaAppSecret'=>$secret,'webhookVerifyToken'=>$verify];
    $config=new Config($folder,$enabled);
    $transport=new class implements Transport {
        public int $sends=0; public array $bodies=[];
        public function send(string $method,string $url,array $headers=[],?string $body=null): array {
            if (str_starts_with($url,'https://api.cloudflare.com/') && str_ends_with($url,'/pull')) {
                return ['status'=>200,'body'=>jsonEncode(['success'=>true,'result'=>['message_backlog_count'=>0,'messages'=>[]]])];
            }
            check($method==='POST' && $url==='https://graph.facebook.com/'.Config::GRAPH.'/'.Config::PHONE_ID.'/messages','Fixed automatic sender');
            $this->sends++; $this->bodies[]=jsonObject($body ?? '');
            return ['status'=>200,'body'=>jsonEncode(['messages'=>[['id'=>'wamid.auto-'.$this->sends]]])];
        }
    };
    $date=(new \DateTimeImmutable('tomorrow',new \DateTimeZone('America/Chihuahua')))->format('Y-m-d');
    $p=['passengerName'=>'Pasajero de prueba','phone'=>$phone,'pickupTime'=>'10:00','stopAddress'=>'Punto de prueba'];
    $r=['client'=>'Empresa de prueba','clientId'=>$company,'driverId'=>$driverId,'ofertaPara'=>$driverId,
        'ofertaEstado'=>'Pendiente','ofertaTiempo'=>nowMillis(),'status'=>'Aceptada','serviceType'=>'Programado','serviceCountry'=>'mx',
        'scheduledDate'=>$date,'finalDate'=>$date,'scheduledTime'=>'10:00','startTime'=>'10:00','tripDirection'=>'Ida',
        'createdDate'=>timestamp(),'tripSource'=>'dispatcher','createdBy'=>'dispatcher','passengerSchedule'=>[$p]];
    $identity=['uid'=>'operator-001','companies'=>[$company]];
    createRecord($repo,'clientes',$company,['type'=>'Empresa','name'=>'Empresa de prueba','users'=>[['name'=>'Pasajero de prueba','phone'=>$phone]]]);
    createRecord($repo,'conductores',$driverId,['name'=>'fixture@example.invalid','phone'=>$phone]);
    createRecord($repo,'rutas',$route,$r);
    $input=['action'=>'autoDispatch','routeId'=>$route,'routeSeal'=>DispatchAutomation::routeSeal($route,$r)];
    check(DispatchAutomation::policy(new Config($folder,array_replace($enabled,['automationSend'=>false])))===null,'Off switch');
    $auto=new DispatchAutomation($config,$repo,$transport);
    try { $auto->run(['uid'=>'other','companies'=>[]],$input); throw new RuntimeException('Wrong company allowed'); }
    catch(ApiError $e){check($e->status===403,'Wrong company denied');}
    try { $auto->run($identity,array_replace($input,['routeSeal'=>str_repeat('0',64)])); throw new RuntimeException('Wrong snapshot accepted'); }
    catch(ApiError $e){check($e->status===403,'Changed route blocked');}
    check($auto->run($identity,$input)['results']['unapproved']===2 && $transport->sends===0,'No registry, no sends');
    foreach (['passenger','driver'] as $role) {
        createRecord($repo,CONTROLS,consentSubject($role,$hash),['role'=>$role,'phoneHash'=>$hash,'active'=>true,
            'version'=>1,'at'=>nowMillis()-1000,'eventId'=>$eventId]);
        createRecord($repo,CONTROLS,'auto_contact_'.digest(jsonEncode([$company,$role,$hash])),[
            'active'=>true,'companyId'=>$company,'role'=>$role,'phoneHash'=>$hash,'consentEvent'=>$eventId,
            'recordName'=>$role==='passenger'?'Pasajero de prueba':'fixture@example.invalid',
            'displayName'=>$role==='passenger'?'Pasajero de prueba':'Conductor de prueba']);
    }
    $result=$auto->run($identity,$input)['results'];
    check($result['accepted']===1 && $result['limited']===1 && $transport->sends===1,'Global daily cap counts attempts');
    $result=$auto->run($identity,$input)['results'];
    check($result['duplicate']===1 && $transport->sends===1,'No duplicate resend');
    $policy=['startAt'=>gmdate('Y-m-d\TH:i:s\Z',time()-120),
        'expiresAt'=>gmdate('Y-m-d\TH:i:s\Z',time()+3600),'companyIds'=>[$company],'maxDailyMessages'=>'unlimited'];
    foreach ([0,null,'0',11,'Unlimited'] as $invalid) {
        writePrivate($folder.'/whatsapp-automation.json',jsonEncode(array_replace($policy,['maxDailyMessages'=>$invalid])));
        check(DispatchAutomation::policy($config)===null,'Invalid cap fails closed');
    }
    writePrivate($folder.'/whatsapp-automation.json',jsonEncode($policy));
    check(DispatchAutomation::policy($config)['maxDailyMessages']==='unlimited','Explicit unlimited policy');
    $result=$auto->run($identity,$input)['results'];
    check($result['accepted']===1 && $result['duplicate']===1 && $result['limited']===0,'Unlimited continues without duplicating');
    for ($j=0;$j<6;$j++) {
        $next='ruta-unlimited-'.sprintf('%03d',$j);
        createRecord($repo,'rutas',$next,$r);
        $nextInput=['action'=>'autoDispatch','routeId'=>$next,'routeSeal'=>DispatchAutomation::routeSeal($next,$r)];
        $result=$auto->run($identity,$nextInput)['results'];
        check($result['accepted']===2 && $result['limited']===0,'Unlimited sends beyond prior cap');
        $result=$auto->run($identity,$nextInput)['results'];
        check($result['duplicate']===2 && $result['accepted']===0,'Unlimited deduplication');
    }
    $day=(new \DateTimeImmutable('now',new \DateTimeZone('America/Mexico_City')))->format('Ymd');
    check($transport->sends===14 && $repo->get(CONTROLS,'auto_budget_'.$day)->data['used']===14,'Unlimited maintains auditable count');
    writePrivate($folder.'/whatsapp-automation.json',jsonEncode(array_replace($policy,['expiresAt'=>gmdate('Y-m-d\TH:i:s\Z',time()-1)])));
    check(DispatchAutomation::policy($config)===null,'Unlimited does not bypass expiry');

} finally {
    foreach (glob($folder.'/*') as $file) { unlink($file); }
    rmdir($folder);
}
echo "NEUBOX automatic dispatch fixtures passed\n";
