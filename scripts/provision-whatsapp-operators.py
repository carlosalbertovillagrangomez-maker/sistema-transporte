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
import urllib.parse
import urllib.request

PROJECT = 'sistema-transporte-dec9d'
NUMBER = '779301031888'


def gcloud(*args):
    return subprocess.run(['gcloud', *args], check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True).stdout.strip()


def company_snapshot(token):
    ids = []
    page = None
    while True:
        params = [('pageSize', '300'), ('mask.fieldPaths', 'type')]
        if page:
            params.append(('pageToken', page))
        url = (f'https://firestore.googleapis.com/v1/projects/{PROJECT}/databases/'
               f'(default)/documents/clientes?{urllib.parse.urlencode(params)}')
        request = urllib.request.Request(url, headers={'Authorization': f'Bearer {token}'})
        with urllib.request.urlopen(request, timeout=20) as response:
            data = json.load(response)
        for row in data.get('documents', []):
            if row.get('fields', {}).get('type', {}).get('stringValue') == 'Empresa':
                ids.append(row['name'].rsplit('/', 1)[-1])
        page = data.get('nextPageToken')
        if not page:
            break
    ids = sorted(set(ids))
    if not ids or any(not re.fullmatch(r'[A-Za-z0-9_-]{10,128}', value) for value in ids):
        raise ValueError('Invalid company snapshot')
    return ids


def operator_plan(email, record, company_ids):
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email):
        raise ValueError('Invalid email')
    if not company_ids or any(not re.fullmatch(r'[A-Za-z0-9_-]{10,128}', value) for value in company_ids):
        raise ValueError('Explicit companies required')
    if record is not None and (record.disabled or record.email.lower() != email.lower()):
        raise ValueError('Account requires separate review')
    previous = dict(record.custom_claims or {}) if record is not None else {}
    if previous.get('triplogixRole') not in (None, 'dispatcher'):
        raise ValueError('Existing role requires separate review')
    claims = {**previous, 'triplogixRole': 'dispatcher',
              'triplogixCompanyIds': sorted(set(company_ids))}
    if len(json.dumps(claims, ensure_ascii=False, separators=(',', ':')).encode()) > 1000:
        raise ValueError('Claim size exceeds Firebase limit')
    return {'email': email, 'record': record, 'previous': previous, 'claims': claims}


def apply_plan(plan, backend):
    record = plan['record']
    if record is None:
        # No password or email verification is invented. Operator sets both.
        record = backend.create_user(email=plan['email'], email_verified=False, disabled=False)
    else:
        latest = backend.get_user(record.uid)
        if latest.disabled or latest.email.lower() != plan['email'].lower() or (latest.custom_claims or {}) != plan['previous']:
            raise ValueError('Account changed; review again')
    backend.set_custom_user_claims(record.uid, plan['claims'])
    verified = backend.get_user(record.uid)
    if verified.custom_claims != plan['claims']:
        raise ValueError('Claims not verified')
    return {'email': verified.email, 'uid': verified.uid,
            'emailVerified': verified.email_verified,
            'companyCount': len(plan['claims']['triplogixCompanyIds']), 'claimsVerified': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expected-admin', required=True)
    parser.add_argument('--operators', nargs='+', required=True)
    parser.add_argument('--all-current-companies', action='store_true', required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if gcloud('config', 'get-value', 'project') != PROJECT:
        raise ValueError('Wrong project')
    if gcloud('projects', 'describe', PROJECT, '--format=value(projectNumber)') != NUMBER:
        raise ValueError('Wrong project number')
    if gcloud('auth', 'list', '--filter=status:ACTIVE', '--format=value(account)') != args.expected_admin:
        raise ValueError('Wrong administrator')
    # Token never enters argv, environment variables, logs or a file.
    token = gcloud('auth', 'print-access-token')
    companies = company_snapshot(token)
    import firebase_admin
    from firebase_admin import auth, credentials
    from google.oauth2.credentials import Credentials

    class OwnerCredential(credentials.Base):
        def get_credential(self):
            return Credentials(token=token)

    firebase_admin.initialize_app(OwnerCredential(), {'projectId': PROJECT})
    plans = []
    for email in dict.fromkeys(args.operators):
        try:
            record = auth.get_user_by_email(email)
        except auth.UserNotFoundError:
            record = None
        plans.append(operator_plan(email, record, companies))
    digest = hashlib.sha256(json.dumps(companies).encode()).hexdigest()[:12]
    print(json.dumps({'mode': 'apply' if args.apply else 'dry-run', 'project': PROJECT,
                      'companyCount': len(companies), 'companySnapshot': digest,
                      'operators': [plan['email'] for plan in plans]}, ensure_ascii=False))
    if args.apply:
        for plan in plans:
            print(json.dumps(apply_plan(plan, auth), ensure_ascii=False))
        print('ALTA COMPLETADA. Sin contrasenas, correos, mensajes WhatsApp ni cambios de reglas.')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Upstream errors may include authentication details. Do not print them.
        print('ALTA INCOMPLETA. Revisar proyecto, cuenta propietaria, permisos y dependencias. '
              'Las filas claimsVerified=true anteriores si se completaron; no se eliminaron cuentas.', file=sys.stderr)
        sys.exit(1)
