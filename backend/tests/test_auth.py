import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from backend.auth import Auth, main, password_hash, prompt_password_hash, verify_password


class AuthTests(unittest.TestCase):
    def test_password_hash_is_salted_and_verified(self):
        first = password_hash("example password")
        self.assertNotEqual(first, password_hash("example password"))
        self.assertTrue(verify_password("example password", first))
        self.assertFalse(verify_password("wrong", first))
        self.assertFalse(verify_password("example password", "invalid"))

    def test_password_setup_requires_matching_entries(self):
        with patch("backend.auth.getpass.getpass", side_effect=["correct", "correct"]):
            self.assertTrue(verify_password("correct", prompt_password_hash()))
        with patch("backend.auth.getpass.getpass", side_effect=["correct", "mistyped"]):
            with self.assertRaisesRegex(ValueError, "do not match"):
                prompt_password_hash()

    def test_password_check_reports_whether_the_configured_password_matches(self):
        encoded = password_hash("correct")
        with patch("sys.argv", ["auth", "--check"]), \
             patch.dict(os.environ, {"RADAR_ADMIN_PASSWORD_HASH": encoded}), \
             patch("backend.auth.getpass.getpass", return_value="correct"), \
             patch("builtins.print") as output:
            main()
            output.assert_called_once_with("Password matches the configuration in this terminal.")
        with patch("sys.argv", ["auth", "--check"]), \
             patch.dict(os.environ, {"RADAR_ADMIN_PASSWORD_HASH": encoded}), \
             patch("backend.auth.getpass.getpass", return_value="wrong"):
            with self.assertRaisesRegex(SystemExit, "does not match"):
                main()

    def test_sso_requires_a_valid_signed_token_from_the_configured_tenant(self):
        tenant = str(uuid4())
        client = str(uuid4())
        now = int(time.time())
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        claims = {
            "iss": f"https://login.microsoftonline.com/{tenant}/v2.0",
            "aud": client, "tid": tenant, "oid": str(uuid4()), "sub": "subject",
            "iat": now, "exp": now + 300, "name": "Example user",
        }
        with patch.dict(os.environ, {"RADAR_ENTRA_TENANT_ID": tenant, "RADAR_ENTRA_CLIENT_ID": client,
                                    "RADAR_ENTRA_CLIENT_SECRET": "test-secret"}, clear=True):
            auth = Auth()
        token = jwt.encode(claims, key, algorithm="RS256")
        mock_client = SimpleNamespace(acquire_token_by_auth_code_flow=lambda flow, params: {"id_token": token})
        with patch.object(auth, "_client", return_value=mock_client), \
             patch("backend.auth.jwt.PyJWKClient") as jwks:
            jwks.return_value.get_signing_key_from_jwt.return_value.key = key.public_key()
            auth.flows["flow"] = (time.time() + 60, {"state": "expected"})
            user = auth.finish_sso("flow", {"state": "expected"})
            self.assertEqual(user["id"], f"entra:{tenant}:{claims['oid']}")
            self.assertEqual(user["role"], "administrator")
            with self.assertRaises(ValueError):
                auth.finish_sso("flow", {"state": "expected"})

            claims["aud"] = str(uuid4())
            token = jwt.encode(claims, key, algorithm="RS256")
            auth.flows["flow"] = (time.time() + 60, {})
            with self.assertRaises(jwt.InvalidAudienceError):
                auth.finish_sso("flow", {})

            claims["aud"] = client
            claims["tid"] = str(uuid4())
            token = jwt.encode(claims, key, algorithm="RS256")
            auth.flows["flow"] = (time.time() + 60, {})
            with self.assertRaises(ValueError):
                auth.finish_sso("flow", {})

