# Первый срез реализации: Tasks и локальная диагностика

Дата: 2026-12-06. План опубликован: `3663a4c`. Владелец разрешил разработку и отдельный commit/push каждого проверенного обновления в https://github.com/ech00f/vibemod.

Этот контракт фиксирует интерфейс трёх параллельных работ. Источники требований — [REQUIREMENTS.md](REQUIREMENTS.md), [TASK-MODEL.md](TASK-MODEL.md). Игровые readiness и agent execution нельзя объявлять готовыми по наличию CRUD.

## Поставка

pnpm TypeScript workspace; Node >=24.12, на текущем host Node 26. Control: Fastify + встроенный `node:sqlite`, SQLite WAL, локальный `.vibemod` data root. Web: React/Vite, собственные CSS и локальные assets. Продакшен-сборку web раздаёт control на `127.0.0.1:4310`, dev Vite на 4311 проксирует `/api` в control. Будущий Compose публикует только loopback:4310.

Root scripts: `dev`, `build`, `start`, `test`, `typecheck`, `doctor`. Node 24 образ для Docker; package versions и lock фиксируются исполнителем scaffolding. Внешних шрифтов, analytics, hosted DB/search нет.

## Workspace packages

- `@vibemod/contracts`: types/validation для общего JSON interface, принадлежит control implementer.
- `@vibemod/control`: persistence + HTTP interface, принадлежит control implementer.
- `@vibemod/web`: UI, принадлежит web implementer.
- `@vibemod/runtime`: on-demand prerequisite diagnostics/CLI, принадлежит runtime implementer.

Импорты shared JSON types — из `@vibemod/contracts`; runtime module не зависит от control и использует встроенные Node libraries. Root scaffold принадлежит control implementer. Все кодовые изменения — в отдельных worktrees; main agent интегрирует и пушит проверенные commits.

## JSON interface v1

Все IDs — UUID strings; даты — ISO UTC. Ответ ошибки `{error:{code,message}}`. Большие выборки ограничены. Origin/Host/session controls обязательны для loopback web приложения: отсутствует permissive CORS; unsafe request от чужого Origin отклонён. API session bootstrap `GET /api/session` выдаёт HttpOnly SameSite=Strict cookie; session обязателен для остальных `/api`, кроме health. Vite origin localhost:4311 допускается только dev config. Session не является Steam/LLM credential.

`GET /api/health` → `{status:'ok',version:'0.1.0'}`.

`GET /api/session` → `{authenticated:true}` + session cookie.

`Project`: `{id,name,description,created_at,updated_at}`.

`GET /api/projects` → `{projects:Project[]}`; `limit<=100` и exclusive UUID `cursor`.

`GET /api/projects/:id` → `{project:Project}` (additive integration extension). Позволяет восстановить выбранный в URL проект вне первой страницы одним bounded lookup; неизвестный ID →404. Session/Host/Origin guards те же.

`POST /api/projects` с `{name,description?}` → 201 `{project:Project}`.

`TaskStatus`: `draft|clarifying|queued|running|awaiting_acceptance|accepted|completed|paused|blocked|failed|cancelled|archived`.

`Task`: `{id,project_id,title,request,status,version,acceptance_criteria:string[],budget:{token_limit,wall_time_seconds,max_parallel_agents},created_at,updated_at}`. Budget defaults: 100000 tokens, 3600 seconds, 1 parallel agent; это настройки ограничения работы, не измеренная стоимость результата. Limits — положительные integers.

`GET /api/tasks?project_id=<id>` → `{tasks:Task[]}` (limit/cursor допускаются; default <=100).

`POST /api/tasks` с `{project_id,title,request,acceptance_criteria?,budget?}` → 201 `{task:Task}`; initial `draft`, version1, без fake runs/agents.

`Message`: `{id,task_id,role:'user'|'system',content,created_at}`. Роль пользователя задаётся server, не произвольным JSON полем.

`TaskEvent`: `{id:number,task_id,kind,summary,created_at,payload:Record<string,unknown>}`.

`GET /api/tasks/:id` → `{task,messages:Message[],events:TaskEvent[],intents:[],runs:[],reviews:[]}`. Пустые массивы означают ещё не реализованный engine, а не successful evidence.

`POST /api/tasks/:id/messages` с `{content,expected_version}` → 201 `{message,task}`; atomic append+version increment; stale →409.

`POST /api/tasks/:id/actions` с `{action:'clarify'|'queue'|'pause'|'resume'|'cancel'|'archive',expected_version}` → `{task}`; illegal transition →409. `queue` требует непустого request и хотя бы одного criterion; после него Task только ждёт engine. `running/accepted/completed` этим interface выставить нельзя: нет реальных execution/review/acceptance receipts.

`GET /api/tasks/:id/events?after=<eventid>` → `{events:TaskEvent[]}`; bounded ordered page, без смешения других Tasks.

`GET /api/runtime/diagnostics` → результат `collect_diagnostics()` из runtime module; host/container context явно указан. По умолчанию cache60s; диагностика ничего не запускает/не устанавливает.

## Runtime interface

`collect_diagnostics(options?)` возвращает Promise `{collected_at,execution_context:'host'|'container',system:{platform,arch,cpu_count,memory_total_bytes},checks:Array<{id,status:'ready'|'missing'|'unknown'|'error',summary,details?:string[]}>}`.

Options допускают injectable filesystem/command adapter для deterministic tests; config/paths в module. Fixed argv, короткие deadlines и bounded output; никаких arbitrary commands из browser. Проверки: docker CLI/daemon/Compose, Linux, DRM devices, display markers, Steam install и game manifests при доступности. Признак prerequisite `ready` не значит `GMod connected`: настоящее игровое readiness в этом срезе неизвестно.

`doctor` выводит JSON и возвращает failure, если отсутствуют обязательные host prerequisites; unknown graphical/game readiness не выдаётся за pass. Исполнитель выбирает точный CLI exit contract и записывает его в свою документацию.

## UI

Русский интерфейс, desktop-first с корректной узкой шириной; dark charcoal, ясная типографика, спокойный акцент. Слева project и Tasks, рядом список задач, основная область выбранной Task с вкладками «Обзор», «Диалог», «План», «Агенты», «Проверки», «Изменения», «Контекст». Пользователь создаёт project/task, видит статус/version/criteria, добавляет сообщения и разрешённые actions. Отдельный runtime diagnostics panel.

Пустые вкладки честно объясняют отсутствие worker/reviewer/игры; fake progress, agents, commits и зелёных runtime checks нет. Errors/loading/empty states, disabled actions и stale409 recovery обязательны. Сеть идёт только в собственный `/api`; никаких CDN.

## Проверка

Persistence: close/reopen DB, две Task с независимыми messages/events, transaction+CAS, invalid transitions/budgets, queue без executor не становится running. HTTP: validation/404/409, cookie bootstrap, untrusted Origin/Host, body limits. Runtime: timeout/missing CLI/daemon/DRM и context handling с fakes. UI: настоящий путь project→task→message→pause/resume→reload; не макет.

Сначала интегрируются contracts/control/root, затем web и runtime; final root install/build/typecheck/tests и browser smoke. Следующий шаг после этого среза — реальные container/GLua experiments, durable intent engine и agent roles; они не считаются реализованными здесь.
