import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MANUAL_SESSION_LIMITS as L, ValidationError, parseCreateManualSession, parseManualAuthorize, parseManualClaim,
  parseManualIdentity, parseManualIngest, parseManualProfile, parseManualStopped, sessionObject, sessionUtc } from '../src/index.js';

const claim = { job_id: randomUUID(), session_id: randomUUID(), instance_id: randomUUID(), attempt: 1, fencing_token: 'opaque.1-token' };
const profile = { profile_id: 'server-dev', target_id: 'target-dev', project_id: randomUUID(), label: 'Configured server', map: 'gm_flatgrass', max_duration_ms: 1_000 };

test('manual profile and identity IDs cross the exact driver slug/UUID seam without remapping', () => {
  assert.deepEqual(parseManualProfile(profile), profile);
  for (const id of ['', 'Server', 'with.dot', 'with_underscore', 'a'.repeat(49), '../path', 'é', 'a\u0085']) {
    assert.throws(() => parseManualProfile({ ...profile, profile_id: id }), ValidationError);
    assert.throws(() => parseManualProfile({ ...profile, target_id: id }), ValidationError);
  }
  assert.equal(parseManualProfile({ ...profile, profile_id: 'a'.repeat(48), max_duration_ms: L.durationMs }).profile_id.length, 48);
  for (const duration of [999, L.durationMs + 1, 1.5, '1000', null]) assert.throws(() => parseManualProfile({ ...profile, max_duration_ms: duration }), ValidationError);
  const identity = { profile_id: profile.profile_id, target_id: profile.target_id, claim, container_id: 'a'.repeat(64), launch_digest: 'b'.repeat(64) };
  assert.deepEqual(parseManualIdentity(identity), identity);
  for (const field of ['container_id', 'launch_digest']) for (const value of ['a'.repeat(12), 'A'.repeat(64), 'sha256:' + 'a'.repeat(64)]) assert.throws(() => parseManualIdentity({ ...identity, [field]: value }), ValidationError);
});

test('opaque claim tokens remain strings; creation and execution reject capabilities and accessors', () => {
  assert.deepEqual(parseManualClaim(claim), claim);
  for (const token of [1, '', 'x'.repeat(129), 'a/b', 'x\n', 'é']) assert.throws(() => parseManualClaim({ ...claim, fencing_token: token }), ValidationError);
  assert.equal(parseManualClaim({ ...claim, fencing_token: 'x'.repeat(128) }).fencing_token.length, 128);
  for (const attempt of [0, 2, '1', null]) assert.throws(() => parseManualClaim({ ...claim, attempt }), ValidationError);
  let calls = 0;
  assert.throws(() => sessionObject(Object.defineProperty({}, 'claim', { enumerable: true, get() { calls++; return claim; } }), ['claim']), ValidationError);
  assert.equal(calls, 0);
  const input = { profile_id: profile.profile_id, request_id: randomUUID(), expected_version: 1 };
  for (const field of ['grant', 'token', 'docker', 'image', 'path', 'trusted_context', 'run_id']) assert.throws(() => parseCreateManualSession({ ...input, [field]: 'forbidden' }), ValidationError);
  assert.throws(() => parseCreateManualSession({ ...input, expected_version: Number.MAX_SAFE_INTEGER }), ValidationError);
});

test('authorization uses exact driver fields and stopped proof requires literal true and canonical UTC', () => {
  const request = { profile_id: profile.profile_id, target_id: profile.target_id, claim, identity: null, action: 'stop', phase: 'retire' };
  assert.deepEqual(parseManualAuthorize(request), request);
  assert.throws(() => parseManualAuthorize({ ...request, action: 'retire' }), ValidationError);
  const { target_id: _target, ...missingTarget } = request; assert.throws(() => parseManualAuthorize(missingTarget), ValidationError);
  const proof = { claim, request_id: randomUUID(), expected_version: 2,
    attestation: { state: 'absent', identity: null, checked_at: '2026-12-07T12:00:00.000Z', resource_clear: true, retired: false } };
  assert.deepEqual(parseManualStopped(proof), proof);
  for (const resource_clear of [false, 1, 'true', null]) assert.throws(() => parseManualStopped({ ...proof, attestation: { ...proof.attestation, resource_clear } }), ValidationError);
  for (const timestamp of ['2026-12-07T12:00:00Z', '2026-12-07T15:00:00.000+03:00', '2026-02-30T12:00:00.000Z']) assert.throws(() => sessionUtc(timestamp), ValidationError);
  assert.throws(() => parseManualIngest({ claim, batch_base64: 'A'.repeat(4 * Math.ceil(L.batchBytes / 3) + 4) }), ValidationError);
  assert.throws(() => parseManualIngest({ claim, batch_base64: '!!!!' }), ValidationError);
});
