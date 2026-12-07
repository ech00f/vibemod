# Durable jobs: interface и проверенные гарантии

Статус: реализован изолированный `@vibemod/jobs`, 2026-12-06 UTC. Исходная ревизия worktree: `bf70c3ecbc06f3c03d877a01ac6d8f42d80a236c`, branch `feat/durable-job-queue`. Существующие незакоммиченные исходники, tests и package configuration продолжены; реализация не начиналась заново.

Этот срез реализует SQLite queue для T-03 из [roadmap](../MVP-ROADMAP.md). Подключение к control, runtime manager, Task engine и HTTP в этот commit не входит. Проверенные результаты ниже относятся к module и его настоящему SQLite storage; запуск GMod, model sessions и container lifecycle не проверялись.

## Размещение и владение

`DurableJobs` принимает **уже открытый caller-owned `DatabaseSync`** из встроенного `node:sqlite`, работает синхронно и никогда не открывает отдельную product DB, не закрывает переданный handle и не меняет его PRAGMA configuration. Поддерживаемый runtime — Node `>=24.12.0`, package — ESM TypeScript без production dependencies.

Control остаётся единственным product DB writer согласно [architecture](../ARCHITECTURE.md) и [ADR-0003](../adr/0003-control-and-storage.md). Executor/runtime worker вызывает control, а не открывает SQLite напрямую. Два независимых WAL connections в tests проверяют serialization и fencing при конкуренции; это не изменение product topology.

Caller заранее включает `journal_mode=WAL` на локальном filesystem, выбирает `busy_timeout`, durability/checkpoint/backup policy и закрывает handle при shutdown. In-memory и non-WAL handles отклоняются. Состояние хранится в `vibemod_jobs_meta`, `vibemod_jobs_queue`, `vibemod_jobs_receipts`; indexes имеют тот же prefix. Module schema marker находится в `vibemod_jobs_meta.schema_version = 1`, **глобальный `PRAGMA user_version` не используется**. Неизвестная schema version отклоняется.

Constructor принимает `kinds`, optional `clock`, `max_concurrency`, `max_jobs`. Отсортированный registry и оба limits сохраняются в metadata; повторное открытие с другим registry/limits отклоняется. Clock не входит в persisted configuration. Изменение durable configuration и schema требует будущей явной migration, а не изменения flags при restart.

## Восемь методов

Все параметры — plain data objects; неизвестные поля и accessor properties отклоняются. Ошибки домена — `JobsError` с machine-readable `code`. Public types экспортируются из package entry.

| Метод | Результат и обязательства caller |
| --- | --- |
| `enqueue({ kind, payload, idempotency_key, resource_key?, max_attempts?, retry_delay_ms?, available_at? })` | Возвращает `Job` с generated UUID. Канонически тот же request возвращает существующий job даже при terminal status/capacity. Конфликтующее повторное использование key отклоняется. |
| `claim({ owner, lease_ms })` | Возвращает один готовый `Job` или `null`. Выбирает `available_at`, затем insertion order; увеличивает attempt и выдаёт новый durable fencing token. |
| `heartbeat({ job_id, owner, fencing_token, lease_ms })` | Продлевает только живую `leased` ownership; меньшая duration не сокращает существующий deadline. Неверный owner/token, истечение и cancellation отклоняются. |
| `finish({ job_id, owner, fencing_token, outcome, result, retryable? })` | Live-owner ACK об освобождении ресурса; возвращает immutable `FinishReceipt`. `outcome` — `succeeded`, `failed`, `cancelled`. Только `failed` требует boolean `retryable`. |
| `cancel({ job_id })` | Queued job сразу становится `cancelled`; активный сохраняет ownership и resource gate до ACK/reconciliation. Terminal/repeated cancellation идемпотентна. |
| `reconcile({ limit? })` | Bounded scan переводит истёкшие `leased`/`cancelling` в `reconciling`, возвращает held jobs для доверенного control/runtime manager. Ни slot, ни resource не освобождаются. |
| `reconcile({ job_id, fencing_token, resource_clear: true })` | Отдельный режим того же метода. После scan доверенный caller подтверждает отсутствие/остановку старых effects. Matching attempt освобождается: cancellation → `cancelled`, exhausted budget → `failed`, иначе delayed `queued`. |
| `get({ job_id })` | Текущий `Job` либо `null`; без lifecycle mutation. |
| `list({ limit?, status?, after_id? })` | Bounded insertion-order page, optional status и exclusive ID cursor. Неизвестный cursor отклоняется; чтение не выполняет reconciliation. |

