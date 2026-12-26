<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

final class DispatchPilot
{
    public const EVENT = 'servicio_programado';
    public const DRIVER_EVENT = 'ruta_asignada';

    public function __construct(private readonly Config $config, private readonly Repository $repo, private readonly Transport $http) {}

    public static function routeId(mixed $value): bool
    {
        return is_string($value) && preg_match('/^[A-Za-z0-9_-]{10,128}$/D',$value) === 1;
    }

    public static function available(Config $config): bool
    {
        return $config->enabled('pilotSend') && $config->enabled('receipts')
            && $config->secret('metaAccessToken')!=='' && $config->secret('metaAppSecret')!==''
            && $config->secret('webhookVerifyToken')!==''
            && is_file($config->privatePath('whatsapp-pilot.json'));
    }

    public function run(array $identity, array $input): array
    {
        requireThat(self::available($this->config),409,'El piloto de envío sigue desactivado');
        $action=$input['action'] ?? null;
        $routeId=$input['routeId'] ?? null;
        $event=$input['event'] ?? null;
        requireThat(in_array($action,['inspect','send'],true) && self::routeId($routeId)
            && in_array($event,[self::EVENT,self::DRIVER_EVENT],true),400,'Aviso no disponible en el piloto');

        $scope=Config::privateJson($this->config->privatePath('whatsapp-pilot.json'));
        $notice=$scope['notices'][$event] ?? ($event===self::EVENT ? $scope : []);
        $recipientHash=$notice['recipientHash'] ?? null;
        $companyId=$scope['companyId'] ?? null;
        requireThat($routeId===($scope['routeId'] ?? null) && self::routeId($companyId)
            && in_array($companyId,$identity['companies'],true)
            && is_string($recipientHash) && preg_match('/^[a-f0-9]{64}$/D',$recipientHash)===1,
            403,'La ruta no pertenece al piloto autorizado');
        $role=$event===self::DRIVER_EVENT ? 'driver' : 'passenger';
        if ($action==='send' && CloudflareQueue::configured($this->config)) {
            requireThat(CloudflareQueue::healthy($this->config),503,'Recepción de WhatsApp pendiente de verificación');
            $queue=new CloudflareQueue($this->config,$this->http,new Webhook($this->config,$this->repo));
            requireThat($queue->drain(2)['healthy'],503,'Hay eventos de WhatsApp pendientes; intenta después');
        }
        $candidate=$this->eligible($routeId,$companyId,$recipientHash,$event,$role);
        if ($candidate && $candidate['id']!==($notice['messageId'] ?? null)) { $candidate=null; }
        if ($action==='inspect') {
            return ['eligible'=>$candidate && !$this->repo->get(LEDGER,$candidate['id'],false) ? 1 : 0,
                'records'=>[],'limitReached'=>false];
        }
        if (!$candidate) { return ['eligible'=>0,'results'=>['unapproved'=>1]]; }

        $id=$candidate['id'];
        if (!createRecord($this->repo,LEDGER,$id,[
            'routeId'=>$routeId,'companyId'=>$companyId,'event'=>$event,'eventVersion'=>$candidate['version'],
            'recipientType'=>$role,'recipientHash'=>$recipientHash,'recipientSuffix'=>substr($candidate['body']['to'],-4),
            'requestedBy'=>$identity['uid'],'status'=>'processing','attempts'=>1,'createdAt'=>timestamp(),
        ])) { return ['eligible'=>1,'results'=>['duplicate'=>1]]; }

        // The pilot consumes the route/notice slot before Meta is contacted. No automatic retries.
        $latest=$this->eligible($routeId,$companyId,$recipientHash,$event,$role);
        if (!$latest || $latest!==$candidate) {
            $this->finish($id,['status'=>'rejected','errorCode'=>'APPROVAL_CHANGED']);
            return ['eligible'=>0,'results'=>['unapproved'=>1]];
        }
        return ['eligible'=>1,'results'=>[$this->sendClaimed($candidate)=>1]];
    }

    /** Only call after an atomic ledger reservation and a final server-side eligibility check. */
    public function sendClaimed(array $candidate): string
    {
        $id=$candidate['id'];
        try {
            $response=$this->http->send('POST','https://graph.facebook.com/'.Config::GRAPH.'/'.Config::PHONE_ID.'/messages',
                ['Authorization: Bearer '.$this->config->secret('metaAccessToken'),'Content-Type: application/json'],
                jsonEncode($candidate['body']));
            $data=jsonObject($response['body']);
        } catch (\Throwable) {
            $this->finish($id,['status'=>'unknown','errorCode'=>'NETWORK_UNCERTAIN']);
            return 'unknown';
        }
        $wamid=$data['messages'][0]['id'] ?? null;
        if ($response['status']===200 && is_string($wamid) && preg_match('/^wamid\.[A-Za-z0-9_+\/=\-]{1,512}$/D',$wamid)===1) {
            $this->finish($id,['status'=>'accepted','wamid'=>$wamid,'acceptedAt'=>timestamp()]);
            return 'accepted';
        }
        $code=$data['error']['code'] ?? $response['status'];
        $state=$response['status']>=400 && $response['status']<500 ? 'rejected' : 'unknown';
        $this->finish($id,['status'=>$state,'errorCode'=>is_numeric($code)?(string)$code:'META_RESPONSE']);
        return $state;
    }

