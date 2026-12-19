#!/usr/bin/env python3
"""Opt-in macOS installer smoke test. Downloads real CLIs to disposable homes.
Usage: python3 scripts/check-mac-first-use.py /path/to/u-king-mini codex hermes
No login or live model calls. Claude's test response comes from a loopback fixture.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOOLS = {"claude-code": "claude", "codex": "codex", "pi": "pi",
         "hermes": "hermes", "antigravity-cli": "agy"}
CONFIGS = {
    ".claude/settings.json": '{"env":{"ANTHROPIC_AUTH_TOKEN":"demo-local"}}',
    ".codex/config.toml": 'model="demo"\n',
    ".codex/auth.json": '{"tokens":{"access_token":"demo"}}',
    ".hermes/.env": "DEMO=true\n",
    ".hermes/config.yaml": "model:\n  default: demo\n",
    ".pi/agent/settings.json": '{"defaultProvider":"demo"}',
    ".uking/active-drivers.json": '{"pi":"official","claude":"official"}',
}


def run(home, args, timeout, port=None):
    # Real home and its login files are not available to the CLI. All writes
    # including npm/pip caches are confined to the temporary home.
    quote = lambda p: json.dumps(str(p), ensure_ascii=False)
    policy = f"""(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath {quote(home)}) (literal "/dev/null") (literal "/dev/tty"))
(deny file-read* (subpath {quote(Path.home().resolve())}))
(deny mach-lookup (global-name "com.apple.securityd"))
"""
    env = dict(HOME=str(home), USERPROFILE=str(home), UKING_TEST_HOME=str(home),
               PATH=f"{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
               USER="demo", LOGNAME="demo", LANG="en_US.UTF-8", SHELL="/bin/sh",
               TMPDIR=str(home / "tmp"), DISABLE_TELEMETRY="1", DISABLE_AUTOUPDATER="1",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", npm_config_cache=str(home / "cache"),
               npm_config_prefix=str(home / ".local"), npm_config_fetch_retries="1",
               npm_config_fetch_timeout="40000")
    if port:
        policy += f'(deny network*)\n(allow network-outbound (remote ip "localhost:{port}"))\n'
        env.update(ANTHROPIC_BASE_URL=f"http://127.0.0.1:{port}", ANTHROPIC_AUTH_TOKEN="demo-local",
                   API_TIMEOUT_MS="12000")
    proc = subprocess.Popen(["/usr/bin/sandbox-exec", "-p", policy, *args], env=env,
                            cwd=home / "示例目录", start_new_session=True, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out, err = proc.communicate(timeout=timeout)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait()
        raise RuntimeError("timeout or interrupted") from None
    if proc.returncode:
        reason = err.decode("utf-8", "replace").replace(str(home), "<temp>")[-600:]
        raise RuntimeError(f"command failed (exit {proc.returncode}): {reason}")
    return out.decode("utf-8", "replace")


class ReplyFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path.split("?")[0] != "/v1/messages":
            self.send_error(404)
            return
        if (self.headers.get("Authorization") != "Bearer demo-local"
                and self.headers.get("x-api-key") != "demo-local"):
            self.send_error(401)
            return
        self.server.requests += 1
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def event(name, **details):
            body = json.dumps({"type": name, **details})
            self.wfile.write(f"event: {name}\ndata: {body}\n\n".encode())

        event("message_start", message={"id": "msg_demo", "role": "assistant", "type": "message",
              "content": [], "stop_reason": None, "stop_sequence": None, "model": data["model"],
              "usage": {"input_tokens": 6, "output_tokens": 1}})
        event("content_block_start", index=0, content_block={"type": "text", "text": ""})
        event("content_block_delta", index=0, delta={"type": "text_delta", "text": "demo-response"})
        event("content_block_stop", index=0)
        event("message_delta", delta={"stop_reason": "end_turn", "stop_sequence": None},
              usage={"output_tokens": 5})
        event("message_stop")


def check_reply(home, exe):
    with ThreadingHTTPServer(("127.0.0.1", 0), ReplyFixture) as server:
        server.requests = 0
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            out = run(home, [exe, "--output-format", "stream-json", "--include-partial-messages",
                             "--verbose", "--permission-mode", "plan", "--tools", "", "-p", "demo"],
                      45, port=server.server_port)
        finally:
            server.shutdown()
        events = [json.loads(line) for line in out.splitlines() if line.startswith("{")]
        results = [e for e in events if e.get("type") == "result"]
        if (server.requests != 1 or len(results) != 1 or results[0].get("is_error")
                or results[0].get("result") != "demo-response"):
            raise RuntimeError("expected one successful loopback reply")
        project = home / "示例目录"
        if list(project.iterdir()) != [project / "demo.md"] or (project / "demo.md").read_bytes() != b"demo":
            raise RuntimeError("sample project changed")


def check(exe, tool, empty):
    with tempfile.TemporaryDirectory(prefix="uking-demo-") as temp:
        home = Path(temp).resolve()
        if Path.home().resolve() in home.parents:
            raise RuntimeError("requires a temporary directory outside the real home")
        (home / "tmp").mkdir()
        (home / "示例目录").mkdir()
        (home / "示例目录/demo.md").write_bytes(b"demo")
        binary = shutil.copy2(exe, home / "U-King")
        if not empty:
            for name, contents in CONFIGS.items():
                path = home / name
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_bytes(contents.encode())
        result = json.loads(run(home, [binary, "--install-gate-test", tool], 1050 if tool == "antigravity-cli" else 600))
        case, = result["cases"]
        for name, contents in CONFIGS.items():
            path = home / name
            if (path.exists() if empty else not path.is_file() or path.read_bytes() != contents.encode()):
                raise RuntimeError(f"unexpected configuration change in {name}")
        if list((home / "tmp").glob("uking-agy.*")):
            raise RuntimeError("leftover installer script")
        if not (result["ok"] and case["install_ok"] and case["tool"] == tool):
            reason = str(case.get("error") or case.get("verdict")).replace(str(home), "<temp>")
            raise RuntimeError(f"installer did not verify {tool}: {reason[-400:]}")
        candidates = [home / folder / TOOLS[tool] for folder in
                      [".local/bin", ".uking/runtime/python/bin", ".uking/runtime/node/bin"]]
        cli = next((p for p in candidates if p.is_file() and home in p.resolve().parents), None)
        if not cli:
            raise RuntimeError("missing a CLI installed inside the temporary home")
        version = run(home, [cli, "--version"], 30).strip().splitlines()[0]
        if tool == "claude-code":
            check_reply(home, cli)
        return {"tool": tool, "version": version, "existingConfig": not empty,
                "loopbackReply": tool == "claude-code"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("tools", nargs="+", choices=TOOLS)
    parser.add_argument("--empty", action="store_true", help="check a home without any existing accounts")
    opts = parser.parse_args()
    if sys.platform != "darwin" or not Path("/usr/bin/sandbox-exec").is_file():
        parser.error("macOS sandbox-exec required")
    for name in opts.tools:
        print(json.dumps(check(opts.exe.resolve(), name, opts.empty), ensure_ascii=False), flush=True)
