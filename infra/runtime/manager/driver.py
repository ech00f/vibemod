"""Deep configured lifecycle module; no transport, product database, or runner."""
from contextlib import contextmanager
from dataclasses import asdict, dataclass
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import time
import uuid
from typing import Callable, Optional

ENDPOINT = 'unix:///var/run/docker.sock'
OWNER = 'runtime-session-driver-v1'
TOKEN = re.compile(r'[A-Za-z0-9_.-]{1,128}\Z', re.ASCII)
SLUG = re.compile(r'[a-z][a-z0-9-]{0,47}\Z', re.ASCII)
OBJECT = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\Z', re.ASCII)
CONTAINER_ID = re.compile(r'[0-9a-f]{64}\Z', re.ASCII)
IMAGE_ID = re.compile(r'sha256:[0-9a-f]{64}\Z', re.ASCII)
REVISION = re.compile(r'[0-9a-f]{40}\Z', re.ASCII)


def _text(value, pattern, field):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError('invalid ' + field)
    return value


def _integer(value, low, high, field):
    if type(value) is not int or not low <= value <= high:
        raise ValueError('invalid ' + field)


def _seconds(value, low, high, field):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError('invalid ' + field)


def _uuid(value, field):
    if not isinstance(value, str) or len(value) != 36:
        raise ValueError('invalid ' + field)
    try:
        if str(uuid.UUID(value)) != value or uuid.UUID(value).int == 0:
            raise ValueError('invalid ' + field)
    except (ValueError, AttributeError):
        raise ValueError('invalid ' + field) from None


def _path(value):
    if not isinstance(value, (str, Path)):
        raise ValueError('absolute plain path required')
    text = str(value)
    if not 2 <= len(text.encode()) <= 512 or not text.startswith('/') or text.startswith('//'):
        raise ValueError('absolute plain path required')
    if any(part in ('', '.', '..') for part in text.split('/')[1:]) or ',' in text or any(ord(c) < 32 or ord(c) == 127 for c in text):
        raise ValueError('absolute plain path required')
    return Path(text)


def _directory(path):
    """Open every ancestor without following links; the caller owns the descriptor."""
    descriptor = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        if Path(path) == Path('/'):
            return descriptor
        for part in _path(path).parts[1:]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC,
                            dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def _json(raw, max_bytes=131072, max_depth=16, max_nodes=4096):
    if not isinstance(raw, bytes) or len(raw) > max_bytes:
        raise ValueError('JSON byte limit')
    text = raw.decode('utf-8', errors='strict')
    depth, quoted, escaped = 0, False, False
    for char in text:
        if quoted:
            if escaped:
                escaped = False
            elif char == '\\':
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
        elif char in '[{':
            depth += 1
            if depth > max_depth:
                raise ValueError('JSON depth limit')
        elif char in ']}':
            depth -= 1
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('duplicate JSON key')
            result[key] = value
        return result
    def constant(_):
        raise ValueError('non-finite JSON number')
    value = json.loads(text, object_pairs_hook=pairs, parse_constant=constant)
    remaining = [max_nodes]
    def bounded(item):
        remaining[0] -= 1
        if remaining[0] < 0:
            raise ValueError('JSON node limit')
        if isinstance(item, dict):
            for key, nested in item.items():
                bounded(key)
                bounded(nested)
        elif isinstance(item, list):
            for nested in item:
                bounded(nested)
        elif isinstance(item, float) and not math.isfinite(item):
            raise ValueError('non-finite JSON number')
    bounded(value)
    return value


@dataclass(frozen=True)
class Limits:
    call_seconds: float = 20
    operation_seconds: float = 90
    stdout_bytes: int = 131072
    stderr_bytes: int = 8192

    def __post_init__(self):
        _seconds(self.call_seconds, 0.05, 30, 'call deadline')
        _seconds(self.operation_seconds, self.call_seconds, 120, 'operation deadline')
        _integer(self.stdout_bytes, 512, 262144, 'stdout limit')
        _integer(self.stderr_bytes, 256, 32768, 'stderr limit')


