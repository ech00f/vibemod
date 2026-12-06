"""Safety contract tests; no Docker daemon, Steam files, or real display access."""
import importlib.util
import json
from pathlib import Path
import stat
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location("clientctl", ROOT / "clientctl.py")
ctl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ctl)


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.device = patch.object(ctl, "checked_device")
        self.device.start().return_value.st_gid = 987
        self.addCleanup(self.device.stop)

    def arguments(self, command, **kwargs):
        return ctl.launch_arguments(command, "test-token", image_id="sha256:test", **kwargs)

    def test_no_login_gpu_has_no_display_account_or_network_grant(self):
        argv = self.arguments("gpu-probe")
        self.assertEqual(argv[argv.index("--network") + 1], "none")
        self.assertEqual(argv[argv.index("--user") + 1], "1000:1000")
        self.assertEqual(argv[argv.index("--memory") + 1], "256m")
        self.assertEqual(argv[argv.index("--memory-swap") + 1], "256m")
        self.assertEqual(argv[argv.index("--pids-limit") + 1], "64")
        self.assertIn("--read-only", argv)
        self.assertIn("/dev/dri/renderD128:/dev/dri/renderD128:rw", argv)
        self.assertNotIn("--mount", argv)
        for forbidden in ("--privileged", "--network=host", "/var/run/docker.sock", "/dev/dri/card1"):
            self.assertNotIn(forbidden, argv)

    def test_nested_display_grants_one_readonly_socket(self):
        argv = self.arguments("display-probe", wayland=Path("/run/user/1000/wayland-0"))
        mounts = [argv[i + 1] for i, value in enumerate(argv) if value == "--mount"]
        self.assertEqual(mounts, ["type=bind,source=/run/user/1000/wayland-0,target=/run/vibemod-host/wayland-0,readonly"])
        self.assertEqual(argv[argv.index("--memory") + 1], "512m")
        self.assertEqual(argv[argv.index("--network") + 1], "none")

    def test_state_and_display_grants_cannot_be_mixed_implicitly(self):
        for command, kwargs in (
            ("identity", {"state": True}),
            ("gpu-probe", {"wayland": Path("/run/user/1000/wayland-0")}),
            ("display-probe", {}),
            ("import-native", {"source": Path("/tmp/example")}),
            ("steam-bootstrap", {"state": True}),
            ("sh", {}),
        ):
            with self.subTest(command=command, kwargs=kwargs), self.assertRaises(ctl.GuardError):
                self.arguments(command, **kwargs)

    def test_steam_local_has_no_network_or_docker_logs(self):
        argv = self.arguments("steam-local", state=True, wayland=Path("/run/user/1000/wayland-0"))
        self.assertEqual(argv[argv.index("--network") + 1], "none")
        self.assertEqual(argv[argv.index("--log-driver") + 1], "none")
        self.assertEqual(argv[argv.index("--memory") + 1], "1536m")
        self.assertIn("type=volume,source=vibemod-client-m0-state,target=/home/vibemod", argv)
        self.assertNotIn("--env", argv)
        self.assertEqual(argv[-2:], ["sha256:test", "steam-local"])

    def test_volume_refuses_bind_options_foreign_labels_or_wrong_path(self):
        good = {"Name": ctl.VOLUME, "Labels": ctl.LABELS, "Driver": "local", "Options": None,
                "Mountpoint": f"/mnt/storage/docker-data/volumes/{ctl.VOLUME}/_data"}
        self.assertIs(ctl.checked_volume(good), good)
        for overrides in ({"Labels": {}}, {"Options": {"device": "/home/king"}},
                          {"Mountpoint": "/var/lib/docker/volumes/other/_data"}, {"Driver": "foreign"}):
            with self.subTest(overrides=overrides), self.assertRaises(ctl.GuardError):
                ctl.checked_volume(dict(good, **overrides))

    def test_missing_volume_case_does_not_mask_daemon_errors(self):
        missing = subprocess.CompletedProcess([], 1, "", "Error response from daemon: get owned: no such volume")
        denied = subprocess.CompletedProcess([], 1, "", "permission denied")
        with patch.object(ctl, "docker", return_value=missing):
            self.assertIsNone(ctl.inspected("volume", ctl.VOLUME))
        with patch.object(ctl, "docker", return_value=denied), self.assertRaises(ctl.GuardError):
            ctl.inspected("volume", ctl.VOLUME)

    def test_other_daemon_storage_is_rejected(self):
        result = subprocess.CompletedProcess([], 0, json.dumps({"DockerRootDir": "/var/lib/docker"}), "")
        with patch.object(ctl, "docker", return_value=result), self.assertRaises(ctl.GuardError):
            ctl.checked_daemon()

    def test_game_guard_does_not_stop_any_container(self):
        result = subprocess.CompletedProcess([], 0, "vibemod-control-1\nartex-pg\nvibemod-srcds-m0-bootstrap\n", "")
        with patch.object(ctl, "docker", return_value=result) as docker, self.assertRaises(ctl.GuardError):
            ctl.active_game_guard()
        self.assertEqual(docker.call_count, 1)
        self.assertEqual(docker.call_args.args[0][0], "ps")

    def test_import_rejects_windows_only_before_traversing_content(self):
        from import_native import inspect_source
        with patch.object(Path, "is_absolute", return_value=True), \
             patch.object(Path, "is_symlink", return_value=False), \
             patch.object(Path, "resolve", lambda path: path), \
             patch.object(Path, "is_dir", return_value=True), \
             patch.object(Path, "is_file", return_value=True), \
             patch.object(Path, "iterdir", return_value=iter(())), \
             patch("import_native.os.walk") as walk, \
             self.assertRaisesRegex(ValueError, "no native.*ELF"):
            inspect_source(Path("/mnt/storage/SteamLibrary/steamapps/common/GarrysMod"))
        walk.assert_not_called()

    def test_symlinked_native_parent_is_rejected_before_header_reads(self):
        from import_native import inspect_source
        with patch.object(Path, "is_absolute", return_value=True), \
             patch.object(Path, "is_symlink", lambda path: path.name == "bin"), \
             patch.object(Path, "resolve", lambda path: path), \
             patch.object(Path, "is_dir", return_value=True), \
             patch.object(Path, "is_file", return_value=True), \
             patch.object(Path, "open") as opened, \
             self.assertRaisesRegex(ValueError, "parents must not be symlinks"):
            inspect_source(Path("/mnt/storage/example"))
        opened.assert_not_called()

    def test_sensitive_import_subtrees_are_excluded(self):
        from import_native import blocked
        for path in ("loginusers.vdf", "config/config.vdf", "userdata/a", "ssfn123", "garrysmod/cfg/a.cfg", "garrysmod/data/a"):
            self.assertTrue(blocked(Path(path)), path)
        self.assertFalse(blocked(Path("garrysmod/materials/a.vmt")))

    def test_owner_ui_refuses_noninteractive_execution(self):
        argv = ["clientctl.py", "steam-bootstrap", "--parent-wayland", "/run/user/1000/wayland-0", "--allow-bootstrap-egress"]
        with patch.object(sys, "argv", argv), patch.object(ctl, "checked_daemon"), \
             patch.object(sys.stdin, "isatty", return_value=False), patch.object(ctl, "run_container") as run, \
             self.assertRaisesRegex(ctl.GuardError, "human terminal"):
            ctl.main()
        run.assert_not_called()

    def test_strict_local_rejects_bootstrap_network_flag(self):
        argv = ["clientctl.py", "steam-local", "--parent-wayland", "/run/user/1000/wayland-0", "--allow-bootstrap-egress"]
        with patch.object(sys, "argv", argv), patch.object(ctl, "checked_daemon"), \
             patch.object(ctl, "run_container") as run, self.assertRaisesRegex(ctl.GuardError, "network none"):
            ctl.main()
        run.assert_not_called()

    def test_stale_image_is_rejected_before_container_launch(self):
        image = {"Config": {"User": "1000:1000", "Labels": dict(ctl.LABELS, **{"io.vibemod.recipe.sha256": "stale"})}}
        with patch.object(ctl, "inspected", return_value=image), self.assertRaisesRegex(ctl.GuardError, "recipe differs"):
            ctl.checked_image()

    def test_cleanup_removes_only_inspected_invocation_id(self):
        remaining = {"Id": "exact-id", "Config": {"Labels": dict(ctl.LABELS, **{"io.vibemod.invocation": "test-token"})}}
        with patch.object(ctl, "checked_image", return_value={"Id": "sha256:test"}), \
             patch.object(ctl, "inspected", side_effect=[None, remaining]), \
             patch.object(ctl.secrets, "token_hex", return_value="test-token"), \
             patch.object(ctl, "docker", return_value=subprocess.CompletedProcess([], 0, "", "")) as docker:
            ctl.run_container("identity")
        self.assertEqual(docker.call_args.args[0], ["container", "rm", "--force", "exact-id"])

    def test_cleanup_refuses_replaced_invocation(self):
        remaining = {"Id": "other-id", "Config": {"Labels": dict(ctl.LABELS, **{"io.vibemod.invocation": "other"})}}
        with patch.object(ctl, "checked_image", return_value={"Id": "sha256:test"}), \
             patch.object(ctl, "inspected", side_effect=[None, remaining]), \
             patch.object(ctl.secrets, "token_hex", return_value="test-token"), \
             patch.object(ctl, "docker", return_value=subprocess.CompletedProcess([], 0, "", "")) as docker, \
             self.assertRaisesRegex(ctl.GuardError, "identity changed"):
            ctl.run_container("identity")
        self.assertEqual(docker.call_count, 1)

    def test_missing_render_device_or_wrong_device_is_rejected(self):
        self.device.stop()
        with patch.object(Path, "stat") as call:
            call.return_value.st_mode = stat.S_IFREG
            with self.assertRaises(ctl.GuardError):
                ctl.checked_device()


if __name__ == "__main__":
    unittest.main()
