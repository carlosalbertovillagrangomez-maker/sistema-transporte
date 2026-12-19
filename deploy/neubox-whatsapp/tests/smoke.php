<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;
use RuntimeException;

foreach (['Support','Http','Config','GoogleCredentials','Firestore','Consent','Webhook'] as $name) { require __DIR__."/../server/$name.php"; }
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
