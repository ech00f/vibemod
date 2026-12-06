# VibeMod: Tasks и рабочий процесс по образцу ARTEX

Статус: продуктовый контракт, 2026-12-06. Прямые требования — R-17/R-18 в [REQUIREMENTS.md](REQUIREMENTS.md). Референс: [ARTEX](https://github.com/BaaRai/ARTEX), его [architecture overview на исследованном commit](https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/docs/ARCHITECTURE.md). Подробное сопоставление с source — [исследование ARTEX](research/artex-architecture.md).

## Иерархия

```mermaid
flowchart TB
    P[Project: режим / addon / сборка] --> K[Общая память и карта проекта]
    P --> T1[Task: инвентарь]
    P --> T2[Task: исправление HUD]
    P --> T3[Task: подготовка staging]
    T1 --> R[Run: попытка на baseline]
    R --> I[Intent: server logic]
    R --> J[Intent: client UI]
    R --> V[Intent: independent review]
    I --> A[Worktree + patch + trace]
    J --> B[Worktree + patch + trace]
    V --> E[Playtest + verdict + evidence]
    E --> K
```

`Project` существует месяцами и содержит repository, profiles и общую память. `Task` — отдельная работа со своей целью, чатами и прогрессом. `Run` — попытка выполнить её на определённой базе; resume продолжает run, новая попытка после изменения baseline получает новый run ID. `Intent` — bounded work item исполнителя или проверяющего. UI не смешивает Tasks с отдельными tool calls или planning backlog разработки самого VibeMod.

В MVP одна Task содержит один основной Change Request и его уточнения/revisions. Длительные эпики можно описывать связанными Tasks; механика связей не должна превращать каждое сообщение владельца в новую задачу.

## Что принадлежит Task

Title/description, project ID, author, исходный запрос и clarification answers, acceptance criteria и их revisions, статус, plan/dependency graph, durable todo, intents, agents/sessions, runs, resource budget и usage ledger. Также conversation, timeline tool calls, source baselines/patches, review verdicts, playtests, artifacts, checkpoints, accepted result и commit/push receipts.

Repository и память проекта общие; изменяемая рабочая копия и runtime state не становятся бесконтрольно общими. Любой trace/artifact помечен task/run/intent, а cross-task чтение показывает происхождение. Вывод «задача A проверила функцию» не означает, что задача B на другой версии уже прошла эту проверку.

## Состояния и управление

Task: `draft → clarifying → queued → running → awaiting_acceptance → accepted → completed`. Дополнительные состояния: `paused`, `blocked`, `failed`, `cancelled`, `archived`. Run внутри `running` раскрывает `planning/editing/reviewing/integrating/verifying`.

`blocked` означает конкретный внешний blocker, `paused` — сохранённую остановку, `failed` — завершившуюся неуспешную попытку. Достигнутый budget сохраняет partial outcome. Статус `completed` содержит принятый результат и local commit; optional push может иметь `pending/failed/succeeded`, не скрывая полезный локальный результат.

Действия: создать/import task, ответить на вопросы, start/pause/resume/cancel, изменить scope, принять результат, запросить доработку, повторить на новой базе и архивировать. Изменение acceptance criteria версионируется и может инвалидировать текущую готовность; оно не переписывает прошлую проверку.

## Экран Tasks

Внутри project — список/board Tasks с фильтрами по статусу, цели/feature, последнему событию, budget и Git result. Выбранная Task открывает:

| Вкладка | Содержание |
| --- | --- |
| Обзор | Цель, ответы, критерии, текущий шаг, итог и кнопка приёмки |
| Диалог | Общение с coordinator, уточнения и feedback |
| План и граф | Intents, зависимости, выполненные шаги и причины новых ветвей |
| Агенты | Роли, sessions, назначенные scopes и outcomes |
| Выполнение | Timeline tools, краткие traces, checkpoints и controls |
| Проверки | Realm errors, assertions, кадры, verdict и непройденные критерии |
| Изменения | Combined diff, baseline, worktrees, commit/push receipts |
| Контекст | Связанные узлы Project Graph и происхождение claims |

Это представления одной Task; тематические вкладки общей памяти проекта доступны отдельно. Большие traces раскрываются по ranges/IDs, а не загружаются целиком вместе с экраном.

## Два связанных графа

Как архитектурный паттерн ARTEX, разделить общую карту предметной области и выполнение задачи. У ARTEX asset graph и per-task exploration graph связаны anchors; в VibeMod это:

- `Project Graph`: notes, features, files/symbols, hooks/net/realms, decisions, scenarios и claims; переиспользуется всеми Tasks.
- `Task Execution Graph`: request/criteria, intents, attempts, observed facts, review verdicts, fixes и final result; принадлежит Task.
- Anchors: intent → symbol/feature, verdict → scenario, error → file/runtime, accepted result → source snapshot. Они позволяют спросить «какая задача меняла это?» и «что проверено на этой версии?».

Это логическое разделение в одном локальном SQLite, не два DB servers. Facts/claims записываются с provenance; graph change вызывает bounded пересмотр плана, а не бесконечный polling моделью.

## Scheduler

Task engine хранит frontier готовых intents с prerequisites, role, scope и budget. Implementer/reviewer атомарно claim'ит один intent с lease, выполняет его и записывает результат. Новое событие будит planner; повторные одинаковые события схлопываются, unchanged plan не расходует новые model calls. Worker завершает session после bounded работы, а не самовольно забирает всю цель.

Coordinator — единый главный агент для владельца. Внутри его роли можно отдельно исполнять conversation/clarification и planner turns, как у ARTEX разделены mainagent/planner; это не выдаёт ему права писать source. Единственный путь к готовности — завершённые обязательные criteria с independent verdict на final tree.

Число Tasks не равно числу GMod процессов. В MVP несколько задач могут существовать и ожидать, один изменяющий run на project активен; готовые runtime intents используют один leased стенд на host. Read/research задачи допускают ограниченную concurrency по budget. При нескольких projects очередь также учитывает host memory/GPU.

## Изоляция и Git

Task выбирает base SHA/source snapshot; каждый пишущий intent получает свой worktree. Integration implementer собирает итог Task, reviewer проверяет combined tree. Если другая принятая Task продвинула branch, нужна интеграция с новой базой и повторная проверка затронутого, а не commit устаревшего результата поверх неё.

Acceptance относится к конкретным Task/run/final snapshot. Local commit создаётся идемпотентно; push следует сохранённой remote policy. Branch-per-task — возможная настройка, не необходимость участия владельца в ручном Git workflow.

## Условия готовности

- Две Tasks имеют отдельные диалоги, budgets, graph и traces при общей карте проекта.
- Pause/resume одной Task не меняет статус другой; scheduler соблюдает leases и host budget.
- Intent авторства и independent review различаются и ссылаются на точную версию.
- Coordinator физически не имеет source-write capability.
- Приёмка первой Task обновляет project memory, а второй показывает изменение baseline/applicability.
- История retries/checkpoints и Git delivery не теряется после restart control.
