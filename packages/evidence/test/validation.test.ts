import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateBridgeBatch, type BridgeEvent } from '../src/index.js';
import { actor, batch, bytes, clientEvent, code, errorEvent, event } from './fixtures.js';

test('v1 requires the payload that every server record call emits', () => {
  const value: Record<string, unknown> = { ...event() };
  delete value.payload;
  assert.throws(() => validateBridgeBatch(bytes(batch([value as never]))), code('schema'));
});

test('empty Lua stacks, counters and fieldless frames accept object or array forms', () => {
  const emptyArray = batch([errorEvent()]);
  const emptyObject = batch([errorEvent(1, { payload: {
    message: 'VIBEMOD_DEV_SERVER_MARKER revision=bridge-smoke-v1', stack: {}, stack_empty: true,
    stack_truncated: false, message_truncated: false, reported_realm: 'server',
  } })]);
  const expected = validateBridgeBatch(bytes(emptyArray));
  assert.equal(validateBridgeBatch(bytes({ ...emptyObject, dropped: [] })).canonicalBody, expected.canonicalBody);
  const fieldless = errorEvent(1, { payload: { stack: [[]], stack_empty: false,
    stack_truncated: false, message_truncated: false } });
  assert.doesNotThrow(() => validateBridgeBatch(bytes(batch([fieldless]))));
});

const emitted: BridgeEvent[] = [
  event(),
  event(1, { kind: 'heartbeat', payload: { revision: 'bridge-smoke-v1', map: 'gm_construct', dropped: [] } }),
  event(1, { kind: 'marker_intent', payload: { marker: 'VIBEMOD_DEV_SERVER_MARKER' } }),
  event(1, { kind: 'client_request', actor, payload: { op: 'test_error', operation_id: 'op-1' } }),
  errorEvent(),
  errorEvent(1, { source: 'server.OnClientLuaError', realm: 'client', actor,
    payload: { stack: {}, stack_empty: true, stack_truncated: false,
      message_truncated: true, reported_realm: 'client' } }),
  clientEvent(),
  clientEvent(1, { kind: 'heartbeat', payload: { ...clientEvent().payload, kind: 'heartbeat', operation_id: 'op-1' } }),
  clientEvent(1, { kind: 'marker_intent', payload: { ...clientEvent().payload, kind: 'marker_intent', operation_id: 'op-2' } }),
];
for (const value of emitted) {
  test(`accept emitted ${value.source}/${value.realm}/${value.kind}`, () => {
    assert.equal(validateBridgeBatch(bytes(batch([value]))).batch.events[0]?.kind, value.kind);
  });
  test(`reject wrong realm for ${value.source}/${value.kind}`, () => {
    assert.throws(() => validateBridgeBatch(bytes(batch([{ ...value, realm: value.realm === 'client' ? 'server' : 'client' }]))), code('schema'));
  });
}
for (const source of ['server.bridge', 'server.OnLuaError', 'server.OnClientLuaError', 'client_reported.net']) {
  for (const kind of ['revision', 'heartbeat', 'marker_intent', 'client_request', 'lua_error', 'hello']) {
    if (emitted.some(value => value.source === source && value.kind === kind)) continue;
    test(`reject non-emitted source-kind pair ${source}/${kind}`, () => {
      assert.throws(() => validateBridgeBatch(bytes(batch([{ ...clientEvent(), source, kind } as BridgeEvent]))), code('schema'));
    });
  }
}

test('the complete UTF-8 body may be exactly 64 KiB and a batch may contain 16 events', () => {
  const raw = bytes(batch(Array.from({ length: 16 }, (_, index) => event(index + 1))));
  const full = Buffer.concat([raw, Buffer.alloc(65_536 - raw.length, 32)]);
  assert.equal(validateBridgeBatch(full).byteLength, 65_536);
  assert.throws(() => validateBridgeBatch(Buffer.concat([full, Buffer.from(' ')])), code('size'));
  assert.throws(() => validateBridgeBatch(bytes(batch(Array.from({ length: 17 }, (_, index) => event(index + 1))))), code('schema'));
});

test('invalid UTF-8, duplicate JSON keys including escaped names, nesting and unknown fields fail closed', () => {
  for (const raw of [Buffer.from([0xc3, 0x28]), Buffer.from('{'), Buffer.from('{"x":1,"x":2}'),
    Buffer.from('{"x":1,"\\u0078":2}')]) assert.throws(() => validateBridgeBatch(raw), code('json'));
  assert.throws(() => validateBridgeBatch(Buffer.from('['.repeat(11) + '0' + ']'.repeat(11))), code('size'));
  const manyKeys = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, 1]));
  assert.throws(() => validateBridgeBatch(bytes(manyKeys)), code('size'));
  assert.throws(() => validateBridgeBatch(Buffer.alloc(0)), code('size'));
});