@dataclass(frozen=True)
class TrustedProfile:
    profile_id: str
    target_id: str
    environment: str
    image_id: str
    install_volume: str
    data_volume: str
    network: str
    bridge_path: str
    source_revision: str
    map_name: str = 'gm_construct'
    gamemode: str = 'sandbox'
    cpus: int = 2
    memory_bytes: int = 1536 * 1024 ** 2
    pids: int = 256
    stop_seconds: int = 15
    session_seconds: int = 120
    endpoint: str = ENDPOINT
    provision_owner: str = 'srcds-m0'

    def __post_init__(self):
        for field in ('profile_id', 'target_id'):
            _text(getattr(self, field), SLUG, field)
        if self.environment not in ('dev', 'staging') or self.gamemode != 'sandbox':
            raise ValueError('unsupported reviewed entrypoint profile/gamemode')
        if self.map_name not in ('gm_construct', 'gm_flatgrass'):
            raise ValueError('unsupported reviewed entrypoint map')
        _text(self.image_id, IMAGE_ID, 'exact image ID')
        _text(self.source_revision, REVISION, 'observed source revision')
        for field in ('install_volume', 'data_volume', 'network'):
            _text(getattr(self, field), OBJECT, field)
        _text(self.provision_owner, TOKEN, 'provision owner')
        _path(self.bridge_path)
        if self.endpoint != ENDPOINT or self.install_volume == self.data_volume:
            raise ValueError('fixed endpoint and separate DATA required')
        _integer(self.cpus, 1, 4, 'CPU cap')
        _integer(self.memory_bytes, 256 * 1024 ** 2, 2 * 1024 ** 3, 'RAM cap')
        _integer(self.pids, 32, 512, 'pids cap')
        _integer(self.stop_seconds, 1, 20, 'stop deadline')
        _integer(self.session_seconds, 1, 300, 'session deadline')

    @property
    def container_name(self):
        return 'vibemod-runtime-' + self.target_id

    @property
    def launch_digest(self):
        encoded = json.dumps(asdict(self), sort_keys=True, separators=(',', ':')).encode()
        return hashlib.sha256(encoded).hexdigest()

    def command(self, claim):
        # These are the reviewed entrypoint's options, not native launcher guesses.
        return ('start', '--profile', self.environment, '--generation', claim.instance_id,
                '--source-revision', self.source_revision, '--map', self.map_name, '--bridge-smoke')


@dataclass(frozen=True)
class OwnershipClaim:
    job_id: str
    attempt: int
    fencing_token: str
    session_id: str
    instance_id: str

    def __post_init__(self):
        for field in ('job_id', 'session_id', 'instance_id'):
            _uuid(getattr(self, field), field)
        _integer(self.attempt, 1, 2147483647, 'attempt')
        _text(self.fencing_token, TOKEN, 'opaque fencing token')


@dataclass(frozen=True)
class ContainerIdentity:
    profile_id: str
    target_id: str
    claim: OwnershipClaim
    container_id: str
    launch_digest: str

    def __post_init__(self):
        _text(self.profile_id, SLUG, 'profile ID')
        _text(self.target_id, SLUG, 'target ID')
        if not isinstance(self.claim, OwnershipClaim):
            raise ValueError('ownership claim required')
        _text(self.container_id, CONTAINER_ID, 'exact container ID')
        _text(self.launch_digest, CONTAINER_ID, 'launch digest')


@dataclass(frozen=True)
class AuthorizationRequest:
    action: str
    phase: str
    profile_id: str
    target_id: str
    claim: OwnershipClaim
    identity: Optional[ContainerIdentity]


@dataclass(frozen=True)
class Observation:
    state: str
    reason: str
    identity: Optional[ContainerIdentity] = None
    observed_container_id: Optional[str] = None
    resource_clear: bool = False
    uncertainty: Optional[str] = None
    ready: Optional[bool] = None
    coverage: str = 'server-only'
    source_attribution: str = 'incomplete'
    session_deadline_seconds: Optional[int] = None


