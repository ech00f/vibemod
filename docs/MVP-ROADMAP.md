# VibeMod: MVP и дорожная карта

Статус на 2026-12-06: первый Tasks/control/UI/SQLite/diagnostics срез реализован; команды и evidence — в [integration report](development/2026-12-06-integration.md). Полный M0 gate с настоящим Linux client/SRCDS ещё не пройден; подготовка отдельных runtime module продолжается. Требования — [REQUIREMENTS.md](REQUIREMENTS.md). Сроки ниже остаются предварительными трудозатратами.

## Минимальный полный результат

На Linux-компьютере владельца Docker поднимает VibeMod, GMod client и SRCDS. Через web IDE владелец задаёт задачу и отвечает на вопросы. Coordinator делегирует код implementer, независимый reviewer проверяет механику, coordinator показывает итог. После приёмки создаётся local commit; при настроенном remote — push. Граф и checkpoint сохраняют контекст.

В MVP можно сократить число шаблонов, количество одновременно работающих агентов и глубину graph extraction. Разделение ролей, containerized client/server, независимую проверку и приёмку результата сокращать нельзя.

## Критический путь

```mermaid
flowchart LR
    M0[M0: Docker GMod + SRCDS и resource baseline] --> M1[M1: ручной локальный цикл]
    M1 --> M2[M2: coordinator / implementer / reviewer]
    M2 --> M3[M3: общая память и resume]
    M3 --> M4[M4: self-hosted alpha]
    S2[S-02: состав AI inputs и операций] --> M2
```

S-02 определяет допустимые model inputs и runtime operations. Целевая функция visual review сохраняется в плане; её конкретный data flow проверяется отдельно.

| Этап | Объём | Gate | Оценка, человеко-недели |
| --- | --- | --- | --- |
| M0: feasibility | Native Linux GMod/SRCDS containers, Steam bootstrap/import, GPU/display/capture, bridge, budget | Настоящий client подключён; обе errors различимы; idle/active расход измерен | 2–3 |
| M1: runtime spine | Compose, lightweight control/SQLite, local runtime manager, snapshots, manual scenarios, editor | Через UI применена правка и проверена на нужной revision | 3–4 |
| M2: полный agent loop | Clarification, coordinator без source writes, implementer, independent reviewer, приёмка, commit/push | Маленькая механика проходит весь обязательный цикл | 4–6 |
| M3: long horizon | Тематические views, notes/code/decisions/evidence graph, stale claims, resume, ограниченная parallel integration | После перерыва корректное продолжение; combined tree перепроверен | 4–6 |
| M4: alpha | Dev/staging profiles, resource tuning, install/restore, egress и diagnostics | Чистая установка и приёмка другим разработчиком | 3–4 |

Базовая оценка — 16–23 человеко-недели, с резервом 20–30. Для двух опытных разработчиков ориентир — 12–20 календарных недель при готовых Steam account и Linux GPU-стенде. Первый полный agent prototype M2 раньше полной alpha; после M0 оценки пересчитываются по фактической сложности containerized graphics. Срок владельцем пока не задан.

## Backlog

ID локальные; GitHub issues не созданы. S-* — в [RISKS-AND-SPIKES.md](RISKS-AND-SPIKES.md).