В таблице два режима `reconcile` занимают две строки; public methods ровно восемь: `enqueue/claim/heartbeat/finish/cancel/reconcile/get/list`.

`Job` содержит kind/payload/idempotency/resource identity, status, attempt/budget, retry delay/availability, timestamps, lease owner/deadline/token, cancellation flag, последний result и failure reason. `FinishReceipt` содержит job/owner/token, outcome/result/retryable, acceptance timestamp и `status_after` **того attempt**.

## Транзакции и публикация

Все mutations используют savepoints на **том же handle**. Их можно включать в caller `BEGIN IMMEDIATE` или savepoint вместе с Task и outbox writes. Constructor также участвует в caller transaction. Вне неё constructor сначала делает собственный короткий `BEGIN IMMEDIATE`, чтобы конкурентная schema inspection не создала WAL read-to-write upgrade race. Никакая операция не commit'ит существующую caller transaction.

Форма будущего control integration; `writeTaskAndOutbox` — код caller на том же `controlDb`, не функция queue:

```ts
import { DurableJobs } from '@vibemod/jobs';

const jobs = new DurableJobs(controlDb, {
  kinds: ['runtime.start', 'planner.wake'],
});

controlDb.exec('BEGIN IMMEDIATE');
try {
  writeTaskAndOutbox(controlDb);
  jobs.enqueue({
    kind: 'runtime.start',
    idempotency_key: `runtime-start:${runId}:${sourceDigest}`,
    resource_key: 'host/game',
    payload: { task_id: taskId, run_id: runId, source_digest: sourceDigest },
    max_attempts: 3,
  });
  controlDb.exec('COMMIT');
} catch (error) {
  if (controlDb.isTransaction) controlDb.exec('ROLLBACK');
  throw error;
}
```

Значения, возвращённые до caller `COMMIT`, **предварительные**. Нельзя отправлять работу, внешний fencing token или completion ACK до commit. Rollback откатывает jobs, attempts, tokens, receipts, schema initialization и metadata вместе с Task/outbox. В частности, token из aborted transaction может снова быть выдан; он никогда не должен достигать внешнего executor.

Mutations первым write сериализуют contenders до capacity/claim reads. SQLite busy/storage errors передаются caller; скрытых retry loops нет. Caller выбирает timeout и при `SQLITE_BUSY_SNAPSHOT` повторяет всю внешнюю transaction после rollback. Предпочтителен короткий `BEGIN IMMEDIATE` до чтений, участвующих в state mutation.

## Lease, cancellation и восстановление

```mermaid
stateDiagram-v2
    queued --> leased: claim / attempt + 1 / new token
    queued --> cancelled: cancel
    leased --> cancelling: cancel
    leased --> succeeded: live finish ACK
    leased --> failed: live failure ACK / terminal
    leased --> queued: live retryable failure ACK / budget remains
    cancelling --> cancelled: live cancelled ACK
    leased --> reconciling: expired / reconcile scan
    cancelling --> reconciling: expired / reconcile scan
    reconciling --> queued: trusted resource_clear / budget remains
    reconciling --> failed: trusted resource_clear / budget exhausted
    reconciling --> cancelled: trusted resource_clear / cancellation requested
```

Expiry сама по себе не разрешает reuse. `leased`, `cancelling`, `reconciling` держат global slot и optional `resource_key`, включая истёкшие leases и последнюю разрешённую попытку. Partial unique index не допускает двух held jobs на один resource. Другой доступный resource может использовать отдельный slot, только если явно повышен global limit. Значение по умолчанию — **один held attempt на всю queue**, независимо от kind/resource/owner.

`finish` — утверждение живого owner, что его effects завершены/остановлены и ресурс свободен. Это обязательство действует для success, failure и cancellation; `result: null` не отменяет ACK semantics. Для cancelling attempt разрешён только `outcome: 'cancelled'`. Cancellation блокирует heartbeat и новые claims на held resource, но не обрывает внешний процесс сама.

После lease expiry owner не может сделать новый heartbeat/finish, даже с outcome cancelled. Trusted reconciler сначала получает expired attempt через scan, затем проверяет actual runtime generation/receipts, останавливает только принадлежащие attempt процессы и лишь после этого передаёт matching fencing token с `resource_clear: true`. Module проверяет token/state и явное подтверждение; факт остановки он самостоятельно не наблюдает. ACK до scan или с token предыдущей ownership отклоняется.

