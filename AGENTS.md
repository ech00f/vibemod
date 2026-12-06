# Работа над VibeMod

Канонический repository: https://github.com/ech00f/vibemod. Сейчас здесь план продукта, а не работающая реализация. Статус и навигация — в [README.md](README.md).

## Контекст по задаче

- Продуктовые решения и приоритеты: [REQUIREMENTS.md](docs/REQUIREMENTS.md); ответы владельца имеют приоритет над ранними предположениями.
- Термины проекта: [GLOSSARY.md](GLOSSARY.md).
- Tasks, их экраны, lifecycle и intent queue: [TASK-MODEL.md](docs/TASK-MODEL.md).
- ARTEX как референс: [research/artex-architecture.md](docs/research/artex-architecture.md); отделяй source facts от намеренных отличий VibeMod.
- Реализация или изменение архитектуры: [ARCHITECTURE.md](docs/ARCHITECTURE.md); устойчивые trade-offs — [ADR](docs/adr/0001-runtime-workers.md) и соседние записи.
- Запуск игры, Steam, GLua или отладка: [RUNTIME-AND-DEBUGGING.md](docs/RUNTIME-AND-DEBUGGING.md); факты и ограничения — [client research](docs/research/client-runtime.md) и [server research](docs/research/server-debugging.md).
- Координатор, tools, контекст или делегирование: [AGENT-ORCHESTRATION.md](docs/AGENT-ORCHESTRATION.md).
- Память, retrieval или актуальность знаний: [KNOWLEDGE-GRAPH.md](docs/KNOWLEDGE-GRAPH.md).
- Выбор следующей работы: [MVP-ROADMAP.md](docs/MVP-ROADMAP.md); проверка неизвестного — [RISKS-AND-SPIKES.md](docs/RISKS-AND-SPIKES.md).
- Приёмка изменения: [EVALUATION.md](docs/EVALUATION.md).

Загружай документы по текущей задаче, а не весь каталог сразу.

## При реализации

1. Выбери задачу и её проверяемый результат; сверяй scope с этапом roadmap.
2. Запиши исходную ревизию и существующие пользовательские правки. При параллельной записи выдели исполнителям отдельные worktrees; интеграцию выполняй последовательно.
3. Проверяй изменение на соответствующем уровне: static, server, client, multiplayer или manual. Сохраняй code/runtime identity и evidence; пропущенное или невыполненное явно маркируй.
4. Обнови затронутый документ, если эксперимент изменил предположение или архитектурное решение. Для внешнего факта указывай первичный источник, дату и область применимости.

Spikes в исходном плане имеют статус `not run`; цели метрик не являются измеренными результатами. Перед конкретным runtime/AI workflow прочитай S-02 и текущую capability matrix. Игровые установки, секреты и runtime data хранятся отдельно от source repository.
