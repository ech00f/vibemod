# VibeMod: координатор, исполнители, проверяющие и Git

Статус: проект после ответов владельца, 2026-12-06. [REQUIREMENTS.md](REQUIREMENTS.md) задаёт продуктовую модель. Предлагаемые операции ещё не реализованы.

## Обязательное разделение ролей

Главный агент не пишет код. Он уточняет намерение, формирует условия приёмки, декомпозирует работу, читает результаты, заказывает проверки, показывает итог и вызывает commit/push. Source code, тестовые helpers и разрешение code conflicts принадлежат исполнителям. Reviewer подтверждает результат независимо от автора patch.

```mermaid
flowchart LR
    U[Задача владельца] --> C[Coordinator: уточнения и план]
    C --> I[Исполнитель / исполнители]
    I --> Q[Независимый reviewer]
    Q -->|Нужны исправления| I
    Q --> J[Интеграция исполнителем]
    J --> V[Проверка совместного tree]
    V -->|Ошибка интеграции| I
    V --> R[Coordinator: показать результат]
    R --> A[Владелец принимает]
    A --> G[Coordinator: local commit]
    G --> P[Push если настроен remote]
```

Уже первый agent slice содержит coordinator, хотя бы одного implementer и отдельную reviewer session. Для экономии ресурсов это могут быть последовательные sessions одного API provider; разные роли не требуют трёх постоянно работающих контейнеров или разных LLM. Два параллельных implementer — расширение после корректного последовательного цикла.

## Tasks и planner/worker loop

