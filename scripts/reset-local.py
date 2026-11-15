#!/usr/bin/env python3
"""Preview or erase this checkout's public development data, never source files."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent.parent
PROJECT = "webcg-k-public-dev"
GENERATED = (".local/v2", ".local/services", ".local/public-smoke", ".local/seed-smoke",
             "apps/studio/.env.local")


def command(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=30).strip()


def inspect_json(*args):
    return json.loads(command("docker", *args))


def validate_paths(root):
    root = Path(root).resolve()
    for relative in GENERATED:
        target = root / relative
        # Refuse a redirected parent even if the final path itself is not a link.
        if target.is_symlink() or not target.resolve().is_relative_to(root):
            raise RuntimeError(f"외부 경로 또는 심볼릭 링크이므로 초기화하지 않습니다: {relative}")
        if any(parent.is_symlink() for parent in target.parents if parent != root and parent.is_relative_to(root)):
            raise RuntimeError(f"심볼릭 링크 부모 경로: {relative}")
    secret_file = root / ".local/v2/secrets.json"
    if secret_file.exists() and json.loads(secret_file.read_text()).get("marker") != "webcg-v2-local-v1":
        raise RuntimeError("알 수 없는 로컬 설정이므로 초기화하지 않습니다.")


def validate_config(root, project):
    config = (root / "compose.v2-dev.yaml").read_text()
    if f"name: {project}\n" not in config or "  database:" not in config:
        raise RuntimeError("예상한 공개본 Compose 구성이 아닙니다.")
    if project == PROJECT and ("127.0.0.1:56442:5432" not in config or "127.0.0.1:56441:8080" not in config):
        raise RuntimeError("공개본 개발 포트가 변경되어 초기화를 중단합니다.")
    if os.environ.get("DOCKER_HOST") and not os.environ["DOCKER_HOST"].startswith("unix://"):
        raise RuntimeError("원격 Docker에서는 초기화하지 않습니다.")
    context = inspect_json("context", "inspect")[0]
    if not context["Endpoints"]["docker"]["Host"].startswith("unix://"):
        raise RuntimeError("로컬 Docker 소켓만 허용합니다.")


def owned_resources(root, project=PROJECT):
    """Return exact validated IDs. A project label alone is insufficient ownership."""
    root = Path(root).resolve()
    validate_paths(root)
    validate_config(root, project)
    ids = command("docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={project}").split()
    volume = f"{project}_database"
    for ident in ids:
        container = inspect_json("inspect", ident)[0]
        labels = container["Config"].get("Labels") or {}
        if (labels.get("com.docker.compose.project") != project
                or Path(labels.get("com.docker.compose.project.working_dir", "/")).resolve() != root
                or labels.get("com.docker.compose.service") not in ("db", "auth", "gateway")):
            raise RuntimeError("다른 폴더 또는 알 수 없는 Docker 서비스입니다. 삭제하지 않습니다.")
        files = labels.get("com.docker.compose.project.config_files", "").split(",")
        if files != [str(root / "compose.v2-dev.yaml")]:
            raise RuntimeError("다른 Compose 파일에서 만든 컨테이너입니다.")
        for mount in container.get("Mounts", []):
            if mount["Type"] == "volume" and mount["Name"] != volume:
                raise RuntimeError("예상하지 못한 데이터 볼륨이 연결되어 있습니다.")
    volumes = command("docker", "volume", "ls", "-q", "--filter", f"name=^{volume}$").split()
    if volumes:
        info = inspect_json("volume", "inspect", volume)[0]
        labels = info.get("Labels") or {}
        if labels.get("com.docker.compose.project") != project or labels.get("com.docker.compose.volume") != "database":
            raise RuntimeError("데이터 볼륨의 소유를 확인하지 못했습니다.")
        users = command("docker", "ps", "-aq", "--filter", f"volume={volume}").split()
        if not ids or set(users) - set(ids):
            raise RuntimeError("컨테이너 소유를 증명할 수 없는 볼륨입니다. 자동 삭제하지 않습니다.")
    return ids, volumes


def erase(root, project=PROJECT, stop_apps=None):
    root = Path(root).resolve()
    containers, volumes = owned_resources(root, project)
    if stop_apps is not None and not stop_apps():
        raise RuntimeError("현재 폴더의 앱 중지를 확인하지 못해 삭제하지 않습니다.")
    # Recheck after apps stop; never use global prune or docker compose down -v.
    if owned_resources(root, project) != (containers, volumes):
        raise RuntimeError("Docker 상태가 변경되어 삭제하지 않습니다. 다시 확인하세요.")
    if containers:
        command("docker", "stop", *containers)
        command("docker", "rm", *containers)
    for volume in volumes:
        command("docker", "volume", "rm", volume)
    validate_paths(root)
    for relative in GENERATED:
        path = root / relative
        if path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--confirm", help="실제 초기화하려면 WebCg-k를 입력")
    args = parser.parse_args()
    validate_paths(ROOT)
    print(f"초기화 대상 폴더: {ROOT}")
    print(f"삭제: {PROJECT}의 DB/Auth 컨테이너와 {PROJECT}_database 볼륨")
    print("삭제: 모든 로컬 계정·작업공간·큐시트·업로드 자산·비밀값과 아래 생성 파일")
    for path in GENERATED:
        print(f"  {path}")
    print("소스 코드·infra/start-seed·examples·다른 프로젝트 DB는 유지합니다.")
    if args.confirm is None:
        print("미리보기입니다. 실제 삭제: corepack pnpm reset-local --confirm WebCg-k")
        return
    if args.confirm != "WebCg-k":
        raise RuntimeError("확인 문자열이 일치하지 않습니다. 삭제하지 않았습니다.")
    spec = importlib.util.spec_from_file_location("services", ROOT / "scripts/start-services.py")
    manager = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(manager)
    erase(ROOT, stop_apps=lambda: manager.stop_services(stop_docker=False))
    print("초기화 완료. corepack pnpm start-seed로 시작 환경을 다시 설치할 수 있습니다.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(f"초기화 중단: {error}") from None
