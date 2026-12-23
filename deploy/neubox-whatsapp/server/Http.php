<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

interface Transport { public function send(string $method, string $url, array $headers = [], ?string $body = null): array; }

final class CurlTransport implements Transport
{
    public function send(string $method, string $url, array $headers = [], ?string $body = null): array
    {
        $host = parse_url($url, PHP_URL_HOST);
        $sheets = $method === 'GET' && is_string($host) && ($host === 'docs.google.com' || str_ends_with($host, '.googleusercontent.com'));
        $maximum = $sheets ? 8000000 : 1048576;
        requireThat(parse_url($url, PHP_URL_SCHEME) === 'https' && ($sheets || in_array($host, [
            'graph.facebook.com', 'oauth2.googleapis.com', 'www.googleapis.com', 'firestore.googleapis.com', 'identitytoolkit.googleapis.com', 'api.cloudflare.com'
        ], true)) && parse_url($url, PHP_URL_USER) === null && parse_url($url, PHP_URL_PORT) === null, 500, 'Destino HTTPS no permitido');
        $handle = curl_init($url);
        $responseBody = ''; $responseHeaders = [];
        curl_setopt_array($handle, [
            CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers,
            CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_TIMEOUT => 12, CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2, CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$responseHeaders): int {
                if (str_contains($line, ':')) { [$key, $value] = explode(':', $line, 2); $responseHeaders[strtolower(trim($key))] = trim($value); }
                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => static function ($ch, string $chunk) use (&$responseBody, $maximum): int {
                if (strlen($responseBody) + strlen($chunk) > $maximum) { return 0; }
                $responseBody .= $chunk; return strlen($chunk);
            }
        ]);
        if ($body !== null) { curl_setopt($handle, CURLOPT_POSTFIELDS, $body); }
        try {
            $ok = curl_exec($handle);
            requireThat($ok !== false, 503, 'No se pudo completar la conexión HTTPS');
            return ['status' => curl_getinfo($handle, CURLINFO_RESPONSE_CODE), 'headers' => $responseHeaders, 'body' => $responseBody];
        } finally { curl_close($handle); }
    }
}

interface Credentials { public function token(): string; }

