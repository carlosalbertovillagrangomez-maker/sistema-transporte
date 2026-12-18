import importlib.util
import io
import json
import pathlib
import subprocess
import types
import unittest
import urllib.error
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('provision', pathlib.Path(__file__).parents[1] / 'scripts/provision-whatsapp-operators.py')
provision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(provision)


class OperatorProvisionTests(unittest.TestCase):
    def test_verified_enrollment_rejects_missing_or_unverified_accounts(self):
        user=types.SimpleNamespace(disabled=False,email='real@example.com',email_verified=False,custom_claims={})
        for record,code in ((None,'CUENTA_NO_REGISTRADA'),(user,'CORREO_NO_VERIFICADO')):
            with self.assertRaises(provision.ProvisionError) as caught:
                provision.operator_plan('real@example.com',record,['company00001'],require_verified=True)
            self.assertEqual(caught.exception.safe_code,code)

    def test_self_declared_alias_does_not_define_authorized_companies(self):
        user=types.SimpleNamespace(disabled=False,email='real@example.com',email_verified=True,display_name='untrusted-alias',custom_claims={})
        plan=provision.operator_plan(user.email,user,['company00001'],require_verified=True)
        self.assertEqual(plan['claims']['triplogixCompanyIds'],['company00001'])
        self.assertEqual(user.custom_claims,{})

    def test_error_reports_stage_and_safe_codes_without_provider_payload(self):
        payload={'error':{'message':'Bearer fixture-secret-token', 'status':'PERMISSION_DENIED',
                          'details':[{'reason':'USER_PROJECT_DENIED', 'metadata':{'credential':'fixture-secret-token'}}]}}
        error=urllib.error.HTTPError('https://example.invalid/?secret=fixture-secret-token',403,
                                     'fixture-secret-token',{'Authorization':'fixture-secret-token'},io.BytesIO(json.dumps(payload).encode()))
        result=provision.safe_diagnostic(error,'consultar_operadores')
        self.assertEqual(result['httpStatus'],403)
        self.assertEqual(result['googleReason'],'USER_PROJECT_DENIED')
        self.assertEqual(result['etapa'],'consultar_operadores')
        self.assertNotIn('fixture-secret-token',json.dumps(result))

    def test_unknown_error_payload_cannot_break_or_leak_diagnostics(self):
        for fields in ({'status':{'secret':'fixture-secret'},'details':[{'reason':['fixture-secret']}]},
                       {'status':'fixture-secret','details':[{'reason':'fixture-secret'}]}):
            error=urllib.error.HTTPError('https://example.invalid',400,'fixture-secret',None,io.BytesIO(json.dumps({'error':fields}).encode()))
            self.assertNotIn('fixture-secret',json.dumps(provision.safe_diagnostic(error,'catalogo_empresas')))
        error=subprocess.CalledProcessError(1,['gcloud','fixture-secret'],stderr='fixture-secret')
        self.assertEqual(provision.safe_diagnostic(error,'cuenta_administradora')['codigo'],'GCLOUD_FALLO')
        self.assertNotIn('fixture-secret',json.dumps(provision.safe_diagnostic(error,'cuenta_administradora')))

    def test_project_mismatch_stops_before_token_or_mutation(self):
        calls=[]
        def gcloud(*args):
            calls.append(args)
            return 'another-project'
        argv=['provision','--expected-admin','owner@example.com','--operators','operator@example.com','--all-current-companies','--apply']
        with patch.object(provision,'gcloud',gcloud),patch.object(provision.sys,'argv',argv),patch('sys.stdout',io.StringIO()):
            with self.assertRaises(provision.ProvisionError) as caught:
                provision.main()
        self.assertEqual(caught.exception.safe_code,'PROYECTO_INCORRECTO')
        self.assertEqual(len(calls),1)

    def test_firestore_query_uses_quota_project_and_only_type_field(self):
        requests=[]
        def opened(request,timeout):
            requests.append(request)
            return io.BytesIO(json.dumps({'documents':[{'name':'projects/fake/databases/(default)/documents/clientes/company00001','fields':{'type':{'stringValue':'Empresa'}}}]}).encode())
        with patch.object(provision.urllib.request,'urlopen',opened):
            result=provision.company_snapshot('synthetic-token')
        self.assertEqual(result,['company00001'])
        self.assertEqual(requests[0].get_header('X-goog-user-project'),provision.PROJECT)
        query=provision.urllib.parse.parse_qs(provision.urllib.parse.urlparse(requests[0].full_url).query)
        self.assertEqual(query['mask.fieldPaths'],['type'])

    def test_other_admin_stops_before_credentials_and_writes(self):
        calls=[]
        def gcloud(*args):
            calls.append(args)
            return {('config','get-value','project'):provision.PROJECT,
                    ('projects','describe',provision.PROJECT,'--format=value(projectNumber)'):provision.NUMBER,
                    ('auth','list','--filter=status:ACTIVE','--format=value(account)'):'different@example.com'}[args]
        argv=['provision','--expected-admin','owner@example.com','--operators','operator@example.com','--all-current-companies','--apply']
        with patch.object(provision,'gcloud',gcloud),patch.object(provision.sys,'argv',argv),patch('sys.stdout',io.StringIO()):
            with self.assertRaises(provision.ProvisionError) as caught:
                provision.main()
        self.assertEqual(caught.exception.safe_code,'ADMINISTRADOR_DISTINTO')
        self.assertFalse(any('print-access-token' in call for call in calls))

    def test_explicit_scope_preserves_other_claims_without_wildcard(self):
        user = types.SimpleNamespace(disabled=False, email='operator@example.com', custom_claims={'otherFeature': True})
        plan = provision.operator_plan(user.email, user, ['company00001', 'company00002'])
        self.assertTrue(plan['claims']['otherFeature'])
        self.assertEqual(plan['claims']['triplogixCompanyIds'], ['company00001', 'company00002'])
        self.assertEqual(user.custom_claims, {'otherFeature': True})
        for ids in ([], ['*'], ['x' * 1000]):
            with self.assertRaises(ValueError):
                provision.operator_plan(user.email, user, ids)

    def test_existing_disabled_or_different_role_is_not_overridden(self):
        for disabled, role in ((True, None), (False, 'driver')):
            user = types.SimpleNamespace(disabled=disabled, email='operator@example.com', custom_claims={'triplogixRole': role})
            with self.assertRaises(ValueError):
                provision.operator_plan(user.email, user, ['company00001'])

    def test_new_account_has_no_password_or_false_verification(self):
        calls = []
        user = types.SimpleNamespace(uid='synthetic-operator', email='operator@example.com', email_verified=False, custom_claims={})
        def create(**options):
            calls.append(options)
            return user
        def claims(uid, value):
            user.custom_claims = value
        backend = types.SimpleNamespace(create_user=create, set_custom_user_claims=claims, get_user=lambda uid: user)
        result = provision.apply_plan(provision.operator_plan(user.email, None, ['company00001']), backend)
        self.assertNotIn('password', calls[0])
        self.assertFalse(calls[0]['email_verified'])
        self.assertFalse(result['emailVerified'])
        self.assertTrue(result['claimsVerified'])

    def test_concurrent_permission_change_blocks_write(self):
        user = types.SimpleNamespace(uid='synthetic-operator', disabled=False, email='operator@example.com', custom_claims={})
        plan = provision.operator_plan(user.email, user, ['company00001'])
        user.custom_claims = {'newPermission': True}
        backend = types.SimpleNamespace(get_user=lambda uid: user, set_custom_user_claims=lambda *args: self.fail('must not write'))
        with self.assertRaises(ValueError):
            provision.apply_plan(plan, backend)


if __name__ == '__main__':
    unittest.main()
