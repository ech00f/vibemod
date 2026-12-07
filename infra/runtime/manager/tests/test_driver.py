"""Public RuntimeDriver checks only. No Docker daemon, Steam, game, or network."""
from dataclasses import replace
import json
import multiprocessing
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from manager import (DockerAdapter, DeterministicAdapter, Limits, OwnershipClaim,
                     RuntimeDriver, TrustedProfile)
from manager.driver import AdapterFailure

CLAIM = OwnershipClaim('10000000-0000-4000-8000-000000000001', 1, 'fence-1',
                       '20000000-0000-4000-8000-000000000001',
                       '30000000-0000-4000-8000-000000000001')
NEXT = OwnershipClaim('10000000-0000-4000-8000-000000000002', 2, 'fence-2',
                      '20000000-0000-4000-8000-000000000002',
                      '30000000-0000-4000-8000-000000000002')


class Fixture(unittest.TestCase):
    docker = False

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='vibemod-driver-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.bridge = self.root / 'bridge'
        (self.bridge / 'lua/autorun').mkdir(parents=True)
        (self.bridge / 'lua/autorun/vibemod_dev.lua').write_text('-- inert synthetic fixture\n')
        self.profile = TrustedProfile('dev-server', 'local-srcds', 'dev', 'sha256:' + 'd' * 64,
                                      'shared-install', 'data-dev', 'internal-server',
                                      str(self.bridge), 'f' * 40, stop_seconds=1)
        self.permissions = lambda request: True
        self.requests = []
        self.limits = Limits(call_seconds=2, operation_seconds=20)
        if self.docker:
            self.executable = self.root / 'fake-docker'
            shutil.copyfile(HERE / 'fake_docker.py', self.executable)
            self.executable.chmod(0o700)
            self.state_path = self.root / 'state.json'
            self.save({'sequence': 0, 'containers': {}, 'behaviors': [],
                       'images': {self.profile.image_id: {'Id': self.profile.image_id, 'Config': {
                           'Labels': {'io.vibemod.owner': 'srcds-m0'}, 'User': '10000:10000',
                           'Entrypoint': ['python3', '/opt/vibemod/entrypoint.py']}}},
                       'volumes': {name: {'Name': name, 'Driver': 'local', 'Options': {},
                                           'Labels': {'io.vibemod.owner': 'srcds-m0', 'io.vibemod.profile': 'dev'}}
                                   for name in ('shared-install', 'data-dev')},
                       'networks': {'internal-server': {'Name': 'internal-server', 'Driver': 'bridge',
                                                       'Internal': True, 'Labels': {'io.vibemod.owner': 'srcds-m0'}}}})
            self.environment = patch.dict(os.environ, {'VIBEMOD_TEST_DAEMON': str(self.root)})
            self.environment.start()
            self.addCleanup(self.environment.stop)
            self.adapter = DockerAdapter(str(self.executable))
        else:
            self.adapter = DeterministicAdapter()
        self.driver = self.new_driver()

    def authorize(self, request):
        self.requests.append(request)
        return self.permissions(request)

    def new_driver(self, **overrides):
        options = dict(profiles=(self.profile,), adapter=self.adapter,
                       lock_directory=self.root / 'locks', authorize=self.authorize,
                       limits=self.limits)
        options.update(overrides)
        return RuntimeDriver(**options)

    def save(self, value):
        self.state_path.write_text(json.dumps(value))

    def state(self):
        return json.loads(self.state_path.read_text())

    def behavior(self, operation, action, **fields):
        value = self.state()
        value['behaviors'].append(dict(operation=operation, action=action, **fields))
        self.save(value)

    def calls(self, operation):
        if self.docker:
            path = self.root / 'calls.jsonl'
            return [value['args'] for value in map(json.loads, path.read_text().splitlines())
                    if value['args'][1] == operation] if path.exists() else []
        return [value for value in self.adapter.calls if value[0] == operation]

    def change_container(self, identifier, *, new_id=None, labels=None, state=None, name=None):
        if self.docker:
            value = self.state()
            container = value['containers'].pop(identifier)
            if new_id:
                container['Id'] = new_id
            if labels is not None:
                container['Config']['Labels'] = labels
            if state:
                container['State'] = {'Running': state in ('running', 'paused', 'restarting'), 'Status': state}
            if name:
                container['Name'] = '/' + name
            value['containers'][container['Id']] = container
            self.save(value)
        else:
            container = self.adapter.containers.pop(identifier)
            container = replace(container, container_id=new_id or identifier,
                                labels=container.labels if labels is None else labels,
                                state=state or container.state, name=name or container.name)
            self.adapter.containers[container.container_id] = container

    def assert_no_effects(self):
        for operation in ('create', 'start', 'stop', 'rm' if self.docker else 'retire'):
            self.assertEqual(self.calls(operation), [])


