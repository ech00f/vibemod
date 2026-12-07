import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ManualSessionEvidenceResponse, StoredEvent } from '@vibemod/contracts';
import type { IngestReceipt, StoredEvent as EvidenceStoredEvent } from '../src/index.js';
import { connect, workspace } from './filesystem.js';
import { actor, batch, bytes, clientEvent, context, errorEvent, event } from './fixtures.js';

test('stored records satisfy the browser contract with exact wire fields and numeric insertion cursors', t => {
  const { store } = connect(t, workspace(t).database);
  const raw = [event(), clientEvent(2), errorEvent(3, { source: 'server.OnClientLuaError', realm: 'client', actor,
    payload: { stack: [], stack_empty: true, stack_truncated: false, message_truncated: false, reported_realm: 'client' },
  })];
  const receipt: IngestReceipt = store.ingest(bytes(batch(raw)), context).receipt;
  const events: StoredEvent[] = store.queryEvents(context);
  const compatible: EvidenceStoredEvent[] = events;
  const response: ManualSessionEvidenceResponse = { events: compatible };
  const namespace = { projectId: context.projectId, targetId: context.targetId, instanceId: context.instanceId };
  const attribution: StoredEvent['attribution'] = receipt.attribution;
  assert.deepEqual(Object.keys(response), ['events']);
  assert.deepEqual(response.events, raw.map((event, index): StoredEvent => ({
    recordId: index + 1, receiptId: receipt.receiptId, namespace, attribution,
    acceptedAt: receipt.acceptedAt,
    provenance: (['server_observation', 'client_reported', 'server_forwarded_client_error'] as const)[index]!, event,
  })));
  assert.ok(Number.isSafeInteger(receipt.receiptId) && receipt.receiptId > 0);
  assert.ok(Number.isSafeInteger(receipt.acceptedAt));
  assert.deepEqual(JSON.parse(JSON.stringify(response)), response);
  const cursor: number = response.events[0]!.recordId;
  assert.deepEqual(store.queryEvents({ ...context, afterId: cursor, limit: 1 }), [response.events[1]]);
});
