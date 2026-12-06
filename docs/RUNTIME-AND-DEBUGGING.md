# VibeMod: запуск GMod/SRCDS и отладка

Статус: проект, 2026-12-06. Факты и первичные источники собраны в [клиентском исследовании](research/client-runtime.md) и [исследовании SRCDS/GLua](research/server-debugging.md). Описанные ниже протоколы VibeMod предлагаются к реализации; их пока нет в repository.

## Матрица поддержки

| Путь | Цель | Статус в плане |
| --- | --- | --- |
| Linux Docker control + SRCDS container | Локальное управление и серверная среда | Обязательная основа MVP |
| Linux GMod client container + GPU/display | Настоящий client realm, кадры и проверка | Обязательный container route; принять после S-01/S-11 |
| Windows client/server adapters | Будущая поддержка другой ОС | После Linux MVP |
| On-demand кадры в локальной web IDE | Visual review и приёмка UI | Базовый capture без постоянного streaming |
| Один SRCDS без игрового клиента | Server-only проверки во время работы | Частичное покрытие; не завершает client criteria |
| Отдельный staging profile | Проверка результата перед выпуском | Локально; по умолчанию использует стенд последовательно с dev |

Дистрибутив, graphics stack, версия игры, architecture и launcher фиксируются по результату spike. Старые инструкции и существование ветки `x86-64` не определяют текущую architecture всех binary. В декабрьском патче 2026 Facepunch сообщает 64-bit default для Windows client; Linux и dedicated проверяются отдельно.

## Установка и обнаружение

Dedicated server — Steam app 4020; Facepunch описывает anonymous SteamCMD install/update. Worker устанавливает его в выделенный каталог от непривилегированного пользователя, проверяет manifest и запуск карты. Обновление game files отделено от addon source: `validate` не должно перетирать разработку.

Игровой клиент — платный app 4000. Базовый путь: владелец подготавливает Steam/GMod и собственную session для container route; установка и Steam state хранятся в выделенном persistent volume или импортируются из локального источника. Конкретный поддерживаемый маршрут импорта/запуска доказывается S-01. Steam Guard, пароль и покупка не становятся задачами LLM. Успешная установка 4020 не доказывает возможность anonymous install 4000. Готовый образ VibeMod не содержит game binaries или чужую Steam session. В strict-local mode отсутствуют автоматические downloads; отдельный bootstrap/update mode явно разрешает Steam/Workshop.

Launcher определяется через установленный Steam и проверенный platform adapter. Для Linux сохраняется фактически обнаруженный launcher, а не захардкоженное имя `gmod.exe` или предположение о наличии `gmod.sh`. На Windows также проверяются текущие binary и launch options.

Контрольный запуск фиксирует exit code, используемые libraries, рабочий каталог, build/branch/architecture, display, ports и источники контента. Требование graphical session/GPU для выбранного client route проверяется запуском; `Xvfb` или software rendering не объявляются рабочими до проверки.

## Модель профиля запуска

Profile задаёт тип проекта, карту, gamemode, локальный source mount, server/client targets, способ запуска, Content Set, политику применения кода, допустимые dev operations и правила остановки. Секреты задаются ссылками на secret store.

Content manifest перечисляет local addons, Workshop IDs, доступную identity downloaded content, mounted game dependencies и неизвестные версии. Workshop ID или collection не являются неизменяемым lock: контент может обновиться или исчезнуть. Полная воспроизводимость требует разрешённого локального cache и hashes; если cache невозможен, результат маркируется best-effort.

Разделять четыре действия: загрузить контент серверу, mount серверу, доставить клиенту и подтвердить загрузку клиентом. `resource.AddWorkshop` и server workshop collection решают разные части задачи. Paid external game content не включается в поставку VibeMod.

## Состояния готовности

```mermaid
stateDiagram-v2
    [*] --> Discovered
    Discovered --> Prepared: проверены installation и profile
    Prepared --> Starting: выдана lease
    Starting --> ServerReady: карта и server heartbeat
    ServerReady --> ClientConnecting: client route доступен
    ClientConnecting --> Ready: client heartbeat + revision receipt
    Ready --> Applying: новый snapshot
    Applying --> Ready: проверена новая generation
    Ready --> Unknown: потерян worker
    Unknown --> Ready: reconciliation
    Starting --> Failed: deadline или exit
    Applying --> Failed: неоднозначная доставка
    Ready --> Stopped: завершение
```

