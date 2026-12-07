import { JobsError } from './types.js';

export const MAX_JSON_BYTES = 65_536;
export const MAX_LIST = 100;
export const STATUSES = ['queued', 'leased', 'cancelling', 'reconciling', 'succeeded', 'failed', 'cancelled'] as const;

export function invalid(message: string): never { throw new JobsError('invalid_input', message); }

export function record(value: unknown, allowed: readonly string[], required: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a plain object');
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) invalid('Expected a plain object');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) invalid('Unknown input field');
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor) || !descriptor.enumerable) invalid('Input fields must be enumerable data properties');
  }
  for (const key of required) if (!Object.hasOwn(value, key)) invalid(`Missing ${key}`);
  return value as Record<string, unknown>;
}

export function text(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || value.length === 0 || Buffer.byteLength(value) > max || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)) {
    invalid(`${label} must be nonempty well-formed Unicode text of at most ${max} UTF-8 bytes without control characters`);
  }
  return value;
}

export function integer(value: unknown, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid(`${label} is outside its safe integer bounds`);
  return value;
}

export function deadline(now: number, delay: number): number {
  return integer(now + delay, 'deadline', 0);
}

export function canonical_json(value: unknown): string {
  let nodes = 0;
  let bytes = 0;
  const ancestors = new Set<object>();
  function emit(fragment: string): string {
    bytes += Buffer.byteLength(fragment);
    if (bytes > MAX_JSON_BYTES) invalid(`JSON exceeds ${MAX_JSON_BYTES} UTF-8 bytes`);
    return fragment;
  }
  function visit(item: unknown, depth: number): string {
    if (++nodes > 4096 || depth > 32) invalid('JSON exceeds its node/depth budget');
    if (item === null || typeof item === 'boolean') return emit(String(item));
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item))) invalid('JSON numbers must be finite and integers must be safe');
      return emit(JSON.stringify(item));
    }
    if (typeof item === 'string') {
      if (item.length > MAX_JSON_BYTES) invalid('JSON string exceeds byte budget');
      return emit(JSON.stringify(item));
    }
    if (typeof item !== 'object') invalid('Value is not strict JSON');
    if (ancestors.has(item)) invalid('JSON cannot contain cycles');
    ancestors.add(item);
    let output: string;
    if (Array.isArray(item)) {
      if (Object.getPrototypeOf(item) !== Array.prototype) invalid('JSON arrays must have the standard Array.prototype');
      if (item.length > 4096 || Reflect.ownKeys(item).length !== item.length + 1) invalid('JSON arrays must be dense without extra properties');
      output = emit('[') + Array.from({ length: item.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(item, index);
        if (!descriptor || !('value' in descriptor)) invalid('JSON array entries must be data properties');
        return (index ? emit(',') : '') + visit(descriptor.value, depth + 1);
      }).join('') + emit(']');
    } else {
      const keys = Reflect.ownKeys(item);
      if (keys.length > 4096 || keys.some((key) => typeof key !== 'string')) invalid('JSON object has invalid keys');
      const proto: unknown = Object.getPrototypeOf(item);
      if (proto !== null && proto !== Object.prototype) invalid('JSON objects must be plain objects');
      output = emit('{') + (keys as string[]).sort().map((key, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
        if (!('value' in descriptor) || !descriptor.enumerable) invalid('JSON object entries must be enumerable data properties');
        if (key.length > MAX_JSON_BYTES) invalid('JSON key exceeds byte budget');
        return (index ? emit(',') : '') + emit(JSON.stringify(key)) + emit(':') + visit(descriptor.value, depth + 1);
      }).join('') + emit('}');
    }
    ancestors.delete(item);
    return output;
  }
  return visit(value, 0);
}
