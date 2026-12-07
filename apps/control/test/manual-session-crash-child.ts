import { TaskStore } from '../src/store.js';
import type { ManualSessionProfile } from '@vibemod/contracts';
interface Input { path: string; profile: ManualSessionProfile; taskId: string; requestId: string; mode: 'create' | 'claim' }
process.once('message', (input: Input) => {
  const store = new TaskStore(input.path, { manualSessions: { profiles: [input.profile] } });
  process.send?.({ ready: true });
  process.once('message', () => {
    if (input.mode === 'create') {
      store.manualSessions!.create(input.taskId, { request_id: input.requestId, profile_id: input.profile.profile_id, expected_version: 1 });
      process.send?.({ created: true });
    } else {
      const created = store.manualSessions!.create(input.taskId, { request_id: input.requestId, profile_id: input.profile.profile_id, expected_version: 1 });
      const execution = store.manualSessions!.claim('8e8d65d9-6f2e-4f2e-a99d-594f5d6b18c3');
      process.send?.({ created, execution });
    }
  });
});
// Keep the WAL owner alive until the parent deliberately SIGKILLs it.
setInterval(() => {}, 1_000);
