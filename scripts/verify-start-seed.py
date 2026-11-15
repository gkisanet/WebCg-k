#!/usr/bin/env python3
"""Restore and verify the starter in a new disposable DB/Auth environment."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import uuid

ROOT = Path(__file__).resolve().parent.parent


def main():
    run_id = uuid.uuid4().hex[:12]
    project = f"webcg-k-public-seed-check-{run_id}"
    local = ROOT / ".local/seed-verification" / run_id
    local.mkdir(parents=True, mode=0o700)
    values = {"marker": "webcg-v2-local-v1", **{
        key: secrets.token_hex(32) for key in ["postgres", "authDb", "apiDb", "jwt"]}}
    private = local / "secrets.json"
    private.write_text(json.dumps(values))
    private.chmod(0o600)
    env_file = local / "compose.env"
    env_file.write_text("".join(f"{key}={values[value]}\n" for key, value in [
        ("V2_POSTGRES_PASSWORD", "postgres"), ("V2_AUTH_DB_PASSWORD", "authDb"),
        ("V2_API_DB_PASSWORD", "apiDb"), ("V2_JWT_SECRET", "jwt")]))
    env_file.chmod(0o600)
    config = (ROOT / "compose.v2-dev.yaml").read_text()
    config = (config.replace("name: webcg-k-public-dev", f"name: {project}")
              .replace("56442", "56452").replace("56441", "56451")
              .replace("./infra/", str(ROOT / "infra") + "/"))
    compose_file = local / "compose.yaml"
    compose_file.write_text(config)
    compose = ["docker", "compose", "-p", project, "--env-file", str(env_file), "-f", str(compose_file)]
    try:
        subprocess.run([*compose, "up", "-d", "--wait"], cwd=ROOT, check=True)
        subprocess.run(["corepack", "pnpm", "--filter", "@webcg/api", "exec", "node", "--import", "tsx",
                        "../../tests/v2/start-seed.check.ts"], cwd=ROOT, check=True,
                       env={**os.environ, "WEBCG_SEED_VERIFICATION_LOCAL": str(local)})
        report = json.loads((local / "verification.json").read_text())
        (local.parent / "latest.json").write_text(json.dumps(report, indent=2) + "\n")
    finally:
        # This random project was created only by this invocation, never the development stack.
        subprocess.run([*compose, "down", "--volumes"], cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