| ID | Задача | Зависимости | Критерий готовности |
| --- | --- | --- | --- |
| T-01 | Подтвердить container route, egress и resource budget | S-01, S-02, S-03, S-05, S-11 | Image/build/display/libs, кадры и idle/active metrics записаны |
| T-02 | Skeleton web/control/SQLite/contracts и Compose | T-01 | Локальный UI открывается; state сохраняется без внешних прикладных сервисов |
| T-03 | Runtime manager, durable jobs, lease и cancel | T-02 | Restart не дублирует контейнер, прежний владелец отклонён |
| T-04 | SRCDS container/bootstrap/import | T-03, S-01 | Выделенный volume, map readiness, stop и exit journal |
| T-05 | Containerized Steam/GMod client | T-03, S-01 | Настоящий client realm, GPU/display/capture и подключение |
| T-06 | GLua bridge и error ingestion | T-04, T-05, S-03 | Server/client errors и потери/дубли различимы |
| T-07 | Source snapshots и delivery receipts | T-06, S-04, S-06 | Несоответствие версии даёт incomplete вместо pass |
| T-08 | Scenario/assertions и on-demand кадры | T-07 | Проверки state и source/runtime-linked кадр доступны reviewer |
| T-09 | Repository, worktrees, read/search/edit/diff | T-02 | Version guard и отдельный scope implementer |
| T-10 | Task list/detail, lifecycle, role capabilities и clarification | T-08, T-09, S-07, S-02 | Отдельные task dialogue/budget/graph; coordinator задаёт вопросы и не может писать source |
| T-11 | Implementer → independent reviewer → fix loop | T-10 | Verdict на точный snapshot, дефекты возвращаются автору |
| T-12 | Integration и final review | T-11 | Интеграция исполнителем; проверен combined tree |
| T-13 | Приёмка → commit → optional push | T-12 | Acceptance привязан к tree; push fail не создаёт второй commit |
| T-14 | Первый benchmark «выносливость + HUD» | T-13 | Весь цикл от уточнений до принятой механики выполнен |
| T-15 | Checkpoint/resume, budgets и resource idle policy | T-14, T-03 | Resume после обрыва; лимиты/остановка сохраняют partial state |
| T-16 | Общий graph/notes store и thematic tabs | T-14 | Заметки, source, решения и проверки связаны общими IDs |
| T-17 | Context Packs, stale claims и limited parallel tasks | T-15, T-16 | Актуальность после edit; разные worktrees; один runtime lease |
| T-18 | Dev → staging profile и повторная проверка | T-08, T-13, S-09 | Dev/staging data изолированы; переносится immutable artifact |
| T-19 | Self-host installer, local-only settings, backup/restore | T-15, T-18 | Новый host и restore пройдены; все egress channels перечислены |
| T-20 | Alpha evaluation | T-17, T-19 | Gate из EVALUATION и измеренный resource profile |

## Resource milestones

M0 даёт baseline отдельно для cold bootstrap, idle product, server-only, client+server, capture и agent task. M1 реализует stop/restart без повторной загрузки игры. M2 не требует отдельных heavyweight containers на каждую model session. M4 публикует минимальную проверенную конфигурацию и режимы снижения нагрузки с измеренным влиянием на tick/FPS/feedback.

Субагентность начинается последовательной цепочкой разных ролей. Несколько implementers параллельно включаются после корректного integration path; reviewer использует один игровой стенд. Это сохраняет желаемую модель работы при небольшом resource budget.

## После alpha

Windows client/server adapters; несколько игроков при наличии отдельных проверенных seats; постоянный local browser streaming, если он нужен аудитории; широкое подключение готовых сборок и remote hosting; hook/net/performance traces; native debugging; controlled releases на production. Local inference и обязательный cloud backend в ближайший MVP не входят.

## Следующие действия

1. Подготовить Linux Docker/GPU/Steam стенд; зафиксировать hardware и текущие установки, не отправляя credentials в модель.
2. Выполнить container/client/bridge/resource spikes S-01/S-03/S-11; source bootstrap можно импортировать локально.
3. Уточнить egress/AI data matrix и GLua toolchain S-02/S-05.
4. Построить ручной delivery/evidence loop M1.
5. Подключить сразу три роли и финальную приёмку M2; граф расширять на траекториях реального цикла.

Лицензия VibeMod/bridge, численные resource limits, конкретный Linux graphics stack и версия model backend остаются открытыми implementation decisions. Документы опубликованы в Git; готовность первого среза отражена в отчёте выше. GitHub issues пока не создавались.
