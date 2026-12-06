"""Guard contract checks only; these do not execute SteamCMD or GMod."""
import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


m0 = load('m0')
entry = load('entrypoint')


class Guards(unittest.TestCase):
    def test_install_requires_opt_in_before_any_docker_operation(self):
        with patch.object(m0, 'docker', side_effect=AssertionError('must not call Docker')):
            with self.assertRaisesRegex(SystemExit, 'without --allow-steam-network'):
                m0.provision(argparse.Namespace(command='install', allow_steam_network=False))

    def test_existing_unowned_objects_are_rejected(self):
        result = subprocess.CompletedProcess([], 0, json.dumps([{'Labels': {}}]), '')
        with patch.object(m0, 'docker', return_value=result):
            with self.assertRaisesRegex(SystemExit, 'Refusing non-owned'):
                m0.object_info('volume', m0.INSTALL)

    def test_daemon_failure_is_not_misread_as_missing_volume(self):
        result = subprocess.CompletedProcess([], 1, '', 'permission denied')
        with patch.object(m0, 'docker', return_value=result):
            with self.assertRaisesRegex(SystemExit, 'permission denied'):
                m0.object_info('volume', m0.INSTALL)

    def test_missing_runtime_network_is_recognized_without_hiding_daemon_errors(self):
        result = subprocess.CompletedProcess([], 1, '[]',
            f'Error response from daemon: network {m0.NETWORK} not found\n')
        with patch.object(m0, 'docker', return_value=result):
            self.assertIsNone(m0.object_info('network', m0.NETWORK))
        daemon = subprocess.CompletedProcess([], 1, '', 'dial tcp: lookup daemon: no such host')
        with patch.object(m0, 'docker', return_value=daemon):
            with self.assertRaisesRegex(SystemExit, 'no such host'):
                m0.object_info('network', m0.NETWORK)

    def test_owned_running_container_cannot_be_implicitly_removed(self):
        with patch.object(m0, 'object_info', return_value={'State': {'Running': True}}):
            with patch.object(m0, 'docker', side_effect=AssertionError('must not remove')):
                with self.assertRaisesRegex(SystemExit, 'already running'):
                    m0.remove_stopped(m0.CONTAINER)

    def test_elf_check_rejects_windows_and_symlink(self):
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            root = Path(directory).resolve()
            binary = root / 'server'
            binary.write_bytes(b'MZ' + bytes(18))
            self.assertIsNone(entry.elf(binary))
            header = bytearray(20)
            header[:6] = b'\x7fELF\x02\x01'
            header[18:20] = (62).to_bytes(2, 'little')
            binary.write_bytes(header)
            self.assertEqual(entry.elf(binary), 'x86_64')
            linked = root / 'linked'
            linked.symlink_to(binary)
            self.assertIsNone(entry.elf(linked))

    def test_wrong_app_manifest_cannot_claim_readiness(self):
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            path = Path(directory).resolve() / 'appmanifest_4020.acf'
            path.write_text('"appid" "4000"\n"buildid" "123"')
            with patch.object(entry, 'MANIFEST', path):
                with self.assertRaisesRegex(SystemExit, 'app 4020'):
                    entry.manifest()

    def test_import_excludes_source_data_and_unrelated_steam_files(self):
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            root = Path(directory).resolve()
            source, game = root / 'prepared-export', root / 'owned-install'
            (source / 'steamapps').mkdir(parents=True)
            (source / 'steamapps/appmanifest_4020.acf').write_text('\"appid\" \"4020\"')
            for relative in ('garrysmod/data', 'garrysmod/cfg', 'garrysmod/addons', 'garrysmod/maps'):
                (source / relative).mkdir(parents=True)
                (source / relative / 'fixture').write_text(relative)
            (source / 'not-a-game-file').write_text('excluded fixture')
            (game / 'garrysmod/data').mkdir(parents=True)
            with patch.object(entry, 'GAME', game), patch.object(entry, 'MANIFEST', game / 'steamapps/appmanifest_4020.acf'):
                with patch.object(entry, 'inspect', return_value={}):
                    entry.import_game(source)
                    self.assertTrue((game / 'garrysmod/maps/fixture').is_file())
                    self.assertFalse((game / 'garrysmod/data/fixture').exists())
                    self.assertFalse((game / 'garrysmod/cfg').exists())
                    self.assertFalse((game / 'garrysmod/addons').exists())
                    self.assertFalse((game / 'not-a-game-file').exists())
                    with self.assertRaisesRegex(SystemExit, 'not empty'):
                        entry.import_game(source)

    def test_build_refuses_unowned_existing_image_before_mutation(self):
        result = subprocess.CompletedProcess([], 0, json.dumps([{'Config': {'Labels': {}}}]), '')
        with patch.object(m0, 'docker', return_value=result) as docker:
            with patch.object(m0, 'disk_budget', side_effect=AssertionError('must not proceed')):
                with self.assertRaisesRegex(SystemExit, 'Refusing non-owned image'):
                    m0.build()
        self.assertEqual(docker.call_count, 1)

    def test_data_volume_requires_matching_profile_label(self):
        previous = {'Labels': {m0.LABEL: m0.OWNER, 'io.vibemod.profile': 'staging'}}
        with patch.object(m0, 'object_info', return_value=previous):
            with patch.object(m0, 'docker', side_effect=AssertionError('must not mutate volume')):
                with self.assertRaisesRegex(SystemExit, 'mismatched profile'):
                    m0.volume('vibemod-srcds-m0-data-dev', 'dev')

    def test_runtime_refuses_egress_enabled_owned_network(self):
        with patch.object(m0, 'disk_budget'), patch.object(m0, 'image'):
            with patch.object(m0, 'object_info', side_effect=[{}, None, {'Internal': False}]):
                with patch.object(m0, 'docker', side_effect=AssertionError('must not create runtime resources')):
                    with self.assertRaisesRegex(SystemExit, 'refusing egress-enabled'):
                        m0.start(argparse.Namespace(abort_free_gib=8))

    def test_inspect_resolves_bundled_libraries_in_runtime_environment(self):
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            game = Path(directory).resolve()
            (game / 'garrysmod').mkdir()
            (game / 'garrysmod/steam.inf').write_text('ProductName=fixture')
            manifest = game / 'manifest'
            manifest.write_text('fixture')
            (game / 'srcds_linux').write_bytes(b'fixture')
            result = subprocess.CompletedProcess([], 0, 'libtcmalloc => bundled', '')
            with patch.object(entry, 'GAME', game), patch.object(entry, 'MANIFEST', manifest):
                with patch.object(entry, 'manifest', return_value={'appid': '4020'}):
                    with patch.object(entry, 'elf', side_effect=lambda p: 'x86' if p.name == 'srcds_linux' else None):
                        with patch.object(entry.subprocess, 'run', return_value=result) as run:
                            with patch('builtins.print'):
                                identity = entry.inspect()
                            self.assertIn(str(game / 'bin'), run.call_args.kwargs['env']['LD_LIBRARY_PATH'].split(':'))
                            self.assertEqual(identity['ld_library_path'], run.call_args.kwargs['env']['LD_LIBRARY_PATH'])

    def test_console_smoke_requires_opt_in_and_open_stdin_before_attach(self):
        for config in ({'Cmd': ['start'], 'OpenStdin': True},
                       {'Cmd': ['start', '--bridge-smoke'], 'OpenStdin': False},
                       {'Cmd': ['start', '--bridge-smoke'], 'OpenStdin': True, 'Tty': False}):
            previous = {'State': {'Running': True}, 'Config': config}
            with patch.object(m0, 'object_info', return_value=previous):
                with patch.object(m0.subprocess, 'Popen', side_effect=AssertionError('must not attach')):
                    with self.assertRaisesRegex(SystemExit, 'opt-in and open stdin'):
                        m0.smoke()

    def test_console_smoke_sends_only_fixed_commands_without_signal_proxy(self):
        previous = {'State': {'Running': True},
            'Config': {'Cmd': ['start', '--bridge-smoke'], 'OpenStdin': True, 'Tty': True}}
        with patch.object(m0, 'object_info', return_value=previous):
            with patch.object(m0.subprocess, 'Popen') as popen, patch.object(m0.os, 'write') as write:
                popen.return_value.communicate.return_value = ('', '')
                popen.return_value.returncode = 0
                with patch('builtins.print'):
                    m0.smoke()
                self.assertEqual(popen.call_args.args[0],
                    ['docker', 'attach', '--sig-proxy=false', m0.CONTAINER])
                self.assertGreaterEqual(popen.call_args.kwargs['stdin'], 0)
                self.assertEqual(write.call_args.args[1].decode().splitlines(),
                    ['vibemod_dev_status', 'vibemod_dev_heartbeat', 'vibemod_dev_test_error', 'vibemod_dev_flush'])

    def test_console_attach_timeout_kills_and_reaps_only_attach_client(self):
        previous = {'State': {'Running': True},
            'Config': {'Cmd': ['start', '--bridge-smoke'], 'OpenStdin': True, 'Tty': True}}
        with patch.object(m0, 'object_info', return_value=previous):
            with patch.object(m0.subprocess, 'Popen') as popen:
                child = popen.return_value
                child.returncode = -9
                def communicate(**kwargs):
                    if not child.kill.called:
                        raise subprocess.TimeoutExpired('docker attach', 3)
                    return ('', '')
                child.communicate.side_effect = communicate
                child.poll.return_value = -9
                with patch('builtins.print'):
                    m0.smoke()
                child.kill.assert_called_once()
                child.terminate.assert_not_called()
                self.assertEqual(child.communicate.call_count, 2)

    def test_runtime_command_limits_and_privilege_contract(self):
        args = m0.common(m0.CONTAINER)
        for required in ('--read-only', '--init', '--cap-drop', '--pids-limit', '--memory-swap'):
            self.assertIn(required, args)
        self.assertIn('10000:10000', args)
        self.assertIn('no-new-privileges', args)
        self.assertNotIn('--privileged', args)
        self.assertNotIn('/var/run/docker.sock', ' '.join(args))


if __name__ == '__main__':
    unittest.main()
