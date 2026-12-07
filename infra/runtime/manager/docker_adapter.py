"""Fixed local Docker CLI adapter. No shell, build, download, exec, or console."""
from contextlib import contextmanager
import os
from pathlib import Path
import selectors
import signal
import stat
import subprocess
import tempfile
import time

from .driver import (
    AdapterFailure, CONTAINER_ID, ENDPOINT, IMAGE_ID, _Container, _directory,
    _json, _labels, _path, _text,
)


class DockerAdapter:
    def __init__(self, executable='/usr/bin/docker'):
        self._executable = str(_path(executable))

    @contextmanager
    def _cli(self, arguments):
        environment = {key: value for key, value in os.environ.items()
                       if not key.startswith(('DOCKER_', 'BUILDKIT_', 'BUILDX_'))}
        with tempfile.TemporaryDirectory(prefix='vibemod-manager-docker-') as directory:
            os.chmod(directory, 0o700)
            descriptor = os.open(str(Path(directory) / 'config.json'),
                                 os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC, 0o600)
            try:
                os.write(descriptor, b'{}')
            finally:
                os.close(descriptor)
            # --config and HOME both avoid account/context/credential discovery.
            environment.update({'HOME': directory, 'LC_ALL': 'C', 'LANG': 'C'})
            yield [self._executable, '--host', ENDPOINT, '--config', directory, *arguments], environment

    def _call(self, arguments, budget):
        timeout = budget.remaining()
        limits = budget.limits
        with self._cli(arguments) as (command, environment):
            child = None
            completed = False
            streams = selectors.DefaultSelector()
            stdout, stderr = bytearray(), bytearray()
            deadline = time.monotonic() + timeout
            try:
                child = subprocess.Popen(command, stdin=subprocess.DEVNULL,
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         env=environment, close_fds=True, start_new_session=True)
                for stream, buffer, maximum in ((child.stdout, stdout, limits.stdout_bytes),
                                                (child.stderr, stderr, limits.stderr_bytes)):
                    os.set_blocking(stream.fileno(), False)
                    streams.register(stream, selectors.EVENT_READ, (buffer, maximum))
                while streams.get_map() or child.poll() is None:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise AdapterFailure('docker_timeout')
                    for key, _ in streams.select(min(remaining, 0.05)):
                        buffer, maximum = key.data
                        chunk = os.read(key.fileobj.fileno(), min(8192, maximum - len(buffer) + 1))
                        if not chunk:
                            streams.unregister(key.fileobj)
                        else:
                            buffer.extend(chunk)
                            if len(buffer) > maximum:
                                raise AdapterFailure('docker_output_limit')
                child.wait(timeout=max(0.001, deadline - time.monotonic()))
                completed = True
                return child.returncode, bytes(stdout), bytes(stderr)
            except subprocess.TimeoutExpired:
                raise AdapterFailure('docker_timeout') from None
            except OSError:
                raise AdapterFailure('docker_unavailable') from None
            finally:
                streams.close()
                if child is not None:
                    # A helper's descendants must not retain pipe FDs or continue
                    # after the CLI deadline. Docker daemon work can still be queued.
                    try:
                        if not completed:
                            try:
                                os.killpg(child.pid, signal.SIGKILL)
                            except ProcessLookupError:
                                pass
                        child.wait(timeout=1)
                    except (OSError, subprocess.TimeoutExpired):
                        raise AdapterFailure('docker_client_cleanup_unknown') from None
                    finally:
                        child.stdout.close()
                        child.stderr.close()

    def _inspect(self, kind, selector, budget):
        code, output, errors = self._call([kind, 'inspect', selector], budget)
        if code:
            missing = f'Error response from daemon: No such {kind}: {selector}'.encode()
            if kind == 'network':
                missing = f'Error response from daemon: network {selector} not found'.encode()
            if kind == 'volume':
                missing = f'Error response from daemon: get {selector}: no such volume'.encode()
            if code == 1 and errors.strip() == missing and output.strip() in (b'', b'[]'):
                return None
            raise AdapterFailure('docker_inspect_failed')
        if errors.strip():
            raise AdapterFailure('docker_inspect_diagnostic')
        try:
            values = _json(output, max_bytes=budget.limits.stdout_bytes)
            if not isinstance(values, list) or len(values) != 1 or not isinstance(values[0], dict):
                raise ValueError('one inspected object required')
            return values[0]
        except (ValueError, RecursionError):
            raise AdapterFailure('docker_invalid_json') from None

    def inspect(self, selector, budget):
        value = self._inspect('container', selector, budget)
        if value is None:
            return None
        try:
            identifier = _text(value['Id'], CONTAINER_ID, 'container ID')
            name = value['Name']
            if not isinstance(name, str) or not name.startswith('/') or len(name) > 128:
                raise ValueError('invalid inspected name')
            image = _text(value['Image'], IMAGE_ID, 'image ID')
            labels = value['Config']['Labels']
            command = value['Config']['Cmd']
            state = value['State']
            if not isinstance(labels, dict) or len(labels) > 64:
                raise ValueError('bounded labels required')
            if any(not isinstance(k, str) or not isinstance(v, str) or len(k.encode()) > 128 or len(v.encode()) > 256
                   for k, v in labels.items()):
                raise ValueError('invalid labels')
            if not isinstance(command, list) or len(command) > 24 or any(not isinstance(v, str) or len(v) > 256 for v in command):
                raise ValueError('bounded launch command required')
            if not isinstance(state, dict) or type(state.get('Running')) is not bool:
                raise ValueError('invalid state')
            status = state.get('Status')
            if status not in ('created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead'):
                raise ValueError('unsupported state')
            if state['Running'] != (status in ('running', 'paused', 'restarting')):
                raise ValueError('inconsistent running state')
            return _Container(identifier, name[1:], image, labels, status, tuple(command))
        except (KeyError, TypeError, ValueError):
            raise AdapterFailure('docker_invalid_container') from None

    def preflight(self, profile, budget):
        image = self._inspect('image', profile.image_id, budget)
        if image is None or image.get('Id') != profile.image_id:
            raise AdapterFailure('configured_image_unavailable')
        configuration = image.get('Config')
        if not isinstance(configuration, dict) or not isinstance(configuration.get('Labels'), dict) or configuration['Labels'].get('io.vibemod.owner') != profile.provision_owner:
            raise AdapterFailure('configured_image_not_owned')
        if configuration.get('Entrypoint') != ['python3', '/opt/vibemod/entrypoint.py'] or configuration.get('User') != '10000:10000':
            raise AdapterFailure('unsupported_entrypoint')
        for name, environment in ((profile.install_volume, None), (profile.data_volume, profile.environment)):
            volume = self._inspect('volume', name, budget)
            labels = volume.get('Labels') if volume else None
            if not isinstance(labels, dict) or labels.get('io.vibemod.owner') != profile.provision_owner:
                raise AdapterFailure('configured_volume_not_owned')
            if volume.get('Name') != name or volume.get('Driver') != 'local' or volume.get('Options') not in (None, {}):
                raise AdapterFailure('configured_volume_not_plain_local')
            if environment and labels.get('io.vibemod.profile') != environment:
                raise AdapterFailure('data_profile_mismatch')
        network = self._inspect('network', profile.network, budget)
        if not network or network.get('Name') != profile.network or network.get('Internal') is not True or network.get('Driver') != 'bridge' or not isinstance(network.get('Labels'), dict) or network['Labels'].get('io.vibemod.owner') != profile.provision_owner:
            raise AdapterFailure('configured_network_not_internal_owned')
        try:
            directory = _directory(profile.bridge_path)
            try:
                lua = os.open('lua', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
                try:
                    autorun = os.open('autorun', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=lua)
                    try:
                        value = os.stat('vibemod_dev.lua', dir_fd=autorun, follow_symlinks=False)
                        if not stat.S_ISREG(value.st_mode):
                            raise OSError('bridge autorun is not plain')
                    finally:
                        os.close(autorun)
                finally:
                    os.close(lua)
            finally:
                os.close(directory)
        except OSError:
            raise AdapterFailure('configured_bridge_not_plain') from None

    def create(self, profile, claim, budget):
        arguments = ['container', 'create', '--pull', 'never', '--name', profile.container_name]
        for key, value in sorted(_labels(profile, claim).items()):
            arguments += ['--label', key + '=' + value]
        arguments += [
            '--init', '--user', '10000:10000', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges', '--cpus', str(profile.cpus),
            '--memory', str(profile.memory_bytes), '--memory-swap', str(profile.memory_bytes),
            '--pids-limit', str(profile.pids), '--stop-timeout', str(profile.stop_seconds),
            '--restart', 'no', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m',
            '--log-driver', 'local', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2',
            '--network', profile.network,
            '--mount', f'type=volume,src={profile.install_volume},dst=/srv/vibemod/install,volume-nocopy',
            '--mount', f'type=volume,src={profile.data_volume},dst=/srv/vibemod/install/game/garrysmod/data,volume-nocopy',
            '--mount', f'type=bind,src={profile.bridge_path},dst=/srv/vibemod/install/game/garrysmod/addons/vibemod_dev,readonly',
            profile.image_id, *profile.command(claim),
        ]
        code, output, errors = self._call(arguments, budget)
        if code or errors.strip():
            raise AdapterFailure('docker_create_uncertain')
        try:
            return _text(output.strip().decode('ascii'), CONTAINER_ID, 'created exact ID')
        except (ValueError, UnicodeError):
            raise AdapterFailure('docker_create_invalid_identity') from None

    def _effect(self, arguments, budget):
        code, _, errors = self._call(arguments, budget)
        if code or errors.strip():
            raise AdapterFailure('docker_effect_uncertain')

    def start(self, container_id, budget):
        _text(container_id, CONTAINER_ID, 'exact container ID')
        self._effect(['container', 'start', container_id], budget)

    def stop(self, container_id, seconds, budget):
        _text(container_id, CONTAINER_ID, 'exact container ID')
        self._effect(['container', 'stop', '--time', str(seconds), container_id], budget)

    def retire(self, container_id, budget):
        _text(container_id, CONTAINER_ID, 'exact container ID')
        self._effect(['container', 'rm', container_id], budget)
