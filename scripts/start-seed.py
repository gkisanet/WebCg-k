#!/usr/bin/env python3
"""Install the unified KBS/HTML starter into this public local environment."""
import argparse
import importlib.util
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent.parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="파일·해시 검사만 수행")
    parser.add_argument("--no-start", action="store_true", help="DB/Auth·시드만 준비")
    args = parser.parse_args()

    def run(*command):
        subprocess.run(command, cwd=ROOT, check=True)

    cli = ("corepack", "pnpm", "--filter", "@webcg/api", "exec", "node", "--import", "tsx", "src/start-seed.ts")
    run(*cli, "check")
    if args.check:
        return
    # Never attach this checkout to another checkout's Docker environment.
    spec = importlib.util.spec_from_file_location("services", ROOT / "scripts/start-services.py")
    manager = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(manager)
    if not manager.compose_scope_matches():
        raise RuntimeError("Docker 프로젝트의 현재 폴더 소유를 확인하지 못했습니다.")
    run("corepack", "pnpm", "run", "dev:v2:local:prepare")
    run("corepack", "pnpm", "run", "dev:v2:local:up")
    run(*cli, "apply")
    run("corepack", "pnpm", "run", "dev:v2:local:prepare")
    if not args.no_start:
        run("python3", "scripts/start-services.py", "--start")
    print("시드 준비 완료: http://127.0.0.1:5278/login/")
    print("시연 계정·비밀번호: .local/v2/login.txt (이 컴퓨터에만 보관)")


if __name__ == "__main__":
    main()
