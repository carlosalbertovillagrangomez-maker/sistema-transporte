<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;
use RuntimeException;

foreach (['Support','Http','Config','Firestore','Consent','Webhook'] as $name) { require __DIR__."/../server/$name.php"; }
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
