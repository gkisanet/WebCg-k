#!/usr/bin/env python3
"""Guard tests, plus an optional real disposable Docker reset round trip."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

spec = importlib.util.spec_from_file_location("reset_local", Path(__file__).with_name("reset-local.py"))
reset = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reset)


class ResetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="webcg-reset-unit-")
        self.root = Path(self.temp.name)
        (self.root / "compose.v2-dev.yaml").write_text("name: webcg-k-public-dev\n# 127.0.0.1:56442:5432 127.0.0.1:56441:8080\nvolumes:\n  database:\n")

    def tearDown(self):
        self.temp.cleanup()

    def test_outside_or_symlinked_runtime_is_refused(self):
        (self.root / ".local").symlink_to("/tmp", target_is_directory=True)
        with self.assertRaises(RuntimeError):
            reset.validate_paths(self.root)

    def test_unknown_secrets_are_refused(self):
        local = self.root / ".local/v2"
        local.mkdir(parents=True)
        (local / "secrets.json").write_text('{"marker":"different-project"}')
        with self.assertRaises(RuntimeError):
            reset.validate_paths(self.root)

    def test_remote_docker_is_refused(self):
        with patch.dict(reset.os.environ, {"DOCKER_HOST": "ssh://remote"}):
            with self.assertRaises(RuntimeError):
                reset.validate_config(self.root, reset.PROJECT)

    def test_original_development_config_is_refused(self):
        (self.root / "compose.v2-dev.yaml").write_text("name: webcg-k-v2-dev\nvolumes:\n  database:\n")
        with self.assertRaises(RuntimeError):
            reset.validate_config(self.root, reset.PROJECT)

    def test_failed_app_stop_keeps_files_and_containers(self):
        sentinel = self.root / ".local/v2/keep"
        sentinel.parent.mkdir(parents=True)
        sentinel.write_text("operator edit")
        with patch.object(reset, "owned_resources", return_value=(["container"], ["volume"])), patch.object(reset, "command") as cmd:
            with self.assertRaises(RuntimeError):
                reset.erase(self.root, stop_apps=lambda: False)
            cmd.assert_not_called()
        self.assertEqual(sentinel.read_text(), "operator edit")

    def test_changed_docker_state_is_refused(self):
        with patch.object(reset, "owned_resources", side_effect=[(["one"], []), (["two"], [])]), patch.object(reset, "command") as cmd:
            with self.assertRaises(RuntimeError):
                reset.erase(self.root, stop_apps=lambda: True)
            cmd.assert_not_called()

    def test_foreign_checkout_container_is_refused(self):
        with patch.object(reset, "validate_config"), patch.object(reset, "command", return_value="container"), patch.object(reset, "inspect_json", return_value=[{"Config":{"Labels":{"com.docker.compose.project":reset.PROJECT,"com.docker.compose.project.working_dir":"/another/checkout","com.docker.compose.service":"db"}}}]):
            with self.assertRaises(RuntimeError):
                reset.owned_resources(self.root)

    def test_orphan_volume_is_not_assumed_owned(self):
        labels={"com.docker.compose.project":reset.PROJECT,"com.docker.compose.volume":"database"}
        with patch.object(reset, "validate_config"), patch.object(reset, "command", side_effect=["",reset.PROJECT+"_database",""]), patch.object(reset,"inspect_json",return_value=[{"Labels":labels}]):
            with self.assertRaises(RuntimeError):
                reset.owned_resources(self.root)

    def test_preview_and_wrong_confirmation_never_call_docker(self):
        with patch.object(reset, "ROOT", self.root), patch.object(reset, "command") as cmd:
            with patch.object(sys, "argv", ["reset-local.py"]):
                reset.main()
            with patch.object(sys, "argv", ["reset-local.py", "--confirm", "wrong"]):
                with self.assertRaises(RuntimeError):
                    reset.main()
            cmd.assert_not_called()


def integration():
    with tempfile.TemporaryDirectory(prefix="webcg-reset-roundtrip-") as directory:
        root=Path(directory); project="webcg-k-public-reset-check-"+uuid.uuid4().hex[:10]
        source=(Path(__file__).resolve().parent.parent/"compose.v2-dev.yaml").read_text()
        image=source.split("image: ",1)[1].splitlines()[0]
        (root/"compose.v2-dev.yaml").write_text(f"name: {project}\nservices:\n  db:\n    image: {image}\n    command: [sleep, infinity]\n    volumes: [database:/var/lib/postgresql/data]\nvolumes:\n  database:\n")
        compose=["docker","compose","-f",str(root/"compose.v2-dev.yaml")]
        run=lambda *args:subprocess.run(args,cwd=root,check=True,stdout=subprocess.DEVNULL)
        (root/"examples/broadcast").mkdir(parents=True);(root/"examples/broadcast/sample.json").write_text("preserve source")
        (root/".local/v2/assets").mkdir(parents=True);(root/".local/v2/assets/sample").write_text("delete runtime")
        (root/"apps/studio").mkdir(parents=True);(root/"apps/studio/.env.local").write_text("delete runtime")
        (root/"unrelated.txt").write_text("preserve user file")
        try:
            run(*compose,"up","-d")
            ids,volumes=reset.owned_resources(root,project)
            assert len(ids)==1 and len(volumes)==1
            run("docker","exec",ids[0],"sh","-c","echo data > /var/lib/postgresql/data/sample")
            reset.erase(root,project,stop_apps=lambda:True)
            assert not (root/".local/v2").exists()
            assert not (root/"apps/studio/.env.local").exists()
            assert (root/"examples/broadcast/sample.json").read_text()=="preserve source"
            assert (root/"unrelated.txt").read_text()=="preserve user file"
            assert reset.owned_resources(root,project)==([],[])
            reset.erase(root,project,stop_apps=lambda:True)
            print(json.dumps({"passed":True,"realDockerReset":True,"repeatReset":True,"sourcePreserved":True,"scope":"disposable fixture only"}))
        finally:
            run(*compose,"down","--volumes")


if __name__ == "__main__":
    if "--integration" in sys.argv:
        integration()
    else:
        unittest.main()