Reconciliation не объявляет потерянную работу успешной. При доступном budget она возвращает job на retry; новый handler должен сверить durable idempotency/side-effect receipt перед внешним действием. Повтор reconcile ACK после уже принятого освобождения возвращает state error: при потерянном ответе control сверяет `get` и текущий token, а не предполагает повторное владение.

Fencing sequence глобальна для queue, сохраняется между jobs, attempts и restart. Все новые heartbeat/finish проверяют `(job_id, owner, fencing_token)` и `lease_deadline > now`. Clock — доверенные integer Unix milliseconds control; наблюдаемое время сохраняется как неубывающий watermark. Domain rejection сохраняет только этот watermark, откатывая остальные changes, поэтому увиденная expiry не оживает после backward-clock/restart. Внешний caller rollback откатывает и этот предварительный watermark.

**Database fencing не останавливает Docker, shell, model session или GLua.** Runtime manager должен проверять актуальную ownership/generation при принятии и исполнении команд. Module не содержит Docker/model/shell/network adapters, scheduler loop или внешних effects. At-least-once delivery требует caller idempotency и reconciliation; exactly-once внешних effects не обещается.

## Receipts и retries

На каждый принятый `finish` хранится receipt по `(job_id, fencing_token)` с owner и каноническим request. Идентичный повтор возвращает тот же receipt без mutation, даже после expiry, restart, cancellation или выдачи следующего lease. Это ответ о старом attempt; за текущим состоянием нужно обращаться к `get`. Иной result/outcome/retryable даёт `receipt_conflict`; другой owner — `lease_lost`.

Attempt расходуется только при успешном claim. Retryable failure возвращает queued job на `now + retry_delay_ms`, если attempt budget ещё есть; иначе terminal `failed` с `attempts_exhausted`. Non-retryable failure даёт `worker_failed`. Expired attempts используют тот же budget после trusted reconciliation. Cancellation не создаёт дополнительный retry. Finish/receipt и переход состояния атомарны.

Idempotency keys, terminal jobs и receipts удерживаются, поэтому replay не создаёт новую работу. Capacity — явный предел retained jobs; eviction/pruning здесь нет. Очистка и сохранение replay guarantees требуют отдельной retention policy/migration.

## Limits и ошибки

| Поле/данные | Предел / default |
| --- | --- |
| Registered kinds | Dense plain array: 1..64 unique lowercase identifiers, `[a-z][a-z0-9._-]*`, ≤64 UTF-8 bytes |
| IDs, owners, idempotency/resource keys | Непустой корректный Unicode-текст ≤200 UTF-8 bytes без Unicode General Category `Cc` (U+0000–U+001F, U+007F–U+009F) и lone UTF-16 surrogates (`Cs`) |
| Payload и finish result | Каждый ≤65,536 bytes канонического JSON, ≤4,096 nodes, depth ≤32 |
| JSON values | Plain data objects/dense arrays; finite numbers и safe integer values; без cycles, accessors, custom prototypes, undefined, bigint, functions, sparse arrays или extra array properties |
| `lease_ms` | Integer 1..3,600,000; absolute deadline также должен оставаться safe integer |
| `max_attempts` | Integer 1..20, default 3 |
| `retry_delay_ms` | Integer 0..86,400,000, default 1,000 |
| `available_at`, clock, tokens | Неотрицательные safe integer milliseconds/tokens; выданный token ≥1 |
| `max_concurrency` | Integer 1..32, default 1 |
| `max_jobs` | Integer 1..100,000, default 10,000, включая terminal jobs |
| List/reconcile scan `limit` | Integer 1..100, default 100 |

Invalid kinds/JSON/fields/numbers дают `invalid_input`. Другие codes: `capacity`, `idempotency_conflict`, `receipt_conflict`, `lease_lost`, `not_found`, `invalid_state`, `schema_mismatch`, `configuration_mismatch`. Null/undefined, переданные вместо optional numeric value, не считаются отсутствующим полем. Переполнение deadline/token отклоняется до выдачи ownership.

