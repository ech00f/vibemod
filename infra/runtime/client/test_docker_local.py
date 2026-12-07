"""Public controller contracts at the Docker process and filesystem boundaries."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent


class LocalDockerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="vibemod-docker-guard-")
        self.addCleanup(temporary.cleanup)
        self.personal = Path(temporary.name) / "personal-docker"
        self.personal.mkdir()
        self.secret = b'{"auths":{"example.invalid":{"auth":"SYNTHETIC_PERSONAL_CREDENTIAL"}},"currentContext":"external"}\n'
        (self.personal / "config.json").write_bytes(self.secret)
        self.selectors = {
            "DOCKER_CONFIG": str(self.personal), "DOCKER_HOST": "tcp://example.invalid:2375",
            "DOCKER_CONTEXT": "external", "DOCKER_TLS_VERIFY": "1", "DOCKER_CERT_PATH": str(self.personal),
            "DOCKER_API_VERSION": "1.20", "DOCKER_CUSTOM_SELECTOR": "external",
            "BUILDX_BUILDER": "external", "BUILDX_CONFIG": str(self.personal),
            "BUILDX_BAKE_FILE": "https://example.invalid/build.hcl", "BUILDX_EXPERIMENTAL": "1",
            "BUILDKIT_HOST": "tcp://example.invalid:1234", "BUILDKIT_PROGRESS": "plain",
            "BUILDKIT_CUSTOM_SELECTOR": "external",
        }
        with patch.dict(os.environ, self.selectors):
            spec = importlib.util.spec_from_file_location("clientctl_local_contract", ROOT / "clientctl.py")
            self.ctl = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.ctl)
        self.configurations = set()
        self.invocations = []

    def docker_boundary(self, command, **kwargs):
        self.invocations.append(command)
        environment = kwargs["env"]
        self.assertEqual(command[0], "docker")
        self.assertEqual(command[command.index("--host") + 1], "unix:///var/run/docker.sock")
        self.assertIn("--config", command)
        config = Path(command[command.index("--config") + 1])
        self.assertNotEqual(config, self.personal)
        self.assertEqual(environment.get("DOCKER_CONFIG"), str(config))
        self.assertEqual(stat.S_IMODE(config.stat().st_mode), 0o700)
        self.assertEqual((config / "config.json").read_text(), "{}\n")
        self.assertEqual(stat.S_IMODE((config / "config.json").stat().st_mode), 0o600)
        self.assertEqual(list(config.iterdir()), [config / "config.json"])
        self.configurations.add(config)
        for key in environment:
            if key.startswith(("DOCKER_", "BUILDKIT_", "BUILDX_")):
                self.assertEqual(key, "DOCKER_CONFIG", key)
        if "build" in command:
            self.assertEqual(command[command.index("--builder") + 1], "default")
            self.assertLess(command.index("--host"), command.index("build"))
            return subprocess.CompletedProcess(command, 0, "", "")
        if "info" in command:
            payload = {"DockerRootDir": "/mnt/storage/docker-data", "OSType": "linux", "Architecture": "x86_64"}
        elif "image" in command:
            payload = [{"Id": "sha256:synthetic", "Config": {"User": "1000:1000", "Labels": {
                **self.ctl.LABELS, "io.vibemod.recipe.sha256": self.ctl.recipe_hash(),
            }}}]
        elif "volume" in command:
            return subprocess.CompletedProcess(command, 1, "", "no such volume")
        else:
            self.fail("unexpected Docker command")
        return subprocess.CompletedProcess(command, 0, json.dumps(payload), "")

    def run_main(self, arguments, boundary=None):
        output = io.StringIO()
        real_read = Path.read_text

        def read_public_file(path, *args, **kwargs):
            if path == Path("/proc/meminfo"):
                return "MemAvailable: 2097152 kB\n"
            self.assertNotEqual(path, self.personal / "config.json", "personal Docker credentials must never be read")
            return real_read(path, *args, **kwargs)

        with patch.dict(os.environ, self.selectors), patch.object(sys, "argv", ["clientctl.py", *arguments]), \
             patch.object(Path, "read_text", read_public_file), patch.object(os, "statvfs") as disk, \
             patch.object(subprocess, "run", side_effect=boundary or self.docker_boundary), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            disk.return_value.f_bavail = 8 * 1024**3
            disk.return_value.f_frsize = 1
            self.ctl.main()
        self.assertNotIn("SYNTHETIC_PERSONAL_CREDENTIAL", output.getvalue())
        self.assertEqual((self.personal / "config.json").read_bytes(), self.secret)

    def test_public_build_uses_isolated_config_local_daemon_and_default_builder(self):
        self.run_main(["build", "--allow-bootstrap-egress"])
        self.assertTrue(any("build" in command for command in self.invocations))
        self.assertTrue(self.configurations)
        self.assertTrue(all(not config.exists() for config in self.configurations))

    def test_public_status_also_scrubs_docker_and_builder_selectors(self):
        self.run_main(["status"])
        self.assertTrue(self.configurations)
        self.assertTrue(all(not config.exists() for config in self.configurations))

    def test_failed_docker_process_removes_only_disposable_configuration(self):
        def fail(command, **kwargs):
            self.docker_boundary(command, **kwargs)
            raise subprocess.TimeoutExpired(command, 1)

        with self.assertRaises(subprocess.TimeoutExpired):
            self.run_main(["status"], fail)
        self.assertTrue(self.configurations)
        self.assertTrue(all(not config.exists() for config in self.configurations))
        self.assertEqual((self.personal / "config.json").read_bytes(), self.secret)


if __name__ == "__main__":
    unittest.main()
