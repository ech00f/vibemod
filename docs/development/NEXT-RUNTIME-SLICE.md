# Следующий срез: ручная серверная сессия из Task

Статус: coordinator draft, 2026-12-07 UTC. Реализация не начата. Этот документ фиксирует следующий небольшой результат после публикации foundations; не добавляет работающие endpoints или игровые гарантии. Исходные требования — [архитектура](../ARCHITECTURE.md), [Task model](../TASK-MODEL.md), T-03/T-04/T-06/T-07 из [roadmap](../MVP-ROADMAP.md).

## Проверяемый результат

Владелец из Task запускает один настроенный server-only dev/staging profile, видит карту, server heartbeat и Lua errors с происхождением, затем останавливает сессию. После restart control/manager повторный запрос сверяет сохранённую generation и существующий контейнер до запуска нового. Server-only результат явно не покрывает client, HUD, capture или полный M0.

Task, Job и runtime session остаются разными записями. Ручной runtime smoke не объявляет Task исполненной агентами, не создаёт фиктивный independent review и не заменяет human acceptance. Поля Runs/Intents заполняются только будущим настоящим исполнением.

## Владение сессией и ресурсом

Один session Job удерживает `resource_key: host/game` всё время, пока существуют его игровые effects. Запуск долгоживущего server нельзя завершать `finish`, означающим resource-clear ACK. Job остаётся leased с heartbeat до stop, deadline или cancellation, после которых manager подтверждает фактическую остановку принадлежащей generation.

Stop — durable запрос на существующую session, а не другой Job, ожидающий занятый этой session ресурс. После потери lease очередь удерживает slot в reconciling; доверенный manager сначала проверяет и останавливает старые effects, затем подтверждает освобождение точного attempt/token. Неизвестный контейнер или несовпадающие labels/generation дают unknown/conflict; чужие объекты не останавливаются.

Control остаётся единственным SQLite writer. Создание session, Job и связанного Task event входит в одну короткую транзакцию на одном handle. Evidence store вызывается после её завершения: его interface сам владеет committed receipt transaction. Worker не открывает product DB.

## Interface control / runtime manager

Manager получает маленький набор операций: reconcile текущего target, start настроенного profile, получить bounded состояние и stop конкретной generation. Только он владеет Docker lifecycle. Browser и model выбирают разрешённые profile IDs и действия; Docker args, paths, mounts, image tags, console text и trusted attribution не принимаются из такого запроса.

Нужен отдельный локальный execution grant для manager, отличный от browser session. Предпочтительный транспорт — выделенный Unix socket с проверенными permissions/peer identity. Конкретную schema и поставку manager в Docker должен реализовать исполнитель; source agents и game containers не получают Docker socket, product DB или desktop grants. Публичные браузерные routes не выдают claim/heartbeat/finish или trusted ingestion capability.

Фиксируются desired state, Job/attempt/token, точный container ID, owner labels/generation и launch identity. Manager сверяет актуальное владение перед принятием команды и непосредственно перед effect. Проверка fencing только в SQLite не останавливает устаревший внешний процесс. Restart не создаёт новую копию game installation.

## Source и наблюдения

SourceSnapshot, RuntimeFingerprint и DeploymentReceipt сохраняют значения из [словаря](../../GLOSSARY.md). Source mount или bridge revision сами не доказывают загрузку каждого file. Пока нет доставки immutable source snapshot, runtime показывает observed source marker и incomplete attribution. Настоящую project delivery следует реализовать после reviewed workspace materialization.

Worker читает только DATA spool настроенного target и передаёт bounded bytes с выданным control trusted context. Addon-declared IDs остаются отдельными raw observations. Control проверяет допустимые project/target/instance/task/run/snapshot ссылки. Marker intent, фактический `server.OnLuaError` и client-reported event не объединяются в один вид доказательства.

Начальный spool adapter сохраняет ready files. Он не обещает непрерывный collector: после 32 файлов producer может терять новые события. Для bounded session надо либо ограничить длительность по измеренной capacity и показать остаток, либо сначала разработать exclusive claimed-file protocol при остановленном/исключительно принадлежащем writer. Check-then-unlink mutable ready path не подходит. Любая будущая очистка выполняется после durable receipt; crash после commit должен возвращать прежний receipt.

## Проверки результата

- Реальный SQLite restart: session/Job/Task event атомарны, cancellation и expired ownership не освобождают ресурс до подтверждения остановки, stale tokens отклоняются.
- Через тот же session interface проверяется deterministic adapter и настоящий Docker SRCDS на существующем install volume; никакого game tree на каждого агента.
- Browser session не получает execution grant. Host/Origin/CAS, пагинация Task и сохранение draft после 409 продолжают работать.
- UI показывает generation, server-only coverage, provenance, incomplete attribution и отсутствие полной delivery гарантии. Отсутствие errors не превращается в успешное assertion.
- После restart manager сверяет точные owned container ID/labels/generation; foreign collision сохраняется без удаления. Stop/idle/deadline затрагивают только свой runtime.
- Перед публикацией: independent review исходников, исправления исполнителем, combined-tree review, отдельный commit/push и проверка фактически развёрнутых artifacts.

Model provider, платный client login, автоматический игровой ввод, визуальная проверка и S-02 в этот срез не входят. Их подготовка и проверка продолжаются отдельно; этот план не объявляет полный agent loop или client runtime готовыми.