test('server fields retain batch-bounded map text and safe timestamps beyond client net bounds', () => {
  const value = event(1, { kind: 'heartbeat', observed_at: 4_102_444_801, received_at: 4_102_444_801,
    payload: { revision: 'bridge-smoke-v1', map: 'm'.repeat(2048), dropped: {} } });
  assert.doesNotThrow(() => validateBridgeBatch(bytes(batch([value]))));
});

test('forwarded errors always carry the literal reported client realm from sv_bridge', () => {
  const payload = { stack: [], stack_empty: true, stack_truncated: false, message_truncated: false };
  for (const patch of [{}, { reported_realm: 'server' }, { addon_id: '1', reported_realm: 'client' }]) {
    assert.throws(() => validateBridgeBatch(bytes(batch([errorEvent(1, { source: 'server.OnClientLuaError', realm: 'client',
      payload: { ...payload, ...patch },
    })]))), code('schema'));
  }
});

const invalidBatches: Array<[string, unknown]> = [
  ['null envelope', null], ['array envelope', []], ['version', { ...batch(), schema_version: 2 }],
  ['delivery', { ...batch(), delivery: 'lossless' }], ['batch sequence type', { ...batch(), batch_seq: '1' }],
  ['zero sequence', { ...batch(), batch_seq: 0 }], ['fractional sequence', { ...batch(), batch_seq: 1.5 }],
  ['unsafe sequence', { ...batch(), batch_seq: 9_007_199_254_740_992 }],
  ['missing drops', { ...batch(), dropped: undefined }], ['null drops', { ...batch(), dropped: null }],
  ['nonempty array drops', { ...batch(), dropped: [1] }], ['unknown drop reason', { ...batch(), dropped: { other: 1 } }],
  ['negative drops', { ...batch(), dropped: { queue_full: -1 } }],
  ['string drops', { ...batch(), dropped: { queue_full: '1' } }],
  ['fractional drops', { ...batch(), dropped: { queue_full: 0.5 } }],
  ['empty events', { ...batch(), events: [] }], ['object events', { ...batch(), events: {} }],
  ['duplicate event', batch([event(), event()])], ['unordered events', batch([event(2), event()])],
  ['session token', { ...batch(), bridge_session: '../escape' }],
  ['session length', { ...batch(), bridge_session: 's'.repeat(97) }],
  ['trusted injection', { ...batch(), projectId: 'foreign' }],
  ['fake readiness', { ...batch(), ready: true }], ['fake pass', { ...batch(), passed: true }],
];
for (const [name, value] of invalidBatches) test(`reject batch ${name}`, () => {
  assert.throws(() => validateBridgeBatch(bytes(value)), code('schema'));
});
const invalidEvents: Array<[string, unknown]> = [
  ['id mismatch', { ...event(), id: 'other:1' }], ['session mismatch', { ...event(), bridge_session: 'other' }],
  ['version', { ...event(), schema_version: 2 }], ['sequence type', { ...event(), seq: '1' }],
  ['timestamp type', { ...event(), observed_at: '1796590000' }], ['negative timestamp', { ...event(), received_at: -1 }],
  ['unknown source', { ...event(), source: 'trusted' }], ['menu realm', { ...event(), realm: 'menu' }],
  ['array kind', { ...event(), kind: ['revision'], payload: { arbitrary: true } }],
  ['array marker kind', { ...event(), kind: ['marker_intent'], payload: {} }],
  ['array request kind', { ...event(), kind: ['client_request'], payload: {} }],
  ['numeric kind', { ...event(), kind: 1 }], ['null kind', { ...event(), kind: null }],
  ['context type', { ...event(), task_id: 1 }], ['context length', { ...event(), project_id: 'x'.repeat(129) }],
  ['context traversal', { ...event(), run_id: '../other' }], ['revision token', { ...event(), bridge_revision: '' }],
  ['revision length', { ...event(), bridge_revision: 'r'.repeat(129) }],
  ['injected namespace', { ...event(), sourceSnapshotId: 'foreign' }],
  ['unexpected actor', { ...event(), actor }], ['null actor', { ...clientEvent(), actor: null }],
  ['missing client actor', { ...clientEvent(), actor: undefined }],
  ['missing request actor', { ...emitted[3], actor: undefined }],
  ['actor extra field', { ...clientEvent(), actor: { ...actor, project_id: 'foreign' } }],
  ['numeric Steam ID', { ...clientEvent(), actor: { ...actor, steam_id64: 76561198000000001 } }],
  ['actor user ID type', { ...clientEvent(), actor: { ...actor, user_id: '1' } }],
  ['array payload', { ...event(), payload: [] }], ['null payload', { ...event(), payload: null }],
  ['payload injection', { ...event(), payload: { revision: 'bridge-smoke-v1', task_id: 'foreign' } }],
  ['revision mismatch', { ...event(), payload: { revision: 'old-bridge' } }],
  ['heartbeat missing map', { ...emitted[1], payload: { revision: 'bridge-smoke-v1', dropped: {} } }],
  ['heartbeat invalid drops', { ...emitted[1], payload: { revision: 'bridge-smoke-v1', map: 'gm_flatgrass', dropped: [1] } }],
  ['wrong marker', { ...emitted[2], payload: { marker: 'arbitrary' } }],
  ['request unknown op', { ...emitted[3], payload: { op: 'eval', operation_id: 'op-1' } }],
  ['request missing operation', { ...emitted[3], payload: { op: 'heartbeat' } }],
];
for (const [name, value] of invalidEvents) test(`reject event ${name}`, () => {
  assert.throws(() => validateBridgeBatch(bytes(batch([value as BridgeEvent]))), code('schema'));
});

