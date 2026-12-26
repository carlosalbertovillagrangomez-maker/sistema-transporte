<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

final class Webhook
{
    private const RANK = ['processing'=>0,'unknown'=>0,'retryable'=>0,'rejected'=>0,'accepted'=>1,'sent'=>2,'failed'=>3,'delivered'=>4,'read'=>5];
    public function __construct(private readonly Config $config, private readonly Repository $repo) {}

    public function challenge(array $query): string
    {
        $expected=$this->config->secret('webhookVerifyToken');
        requireThat($expected!=='' && ($query['hub_mode'] ?? '')==='subscribe' && is_string($query['hub_verify_token'] ?? null) &&
            hash_equals($expected,$query['hub_verify_token']) && is_string($query['hub_challenge'] ?? null) &&
            preg_match('/^\d{1,64}$/D',$query['hub_challenge'])===1,403,'Desafío inválido');
        return $query['hub_challenge'];
    }

    public function receive(string $bytes, string $signature): void
    {
        $appSecret=$this->config->secret('metaAppSecret');
        requireThat($appSecret!=='',503,'Webhook no configurado');
        requireThat(strlen($bytes)<=1048576,413,'Evento demasiado grande');
        requireThat(preg_match('/^sha256=[a-f0-9]{64}$/Di',$signature)===1 &&
            hash_equals('sha256='.hash_hmac('sha256',$bytes,$appSecret),strtolower($signature)),403,'Firma inválida');
        requireThat($this->config->enabled('receipts'),503,'Recepción desactivada');
        $body=jsonObject($bytes);
        if (($body['object'] ?? '')!=='whatsapp_business_account') { return; }
        foreach ($body['entry'] ?? [] as $entry) {
            if (($entry['id'] ?? '')!==Config::WABA) { continue; }
            foreach ($entry['changes'] ?? [] as $change) {
                $data=$change['value'] ?? [];
                if (($change['field'] ?? '')!=='messages' || ($data['metadata']['phone_number_id'] ?? '')!==Config::PHONE_ID) { continue; }
                foreach ($data['statuses'] ?? [] as $status) { $this->delivery($status); }
                foreach ($data['messages'] ?? [] as $message) {
                    $text=$message['text']['body'] ?? null; $number=mexicanNumber($message['from'] ?? null);
                    if (($message['type'] ?? '')!=='text' || !is_string($text) || !$number) { continue; }
                    if (in_array(strtolower(trim($text)),['stop','baja','cancelar','no mas','no más','unsubscribe'],true)) {
                        createRecord($this->repo,BLOCKS,digest($number),['optedOut'=>true,'source'=>'whatsapp','createdAt'=>timestamp()]);
                        continue;
                    }
                    $choice=parseConsent($text);
                    $sentAt=$message['timestamp'] ?? '';
                    if ($this->config->enabled('captureConsent') && $choice && is_string($message['id'] ?? null) &&
                        is_string($sentAt) && preg_match('/^\d{1,12}$/D',$sentAt)===1) {
                        (new ConsentState($this->repo))->record($choice,$number,$message['id'],1000*(int)$sentAt);
                    }
                }
            }
        }
    }

    private function delivery(mixed $event): void
    {
        if (!is_array($event)) { return; }
        $status=$event['status'] ?? null; $wamid=$event['id'] ?? null; $at=$event['timestamp'] ?? null;
        if (!is_string($status) || !in_array($status,['sent','failed','delivered','read'],true) ||
            !is_string($wamid) || !preg_match('/^wamid\.[A-Za-z0-9_+\/=\-]{1,512}$/D',$wamid) ||
            !is_string($at) || !preg_match('/^\d{1,12}$/D',$at)) { return; }
        $id=$event['biz_opaque_callback_data'] ?? null;
        if (!is_string($id) || !preg_match('/^[a-f0-9]{64}$/D',$id)) {
            $rows=$this->repo->find(LEDGER,'wamid',$wamid,2);
            if (count($rows)!==1) { return; }
            $id=$rows[0]->id;
        }
        for ($attempt=0;$attempt<5;$attempt++) {
            $old=$this->repo->get(LEDGER,$id,false);
            if (!$old || (isset($old->data['wamid']) && $old->data['wamid']!=='' && $old->data['wamid']!==$wamid)) { return; }
            $date=gmdate('Y-m-d\TH:i:s.000\Z',(int)$at);
            $field=$status.'At';
            $patch=['wamid'=>$wamid];
            if (!isset($old->data[$field]) || strtotime($old->data[$field])>(int)$at) { $patch[$field]=$date; }
            if (self::RANK[$status] > (self::RANK[$old->data['status'] ?? ''] ?? -1)) { $patch['status']=$status; }
            $code=$event['errors'][0]['code'] ?? null;
            if ($status==='failed' && is_int($code)) { $patch['deliveryErrorCode']=(string)$code; }
            if (updateRecord($this->repo,$old,$patch)) { return; }
        }
        throw new ApiError(503,'El estado de entrega cambió');
    }
}
