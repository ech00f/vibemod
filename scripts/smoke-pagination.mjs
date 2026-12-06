import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createControlServer, TaskStore } from '../apps/control/dist/index.js';

const directory = await mkdtemp(join(tmpdir(), 'vibemod-pagination-smoke-'));
const store = new TaskStore(join(directory, 'control.sqlite'));
const projects = Array.from({ length: 101 }, (_, index) => store.createProject({ name: `Project ${index}` })).sort((a, b) => a.id.localeCompare(b.id));
const project = projects.at(-1);
const tasks = Array.from({ length: 101 }, (_, index) => store.createTask({ project_id: project.id, title: `Task ${index}`, request: 'Pagination regression', acceptance_criteria: ['Selectable beyond page one'] })).sort((a, b) => a.id.localeCompare(b.id));
const task = tasks.at(-1);
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise(done => listener.close(done));
const app = await createControlServer({ store, port });
await app.listen({ host: '127.0.0.1', port });
const browser = spawn(process.env.CHROMIUM_PATH ?? 'chromium', [
  '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  `--user-data-dir=${join(directory, 'chromium')}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let socket;
try {
  const endpoint = await new Promise((done, reject) => {
    let output = '';
    const deadline = setTimeout(() => reject(new Error(`Chromium startup timeout: ${output.slice(-1000)}`)), 10000);
    browser.stderr.on('data', chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(deadline); done(match[1]); }
    });
    browser.once('exit', code => { clearTimeout(deadline); reject(new Error(`Chromium exited ${code}: ${output.slice(-1000)}`)); });
    browser.once('error', reject);
  });
  const tabs = await (await fetch(`${String(endpoint).replace('ws:', 'http:').split('/devtools/')[0]}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const handler = pending.get(message.id);
    if (handler) { pending.delete(message.id); message.error ? handler.reject(new Error(message.error.message)) : handler.resolve(message.result); }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
    return response.result.value;
  };
  const waitFor = async (expression, message) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await delay(100);
    }
    const state = await evaluate(`({url: location.href, selected: document.querySelector('#project-select')?.value, projects: document.querySelector('#project-select')?.options.length, text: document.body.innerText.slice(-1800)})`);
    assert.fail(`${message}: ${JSON.stringify(state)}`);
  };
  const url = `http://127.0.0.1:${port}/?project=${project.id}&task=${task.id}`;
  await send('Page.navigate', { url });
  await waitFor(`document.querySelector('#project-select')?.value === ${JSON.stringify(project.id)} && document.querySelector('.task-header h1')?.textContent === ${JSON.stringify(task.title)}`, 'URL must restore project/task beyond the first 100');
  const loadAll = async label => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const clicked = await evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(button => button.textContent.includes(${JSON.stringify(label)})); if (!button || button.disabled) return false; button.click(); return true; })()`);
      if (!clicked) break;
      await delay(200);
    }
  };
  await loadAll('Ещё проекты');
  await loadAll('Ещё задачи');
  await waitFor(`document.querySelector('#project-select')?.options.length === 102 && document.querySelectorAll('.task-card').length === 101`, 'All 101 projects/tasks must be accessible through bounded pages');
  await evaluate(`(() => { const input = document.querySelector('input[type="search"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(task.title)}); input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await waitFor(`document.querySelector('.task-list')?.innerText.includes(${JSON.stringify(task.title)})`, 'Selected task beyond page one must remain searchable');
  await send('Page.reload');
  await waitFor(`document.querySelector('#project-select')?.value === ${JSON.stringify(project.id)} && document.querySelector('.task-header h1')?.textContent === ${JSON.stringify(task.title)}`, 'Reload must preserve selected project/task URL');
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?project=${project.id}&task=00000000-0000-4000-8000-000000000000` });
  await waitFor(`document.querySelector('#workspace')?.innerText.includes('Не удалось открыть задачу')`, 'Missing task URL must show its own detail error');
  await waitFor(`document.querySelectorAll('.task-card').length > 0`, 'Missing selected task must not discard the valid task list');
  await evaluate(`[...document.querySelectorAll('#workspace button')].find(button => button.textContent.trim() === 'К списку').click()`);
  await waitFor(`document.querySelector('.welcome') && document.querySelectorAll('.task-card').length > 0 && !location.search.includes('task=')`, 'Back to list must recover without manual reload');
  await evaluate(`document.querySelector('.task-card').click()`);
  await waitFor(`document.querySelector('.task-header h1')`, 'An existing sidebar task must remain selectable after 404 recovery');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await delay(100);
  const accessibility = await send('Accessibility.getFullAXTree');
  assert.ok(accessibility.nodes.some(node => node.role?.value === 'button' && node.name?.value === 'Диагностика runtime'), 'Runtime diagnostics button must retain its accessible name at 390px');
  await evaluate(`document.querySelector('.runtime-button').click()`);
  await waitFor(`document.querySelector('dialog[open]')?.innerText.includes('Диагностика runtime')`, 'Runtime diagnostics must remain reachable at 390px');
  console.log('PASS Chromium: 101 projects + 101 tasks; bounded pages/search; URL/reload; missing-task 404 recovery; mobile runtime name/reachability');
} finally {
  socket?.close();
  const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : once(browser, 'exit');
  browser.kill('SIGTERM');
  await exited;
  await app.close();
  store.close();
  const target = resolve(directory);
  assert.equal(dirname(target), resolve(tmpdir()));
  assert.ok(basename(target).startsWith('vibemod-pagination-smoke-'));
  await rm(target, { recursive: true, force: true });
}
