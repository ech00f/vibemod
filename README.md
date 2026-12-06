# VibeMod

**Локальная Docker-среда для полного vibe coding Garry’s Mod: web IDE, coordinator, исполнители, проверяющие и настоящая игра.**

Канонический repository: [ech00f/vibemod](https://github.com/ech00f/vibemod). План и ответы владельца: 6 декабря 2026 года. Агентная структура и разделение на Tasks берут за референс [ARTEX](https://github.com/BaaRai/ARTEX), с адаптацией под разработку GMod.

**Сейчас здесь документация и план.** Приложение, container recipes и bridge ещё не реализованы; игра не устанавливалась, технические эксперименты и измерения ресурсов не выполнялись.

## Как это работает

Владелец открывает web IDE, создаёт Task и описывает задачу. Coordinator уточняет требования, делегирует код исполнителям, получает независимые verdicts и показывает готовый результат. После приёмки — local commit и настроенный push в GitHub/GitLab/Gitea или другой Git remote.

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

Главный агент source code не пишет. Исполнители работают в отдельных worktrees; reviewers проверяют точную итоговую версию. У каждой Task собственные диалог, план, intents, граф выполнения, traces, budgets и история. Project Graph с заметками, кодом, решениями и свидетельствами общий, с тематическими вкладками.

Linux GMod client и SRCDS работают на компьютере владельца в Docker, вместе с control и исполнением. Один игровой стенд используется по очереди; запуск по потребности и редкие кадры снижают idle-нагрузку. Внешняя модель доступна по API; hosted DB, память, search и telemetry не требуются. Steam bootstrap/update и optional Git sync — отдельно настраиваемые каналы; полный offline Steam не предполагается без проверки. Windows — после Linux MVP.

## Документы

| Что открыть | Ссылка |
| --- | --- |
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

Локальный Git repository инициализирован на `main`, `origin` указывает на VibeMod. Документы сохранены в рабочем дереве; commits и публикация в GitHub не выполнялись. Навигация для последующих агентов — [AGENTS.md](AGENTS.md).
