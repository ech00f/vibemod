#!/usr/bin/env node
import { collect_diagnostics, doctor_exit_code } from './index.js';

try {
  const diagnostics = await collect_diagnostics();
  process.stdout.write(`${JSON.stringify(diagnostics, null, 2)}\n`);
  process.exitCode = doctor_exit_code(diagnostics);
} catch {
  process.stderr.write('Diagnostics failed before a report could be collected.\n');
  process.exitCode = 1;
}
