"""Service startup/CLI regressions without starting processes or touching a DB."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


service = load("start-services")


class ServiceManagerTests(unittest.TestCase):
    def setUp(self):
        self.context = contextlib.ExitStack()
        self.addCleanup(self.context.close)
        self.context.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.environment = self.context.enter_context(patch.object(service, "inspect_environment", return_value={
            "is_ready": True, "runtime_ready": True, "dependencies_ready": True,
        }))
        self.runtime = self.context.enter_context(patch.object(service, "running_runtime_issues", return_value=[]))
        self.context.enter_context(patch.object(service, "compose_scope_matches", return_value=True))
        self.context.enter_context(patch.object(service, "format_service_dashboard", return_value="status"))
        self.spawn = self.context.enter_context(patch.object(service.subprocess, "Popen"))
        self.status = self.context.enter_context(patch.object(service, "get_all_services_status", return_value=[
            {"id": "api", "name": "API", "required": True, "is_running": False},
        ]))
        self.inspect = self.context.enter_context(patch.object(service, "inspect_migrations", return_value={
            "error_msg": None, "db_connected": True, "mismatch_count": 0,
            "pending_count": 1, "applied_count": 69,
        }))
        self.migrate = self.context.enter_context(patch.object(service, "run_database_migration", return_value=False))

    def test_migration_failure_prevents_process_start(self):
        self.assertFalse(service.start_services())
        self.migrate.assert_called_once()
        self.spawn.assert_not_called()

    def test_running_services_still_check_pending_migrations(self):
        self.status.return_value[0]["is_running"] = True
        self.migrate.return_value = True
        self.assertTrue(service.start_services())
        self.migrate.assert_called_once()
        self.spawn.assert_not_called()

    def test_running_services_do_not_bypass_unsupported_runtime(self):
        self.status.return_value[0]["is_running"] = True
        self.environment.return_value.update(is_ready=False, runtime_ready=False)
        self.assertFalse(service.start_services())
        self.inspect.assert_not_called()
        self.migrate.assert_not_called()
        self.spawn.assert_not_called()

    def test_outdated_install_does_not_prepare_or_start(self):
        self.environment.return_value.update(is_ready=False, dependencies_ready=False)
        with patch.object(service.subprocess, "run") as prepare:
            self.assertFalse(service.start_services())
        prepare.assert_not_called()
        self.inspect.assert_not_called()
        self.spawn.assert_not_called()

    def test_running_services_do_not_bypass_missing_configuration(self):
        self.status.return_value[0]["is_running"] = True
        self.environment.return_value["is_ready"] = False
        self.assertFalse(service.start_services())
        self.inspect.assert_not_called()
        self.spawn.assert_not_called()

    def test_running_old_node_does_not_report_success(self):
        self.runtime.return_value = ["API: current Node differs"]
        self.assertFalse(service.start_services())
        self.inspect.assert_not_called()
        self.spawn.assert_not_called()

    def test_successful_prepare_must_pass_reinspection(self):
        self.environment.return_value["is_ready"] = False
        with patch.object(service.subprocess, "run", return_value=MagicMock(returncode=0)) as prepare:
            self.assertFalse(service.start_services())
        prepare.assert_called_once()
        self.assertEqual(self.environment.call_count, 2)
        self.inspect.assert_not_called()
        self.spawn.assert_not_called()

    def test_restart_preserves_services_when_preflight_fails(self):
        self.environment.return_value.update(is_ready=False, dependencies_ready=False)
        with patch.object(service, "stop_services") as stop, \
             patch.object(service, "start_services") as start, \
             patch.object(sys, "argv", ["start-services.py", "--restart"]):
            self.assertEqual(service.main(), 1)
        stop.assert_not_called()
        start.assert_not_called()

    def test_check_env_exit_code_reflects_readiness(self):
        for ready, expected_code in ((True, 0), (False, 1)):
            with self.subTest(ready=ready), \
                 patch.object(service, "format_environment_report", return_value="environment"), \
                 patch.object(sys, "argv", ["start-services.py", "--check-env"]):
                self.environment.return_value["is_ready"] = ready
                self.assertEqual(service.main(), expected_code)

    def test_checksum_mismatch_never_attempts_migration_or_start(self):
        self.inspect.return_value["mismatch_count"] = 1
        self.assertFalse(service.start_services())
        self.migrate.assert_not_called()
        self.spawn.assert_not_called()

    def test_unverified_database_prevents_start(self):
        self.inspect.return_value["db_connected"] = False
        self.assertFalse(service.start_services())
        self.migrate.assert_not_called()
        self.spawn.assert_not_called()

    def test_migration_cli_returns_failure(self):
        with patch.object(sys, "argv", ["start-services.py", "--migrate"]):
            self.assertEqual(service.main(), 1)

    def test_start_cli_returns_failure(self):
        with patch.object(sys, "argv", ["start-services.py", "--start"]):
            self.assertEqual(service.main(), 1)
        self.spawn.assert_not_called()

    def test_status_and_watch_keep_monitoring(self):
        with patch.object(sys, "argv", ["start-services.py", "--status", "--watch"]), \
             patch.object(service.os, "system"), \
             patch.object(service.time, "sleep", side_effect=[None, KeyboardInterrupt]):
            service.main()
        self.assertEqual(self.status.call_count, 2)

    def test_stop_preserves_a_process_from_another_repository(self):
        self.status.return_value[0].update(is_running=True, pid=123)
        with patch.object(service.os, "readlink", return_value="/unrelated/repo"), \
             patch.object(service.os, "kill") as kill, \
             patch.object(service.time, "sleep"):
            self.assertFalse(service.stop_services())
        kill.assert_not_called()

    def test_stop_can_signal_a_process_from_this_repository(self):
        self.status.return_value[0].update(is_running=True, pid=123)
        self.status.side_effect = [self.status.return_value, []]
        with patch.object(service.os, "readlink", return_value=service.get_repo_root()), \
             patch.object(service.os, "kill") as kill, \
             patch.object(service.time, "sleep"):
            self.assertTrue(service.stop_services())
        kill.assert_called_once_with(123, 15)

    def test_restart_does_not_start_after_stop_failure(self):
        with patch.object(service, "stop_services", return_value=False), \
             patch.object(service, "start_services") as start, \
             patch.object(sys, "argv", ["start-services.py", "--restart"]):
            self.assertEqual(service.main(), 1)
        start.assert_not_called()

    def test_spawned_services_detach_stdin(self):
        self.migrate.return_value = True
        self.status.side_effect = [
            [{"id": "api", "name": "API", "required": True, "is_running": False}],
            [{"id": "api", "name": "API", "required": True, "is_running": True}],
        ]
        with patch.object(service, "wait_for_port", return_value=True), \
             patch.object(service, "ensure_database_ready", return_value=True):
            self.assertTrue(service.start_services())
        self.spawn.assert_called()
        for call in self.spawn.call_args_list:
            self.assertIn("stdin", call.kwargs)
            self.assertEqual(call.kwargs["stdin"], service.subprocess.DEVNULL)


class RuntimeRequirementTests(unittest.TestCase):
    def test_security_minimum_and_major_boundary(self):
        engine = ">=22.23.4 <23"
        for version in ("v22.23.4", "22.23.5", "v22.24.0"):
            with self.subTest(version=version):
                self.assertTrue(service.node_matches_engine(version, engine))
        for version in ("v22.23.3", "v22.22.3", "v22.12.0", "v20.19.0", "v24.22.2", "v26.13.0", "v22.23.4-rc.1", "unknown"):
            with self.subTest(version=version):
                self.assertFalse(service.node_matches_engine(version, engine))

    def test_environment_blocks_an_installed_but_unsupported_runtime(self):
        with patch.object(service.subprocess, "check_output", side_effect=["v22.23.3", "10.34.9", "Docker fixture"]), \
             patch.object(service.subprocess, "run", return_value=MagicMock(returncode=0)):
            report = service.inspect_environment()
        self.assertFalse(report["is_ready"])
        self.assertFalse(report["tools"]["node"]["supported"])
        self.assertTrue(report["tools"]["pnpm"]["supported"])
        self.assertTrue(any("Node.js >=22.23.4 <23" in issue for issue in report["issues"]))

    def test_environment_blocks_the_previous_pnpm_pin(self):
        with patch.object(service.subprocess, "check_output", side_effect=["v22.23.4", "10.12.4", "Docker fixture"]), \
             patch.object(service.subprocess, "run", return_value=MagicMock(returncode=0)):
            report = service.inspect_environment()
        self.assertFalse(report["is_ready"])
        self.assertTrue(report["tools"]["node"]["supported"])
        self.assertFalse(report["tools"]["pnpm"]["supported"])
        self.assertTrue(any("pnpm 10.34.9" in issue for issue in report["issues"]))

    def test_lock_check_requires_the_current_install_and_accepts_crlf(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            installed = root / "node_modules/.pnpm/lock.yaml"
            installed.parent.mkdir(parents=True)
            (root / "pnpm-lock.yaml").write_bytes(b"lockfileVersion: '9.0'\npackages: {}\n")
            self.assertFalse(service.dependencies_match_lock(folder))
            installed.write_bytes(b"lockfileVersion: '9.0'\r\npackages: {}\r\n")
            self.assertTrue(service.dependencies_match_lock(folder))
            installed.write_text("lockfileVersion: '9.0'\npackages: {old: {}}\n")
            self.assertFalse(service.dependencies_match_lock(folder))

    def test_running_node_checks_the_process_executable_and_repository(self):
        statuses = [{"id": "api", "name": "API", "is_running": True, "pid": 123}]
        with patch.object(service.shutil, "which", return_value="/node/current/bin/node"), \
             patch.object(service.os, "readlink", return_value=service.get_repo_root()) as cwd, \
             patch.object(service.os.path, "samefile", return_value=True) as samefile:
            self.assertEqual(service.running_runtime_issues(statuses), [])
            samefile.assert_called_with("/proc/123/exe", "/node/current/bin/node")
            samefile.return_value = False
            self.assertTrue(any("--restart" in issue for issue in service.running_runtime_issues(statuses)))
            cwd.return_value = "/another/repository"
            self.assertTrue(any("다른 저장소" in issue for issue in service.running_runtime_issues(statuses)))
            cwd.side_effect = PermissionError("fixture")
            self.assertTrue(any("확인할 수 없습니다" in issue for issue in service.running_runtime_issues(statuses)))

    def test_running_node_requires_a_pid_but_ignores_docker_and_stopped_apps(self):
        statuses = [
            {"id": "db", "name": "DB", "is_running": True},
            {"id": "api", "name": "API", "is_running": False},
        ]
        self.assertEqual(service.running_runtime_issues(statuses), [])
        statuses[1]["is_running"] = True
        self.assertTrue(service.running_runtime_issues(statuses))


class MigrationInspectionTests(unittest.TestCase):
    def test_pending_and_checksum_mismatch_are_reported_without_migrating(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            migrations = root / "apps/api/migrations"
            migrations.mkdir(parents=True)
            (migrations / "001-first.sql").write_text("SELECT 1;")
            (migrations / "002-second.sql").write_text("SELECT 2;")
            env = root / ".local/v2/server.env"
            env.parent.mkdir(parents=True)
            env.write_text("# synthetic; never connected\n")
            receipt = {"table_exists": True, "rows": [
                {"version": 1, "checksum": "old-checksum", "applied_at": "2026-10-28"},
            ]}
            with patch.object(service, "get_repo_root", return_value=folder), \
                 patch.object(service.socket, "create_connection"), \
                 patch.object(service.subprocess, "run", return_value=MagicMock(stdout=json.dumps(receipt))), \
                 patch.object(service, "run_database_migration") as migrate:
                result = service.inspect_migrations()
            self.assertTrue(result["db_connected"])
            self.assertEqual(result["pending_files"], ["002-second.sql"])
            self.assertEqual(result["mismatch_count"], 1)
            migrate.assert_not_called()


class PublicServiceChecks(unittest.TestCase):
    def test_open_port_with_503_is_not_healthy(self):
        svc = next(row for row in service.APP_SERVICES if row["id"] == "api")
        for code, expected in [(401, True), (503, False), (200, False)]:
            with self.subTest(code=code), \
                 patch.object(service.socket, "create_connection"), \
                 patch.object(service, "get_port_pid", return_value=123), \
                 patch.object(service.urllib.request, "urlopen", side_effect=service.urllib.error.HTTPError(svc["url"], code, "synthetic", {}, None)):
                status = service.check_service_status(svc)
            self.assertTrue(status["is_running"])
            self.assertEqual(service.service_ready(status), expected)

    def test_json_failure_exit_and_no_password_output(self):
        output = io.StringIO()
        with patch.object(service, "inspect_environment", return_value={"is_ready": True, "accounts": {}}), \
             patch.object(service, "inspect_migrations", return_value={"db_connected": True, "pending_count": 0}), \
             patch.object(service, "get_all_services_status", return_value=[{"id": "api", "required": True, "is_running": True, "is_healthy": False}]), \
             patch.object(service, "running_runtime_issues", return_value=[]), \
             patch.object(sys, "argv", ["start-services.py", "--json"]), \
             contextlib.redirect_stdout(output):
            self.assertEqual(service.main(), 1)
        self.assertFalse(json.loads(output.getvalue())["ready"])

    def test_inspection_does_not_expose_login_password(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "package.json").write_text(json.dumps({"engines": {"node": ">=22.23.4 <23", "pnpm": "10.34.9"}}))
            local = root / ".local/v2"
            local.mkdir(parents=True)
            (local / "login.txt").write_text("편집 계정: editor@example.test\n비밀번호: fixture-sensitive-value\n")
            with patch.object(service, "get_repo_root", return_value=folder), \
                 patch.object(service.subprocess, "check_output", side_effect=["v22.23.4", "10.34.9", "Docker fixture"]), \
                 patch.object(service.subprocess, "run", return_value=MagicMock(returncode=0)):
                report = service.inspect_environment()
            self.assertEqual(report["accounts"]["editor"]["email"], "editor@example.test")
            self.assertNotIn("fixture-sensitive-value", json.dumps(report))
            self.assertNotIn("fixture-sensitive-value", service.format_environment_report(report))

    def test_unknown_pid_is_not_successfully_stopped(self):
        with patch.object(service, "get_all_services_status", return_value=[{"id": "api", "name": "API", "is_running": True, "pid": None}]), \
             patch.object(service.os, "kill") as kill, \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertFalse(service.stop_services())
        kill.assert_not_called()

    def test_remote_or_original_database_cannot_be_migrated(self):
        service.validate_local_database("postgresql://v2_api:fixture@127.0.0.1:56442/webcg_v2_dev")
        for value in ("postgresql://v2_api:fixture@127.0.0.1:55442/webcg_v2_dev", "postgresql://v2_api:fixture@remote.example/webcg_v2_dev", "postgresql://v2_api:fixture@127.0.0.1:56442/production"):
            with self.subTest(value=value), patch.object(service, "load_local_env", return_value={"WEBCG_V2_DATABASE_URL": value}), \
                 patch.object(service.subprocess, "run") as run, contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(service.run_database_migration())
                run.assert_not_called()

    def test_compose_from_another_checkout_is_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "compose.v2-dev.yaml").write_text("name: public-test\n")
            with patch.object(service, "get_repo_root", return_value=folder), \
                 patch.object(service.subprocess, "check_output", side_effect=["container-id\n", "/another/checkout\n"]), \
                 contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(service.compose_scope_matches())


if __name__ == "__main__":
    unittest.main()
