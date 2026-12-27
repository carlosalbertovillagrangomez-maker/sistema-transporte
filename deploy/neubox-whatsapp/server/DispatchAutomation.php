<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

/** Opt-in flow after an explicitly authenticated dispatcher confirms a NEW cuadrilla.
 * Never scans legacy routes, never starts a trip, never retries ambiguous sends.
 * Production automation stays disabled until a private policy and verified roster exist.
 */
final class DispatchAutomation
{
    public function __construct(private readonly Config $config,private readonly Repository $repo,private readonly Transport $http) {}

    private static function date(mixed $v): int|false
    {
        return is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/D',$v) ? strtotime($v) : false;
    }

    public static function policy(Config $config): ?array
    {
        if (!$config->enabled('automationSend') || !$config->enabled('receipts') || !$config->enabled('captureConsent')
            || $config->secret('metaAccessToken')==='' || $config->secret('metaAppSecret')===''
            || $config->secret('webhookVerifyToken')==='' || !CloudflareQueue::healthy($config)) { return null; }
        try {
            $p=Config::privateJson($config->privatePath('whatsapp-automation.json'));
            $start=self::date($p['startAt'] ?? null); $end=self::date($p['expiresAt'] ?? null);
            $ids=$p['companyIds'] ?? null; $cap=$p['maxDailyMessages'] ?? null;
            if ($start===false || $end===false || $start>time() || $end<=time() || $end-$start>604800
                || !is_array($ids) || !array_is_list($ids) || count($ids)<1 || count($ids)>10
                || count(array_filter($ids,DispatchPilot::routeId(...)))!==count($ids)
                || ($cap!=='unlimited' && (!is_int($cap) || $cap<1 || $cap>10))) { return null; }
            return $p;
        } catch (\Throwable) { return null; }
    }

    public static function routeSeal(string $id,array $r): string
    {
        $routeFields=['client','clientId','driverId','ofertaPara','ofertaEstado','ofertaTiempo',
            'status','serviceType','serviceCountry','country','createdDate','createdBy','tripSource',
            'scheduledDate','finalDate','scheduledTime','startTime','tripDirection','carpoolMode','start',
            'actualStartTimestamp','navigationStartedAt'];
        $passengerFields=['passengerName','name','phone','whatsapp','contactPhone','telefono','celular',
            'whatsappOptOut','whatsappRevokedAt','stopAddress','pickupTime','plannedTime'];
        return digest(jsonEncode([$id,array_map(static fn($k)=>$r[$k] ?? null,$routeFields),
            array_map(static fn($p)=>array_map(static fn($k)=>is_array($p) ? ($p[$k] ?? null) : null,$passengerFields),$r['passengerSchedule'] ?? []),
            $r['startCoords']['address'] ?? null,$r['technicalData']['carpool']['direction'] ?? null]));
    }

    /** Accept only the authenticated operator's fresh dispatch action. */
    private function route(string $id,array $identity,array $policy,string $seal): ?array
    {
        $r=$this->repo->get('rutas',$id,false)?->data;
        if (!$r) { return null; }
        $company=$r['clientId'] ?? null; $created=self::date($r['createdDate'] ?? null);
        if (!DispatchPilot::routeId($company) || !in_array($company,$identity['companies'],true)
            || !in_array($company,$policy['companyIds'],true)
            || $created===false || $created<self::date($policy['startAt']) || $created>time()+30 || $created<time()-600
            || ($r['tripSource'] ?? null)!=='dispatcher' || ($r['createdBy'] ?? null)!=='dispatcher'
            || ($r['serviceType'] ?? null)!=='Programado' || !in_array($r['status'] ?? null,['Pendiente','Aceptada'],true)
            || !empty($r['actualStartTimestamp']) || !empty($r['navigationStartedAt'])
            || !is_array($r['passengerSchedule'] ?? null) || !array_is_list($r['passengerSchedule'])
            || count($r['passengerSchedule'])<1 || count($r['passengerSchedule'])>10
            || !hash_equals(self::routeSeal($id,$r),$seal)) { return null; }
        return $r;
    }

    private static function number(array $r): ?string
    {
        foreach (['phone','whatsapp','contactPhone','telefono','celular'] as $f) {
            if (!empty($r[$f])) { return mexicanNumber($r[$f]); }
        }
        return null;
    }

    /** Protected registry must be provisioned by administration after verifying the company/role/contact mapping.
     * Legacy contact documents alone never authorize an automated recipient.
     */
    private function candidate(DispatchPilot $sender,string $id,string $company,string $event,string $role,string $hash): ?array
    {
        $bindingId='auto_contact_'.digest(jsonEncode([$company,$role,$hash]));
        $binding=$this->repo->get(CONTROLS,$bindingId,false)?->data;
        if (($binding['active'] ?? null)!==true || ($binding['companyId'] ?? null)!==$company
            || ($binding['role'] ?? null)!==$role || ($binding['phoneHash'] ?? null)!==$hash
            || !is_string($binding['recordName'] ?? null) || !is_string($binding['displayName'] ?? null)
            || trim($binding['displayName'])==='' || strlen($binding['displayName'])>250
            || str_contains($binding['displayName'],'@')) { return null; }
        $c=$sender->automaticCandidate($id,$company,$hash,$event,$role);
        if (!$c || ($binding['consentEvent'] ?? null)!==$c['consentEvent']
            || $c['body']['template']['components'][0]['parameters'][0]['text']!==$binding['recordName']) { return null; }
        $c['body']['template']['components'][0]['parameters'][0]['text']=trim($binding['displayName']);
        return $c;
    }

