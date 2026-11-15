#!/usr/bin/env python3
"""Install a WebCG profile in this project's Codex config (Python 3.10+)."""

import argparse
import copy
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import uuid

try:
    import tomllib
except ModuleNotFoundError:
    try:
        import tomli as tomllib
    except ModuleNotFoundError:
        raise SystemExit("Python 3.11+ or Python 3.10 with tomli is required. Install tomli with: python3 -m pip install tomli") from None

BEGIN = "# BEGIN WebCG MCP (managed by scripts/setup-codex-mcp.py)"
END = "# END WebCG MCP"
ENV_KEYS = {
    "WEBCG_MCP_API_ORIGIN", "WEBCG_MCP_CREDENTIAL_FILE", "WEBCG_MCP_WORKSPACE_IDS",
    "WEBCG_MCP_ALLOW_LOCAL_HTTP", "WEBCG_MCP_DEFAULT_WORKSPACE_ID",
    "WEBCG_MCP_EXPECTED_ACTOR_ID", "WEBCG_MCP_REHEARSAL_PROJECTS",
    "WEBCG_MCP_WORKFLOW_RENDERER_ORIGIN",
    "WEBCG_MCP_TOOLSET",
}
TOOLSETS = ("read", "basic", "full")


def toml_value(value):
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{toml_value(k)} = {toml_value(v)}" for k, v in value.items()) + " }"
    raise ValueError("unsupported existing WebCG configuration value")


def plan_config(original, entry, toolset=None):
    parsed = tomllib.loads(original)
    previous = parsed.get("mcp_servers", {}).get("webcg", {})
    if not isinstance(previous, dict):
        raise ValueError("invalid existing WebCG server")
    if original.count(BEGIN) != original.count(END) or original.count(BEGIN) > 1:
        raise ValueError("invalid WebCG configuration markers")
    if previous and BEGIN not in original:
        raise ValueError("existing unmanaged webcg configuration; preserve it and review manually")
    env = entry.get("env", {})
    if not isinstance(env, dict) or not all(isinstance(value, str) for key, value in env.items() if key in ENV_KEYS):
        raise ValueError("invalid runtime environment")
    env = {**env, "WEBCG_MCP_TOOLSET": toolset or env.get("WEBCG_MCP_TOOLSET", "basic")}
    if env["WEBCG_MCP_TOOLSET"] not in TOOLSETS:
        raise ValueError("invalid WebCG toolset")
    required = ["WEBCG_MCP_API_ORIGIN", "WEBCG_MCP_CREDENTIAL_FILE", "WEBCG_MCP_WORKSPACE_IDS"]
    if not all(isinstance(env.get(key), str) and env[key] for key in required):
        raise ValueError("incomplete WebCG profile")
    if not Path(env["WEBCG_MCP_CREDENTIAL_FILE"]).is_absolute():
        raise ValueError("absolute credential path required")
    if not isinstance(entry.get("command"), str) or not Path(entry["command"]).is_absolute():
        raise ValueError("absolute server command required")
    if not isinstance(entry.get("cwd"), str) or not Path(entry["cwd"]).is_absolute():
        raise ValueError("absolute server cwd required")
    if not isinstance(entry.get("args"), list) or not all(isinstance(v, str) for v in entry["args"]):
        raise ValueError("invalid server arguments")
    for tools in [previous.get("disabled_tools", []), entry.get("disabledTools", []), previous.get("enabled_tools", []), entry.get("enabledTools", [])]:
        if not isinstance(tools, list) or not all(isinstance(v, str) for v in tools):
            raise ValueError("invalid tool restrictions")
    desired = {
        **previous, "command": entry["command"], "args": entry["args"], "cwd": entry["cwd"],
        "enabled": previous.get("enabled", True) and not entry.get("disabled", False),
        "startup_timeout_sec": previous.get("startup_timeout_sec", 30),
        "tool_timeout_sec": previous.get("tool_timeout_sec", 30),
        "disabled_tools": list(dict.fromkeys(previous.get("disabled_tools", []) + entry.get("disabledTools", []))),
        "env": {key: value for key, value in env.items() if key in ENV_KEYS},
    }
    profile_allow = entry.get("enabledTools")
    previous_allow = previous.get("enabled_tools")
    if profile_allow is not None or previous_allow is not None:
        desired["enabled_tools"] = (
            previous_allow if profile_allow is None else
            profile_allow if previous_allow is None else
            [name for name in previous_allow if name in profile_allow]
        )
    block = "\n".join([BEGIN, "[mcp_servers.webcg]", *[f"{toml_value(key)} = {toml_value(value)}" for key, value in desired.items()], END])
    if BEGIN in original:
        start = original.index(BEGIN)
        end = original.index(END, start) + len(END)
        next_text = original[:start] + block + original[end:]
    else:
        next_text = original + ("\n" if original and not original.endswith("\n") else "") + block + "\n"
    expected = copy.deepcopy(parsed)
    expected.setdefault("mcp_servers", {})["webcg"] = desired
    if tomllib.loads(next_text) != expected:
        raise ValueError("configuration preservation check failed")
    return next_text


