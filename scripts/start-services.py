#!/usr/bin/env python3
"""
WebCG-K Service Manager & Environment Inspector (start-services.py)
------------------------------------------------------------------
WebCG-K v2의 서비스 라이프사이클 관리, 로컬 개발 환경(설치 구성) 검토,
그리고 데이터베이스 마이그레이션 현황을 정밀하게 진단하고 관리하는 CLI 도구입니다.

공개본의 현재 폴더와 개발 포트를 기준으로 동작합니다. 로그와 계정 파일은 .local/에 보관합니다.
"""

import os
import sys
import json
import time
import argparse
import subprocess
import socket
import hashlib
import glob
import re
import shutil
import urllib.request
import urllib.error
from datetime import datetime, timezone
from urllib.parse import urlsplit

# ANSI Color Codes
BOLD = "\033[1m"
GREEN = "\033[32m"
YELLOW = "\033[33m"
CYAN = "\033[36m"
RED = "\033[31m"
MAGENTA = "\033[35m"
BLUE = "\033[34m"
RESET = "\033[0m"
DIM = "\033[2m"

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))

# 서비스 정의 목록
APP_SERVICES = [
    {
        "id": "db",
        "name": "PostgreSQL DB",
        "role": "로컬 개발 데이터베이스 (Docker)",
        "host": "127.0.0.1",
        "port": 56442,
        "url": None,
        "required": True,
        "cmd": "corepack pnpm run dev:v2:local:prepare && corepack pnpm run dev:v2:local:up && corepack pnpm run dev:v2:local:provision",
        "log": None,
    },
    {
        "id": "auth",
        "name": "Auth Gateway",
        "role": "Gotrue / Nginx 인증 (Docker)",
        "host": "127.0.0.1",
        "port": 56441,
        "url": "http://127.0.0.1:56441/auth/v1/health",
        "required": True,
        "cmd": "corepack pnpm run dev:v2:local:prepare && corepack pnpm run dev:v2:local:up && corepack pnpm run dev:v2:local:provision",
        "log": None,
    },
    {
        "id": "api",
        "name": "Authoring API",
        "role": "Fastify 백엔드 API 서버",
        "host": "127.0.0.1",
        "port": 4280,
        "url": "http://127.0.0.1:4280/api/v2/session",
        "expected_http": 401,
        "required": True,
        "cmd": "corepack pnpm run dev:v2:local:api",
        "log": os.path.join(REPO_ROOT, ".local", "services", "api.log"),
    },
    {
        "id": "studio",
        "name": "WebCG Studio",
        "role": "Vite 프론트엔드 제작 UI",
        "host": "127.0.0.1",
        "port": 5278,
        "url": "http://127.0.0.1:5278/",
        "required": True,
        "cmd": "corepack pnpm run dev:v2:local:studio",
        "log": os.path.join(REPO_ROOT, ".local", "services", "studio.log"),
    },
    {
        "id": "renderer",
        "name": "Standalone Renderer",
        "role": "독립 씬 렌더러 (출력 화면)",
        "host": "127.0.0.1",
        "port": 5277,
        "url": "http://127.0.0.1:5277/",
        "required": True,
        "cmd": "WEBCG_V2_API_PROXY=http://127.0.0.1:4280 corepack pnpm run dev:v2:renderer",
        "log": os.path.join(REPO_ROOT, ".local", "services", "renderer.log"),
    },
    {
        "id": "reference",
        "name": "Reference Studio",
        "role": "목업 레퍼런스 모드",
        "host": "127.0.0.1",
        "port": 5280,
        "url": "http://127.0.0.1:5280/",
        "required": False,
        "cmd": "corepack pnpm run dev:v2:reference",
        "log": os.path.join(REPO_ROOT, ".local", "services", "reference.log"),
    }
]


def get_repo_root():
    """저장소의 루트 절대 경로를 반환합니다."""
    return os.path.dirname(os.path.dirname(os.path.realpath(__file__)))


# ==============================================================================
# 1. 포트 및 프로세스 점검 유틸리티
# ==============================================================================

def get_port_pid(port):
    """지정된 TCP 포트를 수신(Listen) 중인 프로세스의 PID를 찾습니다."""
    try:
        out = subprocess.check_output(
            ["ss", "-ltnp"], text=True, stderr=subprocess.DEVNULL
        )
        for line in out.splitlines():
            if f":{port} " in line or f":{port}\t" in line:
                m = re.search(r'pid=(\d+)', line)
                if m:
                    return int(m.group(1))
    except Exception:
        pass
    return None


def check_service_status(svc):
    """단일 서비스의 포트 청취 여부, PID, HTTP 헬스체크 응답을 검사합니다."""
    port = svc["port"]
    host = svc["host"]
    url = svc.get("url")
    is_open = False

    try:
        with socket.create_connection((host, port), timeout=0.3):
            is_open = True
    except (socket.timeout, ConnectionRefusedError, OSError):
        is_open = False

    pid = get_port_pid(port) if is_open else None
    http_code = None

    if is_open and url:
        try:
            req = urllib.request.Request(url, method="GET")
            with urllib.request.urlopen(req, timeout=2.0) as resp:
                http_code = resp.status
        except urllib.error.HTTPError as e:
            http_code = e.code
        except Exception:
            http_code = None

    return {
        **svc,
        "is_running": is_open,
        "pid": pid,
        "http_code": http_code,
        "is_healthy": is_open and (not url or http_code == svc.get("expected_http", 200)),
    }


def get_all_services_status():
    """모든 등록된 서비스의 현재 구동 상태를 수집합니다."""
    return [check_service_status(s) for s in APP_SERVICES]


def wait_for_port(host, port, timeout=30.0):
    """Wait for the expected HTTP response, not just a listening socket."""
    svc = next(item for item in APP_SERVICES if item["port"] == port)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if service_ready(check_service_status(svc)):
            return True
        time.sleep(0.3)
    return False


def service_ready(svc):
    return bool(svc.get("is_running") and svc.get("is_healthy", True))


def required_services_ready(statuses, include_all=False):
    return all(service_ready(svc) for svc in statuses if include_all or svc.get("required"))


def migration_ready(report):
    return bool(report.get("db_connected") and not report.get("error_msg")
                and not report.get("pending_count") and not report.get("mismatch_count"))


def validate_local_database(value):
    url = urlsplit(value)
    if (url.scheme != "postgresql" or url.hostname != "127.0.0.1" or url.port != 56442
            or url.path != "/webcg_v2_dev" or url.username != "v2_api" or url.query or url.fragment):
        raise ValueError("이 도구는 127.0.0.1:56442의 공개본 개발 DB만 변경할 수 있습니다.")