    /** One attempt per recipient/role/route, with an auditable global daily counter.
     * An explicitly authorized unlimited policy never blocks on the daily cap.
     * Reservation is atomic with the delivery ledger; uncertain outcomes cannot be retried.
     */
    private function reserve(array $candidate,string $id,string $company,string $event,string $role,string $hash,string $uid,int|string $cap): string
    {
        $slot='auto_slot_'.digest(jsonEncode([$id,$company,$role,$hash]));
        $day=(new \DateTimeImmutable('now',new \DateTimeZone('America/Mexico_City')))->format('Ymd');
        $budget='auto_budget_'.$day;
        for ($i=0;$i<4;$i++) {
            if ($this->repo->get(CONTROLS,$slot,false) || $this->repo->get(LEDGER,$candidate['id'],false)) { return 'duplicate'; }
            $b=$this->repo->get(CONTROLS,$budget,false); $used=$b?->data['used'] ?? 0;
            requireThat(is_int($used) && $used>=0,503,'Contador automático inválido');
            if ($cap!=='unlimited' && $used>=$cap) { return 'limited'; }
            $ledger=['routeId'=>$id,'companyId'=>$company,'event'=>$event,'eventVersion'=>$candidate['version'],
                'recipientType'=>$role,'recipientHash'=>$hash,'recipientSuffix'=>substr($candidate['body']['to'],-4),
                'requestedBy'=>$uid,'status'=>'processing','attempts'=>1,'createdAt'=>timestamp(),
                'automation'=>true,'fingerprint'=>digest(jsonEncode([$company,$id,$event,$role,$candidate['body']]))];
            $writes=[
                ['collection'=>CONTROLS,'id'=>$slot,'version'=>null,'fields'=>['messageId'=>$candidate['id'],'createdAt'=>timestamp()]],
                ['collection'=>LEDGER,'id'=>$candidate['id'],'version'=>null,'fields'=>$ledger],
                ['collection'=>CONTROLS,'id'=>$budget,'version'=>$b?->version,'fields'=>['used'=>$used+1,'day'=>$day]],
            ];
            try { $this->repo->commit($writes); return 'reserved'; }
            catch (ApiError $e) { if ($e->status!==409) { throw $e; } }
        }
        throw new ApiError(503,'No se confirmó la reserva; revisar historial antes de repetir');
    }

    public function run(array $identity,array $input): array
    {
        $id=$input['routeId'] ?? null; $seal=$input['routeSeal'] ?? null;
        requireThat(($input['action'] ?? null)==='autoDispatch' && DispatchPilot::routeId($id)
            && is_string($seal) && preg_match('/^[a-f0-9]{64}$/D',$seal),400,'Solicitud automática inválida');
        $p=self::policy($this->config);
        requireThat($p!==null,409,'Automatización desactivada o recepción no saludable');
        $r=$this->route($id,$identity,$p,$seal);
        requireThat($r!==null,403,'La ruta no está autorizada para automatización');
        $company=$r['clientId'];
        // If a previous manual/pilot/legacy send exists, do not migrate it automatically.
        foreach ($this->repo->find(LEDGER,'routeId',$id) as $row) {
            requireThat(($row->data['automation'] ?? false)===true,409,'La ruta tiene avisos previos; requiere revisión');
        }
        $queue=new CloudflareQueue($this->config,$this->http,new Webhook($this->config,$this->repo));
        requireThat($queue->drain(2)['healthy'],503,'Hay eventos pendientes; no se enviaron avisos automáticos');
        $sender=new DispatchPilot($this->config,$this->repo,$this->http);
        $targets=[];
        foreach ($r['passengerSchedule'] as $passenger) {
            if (is_array($passenger) && ($number=self::number($passenger))!==null) {
                $hash=digest($number); $targets['passenger_'.$hash]=[DispatchPilot::EVENT,'passenger',$hash];
            }
        }
        if (($r['ofertaEstado'] ?? null)==='Pendiente' && ($r['ofertaPara'] ?? null)===($r['driverId'] ?? null)
            && DispatchPilot::routeId($r['driverId'] ?? null)) {
            $driver=$this->repo->get('conductores',$r['driverId'],false)?->data;
            if ($driver && ($number=self::number($driver))!==null) {
                $hash=digest($number); $targets['driver_'.$hash]=[DispatchPilot::DRIVER_EVENT,'driver',$hash];
            }
        }
        $results=['accepted'=>0,'duplicate'=>0,'unapproved'=>0,'limited'=>0,'rejected'=>0,'unknown'=>0];
        foreach ($targets as [$event,$role,$hash]) {
            $current=self::policy($this->config);
            if (!$current || !$this->route($id,$identity,$current,$seal)) { break; }
            $candidate=$this->candidate($sender,$id,$company,$event,$role,$hash);
            if (!$candidate) { $results['unapproved']++; continue; }
            // Do not authorize a new body from the legacy database after the reservation.
            $state=$this->reserve($candidate,$id,$company,$event,$role,$hash,$identity['uid'],$current['maxDailyMessages']);
            if ($state!=='reserved') { $results[$state]++; continue; }
            if (!$this->route($id,$identity,$current,$seal) || $this->candidate($sender,$id,$company,$event,$role,$hash)!==$candidate) {
                $sender->rejectClaimed($candidate['id']); $results['rejected']++; continue;
            }
            $results[$sender->sendClaimed($candidate)]++;
        }
        return ['results'=>$results];
    }
}