Identity text проверяется до SQLite bindings и использования keys: все 65 Unicode `Cc` code points (C0 U+0000–U+001F, DEL U+007F и C1 U+0080–U+009F), а также lone high/low UTF-16 surrogates (`Cs`) дают `invalid_input`. Отказ не резервирует key, не расходует attempt/token, не меняет live lease и не создаёт/меняет finish receipt. Корректный non-ASCII текст, astral surrogate pairs и U+FFFD сохраняются без normalization; composed/decomposed формы остаются разными identities. Format characters (`Cf`), в том числе U+00AD/U+200D/U+2060/U+FEFF, не являются `Cc` и разрешены. Identity-ограничение не распространяется на строки и object keys внутри payload/result: они проходят прежнее JSON escaping и могут содержать controls и escaped lone surrogates.

JSON arrays требуют обычный `Array.prototype`, включая вложенные значения payload и finish result. Subclasses, изменённые/null prototypes и accessor entries отклоняются без выполнения getters; plain/frozen dense arrays разрешены.

Registry `kinds` проверяется до обращения к DB: требуется обычный `Array.prototype`, собственный enumerable data property для каждого index и отсутствие дополнительных string/symbol properties. Sparse arrays, accessors, custom prototypes/subclasses и собственные array methods отклоняются без вызова getters или custom methods. Frozen plain arrays разрешены. Имена копируются и сортируются только после проверки; invalid registry не инициализирует schema и не закрепляет durable configuration.

## Evidence

Историческая проверка исходного isolated slice 2026-12-06 UTC, до исправления registry:

- Host Node `v26.11.1`: package `build`, strict source+test `typecheck`, `test` — **13 passed, 0 failed**.
- Pinned dev tooling: TypeScript `5.9.3`, tsx `4.23.15`, `@types/node` `26.6.11`; использованы уже существующие ignored package-local tools и local `node_modules` symlink. Root manifest/lockfile не менялись.
- Compiled ESM JavaScript из production build: **13 passed, 0 failed** в Node `v24.23.0`, image ID `sha256:b7d93c144597429bfdb75e2c8b84fc5aa0e95d2bdd9519eb81f597a7b7749428` (`vibemod-control:integration`). Эта историческая container-проверка после registry fix не повторялась.
- Isolated container: network none, UID/GID `1000:1000`, read-only root/source mount, без Docker socket/product DB mounts; `cap-drop ALL`, no-new-privileges, 384 MiB RAM, 1 CPU, 128 pids, 64 MiB tmpfs. Контейнер удалён после проверки; running product services не использовались.
- Настоящие file-backed WAL tests включают два connection/две одновременно claim'ящие worker threads, default global slot, shared-resource exclusion, expiry/cancel gate, abrupt child process exit/restart, durable fencing, backward clock после rejected heartbeat, immutable retry receipts при новой ownership, попытки/retry delay/exhaustion, caller Task/outbox rollback+commit, rollback предварительных claim/finish receipts, nested schema initialization и неизменность `user_version`, strict JSON/number/list limits и ownership caller handle.

Повторная проверка registry fix 2026-12-06 UTC, starting commit `2f68bb4dcc2e74430656cb52cca33b4bd18cdc80`:

- До изменения source новый public-interface test с `kinds: new Array(1)` дал **1 failed**, exit 1, `Missing expected exception`. После исправления — **16 passed, 0 failed**: исходные 13 tests и три registry regressions.
- Host Node `v26.11.1`: strict source+test `typecheck`, production `build`, все **16 tests passed** через существующий tsx.
- Exact minimum Node `v24.12.0`: strict source+test `typecheck` и production `build` завершились с exit 0; compiled tests против production ESM из этого build — **16 passed, 0 failed**. Использован существующий read-only binary из соседнего evidence worktree; downloads и container/runtime mutations не выполнялись.
- Regressions проверяют fresh WAL DB после sparse registry; ещё 24 malformed registries/names проверяют empty/duplicate/length bounds, non-array values, holes, accessors, non-enumerable entries, extra string/symbol properties, custom methods/prototypes/subclasses. Отказ оставляет SQLite `schema_version` неизменным и не открывает transaction; valid construction и enqueue затем работают на том же DB. Getter/custom-method counters остаются нулевыми.
- Valid frozen plain array с 64 unique kinds, включая identifier ровно 64 bytes, принимает все kinds; повторное открытие с обратным порядком сохраняет configuration и jobs. Single-kind registry проверяется после invalid input. Независимый финальный verdict по этому fix не заявляется.

Проверка Unicode identity и JSON array prototypes 2026-12-06 UTC, starting commit `755c52767258c22f352e818703a950dd9cc5dc31` (чистая база после registry fix):

