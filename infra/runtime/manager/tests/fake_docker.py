#!/usr/bin/env python3
"""Disposable synthetic Docker executable. It never invokes Docker or a game."""
import json
import os
from pathlib import Path
import stat
import sys
import time

root = Path(os.environ['VIBEMOD_TEST_DAEMON'])
arguments = sys.argv[1:]
assert arguments[:2] == ['--host', 'unix:///var/run/docker.sock'], arguments
assert arguments[2] == '--config', arguments
config = Path(arguments[3])
assert stat.S_IMODE(config.stat().st_mode) == 0o700
assert sorted(path.name for path in config.iterdir()) == ['config.json']
assert stat.S_IMODE((config / 'config.json').stat().st_mode) == 0o600
assert (config / 'config.json').read_bytes() == b'{}'
assert os.environ['HOME'] == str(config)
assert not any(key.startswith(('DOCKER_', 'BUILDX_', 'BUILDKIT_')) for key in os.environ)
args = arguments[4:]
with (root / 'calls.jsonl').open('a') as stream:
    stream.write(json.dumps({'args': args, 'config': str(config), 'pid': os.getpid(),
                             'keep': os.environ.get('VIBEMOD_KEEP')}) + '\n')
state_path = root / 'state.json'
state = json.loads(state_path.read_text())


def save():
    state_path.write_text(json.dumps(state))


def missing(kind, name):
    messages = {'container': f'No such container: {name}', 'image': f'No such image: {name}',
                'volume': f'get {name}: no such volume', 'network': f'network {name} not found'}
    print('[]')
    print('Error response from daemon: ' + messages[kind], file=sys.stderr)
    raise SystemExit(1)


kind, operation = args[:2]
selector = args[-1] if operation != 'create' else ''
behavior = None
for item in state.get('behaviors', []):
    if item.get('kind', kind) == kind and item['operation'] == operation and item.get('selector', selector) == selector:
        behavior = item
        state['behaviors'].remove(item)
        save()
        break
if behavior:
    action = behavior['action']
    if action == 'error':
        print(behavior.get('output', ''), end='')
        print(behavior['error'], file=sys.stderr)
        raise SystemExit(behavior.get('code', 1))
    if action in ('raw', 'raw_bytes'):
        sys.stdout.buffer.write(behavior['output'].encode() if action == 'raw' else bytes.fromhex(behavior['output']))
        raise SystemExit(0)
    if action == 'stdout_limit':
        sys.stdout.buffer.write(b'x' * 400000)
        sys.stdout.buffer.flush()
        time.sleep(0.4)
        raise SystemExit(0)
    if action == 'stderr_limit':
        sys.stderr.buffer.write(b'x' * 40000)
        sys.stderr.buffer.flush()
        time.sleep(0.4)
        raise SystemExit(0)
    if action == 'timeout':
        time.sleep(1)
        raise SystemExit(0)

if operation == 'inspect':
    if kind == 'container':
        found = next((item for item in state['containers'].values()
                      if selector in (item['Id'], item['Name'][1:])), None)
    else:
        found = state[kind + 's'].get(selector)
    if found is None:
        missing(kind, selector)
    print(json.dumps([found]))
elif kind == 'container' and operation == 'create':
    def option(name):
        return args[args.index(name) + 1]
    name = option('--name')
    if any(item['Name'] == '/' + name for item in state['containers'].values()):
        print('Error response from daemon: Conflict. container name is already in use', file=sys.stderr)
        raise SystemExit(1)
    state['sequence'] += 1
    identifier = format(state['sequence'], '064x')
    labels = dict(value.split('=', 1) for index, value in enumerate(args) if index and args[index - 1] == '--label')
    image_index = next(index for index, value in enumerate(args) if value.startswith('sha256:'))
    container = {'Id': identifier, 'Name': '/' + name, 'Image': args[image_index],
                 'Config': {'Labels': labels, 'Cmd': args[image_index + 1:]},
                 'State': {'Running': False, 'Status': 'created'}}
    if behavior and behavior['action'] == 'late_create':
        state['pending'] = {'effect': 'create', 'container': container}
        save()
        time.sleep(1)
        raise SystemExit(0)
    state['containers'][identifier] = container
    save()
    if behavior and behavior['action'] == 'create_then_timeout':
        time.sleep(1)
    print(identifier)
elif kind == 'container' and operation in ('start', 'stop', 'rm'):
    # Production is required to address a full ID, never a name/prefix.
    assert len(selector) == 64 and all(c in '0123456789abcdef' for c in selector), args
    container = state['containers'].get(selector)
    if container is None:
        missing(kind, selector)
    if behavior and behavior['action'] == 'late_start':
        state['pending'] = {'effect': 'start', 'container_id': selector}
        save()
        time.sleep(1)
        raise SystemExit(0)
    if operation == 'start':
        container['State'] = {'Running': True, 'Status': 'running'}
    elif operation == 'stop':
        container['State'] = {'Running': False, 'Status': 'exited'}
    else:
        assert not container['State']['Running'], 'no force removal'
        del state['containers'][selector]
    save()
    if behavior and behavior['action'] == 'effect_then_timeout':
        time.sleep(1)
    print(selector)
else:
    raise AssertionError(args)
