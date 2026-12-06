#!/usr/bin/env python3
"""Container-side M0 commands. Game and SteamCMD never enter the image."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import time

ROOT = Path('/srv/vibemod/install')
GAME = ROOT / 'game'
STEAMCMD = ROOT / 'steamcmd'
MANIFEST = GAME / 'steamapps/appmanifest_4020.acf'
CANDIDATES = ('bin/linux64/srcds', 'srcds_linux64', 'srcds_linux')


def fail(message):
    raise SystemExit(message)


def elf(path):
    if not path.is_file() or path.is_symlink():
        return None
    with path.open('rb') as stream:
        header = stream.read(20)
    if len(header) != 20 or header[:4] != b'\x7fELF' or header[5] != 1:
        return None
    machine = int.from_bytes(header[18:20], 'little')
    return {3: 'x86', 62: 'x86_64'}.get(machine)


def manifest():
    if not MANIFEST.is_file() or MANIFEST.is_symlink():
        fail('Missing plain appmanifest_4020.acf; no install readiness claimed')
    text = MANIFEST.read_text()
    fields = dict(re.findall(r'"([^"\n]+)"\s+"([^"\n]*)"', text))
    if fields.get('appid') != '4020':
        fail('Import/installation must identify dedicated app 4020')
    return {key: fields.get(key) for key in ('appid', 'buildid', 'StateFlags', 'BetaKey', 'LastUpdated')}


def library_environment():
    environment = os.environ.copy()
    environment['LD_LIBRARY_PATH'] = ':'.join(str(GAME / p) for p in ('bin/linux64', 'bin', 'garrysmod/bin'))
    return environment


def inspect():
    identity = manifest()
    environment = library_environment()
    identity['ld_library_path'] = environment['LD_LIBRARY_PATH']
    identity['manifest_sha256'] = hashlib.sha256(MANIFEST.read_bytes()).hexdigest()
    identity['steam_inf'] = (GAME / 'garrysmod/steam.inf').read_text()
    identity['executables'] = []
    for relative in CANDIDATES:
        path = GAME / relative
        architecture = elf(path)
        if architecture:
            result = subprocess.run(['ldd', str(path)], text=True, capture_output=True, env=environment)
            identity['executables'].append({'path': relative, 'architecture': architecture,
                'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'ldd_exit_code': result.returncode,
                'ldd': result.stdout + result.stderr})
    identity['launcher_files'] = [str(p.relative_to(GAME)) for p in GAME.glob('srcds*') if p.is_file()]
    print(json.dumps(identity, indent=2), flush=True)
    return identity


def install(args):
    if not args.allow_steam_network:
        fail('Install requires --allow-steam-network; inspect/start never download')
    STEAMCMD.mkdir(parents=True, exist_ok=True)
    archive = STEAMCMD / 'steamcmd_linux.tar.gz'
    if not (STEAMCMD / 'steamcmd.sh').exists():
        subprocess.run(['curl', '--fail', '--location', '--retry', '2', '--connect-timeout', '20',
            '--max-time', '180', '--proto', '=https', '--tlsv1.2', '-o', str(archive),
            'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz'], check=True)
        with tarfile.open(archive) as bundle:
            for item in bundle.getmembers():
                target = (STEAMCMD / item.name).resolve()
                if not target.is_relative_to(STEAMCMD.resolve()) or not (item.isfile() or item.isdir()):
                    fail('Unsafe SteamCMD archive member')
            bundle.extractall(STEAMCMD)
    command = [str(STEAMCMD / 'steamcmd.sh'), '+@ShutdownOnFailedCommand', '1',
        '+@NoPromptForPassword', '1', '+@sSteamCmdForcePlatformType', 'linux',
        '+force_install_dir', str(GAME), '+login', 'anonymous',
        '+app_update', '4020', '-beta', 'public', 'validate', '+quit']
    print('STEAMCMD_ARGV ' + json.dumps(command), flush=True)
    subprocess.run(command, check=True)
    inspect()


def import_game(source=None):
    source = Path('/import') if source is None else source
    import_manifest = source / 'steamapps/appmanifest_4020.acf'
    text = import_manifest.read_text()
    if not re.search(r'"appid"\s+"4020"', text):
        fail('Only a prepared app4020 server export can be imported')
    if MANIFEST.exists() or any(GAME.iterdir()):
        # The image has only an empty DATA mountpoint before first install.
        entries = list(GAME.iterdir())
        if entries != [GAME / 'garrysmod'] or list((GAME / 'garrysmod').iterdir()) != [GAME / 'garrysmod/data'] or any((GAME / 'garrysmod/data').iterdir()):
            fail('Import destination is not empty; refusing merge/overwrite')
    allowed = {'bin', 'garrysmod', 'platform', 'hl2', 'srcds_run', 'srcds_linux',
        'srcds_linux64', 'steamclient.so', 'steam_appid.txt', 'linux64', 'linux32'}
    excluded = {'data', 'cfg', 'addons', 'cache', 'logs', 'download', 'downloads', 'downloadlists'}
    for name in sorted(allowed):
        path = source / name
        if not path.exists():
            continue
        paths = [path] + (list(path.rglob('*')) if path.is_dir() else [])
        if any(p.is_symlink() or not (p.is_dir() or p.is_file()) for p in paths):
            fail('Prepared import must contain plain files/directories, no symlinks/devices')
        if path.is_dir():
            def ignore(directory, names):
                return excluded.intersection(names) if Path(directory) == source / 'garrysmod' else set()
            shutil.copytree(path, GAME / name, dirs_exist_ok=True, ignore=ignore)
        else:
            shutil.copy2(path, GAME / name)
    MANIFEST.parent.mkdir(exist_ok=True)
    shutil.copy2(import_manifest, MANIFEST)
    inspect()


def start(args):
    identity = inspect()
    if identity.get('StateFlags') != '4':
        fail('Steam manifest is not fully installed (StateFlags must equal 4)')
    binaries = identity['executables']
    if not binaries:
        fail('No supported actual native Linux ELF launcher; inspect installed files')
    executable = binaries[0]['path']
    if not (GAME / 'garrysmod/maps' / (args.map + '.bsp')).is_file():
        fail('Requested map BSP is absent')
    if not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', args.generation):
        fail('Invalid generation token')
    config_path = GAME / 'garrysmod/data/vibemod/dev/config.json'
    if args.bridge_smoke:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(json.dumps({'enabled': True, 'environment': args.profile,
            'project_id': 'srcds-m0', 'target_id': 'local-srcds-' + args.profile,
            'task_id': 'server-feasibility', 'run_id': args.generation,
            'instance_generation': args.generation, 'source_revision': args.source_revision,
            'authorized_dev_steamids': []}))
    elif config_path.exists():
        fail('Existing bridge config requires explicit --bridge-smoke for this DATA volume')
    for arch in ('32', '64'):
        library = STEAMCMD / ('linux' + arch) / 'steamclient.so'
        if library.exists():
            directory = Path.home() / '.steam' / ('sdk' + arch)
            directory.mkdir(parents=True, exist_ok=True)
            link = directory / 'steamclient.so'
            if not link.exists():
                link.symlink_to(library)
    cfg = GAME / 'garrysmod/cfg/vibemod_m0.cfg'
    cfg.parent.mkdir(parents=True, exist_ok=True)
    if cfg.is_symlink():
        fail('Refusing symlink at owned M0 config path')
    cfg.write_text(Path('/opt/vibemod/server.cfg').read_text())
    os.environ['LD_LIBRARY_PATH'] = identity['ld_library_path']
    command = [str(GAME / executable), '-game', 'garrysmod', '-console', '-norestart',
        '-noconclr', '-nohltv', '-port', '27015', '+maxplayers', '2',
        '+gamemode', 'sandbox', '+exec', 'vibemod_m0.cfg', '+map', args.map]
    print('VIBEMOD_LAUNCH ' + json.dumps({'cwd': str(GAME), 'argv': command,
        'ld_library_path': os.environ['LD_LIBRARY_PATH'], 'generation': args.generation,
        'source_revision': args.source_revision, 'at': time.time()}), flush=True)
    os.chdir(GAME)
    os.execv(command[0], command)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    setup = commands.add_parser('install')
    setup.add_argument('--allow-steam-network', action='store_true')
    commands.add_parser('inspect')
    commands.add_parser('import')
    run = commands.add_parser('start')
    run.add_argument('--profile', choices=('dev', 'staging'), required=True)
    run.add_argument('--generation', required=True)
    run.add_argument('--source-revision', required=True)
    run.add_argument('--map', default='gm_construct', choices=('gm_construct', 'gm_flatgrass'))
    run.add_argument('--bridge-smoke', action='store_true')
    args = parser.parse_args()
    {'install': lambda: install(args), 'inspect': inspect, 'import': import_game,
        'start': lambda: start(args)}[args.command]()


if __name__ == '__main__':
    main()
