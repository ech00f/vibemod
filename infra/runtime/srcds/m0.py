#!/usr/bin/env python3
"""Opt-in M0 SRCDS probe, not a runtime manager. Run --help before provisioning."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import pty
import shutil
import subprocess
import tempfile
import time
import tty

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
OWNER = 'srcds-m0'
LABEL = 'io.vibemod.owner'
IMAGE = 'vibemod-srcds:m0'
INSTALL = 'vibemod-srcds-m0-install'
NETWORK = 'vibemod-srcds-m0-local'
CONTAINER = 'vibemod-srcds-m0-server'
BOOTSTRAP = 'vibemod-srcds-m0-bootstrap'
GIB = 1024 ** 3


@contextmanager
def docker_cli(*args):
    environment = {key: value for key, value in os.environ.items()
        if not key.startswith(('DOCKER_', 'BUILDX_', 'BUILDKIT_'))}
    environment['DOCKER_BUILDKIT'] = '1'
    # Empty CLI config avoids reading or rewriting personal contexts/credentials.
    with tempfile.TemporaryDirectory(prefix='vibemod-srcds-docker-') as config:
        yield (['docker', '--config', config, '--host', 'unix:///var/run/docker.sock',
            *map(str, args)], environment)


def docker(*args, capture=False, check=True):
    with docker_cli(*args) as (command, environment):
        result = subprocess.run(command, text=True, env=environment,
            stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None)
    if check and result.returncode:
        raise SystemExit(result.stderr if capture else result.returncode)
    return result


def object_info(kind, name):
    result = docker(kind, 'inspect', name, capture=True, check=False)
    if result.returncode:
        missing = {
            'container': f'No such container: {name}',
            'image': f'No such image: {name}',
            'volume': f'get {name}: no such volume',
            'network': f'network {name} not found',
        }
        expected = 'Error response from daemon: ' + missing[kind]
        if result.stderr.strip().lower() != expected.lower():
            raise SystemExit(result.stderr)
        return None
    value = json.loads(result.stdout)[0]
    labels = value.get('Labels') or value.get('Config', {}).get('Labels') or {}
    if labels.get(LABEL) != OWNER:
        raise SystemExit(f'Refusing non-owned {kind} {name}')
    return value


def disk_budget(required_gib):
    root = docker('info', '--format', '{{.DockerRootDir}}', capture=True).stdout.strip()
    if not Path(root).is_absolute() or not Path(root).is_dir():
        raise SystemExit('Docker root is not a locally measurable absolute directory')
    available = shutil.disk_usage(root).free
    print(json.dumps({'docker_root': root, 'available_bytes': available,
        'required_free_bytes': required_gib * GIB}), flush=True)
    if available < required_gib * GIB:
        raise SystemExit(f'Refusing operation: need at least {required_gib} GiB free on Docker filesystem')
    return root


def volume(name, profile=None):
    previous = object_info('volume', name)
    if previous is not None:
        if profile and (previous.get('Labels') or {}).get('io.vibemod.profile') != profile:
            raise SystemExit(f'Refusing volume {name} with missing/mismatched profile label')
        return
    labels = ['--label', f'{LABEL}={OWNER}']
    if profile:
        labels += ['--label', f'io.vibemod.profile={profile}']
    docker('volume', 'create', *labels, name)


def build():
    object_info('image', IMAGE)
    disk_budget(2)
    docker('build', '--builder', 'default', '--label', f'{LABEL}={OWNER}', '--tag', IMAGE, HERE)


def image():
    if object_info('image', IMAGE) is None:
        raise SystemExit('Build the dependency image first')


def remove_stopped(name):
    previous = object_info('container', name)
    if previous:
        if previous['State']['Running']:
            raise SystemExit(f'Owned container {name} is already running; stop it explicitly')
        # Fixed Docker object name and owner label checked immediately before removal.
        docker('container', 'rm', name)


def common(name, memory='1536m'):
    return ['--name', name, '--label', f'{LABEL}={OWNER}', '--init',
        '--user', '10000:10000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--cpus', '2', '--memory', memory, '--memory-swap', memory, '--pids-limit', '256',
        '--log-driver', 'local', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2',
        '--stop-timeout', '15', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m',
        '--mount', f'type=volume,src={INSTALL},dst=/srv/vibemod/install']


def provision(args):
    if args.command == 'install' and not args.allow_steam_network:
        raise SystemExit('Refusing network bootstrap without --allow-steam-network')
    source = None
    if args.command == 'import':
        source = Path(args.from_directory).resolve(strict=True)
        if not source.is_dir() or ',' in str(source) or source == Path('/'):
            raise SystemExit('Import needs an explicit prepared server export directory')
        if not args.confirm_prepared_4020_export:
            raise SystemExit('Import requires --confirm-prepared-4020-export')
    root = disk_budget(args.min_free_gib)
    image()
    server = object_info('container', CONTAINER)
    if server and server['State']['Running']:
        raise SystemExit('Stop the owned server before changing its installation')
    volume(INSTALL)
    remove_stopped(BOOTSTRAP)
    options = common(BOOTSTRAP, '1024m')
    if source:
        options += ['--network', 'none', '--mount', f'type=bind,src={source},dst=/import,readonly']
        command = ['import']
    else:
        options += ['--network', 'bridge']
        command = ['install', '--allow-steam-network']
    docker('create', *options, IMAGE, *command)
    with docker_cli('start', '--attach', BOOTSTRAP) as (command, environment):
        child = subprocess.Popen(command, env=environment)
        deadline = time.monotonic() + args.deadline_seconds
        try:
            while child.poll() is None:
                if shutil.disk_usage(root).free < args.abort_free_gib * GIB or time.monotonic() > deadline:
                    docker('stop', BOOTSTRAP)
                    raise SystemExit('Bootstrap stopped at disk reserve/deadline; partial volume retained for reuse')
                try:
                    child.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            if child.poll() is None:
                docker('stop', BOOTSTRAP)
            child.wait()
    state = object_info('container', BOOTSTRAP)['State']
    if child.returncode or state['ExitCode']:
        raise SystemExit(f'Bootstrap failed: attach={child.returncode}, state={state}')


def start(args):
    disk_budget(args.abort_free_gib)
    image()
    if object_info('volume', INSTALL) is None:
        raise SystemExit('No owned installation: explicitly install or import first')
    bootstrap = object_info('container', BOOTSTRAP)
    if bootstrap and bootstrap['State']['Running']:
        raise SystemExit('Bootstrap still running')
    network = object_info('network', NETWORK)
    if network is None:
        docker('network', 'create', '--internal', '--label', f'{LABEL}={OWNER}', NETWORK)
    elif not network.get('Internal'):
        raise SystemExit('Owned runtime network must be internal; refusing egress-enabled network')
    bridge = (REPO / 'bridge/vibemod_dev').resolve(strict=True)
    if not (bridge / 'lua/autorun/vibemod_dev.lua').is_file():
        raise SystemExit('Existing source bridge is absent')
    volume('vibemod-srcds-m0-data-' + args.profile, args.profile)
    remove_stopped(CONTAINER)
    generation = f'{args.profile}-{time.time_ns()}'
    revision = subprocess.run(['git', '-C', str(REPO), 'rev-parse', 'HEAD'],
        text=True, capture_output=True, check=True).stdout.strip()
    options = common(CONTAINER)
    options += ['--network', NETWORK, '--publish', f'127.0.0.1:{args.port}:27015/udp',
        '--publish', f'127.0.0.1:{args.port}:27015/tcp', '--mount',
        f'type=volume,src=vibemod-srcds-m0-data-{args.profile},dst=/srv/vibemod/install/game/garrysmod/data',
        '--mount', f'type=bind,src={bridge},dst=/srv/vibemod/install/game/garrysmod/addons/vibemod_dev,readonly']
    command = ['start', '--profile', args.profile, '--generation', generation,
        '--source-revision', revision, '--map', args.map]
    if args.bridge_smoke:
        options += ['--interactive', '--tty']
        command += ['--bridge-smoke']
    docker('create', *options, IMAGE, *command)
    docker('start', CONTAINER)
    print(json.dumps({'generation': generation, 'source_revision': revision,
        'container': CONTAINER, 'readiness': 'not yet checked', 'client': 'not tested'}))


def smoke():
    previous = object_info('container', CONTAINER)
    if previous is None or not previous['State']['Running']:
        raise SystemExit('No running owned server container')
    config = previous['Config']
    if '--bridge-smoke' not in config.get('Cmd', []) or not config.get('OpenStdin') or not config.get('Tty'):
        raise SystemExit('Console smoke requires bridge opt-in and open stdin with TTY')
    commands = '\n'.join(('vibemod_dev_status', 'vibemod_dev_heartbeat',
        'vibemod_dev_test_error', 'vibemod_dev_flush')) + '\n'
    master, slave = pty.openpty()
    child = None
    try:
        tty.setraw(slave)
        with docker_cli('attach', '--sig-proxy=false', CONTAINER) as (command, environment):
            child = subprocess.Popen(command, env=environment,
                text=True, stdin=slave, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            os.write(master, commands.encode())
            try:
                _, errors = child.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                # Disconnect only the attach client; never proxy its signal into SRCDS.
                child.kill()
                _, errors = child.communicate(timeout=5)
            if child.returncode not in (0, -9):
                raise SystemExit(f'Console attach failed: {errors}')
    finally:
        if child is not None and child.poll() is None:
            child.kill()
            child.wait()
        os.close(master)
        os.close(slave)
    print(json.dumps({'console_commands': 'fixed marker set requested',
        'readiness': 'not checked; inspect generation-matched ready spool batches'}))


def inspect_install():
    image()
    if object_info('volume', INSTALL) is None:
        raise SystemExit('No owned installation')
    docker('run', '--rm', '--label', f'{LABEL}={OWNER}', '--network', 'none',
        '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--memory', '256m', '--pids-limit', '32', '--mount',
        f'type=volume,src={INSTALL},dst=/srv/vibemod/install,readonly', IMAGE, 'inspect')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('build')
    for name in ('install', 'import'):
        setup = commands.add_parser(name)
        setup.add_argument('--allow-steam-network', action='store_true')
        setup.add_argument('--min-free-gib', type=int, default=20)
        setup.add_argument('--abort-free-gib', type=int, default=8)
        setup.add_argument('--deadline-seconds', type=int, default=1800)
        if name == 'import':
            setup.add_argument('--from-directory', required=True)
            setup.add_argument('--confirm-prepared-4020-export', action='store_true')
    run = commands.add_parser('start')
    run.add_argument('--profile', choices=('dev', 'staging'), default='dev')
    run.add_argument('--map', choices=('gm_construct', 'gm_flatgrass'), default='gm_construct')
    run.add_argument('--port', type=int, choices=range(1024, 65536), default=27025, metavar='PORT')
    run.add_argument('--bridge-smoke', action='store_true')
    run.add_argument('--abort-free-gib', type=int, default=8)
    commands.add_parser('smoke')
    commands.add_parser('stop')
    commands.add_parser('logs')
    commands.add_parser('inspect')
    args = parser.parse_args()
    if args.command == 'build':
        build()
    elif args.command in ('install', 'import'):
        if args.abort_free_gib < 4 or args.min_free_gib <= args.abort_free_gib or not 1 <= args.deadline_seconds <= 3600:
            raise SystemExit('Require reserve >=4 GiB, starting budget > reserve, deadline 1..3600 seconds')
        provision(args)
    elif args.command == 'start':
        if args.abort_free_gib < 4:
            raise SystemExit('Require disk reserve >=4 GiB')
        start(args)
    elif args.command == 'smoke':
        smoke()
    elif args.command == 'inspect':
        inspect_install()
    else:
        if object_info('container', CONTAINER) is None:
            raise SystemExit('No owned server container')
        docker('stop' if args.command == 'stop' else 'logs', CONTAINER)


if __name__ == '__main__':
    main()
