# VibeMod: архитектура локальной Docker-среды

Статус: целевая архитектура после ответов владельца, 2026-12-06. Обязательные требования — в [REQUIREMENTS.md](REQUIREMENTS.md). Repository: [ech00f/vibemod](https://github.com/ech00f/vibemod). Текущие реализованные возможности перечислены в [README.md](../README.md); первый Tasks/control/UI/diagnostics срез проверен отдельно в [integration evidence](development/2026-12-06-integration.md). Игровой runtime и agent loop остаются следующими этапами этой архитектуры.

## Размещение

Весь продукт работает на одном Linux-компьютере владельца. Web IDE открывается в локальном браузере; control, executor, runtime manager, игровой клиент и SRCDS запускаются в Docker-контейнерах. Удалённый host не требуется. Наружу выполняются model API calls и явно настроенные каналы подготовки Steam/контента или Git sync.

```mermaid
flowchart TB
    U[Владелец в локальном браузере] --> W[Web IDE]
    subgraph PC[Linux-компьютер владельца / Docker]
        W --> C[Control: проекты, задачи, приёмка]
        C --> DB[(SQLite + artifacts volume)]
        C --> A[Agent executor: model sessions]
        A --> R[Локальный runtime manager]
        R --> GM[GMod client container + GPU/display]
        R --> DS[SRCDS container]
        GM <--> DS
        R --> E[Bridge / errors / кадры]
        E --> C
    end
    A --> M[Внешний API модели]
    C --> G[Подключённый Git remote]
```

`worker` — локальная исполняющая роль, а не обязательная отдельная машина. Windows adapter проектируется позже. На старте поддерживается native Docker Engine на Linux; Docker Desktop/VM и конкретный graphics stack не объявляются поддержанными без проверки.

## Экономия ресурсов как архитектурное требование

- Control хранит состояние в SQLite WAL/FTS5: отдельный PostgreSQL, Redis и graph server не нужны. Только control пишет DB; executor общается с ним через локальный interface. DB лежит на локальном filesystem volume, не на сетевом mount.
- Один активный игровой стенд на проект, по умолчанию не более одного client + одного SRCDS одновременно на весь небольшой host. Staging стартует после освобождения стенда либо при явно достаточном бюджете.
- Субагенты — отдельные задачи/model sessions, а не постоянно работающие тяжёлые процессы. Сначала последовательные executor/reviewer; parallelism ограничен host budget.
- Игровые контейнеры запускаются по потребности. После приёмки или idle timeout можно остановить client/server, сохранив установки и project data.
- Кадры снимаются по запросу/редко с ограничением resolution и retention. Постоянные video streaming и encoder не являются зависимостью MVP.
- Source worktrees лёгкие; игровые app 4000 и 4020 имеют отдельные persistent installations. Не копировать десятки гигабайт игры на каждого субагента. Общие blobs/образы переиспользуются там, где корректны права и режим доступа; общая изменяемая Steam session не размножается.
- CPU/RAM/pids/log size ограничиваются container profile. Cgroup limits не делают GPU бесплатным и не задают универсальный GPU-memory ceiling. Слишком жёсткие лимиты могут вызывать tick lag/OOM; измерять их на стенде S-11.

Профили `lean`, `balanced`, `custom` — намерение UX, их численные defaults выбираются по измерениям. До них не обещать «GMod почти не расходует ресурсов» и не заменять настоящий client серверной имитацией.

## Реальный GMod в контейнере

Клиенту нужны Steam entitlement/session, совместимые libraries, GPU/render path и display. Базовый путь исследования: лицензированная локальная установка/данные в persistent volume, ограниченный device access и выделенная graphical session. Сравнить host display bridge и nested display; принять один маршрут, а не поддерживать все сразу.

Не делать `--privileged`, blanket desktop access или full host filesystem условием поставки. Выдать только проверенные devices/groups и scoped display credentials. Возможность rootless Docker с выбранным GPU/display проверяется отдельно; это пока не подтверждённый контракт.

Runtime manager — единственная доверенная роль, управляющая Docker lifecycle. Если ему нужен Docker socket, его не получают игровые контейнеры и агенты, исполняющие source/shell. Control обращается к маленькому interface запуска профилей; модель не составляет произвольный `docker run`.

Технический gate: клиент внутри контейнера запускает карту, подключается к SRCDS, сообщает client realm и даёт непустой кадр. До этого нельзя считать требование контейнеризации выполненным обычным запуском игры на host. Host-launch допустим только как диагностическое сравнение в spike, а не как незаметная замена требования.

## Шесть module

| Module | Interface для вызывающего | Скрытая implementation |
| --- | --- | --- |
| Workspace | Подготовить исходную ревизию, прочитать diff, получить snapshot | Git, worktrees, version guards, scope файлов |
| Runtime | Capabilities, привести профиль к состоянию, применить snapshot, выполнить сценарий | Docker/process lifecycle, GPU/display, доставка, readiness и leases |
| Evidence | Принять наблюдение, запросить интервал, открыть artifact | Нормализация, source identity, bounded spool, дедупликация, retention |
| Change Run | Уточнить, делегировать, продолжить, остановить, получить outcome | Coordinator/executor/reviewer sessions, budget, durable steps, checkpoints |
| Project Memory | Context Pack, связи, claims/decisions/notes | SQLite FTS5, graph queries, provenance и applicability |
| Delivery | Подготовить итоговый tree, commit принятого результата, push по настройке | Integration worktree, final review receipt, remote credentials и receipts |

Interface включает инварианты и ошибки. `apply` завершается delivery receipt; успешное копирование файлов не означает готовность client realm. Тесты пересекают тот же seam; deterministic runtime adapter проверяет логику, настоящий Docker/GMod — E2E.

## Предлагаемый стек и размещение кода

TypeScript/pnpm; React, Monaco, xterm.js и Cytoscape.js для web IDE; Node.js LTS/Fastify для control/executor/runtime manager; SQLite WAL + FTS5; artifacts на локальном content-addressed filesystem; небольшой GLua addon. Конкретные версии и model SDK выбираются при scaffold и S-07.

```text
apps/web/                  диалог, результат, память и диагностика
apps/control/              auth, state, queue, ingestion, delivery
apps/executor/             coordinator / implementer / reviewer sessions
apps/worker/               локальный runtime manager
packages/contracts/        сообщения и schema versions
packages/workspace/        repository / snapshots / worktrees
packages/runtime/          container profiles / leases / delivery receipts
packages/evidence/         events / artifacts
packages/change-run/       durable orchestration
packages/project-memory/   notes / graph / retrieval
packages/delivery/         integration / accepted commits / Git remotes
bridge/vibemod_dev/        GLua addon для dev/staging
examples/stamina-addon/    первый benchmark
infra/compose/             будущая локальная поставка
```

Это схема, а не требование заранее создать все package. DSH не является обязательным backend. Локальный inference server не входит в MVP: владелец выбрал внешние модели по API.

## Tasks и событийный engine

Единица работы в web IDE — Task по образцу ARTEX: собственные цель, диалог, plan/intents, runs, traces, budget, graph и результат. Общая project memory сохраняется между Tasks. Task не равна model session или одному tool call; подробнее — [TASK-MODEL.md](TASK-MODEL.md).

Событие уточнения, результата intent, review verdict или изменения graph ставится в durable event queue. Planner пересматривает frontier только при изменении ситуации; ready intents атомарно claim'ятся с lease. Worker пишет bounded result и завершает работу, write-back будит следующий turn. Unchanged graph fingerprint и debounce предотвращают пустые model rounds. Coordinator и planner используют общий запрет на source writes, даже если upstream ARTEX planner устроен иначе.

После final review run ждёт human acceptance; engine не может автоматически объявить её на основании `prove_goal`. Engine completion и local Git delivery — разные операции с receipts. Это намеренное расширение ARTEX-паттерна для разработки и независимой приёмки.

## Состояние и восстановление

Основные записи: projects, profiles/targets, tasks/change requests, runs, intents и dependencies, agent sessions, reviews, jobs/leases, source snapshots, deployment receipts, observations/artifacts, scenarios/playtests, project/task graph nodes и anchors, claims/decisions, accepted results. Состояние Task хранится независимо от model conversations и разделяет рабочие intents и внутренние queue jobs.

Канонические состояния Task и действия pause/resume/accept находятся в [TASK-MODEL.md](TASK-MODEL.md). Run записывает свои стадии планирования, исполнения, review, интеграции и проверки; неуспешная попытка не уничтожает саму Task. Acceptance/commit и push имеют отдельные receipts; неуспешный push сохраняет local commit и не меняет правдивость review verdict.

Queue — durable SQLite-backed jobs с lease/heartbeat и at-least-once delivery. Control сериализует state writes; каждый side effect имеет idempotency key и receipt. После crash сначала reconciliation фактических containers/commits, затем повтор. Транзакция состояния и outbox атомарна внутри SQLite; exactly-once для внешних процессов не обещается.

## Код, среда и применение

- `SourceSnapshot`: base SHA, выбранный source-tree digest, patch digest и excluded paths; identity не зависит от restart.
- `RuntimeFingerprint`: image digest, game build/branch/architecture, map, profile/content digest, bridge version и test-data generation.
- `DeploymentReceipt`: target/process generation, source и runtime IDs, apply mode и readiness нужных realm.

Evidence ссылается на эти записи. Marker bridge не доказывает выполнение каждого file: это проверяет сценарий. Live editing допустим для ускорения, но приёмка связывается с финальным immutable snapshot. Изменившийся после проверки tree требует повторного review.

## Concurrency и права ролей

Один верхнеуровневый изменяющий run на проект. Каждый пишущий исполнитель получает worktree; reviewer читает код и управляет разрешёнными проверками. Главный coordinator получает read/plan/delegate/acceptance/commit operations и не получает source write, arbitrary shell или Lua evaluation. Конфликты исправляет назначенный исполнитель, а не coordinator.

Game target и capture/input принадлежат одной resource lease. Lease имеет expiry и fencing token; прежний владелец не продолжает командовать контейнером. Исполнители без игрового target могут параллельно писать код в пределах resource budget.

## Локальность и сетевые каналы

Runtime-поиск по памяти, artifacts, auth и indexing локален. API модели получает только контекст выбранного шага; credentials подставляет executor. Source и кадры не отправляются в сторонние analytics, crash SaaS или hosted vector database.

Строгий режим использует импорт установки/контента и блокирует необязательный egress. Bootstrap/update mode отдельно разрешает Steam/Workshop/package downloads; это канал установки, не backend продукта. Steam может требовать собственную связь с Valve: offline-возможности надо измерить. Git egress существует только для настроенного remote. Точные правила и неизвестности — в [REQUIREMENTS.md](REQUIREMENTS.md).

Локальный web endpoint защищён от чужих LAN/browser requests; default bind — loopback с session auth, проверкой Origin и защитой изменяющих запросов. Source, secret store, Steam session и artifacts имеют разные roots. Логи/внешний текст не могут расширить grants роли.

## Эксплуатация

Compose поднимает лёгкую основу; runtime manager создаёт игровые контейнеры по запросу. Backup использует SQLite backup mechanism и согласованный manifest repository/artifacts, а не копирование активного WAL вслепую. До alpha нужен restore drill.

Worker/bridge protocol versions и image migrations проверяются перед запуском. UI показывает RAM/CPU, доступность GPU/capture, размер установок/artifacts, очередь, model spend и причины остановки. Отмена прекращает новые задачи, сохраняет partial checkpoint и останавливает только принадлежащие run процессы согласно профилю.
