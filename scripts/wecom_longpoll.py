#!/usr/bin/env python3
"""WeCom smart-robot long-connection listener (GitHub Actions worker).

Connects to WeCom's WebSocket endpoint, receives `aibot_msg_callback`
messages from the allowed user, and stores them in Supabase `wecom_inbox`.
The workspace scheduled action `🔔-위챗-원격제어` answers them and sends the
reply back through `aibot_send_msg`.

No message content is logged. When the run is near its end, it dispatches
the next workflow run so the listener stays alive continuously.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

import websocket

WS_URL = "wss://openws.work.weixin.qq.com"
SUPABASE_URL = (os.environ.get("SUPABASE_URL") or "https://oycuijyfnzsgyoisldki.supabase.co").rstrip("/")
SUPABASE_SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")
BOT_ID = os.environ.get("WECOM_BOT_ID", "")
BOT_SECRET = os.environ.get("WECOM_BOT_SECRET", "")
ALLOWED = {u.strip() for u in (os.environ.get("WECOM_ALLOWED_USERID", "yangsookim") or "").split(",") if u.strip()}
DURATION = int(os.environ.get("WECOM_LISTEN_SECONDS", "20700") or "20700")
GH_TOKEN = os.environ.get("GH_TOKEN", "")
GH_REPO = os.environ.get("GH_REPO", "")
GH_WORKFLOW = "wecom-longpoll.yml"


def req_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def log(**fields) -> None:
    print(json.dumps({"at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), **fields}, ensure_ascii=False), flush=True)


def extract_text(body: dict) -> str:
    msgtype = str(body.get("msgtype") or "")
    if msgtype == "text":
        return str((body.get("text") or {}).get("content") or "")
    if msgtype == "voice":
        voice = body.get("voice") or {}
        return str(voice.get("content") or voice.get("text") or "")
    if msgtype == "mixed":
        items = (body.get("mixed") or {}).get("msg_item") or []
        return "\n".join(str((it.get("text") or {}).get("content") or "") for it in items if it and it.get("msgtype") == "text")
    return ""


def store_inbox(body: dict) -> None:
    msgid = str(body.get("msgid") or "")
    userid = str((body.get("from") or {}).get("userid") or "")
    if not msgid or not userid:
        return
    if ALLOWED and userid not in ALLOWED:
        log(event="ignored_user")
        return
    text = extract_text(body).strip()
    if not text:
        log(event="ignored_type", msgtype=str(body.get("msgtype") or ""))
        return
    chattype = str(body.get("chattype") or "single")
    chatid = str(body.get("chatid") or userid) if chattype == "group" else userid
    row = [{
        "msgid": msgid,
        "userid": userid,
        "chattype": chattype,
        "chatid": chatid,
        "text": text[:4000],
        "response_url": "",
        "received_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
    }]
    req = urllib.request.Request(
        SUPABASE_URL + "/rest/v1/wecom_inbox?on_conflict=msgid",
        data=json.dumps(row, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={
            "apikey": SUPABASE_SERVICE_KEY,
            "Authorization": "Bearer " + SUPABASE_SERVICE_KEY,
            "Content-Type": "application/json",
            "Prefer": "resolution=ignore-duplicates,return=minimal",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read()
        log(event="stored", msgid=msgid, chars=len(text))
    except urllib.error.HTTPError as e:
        log(event="store_failed", http=e.code)
    except Exception as e:  # noqa: BLE001
        log(event="store_failed", error=type(e).__name__)


def dispatch_next() -> None:
    if not GH_TOKEN or not GH_REPO:
        log(event="dispatch_skipped")
        return
    url = f"https://api.github.com/repos/{GH_REPO}/actions/workflows/{GH_WORKFLOW}/dispatches"
    req = urllib.request.Request(
        url,
        data=json.dumps({"ref": "main"}).encode(),
        method="POST",
        headers={
            "Authorization": "Bearer " + GH_TOKEN,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read()
        log(event="next_dispatched", status=r.status)
    except urllib.error.HTTPError as e:
        log(event="dispatch_failed", http=e.code)
    except Exception as e:  # noqa: BLE001
        log(event="dispatch_failed", error=type(e).__name__)


def connect():
    ws = websocket.create_connection(WS_URL, timeout=15)
    rid = req_id("aibot_subscribe")
    ws.send(json.dumps({
        "cmd": "aibot_subscribe",
        "headers": {"req_id": rid},
        "body": {"bot_id": BOT_ID, "secret": BOT_SECRET},
    }, ensure_ascii=False))
    ws.settimeout(15)
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        raw = ws.recv()
        if not raw:
            raise RuntimeError("closed before subscribe ack")
        frame = json.loads(raw)
        if frame.get("headers", {}).get("req_id") == rid:
            if frame.get("errcode") != 0:
                raise RuntimeError(f"subscribe errcode={frame.get('errcode')}")
            return ws
    raise RuntimeError("subscribe timeout")


def main() -> int:
    if not (BOT_ID and BOT_SECRET and SUPABASE_SERVICE_KEY):
        log(event="missing_env")
        return 2
    started = time.monotonic()
    deadline = started + DURATION
    dispatched = False
    ws = None
    last_connect = 0.0
    while time.monotonic() < deadline:
        if not dispatched and time.monotonic() >= deadline - 60:
            dispatch_next()
            dispatched = True
        if ws is None:
            if time.monotonic() - last_connect < 3:
                time.sleep(1)
                continue
            try:
                ws = connect()
                last_connect = time.monotonic()
                log(event="connected")
            except Exception as e:  # noqa: BLE001
                log(event="connect_failed", error=type(e).__name__)
                try:
                    if ws:
                        ws.close()
                except Exception:
                    pass
                ws = None
                time.sleep(2)
                continue
        try:
            ws.settimeout(1.0)
            raw = ws.recv()
        except websocket.WebSocketTimeoutException:
            raw = None
        except Exception as e:  # noqa: BLE001
            log(event="recv_failed", error=type(e).__name__)
            try:
                ws.close()
            except Exception:
                pass
            ws = None
            continue
        if raw is None:
            # 25s heartbeat keeps the connection alive.
            now = time.monotonic()
            if now - getattr(main, "_last_ping", 0.0) >= 25:
                try:
                    ws.send(json.dumps({"cmd": "ping", "headers": {"req_id": req_id("ping")}}))
                    main._last_ping = now
                except Exception:
                    try:
                        ws.close()
                    except Exception:
                        pass
                    ws = None
            continue
        if raw == "":
            log(event="closed")
            try:
                ws.close()
            except Exception:
                pass
            ws = None
            continue
        try:
            frame = json.loads(raw)
        except Exception:
            continue
        cmd = frame.get("cmd")
        if cmd == "aibot_msg_callback":
            try:
                store_inbox(frame.get("body") or {})
            except Exception as e:  # noqa: BLE001
                log(event="store_exception", error=type(e).__name__)
    if not dispatched:
        dispatch_next()
    if ws:
        try:
            ws.close()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
