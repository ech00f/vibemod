---
status: proposed
---

# Tasks, два связанных графа и обязательная независимая проверка

По выбранному владельцем референсу ARTEX VibeMod организует работу в отдельные Tasks с intents, traces и per-task execution graph, связанным anchors с общей картой проекта. Event-driven planner/claim/write-back loop позволяет продолжать долгую разработку и видеть причины каждого шага; один общий чат без самостоятельных Tasks не сохранял бы эти свойства.

Для GMod-разработки дополняем паттерн обязательным independent reviewer, проверкой integrated tree и приёмкой владельца перед commit/push. Coordinator и его planner turns технически не получают source-write или arbitrary-shell capabilities; отдельные исполнители пишут код и разрешают конфликты. Это требования VibeMod, а не утверждение о том, что все эти ограничения уже реализованы в ARTEX.

Цена — больше состояний, review receipts и строгая связь с версией кода. Один локальный runtime lease и последовательные model sessions ограничивают ресурсную стоимость. Детали — в [Task model](../TASK-MODEL.md) и [agent orchestration](../AGENT-ORCHESTRATION.md); первичные факты upstream — в [ARTEX research](../research/artex-architecture.md).