def compose_scope_matches():
    """Do not adopt or stop a Compose project launched from another checkout."""
    try:
        with open(os.path.join(get_repo_root(), "compose.v2-dev.yaml"), encoding="utf-8") as config:
            project = re.search(r"^name:\s*([a-z0-9_-]+)\s*$", config.read(), re.M).group(1)
        ids = subprocess.check_output(
            ["docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={project}"],
            text=True, stderr=subprocess.DEVNULL, timeout=10).split()
        for container in ids:
            owner = subprocess.check_output(
                ["docker", "inspect", "--format", '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}', container],
                text=True, stderr=subprocess.DEVNULL, timeout=10).strip()
            if not owner or os.path.realpath(owner) != get_repo_root():
                print("다른 폴더가 실행한 Docker 프로젝트입니다. 해당 폴더에서 서비스를 정리한 후 다시 실행하세요.")
                return False
        return True
    except (OSError, subprocess.SubprocessError, AttributeError):
        print("이 폴더의 Docker 프로젝트 소유 정보를 확인하지 못했습니다.")
        return False


def node_matches_engine(version, engine):
    """Accept stable Node releases within the repository's explicit engine range."""
    current = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", version)
    required = re.fullmatch(r">=(\d+)\.(\d+)\.(\d+) <(\d+)", engine)
    if not current or not required:
        return False
    actual = tuple(map(int, current.groups()))
    minimum = tuple(map(int, required.groups()[:3]))
    return actual >= minimum and actual[0] < int(required[4])


def dependencies_match_lock(repo_root):
    """A pull must not silently reuse dependencies installed from an older lock."""
    try:
        with open(os.path.join(repo_root, "pnpm-lock.yaml"), encoding="utf-8") as source:
            expected = source.read()
        with open(os.path.join(repo_root, "node_modules", ".pnpm", "lock.yaml"), encoding="utf-8") as installed:
            actual = installed.read()
        return bool(expected.strip()) and expected == actual
    except (OSError, UnicodeError):
        return False


def running_runtime_issues(statuses):
    """Check the executable already serving a port, independently of shell Node."""
    current = shutil.which("node")
    issues = []
    for entry in statuses:
        if entry["id"] not in ("api", "studio", "renderer", "reference") or not entry["is_running"]:
            continue
        pid = entry.get("pid")
        if not pid or not current:
            issues.append(f"{entry['name']}: 실행 중인 Node 경로를 확인할 수 없습니다.")
            continue
        try:
            cwd = os.path.realpath(os.readlink(f"/proc/{pid}/cwd"))
            if os.path.commonpath([get_repo_root(), cwd]) != get_repo_root():
                issues.append(f"{entry['name']}: 다른 저장소의 프로세스가 포트를 사용 중입니다.")
            elif not os.path.samefile(f"/proc/{pid}/exe", current):
                issues.append(f"{entry['name']}: 현재 터미널과 다른 Node로 실행 중입니다. 작업을 마친 뒤 --restart를 실행하세요.")
        except OSError:
            issues.append(f"{entry['name']}: 실행 중인 Node 경로를 확인할 수 없습니다.")
    return issues


def print_startup_issues(report):
    print(f"{RED}기동 전 점검이 실패했습니다. 실행 환경을 보완한 뒤 다시 시작하세요.{RESET}")
    for issue in report.get("issues", []):
        print(f"  • {issue}")