def read_regular(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "r", encoding="utf-8") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 1024 * 1024:
            raise ValueError("unsafe configuration file")
        return source.read()


def install(path, entry, toolset=None):
    if path.parent.is_symlink():
        raise ValueError("configuration directory symlink refused")
    path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = path.with_name(path.name + ".webcg.lock")
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    temporary = None
    try:
        original = read_regular(path)
        next_text = plan_config(original or "", entry, toolset)
        if next_text == original:
            return False
        if original is not None:
            backup = path.with_name(path.name + f".webcg.{uuid.uuid4()}.bak")
            with open(os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as target:
                target.write(original)
                target.flush()
                os.fsync(target.fileno())
        fd, temporary = tempfile.mkstemp(prefix="config.toml.webcg.", suffix=".tmp", dir=path.parent)
        with os.fdopen(fd, "w", encoding="utf-8") as target:
            os.fchmod(target.fileno(), 0o600)
            target.write(next_text)
            target.flush()
            os.fsync(target.fileno())
        if read_regular(path) != original:
            raise ValueError("configuration changed concurrently")
        os.replace(temporary, path)
        temporary = None
        return True
    finally:
        if temporary is not None:
            os.unlink(temporary)
        os.close(lock_fd)
        os.unlink(lock_path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", help="Existing WebCG profile, e.g. automation or disaster; default: active agy profile")
    parser.add_argument("--toolset", choices=TOOLSETS, help="read: 5 tools; basic: 6 (new default); full: 33. Explicit allow/deny lists are preserved.")
    parser.add_argument("--workspace", type=Path, help="Install config and bundled skills in this workspace; default: WebCG repository")
    args = parser.parse_args()
    if args.profile and not re.fullmatch(r"[a-z][a-z0-9-]{0,39}", args.profile):
        parser.error("invalid profile name")
    root = Path(__file__).resolve().parent.parent
    source = root / ".local/mcp/profiles" / f"{args.profile}.json" if args.profile else root / ".agents/mcp_config.json"
    content = read_regular(source)
    if content is None:
        raise ValueError("WebCG profile missing; configure and log in first")
    entry = json.loads(content)["mcpServers"]["webcg"]
    workspace = (args.workspace or root).resolve()
    if not workspace.is_dir():
        raise ValueError("workspace directory missing")
    # Validate the config and all bundled skills before writing either destination.
    path = workspace / ".codex/config.toml"
    plan_config(read_regular(path) or "", entry, args.toolset)
    skills_command = [entry["command"], "--import", "tsx", str(root / "apps/mcp/src/install-skills-cli.ts"), str(workspace)]
    subprocess.run([*skills_command, "--check"], cwd=root / "apps/mcp", capture_output=True, check=True, timeout=30)
    changed = install(path, entry, args.toolset)
    skills = json.loads(subprocess.run(skills_command, cwd=root / "apps/mcp", capture_output=True, text=True, check=True, timeout=30).stdout)
    print(json.dumps({"configFile": str(path), "profile": args.profile or "active", "changed": changed, "workspaceIds": entry["env"]["WEBCG_MCP_WORKSPACE_IDS"], "toolset": args.toolset or entry.get("env", {}).get("WEBCG_MCP_TOOLSET", "basic"), "skills": skills}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        # Never print configuration contents, credentials, or upstream error bodies.
        raise SystemExit(f"Codex MCP setup failed: {type(error).__name__}") from None
