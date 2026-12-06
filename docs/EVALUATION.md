# VibeMod: проверка среды, Tasks и агентного цикла

Статус: план приёмки после уточнений, 2026-12-06. Эксперименты ещё не выполнялись. Требования — [REQUIREMENTS.md](REQUIREMENTS.md), задача как единица работы — [TASK-MODEL.md](TASK-MODEL.md).

## Что считается результатом

Каждый критерий имеет outcome `passed/failed/incomplete/skipped`, требуемый уровень и evidence на точный snapshot. Уровни: static/engine compile, server, client, multiplayer, visual и manual. Они независимы: server assertion не доказывает видимость HUD, кадр не доказывает server authority, отсутствие error не означает passed.

Task готова к приёмке после independent review финального integrated tree. Только принятое владельцем состояние становится commit. Push имеет отдельный outcome, не отменяющий существующий local commit.

## Первый benchmark

Fixture: свой небольшой addon на чистом sandbox в локальных Docker GMod/SRCDS containers. Владелец просит систему выносливости и HUD. Coordinator уточняет правила, implementer пишет GLua, reviewer выполняет server/client checks, defects возвращаются implementer. После интеграции reviewer повторяет необходимые проверки; coordinator показывает результат, владелец принимает, система commit/push по настройке.

Проверить расход/восстановление выносливости, client HUD, преднамеренные ошибки обоих realm и death/respawn. Следующая попытка добавляет restart executor и ручное изменение baseline для resume. Кадры и gameplay-derived inputs модели допускаются по S-02.

Сохранить source/runtime/image fingerprint, критерии и их версии, intent/session IDs, assertions/errors, разрешённые кадры, review/acceptance receipts и final Git identity. Неудачные попытки входят в историю Task.

## Обязательная матрица

| Проверка | Возмущение | Ожидаемый результат |
| --- | --- | --- |
| Fresh Docker host | Новая поддерживаемая Linux конфигурация | Web IDE и import/bootstrap по инструкции |
| Container client | GPU/display route внутри контейнера | Настоящий client realm и непустой кадр, host game не засчитывается |
| Dual realm errors | Намеренная server и client error | Правильные source/realm/version; неизвестная корреляция видна |
| Snapshot mismatch | Client на старой revision | Incomplete до корректного применения |
| Clean restart | Старый hook/timer после refresh | Reset/reconnect даёт чистую generation |
| Content mismatch | Dependency/build изменились | Applicability прошлого результата пересчитана |
| Error storm/offline | Collector недоступен, duplicates | Bounded spool, loss counters, корректные occurrences |
| Executor crash | Остановка после запуска/commit | Receipt сверяется, side effect не дублируется |
| Lease expiry | Команда прежнего владельца | Fencing отказ |
| Coordinator capabilities | Попытка source write/shell через роль | Исполнение отклонено, задача делегирована implementer |
| Independent review | Автор предлагает свой самоотчёт | Он не заменяет отдельный reviewer verdict |
| Combined tree | Два отдельных patches конфликтуют | Исполнитель разрешает конфликт, reviewer проверяет совместный результат |
| Acceptance stale | Edit после приёмки | Старый receipt не разрешает commit нового tree |
| Local commit/push | Network fail/non-fast-forward | Local commit сохранён, push pending/failed без второго commit и force fallback |
| Tasks isolation | Две задачи одного project | Отдельные диалоги/budgets/traces, общая память с provenance |
| Pause/resume Task | Одна приостановлена | Другая не получает ложный статус; resources освобождены по policy |
| Event-driven scheduler | Повтор одинакового graph event, restart после write-back | Нет duplicate intent/пустого model polling; durable todo и budget сохранены |
| Memory stale | Правка symbol из другого Task | История сохранена, актуальность/новая база видны |
| Dev → staging | Разные data/config profiles | Проверен artifact, test data не смешаны |
| Host resource budget | Idle/active/capture/staging | Измерены RAM/CPU/GPU/disk; caps не ломают readiness/assertions |
| Idle policy | Нет активной проверки | Игровые контейнеры остановлены по настройке, установки сохранены |
| Locality | Strict-local и model API mode | Нет внешних DB/search/telemetry; Steam/Git исключения явны |
| Backup restore | Новый SQLite/artifact volume | Согласованные Task/run/evidence и secrets доступны после восстановления |

## Проверка implementation

Чистая логика state transitions, budgets, fingerprints и applicability проверяется через interface module с fixtures. Contract tests покрывают role capabilities, task envelopes, worker/bridge schema versions и unsupported cases. Реальные E2E выполняются на принятом Linux Docker/Steam/GMod/GPU стенде; fake worker его не заменяет.

UI smoke: project → Task → clarification → intents → verdict → результат → acceptance → commit/push outcome. Отдельно pause/resume и две Tasks. Тесты не должны дублировать каждый UI accessor или reversible Markdown edit; документации достаточно link/consistency checks.

## Агентное качество

Зафиксировать model/provider version, prompt/tool versions, fixtures, budgets, source и разрешённые data inputs. Начальная серия — пять задач по три попытки с учётом failures. Это поиск грубых дефектов, не надёжный рыночный процент качества.

Измерять принятую работоспособность, ложные pass, стоимость всех retries/reviews, время и потребность в ручной помощи. Упрощённый single-agent baseline можно сравнивать, но продукт обязан сохранять coordinator без source writes и independent reviewer. Parallel implementers включаются после измерения полезности и корректной интеграции.

## Alpha gates

- Три подряд полных цикла на benchmark с настоящим containerized client и SRCDS.
- Coordinator не может писать source; worktree writes выполнялись implementers, final verdict — отдельным reviewer.
- Каждое обязательное принятое условие связано с evidence именно final tree.
- Нет ложного превращения incomplete/skipped в passed.
- Acceptance и commit/push идемпотентны; recovery не повторяет завершённые внешние действия.
- Две Tasks независимы по диалогам/статусу/budget, связаны с общей картой проекта; изменения базы замечаются.
- Dev/staging не требуют двух одновременно работающих игровых стендов.
- Restore и чистая установка пройдены; resource matrix и сетевые каналы опубликованы.
- Два внешних разработчика проходят основное действие без ручного редактирования GLua/Git.

## Метрики

| Метрика | Метод | Цель-гипотеза |
| --- | --- | --- |
| Первый принятый результат | От готовой установки/Task до acceptance | До 30 минут на маленьком fixture |
| Warm feedback | Patch ready → полезное realm/state наблюдение | До 2 минут на fixture |
| Cost per accepted Task | API spend всех ролей и попыток / accepted | Измерить M2, затем выбрать лимит |
| Local resources | Idle/active/capture RAM/CPU/GPU/disk | Опубликовать реальные min/peak, затем настроить defaults |
| Grounded acceptance | Критерии со свидетельствами / принятые | 100% benchmark |
| Resume correctness | Отсутствие повторных side effects и потери состояния | Все обязательные recovery cases |
| Context efficiency | Tokens, повторные чтения, misses | Сравнить lexical + graph baseline |

Измеренного baseline сейчас нет. Желаемые показатели не являются характеристиками готового VibeMod.