class AdapterFailure(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


class _Denied(Exception):
    pass


@dataclass(frozen=True)
class _Container:
    container_id: str
    name: str
    image_id: str
    labels: dict
    state: str
    command: tuple


def _labels(profile, claim):
    return {
        'io.vibemod.owner': OWNER,
        'io.vibemod.driver-version': '1',
        'io.vibemod.profile': profile.profile_id,
        'io.vibemod.target': profile.target_id,
        'io.vibemod.job': claim.job_id,
        'io.vibemod.attempt': str(claim.attempt),
        'io.vibemod.fence': claim.fencing_token,
        'io.vibemod.session': claim.session_id,
        'io.vibemod.instance': claim.instance_id,
        'io.vibemod.launch': profile.launch_digest,
    }


class _Budget:
    def __init__(self, limits):
        self.limits = limits
        self.deadline = time.monotonic() + limits.operation_seconds

    def remaining(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise AdapterFailure('operation_deadline')
        return min(remaining, self.limits.call_seconds)


class _Journal:
    """A crash interlock on the flock inode, never a product desired-state store."""
    def __init__(self, descriptor):
        self.descriptor = descriptor
        raw = os.pread(descriptor, 8193, 0)
        self.record = None if raw == b'' else _json(raw, max_bytes=8192, max_depth=4, max_nodes=64)
        if self.record is not None:
            expected = {'version', 'effect', 'profile_id', 'target_id', 'claim', 'container_id'}
            if not isinstance(self.record, dict) or set(self.record) != expected or self.record['version'] != 1:
                raise ValueError('invalid interlock')
            if self.record['effect'] not in ('create', 'start', 'stop', 'retire'):
                raise ValueError('invalid interlock effect')
            _text(self.record['profile_id'], SLUG, 'interlock profile')
            _text(self.record['target_id'], SLUG, 'interlock target')
            OwnershipClaim(**self.record['claim'])
            if self.record['container_id'] is not None:
                _text(self.record['container_id'], CONTAINER_ID, 'interlock container')

    def save(self, value):
        raw = json.dumps(value, sort_keys=True, separators=(',', ':')).encode()
        os.lseek(self.descriptor, 0, os.SEEK_SET)
        os.ftruncate(self.descriptor, 0)
        view = memoryview(raw)
        while view:
            count = os.write(self.descriptor, view)
            if count <= 0:
                raise OSError('interlock short write')
            view = view[count:]
        os.fsync(self.descriptor)
        self.record = value

    def begin(self, effect, profile, claim, identity):
        if self.record is None:
            self.save({'version': 1, 'effect': effect, 'profile_id': profile.profile_id,
                       'target_id': profile.target_id, 'claim': asdict(claim),
                       'container_id': identity.container_id if identity else None})
            return True
        return False


class RuntimeDriver:
    """inspect/reconcile/start/stop use trusted profiles and concrete ownership only.

    authorize(request) must synchronously return the literal True for a live control
    grant (or an explicit cleanup grant). Exceptions deny. All managers must share
    one protected lock directory on the same local filesystem and Docker daemon.
    Persist returned identities in control before another generation is admitted.
    """
    def __init__(self, profiles, adapter, lock_directory, authorize: Callable,
                 limits=Limits()):
        profiles = tuple(profiles)
        if not 1 <= len(profiles) <= 8 or not all(isinstance(p, TrustedProfile) for p in profiles):
            raise ValueError('require 1..8 trusted profiles')
        if len({p.profile_id for p in profiles}) != len(profiles):
            raise ValueError('duplicate profile ID')
        if len({p.data_volume for p in profiles}) != len(profiles):
            raise ValueError('DATA must be distinct for every profile')
        if len({p.install_volume for p in profiles}) != 1:
            raise ValueError('one shared installation required')
        if not callable(authorize) or not isinstance(limits, Limits):
            raise ValueError('authorization callback and limits required')
        self._profiles = {p.profile_id: p for p in profiles}
        self._adapter, self._authorize, self._limits = adapter, authorize, limits
        self._locks = _path(lock_directory)
        parent = _directory(self._locks.parent)
        try:
            try:
                os.mkdir(self._locks.name, mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
        finally:
            os.close(parent)
        descriptor = _directory(self._locks)
        try:
            value = os.fstat(descriptor)
            if value.st_uid != os.geteuid() or stat.S_IMODE(value.st_mode) != 0o700:
                raise ValueError('private owned 0700 lock directory required')
        finally:
            os.close(descriptor)

    def inspect(self, profile_id, claim, identity=None):
        return self._operate('inspect', profile_id, claim, identity, False)

    def reconcile(self, profile_id, claim, identity=None):
        return self._operate('reconcile', profile_id, claim, identity, False)

    def start(self, profile_id, claim, identity=None):
        return self._operate('start', profile_id, claim, identity, False)

    def stop(self, profile_id, claim, identity=None, *, retire=False):
        if type(retire) is not bool:
            raise ValueError('retire must be a boolean')
        return self._operate('stop', profile_id, claim, identity, retire)

    def _authorized(self, action, phase, profile, claim, identity):
        request = AuthorizationRequest(action, phase, profile.profile_id, profile.target_id, claim, identity)
        try:
            allowed = self._authorize(request) is True
        except Exception:
            allowed = False
        if not allowed:
            raise _Denied()

    @contextmanager
    def _serialized(self, profile):
        directory = _directory(self._locks)
        descriptor = None
        try:
            value = os.fstat(directory)
            if value.st_uid != os.geteuid() or stat.S_IMODE(value.st_mode) != 0o700:
                raise OSError('lock directory changed')
            descriptor = os.open(profile.target_id + '.lock',
                                 os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC,
                                 0o600, dir_fd=directory)
            value = os.fstat(descriptor)
            if not stat.S_ISREG(value.st_mode) or value.st_uid != os.geteuid() or value.st_nlink != 1 or stat.S_IMODE(value.st_mode) != 0o600:
                raise OSError('invalid lock file')
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # Sync the directory before any external mutation can rely on this inode.
            os.fsync(directory)
            yield _Journal(descriptor)
        finally:
            if descriptor is not None:
                os.close(descriptor)
            os.close(directory)

    def _match(self, profile, claim, container, identity=None):
        if container.name != profile.container_name or container.image_id != profile.image_id:
            return False
        if identity is not None and container.container_id != identity.container_id:
            return False
        return all(container.labels.get(k) == v for k, v in _labels(profile, claim).items()) and container.command == profile.command(claim)

    def _identity(self, profile, claim, container):
        return ContainerIdentity(profile.profile_id, profile.target_id, claim,
                                 container.container_id, profile.launch_digest)

    def _observe(self, profile, claim, identity, journal, budget):
        # Recover the exact mutation selector from the interlock after a crash;
        # it is never inferred from a foreign generation at the reused name.
        record = journal.record
        if identity is None and record is not None and record['profile_id'] == profile.profile_id and record['target_id'] == profile.target_id and record['claim'] == asdict(claim) and record['container_id'] is not None:
            identity = ContainerIdentity(profile.profile_id, profile.target_id, claim,
                                         record['container_id'], profile.launch_digest)
        # Both selectors are inspected: ID is never silently replaced by a reused name.
        exact = self._adapter.inspect(identity.container_id, budget) if identity else None
        named = self._adapter.inspect(profile.container_name, budget)
        if exact is not None and not self._match(profile, claim, exact, identity):
            return Observation('conflict', 'exact_identity_mismatch', observed_container_id=exact.container_id)
        if named is not None and not self._match(profile, claim, named, identity):
            return Observation('conflict', 'target_name_collision', observed_container_id=named.container_id)
        if exact is not None and (named is None or named.container_id != exact.container_id):
            return Observation('conflict', 'target_name_changed', observed_container_id=exact.container_id)
        found = exact or named
        if journal.record is not None:
            record = journal.record
            if record['profile_id'] != profile.profile_id or record['target_id'] != profile.target_id or record['claim'] != asdict(claim):
                return Observation('conflict', 'unresolved_previous_generation', uncertainty=record['effect'])
            if record['container_id'] is not None and found is None:
                # A delayed request addressed to this destroyed full ID cannot
                # mutate a replacement at the stable name.
                journal.save(None)
            elif record['container_id'] is not None and found.container_id != record['container_id']:
                return Observation('conflict', 'unresolved_exact_effect', identity=identity, uncertainty=record['effect'])
            # Late create cannot start on its own; an observed matching object closes
            # create ambiguity. Start ambiguity needs exact stopped-ID retirement.
            elif record['effect'] == 'create' and found is not None:
                journal.save(None)
            elif record['effect'] in ('stop', 'retire') and found is not None and found.state in ('created', 'exited'):
                journal.save(None)
            elif record['effect'] == 'retire' and found is None:
                journal.save(None)
        pending = journal.record['effect'] if journal.record else None
        if found is None:
            return Observation('unknown' if pending else 'absent',
                               'unresolved_effect' if pending else 'exact_target_absent',
                               identity=identity, resource_clear=pending is None, uncertainty=pending)
        owned = self._identity(profile, claim, found)
        state = {'created': 'created', 'running': 'running', 'exited': 'stopped'}.get(found.state, 'unknown')
        return Observation(state, 'unresolved_effect' if pending else 'owned_observation', owned,
                           found.container_id, state in ('created', 'stopped') and pending is None,
                           pending, session_deadline_seconds=profile.session_seconds)

    def _effect(self, effect, profile, claim, identity, journal, budget, function):
        budget.remaining()
        fresh = journal.begin(effect, profile, claim, identity)
        # No intervening Docker request after this control authorization.
        try:
            self._authorized('stop' if effect in ('stop', 'retire') else 'start', effect,
                             profile, claim, identity)
        except _Denied:
            if fresh:
                journal.save(None)
            raise
        function()
        if fresh:
            journal.save(None)

    def _operate(self, action, profile_id, claim, identity, retire):
        if not isinstance(claim, OwnershipClaim) or not isinstance(profile_id, str) or profile_id not in self._profiles:
            raise ValueError('configured profile and concrete ownership required')
        profile = self._profiles[profile_id]
        if identity is not None and (not isinstance(identity, ContainerIdentity) or
                identity.profile_id != profile_id or identity.target_id != profile.target_id or
                identity.claim != claim or identity.launch_digest != profile.launch_digest):
            raise ValueError('identity does not belong to configured generation')
        budget = _Budget(self._limits)
        last_identity = identity
        try:
            with self._serialized(profile) as journal:
                self._authorized(action, 'admission', profile, claim, identity)
                observation = self._observe(profile, claim, identity, journal, budget)
                last_identity = observation.identity or identity
                if action in ('inspect', 'reconcile') or observation.state in ('conflict', 'unknown'):
                    return observation
                if action == 'start':
                    if observation.uncertainty:
                        return observation
                    if observation.state in ('running', 'stopped'):
                        return observation  # A generation is never restarted after exit.
                    owned = observation.identity
                    if observation.state == 'absent':
                        if owned is not None:
                            return observation  # A known exact ID is never replaced.
                        self._adapter.preflight(profile, budget)
                        holder = []
                        self._effect('create', profile, claim, None, journal, budget,
                                     lambda: holder.append(self._adapter.create(profile, claim, budget)))
                        owned = ContainerIdentity(profile_id, profile.target_id, claim, holder[0], profile.launch_digest)
                        last_identity = owned
                    checked = self._observe(profile, claim, owned, journal, budget)
                    if checked.state != 'created' or checked.uncertainty:
                        return checked
                    self._effect('start', profile, claim, checked.identity, journal, budget,
                                 lambda: self._adapter.start(checked.identity.container_id, budget))
                    return self._observe(profile, claim, checked.identity, journal, budget)
                owned = observation.identity
                if owned is None:
                    return observation
                if observation.state == 'running':
                    self._effect('stop', profile, claim, owned, journal, budget,
                                 lambda: self._adapter.stop(owned.container_id, profile.stop_seconds, budget))
                    observation = self._observe(profile, claim, owned, journal, budget)
                if retire and observation.state in ('created', 'stopped'):
                    # Necessary explicit retirement releases the stable name and also
                    # destroys an exact ID that an uncertain late start could address.
                    self._effect('retire', profile, claim, owned, journal, budget,
                                 lambda: self._adapter.retire(owned.container_id, budget))
                    absent = self._adapter.inspect(owned.container_id, budget)
                    named = self._adapter.inspect(profile.container_name, budget)
                    if absent is None and named is None:
                        journal.save(None)
                        return Observation('absent', 'owned_retired', owned, resource_clear=True)
                    return Observation('unknown', 'retirement_not_proven', owned)
                return observation
        except _Denied:
            return Observation('denied', 'control_authorization_denied', identity=last_identity)
        except BlockingIOError:
            return Observation('busy', 'target_serialized', identity=last_identity)
        except AdapterFailure as error:
            return Observation('unknown', error.reason, identity=last_identity)
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            return Observation('unknown', 'invalid_or_unavailable_external_state', identity=last_identity)