class LifecycleContract:
    def test_absence_is_exact_and_not_ready(self):
        result = self.driver.inspect('dev-server', CLAIM)
        self.assertEqual(result.state, 'absent')
        self.assertTrue(result.resource_clear)
        self.assertIsNone(result.ready)
        self.assertEqual(result.source_attribution, 'incomplete')
        self.assert_no_effects()

    def test_start_reconcile_and_restart_are_idempotent(self):
        first = self.driver.start('dev-server', CLAIM)
        self.assertEqual(first.state, 'running')
        self.assertFalse(first.resource_clear)
        self.assertIsNone(first.ready)
        self.assertEqual(first.identity.claim, CLAIM)
        self.assertEqual(first.session_deadline_seconds, 120)
        restarted = self.new_driver()
        for operation in (restarted.inspect, restarted.reconcile, restarted.start):
            result = operation('dev-server', CLAIM, first.identity)
            self.assertEqual(result.identity, first.identity)
            self.assertEqual(result.state, 'running')
        self.assertEqual(len(self.calls('create')), 1)
        self.assertEqual(len(self.calls('start')), 1)
        self.assertEqual([r.phase for r in self.requests[:3]], ['admission', 'create', 'start'])

    def test_stop_is_exact_id_idempotent_and_retains_container(self):
        started = self.driver.start('dev-server', CLAIM)
        for _ in range(2):
            stopped = self.driver.stop('dev-server', CLAIM, started.identity)
            self.assertEqual(stopped.state, 'stopped')
            self.assertTrue(stopped.resource_clear)
            self.assertEqual(stopped.identity, started.identity)
        self.assertEqual(len(self.calls('stop')), 1)
        self.assertEqual(self.calls('rm' if self.docker else 'retire'), [])
        self.assertEqual(self.calls('stop')[0][-1], started.identity.container_id)

    def test_exited_generation_cannot_be_restarted(self):
        started = self.driver.start('dev-server', CLAIM)
        self.driver.stop('dev-server', CLAIM, started.identity)
        result = self.driver.start('dev-server', CLAIM, started.identity)
        self.assertEqual(result.state, 'stopped')
        self.assertEqual(len(self.calls('start')), 1)

    def test_retired_generation_cannot_be_recreated_after_driver_restart(self):
        started = self.driver.start('dev-server', CLAIM)
        self.assertEqual(started.state, 'running')
        stopped = self.driver.stop('dev-server', CLAIM, started.identity)
        self.assertEqual(stopped.state, 'stopped')
        retired = self.driver.stop('dev-server', CLAIM, started.identity, retire=True)
        self.assertEqual(retired.state, 'absent')
        self.assertTrue(retired.resource_clear)
        for _ in range(2):
            replay = self.new_driver().start('dev-server', CLAIM, started.identity)
            self.assertEqual(replay.state, 'absent')
            self.assertEqual(replay.identity, started.identity)
            self.assertTrue(replay.resource_clear)
            self.assertIsNone(replay.uncertainty)
        self.assertEqual(len(self.calls('create')), 1)
        self.assertEqual(len(self.calls('start')), 1)
        fresh_claim = replace(CLAIM, session_id=NEXT.session_id, instance_id=NEXT.instance_id)
        fresh = self.new_driver().start('dev-server', fresh_claim)
        self.assertEqual(fresh.state, 'running')
        self.assertEqual(fresh.identity.claim, fresh_claim)
        self.assertNotEqual(fresh.identity.container_id, started.identity.container_id)

    def test_destroyed_known_generation_cannot_be_recreated_after_driver_restart(self):
        self.permissions = lambda request: request.phase != 'start'
        created = self.driver.start('dev-server', CLAIM)
        self.assertEqual(created.state, 'denied')
        self.assertIsNotNone(created.identity)
        # Arrange external destruction of the known, never-started exact ID.
        if self.docker:
            state = self.state()
            del state['containers'][created.identity.container_id]
            self.save(state)
        else:
            del self.adapter.containers[created.identity.container_id]
        self.permissions = lambda request: True
        for _ in range(2):
            replay = self.new_driver().start('dev-server', CLAIM, created.identity)
            self.assertEqual(replay.state, 'absent')
            self.assertEqual(replay.identity, created.identity)
            self.assertTrue(replay.resource_clear)
            self.assertIsNone(replay.uncertainty)
        self.assertEqual(len(self.calls('create')), 1)
        self.assertEqual(self.calls('start'), [])

    def test_overlap_requires_explicit_old_generation_retirement(self):
        started = self.driver.start('dev-server', CLAIM)
        self.assertEqual(self.driver.start('dev-server', NEXT).state, 'conflict')
        self.driver.stop('dev-server', CLAIM, started.identity)
        self.assertEqual(self.driver.start('dev-server', NEXT).state, 'conflict')
        retired = self.driver.stop('dev-server', CLAIM, started.identity, retire=True)
        self.assertEqual(retired.state, 'absent')
        self.assertTrue(retired.resource_clear)
        next_run = self.driver.start('dev-server', NEXT)
        self.assertEqual(next_run.state, 'running')
        self.assertNotEqual(next_run.identity.container_id, started.identity.container_id)
        self.assertEqual(len(self.calls('create')), 2)

    def test_foreign_collision_never_adopted_stopped_or_deleted(self):
        started = self.driver.start('dev-server', CLAIM)
        self.change_container(started.identity.container_id, labels={'io.vibemod.owner': 'foreign'})
        for operation in (self.driver.inspect, self.driver.reconcile, self.driver.start, self.driver.stop):
            result = operation('dev-server', CLAIM)
            self.assertEqual(result.state, 'conflict')
            self.assertFalse(result.resource_clear)
            self.assertIsNone(result.identity)
        self.assertEqual(self.calls('stop'), [])
        self.assertEqual(self.calls('rm' if self.docker else 'retire'), [])

    def test_exact_id_label_mismatch_refuses_stop_and_retirement(self):
        started = self.driver.start('dev-server', CLAIM)
        self.change_container(started.identity.container_id, labels={'io.vibemod.owner': 'runtime-session-driver-v1'})
        result = self.driver.stop('dev-server', CLAIM, started.identity, retire=True)
        self.assertEqual(result.state, 'conflict')
        self.assertEqual(result.reason, 'exact_identity_mismatch')
        self.assertFalse(result.resource_clear)
        self.assertEqual(self.calls('stop'), [])
        self.assertEqual(self.calls('rm' if self.docker else 'retire'), [])

    def test_reused_name_cannot_stop_replacement_even_with_matching_labels(self):
        started = self.driver.start('dev-server', CLAIM)
        replacement = 'b' * 64
        self.change_container(started.identity.container_id, new_id=replacement)
        result = self.driver.stop('dev-server', CLAIM, started.identity, retire=True)
        self.assertEqual(result.state, 'conflict')
        self.assertEqual(result.observed_container_id, replacement)
        self.assertFalse(result.resource_clear)
        self.assertEqual(self.calls('stop'), [])
        self.assertEqual(self.calls('rm' if self.docker else 'retire'), [])

    def test_changed_target_name_is_conflict(self):
        started = self.driver.start('dev-server', CLAIM)
        self.change_container(started.identity.container_id, name='renamed-runtime')
        result = self.driver.stop('dev-server', CLAIM, started.identity)
        self.assertEqual(result.state, 'conflict')
        self.assertFalse(result.resource_clear)
        self.assertEqual(self.calls('stop'), [])

    def test_unknown_process_status_is_never_resource_clear(self):
        started = self.driver.start('dev-server', CLAIM)
        for state in ('paused', 'restarting', 'removing', 'dead'):
            self.change_container(started.identity.container_id, state=state)
            result = self.driver.reconcile('dev-server', CLAIM, started.identity)
            self.assertEqual(result.state, 'unknown')
            self.assertFalse(result.resource_clear)
            self.assertIsNone(result.ready)

    def test_denied_admission_and_callback_exception_do_not_touch_adapter(self):
        for permissions in (lambda request: False,
                            lambda request: (_ for _ in ()).throw(RuntimeError('control unavailable')),
                            lambda request: 'true'):
            self.permissions = permissions
            result = self.driver.start('dev-server', CLAIM)
            self.assertEqual(result.state, 'denied')
            self.assertFalse(result.resource_clear)
        self.assertEqual(self.calls('inspect'), [])
        self.assert_no_effects()

    def test_reauthorization_immediately_before_create(self):
        self.permissions = lambda request: request.phase != 'create'
        result = self.driver.start('dev-server', CLAIM)
        self.assertEqual(result.state, 'denied')
        self.assert_no_effects()
        self.permissions = lambda request: True
        self.assertTrue(self.new_driver().reconcile('dev-server', CLAIM).resource_clear)

    def test_stale_grant_between_create_and_start_cannot_start(self):
        self.permissions = lambda request: request.phase != 'start'
        result = self.driver.start('dev-server', CLAIM)
        self.assertEqual(result.state, 'denied')
        self.assertIsNotNone(result.identity)
        self.assertEqual(len(self.calls('create')), 1)
        self.assertEqual(self.calls('start'), [])
        self.permissions = lambda request: True
        current = self.new_driver().reconcile('dev-server', CLAIM, result.identity)
        self.assertEqual(current.state, 'created')
        self.assertTrue(current.resource_clear)
        self.assertEqual(self.driver.start('dev-server', NEXT).state, 'conflict')
        self.assertTrue(self.driver.stop('dev-server', CLAIM, result.identity, retire=True).resource_clear)

    def test_stop_and_retire_need_separate_fresh_authorization(self):
        started = self.driver.start('dev-server', CLAIM)
        self.permissions = lambda request: request.phase != 'stop'
        self.assertEqual(self.driver.stop('dev-server', CLAIM, started.identity).state, 'denied')
        self.assertEqual(self.calls('stop'), [])
        self.permissions = lambda request: request.phase != 'retire'
        result = self.driver.stop('dev-server', CLAIM, started.identity, retire=True)
        self.assertEqual(result.state, 'denied')
        self.assertEqual(len(self.calls('stop')), 1)
        self.assertEqual(self.calls('rm' if self.docker else 'retire'), [])
        self.permissions = lambda request: True
        self.assertEqual(self.new_driver().reconcile('dev-server', CLAIM, started.identity).state, 'stopped')

    def test_wrong_identity_or_unconfigured_inputs_fail_before_effects(self):
        cases = [lambda: self.driver.start('../dev-server', CLAIM),
                 lambda: self.driver.start('dev-server', {'job_id': CLAIM.job_id}),
                 lambda: self.driver.stop('dev-server', CLAIM, retire='yes')]
        for case in cases:
            with self.assertRaises(ValueError):
                case()
        started = self.driver.start('dev-server', CLAIM)
        for identity in (replace(started.identity, claim=NEXT),
                         replace(started.identity, target_id='other-target'),
                         replace(started.identity, launch_digest='a' * 64)):
            with self.assertRaises(ValueError):
                self.driver.stop('dev-server', CLAIM, identity)
        self.assertEqual(self.calls('stop'), [])