Readiness — набор независимых predicates: process alive, map loaded, server realm heartbeat, client connected, client realm heartbeat, bridge protocol compatible, source snapshot matches. Server-only профиль может быть ready без клиента, но его capability не включает client playtest.

## Bridge и сбор свидетельств

Первый канал — официальный [`lua_error_url`](https://wiki.facepunch.com/gmod/Lua_Error_Logging): server ConVar задаёт POST endpoint, ошибки server и connected clients содержат realm и stack. Это полезный независимый источник, но сам формат не гарантирует run ID, player identity, полный порядок и доставку каждого сообщения.

Второй канал — dev addon VibeMod: heartbeats, marker активного snapshot, сценарные assertions и ограниченные probes. [`GM:OnLuaError`](https://wiki.facepunch.com/gmod/GM:OnLuaError) и [`GM:OnClientLuaError`](https://wiki.facepunch.com/gmod/GM:OnClientLuaError) проверяются на принятом build; у server hook для client errors может отсутствовать stack и действует подавление spam. Wiki нельзя подменять обещанием lossless telemetry.

Предлагаемый маршрут: client bridge → GMod net → server bridge → локальный worker collector → control. Для HTTP к private/loopback адресам у GMod есть ограничения; [`HTTP`](https://wiki.facepunch.com/gmod/Global.HTTP) описывает `-allowlocalhttp` только для dedicated server. Поэтому прямой HTTP от client в localhost не является архитектурной предпосылкой. Server-to-worker транспорт проверяется S-03; fallback — bounded spool в разрешённом game data directory, который читает worker.

Server проверяет actor, размеры, rate limits и допустимые message types; сообщения от клиента сохраняют происхождение `client_reported`. Bridge не проксирует arbitrary client команды в host shell. Ack внешнего HTTP учитывает статус ответа, а не только вызов success callback. Ошибка самого collector не должна порождать бесконечную рекурсию error logging.

Идентификаторы наблюдения: project, target, instance generation, realm, source sequence, run/playtest/step при наличии, code snapshot, content/profile fingerprint, source и received timestamps, payload schema version. Встроенным error reports без надёжной корреляции присваивается `unattributed`; предположение по времени не делает их подтверждением конкретного шага.

Worker ведёт ограниченный spool, повторяет доставку с дедупликацией и сообщает о потерянном диапазоне. У каждого source своя sequence; одинаковые wall clock timestamps разных машин не создают достоверный общий порядок.

## Что означает отладка в MVP

| Возможность | Реализация | Уровень уверенности |
| --- | --- | --- |
| Lua error и stack | Official report + bridge + console fallback | Проверить полноту на build |
| Server/client разделение | Realm в событии + identity процесса | Обязательно |
| Click-to-source | Path mapping + проверка source snapshot | Обязательно |
| Состояние игровой механики | Специальный probe/structured assertion | Только для доступных instrumented участков |
| Hooks/timers/net trace | Выборочная инструментализация с лимитом | Следующий этап |
| Client HUD/UI | Настоящий клиент, кадр и ручная приёмка | Обязателен настоящий client route |
| Breakpoints/step/watch | Отдельный debugger adapter | Вне обещаний MVP |
| Native crash | Exit, stderr, crash artifact, build fingerprint | Символизация и native attach позже |

GLua имеет отличия от обычного Lua; parser/linter должен поддерживать используемый диалект. Generic `luac` не является единственным синтаксическим gate, а LuaLS с definitions не заменяет выполнение в GMod. Binary modules зависят от ОС, architecture и ABI и требуют отдельной матрицы совместимости.

`debug.sethook` не обеспечивает универсальную breakpoint-модель: wiki [`debug.sethook`](https://wiki.facepunch.com/gmod/debug.sethook) отмечает ограничения JIT и взаимодействие с обнаружением бесконечных циклов. Остановка server main thread может нарушать сетевую сессию. Для probes задать budgets; застрявший Lua/engine код ограничивается внешним process deadline, а не обещанием прервать любой скрипт изнутри.

## Применение изменений

Три режима: refresh Lua для проверенных случаев, reload map для пересоздания мира, restart process для чистого состояния или binary changes. Runtime выбирает минимальный известный корректный режим и пишет его в receipt. В начале MVP предпочтителен restart/reconnect как эталонный путь; ускорение через refresh добавляется после сравнения состояний.

Auto Refresh не гарантирует очистку старых hooks, timers, closures и игровых entities. Новый файл на диске также не гарантирует его загрузку или доставку клиенту. После применения обязательны generation heartbeat и snapshot marker; для потенциально изменившейся загрузки — reconnect либо restart.

Rollback кода не откатывает автоматически game data, SQLite внутри аддона или внешние DB. Проверки с мутациями используют отдельный test data profile и сценарный reset. Неподдерживаемый reset явно помечает сценарий невоспроизводимым.

## Сценарии и участие человека

Сценарий содержит preconditions, привязку к actor/realm, версионированные actions, assertions, deadlines и teardown. Первые actions — ожидание heartbeat, marker, сбор ошибки и шаги оператора. Базовый playtest допускает: разработчик играет, VibeMod собирает наблюдения, координатор сопоставляет результат с условиями приёмки.

Автоматическое управление игровым вводом и передача gameplay-derived данных в AI выделены в capabilities и требуют S-02: актуальные Steam и Facepunch terms нужно проверить для конкретного способа использования. Положительный технический эксперимент не закрывает этот вопрос. До этого продукта можно разрабатывать управление средой, редактор и ручную приёмку; обещание полностью автономного игрового тестировщика остаётся за этим gate.

## Dev и staging; будущий attach

В MVP новый dev server и отдельный staging profile работают локально в контейнерах. Они имеют раздельные addon data/config и по умолчанию используют один игровой стенд последовательно. В staging переносится проверяемый immutable artifact; source/runtime receipts создаются заново. Перенос кода не является переносом всех секретов или production data.

Подключение произвольного существующего сервера — будущий adapter. Attach явно выбирает `observe`, `manage-dev` или `release`. Импорт логов и supplied configuration возможен без bridge, подробная диагностика требует addon/worker. Начальное attach не изменяет карту или параметры.

RCON хранится как secret reference, доступен через worker или защищённый маршрут и ограничивается набором разрешённых команд. Он не предоставляет file synchronization, client identity, screenshots или breakpoint debugger. Public server listing/GSLT, game ports, query/RCON transport и NAT проверяются для выбранного профиля по официальной документации; сетевые defaults не принимаются за неизменяемую полную карту портов.

## Кадры без постоянного streaming

Официальный [`render.Capture`](https://wiki.facepunch.com/gmod/render.Capture) работает в client render hook, для финального вида рекомендует PostRender, не захватывает Steam overlay и возвращает nil при Escape menu. [`file.Write`](https://wiki.facepunch.com/gmod/file.Write) разрешает PNG/JPG в game data и меняет имя в lowercase. Дата доступа: 2026-12-06.

Предлагаемый local route: reviewer запрашивает capture ID → client bridge снимает кадр в правильном hook → пишет image и completion metadata в выделенный game-data subdirectory → worker читает его через разрешённый volume и регистрирует artifact. Source/runtime IDs, frame dimensions и marker связываются с capture ID. Worker ждёт завершение записи и проверяет image/digest/size; частичный файл не становится evidence.

Большое изображение не пересылается одним GMod net message. Локальный volume избегает этого ограничения и отдельного upload SaaS. Если нужен menu/desktop capture, это другая capability с собственным разрешением и проверкой. Весь transport и FPS/tick impact ещё проверяются S-08; наличие официального capture не означает готовый Docker capture route.

## Ресурсы локального стенда

Одна persistent installation на выбранный app/profile, без копии GMod на каждого субагента. Runtime manager выдаёт lease одному reviewer/scenario, применяет проверенные CPU/RAM/pids caps и останавливает игру после idle/приёмки по настройке. Capture запускается по запросу, без постоянного encoder.

Снижение resolution/FPS и server load допустимо только при сохранении проверяемого поведения; точные launch options и параметры надо валидировать на build. GPU allocation измеряется отдельно от cgroups. Нельзя обещать одинаковое покрытие, выключив rendering или заменив клиента ботом. Минимальный host budget определяется S-11.

## Первый сквозной сценарий

На чистом dedicated sandbox загрузить собственный addon. Клиент владельца подключается, сообщает bridge version и snapshot. Намеренно вызвать одну server и одну client Lua error, увидеть обе с realm и source link. Исправить код, применить чистым restart/reconnect, повторить вручную сценарий HUD и сохранить assertions/наблюдения с новой revision. Этот срез — gate до сложного графа, streaming и нескольких исполнителей.
