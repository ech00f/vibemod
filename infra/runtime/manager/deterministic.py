"""Deterministic process adapter for synthetic lifecycle checks, never game proof."""
from dataclasses import replace
import hashlib

from .driver import AdapterFailure, _Container, _labels


class DeterministicAdapter:
    """Fixture controls arrange external conditions; callers still use RuntimeDriver.

    on_call(operation, selector, adapter) can alter fixtures, revoke authorization,
    block on a test event, or raise AdapterFailure before/after arranged effects.
    No method claims engine/map/bridge readiness.
    """
    def __init__(self, containers=(), on_call=None, capacity=8):
        if type(capacity) is not int or not 1 <= capacity <= 16:
            raise ValueError('synthetic capacity must be 1..16')
        self.containers = {item.container_id: item for item in containers}
        if len(self.containers) > capacity:
            raise ValueError('synthetic capacity exceeded')
        self.calls = []
        self.on_call = on_call
        self.capacity = capacity
        self._sequence = 0

    def _called(self, operation, selector, budget):
        budget.remaining()
        if len(self.calls) >= 512:
            raise AdapterFailure('synthetic_call_capacity')
        self.calls.append((operation, selector))
        if self.on_call:
            self.on_call(operation, selector, self)

    def inspect(self, selector, budget):
        self._called('inspect', selector, budget)
        return next((item for item in self.containers.values()
                     if item.container_id == selector or item.name == selector), None)

    def preflight(self, profile, budget):
        self._called('preflight', profile.profile_id, budget)

    def create(self, profile, claim, budget):
        self._called('create', profile.container_name, budget)
        if any(item.name == profile.container_name for item in self.containers.values()):
            raise AdapterFailure('synthetic_name_collision')
        if len(self.containers) >= self.capacity:
            raise AdapterFailure('synthetic_container_capacity')
        self._sequence += 1
        identifier = hashlib.sha256((claim.instance_id + ':' + str(self._sequence)).encode()).hexdigest()
        self.containers[identifier] = _Container(identifier, profile.container_name, profile.image_id,
                                                _labels(profile, claim), 'created', profile.command(claim))
        return identifier

    def start(self, container_id, budget):
        self._called('start', container_id, budget)
        if container_id not in self.containers:
            raise AdapterFailure('synthetic_exact_id_missing')
        self.containers[container_id] = replace(self.containers[container_id], state='running')

    def stop(self, container_id, seconds, budget):
        self._called('stop', container_id, budget)
        if container_id not in self.containers:
            raise AdapterFailure('synthetic_exact_id_missing')
        self.containers[container_id] = replace(self.containers[container_id], state='exited')

    def retire(self, container_id, budget):
        self._called('retire', container_id, budget)
        item = self.containers.get(container_id)
        if item is None or item.state not in ('created', 'exited', 'dead'):
            raise AdapterFailure('synthetic_retirement_refused')
        del self.containers[container_id]
