"""Guard contract checks only; these do not execute SteamCMD or GMod."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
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
    def test_build_cli_keeps_remote_selectors_off_local_daemon_and_builder(self):
        calls = []
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            root = Path(directory).resolve()
            hostile = {
                'DOCKER_HOST': 'tcp://review.invalid:2375',
                'DOCKER_CONTEXT': 'remote-review', 'DOCKER_CONFIG': str(root / 'source-config'),
                'DOCKER_TLS': '1', 'DOCKER_TLS_VERIFY': '1',
                'DOCKER_CERT_PATH': str(root / 'source-certificates'),
                'DOCKER_API_VERSION': '1.12', 'DOCKER_BUILDKIT': '0',
                'BUILDX_BUILDER': 'remote-review', 'BUILDX_CONFIG': str(root / 'source-buildx'),
                'BUILDKIT_HOST': 'tcp://review.invalid:1234', 'KEEP_FIXTURE': 'preserved',
            }
            def cli(argv, **kwargs):
                environment = dict(kwargs.get('env', os.environ))
                calls.append((list(map(str, argv)), environment))
                if '--config' in argv:
                    config = Path(argv[argv.index('--config') + 1])
                    self.assertNotEqual(config, root / 'source-config')
                    self.assertEqual(list(config.iterdir()), [])
                if 'inspect' in argv:
                    output = json.dumps([{'Config': {'Labels': {m0.LABEL: m0.OWNER}}}])
                elif 'info' in argv:
                    output = str(root)
                elif 'build' in argv:
                    output = ''
                else:
                    raise AssertionError(argv)
                return subprocess.CompletedProcess(argv, 0, output, '')
            with patch.dict(os.environ, hostile, clear=True):
                with patch.object(m0.subprocess, 'run', side_effect=cli):
                    with patch.object(m0.shutil, 'disk_usage', return_value=SimpleNamespace(free=100 * m0.GIB)):
                        with patch.object(sys, 'argv', ['m0.py', 'build']), patch('builtins.print'):
                            m0.main()
            self.assertEqual(len(calls), 3)
            for argv, environment in calls:
                self.assertIn('--host', argv)
                self.assertEqual(argv[argv.index('--host') + 1], 'unix:///var/run/docker.sock')
                self.assertIn('--config', argv)
                for key in hostile.keys() - {'DOCKER_BUILDKIT', 'KEEP_FIXTURE'}:
                    self.assertNotIn(key, environment)
                self.assertEqual(environment.get('KEEP_FIXTURE'), 'preserved')
            argv, environment = calls[-1]
            self.assertEqual(argv[argv.index('--builder') + 1], 'default')
            self.assertEqual(environment.get('DOCKER_BUILDKIT'), '1')

    def test_install_cli_attachment_cannot_escape_local_daemon(self):
        calls = []
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            root = Path(directory).resolve()
            def cli(argv, **kwargs):
                calls.append((list(map(str, argv)), dict(kwargs.get('env', os.environ))))
                if 'info' in argv:
                    output = str(root)
                elif 'inspect' in argv:
                    output = json.dumps([{'Labels': {m0.LABEL: m0.OWNER},
                        'Config': {'Labels': {m0.LABEL: m0.OWNER}},
                        'State': {'Running': False, 'ExitCode': 0}}])
                else:
                    output = ''
                return subprocess.CompletedProcess(argv, 0, output, '')
            def spawn(argv, **kwargs):
                calls.append((list(map(str, argv)), dict(kwargs.get('env', os.environ))))
                self.assertTrue(Path(argv[argv.index('--config') + 1]).is_dir())
                return SimpleNamespace(poll=lambda: 0, wait=lambda: 0, returncode=0)
            hostile = {'DOCKER_HOST': 'tcp://review.invalid:2375', 'DOCKER_CONTEXT': 'remote-review',
                'DOCKER_TLS_VERIFY': '1', 'BUILDX_BUILDER': 'remote-review',
                'BUILDKIT_HOST': 'tcp://review.invalid:1234'}
            with patch.dict(os.environ, hostile, clear=True):
                with patch.object(m0.subprocess, 'run', side_effect=cli), patch.object(m0.subprocess, 'Popen', side_effect=spawn):
                    with patch.object(m0.shutil, 'disk_usage', return_value=SimpleNamespace(free=100 * m0.GIB)):
                        with patch.object(sys, 'argv', ['m0.py', 'install', '--allow-steam-network']), patch('builtins.print'):
                            m0.main()
            self.assertTrue(any('--attach' in argv for argv, _ in calls))
            for argv, environment in calls:
                self.assertEqual(argv[argv.index('--host') + 1], 'unix:///var/run/docker.sock')
                self.assertIn('--config', argv)
                for key in hostile:
                    self.assertNotIn(key, environment)

    def test_public_cli_rejects_docker_routing_flags_before_any_process(self):
        commands = ('build', 'install', 'import', 'start', 'smoke', 'stop', 'logs', 'inspect')
        cases = [[name, '--host', 'tcp://review.invalid:2375'] for name in commands]
        cases += [['build', '--builder', 'remote-review'], ['logs', '--context', 'remote-review']]
        for arguments in cases:
            if arguments[0] == 'import':
                arguments += ['--from-directory', '/fixture-export']
            with self.subTest(arguments=arguments):
                with patch.object(m0.subprocess, 'run', side_effect=AssertionError('must not start a process')):
                    with patch.object(m0.subprocess, 'Popen', side_effect=AssertionError('must not start a process')):
                        with patch.object(sys, 'argv', ['m0.py', *arguments]), patch.object(sys, 'stderr'):
                            with self.assertRaises(SystemExit) as refused:
                                m0.main()
                self.assertEqual(refused.exception.code, 2)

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

    def test_import_rejects_manifest_symlink_before_copy(self):
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            root = Path(directory).resolve()
            source, game = root / 'prepared-export', root / 'owned-install'
            (source / 'steamapps').mkdir(parents=True)
            (source / 'garrysmod/maps').mkdir(parents=True)
            (source / 'garrysmod/maps/fixture.bsp').write_text('fixture, not game data')
            target = source / 'plain-manifest.acf'
            target.write_text('"appid" "4020"\n"StateFlags" "4"')
            (source / 'steamapps/appmanifest_4020.acf').symlink_to('../plain-manifest.acf')
            (game / 'garrysmod/data').mkdir(parents=True)
            with patch.object(entry, 'GAME', game), patch.object(entry, 'MANIFEST', game / 'steamapps/appmanifest_4020.acf'):
                with patch.object(entry, 'inspect', return_value={}):
                    with self.assertRaisesRegex(SystemExit, 'plain files/directories'):
                        entry.import_game(source)
            self.assertFalse((game / 'garrysmod/maps').exists())
            self.assertFalse((game / 'steamapps').exists())

    def test_import_rejects_nonplain_or_unbounded_manifest_before_copy(self):
        cases = {
            'steamapps-link': 'plain files/directories', 'export-link': 'plain files/directories',
            'ancestor-link': 'plain files/directories', 'fifo': 'plain files/directories',
            'directory': 'plain files/directories', 'missing': 'plain files/directories',
            'oversize': '65536 bytes', 'wrong-app': 'app4020', 'duplicate-wrong-app': 'app4020',
            'invalid-text': 'UTF-8',
        }
        for case, error in cases.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
                root = Path(directory).resolve()
                source, game = root / 'plain-parent/prepared-export', root / 'owned-install'
                source.mkdir(parents=True)
                if case == 'steamapps-link':
                    (root / 'linked-steamapps').mkdir()
                    (source / 'steamapps').symlink_to(root / 'linked-steamapps', target_is_directory=True)
                else:
                    (source / 'steamapps').mkdir()
                target = source / 'steamapps/appmanifest_4020.acf'
                if case == 'fifo':
                    os.mkfifo(target)
                elif case == 'directory':
                    target.mkdir()
                elif case != 'missing':
                    contents = b'"appid" "4020"\n"StateFlags" "4"'
                    if case == 'oversize':
                        contents += b' ' * 65537
                    elif case == 'wrong-app':
                        contents = b'"appid" "4000"'
                    elif case == 'duplicate-wrong-app':
                        contents += b'\n"appid" "4000"'
                    elif case == 'invalid-text':
                        contents += b'\xff'
                    target.write_bytes(contents)
                if case == 'export-link':
                    (root / 'export-link').symlink_to(source, target_is_directory=True)
                    source = root / 'export-link'
                elif case == 'ancestor-link':
                    (root / 'parent-link').symlink_to(root / 'plain-parent', target_is_directory=True)
                    source = root / 'parent-link/prepared-export'
                (source / 'garrysmod/maps').mkdir(parents=True)
                (source / 'garrysmod/maps/fixture.bsp').write_text('fixture')
                (game / 'garrysmod/data').mkdir(parents=True)
                with patch.object(entry, 'GAME', game), patch.object(entry, 'MANIFEST', game / 'steamapps/appmanifest_4020.acf'):
                    with patch.object(entry, 'inspect', return_value={}):
                        with self.assertRaisesRegex(SystemExit, error):
                            entry.import_game(source)
                self.assertFalse((game / 'garrysmod/maps').exists())
                self.assertFalse((game / 'steamapps').exists())

    def test_import_rejects_manifest_identity_replacement_during_copy(self):
        with tempfile.TemporaryDirectory(prefix='vibemod-srcds-test-') as directory:
            root = Path(directory).resolve()
            source, game = root / 'prepared-export', root / 'owned-install'
            (source / 'steamapps').mkdir(parents=True)
            import_manifest = source / 'steamapps/appmanifest_4020.acf'
            contents = b'"appid" "4020"\n"StateFlags" "4"'
            import_manifest.write_bytes(contents)
            replacement = root / 'replacement.acf'
            replacement.write_bytes(contents)
            (source / 'garrysmod/maps').mkdir(parents=True)
            (source / 'garrysmod/maps/fixture.bsp').write_text('fixture')
            (game / 'garrysmod/data').mkdir(parents=True)
            copytree = entry.shutil.copytree
            replaced = False
            def copy(*args, **kwargs):
                nonlocal replaced
                result = copytree(*args, **kwargs)
                if not replaced:
                    self.assertEqual(import_manifest.resolve(), source / 'steamapps/appmanifest_4020.acf')
                    self.assertEqual(replacement.resolve(), root / 'replacement.acf')
                    replacement.replace(import_manifest)
                    replaced = True
                return result
            with patch.object(entry, 'GAME', game), patch.object(entry, 'MANIFEST', game / 'steamapps/appmanifest_4020.acf'):
                with patch.object(entry.shutil, 'copytree', side_effect=copy), patch.object(entry, 'inspect', return_value={}):
                    with self.assertRaisesRegex(SystemExit, 'manifest changed during import'):
                        entry.import_game(source)
            self.assertTrue(replaced)
            self.assertFalse((game / 'steamapps/appmanifest_4020.acf').exists())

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
            (source / 'garrysmod/steam.inf').write_text('ProductName=fixture')
            header = bytearray(20)
            header[:6] = b'\x7fELF\x02\x01'
            header[18:20] = (62).to_bytes(2, 'little')
            (source / 'srcds_linux').write_bytes(header)
            (game / 'garrysmod/data').mkdir(parents=True)
            with patch.object(entry, 'GAME', game), patch.object(entry, 'MANIFEST', game / 'steamapps/appmanifest_4020.acf'):
                with patch.object(entry.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, 'fixture ldd', '')):
                    with patch('builtins.print') as printed:
                        entry.import_game(source)
                    identity = json.loads(printed.call_args.args[0])
                    self.assertEqual(identity['appid'], '4020')
                    self.assertEqual(identity['executables'][0]['architecture'], 'x86_64')
                    self.assertEqual((game / 'steamapps/appmanifest_4020.acf').read_bytes(), b'"appid" "4020"')
                    self.assertFalse((game / 'steamapps/appmanifest_4020.acf').is_symlink())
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
                argv = popen.call_args.args[0]
                self.assertEqual(argv[argv.index('--host') + 1], 'unix:///var/run/docker.sock')
                self.assertEqual(argv[argv.index('--config') + 2:],
                    ['--host', 'unix:///var/run/docker.sock', 'attach', '--sig-proxy=false', m0.CONTAINER])
                self.assertIn('env', popen.call_args.kwargs)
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
