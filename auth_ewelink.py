"""One-time OAuth 2.0 browser flow for eWeLink Open Platform API v2.

Reads EWELINK_APP_ID, EWELINK_APP_SECRET, EWELINK_REGION, EWELINK_REDIRECT_URI from .env,
saves tokens atomically (0600) to data/ewelink_token.json, and lists all discovered devices.

Run: python3 auth_ewelink.py  (pip install requests python-dotenv)
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import string
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse

from dotenv import load_dotenv
import requests

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
TOKEN_PATH = os.getenv("EWELINK_TOKEN_FILE", str(ROOT / "data" / "ewelink_token.json"))
LOGIN_BASE = "https://c2ccdn.coolkit.cc/oauth/index.html"
REGION_HOSTS = {
    "eu": "https://eu-apia.coolkit.cc",
    "us": "https://us-apia.coolkit.cc",
    "as": "https://as-apia.coolkit.cc",
    "cn": "https://cn-apia.coolkit.cn",
}


def _nonce(length: int = 8) -> str:
    alphabet = string.ascii_letters + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(length))


def _sign(secret: str, message: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).digest()
    return base64.b64encode(digest).decode("ascii")


def _save_json_0600(path: str, payload: dict) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    os.chmod(path, 0o600)


def _api_base(region: str) -> str:
    return REGION_HOSTS.get((region or "eu").lower().strip(), "https://eu-apia.coolkit.cc")


def _wait_for_callback(redirect_uri: str, expected_state: str, timeout: int = 180) -> dict:
    parsed = urlparse(redirect_uri)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 8766
    expected_path = parsed.path or "/callback"
    result: dict = {}
    done = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002
            return

        def do_GET(self):
            req = urlparse(self.path)
            if req.path != expected_path:
                self.send_response(404)
                self.end_headers()
                return
            qs = parse_qs(req.query)
            code = (qs.get("code") or [""])[0]
            state = (qs.get("state") or [""])[0]
            region = (qs.get("region") or [""])[0]
            if not code:
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b"Missing authorization code.")
                return
            if state and state != expected_state:
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b"State mismatch.")
                return
            result["code"] = code
            result["region"] = region
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(
                b"<html><body style='font-family:sans-serif;padding:2rem'>"
                b"<h2>eWeLink autorise !</h2>"
                b"<p>Tu peux fermer cet onglet et revenir dans le terminal.</p>"
                b"</body></html>"
            )
            done.set()

    server = HTTPServer((host, port), Handler)
    server.timeout = 1.0

    def serve():
        deadline = time.time() + timeout
        while not done.is_set() and time.time() < deadline:
            server.handle_request()
        server.server_close()

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    return {"event": done, "result": result, "thread": t}


def _list_devices(base: str, app_id: str, access_token: str) -> None:
    headers = {
        "Authorization": f"Bearer {access_token}",
        "X-CK-Appid": app_id,
        "X-CK-Nonce": _nonce(),
        "Content-Type": "application/json; charset=utf-8",
    }
    fam_res = requests.get(f"{base}/v2/family", headers=headers, timeout=12)
    fam_json = fam_res.json()
    families = (fam_json.get("data") or {}).get("familyList") or []
    if not families:
        families = [{"id": "", "name": "Default"}]

    total = 0
    print("\n--- Appareils eWeLink decouverts ---")
    for fam in families:
        fid = fam.get("id") or ""
        fname = fam.get("name") or "Home"
        params = {"familyid": fid} if fid else {}
        r = requests.get(f"{base}/v2/device/thing", headers=headers, params=params, timeout=12)
        j = r.json()
        if j.get("error", 0) != 0:
            print(f"[!] Famille '{fname}': erreur API {j.get('error')}: {j.get('msg')}")
            continue
        things = (j.get("data") or {}).get("thingList") or []
        for entry in things:
            data = entry.get("itemData") or {}
            if not data:
                continue
            total += 1
            name = data.get("name") or "(sans nom)"
            dev_id = data.get("deviceid") or ""
            uiid = (data.get("extra") or {}).get("uiid")
            online = data.get("online")
            dev_params = data.get("params") or {}
            interesting = {
                k: dev_params[k]
                for k in ("switch", "switches", "power", "voltage", "current", "brightness", "colorTemp")
                if k in dev_params
            }
            print(f"- [{fname}] {name} | id={dev_id} | uiid={uiid} | online={online} | params={interesting}")
    if total == 0:
        print("Aucun appareil trouve sur ce compte eWeLink.")


def main() -> int:
    app_id = os.getenv("EWELINK_APP_ID", "").strip()
    app_secret = os.getenv("EWELINK_APP_SECRET", "").strip()
    region = os.getenv("EWELINK_REGION", "eu").strip().lower()
    redirect_uri = os.getenv("EWELINK_REDIRECT_URI", "http://127.0.0.1:8766/callback").strip()

    if not app_id or not app_secret:
        print("Error: EWELINK_APP_ID and EWELINK_APP_SECRET must be set in .env.")
        return 1

    seq = str(int(time.time() * 1000))
    state = secrets.token_urlsafe(12)
    nonce = _nonce()
    auth_sig = _sign(app_secret, f"{app_id}_{seq}")

    query = urlencode(
        {
            "clientId": app_id,
            "seq": seq,
            "authorization": auth_sig,
            "redirectUrl": redirect_uri,
            "grantType": "authorization_code",
            "state": state,
            "nonce": nonce,
        }
    )
    login_url = f"{LOGIN_BASE}?{query}"

    cb = _wait_for_callback(redirect_uri, state)
    print(f"Listening on {redirect_uri}")
    print(f"Opening eWeLink login page in browser...\n{login_url}\n")
    webbrowser.open(login_url)

    if not cb["event"].wait(180):
        print("Error: timed out waiting for eWeLink OAuth callback.")
        return 1

    code = cb["result"]["code"]
    cb_region = (cb["result"].get("region") or region or "eu").strip().lower()
    base = _api_base(cb_region)

    body_dict = {
        "code": code,
        "redirectUrl": redirect_uri,
        "grantType": "authorization_code",
    }
    body_str = json.dumps(body_dict, separators=(",", ":"))
    headers = {
        "Authorization": f"Sign {_sign(app_secret, body_str)}",
        "X-CK-Appid": app_id,
        "X-CK-Nonce": _nonce(),
        "Content-Type": "application/json; charset=utf-8",
    }
    r = requests.post(f"{base}/v2/user/oauth/token", headers=headers, data=body_str.encode("utf-8"), timeout=15)
    try:
        resp = r.json()
    except ValueError:
        print(f"Error: HTTP {r.status_code}: {r.text[:200]}")
        return 1

    if r.status_code >= 400 or resp.get("error", 0) != 0:
        print(f"Error: eWeLink token exchange failed: HTTP {r.status_code} {resp}")
        return 1

    data = resp.get("data") or {}
    token_record = {
        "region": cb_region,
        "accessToken": data.get("accessToken", ""),
        "refreshToken": data.get("refreshToken", ""),
        "atExpiredTime": data.get("atExpiredTime"),
        "rtExpiredTime": data.get("rtExpiredTime"),
        "savedAt": int(time.time()),
    }
    if not token_record["accessToken"]:
        print(f"Error: missing accessToken in response: {resp}")
        return 1

    _save_json_0600(TOKEN_PATH, token_record)
    print(f"OK: saved eWeLink OAuth token (0600) to {TOKEN_PATH} (region={cb_region})")
    _list_devices(base, app_id, token_record["accessToken"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
