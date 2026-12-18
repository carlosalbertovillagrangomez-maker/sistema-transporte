#!/usr/bin/env python3
"""Owner-run administrative tool. Default: dry run. No passwords, emails or keys.

Requires firebase-admin from PyPI. Uses the owner's existing gcloud login only
in memory; never grants user-management privileges to the runtime account.
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

PROJECT = 'sistema-transporte-dec9d'
NUMBER = '779301031888'
active_stage = 'inicio'


class ProvisionError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.safe_code = code
        self.safe_message = message


def set_stage(name):
    global active_stage
    active_stage = name
    print(json.dumps({'etapa': name, 'estado': 'revisando'}), flush=True)


def safe_diagnostic(error, stage):
    # Only local messages and allowlisted API codes may leave the process.
    # Never print str(error), stderr, headers, URLs or response bodies.
    result = {'estado': 'ALTA_INCOMPLETA', 'etapa': stage, 'codigo': 'ERROR_NO_CLASIFICADO'}
    if isinstance(error, ProvisionError):
        return {**result, 'codigo': error.safe_code, 'detalle': error.safe_message}
    if isinstance(error, ModuleNotFoundError):
        return {**result, 'codigo': 'SDK_NO_INSTALADO', 'detalle': 'Falta firebase-admin en el entorno Python utilizado.'}
    if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)):
        return {**result, 'codigo': 'TIEMPO_AGOTADO'}
    if isinstance(error, subprocess.CalledProcessError):
        return {**result, 'codigo': 'GCLOUD_FALLO', 'detalle': 'La consulta gcloud no termino correctamente; revisar la sesion activa.'}
    payload = {}
    response = getattr(error, 'http_response', None)
    status = getattr(response, 'status_code', None)
    if isinstance(error, urllib.error.HTTPError):
        status = error.code
        try:
            payload = json.loads(error.read(16384))
        except Exception:
            pass
    elif response is not None:
        try:
            payload = response.json()
        except Exception:
            pass
    if isinstance(status, int) and 100 <= status <= 599:
        result.update(codigo='GOOGLE_API_ERROR', httpStatus=status)
    google_error = payload.get('error', {}) if isinstance(payload, dict) else {}
    if not isinstance(google_error, dict):
        google_error = {}
    statuses = {'UNAUTHENTICATED', 'PERMISSION_DENIED', 'NOT_FOUND', 'INVALID_ARGUMENT',
                'FAILED_PRECONDITION', 'RESOURCE_EXHAUSTED', 'UNAVAILABLE', 'INTERNAL', 'ALREADY_EXISTS'}
    google_status = google_error.get('status')
    if isinstance(google_status, str) and google_status in statuses:
        result['googleStatus'] = google_status
    reasons = {'SERVICE_DISABLED', 'SERVICE_USAGE_DENIED', 'CONSUMER_INVALID', 'USER_PROJECT_DENIED',
               'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'RATE_LIMIT_EXCEEDED', 'BILLING_DISABLED',
               'PROJECT_DELETED', 'PROJECT_NOT_FOUND', 'SECURITY_POLICY_VIOLATED'}
    details = google_error.get('details', [])
    if isinstance(details, list):
        for detail in details:
            if isinstance(detail, dict) and isinstance(detail.get('reason'), str) and detail['reason'] in reasons:
                result['googleReason'] = detail['reason']
                break
    sdk_codes = {'permission-denied', 'unauthenticated', 'not-found', 'invalid-argument',
                 'failed-precondition', 'resource-exhausted', 'unavailable', 'internal',
                 'already-exists', 'user-not-found', 'email-already-exists'}
    sdk_code = getattr(error, 'code', None)
    if isinstance(sdk_code, str) and sdk_code in sdk_codes:
        result['sdkCode'] = sdk_code
    if isinstance(error, urllib.error.URLError) and not isinstance(error, urllib.error.HTTPError):
        result['codigo'] = 'ERROR_DE_RED'
    return result


def gcloud(*args):
    return subprocess.run(['gcloud', *args], check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, timeout=45).stdout.strip()


def company_snapshot(token):
    ids = []
    page = None
    while True:
        params = [('pageSize', '300'), ('mask.fieldPaths', 'type')]
        if page:
            params.append(('pageToken', page))
        url = (f'https://firestore.googleapis.com/v1/projects/{PROJECT}/databases/'
               f'(default)/documents/clientes?{urllib.parse.urlencode(params)}')
        request = urllib.request.Request(url, headers={'Authorization': f'Bearer {token}',
                                                       'x-goog-user-project': PROJECT})
        with urllib.request.urlopen(request, timeout=20) as response:
            data = json.load(response)
        for row in data.get('documents', []):
            if row.get('fields', {}).get('type', {}).get('stringValue') == 'Empresa':
                ids.append(row['name'].rsplit('/', 1)[-1])
        page = data.get('nextPageToken')
        if not page:
            break
    ids = sorted(set(ids))
    if not ids:
        raise ProvisionError('SIN_EMPRESAS', 'No se encontraron documentos clientes de tipo Empresa. Sin altas.')
    if any(not re.fullmatch(r'[A-Za-z0-9_-]{10,128}', value) for value in ids):
        raise ProvisionError('ID_EMPRESA_INCOMPATIBLE', 'Hay IDs de empresa incompatibles con el backend. Sin altas.')
    return ids


def operator_plan(email, record, company_ids, require_verified=False):
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email):
        raise ProvisionError('CORREO_INVALIDO', 'El correo indicado no tiene un formato valido.')
    if not company_ids or any(not re.fullmatch(r'[A-Za-z0-9_-]{10,128}', value) for value in company_ids):
        raise ProvisionError('EMPRESAS_INVALIDAS', 'Se requieren IDs de empresa explicitos y compatibles.')
    if require_verified and record is None:
        raise ProvisionError('CUENTA_NO_REGISTRADA', 'El operador debe registrar su correo real antes de autorizarlo.')
    if require_verified and record.email_verified is not True:
        raise ProvisionError('CORREO_NO_VERIFICADO', 'El operador debe verificar la posesion del correo real antes de autorizarlo.')
    if record is not None and (record.disabled or record.email.lower() != email.lower()):
        raise ProvisionError('CUENTA_REQUIERE_REVISION', 'La cuenta esta deshabilitada o su correo no coincide. No se modifica.')
    previous = dict(record.custom_claims or {}) if record is not None else {}
    if previous.get('triplogixRole') not in (None, 'dispatcher'):
        raise ProvisionError('ROL_REQUIERE_REVISION', 'La cuenta ya tiene otro rol. No se modifica.')
    claims = {**previous, 'triplogixRole': 'dispatcher',
              'triplogixCompanyIds': sorted(set(company_ids))}
    if len(json.dumps(claims, ensure_ascii=False, separators=(',', ':')).encode()) > 1000:
        raise ProvisionError('LIMITE_CLAIMS', 'Los permisos superan 1000 bytes. Se requiere otra estrategia de autorizacion.')
    return {'email': email, 'record': record, 'previous': previous, 'claims': claims}


def apply_plan(plan, backend):
    record = plan['record']
    if record is None:
        # No password or email verification is invented. Operator sets both.
        record = backend.create_user(email=plan['email'], email_verified=False, disabled=False)
    else:
        latest = backend.get_user(record.uid)
        if latest.disabled or latest.email.lower() != plan['email'].lower() or (latest.custom_claims or {}) != plan['previous']:
            raise ProvisionError('CUENTA_CAMBIO', 'La cuenta cambio durante el proceso. Revisar antes de continuar.')
    backend.set_custom_user_claims(record.uid, plan['claims'])
    verified = backend.get_user(record.uid)
    if verified.custom_claims != plan['claims']:
        raise ProvisionError('CLAIMS_NO_CONFIRMADOS', 'La lectura posterior no confirma los permisos solicitados.')
    return {'email': verified.email, 'uid': verified.uid,
            'emailVerified': verified.email_verified,
            'companyCount': len(plan['claims']['triplogixCompanyIds']), 'claimsVerified': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expected-admin', required=True)
    parser.add_argument('--operators', nargs='+', required=True)
    parser.add_argument('--all-current-companies', action='store_true', required=True)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--require-verified', action='store_true', help='Autoriza solo correos ya registrados y verificados; no crea cuentas.')
    args = parser.parse_args()
    set_stage('proyecto_activo')
    if gcloud('config', 'get-value', 'project') != PROJECT:
        raise ProvisionError('PROYECTO_INCORRECTO', f'La sesion debe apuntar a {PROJECT}. Sin cambios.')
    set_stage('numero_proyecto')
    if gcloud('projects', 'describe', PROJECT, '--format=value(projectNumber)') != NUMBER:
        raise ProvisionError('NUMERO_PROYECTO_INCORRECTO', 'El numero del proyecto no coincide. Sin cambios.')
    set_stage('cuenta_administradora')
    if gcloud('auth', 'list', '--filter=status:ACTIVE', '--format=value(account)').casefold() != args.expected_admin.strip().casefold():
        raise ProvisionError('ADMINISTRADOR_DISTINTO', 'La cuenta gcloud activa no coincide con --expected-admin. Sin cambios.')
    # Token never enters argv, environment variables, logs or a file.
    set_stage('credencial_temporal')
    token = gcloud('auth', 'print-access-token')
    if not token:
        raise ProvisionError('SIN_CREDENCIAL', 'gcloud no devolvio una credencial temporal. Sin cambios.')
    set_stage('catalogo_empresas')
    companies = company_snapshot(token)
    print(json.dumps({'empresasEncontradas': len(companies)}), flush=True)
    set_stage('inicializar_sdk')
    import firebase_admin
    from firebase_admin import auth, credentials
    from google.oauth2.credentials import Credentials

    class OwnerCredential(credentials.Base):
        def get_credential(self):
            return Credentials(token=token, quota_project_id=PROJECT)

    firebase_admin.initialize_app(OwnerCredential(), {'projectId': PROJECT, 'httpTimeout': 30})
    plans = []
    set_stage('consultar_operadores')
    for email in dict.fromkeys(value.strip().lower() for value in args.operators):
        try:
            record = auth.get_user_by_email(email)
        except auth.UserNotFoundError:
            record = None
        plans.append(operator_plan(email, record, companies, require_verified=args.require_verified))
    digest = hashlib.sha256(json.dumps(companies).encode()).hexdigest()[:12]
    print(json.dumps({'mode': 'apply' if args.apply else 'dry-run', 'project': PROJECT,
                      'companyCount': len(companies), 'companySnapshot': digest,
                      'operators': [plan['email'] for plan in plans]}, ensure_ascii=False))
    if args.apply:
        set_stage('aplicar_permisos')
        for plan in plans:
            print(json.dumps(apply_plan(plan, auth), ensure_ascii=False), flush=True)
        print('ALTA COMPLETADA. Sin contrasenas, correos, mensajes WhatsApp ni cambios de reglas.')


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print(json.dumps({'estado': 'INTERRUMPIDO', 'etapa': active_stage,
                          'detalle': 'Se detuvo por teclado. Revisar filas claimsVerified=true antes de repetir.'}), file=sys.stderr)
        sys.exit(130)
    except Exception as error:
        print(json.dumps(safe_diagnostic(error, active_stage), ensure_ascii=False), file=sys.stderr)
        print('Las filas claimsVerified=true anteriores si se completaron; no se eliminaron cuentas.', file=sys.stderr)
        sys.exit(1)
