"""Local sessions, development password verification, and Entra sign-in."""

import argparse
import base64
import getpass
import hashlib
import hmac
import os
import secrets
import time
import uuid

import jwt
import msal

SESSION_COOKIE = "radar_session"
FLOW_COOKIE = "radar_flow"
SESSION_SECONDS = 8 * 60 * 60
FLOW_SECONDS = 10 * 60


def password_hash(password: str) -> str:
    if not password or len(password.encode("utf-8")) > 1024:
        raise ValueError("Password must contain between 1 and 1024 bytes.")
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
    return "scrypt$" + base64.urlsafe_b64encode(salt + digest).decode("ascii")


def verify_password(password: str, encoded: str) -> bool:
    if not isinstance(password, str) or len(password.encode("utf-8")) > 1024:
        return False
    try:
        scheme, data = encoded.split("$", 1)
        raw = base64.b64decode(data.encode("ascii"), altchars=b"-_", validate=True)
        if scheme != "scrypt" or len(raw) != 80:
            return False
        actual = hashlib.scrypt(password.encode("utf-8"), salt=raw[:16], n=16384, r=8, p=1)
        return hmac.compare_digest(actual, raw[16:])
    except (ValueError, UnicodeError):
        return False


def prompt_password_hash() -> str:
    password = getpass.getpass("Administrator password: ")
    confirmation = getpass.getpass("Confirm administrator password: ")
    if not hmac.compare_digest(password.encode("utf-8"), confirmation.encode("utf-8")):
        raise ValueError("Passwords do not match. Run the command again.")
    return password_hash(password)


def main() -> None:
    parser = argparse.ArgumentParser(description="Configure or check the local administrator password.")
    parser.add_argument("--check", action="store_true", help="Check the configured password without changing it.")
    args = parser.parse_args()
    if not args.check:
        print(prompt_password_hash())
        return
    encoded = os.environ.get("RADAR_ADMIN_PASSWORD_HASH", "")
    if not encoded:
        raise SystemExit("No administrator password is configured in this terminal.")
    if not verify_password(getpass.getpass("Administrator password: "), encoded):
        raise SystemExit("Password does not match the configuration in this terminal.")
    print("Password matches the configuration in this terminal.")


class Auth:
    def __init__(self):
        self.password = os.environ.get("RADAR_ADMIN_PASSWORD_HASH", "")
        self.tenant = os.environ.get("RADAR_ENTRA_TENANT_ID", "")
        self.client_id = os.environ.get("RADAR_ENTRA_CLIENT_ID", "")
        self.client_secret = os.environ.get("RADAR_ENTRA_CLIENT_SECRET", "")
        self.sessions = {}
        self.flows = {}
        self.failures = []
        if self.tenant:
            self.tenant = str(uuid.UUID(self.tenant))
        if self.client_id:
            self.client_id = str(uuid.UUID(self.client_id))

    @property
    def sso_enabled(self):
        return bool(self.tenant and self.client_id and self.client_secret)

    def manual_login(self, username, password):
        now = time.time()
        self.failures = [stamp for stamp in self.failures if now - stamp < 60]
        if len(self.failures) >= 5:
            raise PermissionError("Too many sign-in attempts. Try again in one minute.")
        valid = verify_password(password, self.password)
        if not (username == "admin" and valid):
            self.failures.append(now)
            return None
        self.failures.clear()
        return {"id": "admin", "name": "Administrator", "role": "administrator"}

    def create_session(self, user):
        token = secrets.token_urlsafe(32)
        now = time.time()
        self.sessions = {key: value for key, value in self.sessions.items() if value[0] > now}
        self.sessions[token] = (now + SESSION_SECONDS, user)
        return token

    def user(self, token):
        entry = self.sessions.get(token)
        if not entry:
            return None
        if entry[0] <= time.time():
            del self.sessions[token]
            return None
        return entry[1]

    def logout(self, token):
        self.sessions.pop(token, None)

    def _client(self):
        if not self.sso_enabled:
            raise ValueError("Microsoft Entra sign-in is not configured.")
        return msal.ConfidentialClientApplication(
            self.client_id, authority=f"https://login.microsoftonline.com/{self.tenant}",
            client_credential=self.client_secret, timeout=10,
        )

    def begin_sso(self, redirect_uri):
        now = time.time()
        self.flows = {key: value for key, value in self.flows.items() if value[0] > now}
        if len(self.flows) >= 100:
            raise ValueError("Too many pending sign-in attempts.")
        flow = self._client().initiate_auth_code_flow(scopes=[], redirect_uri=redirect_uri)
        if not flow.get("auth_uri"):
            raise ValueError("Could not start Microsoft Entra sign-in.")
        token = secrets.token_urlsafe(32)
        self.flows[token] = (now + FLOW_SECONDS, flow)
        return token, flow["auth_uri"]

    def finish_sso(self, token, params):
        entry = self.flows.pop(token, None)
        if not entry or entry[0] <= time.time():
            raise ValueError("Sign-in request expired or is invalid.")
        result = self._client().acquire_token_by_auth_code_flow(entry[1], params)
        if "id_token" not in result:
            raise ValueError("Microsoft Entra sign-in was not completed.")
        jwks = jwt.PyJWKClient(
            f"https://login.microsoftonline.com/{self.tenant}/discovery/v2.0/keys",
            timeout=10,
        )
        key = jwks.get_signing_key_from_jwt(result["id_token"])
        claims = jwt.decode(
            result["id_token"], key.key, algorithms=["RS256"], audience=self.client_id,
            issuer=f"https://login.microsoftonline.com/{self.tenant}/v2.0",
            options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        )
        if claims.get("tid") != self.tenant or not claims.get("oid"):
            raise ValueError("The account does not belong to the configured tenant.")
        return {
            "id": f"entra:{self.tenant}:{claims['oid']}",
            "name": claims.get("name") or claims.get("preferred_username") or "Microsoft Entra user",
            "role": "administrator",
        }


if __name__ == "__main__":
    main()
