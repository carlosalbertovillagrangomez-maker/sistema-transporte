<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

final class CloudflareQueue
{
    private const CONFIG = 'cloudflare-queue.json';
    private const STATUS = 'cloudflare-queue-status.json';

    public function __construct(private readonly Config $config, private readonly Transport $http, private readonly Webhook $webhook) {}

    public static function configured(Config $config): bool
    {
        $path=$config->privatePath(self::CONFIG);
        return file_exists($path) || is_link($path);
    }

    public static function healthy(Config $config): bool
    {
        try {
            $settings=self::settings($config);
            $state=Config::privateJson($config->privatePath(self::STATUS));
            return ($state['queue'] ?? null)===$settings['queueId'] && ($state['account'] ?? null)===$settings['accountId']
                && ($state['healthy'] ?? false)===true && is_int($state['checkedAt'] ?? null)
                && $state['checkedAt']<=time() && $state['checkedAt']>=time()-420;
        } catch (\Throwable) { return false; }
    }

    private static function settings(Config $config): array
    {
        $settings=Config::privateJson($config->privatePath(self::CONFIG));
        foreach (['accountId','queueId'] as $key) {
            requireThat(is_string($settings[$key] ?? null) && preg_match('/^[a-f0-9]{32}$/D',$settings[$key])===1,
                503,'Configuración de cola inválida');
        }
        requireThat(is_string($settings['apiToken'] ?? null) && preg_match('/^[A-Za-z0-9_-]{20,256}$/D',$settings['apiToken'])===1,
            503,'Credencial de cola inválida');
        return $settings;
    }

    private function call(array $settings, string $action, array $body): array
    {
        $url='https://api.cloudflare.com/client/v4/accounts/'.$settings['accountId'].'/queues/'.$settings['queueId'].'/messages/'.$action;
        $response=$this->http->send('POST',$url,['Authorization: Bearer '.$settings['apiToken'],'Content-Type: application/json'],jsonEncode($body));
        requireThat($response['status']===200,503,'La cola no respondió correctamente');
        $payload=jsonObject($response['body']);
        requireThat(($payload['success'] ?? false)===true && is_array($payload['result'] ?? null),503,'La cola no confirmó la operación');
        return $payload['result'];
    }

    private function process(array $message): void
    {
        requireThat(is_string($message['body'] ?? null),503,'Formato de evento inválido');
        $envelope=jsonObject($message['body']);
        requireThat(($envelope['version'] ?? null)===1 && is_string($envelope['bodyBase64'] ?? null) && is_string($envelope['signature'] ?? null),503,'Formato de evento inválido');
        $bytes=base64_decode($envelope['bodyBase64'],true);
        requireThat(is_string($bytes) && strlen($bytes)<=90000 && base64_encode($bytes)===$envelope['bodyBase64'],503,'Contenido de evento inválido');
        // The existing Meta signature, account, consent and delivery checks remain authoritative.
        $this->webhook->receive($bytes,$envelope['signature']);
    }

    public function drain(int $maxBatches=10): array
    {
        requireThat($this->config->enabled('receipts') && $this->config->enabled('captureConsent'),503,'Recepción desactivada');
        $settings=self::settings($this->config);
        $lockPath=$this->config->privatePath('cloudflare-queue.lock');
        requireThat(!is_link($lockPath),503,'Bloqueo de cola no disponible');
        $mask=umask(0077);
        try { $lock=@fopen($lockPath,'c'); } finally { umask($mask); }
        requireThat(is_resource($lock),503,'Bloqueo de cola no disponible');
        try {
            requireThat(flock($lock,LOCK_EX | LOCK_NB),503,'La cola está siendo procesada');
            $path=$this->config->privatePath(self::STATUS);
            $previous=file_exists($path) ? Config::privateJson($path) : [];
            $sameQueue=($previous['account'] ?? null)===$settings['accountId'] && ($previous['queue'] ?? null)===$settings['queueId'];
            $lastHealthy=$sameQueue ? ($previous['lastHealthyAt'] ?? null) : null;
            $gap=$sameQueue && (($previous['gap'] ?? false)===true || (is_int($lastHealthy) && $lastHealthy<time()-82800));
            $state=['account'=>$settings['accountId'],'queue'=>$settings['queueId'],'checkedAt'=>time(),'healthy'=>false,
                'lastHealthyAt'=>$lastHealthy,'gap'=>$gap,'processed'=>0,'retry'=>0];
            writePrivate($path,jsonEncode($state));
            try {
                $deadline=microtime(true)+($maxBatches>2 ? 75 : 5);
                for ($batch=0;$batch<$maxBatches;$batch++) {
                    if ($batch>0 && microtime(true)>$deadline) { break; }
                    $result=$this->call($settings,'pull',['visibility_timeout_ms'=>180000,'batch_size'=>5]);
                    $messages=$result['messages'] ?? null;
                    requireThat(is_array($messages) && count($messages)<=5,503,'Lote de cola inválido');
                    if (count($messages)===0) {
                        $state['healthy']=($result['message_backlog_count'] ?? null)===0 && $state['retry']===0 && !$gap;
                        if ($state['healthy']) { $state['lastHealthyAt']=time(); }
                        break;
                    }
                    $acks=[]; $retries=[];
                    foreach ($messages as $message) {
                        $lease=$message['lease_id'] ?? null;
                        requireThat(is_string($lease) && $lease!=='' && strlen($lease)<=4096,503,'Lease de cola inválido');
                        try {
                            $this->process($message);
                            $acks[]=['lease_id'=>$lease];
                        } catch (\Throwable) { $retries[]=['lease_id'=>$lease]; }
                    }
                    $ack=$this->call($settings,'ack',['acks'=>$acks,'retries'=>$retries]);
                    requireThat(($ack['ackCount'] ?? null)===count($acks) && ($ack['retryCount'] ?? null)===count($retries),503,'La cola no confirmó todas las operaciones');
                    $state['processed']+=count($acks); $state['retry']+=count($retries);
                    if ($retries) { break; }
                }
                return ['healthy'=>$state['healthy'],'processed'=>$state['processed'],'retry'=>$state['retry'],'gap'=>$gap];
            } finally {
                $state['checkedAt']=time();
                writePrivate($path,jsonEncode($state));
            }
        } finally { fclose($lock); }
    }
}
