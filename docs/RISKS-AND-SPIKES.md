# VibeMod: риски, предположения и технические spikes

Дата исходного плана: 2026-12-06; состояние всех S-* на момент его написания — `not run`. Последующие измеренные результаты хранятся отдельно: [prerequisite baseline](development/2026-12-06-runtime-baseline.md), [первый control/UI срез](development/2026-12-06-integration.md). Эти проверки ещё не закрывают игровой M0 или S-02. Первичные факты см. в [client-runtime](research/client-runtime.md) и [server-debugging](research/server-debugging.md).

## Риски, влияющие на форму продукта

| Риск | Последствие | Как обнаружить рано | Ответ |
| --- | --- | --- | --- |
| Реальный клиент не запускается в выбранном контейнере | Отсутствует обязательный clientside feedback | S-01 | Исправить image/GPU/display route, сохранить container requirement |
| Нет требуемого GPU/display/Steam session | Сервер есть, визуальной среды нет | S-01, S-08 | Проверить host prerequisites и on-demand capture до сложной оркестрации |
| Условия Steam/Facepunch ограничивают automation/AI use | Нельзя обещать все способы автономного playtest | S-02 | Зафиксировать допустимые операции и данные; manual path; запросить уточнение условий отдельно |
| Bridge теряет сообщения или не достигает private worker | Ложное отсутствие ошибок | S-03 | Seq/ack, loss counters, alternate spool, incomplete result |
| Refresh оставляет старое состояние | Проверяется смесь revisions | S-04 | Restart/reconnect как эталон; generation receipts |
| GLua parser отвергает легальный диалект | Невыполнимые «исправления» корректного кода | S-05 | Совместимый parser, runtime checks, explicit unknown |
| Workshop и build меняются | Прежний результат невоспроизводим | S-06 | Manifest/hashes, controlled updates, best-effort label |
| Агент объявляет успех без проверки | Потеря доверия к продукту | S-07 и evaluation | Acceptance → evidence mapping, bounded retries |
| Два исполнителя используют один target | Невоспроизводимые результаты и потеря кода | T-03/T-12/T-17 | Worktrees, fencing, integration queue |
| Dev и staging смешивают данные | Нельзя доверять повторной приёмке | S-09 | Раздельные profiles/volumes и проверка immutable artifact |
| Данные addon переживают code rollback | Поведение после отката меняется | S-04/S-06 | Test data profile/reset; migrations отдельно |

## S-01. Реальный Linux runtime route

Вопрос: можно ли на имеющемся Linux-компьютере в Docker-контейнерах поднять dedicated 4020, запустить принадлежащий владельцу native client 4000 и соединить их?

Провести: записать hardware, Docker Engine, image digest, libraries, Steam installation/ownership, GPU/display, game build/branch/architecture; подготовить отдельные persistent volumes; проверить минимальные devices/groups/display credentials, кадр и три stop/start. Host-launch использовать только как диагностическое сравнение.

Pass: три успешных контейнерных запуска, настоящий client realm, непустой кадр, подключение, server/client heartbeat, точные launcher/argv без секретов; отсутствует обязательный privileged/full-host доступ. Fail: host game работает, а container game нет; чёрный кадр/crash/нет bridge. Сохранить repro и пересмотреть container route; не подменять требование запуском на host. Time-box: 2–3 рабочих дня при готовой установке; сложность GPU/display может потребовать пересмотра срока.

## S-02. Граница automation и AI данных

Вопрос: какие способы использования можно включить в поставку для своего dev server, в том числе игровые кадры, ошибки, автоматический ввод и runtime evaluation?

