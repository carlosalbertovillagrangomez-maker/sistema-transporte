<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

const CONTROLS = 'whatsappControlesV2';
const BLOCKS = 'whatsappBajasV2';
const LEDGER = 'whatsappEnviosV2';

function digest(string $value): string { return hash('sha256', $value); }
function mexicanNumber(mixed $value): ?string
{
    if (!is_string($value) || strlen($value) > 64) { return null; }
    $digits = preg_replace('/\D/', '', $value);
    if (str_starts_with($digits, '00')) { $digits = substr($digits, 2); }
    if (preg_match('/^521\d{10}$/D', $digits)) { $digits = '52' . substr($digits, 3); }
    if (preg_match('/^\d{10}$/D', $digits)) { $digits = '52' . $digits; }
    return preg_match('/^52\d{10}$/D', $digits) ? $digits : null;
}
function parseConsent(string $text): ?array
{
    if (strlen($text) > 185) { return null; }
    $choice = 'Acepto recibir avisos operativos de TRIPLOGIX por WhatsApp como';
    $withdraw = 'Retiro mi autorización para avisos de TRIPLOGIX por WhatsApp como';
    if (!preg_match('/^(' . $choice . '|' . $withdraw . ') (pasajero|conductor)\. Código: ([a-f0-9]{32})$/iuD', trim($text), $m)) {
        return null;
    }
    return ['active' => str_starts_with(strtolower($m[1]), 'acepto'),
        'role' => strtolower($m[2]) === 'conductor' ? 'driver' : 'passenger', 'code' => strtolower($m[3])];
}
function consentSubject(string $role, string $phoneHash): string { return "consent_v1_{$role}_{$phoneHash}"; }
function receiptId(string $code): string { return 'consent_receipt_' . digest($code); }
function nowMillis(): int { return (int) floor(microtime(true) * 1000); }

function createRecord(Repository $repo, string $collection, string $id, array $fields): bool
{
    try { $repo->commit([['collection'=>$collection,'id'=>$id,'fields'=>$fields,'version'=>null]]); return true; }
    catch (ApiError $error) { if ($error->status === 409) { return false; } throw $error; }
}
function updateRecord(Repository $repo, Document $doc, array $fields): bool
{
    try { $repo->commit([$doc->write($fields)]); return true; }
    catch (ApiError $error) { if ($error->status === 409) { return false; } throw $error; }
}

final class ConsentState
{
    public function __construct(private readonly Repository $repo) {}
    public function record(array $choice, string $number, string $messageId, int $at): void
    {
        if ($at < 1 || $at > nowMillis() + 120000 || !preg_match('/^wamid\.[A-Za-z0-9_+\/=\-]{1,512}$/D',$messageId)) { return; }
        $phoneHash = digest($number);
        $value = ['role'=>$choice['role'], 'phoneHash'=>$phoneHash, 'active'=>$choice['active'], 'at'=>$at,
            'eventId'=>digest($messageId), 'version'=>1];
        $receipt = receiptId($choice['code']);
        if (!createRecord($this->repo, CONTROLS, $receipt, $value)) {
            $before = $this->repo->get(CONTROLS, $receipt, false)?->data;
            if (($before['eventId'] ?? null) !== $value['eventId'] || ($before['phoneHash'] ?? null) !== $phoneHash ||
                ($before['role'] ?? null) !== $value['role']) { return; }
        }
        $key = consentSubject($value['role'],$phoneHash);
        for ($attempt=0;$attempt<5;$attempt++) {
            $current = $this->repo->get(CONTROLS, $key, false);
            if (!$current) {
                if (createRecord($this->repo, CONTROLS, $key, $value)) { return; }
                continue;
            }
            if ($current->data['at'] > $at || ($current->data['at'] === $at && (!$current->data['active'] || $value['active']))) { return; }
            if (updateRecord($this->repo,$current,$value)) { return; }
        }
        throw new ApiError(503,'El registro de consentimiento cambió');
    }

    public function check(array $body): array
    {
        $action=$body['action'] ?? null; $role=$body['role'] ?? null; $code=$body['code'] ?? null; $phoneHash=$body['phoneHash'] ?? null;
        requireThat(in_array($action,['status','withdraw'],true) && in_array($role,['passenger','driver'],true) &&
            is_string($code) && preg_match('/^[a-f0-9]{32}$/D',$code) === 1 &&
            is_string($phoneHash) && preg_match('/^[a-f0-9]{64}$/D',$phoneHash) === 1,400,'Solicitud de consentimiento inválida');
        $receipt=$this->repo->get(CONTROLS,receiptId($code),false)?->data;
        $pending=($receipt['role'] ?? null)!==$role || ($receipt['phoneHash'] ?? null)!==$phoneHash;
        for ($attempt=0;$attempt<5;$attempt++) {
            $doc=$pending ? null : $this->repo->get(CONTROLS,consentSubject($role,$phoneHash),false);
            if (!$doc || $doc->data['at'] < $receipt['at']) {
                requireThat($action==='status',403,'Confirmación no disponible');
                return ['state'=>'pending'];
            }
            if ($action==='status') {
                return ['state'=>$doc->data['active'] && !$this->repo->get(BLOCKS,$phoneHash,false) ? 'active' : 'inactive'];
            }
            if (!$doc->data['active']) { return ['state'=>'inactive']; }
            if ($doc->data['eventId']!==$receipt['eventId']) { return ['state'=>'confirmation_required']; }
            $fields=['active'=>false,'at'=>max(nowMillis(),$doc->data['at']),'source'=>'settings'];
            if (updateRecord($this->repo,$doc,$fields)) { return ['state'=>'inactive']; }
        }
        throw new ApiError(503,'El registro de consentimiento cambió');
    }
}
