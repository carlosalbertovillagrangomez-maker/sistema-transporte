<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

final class GoogleCredentials implements Credentials
{
    private const ADDRESS = 'triplogix-whatsapp@sistema-transporte-dec9d.iam.gserviceaccount.com';
    private const TOKEN_URL = 'https://oauth2.googleapis.com/token';

    public function __construct(private readonly Config $config, private readonly Transport $http) {}

    public function mode(): string
    {
        if ($this->hasServiceAccount()) {
            $this->serviceAccount();
            return 'service_account';
        }
        (new TemporaryGoogleToken($this->config))->token();
        return 'temporary';
    }

    public function token(): string
    {
        if (!$this->hasServiceAccount()) {
            return (new TemporaryGoogleToken($this->config))->token();
        }
        $account = $this->serviceAccount();
        $keyId = $account['private_key_id'];
        $cache = $this->config->privatePath('google-oauth-cache.json');
        $cached = $this->cachedToken($cache, $keyId);
        if ($cached !== null) { return $cached; }

        $lockPath = $this->config->privatePath('google-oauth.lock');
        requireThat(!is_link($lockPath), 503, 'No se pudo renovar la identidad de Google');
        $previous = umask(0077);
        try { $lock = @fopen($lockPath, 'c'); }
        finally { umask($previous); }
        requireThat(is_resource($lock), 503, 'No se pudo renovar la identidad de Google');
        try {
            requireThat(flock($lock, LOCK_EX), 503, 'No se pudo renovar la identidad de Google');
            clearstatcache(true, $cache);
            $cached = $this->cachedToken($cache, $keyId);
            if ($cached !== null) { return $cached; }

            $issued = time();
            $unsigned = base64url(jsonEncode(['alg'=>'RS256','typ'=>'JWT','kid'=>$keyId])) . '.' .
                base64url(jsonEncode(['iss'=>self::ADDRESS,'scope'=>'https://www.googleapis.com/auth/cloud-platform',
                    'aud'=>self::TOKEN_URL,'iat'=>$issued,'exp'=>$issued+300]));
            $key = openssl_pkey_get_private($account['private_key']);
            requireThat($key !== false && openssl_sign($unsigned, $signature, $key, OPENSSL_ALGO_SHA256),
                503, 'No se pudo firmar la credencial de Google');
            $response = $this->http->send('POST', self::TOKEN_URL,
                ['Content-Type: application/x-www-form-urlencoded'], http_build_query([
                    'grant_type'=>'urn:ietf:params:oauth:grant-type:jwt-bearer',
                    'assertion'=>$unsigned . '.' . base64url($signature),
                ], '', '&', PHP_QUERY_RFC3986));
            requireThat($response['status'] === 200, 503, 'Google no aceptó la credencial del servidor');
            $body = jsonObject($response['body']);
            $token = $body['access_token'] ?? null;
            $ttl = $body['expires_in'] ?? null;
            requireThat(self::validToken($token) && ($body['token_type'] ?? '') === 'Bearer'
                && is_int($ttl) && $ttl > 90, 503, 'Google devolvió una credencial inválida');
            writePrivate($cache, jsonEncode(['key_id'=>$keyId,'expires_at'=>$issued+min(3600,$ttl),'access_token'=>$token]));
            return $token;
        } finally { fclose($lock); }
    }

    private function hasServiceAccount(): bool
    {
        $path = $this->config->privatePath('google-service-account.json');
        return file_exists($path) || is_link($path);
    }

    private function serviceAccount(): array
    {
        $account = Config::privateJson($this->config->privatePath('google-service-account.json'));
        requireThat(($account['type'] ?? '') === 'service_account' && ($account['project_id'] ?? '') === Config::PROJECT
            && ($account['client_email'] ?? '') === self::ADDRESS && ($account['token_uri'] ?? '') === self::TOKEN_URL
            && is_string($account['private_key_id'] ?? null) && preg_match('/^[0-9a-f]{40}$/D',$account['private_key_id']) === 1
            && is_string($account['private_key'] ?? null) && str_starts_with($account['private_key'], '-----BEGIN PRIVATE KEY-----'),
            503, 'La clave no pertenece a la cuenta de servicio de TRIPLOGIX');
        return $account;
    }

    private function cachedToken(string $path, string $keyId): ?string
    {
        if (!is_file($path)) { return null; }
        $record = Config::privateJson($path);
        $expires = $record['expires_at'] ?? null;
        $token = $record['access_token'] ?? null;
        return ($record['key_id'] ?? '') === $keyId && is_int($expires) && $expires > time()+90
            && self::validToken($token) ? $token : null;
    }

    private static function validToken(mixed $value): bool
    {
        return is_string($value) && preg_match('/^[A-Za-z0-9._~-]{20,8192}$/D',$value) === 1;
    }
}