Проверяемые источники: [Steam Subscriber Agreement](https://store.steampowered.com/subscriber_agreement/) §4.C (revision 2026-09-10) и [Facepunch Terms](https://facepunch.com/legal/tos) (в исследовании: updated 2026-12-02). В них отдельно рассматриваются automation и AI-related использование; точные выдержки и пределы вывода сохранены в клиентском исследовании. Наличие modding interface не доказывает разрешение всех AI workflows.

Разложить data flow: собственный source code; official reference material; runtime error text; игровые числовые события; screenshot/video; human-controlled input; automated input; dedicated-server provisioning. Для каждого записать разрешённость/неопределённость, основание и влияние на capability. Если источник не даёт ответа, получить отдельное компетентное уточнение до обещания функции; это не требует публикации или отправки сообщений в текущей задаче.

Pass: зафиксирована продуктовая матрица допустимых workflows с основаниями, вариантом ручного playtest и правилами model egress. Заключение «всё разрешено, потому что локально» не считается pass. Если вывод требует внешнего разъяснения, статус `pending clarification`, конкретные спорные capabilities остаются выключенными, разработка прочих module продолжается. Техническая работоспособность не закрывает этот gate.

## S-03. Bridge, HTTP и ошибки

Вопрос: как получить различимые server/client errors и надёжно связать их с snapshot в self-hosted сети?

Сравнить `lua_error_url`, актуальные error hooks и dev bridge. Проверить server → private worker с documented startup flag, client → server маршрут и fallback spool. Ввести 4xx/5xx, worker offline, duplicate delivery и log storm. Не считать success callback подтверждением HTTP 2xx.

Pass: по одной намеренной ошибке каждого realm видны в UI с source, target generation и marker; неизвестная корреляция маркирована; потери и дубли учтены; reconnect не зависает. Проверить поведение server/client, не предполагать поддержку menu в обычном addon. Time-box: 2–3 дня.

## S-04. Применение кода и чистота состояния

Проверить edit существующего/нового file, изменение include/AddCSLuaFile, rename/remove hook, timer, entity, material и gamemode startup. Сравнить auto refresh, map reload и process restart. Добавить мутацию addon data.

Pass: есть таблица class-of-change → минимальный проверенный способ применения; неоднозначность вызывает restart/reconnect; receipt доказывает новый snapshot. Reset игровых данных либо работает на fixtures, либо явно отсутствует. Time-box: 2 дня.

## S-05. GLua static checks

Подготовить fixtures: используемые расширения GLua, client/server globals, shared delivery, hook/net names, типичная ошибка `nil`, недоставленный client file и несовместимый binary module. Сравнить parser/LuaLS definitions с фактической компиляцией/загрузкой в GMod.

Pass: корректные fixtures не блокируются generic Lua parser; известные ошибки обнаруживаются на соответствующем уровне; нет утверждения, что static check доказывает поведение. Выход: выбранный инструмент с зафиксированной версией и явно описанными пробелами. Time-box: 1–2 дня.

## S-06. Content Set и воспроизведение

Сравнить local addon, Workshop addon, collection и дополнительный mounted content. Проверить server mount, client delivery, повторный запуск после обновления и исчезновения dependency. Отдельно проверить, что snapshots не включают secrets и game installation целиком.

Pass: mismatch обнаруживается до приёмки, доступные hashes сохранены, неполный lock отражён как best-effort. Права на хранение/перенос cache проверены для конкретного контента. Time-box: 1–2 дня.

## S-07. Agent backend и качество инструментов

Проверить один доступный внешний model backend, при необходимости сравнить второй API profile на том же GLua change. Local inference не нужен для MVP. Проверить coordinator/planner без writes, implementer, independent reviewer, intent claim/write-back и итоговую acceptance. Также typed tools, cancellation, artifacts, usage accounting и checkpoint/resume.

Pass: bounded Task завершена с независимым acceptance mapping, главный агент не может редактировать source, unchanged event loop не создаёт model polling, прерывание не дублирует side effects. Сохранены tokens всех ролей, reads, attempts, cost и outcomes. Time-box: 2–3 дня.

## S-08. Кадры клиента в локальной web IDE

На принятом container route проверить on-demand capture HUD/Derma/DHTML, корректный render hook, image size, resolution и source/runtime attribution. Сравнить игровой capture с display capture для меню; выбрать минимальный объём. Human input из браузера и постоянный streaming — отдельные будущие эксперименты.

Pass: reviewer открывает непустой кадр нужной revision, HUD читаем, несовместимые menu/overlay случаи маркируются, capture не создаёт постоянный encoder load. Измерены latency, FPS/tick impact и размер artifacts. Чёрный кадр, потерянная identity или отсутствие client frame — fail. Перед передачей в модель применяется S-02. Time-box: 1–2 дня.

## S-09. Dev → staging без production-доступа

Подготовить два profiles/набора test data: рабочий dev и чистый staging. По очереди запустить их на одном host; доставить immutable artifact, сверить content/build/source identity и выполнить приёмочный сценарий. Существующая production инфраструктура не является зависимостью.

Pass: staging не читает/не меняет dev data случайно, версия переносится точно, readiness/ошибки видны, одновременные игровые процессы не обязательны. Неизвестный reset addon data явно отмечен. RCON-only и произвольные hosting panels остаются future attach adapters. Time-box: 1–2 дня.

## S-10. Настоящий multiplayer

После alpha проверить два реальных client seats, доступ к Steam subscriptions, независимые identities, ownership input и resource limits. Server bots не заменяют rendering/prediction/net поведение реального клиента.

Pass: один сценарий связывает события server и обоих clients, версии совпадают, разрыв одного игрока не делает вторую дорожку «пройденной». До spike не обещать произвольное число клиентов из одного Steam account. Time-box: 2–3 дня после подготовки seats.

## S-11. Resource budget и egress локальной установки

Измерить на указанном hardware: cold install/build, idle product с остановленной игрой, server-only, client+server, capture, API task и staging переключение. Метрики: host/container RSS и peak, CPU, pids, disk/images/volumes, GPU usage/VRAM, tick/FPS, startup/feedback time. Сравнить cap/no-cap и редкие кадры; OOM или нарушенный gameplay не выдавать за удачную оптимизацию.

Проверить три сетевых режима: bootstrap/update, strict-local с импортом и model-API-only плюс optional настроенный Git remote. Записать реальные обращения Steam/Workshop и неизвестные обязательные endpoints; отсутствие прикладного cloud backend не подменяет доказательство полностью offline Steam.

Pass: опубликована минимальная проверенная конфигурация и resource matrix; idle policy останавливает принадлежащие run игровые containers, repeated task не создаёт копию game installation; выбранные caps сохраняют assertions/readiness. Нет web search, hosted DB/telemetry/внешнего artifact store; исключения Steam/Git явно видны в настройках. Численный RAM/GPU budget согласуется с измерением. Time-box: 2–3 дня после S-01.

## Решения, ожидающие данных

- Точный поддерживаемый Linux image, Docker/GPU/display route и client launcher.
- Ограничения допустимых AI inputs и autonomous actions после S-02.
- Минимальные RAM/GPU/disk требования и caps, доказанные S-11.
- Нужен ли постоянный local browser streaming после on-demand кадров.
- Какие addon data можно reset автоматически и что требует migrations.
- Какие GLua symbol extraction достаточно точны для knowledge graph.
- Лицензия VibeMod/bridge, использование ARTEX как reference и правила сторонних adapters.

Новые сведения дополняют reports и ADR с датой, источником и областью применимости. Предположение после удачного эксперимента становится подтверждённым только для зафиксированной матрицы окружения.
