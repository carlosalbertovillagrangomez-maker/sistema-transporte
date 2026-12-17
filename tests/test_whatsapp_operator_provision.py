import importlib.util
import pathlib
import types
import unittest

spec = importlib.util.spec_from_file_location('provision', pathlib.Path(__file__).parents[1] / 'scripts/provision-whatsapp-operators.py')
provision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(provision)


class OperatorProvisionTests(unittest.TestCase):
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