class DeterministicContract(LifecycleContract, Fixture):
    def test_simulated_manager_crash_interlock_survives_driver_restart(self):
        class ManagerCrash(BaseException):
            pass
        def crash(operation, selector, adapter):
            if operation == 'start':
                raise ManagerCrash()
        self.adapter.on_call = crash
        with self.assertRaises(ManagerCrash):
            self.driver.start('dev-server', CLAIM)
        self.adapter.on_call = None
        restarted = self.new_driver()
        result = restarted.reconcile('dev-server', CLAIM)
        self.assertEqual(result.state, 'created')
        self.assertEqual(result.uncertainty, 'start')
        self.assertFalse(result.resource_clear)
        self.assertEqual(restarted.start('dev-server', CLAIM).state, 'created')
        self.assertEqual(restarted.start('dev-server', NEXT).state, 'conflict')
        self.assertTrue(restarted.stop('dev-server', CLAIM, result.identity, retire=True).resource_clear)
        self.assertEqual(restarted.start('dev-server', NEXT).state, 'running')

    def test_cross_process_target_serialization_uses_real_flock(self):
        context = multiprocessing.get_context('fork')
        admitted, release = context.Event(), context.Event()
        receiver, sender = context.Pipe(duplex=False)
        def child():
            def authorize(request):
                admitted.set()
                if not release.wait(3):
                    raise RuntimeError('test release missing')
                return True
            driver = self.new_driver(authorize=authorize)
            sender.send(driver.reconcile('dev-server', CLAIM).state)
            sender.close()
        process = context.Process(target=child)
        process.start()
        try:
            self.assertTrue(admitted.wait(3))
            competing = self.driver.start('dev-server', NEXT)
            self.assertEqual(competing.state, 'busy')
            self.assertFalse(competing.resource_clear)
            self.assert_no_effects()
            release.set()
            self.assertTrue(receiver.poll(3))
            self.assertEqual(receiver.recv(), 'absent')
            process.join(3)
            self.assertEqual(process.exitcode, 0)
        finally:
            release.set()
            if process.is_alive():
                process.kill()
            process.join(3)
            receiver.close()
            sender.close()

    def test_capacity_failure_is_unknown_and_cannot_release_claim(self):
        self.adapter.capacity = 1
        started = self.driver.start('dev-server', CLAIM)
        self.change_container(started.identity.container_id, name='other-resource')
        result = self.driver.start('dev-server', NEXT)
        self.assertEqual(result.state, 'unknown')
        self.assertFalse(result.resource_clear)
        self.assertEqual(result.reason, 'synthetic_container_capacity')

    def test_lock_corruption_symlink_or_mode_never_releases_claim(self):
        path = self.root / 'locks/local-srcds.lock'
        cases = (b'{', b'x' * 8193, b'{"version":1,"version":1}', b'[]')
        for raw in cases:
            path.write_bytes(raw)
            path.chmod(0o600)
            result = self.driver.reconcile('dev-server', CLAIM)
            self.assertEqual(result.state, 'unknown')
            self.assertFalse(result.resource_clear)
        path.write_bytes(b'null')
        path.chmod(0o644)
        self.assertEqual(self.driver.start('dev-server', CLAIM).state, 'unknown')
        path.chmod(0o600)
        destination = self.root / 'untouched'
        destination.write_bytes(b'preserved')
        # The resolved disposable lock path is verified before removal.
        self.assertEqual(path.resolve(), self.root / 'locks/local-srcds.lock')
        path.unlink()
        path.symlink_to(destination)
        self.assertEqual(self.driver.start('dev-server', CLAIM).state, 'unknown')
        self.assertEqual(destination.read_bytes(), b'preserved')
        self.assert_no_effects()

    def test_lock_directory_parent_symlink_is_rejected_before_any_write(self):
        destination = self.root / 'other-owner'
        destination.mkdir()
        link = self.root / 'linked-parent'
        link.symlink_to(destination, target_is_directory=True)
        with self.assertRaises(OSError):
            self.new_driver(lock_directory=link / 'must-not-be-created')
        self.assertEqual(list(destination.iterdir()), [])
        self.assert_no_effects()

    def test_expired_operation_budget_after_authorization_has_no_effect(self):
        def delayed(request):
            time.sleep(0.06)
            return True
        self.permissions = delayed
        driver = self.new_driver(limits=Limits(call_seconds=0.05, operation_seconds=0.05))
        result = driver.start('dev-server', CLAIM)
        self.assertEqual(result.state, 'unknown')
        self.assertEqual(result.reason, 'operation_deadline')
        self.assertFalse(result.resource_clear)
        self.assert_no_effects()

    def test_manager_crash_before_create_preserves_unresolved_claim(self):
        class ManagerCrash(BaseException):
            pass
        def crash(operation, selector, adapter):
            if operation == 'create':
                raise ManagerCrash()
        self.adapter.on_call = crash
        with self.assertRaises(ManagerCrash):
            self.driver.start('dev-server', CLAIM)
        self.adapter.on_call = None
        restarted = self.new_driver()
        result = restarted.reconcile('dev-server', CLAIM)
        self.assertEqual(result.state, 'unknown')
        self.assertEqual(result.uncertainty, 'create')
        self.assertFalse(result.resource_clear)
        self.assertEqual(restarted.start('dev-server', NEXT).state, 'conflict')
        self.assertEqual(self.calls('start'), [])

    def test_profile_claim_limits_and_cross_profile_data_validation(self):
        changes = ({'image_id': 'image:latest'}, {'endpoint': 'tcp://remote:2375'},
                   {'bridge_path': '/tmp/../account'}, {'bridge_path': '/tmp/path,mount'},
                   {'bridge_path': '/var/run/docker.sock\n'}, {'target_id': '--host'},
                   {'map_name': 'gm_construct;quit'}, {'gamemode': 'other'},
                   {'environment': 'production'}, {'cpus': True}, {'cpus': 8},
                   {'memory_bytes': 4 * 1024 ** 3}, {'pids': 0}, {'session_seconds': 301},
                   {'stop_seconds': 0}, {'source_revision': 'working-tree'})
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                replace(self.profile, **change)
        for change in ({'attempt': True}, {'attempt': 0}, {'job_id': 'not-uuid'},
                       {'fencing_token': 'x' * 129}, {'instance_id': '../generation'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                replace(CLAIM, **change)
        for change in ({'call_seconds': float('nan')}, {'operation_seconds': float('inf')},
                       {'stdout_bytes': 999999999}, {'stderr_bytes': True}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                Limits(**change)
        with self.assertRaises(ValueError):
            self.new_driver(profiles=(self.profile, replace(self.profile, profile_id='staging', environment='staging')))
        with self.assertRaises(ValueError):
            self.new_driver(profiles=(self.profile, replace(self.profile, profile_id='staging',
                            data_volume='data-staging', install_volume='copied-install')))
        with self.assertRaises(ValueError):
            self.new_driver(profiles=(self.profile,) * 9)
        self.assert_no_effects()


class DockerContract(LifecycleContract, Fixture):
    docker = True

    def test_fixed_cli_config_environment_and_create_privileges(self):
        hostile = {key: 'hostile-account-context' for key in (
            'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY',
            'DOCKER_CERT_PATH', 'DOCKER_API_VERSION', 'DOCKER_ARBITRARY_FUTURE',
            'BUILDX_BUILDER', 'BUILDX_CONFIG', 'BUILDX_ARBITRARY_FUTURE',
            'BUILDKIT_HOST', 'BUILDKIT_ARBITRARY_FUTURE')}
        hostile['VIBEMOD_KEEP'] = 'preserved'
        with patch.dict(os.environ, hostile):
            result = self.driver.start('dev-server', CLAIM)
            self.assertEqual(result.state, 'running')
            self.driver.stop('dev-server', CLAIM, result.identity, retire=True)
        calls = [json.loads(line) for line in (self.root / 'calls.jsonl').read_text().splitlines()]
        self.assertEqual(len({call['config'] for call in calls}), len(calls))
        for call in calls:
            self.assertFalse(Path(call['config']).exists())
            self.assertEqual(call['keep'], 'preserved')
            self.assertNotEqual(call['config'], hostile['DOCKER_CONFIG'])
        create = self.calls('create')[0]
        for flag in ('--read-only', '--init', '--cap-drop', '--memory', '--memory-swap',
                     '--pids-limit', '--network', '--security-opt', '--pull', '--restart'):
            self.assertIn(flag, create)
        self.assertIn('never', create)
        self.assertIn('no-new-privileges', create)
        self.assertIn('10000:10000', create)
        self.assertEqual(create[create.index('--name') + 1], self.profile.container_name)
        mounts = [create[index + 1] for index, value in enumerate(create) if value == '--mount']
        self.assertEqual(len(mounts), 3)
        self.assertTrue(mounts[-1].endswith(',readonly'))
        for forbidden in ('--privileged', '--publish', '--interactive', '--tty', '--entrypoint', '--device'):
            self.assertNotIn(forbidden, create)
        self.assertNotIn('docker.sock', ' '.join(create))
        self.assertNotIn('sqlite', ' '.join(create))
        self.assertEqual(self.calls('start')[0][-1], result.identity.container_id)
        self.assertEqual(self.calls('rm')[0][-1], result.identity.container_id)

    def test_daemon_permission_and_misleading_not_found_are_not_absence(self):
        for error in ('permission denied', 'Cannot connect to the Docker daemon',
                      'Error response from daemon: No such container: other-target',
                      f'Error response from daemon: No such container: {self.profile.container_name}\npermission denied',
                      f'error response from daemon: no such container: {self.profile.container_name}'):
            self.behavior('inspect', 'error', error=error)
            result = self.driver.reconcile('dev-server', CLAIM)
            self.assertEqual(result.state, 'unknown')
            self.assertFalse(result.resource_clear)
        self.assert_no_effects()

    def test_json_depth_nodes_duplicate_utf8_and_shape_are_bounded(self):
        cases = ('[' * 20 + '0' + ']' * 20, '[{"Id":1,"Id":2}]', '{}', '[]',
                 '[' + ','.join('0' for _ in range(5000)) + ']', '[NaN]', '[1e999]',
                 '[{"Config":{"Labels":[]}}]')
        for output in cases:
            self.behavior('inspect', 'raw', output=output)
            result = self.driver.inspect('dev-server', CLAIM)
            self.assertEqual(result.state, 'unknown', output[:80])
            self.assertFalse(result.resource_clear)
        self.behavior('inspect', 'raw_bytes', output='5bff5d')
        self.assertEqual(self.driver.inspect('dev-server', CLAIM).state, 'unknown')
        self.assert_no_effects()

    def test_container_labels_and_launch_identity_have_independent_bounds(self):
        started = self.driver.start('dev-server', CLAIM)
        baseline = self.state()
        invalid = ({'x' + str(i): 'v' for i in range(65)},
                   {'io.vibemod.owner': 'x' * 257}, {'x' * 129: 'value'})
        for labels in invalid:
            self.save(json.loads(json.dumps(baseline)))
            self.change_container(started.identity.container_id, labels=labels)
            result = self.driver.stop('dev-server', CLAIM, started.identity, retire=True)
            self.assertEqual(result.state, 'unknown')
            self.assertFalse(result.resource_clear)
        for key in baseline['containers'][started.identity.container_id]['Config']['Labels']:
            state = json.loads(json.dumps(baseline))
            state['containers'][started.identity.container_id]['Config']['Labels'][key] = 'wrong'
            self.save(state)
            self.assertEqual(self.driver.stop('dev-server', CLAIM, started.identity).state, 'conflict')
        self.assertEqual(self.calls('stop'), [])
        self.assertEqual(self.calls('rm'), [])

    def test_stdout_and_stderr_limits_kill_reap_and_cleanup(self):
        self.driver = self.new_driver(limits=Limits(call_seconds=0.3, operation_seconds=2,
                                                   stdout_bytes=1024, stderr_bytes=512))
        for action in ('stdout_limit', 'stderr_limit'):
            self.behavior('inspect', action)
            result = self.driver.inspect('dev-server', CLAIM)
            self.assertEqual(result.reason, 'docker_output_limit')
            self.assertFalse(result.resource_clear)
        for line in (self.root / 'calls.jsonl').read_text().splitlines():
            call = json.loads(line)
            self.assertFalse(Path(call['config']).exists())
            with self.assertRaises(ProcessLookupError):
                os.kill(call['pid'], 0)

    def test_timeout_does_not_become_missing_and_cli_is_reaped(self):
        self.driver = self.new_driver(limits=Limits(call_seconds=0.1, operation_seconds=1))
        self.behavior('inspect', 'timeout')
        before = time.monotonic()
        result = self.driver.inspect('dev-server', CLAIM)
        self.assertEqual(result.reason, 'docker_timeout')
        self.assertFalse(result.resource_clear)
        self.assertLess(time.monotonic() - before, 1)
        call = json.loads((self.root / 'calls.jsonl').read_text().splitlines()[-1])
        with self.assertRaises(ProcessLookupError):
            os.kill(call['pid'], 0)
        self.assertFalse(Path(call['config']).exists())

    def test_unknown_create_retains_claim_after_restart_until_exact_reconcile(self):
        self.driver = self.new_driver(limits=Limits(call_seconds=0.15, operation_seconds=4))
        self.behavior('create', 'create_then_timeout')
        result = self.driver.start('dev-server', CLAIM)
        self.assertEqual(result.state, 'unknown')
        self.assertFalse(result.resource_clear)
        self.assertEqual(self.calls('start'), [])
        restarted = self.new_driver()
        exact = restarted.reconcile('dev-server', CLAIM)
        self.assertEqual(exact.state, 'created')
        self.assertIsNotNone(exact.identity)
        self.assertEqual(restarted.start('dev-server', CLAIM, exact.identity).state, 'running')
        self.assertEqual(len(self.calls('create')), 1)

    def test_late_create_cannot_run_or_admit_new_generation(self):
        self.driver = self.new_driver(limits=Limits(call_seconds=0.15, operation_seconds=4))
        self.behavior('create', 'late_create')
        self.assertEqual(self.driver.start('dev-server', CLAIM).state, 'unknown')
        restarted = self.new_driver()
        result = restarted.reconcile('dev-server', CLAIM)
        self.assertEqual(result.state, 'unknown')
        self.assertEqual(result.uncertainty, 'create')
        self.assertFalse(result.resource_clear)
        self.assertEqual(restarted.start('dev-server', NEXT).state, 'conflict')
        state = self.state()
        pending = state.pop('pending')['container']
        state['containers'][pending['Id']] = pending
        self.save(state)
        self.permissions = lambda request: request.claim == NEXT or request.action != 'start'
        self.assertEqual(restarted.start('dev-server', CLAIM).state, 'denied')
        old = restarted.reconcile('dev-server', CLAIM)
        self.assertEqual(old.state, 'created')
        self.assertEqual(self.calls('start'), [])
        self.assertTrue(restarted.stop('dev-server', CLAIM, old.identity, retire=True).resource_clear)
        self.assertEqual(restarted.start('dev-server', NEXT).state, 'running')

    def test_late_start_cannot_start_replacement_by_reused_name(self):
        self.driver = self.new_driver(limits=Limits(call_seconds=0.15, operation_seconds=4))
        self.behavior('start', 'late_start')
        initial = self.driver.start('dev-server', CLAIM)
        self.assertEqual(initial.state, 'unknown')
        old_id = initial.identity.container_id
        restarted = self.new_driver()
        uncertain = restarted.reconcile('dev-server', CLAIM, initial.identity)
        self.assertEqual(uncertain.state, 'created')
        self.assertEqual(uncertain.uncertainty, 'start')
        self.assertFalse(uncertain.resource_clear)
        self.assertEqual(restarted.start('dev-server', NEXT).state, 'conflict')
        self.assertTrue(restarted.stop('dev-server', CLAIM, initial.identity, retire=True).resource_clear)
        self.permissions = lambda request: not (request.claim == NEXT and request.phase == 'start')
        new = restarted.start('dev-server', NEXT)
        self.assertEqual(new.state, 'denied')
        self.assertNotEqual(new.identity.container_id, old_id)
        state = self.state()
        pending = state.pop('pending')
        self.assertEqual(pending['container_id'], old_id)
        self.assertNotIn(old_id, state['containers'])
        # Delivering the queued request by its original full ID finds no object.
        for container in state['containers'].values():
            if container['Id'] == pending['container_id']:
                container['State'] = {'Running': True, 'Status': 'running'}
        self.save(state)
        self.permissions = lambda request: True
        self.assertEqual(restarted.stop('dev-server', CLAIM, initial.identity).state, 'conflict')
        self.assertEqual(restarted.inspect('dev-server', NEXT, new.identity).state, 'created')
        self.assertEqual(restarted.start('dev-server', NEXT, new.identity).state, 'running')
        self.assertTrue(all(call[-1] in (old_id, new.identity.container_id) for call in self.calls('start')))

    def test_uncertain_completed_start_does_not_release_after_ordinary_stop(self):
        self.driver = self.new_driver(limits=Limits(call_seconds=0.15, operation_seconds=4))
        self.behavior('start', 'effect_then_timeout')
        result = self.driver.start('dev-server', CLAIM)
        self.assertEqual(result.state, 'unknown')
        restarted = self.new_driver()
        observed = restarted.reconcile('dev-server', CLAIM, result.identity)
        self.assertEqual(observed.state, 'running')
        self.assertEqual(observed.uncertainty, 'start')
        stopped = restarted.stop('dev-server', CLAIM, result.identity)
        self.assertEqual(stopped.state, 'stopped')
        self.assertFalse(stopped.resource_clear)
        self.assertEqual(stopped.uncertainty, 'start')
        self.assertTrue(restarted.stop('dev-server', CLAIM, result.identity, retire=True).resource_clear)

    def test_uncertain_stop_and_retire_reconcile_by_exact_identity(self):
        started = self.driver.start('dev-server', CLAIM)
        self.driver = self.new_driver(limits=Limits(call_seconds=0.15, operation_seconds=4))
        self.behavior('stop', 'effect_then_timeout')
        self.assertFalse(self.driver.stop('dev-server', CLAIM, started.identity).resource_clear)
        restarted = self.new_driver()
        stopped = restarted.reconcile('dev-server', CLAIM, started.identity)
        self.assertEqual(stopped.state, 'stopped')
        self.assertTrue(stopped.resource_clear)
        self.behavior('rm', 'effect_then_timeout')
        self.assertFalse(self.driver.stop('dev-server', CLAIM, started.identity, retire=True).resource_clear)
        gone = self.new_driver().reconcile('dev-server', CLAIM, started.identity)
        self.assertEqual(gone.state, 'absent')
        self.assertTrue(gone.resource_clear)

    def test_preflight_rejects_foreign_volumes_images_network_and_bridge(self):
        baseline = self.state()
        cases = ('missing-image', 'image-label', 'entrypoint', 'data-profile', 'volume-driver',
                 'volume-options', 'egress-network', 'foreign-network', 'bridge-link')
        for case in cases:
            state = json.loads(json.dumps(baseline))
            if case == 'missing-image':
                state['images'] = {}
            elif case == 'image-label':
                state['images'][self.profile.image_id]['Config']['Labels'] = {}
            elif case == 'entrypoint':
                state['images'][self.profile.image_id]['Config']['Entrypoint'] = ['/bin/sh']
            elif case == 'data-profile':
                state['volumes']['data-dev']['Labels']['io.vibemod.profile'] = 'staging'
            elif case == 'volume-driver':
                state['volumes']['shared-install']['Driver'] = 'remote'
            elif case == 'volume-options':
                state['volumes']['shared-install']['Options'] = {'device': '/host/account'}
            elif case == 'egress-network':
                state['networks']['internal-server']['Internal'] = False
            elif case == 'foreign-network':
                state['networks']['internal-server']['Labels'] = {}
            elif case == 'bridge-link':
                linked = self.root / 'bridge-link'
                linked.symlink_to(self.bridge, target_is_directory=True)
                self.profile = replace(self.profile, bridge_path=str(linked))
                self.driver = self.new_driver()
            self.save(state)
            result = self.driver.start('dev-server', CLAIM)
            self.assertEqual(result.state, 'unknown', case)
            self.assertFalse(result.resource_clear)
        self.assert_no_effects()

    def test_disabled_runner_exits_without_any_adapter_call(self):
        environment = dict(os.environ, PYTHONPATH=str(HERE.parents[1]))
        result = subprocess.run([sys.executable, '-B', '-m', 'manager'], env=environment,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=3)
        self.assertEqual(result.returncode, 2)
        self.assertIn(b'runner disabled', result.stderr)
        self.assertEqual(self.calls('inspect'), [])
        self.assert_no_effects()


if __name__ == '__main__':
    unittest.main()