- Неизменённая база на host Node `v26.11.1`: **16 passed, 0 failed**. Constructor, registry validation, package configuration и исходные 16 tests в этом patch не изменялись.
- Unicode red, до изменения `text()`, на **обоих** Node `v26.11.1` и exact minimum `v24.12.0`: **6 failed, 1 passed**, exit 1. Отдельно упали high/low surrogate cases для owner, idempotency/resource keys и job IDs с `Missing expected exception`; valid Unicode/escaped JSON case уже проходил. Локальные ignored logs: [host](../../packages/jobs/.validation/unicode-red-host.log), [minimum](../../packages/jobs/.validation/unicode-red-node24.log).
- Array red, после Unicode fix, но до проверки prototype: **2 failed, 0 passed**, exit 1 на обоих runtimes. `Array` subclass принимался и как вложенный payload, и как вложенный finish result; оба отказа были `Missing expected exception`. Локальные ignored logs: [host](../../packages/jobs/.validation/arrays-red-host.log), [minimum](../../packages/jobs/.validation/arrays-red-node24.log).
- Итог на **каждом** runtime: strict source+test `typecheck` и production `build` — exit 0; source suite через существующий tsx — **25 passed, 0 failed**; compiled tests против production ESM — **25 passed, 0 failed**. Перед compiled run emitted `src` заменён тремя production JS files из `dist`, идентичность проверена `cmp`.
- Девять новых tests проверяют high/low surrogates в claim/heartbeat/finish и receipt replay, idempotency/resource identity, все job-ID boundaries (`get/cancel/heartbeat/finish/reconcile/list` cursor), отсутствие расхода attempt/token, poisoned keys и потери live lease после отказа. Положительные cases сохраняют non-ASCII/astral pairs/U+FFFD, различие composed/decomposed identities, escaped JSON surrogates и replay после reopen.
- Payload и result проверяют по шесть malformed array variants: subclass, custom inherited/null/object prototypes, inherited `toJSON` getter и accessor index. Getter counters остаются 0; отказ не резервирует key, не освобождает lease и не создаёт receipt. Вложенные plain/frozen arrays принимаются и сохраняют canonical replay.
- Использованы существующие ignored TypeScript `5.9.3`, tsx `4.23.15` и read-only binary `../../../evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node` из `packages/jobs`. Downloads, Docker и изменения других worktrees не выполнялись. Это авторская module-проверка, независимый combined-tree verdict не заявляется.
- Полные локальные ignored logs итоговых suites: [host source](../../packages/jobs/.validation/final-host-source.log), [host production/typecheck/build](../../packages/jobs/.validation/final-host-production.log), [minimum source](../../packages/jobs/.validation/final-node24-source.log), [minimum production/typecheck/build](../../packages/jobs/.validation/final-node24-production.log). Эти logs не входят в source commit; результаты и команды сохранены здесь.

Проверка полного запрета Unicode `Cc` в identity text 2026-12-07 UTC, starting commit `e3a9507670c93914c08210046fea9fbcf6dcd367` (чистый `feat/durable-job-queue` после предыдущих fixes):

- До изменения source четыре добавленных public-interface tests на **обоих** Node `v26.11.1` и exact minimum `v24.12.0` дали **3 failed, 1 passed**, exit 1. Keys, claim owner и job-ID boundary принимали C1 и падали с `Missing expected exception`; положительный Unicode/JSON case уже проходил. Red запускался с `--test-name-pattern='Unicode (controls|boundaries)'`. Локальные ignored logs: [host red](../../packages/jobs/.validation/unicode-cc-red-host.log), [minimum red](../../packages/jobs/.validation/unicode-cc-red-node24.log).
- Source fix — только расширение диапазона DEL до U+007F–U+009F в identity `text()`. Constructor, registry, JSON validator, package configuration и исходные **25 tests** не менялись; исходный test file проверен как byte-for-byte неизменённый prefix.
- На **каждом** runtime strict source+test `typecheck` и production `build` — exit 0; source suite — **29 passed, 0 failed**; compiled tests против production ESM — **29 passed, 0 failed**. Перед каждым compiled run три emitted `src` files заменены production JS из `dist`, идентичность проверена `cmp`.
- Три negative tests перебирают все **65** `Cc` code points, включая весь C1 U+0080–U+009F: idempotency/resource keys, owner в `claim/heartbeat/finish` и receipt replay, job ID в `get/cancel/heartbeat/finish/reconcile/list` cursor. Public observations подтверждают сохранность jobs, keys, shared-resource gate, attempt/token, live lease и immutable receipt после отказа; первый valid claim получает attempt/token 1.
- Положительный test сохраняет 13 identities: U+0020/U+007E/U+00A0, `Cf` U+00AD/U+200D/U+2060/U+FEFF, U+D7FF/U+E000, U+FFFD, astral pair и разные NFC/NFD формы. Payload/result strings и object keys со всеми `Cc` и lone surrogates проходят прежний JSON round trip, включая receipt replay после reopen.
- Использованы только существующие ignored TypeScript `5.9.3`, tsx `4.23.15` и read-only Node `v24.12.0` binary из evidence worktree. Новые logs: [host green](../../packages/jobs/.validation/unicode-cc-green-host.log), [minimum green](../../packages/jobs/.validation/unicode-cc-green-node24.log). Downloads, Docker, product services и запись в другие worktrees не выполнялись. Это авторская module-проверка; новый независимый Standards/Spec или combined-tree verdict не заявляется.