    /** Candidate derivation only; the automated path requires a separate protected roster and policy. */
    public function automaticCandidate(string $routeId,string $companyId,string $recipientHash,string $event,string $role): ?array
    {
        requireThat(($event===self::EVENT && $role==='passenger') || ($event===self::DRIVER_EVENT && $role==='driver'),400,'Evento no permitido');
        return $this->eligible($routeId,$companyId,$recipientHash,$event,$role,false);
    }

    public function rejectClaimed(string $id): void { $this->finish($id,['status'=>'rejected','errorCode'=>'AUTOMATION_CHANGED']); }

    private function eligible(string $routeId,string $companyId,string $recipientHash,string $event,string $role,bool $approvalRequired=true): ?array
    {
        $route=$this->repo->get('rutas',$routeId,false)?->data;
        $company=$this->repo->get('clientes',$companyId,false)?->data;
        if (($route['clientId'] ?? null)!==$companyId || ($company['type'] ?? null)!=='Empresa'
            || ($company['name'] ?? '')==='' || ($route['client'] ?? null)!==$company['name']
            || !in_array($route['status'] ?? null,['Pendiente','Aceptada'],true) || ($route['serviceType'] ?? null)!=='Programado'
            || !empty($route['actualStartTimestamp']) || !empty($route['navigationStartedAt'])
            || !in_array(strtolower(self::clean($route['serviceCountry'] ?? $route['country'] ?? 'mx')),['mx','mexico','méxico'],true)) { return null; }

        $details=$role==='driver' ? $this->driver($route,$recipientHash) : self::passenger($route,$company,$recipientHash);
        if (!$details) { return null; }
        [$phone,$version,$params]=$details;
        $id=digest(jsonEncode(['v2',$routeId,$event,$role,$phone,$version]));
        $body=['messaging_product'=>'whatsapp','recipient_type'=>'individual','to'=>$phone,'type'=>'template',
            'biz_opaque_callback_data'=>$id,'template'=>['name'=>'triplogix_'.$event,'language'=>['code'=>'es_MX'],
                'components'=>[['type'=>'body','parameters'=>array_map(static fn(string $text): array=>['type'=>'text','text'=>$text],$params)]]]];
        $consent=$this->repo->get(CONTROLS,consentSubject($role,$recipientHash),false)?->data;
        $approval=$approvalRequired ? $this->repo->get('whatsappAutorizacionesV2',$id,false)?->data : null;
        if (($consent['version'] ?? null)!==1 || ($consent['active'] ?? null)!==true
            || ($consent['role'] ?? null)!==$role || ($consent['phoneHash'] ?? null)!==$recipientHash
            || $this->repo->get(BLOCKS,$recipientHash,false)) { return null; }
        if (!$approvalRequired) {
            if (!is_int($consent['at'] ?? null) || $consent['at']<=0 || $consent['at']>nowMillis()
                || !is_string($consent['eventId'] ?? null) || !preg_match('/^[a-f0-9]{64}$/D',$consent['eventId'])) { return null; }
            return ['id'=>$id,'version'=>$version,'body'=>$body,'consentEvent'=>$consent['eventId']];
        }
        if (($approval['status'] ?? null)!=='approved'
            || ($approval['companyId'] ?? null)!==$companyId || ($approval['legacyChecked'] ?? null)!==true
            || ($approval['fingerprint'] ?? null)!==digest(jsonEncode([$companyId,$routeId,$event,$role,$body]))
            || self::clean($approval['approvedBy'] ?? '')==='' || self::clean($approval['consentReference'] ?? '')==='') { return null; }
        $approvedAt=self::approvalTime($approval['approvedAt'] ?? null);
        $expires=self::approvalTime($approval['expiresAt'] ?? null);
        $consentAt=self::approvalTime($approval['consentAt'] ?? null);
        $now=time();
        if ($consentAt===false || $approvedAt===false || $expires===false || $consentAt>$approvedAt
            || $approvedAt>$now || $expires<=$now || $expires-$approvedAt>86400) { return null; }
        return ['id'=>$id,'version'=>$version,'body'=>$body];
    }

