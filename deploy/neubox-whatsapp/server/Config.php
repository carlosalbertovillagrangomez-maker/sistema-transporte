<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

final class Config
{
    public const PROJECT = 'sistema-transporte-dec9d';
    public const WABA = '1323577319923956';
    public const PHONE_ID = '1479658761903037';
    public const APP_ID = '1476496503937682';
    public const GRAPH = 'v27.0';

    public function __construct(public readonly string $privateDirectory, private readonly array $values) {}

    public static function load(string $path, string $documentRoot): self
    {
        $folder = realpath($path);
        $root = realpath($documentRoot);
        requireThat(is_string($folder) && is_string($root) && !is_link($path) &&
            $folder !== $root && !str_starts_with($folder . '/', $root . '/') && (fileperms($folder) & 0077) === 0,
            503, 'Directorio privado de WhatsApp no disponible');
        $file = $folder . '/settings.json';
        $values = is_file($file) ? self::privateJson($file) : [];
        return new self($folder, $values);
    }

    public function privatePath(string $name): string { return $this->privateDirectory . '/' . $name; }
    public function enabled(string $feature): bool { return ($this->values[$feature] ?? false) === true; }
    public function secret(string $key): string
    {
        $value = $this->values[$key] ?? '';
        return is_string($value) && preg_match('/^[A-Za-z0-9_.~+\/=\-]{16,8192}$/D', $value) === 1 ? $value : '';
    }

    public static function privateJson(string $file): array
    {
        requireThat(is_file($file) && !is_link($file) && (fileperms($file) & 0077) === 0 && filesize($file) <= 32768,
            503, 'Archivo privado no disponible');
        return jsonObject((string) file_get_contents($file));
    }
}

final class TemporaryGoogleToken implements Credentials
{
    public function __construct(private readonly Config $config) {}
    public function token(): string
    {
        $value = Config::privateJson($this->config->privatePath('google-token.json'));
        $issued = $value['issued_at'] ?? null;
        $expires = $value['expires_at'] ?? null;
        $token = $value['access_token'] ?? null;
        requireThat(($value['project_id'] ?? '') === Config::PROJECT && is_int($issued) && is_int($expires) &&
            $issued <= time() && time() + 15 < $expires && $expires - $issued <= 900 &&
            is_string($token) && preg_match('/^[A-Za-z0-9._~-]{20,8192}$/D', $token) === 1,
            503, 'Credencial temporal de Firebase no disponible');
        return $token;
    }
}
