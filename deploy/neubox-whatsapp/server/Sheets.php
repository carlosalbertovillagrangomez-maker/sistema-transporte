<?php
declare(strict_types=1);
namespace Triplogix\Whatsapp;

final class Sheets
{
    public function __construct(private readonly Transport $transport = new CurlTransport()) {}

    public function export(array $query, bool $workbook): string
    {
        $id=$query['sheetId'] ?? null;
        $gid=$query['gid'] ?? '0';
        requireThat(is_string($id) && preg_match('/^[A-Za-z0-9_-]{20,160}$/D',$id)===1 &&
            ($workbook || (is_string($gid) && preg_match('/^\d{1,12}$/D',$gid)===1)),400,'Enlace de Google Sheets inválido');
        $url='https://docs.google.com/spreadsheets/d/'.$id.'/export?'.($workbook?'format=xlsx':'format=csv&gid='.$gid);
        for ($hop=0;$hop<4;$hop++) {
            $host=parse_url($url,PHP_URL_HOST);
            requireThat(is_string($host) && ($host==='docs.google.com' || str_ends_with($host,'.googleusercontent.com')) &&
                parse_url($url,PHP_URL_SCHEME)==='https' && parse_url($url,PHP_URL_USER)===null &&
                parse_url($url,PHP_URL_PORT)===null,403,'Google requiere autorización para esta hoja');
            $response=$this->transport->send('GET',$url,['Accept: '.($workbook?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv')]);
            if (in_array($response['status'],[301,302,303,307,308],true)) {
                $url=$response['headers']['location'] ?? '';
                continue;
            }
            requireThat($response['status']===200,403,'Google no permitió exportar la hoja');
            $type=strtolower($response['headers']['content-type'] ?? '');
            $body=$response['body'];
            requireThat(!str_contains($type,'text/html') && !str_contains($type,'application/json'),403,'Google requiere autorización para esta hoja');
            requireThat(strlen($body)<=($workbook?8000000:2000000),413,'El archivo de Google supera el límite');
            requireThat($workbook?str_starts_with($body,"PK\x03\x04"):(trim($body) !== '' && !str_starts_with(ltrim($body),'<') && preg_match('//u',$body)===1),
                403,'Google no devolvió una hoja válida');
            return $body;
        }
        throw new ApiError(502,'Google no completó la exportación');
    }
}