    private function driver(array $route,string $recipientHash): ?array
    {
        $driverId=$route['ofertaPara'] ?? null;
        if (($route['ofertaEstado'] ?? null)!=='Pendiente' || !self::routeId($driverId)) { return null; }
        $driver=$this->repo->get('conductores',$driverId,false)?->data;
        if (!$driver || ($driver['whatsappOptOut'] ?? null)===true || !empty($driver['whatsappRevokedAt'])) { return null; }
        $phone=self::number($driver);
        $name=self::clean($driver['name'] ?? '');
        $offer=$route['ofertaTiempo'] ?? $route['assignmentRequestedAt'] ?? null;
        $offerTime=is_int($offer) ? $offer : (self::approvalTime($offer) ?: 0)*1000;
        $now=nowMillis();
        $date=self::clean($route['scheduledDate'] ?? $route['finalDate'] ?? '');
        $time=self::clean($route['startTime'] ?? $route['scheduledTime'] ?? '');
        $trip=self::trip($date,$time);
        if (!$phone || digest($phone)!==$recipientHash || $name==='' || strlen($name)>250 || !$trip
            || $offerTime>$now+30000 || $offerTime<$now-86400000) { return null; }
        return [$phone,jsonEncode([$driverId,$offer]),[$name,$trip->format('d/m/Y'),$time]];
    }

    private static function passenger(array $route,array $company,string $recipientHash): ?array
    {
        $rows=$route['passengerSchedule'] ?? [];
        if (empty($rows)) { $rows=$route['technicalData']['carpool']['passengerSchedule'] ?? []; }
        $passenger=self::uniqueContact($rows,$recipientHash);
        $member=self::uniqueContact($company['users'] ?? [],$recipientHash);
        if (!$passenger || !$member) { return null; }
        $name=self::clean($passenger['passengerName'] ?? $passenger['name'] ?? '');
        if ($name==='' || strcasecmp($name,self::clean($member['name'] ?? ''))!==0) { return null; }
        $phone=self::number($passenger);
        if ($phone===null) { return null; }

        $direction=strtolower(self::clean($route['tripDirection'] ?? $route['carpoolMode'] ?? $route['technicalData']['carpool']['direction'] ?? ''));
        $return=in_array($direction,['regreso','salida'],true);
        $time=self::clean($return ? ($route['startTime'] ?? $route['scheduledTime'] ?? '') : ($passenger['pickupTime'] ?? $passenger['plannedTime'] ?? ''));
        $point=self::clean($return ? ($route['start'] ?? $route['startCoords']['address'] ?? '') : ($passenger['stopAddress'] ?? ''));
        $date=self::clean($route['scheduledDate'] ?? $route['finalDate'] ?? '');
        $trip=self::trip($date,$time);
        if ($point==='' || !$trip || strlen($name)>250 || strlen($point)>1000) { return null; }
        return [$phone,jsonEncode([$date,$time,$point]),[$name,$trip->format('d/m/Y'),$time,$point]];
    }

    private static function trip(string $date,string $time): ?\DateTimeImmutable
    {
        if (!preg_match('/^\d{4}-\d\d-\d\d$/D',$date) || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/D',$time)) { return null; }
        $trip=\DateTimeImmutable::createFromFormat('!Y-m-d H:i',"$date $time",new \DateTimeZone('America/Chihuahua'));
        $now=time();
        if (!$trip || $trip->format('Y-m-d H:i')!=="$date $time" || $trip->getTimestamp()<$now-59 || $trip->getTimestamp()>$now+2592000) { return null; }
        return $trip;
    }

    private function finish(string $id,array $fields): void
    {
        for ($attempt=0;$attempt<4;$attempt++) {
            $row=$this->repo->get(LEDGER,$id);
            if (!empty($row->data['wamid'])) {
                if (($fields['wamid'] ?? '')!==$row->data['wamid']) { return; }
                unset($fields['status']); // Preserve a delivery event that arrived ahead of the API reply.
            }
            if (updateRecord($this->repo,$row,$fields)) { return; }
        }
        throw new ApiError(503,'El aviso requiere revisión antes de cualquier reintento');
    }

    private static function uniqueContact(mixed $rows,string $hash): ?array
    {
        if (!is_array($rows)) { return null; }
        $matches=array_values(array_filter($rows,static fn($row): bool=>is_array($row)
            && digest(self::number($row) ?? '')===$hash));
        if (count($matches)!==1 || ($matches[0]['whatsappOptOut'] ?? null)===true || !empty($matches[0]['whatsappRevokedAt'])) { return null; }
        return $matches[0];
    }

    private static function number(array $row): ?string
    {
        foreach (['phone','whatsapp','contactPhone','telefono','celular'] as $key) {
            if (!empty($row[$key])) { return mexicanNumber($row[$key]); }
        }
        return null;
    }

    private static function clean(mixed $value): string
    {
        return is_string($value) ? trim(preg_replace('/\s+/u',' ',$value) ?? '') : '';
    }

    private static function approvalTime(mixed $value): int|false
    {
        return is_string($value) && preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/D',$value)
            ? strtotime($value) : false;
    }
}