Команды итоговой проверки (включая последний `Cc` fix) из `packages/jobs`, с уже существующим `.validation/compiled/package.json` (`{"type":"module"}`):

```sh
set -eu
JOBS_NODE24=../../../evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node
for JOBS_NODE in node "$JOBS_NODE24"; do
  "$JOBS_NODE" --version
  "$JOBS_NODE" --import tsx --test --test-reporter=spec test/jobs.test.ts
  "$JOBS_NODE" node_modules/typescript/bin/tsc -p tsconfig.test.json
  "$JOBS_NODE" node_modules/typescript/bin/tsc -p tsconfig.json
  "$JOBS_NODE" node_modules/typescript/bin/tsc -p tsconfig.test.json --noEmit false --outDir .validation/compiled --declaration false --sourceMap false
  cp test/claim-worker.mjs .validation/compiled/test/claim-worker.mjs
  cp dist/index.js dist/types.js dist/validation.js .validation/compiled/src/
  cmp dist/index.js .validation/compiled/src/index.js
  cmp dist/types.js .validation/compiled/src/types.js
  cmp dist/validation.js .validation/compiled/src/validation.js
  "$JOBS_NODE" --test --test-reporter=spec .validation/compiled/test/jobs.test.js
done
```

Исторические команды из `packages/jobs` с установленными pinned dev tools:

```sh
npm run build
npm run typecheck
npm test
node node_modules/typescript/bin/tsc -p tsconfig.test.json --noEmit false --outDir .validation/compiled --declaration false --sourceMap false
cp test/claim-worker.mjs .validation/compiled/test/claim-worker.mjs
cp dist/index.js dist/types.js dist/validation.js .validation/compiled/src/
printf '{"type":"module"}\n' > .validation/compiled/package.json
docker run --rm --network none --user 1000:1000 --read-only \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 384m --cpus 1 --pids-limit 128 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --mount "type=bind,src=$(pwd),dst=/jobs,readonly" --workdir /jobs --entrypoint sh \
  sha256:b7d93c144597429bfdb75e2c8b84fc5aa0e95d2bdd9519eb81f597a7b7749428 \
  -c 'node --version && node --test --test-reporter=spec .validation/compiled/test/jobs.test.js'
```

Повторная проверка exact minimum из `packages/jobs`, с уже существующим `.validation/compiled/package.json` (`{"type":"module"}`):

```sh
JOBS_NODE24=../../../evidence/packages/evidence/.validation/node-v24.12.0-linux-x64/bin/node
"$JOBS_NODE24" --version
"$JOBS_NODE24" node_modules/typescript/bin/tsc -p tsconfig.test.json
"$JOBS_NODE24" node_modules/typescript/bin/tsc -p tsconfig.json
"$JOBS_NODE24" node_modules/typescript/bin/tsc -p tsconfig.test.json --noEmit false --outDir .validation/compiled --declaration false --sourceMap false
cp test/claim-worker.mjs .validation/compiled/test/claim-worker.mjs
cp dist/index.js dist/types.js dist/validation.js .validation/compiled/src/
"$JOBS_NODE24" --test --test-reporter=spec .validation/compiled/test/jobs.test.js
```

Control HTTP wiring, shared Task/outbox **product** integration, runtime generation/command fencing, scheduler/worker loop, independent combined-tree review и GMod/model effects — **NOT RUN / не входят в этот isolated module slice**. Queue success не меняет Task/Intent/acceptance state: их lifecycle и human acceptance остаются обязанностью control согласно [Task model](../TASK-MODEL.md).
