<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

require __DIR__.'/smoke.php';
require __DIR__.'/../tools/activate-pilot.php';

$folder=sys_get_temp_dir().'/triplogix-activation-test-'.bin2hex(random_bytes(8));
check(mkdir($folder,0700),'Private test directory');
try {
    $repo=new FakeRepo(); $company='empresa-test-activation'; $route='ruta-test-activation'; $driver='driver-test-activation';
    $phone='526140000030'; $hash=digest($phone); $suffix=substr($phone,-4);
    $date=(new \DateTimeImmutable('tomorrow',new \DateTimeZone('America/Chihuahua')))->format('Y-m-d');
    $offer=nowMillis(); $time='10:00'; $point='Punto de prueba'; $name='Pasajero de prueba'; $driverName='fixture@example.invalid';
    createRecord($repo,'clientes',$company,['type'=>'Empresa','name'=>'Empresa de prueba','users'=>[['name'=>$name,'phone'=>$phone]]]);
    createRecord($repo,'conductores',$driver,['name'=>$driverName,'phone'=>$phone]);
    createRecord($repo,'rutas',$route,['client'=>'Empresa de prueba','clientId'=>$company,'driverId'=>$driver,'ofertaPara'=>$driver,
        'ofertaEstado'=>'Pendiente','ofertaTiempo'=>$offer,'status'=>'Aceptada','serviceType'=>'Programado','serviceCountry'=>'mx',
        'scheduledDate'=>$date,'scheduledTime'=>$time,'startTime'=>$time,'tripDirection'=>'Ida',
        'passengerSchedule'=>[['passengerName'=>$name,'phone'=>$phone,'pickupTime'=>$time,'stopAddress'=>$point]]]);
    $expected=['routeId'=>$route,'companyId'=>$company,'companyName'=>'Empresa de prueba','phoneHash'=>$hash,
        'suffix'=>$suffix,'displayName'=>'Nombre verificado','roles'=>[]];
    $notices=[];
    $http=new class implements Transport {
        public function send(string $method,string $url,array $headers=[],?string $body=null): array { throw new \RuntimeException('Activation must call no outbound transport'); }
    };
    foreach (['passenger'=>DispatchPilot::EVENT,'driver'=>DispatchPilot::DRIVER_EVENT] as $role=>$event) {
        $eventId=digest('fixture-'.$role); $receipt='consent_receipt_'.digest('receipt-'.$role);
        $consent=['role'=>$role,'phoneHash'=>$hash,'active'=>true,'version'=>1,'at'=>nowMillis()-1000,'eventId'=>$eventId];
        createRecord($repo,CONTROLS,$receipt,$consent);
        createRecord($repo,CONTROLS,consentSubject($role,$hash),$consent);
        $version=$role==='passenger'?jsonEncode([$date,$time,$point]):jsonEncode([$driver,$offer]);
        $id=digest(jsonEncode(['v2',$route,$event,$role,$phone,$version]));
        createRecord($repo,LEDGER,$id,['routeId'=>$route,'companyId'=>$company,'event'=>$event,'recipientType'=>$role,
            'recipientHash'=>$hash,'recipientSuffix'=>$suffix,'status'=>'delivered','wamid'=>'wamid.fixture-'.$role]);
        $notices[$event]=['messageId'=>$id,'recipientHash'=>$hash];
        $expected['roles'][$role]=['receiptId'=>$receipt,'recordName'=>$role==='passenger'?$name:$driverName];
    }
    writePrivate($folder.'/whatsapp-pilot.json',jsonEncode(['routeId'=>$route,'companyId'=>$company,'notices'=>$notices]));
    $config=new Config($folder,[]);
    $plan=qaActivationPlan($config,$repo,$http,$expected);
    check(count($plan)===2,'Exactly two protected bindings');
    $repo->commit($plan);
    check(qaActivationPlan($config,$repo,$http,$expected)===[],'Repeated plan is idempotent');
    updateRecord($repo,$repo->get(CONTROLS,consentSubject('driver',$hash)),['active'=>false]);
    try { qaActivationPlan($config,$repo,$http,$expected); throw new \RuntimeException('Withdrawal ignored'); }
    catch (ApiError $e) { check($e->status===409,'Inactive consent denied'); }
    echo "QA activation planning fixtures passed\n";
} finally {
    foreach (glob($folder.'/*') as $file) { unlink($file); }
    rmdir($folder);
}