test('error payloads enforce byte and stack bounds while retaining optional engine fields', () => {
  const payload = { message: 'é'.repeat(1024), addon: 'a'.repeat(128), addon_id: '1'.repeat(32),
    reported_realm: 's'.repeat(16), stack: Array.from({ length: 8 }, () => ({ file: 'f'.repeat(256),
      function: 'x'.repeat(128), line: -1 })), stack_empty: false, stack_truncated: true, message_truncated: true };
  assert.doesNotThrow(() => validateBridgeBatch(bytes(batch([errorEvent(1, { payload })]))));
  for (const patch of [
    { message: 'é'.repeat(1025) }, { addon: 'a'.repeat(129) }, { addon_id: '1'.repeat(33) },
    { reported_realm: 's'.repeat(17) }, { stack: Array.from({ length: 9 }, () => ({})) },
    { stack: [{ file: 'f'.repeat(257) }] }, { stack: [{ function: 'x'.repeat(129) }] },
    { stack: [{ line: '1' }] }, { stack: [[1]] }, { stack_empty: true }, { stack_truncated: 1 },
    { message_truncated: undefined }, { stack: { foreign: 1 } }, { stack: null }, { message: null },
  ]) assert.throws(() => validateBridgeBatch(bytes(batch([errorEvent(1, { payload: { ...payload, ...patch } } as never)]))), code('schema'));
  assert.doesNotThrow(() => validateBridgeBatch(bytes(batch([errorEvent(1, {
    payload: { stack: [], stack_empty: true, stack_truncated: false, message_truncated: false },
  })]))));
});

test('client payloads retain their own clocks, sequence, revision and drops with exact net limits', () => {
  const value = clientEvent(1, { payload: { ...clientEvent().payload, revision: 'r'.repeat(128),
    client_instance: 'i'.repeat(96), seq: 2_147_483_647, dropped: 2_147_483_647,
    observed_at: 4_102_444_800, operation_id: 'o'.repeat(96) } });
  assert.doesNotThrow(() => validateBridgeBatch(bytes(batch([value]))));
  for (const patch of [
    { version: 2 }, { session: 'old' }, { kind: 'lua_error' }, { client_instance: 'i'.repeat(97) },
    { revision: 'r'.repeat(129) }, { seq: 2_147_483_648 }, { seq: 0 }, { seq: 0.1 },
    { observed_at: 4_102_444_801 }, { observed_at: -1 }, { dropped: 2_147_483_648 },
    { dropped: '0' }, { operation_id: 'o'.repeat(97) }, { project_id: 'foreign' }, { actor },
  ]) assert.throws(() => validateBridgeBatch(bytes(batch([clientEvent(1, { payload: {
    ...clientEvent().payload, ...patch,
  } } as never)]))), code('schema'));
  assert.throws(() => validateBridgeBatch(bytes(batch([clientEvent(1, { kind: 'marker_intent',
    payload: { ...clientEvent().payload, kind: 'marker_intent' },
  })]))), code('schema'));
});