def inspect_environment():
    """
    WebCG-K 실행을 위한 설치 구성 및 환경 파일의 무결성을 점검합니다.
    1단계: Node / pnpm / Docker 런타임 검사
    2단계: .local/v2/ 격리 설정 파일 점검
    3단계: 프로젝트 패키지 의존성(node_modules) 점검
    4단계: 로컬 테스트 계정 정보 파싱
    """
    repo_root = get_repo_root()
    report = {
        "tools": {},
        "configs": {},
        "dependencies": {},
        "accounts": {},
        "is_ready": True,
        "runtime_ready": False,
        "dependencies_ready": False,
        "issues": []
    }

    try:
        with open(os.path.join(repo_root, "package.json"), encoding="utf-8") as manifest:
            engines = json.load(manifest)["engines"]
        node_engine = engines["node"]
        pnpm_engine = engines["pnpm"]
    except (OSError, ValueError, KeyError, TypeError):
        report["is_ready"] = False
        report["issues"].append("package.json의 Node/pnpm 버전 기준을 확인할 수 없습니다.")
        return report

    # 1. 런타임 도구 점검
    # 1-1 Node.js
    try:
        node_ver = subprocess.check_output(["node", "-v"], text=True, stderr=subprocess.DEVNULL).strip()
        supported = node_matches_engine(node_ver, node_engine)
        report["tools"]["node"] = {"available": True, "version": node_ver, "supported": supported}
        if not supported:
            report["is_ready"] = False
            report["issues"].append(f"Node.js {node_engine}가 필요합니다 (현재 {node_ver}).")
    except Exception:
        report["tools"]["node"] = {"available": False, "version": None}
        report["is_ready"] = False
        report["issues"].append("Node.js가 설치되어 있지 않거나 PATH에 없습니다.")

    # 1-2 pnpm
    try:
        pnpm_env = {**os.environ, "COREPACK_ENABLE_NETWORK": "0", "COREPACK_ENABLE_DOWNLOAD_PROMPT": "0"}
        pnpm_ver = subprocess.check_output(["corepack", "pnpm", "--version"], cwd=repo_root, env=pnpm_env, timeout=15, text=True, stderr=subprocess.DEVNULL).strip()
        supported = pnpm_ver == pnpm_engine
        report["tools"]["pnpm"] = {"available": True, "version": pnpm_ver, "supported": supported}
        if not supported:
            report["is_ready"] = False
            report["issues"].append(f"pnpm {pnpm_engine}가 필요합니다 (현재 {pnpm_ver}).")
    except Exception:
        report["tools"]["pnpm"] = {"available": False, "version": None}
        report["is_ready"] = False
        report["issues"].append("프로젝트 pnpm을 확인할 수 없습니다. 지원 Node로 전환한 뒤 corepack pnpm install --frozen-lockfile을 실행하세요.")

    report["runtime_ready"] = all(
        report["tools"].get(name, {}).get("supported", False) for name in ("node", "pnpm")
    )

    # 1-3 Docker & Docker Compose
    try:
        docker_ver = subprocess.check_output(["docker", "-v"], text=True, stderr=subprocess.DEVNULL).strip()
        # 데몬 실행 상태 검사
        res = subprocess.run(["docker", "info"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        daemon_ok = (res.returncode == 0)
        report["tools"]["docker"] = {
            "available": True,
            "version": docker_ver,
            "daemon_running": daemon_ok
        }
        if not daemon_ok:
            report["is_ready"] = False
            report["issues"].append("Docker 데몬이 실행 중이지 않습니다 (systemctl start docker 필요).")
    except Exception:
        report["tools"]["docker"] = {"available": False, "version": None, "daemon_running": False}
        report["is_ready"] = False
        report["issues"].append("Docker가 설치되어 있지 않습니다.")

    # 2. 격리 설정 파일 점검 (.local/v2/)
    local_dir = os.path.join(repo_root, ".local", "v2")
    config_files = {
        "secrets": os.path.join(local_dir, "secrets.json"),
        "compose_env": os.path.join(local_dir, "compose.env"),
        "server_env": os.path.join(local_dir, "server.env"),
        "login_info": os.path.join(local_dir, "login.txt"),
        "studio_env": os.path.join(repo_root, "apps", "studio", ".env.local"),
        "font_catalog": os.path.join(local_dir, "registered-fonts.json"),
    }

    for key, fpath in config_files.items():
        exists = os.path.exists(fpath)
        size = os.path.getsize(fpath) if exists else 0
        report["configs"][key] = {
            "path": os.path.relpath(fpath, repo_root),
            "exists": exists,
            "size": size
        }
        if not exists:
            if key in ("secrets", "compose_env", "server_env", "studio_env"):
                report["is_ready"] = False
                report["issues"].append(f"필수 설정 파일 누락: {os.path.relpath(fpath, repo_root)} (corepack pnpm run dev:v2:local:prepare 필요)")

    # 3. 로컬 계정 정보 파싱 (login.txt)
    login_path = config_files["login_info"]
    if os.path.exists(login_path):
        try:
            with open(login_path, "r", encoding="utf-8") as f:
                content = f.read()
                ed_match = re.search(r"편집 계정:\s*(\S+)\s*\n비밀번호:\s*(\S+)", content)
                vw_match = re.search(r"읽기 전용 계정:\s*(\S+)\s*\n비밀번호:\s*(\S+)", content)
                if ed_match:
                    report["accounts"]["editor"] = {"email": ed_match.group(1), "login_file": ".local/v2/login.txt"}
                if vw_match:
                    report["accounts"]["viewer"] = {"email": vw_match.group(1), "login_file": ".local/v2/login.txt"}
        except Exception:
            pass

    # 4. 의존성 점검
    node_modules_paths = [
        ("루트", os.path.join(repo_root, "node_modules")),
        ("Authoring API", os.path.join(repo_root, "apps", "api", "node_modules")),
        ("WebCG Studio", os.path.join(repo_root, "apps", "studio", "node_modules")),
        ("Renderer", os.path.join(repo_root, "apps", "renderer", "node_modules")),
    ]
    for label, nm_path in node_modules_paths:
        exists = os.path.exists(nm_path) and os.path.isdir(nm_path)
        report["dependencies"][label] = exists
        if not exists:
            report["is_ready"] = False
            report["issues"].append(f"{label} 의존성 디렉토리(node_modules)가 누락되었습니다 (corepack pnpm install --frozen-lockfile 필요).")

    report["dependencies"]["잠금 파일 동기화"] = dependencies_match_lock(repo_root)
    report["dependencies_ready"] = all(report["dependencies"].values())
    if not report["dependencies"]["잠금 파일 동기화"]:
        report["is_ready"] = False
        report["issues"].append("설치된 의존성이 현재 pnpm-lock.yaml과 다릅니다. corepack pnpm install --frozen-lockfile을 실행하세요.")

    return report


def format_environment_report(report):
    """설치 구성 검토 결과를 시각적으로 정돈된 문자열로 포맷팅합니다."""
    lines = []
    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")
    lines.append(f"{BOLD}{GREEN} 🛠️  WebCG-K 로컬 설치 구성 및 환경 진단 보고서 {RESET}")
    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")

    # 1. 런타임 도구
    lines.append(f"{BOLD}[1. 런타임 도구 및 엔진 현황]{RESET}")
    t = report["tools"]
    # Node
    if t.get("node", {}).get("available") and t["node"].get("supported", True):
        lines.append(f"  • Node.js:        {GREEN}✔ {t['node']['version']}{RESET}")
    elif t.get("node", {}).get("available"):
        lines.append(f"  • Node.js:        {RED}✘ {t['node']['version']} (프로젝트 버전 범위 밖){RESET}")
    else:
        lines.append(f"  • Node.js:        {RED}✘ 미설치 또는 인식 불가{RESET}")
    # pnpm
    if t.get("pnpm", {}).get("available") and t["pnpm"].get("supported", True):
        lines.append(f"  • pnpm:           {GREEN}✔ v{t['pnpm']['version']}{RESET}")
    elif t.get("pnpm", {}).get("available"):
        lines.append(f"  • pnpm:           {RED}✘ v{t['pnpm']['version']} (프로젝트 버전 불일치){RESET}")
    else:
        lines.append(f"  • pnpm:           {RED}✘ 미설치 또는 인식 불가{RESET}")
    # Docker
    doc = t.get("docker", {})
    if doc.get("available"):
        daemon_badge = f"{GREEN}(데몬 정상 구동){RESET}" if doc.get("daemon_running") else f"{RED}(데몬 중지됨){RESET}"
        lines.append(f"  • Docker:         {GREEN}✔ {doc['version']}{RESET} {daemon_badge}")
    else:
        lines.append(f"  • Docker:         {RED}✘ Docker 미설치{RESET}")
    lines.append("")

    # 2. 로컬 격리 설정 파일
    lines.append(f"{BOLD}[2. 로컬 격리 설정 파일 (.local/v2/)]{RESET}")
    cfgs = report["configs"]
    cfg_labels = [
        ("secrets", "시크릿 키 (secrets.json)"),
        ("compose_env", "Docker 환경변수 (compose.env)"),
        ("server_env", "API 서버 환경변수 (server.env)"),
        ("studio_env", "Studio 브라우저 환경변수 (.env.local)"),
        ("font_catalog", "로컬 번들 폰트 카탈로그 (fonts.json)"),
        ("login_info", "로컬 인증 계정 발급 파일 (login.txt)"),
    ]
    for key, desc in cfg_labels:
        c = cfgs.get(key, {})
        if c.get("exists"):
            size_kb = round(c.get("size", 0) / 1024, 1)
            lines.append(f"  • {desc.ljust(35)}: {GREEN}✔ 존재{RESET} {DIM}({c['path']}, {size_kb}KB){RESET}")
        else:
            lines.append(f"  • {desc.ljust(35)}: {RED}✘ 누락{RESET} {DIM}({c.get('path')}){RESET}")
    lines.append("")

    # 3. 프로젝트 의존성
    lines.append(f"{BOLD}[3. 모노레포 의존성 (node_modules)]{RESET}")
    for label, ok in report["dependencies"].items():
        badge = f"{GREEN}✔ 정상{RESET}" if ok else f"{RED}✘ 누락{RESET}"
        lines.append(f"  • {label.ljust(22)}: {badge}")
    lines.append("")

    # 4. 로컬 테스트 계정 정보
    accs = report["accounts"]
    if accs:
        lines.append(f"{BOLD}[4. 로컬 개발 로그인 계정 정보]{RESET} {DIM}(.local/v2/login.txt){RESET}")
        if "editor" in accs:
            lines.append(f"  • {BOLD}편집자 계정(Editor):{RESET}  아이디: {CYAN}{accs['editor']['email']}{RESET}  | 비밀번호: {YELLOW}.local/v2/login.txt에서 확인{RESET}")
        if "viewer" in accs:
            lines.append(f"  • {BOLD}뷰어 계정(Viewer):{RESET}    아이디: {CYAN}{accs['viewer']['email']}{RESET}  | 비밀번호: {YELLOW}.local/v2/login.txt에서 확인{RESET}")
        lines.append(f"  • 로그인 주소:          {CYAN}http://127.0.0.1:5278/login/{RESET}")
        lines.append("")

    # 종합 진단
    lines.append(f"{BOLD}{CYAN}----------------------------------------------------------------------{RESET}")
    if report["is_ready"]:
        lines.append(f"{BOLD}💡 종합 진단:{RESET} {BOLD}{GREEN}✅ 로컬 개발 환경 및 설치 구성이 완벽하게 준비되었습니다!{RESET}")
    else:
        lines.append(f"{BOLD}💡 종합 진단:{RESET} {BOLD}{RED}⚠️ 환경 구성에 누락되거나 조치가 필요한 항목이 있습니다:{RESET}")
        for issue in report["issues"]:
            lines.append(f"  {RED}▸ {issue}{RESET}")
        lines.append(f"\n{YELLOW}🔧 권장 해결 명령어:{RESET}")
        lines.append(f"  • 설정 파일 자동 생성: {BOLD}corepack pnpm run dev:v2:local:prepare{RESET}")
        lines.append(f"  • 의존성 패키지 설치: {BOLD}pnpm install{RESET}")

    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")
    return "\n".join(lines)


# ==============================================================================
# 3. 데이터베이스 마이그레이션 현황 검토
# ==============================================================================

def inspect_migrations():
    """
    WebCG-K v2의 데이터베이스 마이그레이션 현황을 정밀 검토합니다.
    - apps/api/migrations/*.sql 파일 목록 수집 및 버전 파싱
    - PostgreSQL DB(56442) 포트 청취 상태 확인
    - DB 연결 시 v2_authoring.migrations 테이블 쿼리
    - 적용된 마이그레이션 vs 미적용(Pending) 마이그레이션 도출
    - 파일 체크섬(SHA-256) 일치 여부 검증
    """
    repo_root = get_repo_root()
    migrations_dir = os.path.join(repo_root, "apps", "api", "migrations")
    server_env_path = os.path.join(repo_root, ".local", "v2", "server.env")

    report = {
        "db_listening": False,
        "db_connected": False,
        "total_files": 0,
        "applied_count": 0,
        "pending_count": 0,
        "mismatch_count": 0,
        "migration_files": [],
        "applied_versions": [],
        "pending_files": [],
        "mismatches": [],
        "last_applied": None,
        "error_msg": None
    }

    # 1. 마이그레이션 파일 목록 수집
    if not os.path.exists(migrations_dir):
        report["error_msg"] = f"마이그레이션 디렉토리가 없습니다: {migrations_dir}"
        return report

    sql_files = sorted(glob.glob(os.path.join(migrations_dir, "*.sql")))
    parsed_files = []
    for fpath in sql_files:
        fname = os.path.basename(fpath)
        m = re.match(r"^(\d+)-(.+)\.sql$", fname)
        if m:
            version = int(m.group(1))
            name = m.group(2)
            # 체크섬 계산
            try:
                with open(fpath, "rb") as fp:
                    checksum = hashlib.sha256(fp.read()).hexdigest()
            except Exception:
                checksum = None

            parsed_files.append({
                "file": fname,
                "version": version,
                "name": name,
                "path": fpath,
                "checksum": checksum
            })

    report["total_files"] = len(parsed_files)
    report["migration_files"] = parsed_files

    # 2. DB 포트 확인
    is_open = False
    try:
        with socket.create_connection(("127.0.0.1", 56442), timeout=0.4):
            is_open = True
    except Exception:
        is_open = False

    report["db_listening"] = is_open
    if not is_open:
        report["pending_count"] = len(parsed_files)
        report["pending_files"] = [f["file"] for f in parsed_files]
        return report

    # 3. Node/pg를 이용한 DB 마이그레이션 테이블 쿼리
    if not os.path.exists(server_env_path):
        report["error_msg"] = ".local/v2/server.env 파일이 없어 DB 접속 정보를 알 수 없습니다."
        return report

    query_script = """
import pg from "./apps/api/node_modules/pg/lib/index.js";
import fs from "fs";
try {
    const env = fs.readFileSync(".local/v2/server.env", "utf8");
    const m = env.match(/WEBCG_V2_DATABASE_URL=(.*)/);
    if (!m) {
        console.log(JSON.stringify({ error: "Missing WEBCG_V2_DATABASE_URL" }));
        process.exit(0);
    }
    const value = m[1].trim();
    const url = new URL(value);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "56442" || url.pathname !== "/webcg_v2_dev" || url.username !== "v2_api" || url.search || url.hash) throw Error("Only this local development database may be inspected");
    const client = new pg.Client({ connectionString: value, connectionTimeoutMillis: 2000 });
    await client.connect();

    // 테이블 존재 확인
    const tblCheck = await client.query("SELECT to_regclass('v2_authoring.migrations') as tbl");
    if (!tblCheck.rows[0].tbl) {
        console.log(JSON.stringify({ table_exists: false, rows: [] }));
        await client.end();
        process.exit(0);
    }

    const res = await client.query("SELECT version, checksum, applied_at FROM v2_authoring.migrations ORDER BY version ASC");
    console.log(JSON.stringify({ table_exists: true, rows: res.rows }));
    await client.end();
} catch (e) {
    console.log(JSON.stringify({ error: e.message }));
}
"""
    try:
        res = subprocess.run(
            ["node", "--input-type=module", "-e", query_script],
            cwd=repo_root,
            capture_output=True,
            text=True,
            timeout=5
        )
        data = json.loads(res.stdout.strip())
        if "error" in data:
            report["error_msg"] = data["error"]
            return report

        report["db_connected"] = True
        applied_rows = data.get("rows", [])
        applied_map = {r["version"]: r for r in applied_rows}
        report["applied_versions"] = list(applied_map.keys())
        report["applied_count"] = len(applied_rows)

        if applied_rows:
            last = applied_rows[-1]
            report["last_applied"] = {
                "version": last["version"],
                "applied_at": last["applied_at"]
            }

        # 미적용 및 체크섬 불일치 검사
        pending = []
        mismatches = []
        for pf in parsed_files:
            v = pf["version"]
            if v not in applied_map:
                pending.append(pf["file"])
            else:
                db_checksum = applied_map[v].get("checksum")
                if db_checksum and pf["checksum"] and db_checksum != pf["checksum"]:
                    mismatches.append({
                        "file": pf["file"],
                        "version": v,
                        "file_checksum": pf["checksum"][:12],
                        "db_checksum": db_checksum[:12]
                    })

        report["pending_files"] = pending
        report["pending_count"] = len(pending)
        report["mismatches"] = mismatches
        report["mismatch_count"] = len(mismatches)

    except Exception as e:
        report["error_msg"] = f"DB 쿼리 실행 실패: {e}"

    return report


def format_migration_report(report):
    """마이그레이션 현황 검토 결과를 정돈된 문자열로 포맷팅합니다."""
    lines = []
    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")
    lines.append(f"{BOLD}{GREEN} 🗄️   WebCG-K 데이터베이스 마이그레이션 현황 {RESET}")
    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")

    # 1. DB 접속 상태
    if report["db_listening"]:
        if report["db_connected"]:
            lines.append(f"• 데이터베이스 상태: {GREEN}✔ 연결 성공{RESET} (127.0.0.1:56442, v2_authoring.migrations 조회 완료)")
        else:
            lines.append(f"• 데이터베이스 상태: {YELLOW}⚠ 포트 활성이나 테이블 조회 실패{RESET} ({report.get('error_msg')})")
    else:
        lines.append(f"• 데이터베이스 상태: {RED}○ STOPPED{RESET} (포트 56442 미청취 - Docker DB 컨테이너 꺼짐)")

    # 2. 마이그레이션 통계 요약
    lines.append(f"• 총 마이그레이션 파일: {BOLD}{report['total_files']}개{RESET} (apps/api/migrations/)")
    if report["db_connected"]:
        applied_badge = f"{GREEN}{report['applied_count']}개 완료{RESET}"
        pending_badge = f"{GREEN}0개 (최신 상태){RESET}" if report['pending_count'] == 0 else f"{RED}{report['pending_count']}개 대기 중{RESET}"
        lines.append(f"• 적용 현황 요약:       {applied_badge} / 미적용(Pending): {pending_badge}")
        if report.get("last_applied"):
            la = report["last_applied"]
            lines.append(f"• 최근 적용 버전:       {BOLD}v{la['version']}{RESET} {DIM}(적용 일시: {la['applied_at']}){RESET}")
    else:
        lines.append(f"• 적용 현황 요약:       {YELLOW}DB 미가동으로 마이그레이션 테이블을 직접 조회할 수 없습니다.{RESET}")
    lines.append("")

    # 3. 미적용 마이그레이션 목록 (있는 경우)
    if report["pending_count"] > 0:
        lines.append(f"{BOLD}[미적용(Pending) 마이그레이션 파일 목록]{RESET}")
        for pfile in report["pending_files"][:10]:
            lines.append(f"  {YELLOW}▸ {pfile}{RESET}")
        if len(report["pending_files"]) > 10:
            lines.append(f"  {DIM}... 외 {len(report['pending_files']) - 10}개 파일 ...{RESET}")
        lines.append("")

    # 4. 체크섬 불일치 (있는 경우)
    if report.get("mismatches"):
        lines.append(f"{BOLD}{RED}[주의: 마이그레이션 체크섬 불일치 (파일 변조 감지)]{RESET}")
        for mis in report["mismatches"]:
            lines.append(f"  • {mis['file']}: 로컬 파일({mis['file_checksum']}) != DB 기록({mis['db_checksum']})")
        lines.append("")

    # 5. 조치 가이드
    lines.append(f"{BOLD}{CYAN}----------------------------------------------------------------------{RESET}")
    if not report["db_listening"]:
        lines.append(f"{BOLD}💡 안내:{RESET} DB가 미실행 상태입니다.")
        lines.append(f"  • 서비스를 시작하면 Docker 컨테이너가 뜨며 자동으로 마이그레이션이 적용됩니다:")
        lines.append(f"    {BOLD}{GREEN}python3 scripts/start-services.py --start{RESET}")
    elif report["pending_count"] == 0 and report["mismatch_count"] == 0:
        lines.append(f"{BOLD}💡 진단 결과:{RESET} {BOLD}{GREEN}✅ 모든 데이터베이스 스키마 마이그레이션이 최신 상태로 적용되어 있습니다!{RESET}")
    else:
        lines.append(f"{BOLD}💡 조치 필요:{RESET} 미적용 마이그레이션이 감지되었습니다.")
        lines.append(f"  • 마이그레이션 즉시 적용: {BOLD}{GREEN}python3 scripts/start-services.py --migrate{RESET}")
        lines.append(f"  • 또는 pnpm 스크립트 실행: {DIM}corepack pnpm run db:v2:migrate{RESET}")

    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")
    return "\n".join(lines)


def load_local_env():
    """Load key-value pairs from .local/v2/server.env into current environment dictionary."""
    repo_root = get_repo_root()
    env = os.environ.copy()
    server_env_path = os.path.join(repo_root, ".local", "v2", "server.env")
    if os.path.exists(server_env_path):
        try:
            with open(server_env_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        env[k.strip()] = v.strip()
        except Exception:
            pass
    return env


def run_database_migration():
    """corepack pnpm run db:v2:migrate 명령을 실행하여 마이그레이션을 데이터베이스에 적용합니다."""
    repo_root = get_repo_root()
    env = load_local_env()
    try:
        validate_local_database(env.get("WEBCG_V2_DATABASE_URL", ""))
    except ValueError as error:
        print(str(error))
        return False
    print(f"\n{BOLD}{CYAN}🚀 데이터베이스 마이그레이션 실행 중 (corepack pnpm run db:v2:migrate)...{RESET}")
    try:
        res = subprocess.run(
            ["corepack", "pnpm", "run", "db:v2:migrate"],
            cwd=repo_root,
            env=env,
            capture_output=True,
            text=True,
            timeout=30
        )
        if res.returncode == 0:
            print(f"{GREEN}✔ 마이그레이션이 성공적으로 완료되었습니다!{RESET}")
            if res.stdout:
                print(f"{DIM}{res.stdout.strip()}{RESET}")
            return True
        else:
            print(f"{RED}✘ 마이그레이션 실패:{RESET}\n{res.stderr}")
            return False
    except Exception as e:
        print(f"{RED}✘ 마이그레이션 명령 실행 오류: {e}{RESET}")
        return False


# ==============================================================================
# 4. 서비스 라이프사이클 관리 (시작 / 중지 / 모니터링)
# ==============================================================================

def format_service_dashboard(services_status, accounts=None):
    """WebCG-K 개발 서비스 구동 모니터링 대시보드 화면을 구성합니다."""
    lines = []
    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")
    lines.append(f"{BOLD}{GREEN} 📺 WebCG-K 앱 서비스 구동 모니터링 현황 {RESET}")
    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")

    running_main = sum(1 for s in services_status if s.get("required") and service_ready(s))
    total_main = sum(1 for s in services_status if s.get("required"))
    badge_main = f"{BOLD}{GREEN}{running_main}/{total_main} 활성{RESET}" if running_main == total_main else f"{BOLD}{YELLOW}{running_main}/{total_main} 활성{RESET}"
    lines.append(f"• 핵심 서비스 가동률: {badge_main}\n")

    for s in services_status:
        name = f"{BOLD}{s['name']}{RESET}".ljust(28)
        role = f"({s['role']})"
        port_info = f"{s['host']}:{s['port']}"

        if s["is_running"]:
            status_badge = f"{BOLD}{GREEN}● RUNNING{RESET}" if service_ready(s) else f"{BOLD}{RED}● UNHEALTHY{RESET}"
            detail_parts = [port_info]
            if s.get("http_code"):
                detail_parts.append(f"HTTP {s['http_code']}")
            if s.get("pid"):
                detail_parts.append(f"PID {s['pid']}")
            details = " | ".join(detail_parts)
            lines.append(f"  {status_badge}  {name} {DIM}{role}{RESET}")
            lines.append(f"            ↳ {details}")
            if s.get("url"):
                lines.append(f"              {CYAN}{s['url']}{RESET}")
        else:
            if s["required"]:
                status_badge = f"{BOLD}{RED}○ STOPPED{RESET}"
                lines.append(f"  {status_badge}  {name} {DIM}{role}{RESET} {YELLOW}[필수 서비스 미실행]{RESET}")
                lines.append(f"            ↳ {DIM}포트: {port_info}{RESET}")
            else:
                status_badge = f"{DIM}○ IDLE   {RESET}"
                lines.append(f"  {status_badge}  {name} {DIM}{role} (미실행){RESET}")

    lines.append(f"\n{BOLD}{CYAN}----------------------------------------------------------------------{RESET}")
    running_services = [s for s in services_status if s["is_running"]]
    stopped_required = [s for s in services_status if not s["is_running"] and s.get("required")]

    web_services = [s for s in running_services if s["id"] in ("studio", "renderer", "reference")]
    if web_services:
        lines.append(f"{BOLD}🌐 웹 브라우저 접속 안내:{RESET}")
        for s in web_services:
            if s["id"] == "studio":
                lines.append(f"  • 메인 스튜디오: {BOLD}{CYAN}http://127.0.0.1:5278/{RESET}")
                lines.append(f"  • 로그인 페이지: {CYAN}http://127.0.0.1:5278/login/{RESET}")
            elif s["id"] == "renderer":
                lines.append(f"  • 독립 씬 렌더러: {BOLD}{CYAN}http://127.0.0.1:5277/{RESET}")
            elif s["id"] == "reference":
                lines.append(f"  • 레퍼런스 목업: {CYAN}http://127.0.0.1:5280/{RESET}")

    if accounts:
        lines.append(f"\n{BOLD}🔑 로그인 계정 안내 (.local/v2/login.txt):{RESET}")
        if "editor" in accounts:
            lines.append(f"  • 편집자: {CYAN}{accounts['editor']['email']}{RESET} / 비밀번호: {YELLOW}.local/v2/login.txt에서 확인{RESET}")
        if "viewer" in accounts:
            lines.append(f"  • 뷰어:   {CYAN}{accounts['viewer']['email']}{RESET} / 비밀번호: {YELLOW}.local/v2/login.txt에서 확인{RESET}")

    if stopped_required:
        lines.append(f"\n{YELLOW}⚡ 꺼져 있는 서비스 일괄 실행:{RESET}")
        lines.append(f"  • {BOLD}{GREEN}python3 scripts/start-services.py --start{RESET}")

    lines.append(f"{BOLD}{CYAN}======================================================================{RESET}")
    return "\n".join(lines)


def ensure_database_ready():
    """검증 또는 마이그레이션 실패 시 API/Studio 기동을 계속하지 않습니다."""
    report = inspect_migrations()
    if report["error_msg"] or not report["db_connected"]:
        reason = report["error_msg"] or "DB 연결을 확인하지 못했습니다."
        print(f"{RED}✘ {reason} 서비스 시작을 중단합니다.{RESET}")
        return False
    if report["mismatch_count"]:
        print(f"{RED}✘ 마이그레이션 체크섬이 일치하지 않아 서비스 시작을 중단합니다.{RESET}")
        return False
    if report["pending_count"]:
        print(f"{YELLOW}⚠ 미적용 마이그레이션 {report['pending_count']}건을 적용합니다.{RESET}")
        return run_database_migration()
    print(f"{GREEN}✔ 모든 마이그레이션 최신 상태 ({report['applied_count']}개 완료){RESET}")
    return True


def start_services(include_all=False):
    """
    꺼져 있는 WebCG-K 필수 개발 서비스를 순차적으로 안전하게 기동합니다.
    1. 사전 설치 구성 및 마이그레이션 검토
    2. Docker DB 및 Auth Gateway 준비/기동/프로비저닝
    3. Authoring API 백엔드 서버 기동
    4. WebCG Studio 프론트엔드 기동
    5. Standalone Renderer 기동
    6. (옵션) Reference Studio 기동
    7. 최종 상태 및 브라우저 접속 링크 안내
    """
    repo_root = get_repo_root()
    env_rep = inspect_environment()
    if not env_rep["runtime_ready"] or not env_rep["dependencies_ready"]:
        print_startup_issues(env_rep)
        return False
    if not compose_scope_matches():
        return False
    statuses = get_all_services_status()
    runtime_issues = running_runtime_issues(statuses)
    if runtime_issues:
        print_startup_issues({"issues": runtime_issues})
        return False

    needed = [s for s in statuses if not s["is_running"] and (include_all or s.get("required"))]
    if not needed:
        if not env_rep["is_ready"]:
            print_startup_issues(env_rep)
            return False
        if not ensure_database_ready():
            return False
        if not required_services_ready(statuses, include_all):
            print(f"{RED}포트는 열려 있지만 정상 HTTP 응답을 확인하지 못했습니다.{RESET}")
            return False
        print(f"{BOLD}{GREEN}✅ 모든 필수 서비스가 이미 정상 구동 중입니다!{RESET}\n")
        print(format_service_dashboard(statuses, env_rep.get("accounts")))
        return True

    print(f"{BOLD}{CYAN}======================================================================{RESET}")
    print(f"{BOLD}{GREEN} 🚀 WebCG-K 서비스 시작 시퀀스 가동 {RESET}")
    print(f"{BOLD}{CYAN}======================================================================{RESET}")
    print(f"• 기동 대상 서비스: {BOLD}{', '.join([s['name'] for s in needed])}{RESET}\n")

    # Step 0: 사전 설치 구성 점검
    print(f"  {CYAN}▸ [검토 1/2] 설치 구성 및 환경 파일 확인...{RESET}")
    if not env_rep["is_ready"]:
        print(f"    {YELLOW}⚠ 환경 설정에 보완이 필요합니다. 자동 prepare 시도 중...{RESET}")
        try:
            subprocess.run(["corepack", "pnpm", "run", "dev:v2:local:prepare"], cwd=repo_root, check=True)
            print(f"    {GREEN}✔ corepack pnpm run dev:v2:local:prepare 완료{RESET}")
        except Exception as e:
            print(f"    {RED}✘ prepare 실행 실패:{RESET} {e}")
            return False
        env_rep = inspect_environment()
        if not env_rep["is_ready"]:
            print_startup_issues(env_rep)
            return False
    else:
        print(f"    {GREEN}✔ 설치 구성 및 환경 설정 정상 확인 완료{RESET}")

    # Step 1: Docker DB & Auth (Docker Compose up & provision)
    if any(s["id"] in ("auth", "db") for s in needed):
        print(f"  {CYAN}▸ [서비스 1/4] Docker DB 및 Auth Gateway 기동 및 프로비저닝...{RESET}")
        docker_cmd = "corepack pnpm run dev:v2:local:prepare && corepack pnpm run dev:v2:local:up && corepack pnpm run dev:v2:local:provision"
        try:
            res = subprocess.run(
                docker_cmd,
                shell=True,
                cwd=repo_root,
                capture_output=True,
                text=True,
                timeout=180
            )
            if res.returncode == 0:
                print(f"    {GREEN}✔ Docker 서비스 기동 및 provisioning 완료{RESET}")
            else:
                print(f"    {RED}✘ Docker 서비스 기동 실패:{RESET} {res.stderr[:200]}")
                return False
        except Exception as e:
            print(f"    {RED}✘ Docker 기동 에러:{RESET} {e}")
            return False

    # Step 2: DB 마이그레이션 현황 검토
    print(f"  {CYAN}▸ [검토 2/2] 데이터베이스 마이그레이션 상태 확인...{RESET}")
    if not ensure_database_ready():
        return False

    # Step 3: Authoring API Server (Port 4280)
    if any(s["id"] == "api" for s in needed):
        print(f"  {CYAN}▸ [서비스 2/4] Authoring API 서버 (포트 4280) 시작 중...{RESET}")
        log_path = os.path.join(get_repo_root(), ".local", "services", "api.log")
        os.makedirs(os.path.dirname(log_path), mode=0o700, exist_ok=True)
        with open(log_path, "a") as lf:
            lf.write(f"\n--- Started by start-services.py at {datetime.now().isoformat()} ---\n")
            proc = subprocess.Popen(
                "corepack pnpm run dev:v2:local:api",
                shell=True,
                cwd=repo_root,
                stdin=subprocess.DEVNULL,
                stdout=lf,
                stderr=subprocess.STDOUT,
                start_new_session=True
            )
        if wait_for_port("127.0.0.1", 4280, timeout=12.0):
            print(f"    {GREEN}✔ API 서버 정상 구동 (PID {proc.pid}, 로그: {log_path}){RESET}")
        else:
            print(f"    {YELLOW}⚠ API 서버 포트 대기 초과 (로그 확인: {log_path}){RESET}")

    # Step 4: WebCG Studio (Port 5278)
    if any(s["id"] == "studio" for s in needed):
        print(f"  {CYAN}▸ [서비스 3/4] WebCG Studio 프론트엔드 (포트 5278) 시작 중...{RESET}")
        log_path = os.path.join(get_repo_root(), ".local", "services", "studio.log")
        os.makedirs(os.path.dirname(log_path), mode=0o700, exist_ok=True)
        with open(log_path, "a") as lf:
            lf.write(f"\n--- Started by start-services.py at {datetime.now().isoformat()} ---\n")
            proc = subprocess.Popen(
                "corepack pnpm run dev:v2:local:studio",
                shell=True,
                cwd=repo_root,
                stdin=subprocess.DEVNULL,
                stdout=lf,
                stderr=subprocess.STDOUT,
                start_new_session=True
            )
        if wait_for_port("127.0.0.1", 5278, timeout=10.0):
            print(f"    {GREEN}✔ Studio 프론트엔드 정상 구동 (PID {proc.pid}, 로그: {log_path}){RESET}")
        else:
            print(f"    {YELLOW}⚠ Studio 포트 대기 초과 (로그 확인: {log_path}){RESET}")

    # Step 5: Standalone Renderer (Port 5277)
    if any(s["id"] == "renderer" for s in needed):
        print(f"  {CYAN}▸ [서비스 4/4] Standalone Renderer (포트 5277) 시작 중...{RESET}")
        log_path = os.path.join(get_repo_root(), ".local", "services", "renderer.log")
        env = os.environ.copy()
        env["WEBCG_V2_API_PROXY"] = "http://127.0.0.1:4280"
        os.makedirs(os.path.dirname(log_path), mode=0o700, exist_ok=True)
        with open(log_path, "a") as lf:
            lf.write(f"\n--- Started by start-services.py at {datetime.now().isoformat()} ---\n")
            proc = subprocess.Popen(
                "corepack pnpm run dev:v2:renderer",
                shell=True,
                cwd=repo_root,
                stdin=subprocess.DEVNULL,
                stdout=lf,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                env=env
            )
        if wait_for_port("127.0.0.1", 5277, timeout=10.0):
            print(f"    {GREEN}✔ Renderer 서버 정상 구동 (PID {proc.pid}, 로그: {log_path}){RESET}")
        else:
            print(f"    {YELLOW}⚠ Renderer 포트 대기 초과 (로그 확인: {log_path}){RESET}")

    # Step 6: Reference Studio (Port 5280, 선택)
    if include_all and any(s["id"] == "reference" for s in needed):
        print(f"  {CYAN}▸ [선택 서비스] Reference Studio 목업 (포트 5280) 시작 중...{RESET}")
        log_path = os.path.join(get_repo_root(), ".local", "services", "reference.log")
        os.makedirs(os.path.dirname(log_path), mode=0o700, exist_ok=True)
        with open(log_path, "a") as lf:
            lf.write(f"\n--- Started by start-services.py at {datetime.now().isoformat()} ---\n")
            proc = subprocess.Popen(
                "corepack pnpm run dev:v2:reference",
                shell=True,
                cwd=repo_root,
                stdin=subprocess.DEVNULL,
                stdout=lf,
                stderr=subprocess.STDOUT,
                start_new_session=True
            )
        if wait_for_port("127.0.0.1", 5280, timeout=10.0):
            print(f"    {GREEN}✔ Reference Studio 정상 구동 (PID {proc.pid}, 로그: {log_path}){RESET}")
        else:
            print(f"    {YELLOW}⚠ Reference 포트 대기 초과 (로그 확인: {log_path}){RESET}")

    print(f"\n{BOLD}{CYAN}----------------------------------------------------------------------{RESET}")
    print(f"{BOLD}🔄 최종 서비스 구동 상태 확인:{RESET}\n")
    final_statuses = get_all_services_status()
    print(format_service_dashboard(final_statuses, env_rep.get("accounts")))
    return required_services_ready(final_statuses, include_all) and not running_runtime_issues(final_statuses)


def stop_services(stop_docker=False):
    """Stop only this checkout's applications, then optionally stop its DB/Auth."""
    repo_root = get_repo_root()
    statuses = get_all_services_status()
    running = [svc for svc in statuses if svc["is_running"] and svc["id"] in ("studio", "api", "renderer", "reference")]
    if stop_docker and not compose_scope_matches():
        return False
    for svc in running:
        try:
            if not svc.get("pid"):
                raise RuntimeError("프로세스 PID를 확인할 수 없어 중지하지 않습니다.")
            cwd = os.path.realpath(os.readlink(f"/proc/{svc['pid']}/cwd"))
            if os.path.commonpath([repo_root, cwd]) != repo_root:
                raise RuntimeError("현재 저장소에서 실행한 프로세스가 아니므로 중지하지 않습니다.")
        except (OSError, ValueError, RuntimeError) as error:
            print(f"{svc['name']}: {error}")
            return False
    for svc in running:
        try:
            os.kill(svc["pid"], 15)
        except ProcessLookupError:
            pass
        except OSError:
            print(f"{svc['name']}: 중지 신호 전송에 실패했습니다.")
            return False
    deadline = time.monotonic() + 15
    while running:
        running_ids = {svc["id"] for svc in running}
        remaining = [svc for svc in get_all_services_status() if svc["id"] in running_ids and svc["is_running"]]
        if not remaining:
            break
        if time.monotonic() >= deadline:
            print("서비스 포트가 아직 열려 있습니다. 로그를 확인하세요.")
            return False
        time.sleep(0.3)
    if stop_docker:
        try:
            subprocess.run(["corepack", "pnpm", "run", "dev:v2:local:stop"], cwd=repo_root, check=True, timeout=60)
        except (OSError, subprocess.SubprocessError):
            print("Docker 서비스 중지에 실패했습니다.")
            return False
    print("현재 폴더의 서비스 중지를 확인했습니다. 데이터와 볼륨은 보존됩니다.")
    return True


def main():
    parser = argparse.ArgumentParser(
        description="WebCG-K 서비스 시작/관리 및 설치 구성 / DB 마이그레이션 진단 도구",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
사용 예시:
  python3 scripts/start-services.py              # 설치 구성, 마이그레이션, 서비스 상태 종합 진단
  python3 scripts/start-services.py --start      # 꺼져 있는 필수 서비스(DB/Auth/API/Studio/Renderer) 일괄 기동
  python3 scripts/start-services.py --stop       # 실행 중인 서비스 일괄 중지
  python3 scripts/start-services.py --restart    # 서비스 재시작
  python3 scripts/start-services.py --check-env  # 설치 구성(Node, pnpm, Docker, .local 설정)만 진단
  python3 scripts/start-services.py --check-mig  # DB 마이그레이션 현황(적용/미적용)만 진단
  python3 scripts/start-services.py --migrate    # 미적용 DB 마이그레이션 실행
  python3 scripts/start-services.py --watch      # 서비스 구동 상태 2초 주기 실시간 모니터링
        """
    )

    action_group = parser.add_argument_group("서비스 제어 옵션")
    action_group.add_argument(
        "--start", "-u", "--up", action="store_true",
        help="꺼져 있는 필수 서비스(DB/Auth, API, Studio, Renderer)를 일괄 백그라운드 구동합니다."
    )
    action_group.add_argument(
        "--start-all", action="store_true",
        help="선택 서비스(Reference 목업 등)를 포함하여 꺼져 있는 모든 서비스를 백그라운드 구동합니다."
    )
    action_group.add_argument(
        "--stop", action="store_true",
        help="실행 중인 WebCG 개발 서비스(Studio, API, Renderer 등)를 중지합니다."
    )
    action_group.add_argument(
        "--stop-all", action="store_true",
        help="개발 서비스와 함께 Docker DB/Auth 컨테이너까지 모두 중지합니다."
    )
    action_group.add_argument(
        "--restart", "-r", action="store_true",
        help="실행 중인 서비스를 중지한 후 다시 기동합니다."
    )
    action_group.add_argument(
        "--migrate", "-m", action="store_true",
        help="데이터베이스 마이그레이션(corepack pnpm run db:v2:migrate)을 실행합니다."
    )

    inspect_group = parser.add_argument_group("진단 및 모니터링 옵션")
    inspect_group.add_argument(
        "--check", "-c", action="store_true",
        help="설치 구성과 DB 마이그레이션 현황을 한 번에 정밀 검토합니다."
    )
    inspect_group.add_argument(
        "--check-env", action="store_true",
        help="설치 구성(런타임 엔진, .local 환경 설정, 의존성)을 검토합니다."
    )
    inspect_group.add_argument(
        "--check-mig", "--check-migrations", action="store_true",
        help="데이터베이스 마이그레이션 현황(총 파일 수, 적용 완료, 미적용 목록)을 검토합니다."
    )
    inspect_group.add_argument(
        "--status", "-s", action="store_true",
        help="현재 구동 중인 서비스 상태 대시보드만 출력합니다."
    )
    inspect_group.add_argument(
        "--watch", "-w", action="store_true",
        help="2초 주기로 서비스 구동 상태를 실시간 모니터링합니다."
    )
    inspect_group.add_argument(
        "--json", "-j", action="store_true",
        help="진단 및 상태 데이터를 JSON 포맷으로 출력합니다."
    )

    args = parser.parse_args()

    if args.json and any((args.start, args.start_all, args.stop, args.stop_all, args.restart, args.migrate)):
        parser.error("--json은 조회 명령과 함께 사용하세요.")

    # JSON 모드 출력 처리
    if args.json:
        data = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "environment": inspect_environment(),
            "migrations": inspect_migrations(),
            "services": get_all_services_status()
        }
        issues = running_runtime_issues(data["services"])
        data["runtime_issues"] = issues
        ready = required_services_ready(data["services"]) and not issues
        if args.check_env:
            ready = data["environment"]["is_ready"]
        elif args.check_mig:
            ready = migration_ready(data["migrations"])
        elif not args.status:
            ready = ready and data["environment"]["is_ready"] and migration_ready(data["migrations"])
        data["ready"] = bool(ready)
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0 if ready else 1

    # 1. 마이그레이션 실행
    if args.migrate:
        return 0 if run_database_migration() else 1

    # 2. 서비스 중지
    if args.stop or args.stop_all:
        return 0 if stop_services(stop_docker=args.stop_all) else 1

    # 3. 서비스 재시작
    if args.restart:
        env_rep = inspect_environment()
        if not env_rep["is_ready"]:
            print_startup_issues(env_rep)
            return 1
        if not stop_services(stop_docker=False):
            return 1
        time.sleep(1)
        return 0 if start_services(include_all=args.start_all) else 1

    # 4. 서비스 시작
    if args.start or args.start_all:
        return 0 if start_services(include_all=args.start_all) else 1

    # 5. 환경 진단 전용
    if args.check_env:
        env_rep = inspect_environment()
        print(format_environment_report(env_rep))
        return 0 if env_rep["is_ready"] else 1

    # 6. 마이그레이션 진단 전용
    if args.check_mig:
        mig_rep = inspect_migrations()
        print(format_migration_report(mig_rep))
        return 0 if migration_ready(mig_rep) else 1

    # 7. 상태 대시보드 모니터링
    if args.status and not args.watch:
        env_rep = inspect_environment()
        statuses = get_all_services_status()
        print(format_service_dashboard(statuses, env_rep.get("accounts")))
        issues = running_runtime_issues(statuses)
        for issue in issues:
            print(issue)
        return 0 if required_services_ready(statuses) and not issues else 1

    if args.watch:
        try:
            while True:
                os.system("clear")
                env_rep = inspect_environment()
                print(format_service_dashboard(get_all_services_status(), env_rep.get("accounts")))
                print(f"\n{DIM}[2초마다 앱 상태 갱신 중... 종료하려면 Ctrl+C]{RESET}")
                time.sleep(2)
        except KeyboardInterrupt:
            print("\n앱 모니터링을 종료했습니다.")
        return

    # 8. 기본 실행: 전체 종합 진단 (환경 + 마이그레이션 + 서비스 상태)
    env_rep = inspect_environment()
    mig_rep = inspect_migrations()
    svc_status = get_all_services_status()

    print(format_environment_report(env_rep))
    print()
    print(format_migration_report(mig_rep))
    print()
    print(format_service_dashboard(svc_status, env_rep.get("accounts")))
    issues = running_runtime_issues(svc_status)
    for issue in issues:
        print(issue)
    return 0 if env_rep["is_ready"] and migration_ready(mig_rep) and required_services_ready(svc_status) and not issues else 1


if __name__ == "__main__":
    sys.exit(main() or 0)
