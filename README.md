# VibeMod

**Локальная Docker-среда для полного vibe coding Garry’s Mod: web IDE, coordinator, исполнители, проверяющие и настоящая игра.**

Канонический repository: [ech00f/vibemod](https://github.com/ech00f/vibemod). План и ответы владельца: 6 декабря 2026 года. Агентная структура и разделение на Tasks берут за референс [ARTEX](https://github.com/BaaRai/ARTEX), с адаптацией под разработку GMod.

**Реализованы первый локальный срез Tasks и отдельные runtime foundations.** Control хранит проекты, задачи, сообщения и события в SQLite; React UI работает с настоящим API и показывает read-only диагностику наблюдаемого host/container. Есть Docker/Compose для control + web и отдельный opt-in GLua diagnostic addon.

`@vibemod/jobs` реализует durable очередь с leases, fencing tokens, cancellation и явным подтверждением освобождения ресурса. `@vibemod/evidence` проверяет bridge batches, сохраняет события и receipts с provenance в caller-owned WAL SQLite и читает bounded spool без удаления файлов. В optional manual-session control оба пакета используют единственный WAL handle `TaskStore`: одна session держит один Job `host/game` до точного подтверждения очистки. Канонические browser-safe evidence types экспортируются из contracts, evidence сохраняет type-only совместимость. Agent executor, intent engine, review/acceptance receipts и игровой worker ещё не реализованы. [Исторические проверки foundations и image identity](docs/development/2026-12-07-foundations.md); [текущий manual-session wire](docs/development/MANUAL-SESSIONS-CONTROL.md).

`@vibemod/workspace` отдельно предоставляет scoped source readers, owned Git worktrees, version-guarded edits и immutable `SourceSnapshot`/CAS. Исправленный package сохранён без изменений; историческая workspace-интеграция проверила **327 TypeScript tests**, включая **63 workspace tests**, на Node 26.11.1 и 24.12.0. Пакет ещё не подключён к coordinator, Tasks или runtime delivery. [Контракт workspace](docs/development/SOURCE-WORKSPACE.md), [точные проверки/ограничения интеграции](docs/development/2026-12-07-workspace-integration.md) и [итоговый независимый review](docs/development/2026-12-07-workspace-review.md). Standards и Spec итогового combined source tree — **READY**; фактический Docker image, runtime delivery и human acceptance этим не подтверждаются.

## Запуск первого среза

Нужны Node >=24.12 и pnpm 12.13.0 (версия закреплена в package manager и lockfile). Из корня repository:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Открыть `http://127.0.0.1:4310`. Для разработки `pnpm dev` сначала последовательно собирает contracts/jobs/evidence/runtime, затем запускает существующие contracts/control/web watchers и Vite: UI на `http://127.0.0.1:4311`, `/api` проксируется в control. Встроенных demo-проектов и поддельных agents/runs нет: создайте проект и задачу. Критерии приёмки задаются при создании; отправленная в очередь Task остаётся `queued`, пока не появится настоящий executor. Доступны уточнение, pause/resume, отмена и архивирование разрешённых состояний.

Локальные данные: ignored `.vibemod/control.sqlite` с WAL; `VIBEMOD_DATA_DIR` меняет data root. `HOST` и `PORT` меняют bind (по умолчанию `127.0.0.1:4310`). Session bootstrap выполняет UI; записи проектов/задач сохраняются после перезапуска, browser session открывается заново. Списки загружаются страницами по 100 через «Ещё проекты»/«Ещё задачи»; выбранные в URL записи восстанавливаются отдельно. До полной загрузки поиск и счётчики охватывают загруженные задачи.

Для control + production web в Node 24 контейнере:

```sh
docker compose up --build -d
# Остановка с сохранением именованного data volume:
docker compose down
```

Compose публикует только `127.0.0.1:4310`, использует пользователя `node`, read-only rootfs, persistent SQLite volume и ограниченный tmpfs. В control нет Docker socket, host Steam, GPU/display или игровых процессов. Диагностика в UI описывает контейнер, а не способности host. Host-диагностика: `pnpm --silent run doctor` (в pnpm 12 нужен явный `run`: одноимённая встроенная команда проверяет сам package manager); exit `1` означает missing/error prerequisite, `2` — container/unknown, `0` — только prerequisite pass. `game_readiness` и `graphics_context` остаются `unknown`.

```sh
pnpm typecheck
pnpm test
pnpm test:smoke
pnpm run test:smoke:workspace
pnpm run test:smoke:manual-control
pnpm test:browser
pnpm test:docker
```

`test:smoke` проверяет собранный CLI, static assets, HTTP/CAS, pause/resume, перезапуск SQLite и настоящий runtime import на временных данных, затем совместимость jobs/evidence на одном WAL handle и compiled workspace Git/worktree/CAS smoke. `test:smoke:workspace` отдельно собирает workspace и запускает тот же public-export smoke. Свежая workspace-интеграция запускала его напрямую; aggregate `test:smoke`, содержащий doctor, не запускался. `test:browser` дополнительно требует локальный Chromium (`CHROMIUM_PATH` переопределяет executable) и проверяет 101 проект/101 задачу, страницы, поиск, URL/reload и доступность runtime-кнопки на 390px. `test:docker` собирает image и проверяет production HTTP/диагностику/перезапуск в nonroot/read-only контейнере на временном loopback-порту; существующий listener 4310 не останавливается. `VIBEMOD_SMOKE_IMAGE` позволяет проверить уже собранный image. Smoke останавливают свои процессы и удаляют только собственные временные данные/labelled Docker resources; image/build cache остаются локально. Команды/ограничения GLua addon — в [GLua bridge](docs/development/GLUA-BRIDGE.md); игровой engine этим foundations-срезом не проверяется. Проверки первого UI — в [integrated verification](docs/development/2026-12-06-integration.md), новые **264** теста, minimum Node и production packaging — в [foundations evidence](docs/development/2026-12-07-foundations.md).

## Подготовка native Linux runtime

Отдельные helpers в `infra/runtime` готовят клиентский контейнер и anonymous app4020 server без изменения host Steam. [SRCDS bootstrap](docs/development/SRCDS-BOOTSTRAP.md) сохраняет evidence трёх настоящих server-only запусков с картой, bridge heartbeat и отдельной Lua error. Эти игровые runs относятся к историческому image; новый guarded image проверен только overlay/help/hash и read-only inspection, без повторного запуска карты.

[Native client preparation](docs/development/CLIENT-BOOTSTRAP.md) включает отдельный state volume, strict-local import, amd64/i386 hardware EGL и private nested GLX. Steam UI/login, paid app4000 install, native game launch, client realm, соединение с сервером и capture **ещё не проверены**. Ручной [owner-login wizard](infra/runtime/client/owner-login.sh) предназначен для собственного graphical terminal; credentials вводятся только в Steam window. Он не запускался агентом и не заменяет дальнейший игровой smoke.

Оба bootstrap helper-модуля прошли независимые Standards/Spec и combined-tree review, **31 client + 22 SRCDS fixture tests**. [Сводка интеграции, исправленных guards и границ evidence](docs/development/2026-12-07-runtime-preparation-review.md). Полный M0 остаётся открыт.

В repository добавлен отдельный [runtime session driver](docs/development/RUNTIME-MANAGER-DRIVER.md) на Python stdlib: bounded lifecycle interface, trusted profiles, fresh authorization, exact container identity, persistent target lock и crash interlock. Это source-only foundation; финальные независимые Standards/Spec reviews дали **READY**, исходный P2 exact-identity replay закрыт. Проверены **108 helper fixtures** и **14 дополнительных Spec probes**; [review record](docs/development/2026-12-07-session-driver-review.md) фиксирует точный snapshot и границы результата. Driver ещё не соединён с control через runner, ручной server session из UI пока нет. Optional control wire уже реализован: шесть public routes и семь private POST routes через отдельный UDS с execution grant, точной claim/identity и browser-header rejection; [контракт и ограничения](docs/development/MANUAL-SESSIONS-CONTROL.md). Это source-only срез без нового manager service, provisioned configuration или game launch. Deadline processing зависит от запросов; автономного idle watchdog и гарантированного wall-clock shutdown при outage нет. `python3 -B -m manager` из `infra/runtime` намеренно завершается с кодом `2`.

Driver поставляется в source repository, **не в production control image**: финальный control stage не копирует `infra/runtime`. Docker socket, новый service или runtime grant не добавлены. `running` описывает только process lifecycle; readiness остаётся неизвестной, source attribution — `incomplete`. `SourceSnapshot` workspace-модуля не подключён к driver; `RuntimeFingerprint` и `DeploymentReceipt` не реализованы, runtime/delivery proof отсутствует. [Source-only интеграция и границы проверок](docs/development/2026-12-07-session-driver-integration.md); целевой следующий срез — [ручная server session](docs/development/NEXT-RUNTIME-SLICE.md).

Отдельная команда для локального Python 3 на Linux запускает client, SRCDS и driver fixtures последовательно, с mocks, fake processes и временными файлами:

```sh
pnpm run test:runtime-helpers
```

Команда использует только Python stdlib и не запускает Docker daemon, игру, Steam или сеть. Helper-команда остаётся отдельной от `pnpm test`; Python требуется только для её явного запуска. Root build/test/typecheck включают workspace и выполняют recursive phase последовательно. Dev/test/typecheck сначала выполняют serial `build:control-prerequisites` для contracts/jobs/evidence/runtime. Для standalone build `@vibemod/evidence` сначала нужен build contracts, поскольку emitted declarations используют его shared types; standalone jobs остаётся без production dependencies. Эти source tests не устанавливают native runtime readiness.

Отдельный `test:smoke:manual-control` последовательно собирает closure `@vibemod/control...` и загружает public package exports из production JS без TS loader. Два synthetic scenarios проверяют optional404/default-memory Tasks и configured HTTP injection + настоящий private HTTP-over-UDS, WAL reopen, CAS/receipt replay, exact ownership/cleanup, numeric evidence pages и negative headers/fields/phases. Socket и WAL временные, grant генерируется в памяти; smoke не вызывает diagnostics/doctor, не открывает public TCP listener и не обращается к Docker или игре. [Точная интеграционная проверка и пропущенные gates](docs/development/2026-12-07-manual-control-integration.md); независимые Standards и Spec для combined control source `ea33a908` — **READY**, по каждой оси **0 source findings** ([итоговый source review и отдельная история процесса](docs/development/2026-12-07-manual-control-review.md)); новый документационный snapshot требует отдельного узкого Standards + Spec review до публикации.

## Целевая архитектура

В полном цикле владелец открывает web IDE, создаёт Task и описывает задачу. Coordinator уточняет требования, делегирует код исполнителям, получает независимые verdicts и показывает готовый результат. После приёмки — local commit и настроенный push в GitHub/GitLab/Gitea или другой Git remote.

```mermaid
flowchart LR
    T[Task и вопросы] --> C[Coordinator / Planner]
    C --> I[Implementers]
    I --> V[Reviewers: GLua / state / кадры]
    V -->|Исправления| I
    V --> F[Проверка совместного tree]
    F --> A[Приёмка владельцем]
    A --> G[Commit / optional push]
    G --> M[Общая память проекта]
    M --> C
```

Главный агент source code не пишет. Исполнители работают в отдельных worktrees; reviewers проверяют точную итоговую версию. Целевая Task объединяет диалог, план, intents, граф выполнения, traces, budgets и историю. Project Graph с заметками, кодом, решениями и свидетельствами станет общим, с тематическими вкладками. В первом срезе доступны persistent диалог, budgets, lifecycle и события; остальные вкладки объясняют ещё отсутствующий engine.

Linux GMod client и SRCDS запланированы на компьютере владельца в Docker, вместе с control и исполнением. Один игровой стенд будет использоваться по очереди; запуск по потребности и редкие кадры должны снижать idle-нагрузку. Внешняя модель доступна по API; hosted DB, память, search и telemetry не требуются. Steam bootstrap/update и optional Git sync — отдельно настраиваемые каналы; полный offline Steam не предполагается без проверки. Windows — после Linux MVP.

## Документы

| Что открыть | Ссылка |
| --- | --- |
| Первый реализованный Tasks/control/UI/diagnostics interface | [Первый срез](docs/IMPLEMENTATION-01.md) |
| Проверки интеграции, команды и границы evidence | [Integrated verification](docs/development/2026-12-06-integration.md) |
| Независимые Standards/Spec reviews и подтверждение первого combined tree | [Ревью первого среза](docs/development/2026-12-06-review.md) |
| Durable jobs: interface, lease/resource-clear semantics и ограничения | [Durable jobs](docs/development/DURABLE-JOBS.md) |
| Bridge ingestion: validation, provenance, receipts и preserve-only spool | [Evidence ingestion](docs/development/EVIDENCE-INGESTION.md) |
| Optional manual-session control: public/private wire, ownership и cleanup | [Manual sessions control](docs/development/MANUAL-SESSIONS-CONTROL.md) |
| Manual-control integration: обе Node versions, compiled smoke и ограничения | [Manual-control evidence](docs/development/2026-12-07-manual-control-integration.md) |
| Foundations: 264 теста, exact minimum Node и новый production image | [Foundations evidence](docs/development/2026-12-07-foundations.md) |
| Foundations: независимые оси review и границы публикации | [Foundations review](docs/development/2026-12-07-foundations-review.md) |
| Source workspace: scoped capabilities, immutable snapshots и Git patch contract | [Source workspace](docs/development/SOURCE-WORKSPACE.md) |
| Workspace integration: свежие проверки и ещё не выполненные gates | [Workspace integration](docs/development/2026-12-07-workspace-integration.md) |
| Source-only runtime driver: interface, fencing, uncertainty и deferred control transport | [Runtime manager driver](docs/development/RUNTIME-MANAGER-DRIVER.md) |
| Driver integration: source identity, helper checks и незавершённый review | [Session driver integration](docs/development/2026-12-07-session-driver-integration.md) |
| Следующий ещё не реализованный срез: ручная server session из Task | [Runtime session plan](docs/development/NEXT-RUNTIME-SLICE.md) |
| Исходные ответы и обязательные требования | [Требования владельца](docs/REQUIREMENTS.md) |
| Сценарии, аудитория и состав продукта | [Концепция](docs/PRODUCT.md) |
| Разделение на Tasks, экраны и lifecycle | [Модель Tasks](docs/TASK-MODEL.md) |
| Local Docker, ресурсы, SQLite и module interface | [Архитектура](docs/ARCHITECTURE.md) |
| Coordinator, intent queue, implementer/reviewer и Git | [Оркестрация](docs/AGENT-ORCHESTRATION.md) |
| Общий Project Graph и Task Execution Graph | [Память и графы](docs/KNOWLEDGE-GRAPH.md) |
| GMod/SRCDS, realm, bridge и capture | [Runtime и отладка](docs/RUNTIME-AND-DEBUGGING.md) |
| Milestones и 20 задач реализации | [MVP roadmap](docs/MVP-ROADMAP.md) |
| 11 технических spikes и неизвестное | [Риски и эксперименты](docs/RISKS-AND-SPIKES.md) |
| Приёмка, recovery и измерение ресурсов | [Evaluation](docs/EVALUATION.md) |
| Термины проекта | [Словарь](GLOSSARY.md) |
| Первичные источники: клиент | [Client research](docs/research/client-runtime.md) |
| Первичные источники: SRCDS/GLua | [Server research](docs/research/server-debugging.md) |
| Проверенное сопоставление с ARTEX | [ARTEX research](docs/research/artex-architecture.md) |

Предложенные trade-offs: [локальные runtime containers](docs/adr/0001-runtime-workers.md), [память с provenance](docs/adr/0002-evidence-backed-memory.md), [лёгкое локальное хранилище](docs/adr/0003-control-and-storage.md), [Tasks и independent review](docs/adr/0004-tasks-and-review.md).

## Первый рубеж

Доказать GMod client + SRCDS внутри Linux Docker на одном host: подключение, GLua ошибки обоих realm, snapshot delivery и непустой кадр. Измерить idle/active RAM/CPU/GPU. Затем провести маленькую механику через coordinator → implementer → independent reviewer → приёмку → Git. Постоянный streaming и широкая parallelism для этого не обязательны.

Точный container GPU/display route, resource caps и допустимый data flow AI требуют spikes; лицензия VibeMod/bridge ещё не выбрана. Использование ARTEX пока архитектурный reference, его код в VibeMod не копировался.

## Workspace и GitHub

`origin` указывает на VibeMod. Разработка и последовательная интеграция ведутся в отдельных feature branches/worktrees; проверенный итог и Git delivery координирует lead. Навигация для последующих агентов — [AGENTS.md](AGENTS.md). Этот срез не выполняет commit/push из UI.