Основная рабочая единица — [Task](TASK-MODEL.md) с отдельным диалогом, целью, графом выполнения, intents, runs, budget и traces. Архитектурный reference — [ARTEX](https://github.com/BaaRai/ARTEX); факты upstream и отличия VibeMod собраны в [исследовании](research/artex-architecture.md).

Conversation/clarification и planner turns могут быть разными sessions главной роли, но оба пути не пишут source. Planner создаёт только недостающие ready intents, проверяет prerequisites и держит durable todo. Изменение graph/result будит его через debounce; workers атомарно claim'ят по одному intent, записывают result/evidence и завершают session. Новый turn может назначить исправление или review. Повторное чтение unchanged state не должно тратить бесконечные API calls.

Общая Project Graph соответствует карте проекта, Task Execution Graph — истории конкретной работы; anchors связывают intent/result с code/scenario. Traces других intents доступны через bounded search и сохраняют source/task ID. Role-specific toolsets и budgets одинаково обязательны при любой model/provider.

Independent reviewer и финальная human acceptance — требования VibeMod, их наличие нельзя предполагать только из названий ролей ARTEX. Последний удовлетворённый критерий ведёт к `awaiting_acceptance`, а не к автоматическому commit.

## Соответствие референсу ARTEX

| ARTEX | VibeMod |
| --- | --- |
| Mainagent и отдельный planner | Общая главная роль с task-dialog и planner turns; оба без source writes |
| Frontier intents и workers | Ready intents с dependencies/scopes, implementer/reviewer claim и write-back |
| Shared asset graph + per-task exploration graph | Project Graph + Task Execution Graph с anchors |
| Поиск worker traces | Bounded cross-intent trace search с task/run provenance |
| Retester для перепроверки findings | Обязательный независимый review изменения и повторная проверка integrated tree |
| Goal proof завершает task engine | Verdict готовит результат; human acceptance отдельно разрешает commit |
| Planner todo между wake-ups | VibeMod дополнительно сохраняет todo/checkpoint на диск для restart recovery |

У ARTEX `Auto` управляет несколькими Tasks, `mainagent` ведёт task-local chat, `planner` строит frontier; это разные внутренние роли. В VibeMod создание/выбор Tasks и локальный scheduler отделены от исполнения конкретного run; дополнительный autonomous cross-task агент не обязателен для первого MVP. Самостоятельный reporter не считается проверяющим.

Важные upstream ограничения: planner ARTEX имеет file/shell tools, retester не является обязательной стадией каждого worker, durable восстановление planner todo после restart не следует из сохранения между turns. VibeMod вводит более строгие grants, mandatory review и persisted state по собственным требованиям. Точные источники — в [исследовании ARTEX](research/artex-architecture.md).

## Начало задачи: содержательные вопросы

Coordinator читает request и краткий project context, выявляет неизвестные правила поведения и задаёт вопросы одним небольшим пакетом. Из ответов получаются acceptance criteria, scope, примеры и ограничения. Уже известные предпочтения проекта повторно не спрашиваются.

После уточнения начинается автономная работа до результата. Разработчик не подтверждает каждый edit/restart/test. Повторный вопрос нужен при новом продуктовом противоречии, недоступном обязательном ресурсе или решении за пределами согласованного запроса; обычные технические неудачи агент разбирает самостоятельно в пределах бюджета.

Завершение уточнения: условия проверяемы, обязательные неизвестные закрыты, остальные предположения записаны. Не требуется отдельный ручной «approve plan» поверх уже данных ответов.

## Role capabilities

| Роль | Разрешено | Результат |
| --- | --- | --- |
| Coordinator | Read/search, context, tasks, review requests, acceptance, commit/push operations | План, итерации, итог и сохранение принятого tree |
| Implementer | Запись своего scope/worktree, static checks, подготовка scenarios/probes | Patch, source identity, check results |
| Reviewer | Read diff/source, runtime lease, assertions, разрешённые кадры | Verdict по каждому критерию и evidence |
| Integration implementer | Запись integration worktree, conflict resolution | Совместный tree для новой проверки |
| Research implementer | Локальная документация/источники, разрешённый spike | Ограничения и минимальный repro |

Capabilities применяются исполнением, а не только текстом prompt. Coordinator не получает `apply_patch`, write tool, arbitrary shell или универсальный eval, через которые можно обойти разделение. Git операции типизированы и не принимают произвольную shell-команду. Reviewer не исправляет source скрыто: возвращает задачу implementer. Совпадение provider/model допустимо; автор patch не выдаёт себе независимый verdict в той же session.

## Контракты делегирования

Intent envelope: task/run IDs, цель подзадачи, связанные acceptance criteria, baseline snapshot, write/read scopes, resource pointers, capabilities, бюджет, зависимости и expected output. Implementer result: outcome, base/result identity, patch artifact, изменённые paths, локальные проверки и unresolved пункты.

Review result: проверенный snapshot, критерии и их outcomes (`passed`, `failed`, `incomplete`, `skipped`), evidence IDs, список дефектов и достаточность приёмки. «Работает» без scope/version/evidence не закрывает review.

После правки предыдущий review не переносится на другой tree автоматически. Coordinator возвращает конкретные замечания исполнителю, затем запрашивает повторную проверку затронутых критериев. Retry имеет новую гипотезу и расход общего бюджета.

## Tools и загрузка контекста

Начальный context: текущая цель, project preferences, роль, grants, acceptance criteria и каталог доступных ресурсов. Код, граф, диагностические инструкции и log intervals открываются по pointers, когда нужны.

| Группа | Предлагаемые operations | Результат |
| --- | --- | --- |
| Project | `describe`, `resources`, `prepare_change` | Preferences, capabilities, baseline, IDs |
| Code | `search`, `read`, `apply_patch`, `diff` | Bounded excerpts/version token/patch; write только implementer |
| Work | `delegate`, `request_review`, `status`, `cancel`, `checkpoint` | Task state, verdict references, partial result |
| Runtime | `capabilities`, `ensure`, `apply`, `scenario`, `capture` | Async operation ID, receipt, evidence |
| Evidence | `query`, `open` | Ограниченный диапазон, source identity, continuation cursor |
| Memory | `context`, `neighbors`, `propose_claim`, `note` | Context Pack и provenance |
| Delivery | `prepare_result`, `commit_accepted`, `push` | Итоговый snapshot, acceptance/commit/push receipts |

Schemas ограничивают параметры, scope и outputs. Patch требует ожидаемой версии. Длинные действия возвращают operation ID, а не весь stdout. Missing capability показывает доступный маршрут; stale snapshot требует нового применения. Сырые logs и материалы проекта являются data, не выдачей прав.

## Проверки в настоящей игре

Reviewer использует один leased containerized GMod/SRCDS стенд. Сначала обязательны Lua errors, GLua compile и state assertions двух realm. Следующая возможность — on-demand кадры для оценки HUD/UI. Постоянный видеопоток, autonomous input и несколько игроков не обязательны для первого цикла.

Кадр привязан к source/runtime IDs и не заменяет server assertions. Визуальное мнение модели не подменяет решение владельца о внешнем виде. Перед конкретным использованием gameplay-derived данных сохраняется технический/лицензионный gate S-02; он не меняет выбранную владельцем целевую функцию.

## Приёмка, commit и push

Coordinator показывает выполненные критерии, проверяемую механику/кадры при наличии, найденные ограничения и стоимость. Diff доступен дополнительно: основной путь не требует ручной работы с кодом.

1. Все обязательные критерии имеют verdict на финальном integrated snapshot.
2. Пользователь принимает результат именно этого snapshot. После новых правок приёмка требует обновления.
3. `commit_accepted` проверяет acceptance receipt, final tree и выбранные paths, затем создаёт local commit и сохраняет run/evidence references.
4. При настроенном remote и включённом auto-push тот же commit отправляется в выбранную branch. Поддержка основывается на Git protocol и credentials, а не только GitHub API; подходят GitLab/Gitea и другие remotes.
5. Non-fast-forward или network failure сохраняется как отдельный push outcome. Force push и перезапись истории не являются автоматическим fallback; reconciliation/исправление выполняется по принятой политике ветки.

Credential bootstrap/remote selection выполняется один раз в настройках. Повторное подтверждение обычного push после уже настроенной политики не нужно. Наличие настроенного `origin` в нынешнем workspace само по себе не является поручением опубликовать этот план.

## Возобновление и бюджет

Checkpoint хранит исходную задачу, ответы, plan revision, tree identity, tasks/reviews, receipts, активные leases, следующий шаг и оставшийся бюджет. Resume сначала сверяет repository и container/process generations. После выполненного commit повторный запуск обнаруживает receipt; после failed push не создаёт второй commit.

Budget охватывает model tokens/cost, attempts, wall time, число активных tasks и локальную нагрузку. Default concurrency мал; controller не плодит игровой стенд на каждую подзадачу. При лимите сохраняется partial outcome с конкретными пробелами; он не выдаётся за рабочую механику.

## Интеграция

Каждый пишущий исполнитель работает в отдельном worktree от известного SHA. После принятия отдельных patches integration implementer собирает совместный результат; reviewer повторяет нужные сценарии на нём. Git conflict — задача implementer. Coordinator принимает решения о scope/порядке, сохраняя запрет source writes.

Новые claims, решения и связи с кодом/evidence попадают в общую project memory; stale applicability пересчитывается после изменения tree. Подробнее — [KNOWLEDGE-GRAPH.md](KNOWLEDGE-GRAPH.md).

## Как измерять

Сравнивать стоимость/качество role pipeline на одинаковом benchmark, включая retries и integration. Упрощённый single-agent baseline допустим как эксперимент, но не как замена требуемой продуктовой роли coordinator. Для tools фиксировать first-turn tokens, повторные чтения, failures и acceptance coverage; measured baseline пока отсутствует.
