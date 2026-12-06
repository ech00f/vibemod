# VibeMod: GMod dedicated server и отладка

Проект: [ech00f/vibemod](https://github.com/ech00f/vibemod). Ограничения container route уточняются отдельно; этот документ фиксирует источники GMod.

**Дата доступа ко всем источникам: 2026-12-06 (UTC).** Только research: SteamCMD, server и clients не устанавливались и не запускались. Spikes ниже имеют статус **not run**.

**Confidence:** **высокий** — прямое утверждение Facepunch, Valve или разработчика соответствующего инструмента; **средний** — старый snapshot, неоднозначное описание либо архитектурный вывод; **не подтверждено** — источник недоступен или нужен эксперимент с конкретным build. Confidence источника не означает проверенную интеграцию.

При расхождении wiki и датированных release notes приоритет отдан release notes: [September 2026 Update](https://gmod.facepunch.com/news/september-2026-update) изменяет binaries, ConVars и logs; [December 2026 Patch](https://gmod.facepunch.com/news/december-2026-patch) изменяет Windows client default. **Confidence: высокий.**

## Граница MVP

Рекомендуемый MVP: worker управляет выделенным dedicated server, пишет console output, принимает bridge events и показывает error/path/line/stack с realm и revision. Для ошибок есть официальные hooks и `lua_error_url`; для syntax check — engine compilation без исполнения. Для проверки client realm нужен настоящий подключённый GMod client. Это вывод из [States](https://wiki.facepunch.com/gmod/States), [OnLuaError](https://wiki.facepunch.com/gmod/GM:OnLuaError), [OnClientLuaError](https://wiki.facepunch.com/gmod/GM:OnClientLuaError), [Error Logging](https://wiki.facepunch.com/gmod/Lua_Error_Logging), [CompileString](https://wiki.facepunch.com/gmod/Global.CompileString). **Confidence: высокий для механизмов, средний для архитектуры.**

Не обещать universal breakpoints/step/locals, полную доставку всех errors или reliable universal hot reload: debug hooks могут пропускать JIT code, client errors фильтруются, refresh повторно исполняет файлы без очистки всех прежних callbacks. [debug.sethook](https://wiki.facepunch.com/gmod/debug.sethook), [OnClientLuaError](https://wiki.facepunch.com/gmod/GM:OnClientLuaError), [Auto Refresh](https://wiki.facepunch.com/gmod/Auto_Refresh). **Confidence: высокий.**

## 1. SteamCMD, app IDs, branches и binaries

| Вопрос | Подтверждённый факт | Confidence |
| --- | --- | --- |
| Dedicated app | Для server используется `app_update 4020`, доступен `login anonymous`. Это отдельный app от игрового клиента 4000. [Dedicated Server](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server), [Steam client app](https://store.steampowered.com/app/4000/Garrys_Mod/) | Высокий |
| Каталог/verification | Документированы `force_install_dir` и `app_update 4020 validate`; при проблемах Facepunch советует указать каталог до login. [Dedicated Server](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server) | Высокий |
| Branch selection | Описаны `-beta dev`, `-beta prerelease`, `-beta x86-64`. Возврат к stable — `-beta public`; просто убрать `-beta` недостаточно: выбранная ветка сохраняется. [Branches](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server#theexperimentalbranches) | Высокий для инструкции; depot/build не проверен |
| Совместимость | Dev client обычно подключается к normal server, но перед обновлениями возможны несовместимости. Гарантии любой пары branches нет. [Dev Branch](https://wiki.facepunch.com/gmod/Dev_Branch) | Высокий |
| Linux launch | Официальный пример: `./srcds_run -game garrysmod +maxplayers 32 +map gm_construct`. Wrapper подтверждён, точный x64 ELF каждого branch — нет. [Dedicated Server](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server), [Linux guide](https://wiki.facepunch.com/gmod/Linux_Dedicated_Server_Hosting) | Высокий для wrapper |
| Windows 64-bit | С сентября 2026 64-bit Windows client, dedicated server и большинство tools доступны во всех версиях игры. Добавлен `srcds_console.exe`, вариант `srcds.exe`, использующий существующую консоль. Architecture нельзя определять только по branch name. [September Update](https://gmod.facepunch.com/news/september-2026-update) | Высокий |
| Windows default | С 2026-12-03 game client по умолчанию 64-bit. Это не утверждение о default architecture Linux server. [December Patch](https://gmod.facepunch.com/news/december-2026-patch) | Высокий |
| macOS dedicated | Больше не поставляется. [Dedicated Server](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server) | Высокий |

Пример будущей установки, **здесь не выполнялся**:

```text
steamcmd +force_install_dir /srv/gmod +login anonymous +app_update 4020 -beta public validate +quit
```

Параметры взяты из [Facepunch guide](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server); каталог является примером worker configuration. **Confidence: высокий для параметров.**

Anonymous download не равен идентификации работающего сервера. Facepunch требует GSLT для корректного размещения, отсутствие токена штрафуется в server browser. Для GSLT указывается base game **4000**, а не tool **4020**; каждому серверу нужен уникальный token. Для скрытого dev server описан `+hide_server 1`; неверный/истёкший GSLT может мешать старту. [Steam Game Server Accounts](https://wiki.facepunch.com/gmod/Steam_Game_Server_Accounts). **Confidence: высокий.**

Worker должен фиксировать app ID, branch, build/depot, выбранный executable, OS/architecture и runtime fingerprint. Совместимость binary modules не выводится только из `x86-64`. Это проектный вывод из [изменений binaries](https://gmod.facepunch.com/news/september-2026-update) и [платформенных вариантов модулей](https://wiki.facepunch.com/gmod/Creating_Binary_Modules:_CMake). **Confidence: средний.**

## 2. Linux dependencies и порты

SteamCMD и GMod server — разные компоненты для проверки libraries. Facepunch связывает ошибку `linux32/steamcmd: No such file or directory` на 64-bit Linux с отсутствием 32-bit libraries. Но guide содержит старые `ia32-libs`, Ubuntu 12.04 и GLIBC workaround; это не универсальный image recipe для 2026. [Linux Hosting](https://wiki.facepunch.com/gmod/Linux_Dedicated_Server_Hosting). **Confidence: высокий для описанной причины, средний для применимости guide.**

Официальный Debian bookworm package `steamcmd` существует для **i386** и зависит, в частности, от `libc6` и `libstdc++6`. Это факты о данном package, не полный dependency list SteamCMD self-update/server/addons. Современный runtime image надо проверять по фактическим binaries и запуску. [Debian steamcmd](https://packages.debian.org/bookworm/steamcmd). **Confidence: высокий для packaging; конкретный image MVP не подтверждён.**

| Назначение | Проверенная часть | Настраиваемость / граница |
| --- | --- | --- |
| Game server endpoint | Facepunch dump: `hostport` 27015, `hostip`/`ip`, command `connect`. Client `permissions.AskToConnect` добавляет 27015 без указанного порта. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [AskToConnect](https://wiki.facepunch.com/gmod/permissions.AskToConnect) | Port/address настраиваются. Startup mapping и UDP/TCP sockets конкретного build проверить. **Confidence: средний для snapshot.** |
| Client endpoint | `clientport` 27005, описан как game client port. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod) | Настраиваемый client parameter; не обязательный inbound port dedicated server. **Confidence: средний.** |
| SourceTV | `tv_port` 27020. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod) | Настраиваемая отдельная возможность; не включать в minimal profile без SourceTV. **Confidence: средний.** |
| Master/query traffic | Valve описывает UDP GameSocketShare для Source games; GMod dump содержит `sv_master_share_game_socket` и условное использование `-steamport + 1`. [Steamworks](https://partner.steamgames.com/doc/api/ISteamGameServer#HandleIncomingPacket), [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod) | Отдельный обязательный query/master port нельзя назначать всем deployments механически. **Confidence: высокий для механизма Valve, средний для image.** |
| Remote game logs | `log`, `logaddress_add`: destination address/port для UDP logs. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod) | Destination configurable; это не доказанный полный Lua error stream. **Confidence: средний.** |
| Worker/FastDL | `lua_error_url` и `sv_downloadurl` задают URL. [Error Logging](https://wiki.facepunch.com/gmod/Lua_Error_Logging), [Serving Content](https://wiki.facepunch.com/gmod/Serving_Content) | HTTP(S) address/port выбирается deployment; фиксированного IDE port нет. **Confidence: высокий.** |

Dump не является полным firewall list: `systemlinkport` и `matchmakingport` в нём ещё видны, но удалены сентябрьским обновлением. Имя ConVar не доказывает протокол, направление и наличие listening socket. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [September Update](https://gmod.facepunch.com/news/september-2026-update). **Confidence: высокий для удаления.**

Valve Developer Wiki возвращал Anubis вместо содержимого [SteamCMD](https://developer.valvesoftware.com/wiki/SteamCMD) и [Source RCON Protocol](https://developer.valvesoftware.com/wiki/Source_RCON_Protocol). Поэтому здесь **не подтверждены** полный sockets/firewall matrix, exact RCON port/transport, wire packet ceiling и Steam outbound allowlist. Непроверенный полный список не подменяется типовыми числами из памяти.

## 3. Realms и загрузка Lua

GMod имеет три независимых states: **server**, **client**, **menu**; globals не разделяются. Client/server общаются явно, например через `net`. Dedicated server выполняет server realm/симуляцию; client — ввод, prediction, rendering. Listen server может быть в одном приложении с client, но states раздельны. **Shared не является четвёртым state:** source выполняется отдельно в соответствующих realms. [States](https://wiki.facepunch.com/gmod/States). **Confidence: высокий.**

Menu — изолированный внутренний client state. Menu addons/modifications официально не поддерживаются и требуют подмены engine Lua files. Menu instrumentation не включается в обычный bridge addon MVP. [States](https://wiki.facepunch.com/gmod/States). **Confidence: высокий.**

`AddCSLuaFile` отмечает файл для отправки clients, `include` исполняет файл в текущем realm. Некоторые пути, включая `lua/autorun/client/`, передаются автоматически. Документированы пределы AddCSLuaFile: 8192 файлов, 64 KB compressed LZMA на файл; виртуальные пути общие для addons, возможны конфликты одинаковых имён. [AddCSLuaFile](https://wiki.facepunch.com/gmod/Global.AddCSLuaFile), [Include guide](https://wiki.facepunch.com/gmod/Understanding_AddCSLuaFile_and_include). **Confidence: высокий.**

Server-only test не проверяет HUD/VGUI/rendering/client prediction. Нужен реальный client; menu — отдельная область. Вывод из [States](https://wiki.facepunch.com/gmod/States). **Confidence: высокий.**

## 4. GLua dialect и проверки

Facepunch сообщает `_VERSION = "Lua 5.1"`; `jit` описывает LuaJIT 2.0.4 для x32 и 2.1.0-beta3 для x86-64/main с x64 launch option. GLua добавляет `continue`, `&&`, `||`, `!`, `!=`, `//`, `/* ... */`. База Lua 5.1 не задаёт всю грамматику и engine environment. [Globals](https://wiki.facepunch.com/gmod/Global_Variables), [jit](https://wiki.facepunch.com/gmod/jit), [Operators](https://wiki.facepunch.com/gmod/Specific_Operators). **Confidence: высокий для документации; build runtime не измерен.**

Текущие upstream LuaJIT extensions не доказывают доступность функции в embedded GMod build. [LuaJIT Extensions](https://luajit.org/extensions.html), [GMod jit](https://wiki.facepunch.com/gmod/jit). **Confidence: высокий.**

| Проверка | Реальная польза и ограничение | Confidence |
| --- | --- | --- |
| LuaLS с GLua settings/API definitions | Type annotations/completion/diagnostics; Facepunch показывает nonstandard symbols и special include handling. Не engine execution; definitions версионировать. [LuaLS](https://wiki.facepunch.com/gmod/LuaLanguageServer) | Высокий для возможностей; средний для покрытия |
| GLua-aware linter | Facepunch рекомендует GLuaLint; автор описывает parser/linter/formatter GMod Lua. Это community tool, не compiler engine. README неоднозначен о default syntax-errors option — задавать явно и проверять corpus. [Editors](https://wiki.facepunch.com/gmod/Lua_Editors), [автор glualint](https://github.com/FPtje/GLuaFixer) | Высокий для назначения; средний для версии |
| Стандартный luac 5.1 | Для намеренно стандартного subset. Отказ на GLua aliases не доказывает GLua error; внешнему Lua недоступны GMod APIs. [Grammar](https://www.lua.org/manual/5.1/manual.html#8), [Operators](https://wiki.facepunch.com/gmod/Specific_Operators), [States](https://wiki.facepunch.com/gmod/States) | Высокий |
| Engine `CompileString(source, identifier, false)` | Возвращает функцию либо error string, сам функцию не исполняет. Это syntax/compile check, не проверка globals/realm/load order. Возвращённую функцию в compile-only не вызывать. [CompileString](https://wiki.facepunch.com/gmod/Global.CompileString) | Высокий |
| Engine `CompileFile` | Компиляция пути относительно `garrysmod/lua/`; execution отдельно. Addon path mapping IDE требует проверки. [CompileFile](https://wiki.facepunch.com/gmod/Global.CompileFile) | Высокий для API; средний для mapping |
| Runtime smoke server + client | Проверяет реально выполненные сценарии и engine APIs обоих realms. Не доказывает всю корректность. [States](https://wiki.facepunch.com/gmod/States), [Include](https://wiki.facepunch.com/gmod/Understanding_AddCSLuaFile_and_include) | Средний, стратегия |

Для IDE раздельно маркировать static-check, engine-compile, server-smoke, client-smoke. Не превращать GLua в standard Lua regex-заменами: строки/комментарии/source locations должны сохраняться; принятие преобразованного текста не доказывает принятие оригинала engine. Вывод из [GLua syntax](https://wiki.facepunch.com/gmod/Specific_Operators), [compile semantics](https://wiki.facepunch.com/gmod/Global.CompileString). **Confidence: средний, проектное правило.**

## 5. Auto/hot refresh

Facepunch прямо пишет, что auto refresh работает не всегда: dynamic includes/AddCSLuaFile, SWEP/SENT bases, способы сохранения, Proton/macOS, Linux inotify limits. Base change не гарантирует refresh производных. `lua_refresh_file <path>` описан для ранее included файла; `-disableluarefresh` отключает механизм после рестарта. [Auto Refresh](https://wiki.facepunch.com/gmod/Auto_Refresh), [Launch Parameters](https://wiki.facepunch.com/gmod/Command_Line_Parameters). **Confidence: высокий для ограничений, средний для platform/editor cases нового build.**

Refresh целиком исполняет файл повторно. Старые callbacks не удаляются автоматически, если новая версия перестала их регистрировать; locals/data сбрасываются, globals/tables и loading order могут измениться. Автоматического clean unload и транзакции между realms нет. [Auto Refresh](https://wiki.facepunch.com/gmod/Auto_Refresh). **Confidence: высокий.**

MVP: best-effort refresh с revision/ack отдельно по server и каждому client; управляемый teardown. New/deleted files, include graph/base changes и mismatch переводятся к проверенному reconnect/changelevel/process restart. Не объявлять Save гарантией применения во всех realms. Основание — [refresh restrictions](https://wiki.facepunch.com/gmod/Auto_Refresh). **Confidence: средний, проектная рекомендация.**

## 6. Ошибки, logs и stack traces

Lua error обычно содержит file/line/message/trace. Цвета отличаются по realms, но цвет не является надёжным machine-readable marker: `-noconclr` отключает colors/ANSI dedicated console. [Error Explanation](https://wiki.facepunch.com/gmod/Lua_Error_Explanation), [Launch Parameters](https://wiki.facepunch.com/gmod/Command_Line_Parameters). **Confidence: высокий.**

`-condebug` пишет console output в **`garrysmod/console.txt`**; для client capture нужен доступ на его машину. Worker дополнительно может сохранять process output; полноту stdout/stderr/buffering выбранного launcher проверить. `log on`/UDP game logs — отдельный канал без обещания каждой Lua error. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod). **Confidence: высокий для documented console path; средний для полноты.**

`con_logfile` удалён в сентябре 2026. Тогда же добавлен `sv_log_storetime` и объявлено удаление Lua error log files свыше 100 MB. `lua_log_cl`/`lua_log_sv` есть в wiki dump без описания: file names/flags/rotation/completeness не подтверждены; не выдумывать их. [September Update](https://gmod.facepunch.com/news/september-2026-update), [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod). **Confidence: высокий для changes, не подтверждено для file details.**

### Проверенные hooks — минимальная поверхность

| Hook | Проверенные параметры/realm | Ограничение |
| --- | --- | --- |
| `OnLuaError(error, realm, stack, name, id)` | Документирован client/server/menu; string error, string realm, table stack, string addon name, string Workshop ID. В server realm — только server errors. [Hook](https://wiki.facepunch.com/gmod/GM:OnLuaError) | Realm argument описан как client/server; дополнительные значения не выдумывать. Name может быть nil. [Menu handler source](https://github.com/Facepunch/garrysmod/blob/master/garrysmod/lua/menu/errors.lua) не означает menu-only доступность. |
| `OnClientLuaError(error, ply, stack, name)` | Server hook, пометка 2025.05.16; string error, Player, table stack, string addon name. Message может содержать file/line; stack бывает пустым, включая syntax errors. [Hook](https://wiki.facepunch.com/gmod/GM:OnClientLuaError) | Есть spam suppression. Фраза wiki о пяти ошибках менее чем за секунду и пропущенных четырёх неоднозначна: наличие фильтра подтверждено, точный алгоритм — нет. Lossless delivery не обещать. |

**Confidence: высокий** для names/signatures/annotations, **средний** для completeness/throttling. Ошибки до загрузки bridge, recursive handler errors и crash до отправки требуют console fallback и spike. Нет события не означает нет ошибки.

### Встроенный reporting `lua_error_url`

Серверный ConVar задаёт URL, куда server и connected clients отправляют errors через POST. Form-like body содержит `error`, `stack`, `realm` (server/client), `addon` (0 неизвестен), CRC32 `hash`, gamemode, game version, OS, dedicated/listen indicator, protocol version 4. [Lua Error Logging](https://wiki.facepunch.com/gmod/Lua_Error_Logging). **Confidence: высокий.**

В описанном payload нет IDE run/revision/command ID, гарантированного player ID, event timestamp, sequence/retry/ack contract. Hash относится к содержимому, не отдельному occurrence. Строгая корреляция требует bridge/worker. Вывод из [payload](https://wiki.facepunch.com/gmod/Lua_Error_Logging). **Confidence: высокий для состава; средний для вывода.**

URL должен быть доступен каждой отправляющей стороне: localhost remote client не указывает на server worker. GLua HTTP private-network restrictions нельзя автоматически переносить на внутренний engine reporter без эксперимента. [Error Logging](https://wiki.facepunch.com/gmod/Lua_Error_Logging). **Confidence: средний; private URL/retry reporter не подтверждены.**

## 7. RCON и Lua console controls

RCON подтверждён как remote console через `rcon`, address/password и authentication controls. Это не документированный breakpoint/watch protocol; async error correlation с командой не задана. Для IDE — короткие management commands с отдельным bridge result/state confirmation. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [OnLuaError](https://wiki.facepunch.com/gmod/GM:OnLuaError). **Confidence: высокий для commands, средний для integration design.**

Dump показывает `sv_rcon_maxpacketsize` **1024** как maximum bytes command packet, `sv_rcon_maxpacketbans`, failure limits/time/whitelist. Это configurable snapshot limits, не universal wire ceiling и не проверенные current defaults. Source blobs/logs передавать через worker/files. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod). **Confidence: средний; actual limits/multipart responses — spike.**

`lua_run` используется в server console, `lua_run_cl` — в client console; официальные примеры: stack inspection и client VGUI. Exact admission matrix listen/dedicated/client, cheat flags и право игрового admin на remote eval здесь не доказаны запуском. [traceback examples](https://wiki.facepunch.com/gmod/debug.traceback), [DHTML examples](https://wiki.facepunch.com/gmod/DHTML:AddFunction), [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod). **Confidence: высокий для назначения, средний для прав.**

`sv_allowcslua` разрешает `lua_openscript_cl`/`lua_run_cl` и clientside addons. Не считать dump value постоянным default. Local eval controls отделены от normal server-delivered client Lua через AddCSLuaFile; предпосылку работы bridge при 0 проверить. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [AddCSLuaFile](https://wiki.facepunch.com/gmod/Global.AddCSLuaFile). **Confidence: высокий для назначения, средний для integration.**

`lua_run*`, `lua_openscript*`, `lua_error_url`, `log`, `rcon_address`/`rcon_password` blocked для Lua вызовов через `RunConsoleCommand`, `game.ConsoleCommand`, `Player:ConCommand`; обычная console — отдельный путь. Bridge не должен строиться на вызове этих commands из addon. [Blocked ConCommands](https://wiki.facepunch.com/gmod/Blocked_ConCommands). **Confidence: высокий.**

**Предлагаемые profiles, не engine defaults:** dev — отдельный test server, explicit short eval/refresh, известные clients и IDs; prod — `sv_allowcslua 0`, без arbitrary IDE eval, ограниченный management/telemetry. Значение 1 не делать условием обычного server-sent addon. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [Blocked](https://wiki.facepunch.com/gmod/Blocked_ConCommands), [AddCSLuaFile](https://wiki.facepunch.com/gmod/Global.AddCSLuaFile). **Confidence: средний, рекомендация.**

## 8. Instrumentation и debugger constraints

`debug.sethook` поддерживает call/return/line/count hooks, но может пропускать JIT-compiled code, применяется infinite-loop detection и помечен возможным к изменению/удалению. Universal breakpoints/step/locals и поддерживаемый Facepunch DAP adapter не подтверждены. [debug.sethook](https://wiki.facepunch.com/gmod/debug.sethook). **Confidence: высокий для constraints.**

Для MVP пригоднее probes/durations/ограниченные payload logs/error hooks. `ErrorNoHaltWithStack` печатает trace без выхода из текущего call stack. `xpcall` вокруг managed callback не ловит все engine hooks; есть особенности `Error`, `ErrorNoHalt`, `include`. Одна wrapper не перехватывает всю игру. [ErrorNoHaltWithStack](https://wiki.facepunch.com/gmod/Global.ErrorNoHaltWithStack), [xpcall](https://wiki.facepunch.com/gmod/Global.xpcall), [OnLuaError](https://wiki.facepunch.com/gmod/GM:OnLuaError). **Confidence: высокий для mechanisms, средний для instrumentation design.**

Native debugging — отдельный режим process/module/crash. GDB требует OS permissions и останавливает process при attach; all-stop останавливает все threads. Сетевой эффект паузы требует измерения. Binary sources GMod не публичны; matching symbols/PDB и native-to-GLua locals mapping не подтверждены. Own binary modules требуют соответствующих build/architecture/symbols. [GDB attach](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Attach.html), [All-stop](https://sourceware.org/gdb/current/onlinedocs/gdb.html/All_002dStop-Mode.html), [GMod README](https://github.com/Facepunch/garrysmod), [Binary Modules](https://wiki.facepunch.com/gmod/Creating_Binary_Modules:_CMake). **Confidence: высокий для фактов; средний для конкретной debugging session.**

Crash guide описывает Windows `.mdmp`, x86-64 beta `crashes/*.dmp`, Linux отсылает к Valve guide. Это artifacts, не гарантия Lua trace/symbols. Layout после 2026 binary changes проверить. [Crash Reporting](https://wiki.facepunch.com/gmod/Crash_Reporting), [September Update](https://gmod.facepunch.com/news/september-2026-update). **Confidence: высокий для guide, средний для current layout.**

## 9. Workshop/content distribution и connect test

`+host_workshop_collection <ID>` downloads/mounts addons на server при старте; collection должна быть public/unlisted, nested collections поддерживаются. Для **2026.09.22+** описан **`cfg/srcds_workshop_ids.txt`** как alternative/additional list. `host_workshop_autoupdate 0` отключает startup updates, но stale map может помешать join. [Workshop guide](https://wiki.facepunch.com/gmod/Workshop_for_Dedicated_Servers). **Confidence: высокий для документации; runtime version проверить.**

Server install не равен client delivery. `resource.AddWorkshop` принимает **item**, не collection ID, для client download и не устанавливает addon на server. Current workshop map/gamemode имеют automatic marking exceptions. Pure Lua addons передаются отдельным Lua mechanism, не требуют content download. [AddWorkshop](https://wiki.facepunch.com/gmod/resource.AddWorkshop), [Serving Content](https://wiki.facepunch.com/gmod/Serving_Content), [Workshop](https://wiki.facepunch.com/gmod/Workshop_for_Dedicated_Servers). **Confidence: высокий.**

FastDL: `sv_downloadurl` + `resource.AddFile`/`AddSingleFile`; отдельно ServerDL. FastDL не проверяет содержимое изменённых файлов и не гарантирует redownload после update; client settings влияют на downloads. On-the-fly HTTP/GMA не подходит для всего, включая maps. [Serving Content](https://wiki.facepunch.com/gmod/Serving_Content). **Confidence: высокий.**

Контент других игр скачивается отдельно и монтируется через **`garrysmod/cfg/mount.cfg`**, Linux paths case-sensitive. Anonymous для отдельных dedicated packages не означает доступность всех игр: EP1/EP2 и другой singleplayer content описаны с account ownership. Server mount не доказывает client assets. [Download Content](https://wiki.facepunch.com/gmod/Downloading_Game_Content_to_a_Dedicated_Server), [Mounting](https://wiki.facepunch.com/gmod/Mounting_Content_on_a_Dedicated_Server), [Serving](https://wiki.facepunch.com/gmod/Serving_Content). **Confidence: высокий.**

Будущий acceptance flow (**not run**, **confidence: средний**):

1. Worker фиксирует build/branch/revision/Workshop IDs/mounts; server загружает map. Process started не равно realm ready. [Server guide](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server), [Workshop](https://wiki.facepunch.com/gmod/Workshop_for_Dedicated_Servers).
2. Настоящий client выполняет `connect <host>:<hostport>`; RCON/бот не считаются rendering test. Проверяются download/mount/map mismatch. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [States](https://wiki.facepunch.com/gmod/States), [Workshop](https://wiki.facepunch.com/gmod/Workshop_for_Dedicated_Servers).
3. Client после `InitPostEntity()` отправляет hello/revision. LocalPlayer тогда valid; до hook `net` delivery client ненадёжна. [InitPostEntity](https://wiki.facepunch.com/gmod/GM:InitPostEntity), [net.Start](https://wiki.facepunch.com/gmod/net.Start).
4. Server assertion + client/UI scenario + controlled errors обоих realms, затем reconnect/changelevel; IDE различает realm/revision/stack absence. [States](https://wiki.facepunch.com/gmod/States), [server hook](https://wiki.facepunch.com/gmod/GM:OnLuaError), [client hook](https://wiki.facepunch.com/gmod/GM:OnClientLuaError).

## 10. Bridge addon и обратный канал через worker

Предложение: server addon с client частью без menu override. Browser общается с worker; worker управляет process/files. Server bridge получает server OnLuaError, forwarded OnClientLuaError/probes; client bridge шлёт hello/events по net. Server batches отправляются worker и далее IDE. Обратные задания идут IDE → worker → server bridge через short management command либо polling bounded queue; server направляет разрешённые client operations выбранному test client. [States](https://wiki.facepunch.com/gmod/States), [net](https://wiki.facepunch.com/gmod/net), [OnLuaError](https://wiki.facepunch.com/gmod/GM:OnLuaError), [OnClientLuaError](https://wiki.facepunch.com/gmod/GM:OnClientLuaError), [HTTP](https://wiki.facepunch.com/gmod/Global.HTTP). **Confidence: средний, проект; реализации нет.**

```text
IDE <-> worker <-> server bridge <-> bridge в подключённом GMod client
         |           |
         |           +-- server errors / forwarded client errors / probes
         +-- process logs, revision, lifecycle, event storage
```

GLua HTTP к private networks/127.0.0.1 по умолчанию запрещён; `-allowlocalhttp` разрешает это **только dedicated server**. Private worker предполагает проверенный server relay/flag; direct client localhost HTTP не universal transport. [HTTP](https://wiki.facepunch.com/gmod/Global.HTTP), [http.Post](https://wiki.facepunch.com/gmod/http.Post), [Launch Parameters](https://wiki.facepunch.com/gmod/Command_Line_Parameters). **Confidence: высокий для ограничения, средний для topology.**

Queued asynchronous HTTP не равно delivered. У http.Post даже status >=400 попадает в success callback: проверять status/application ack. net message limit 65 533 bytes, buffer примерно 256 KB, readiness до InitPostEntity ненадёжна. Нужны batches/bounded queue/sequence/ack/dropped-count. [HTTP](https://wiki.facepunch.com/gmod/Global.HTTP), [Post](https://wiki.facepunch.com/gmod/http.Post), [net.Start](https://wiki.facepunch.com/gmod/net.Start). **Confidence: высокий для limits, средний для reliability design.**

Собственный envelope: run/process/map generation/revision/realm/client session, sequence/event ID/kind/source, observed/ingested timestamps, operation ID при явной связи. Async error может не иметь operation ID; не приписывать последней команде. CRC32 builtin — fingerprint. Это proposed fields, не engine API. Основание: [realm separation](https://wiki.facepunch.com/gmod/States), [builtin payload](https://wiki.facepunch.com/gmod/Lua_Error_Logging). **Confidence: средний.**

До worker — best effort; после — проверяемая обработка принятых events. Hook/builtin/console дают дубли, bootstrap/filter/crash оставляют gaps; сохранять source labels и не схлопывать реальные repeats как duplicates. [Client hook](https://wiki.facepunch.com/gmod/GM:OnClientLuaError), [Reporting](https://wiki.facepunch.com/gmod/Lua_Error_Logging), [Crash](https://wiki.facepunch.com/gmod/Crash_Reporting). **Confidence: средний, вывод.**

## 11. Поддерживаемые наблюдения

Наличие mechanism не означает готовую IDE integration.

| Наблюдение | Канал/данные | Ограничение / confidence |
| --- | --- | --- |
| Server/client console | condebug/console.txt/process output, raw/path-line candidates | Client file на его машине; не debugger protocol. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod). **Высокий/средний** |
| Server Lua errors | Server OnLuaError, message/realm/stack/addon | Не client errors, bootstrap gaps. [Hook](https://wiki.facepunch.com/gmod/GM:OnLuaError). **Высокий** |
| Forwarded client errors | Server OnClientLuaError, player/message/stack | Empty stacks/spam suppression. [Hook](https://wiki.facepunch.com/gmod/GM:OnClientLuaError). **Высокий** |
| HTTP errors collector | lua_error_url, message/stack/realm/metadata/hash | Нет lossless/operation-ID contract. [Logging](https://wiki.facepunch.com/gmod/Lua_Error_Logging). **Высокий/средний** |
| Revision/probes | Own bridge/net/HTTP, hello/result/realm/revision | Свой protocol, size/readiness/queues. [net](https://wiki.facepunch.com/gmod/net.Start), [HTTP](https://wiki.facepunch.com/gmod/Global.HTTP). **Средний** |
| GLua syntax diagnostics | Engine compile-only, identifier/error | Не runtime correctness. [CompileString](https://wiki.facepunch.com/gmod/Global.CompileString). **Высокий** |
| Refresh result | Own marker по realm/revision | Не universal reload. [Refresh](https://wiki.facepunch.com/gmod/Auto_Refresh). **Средний** |
| Native crash artifact | Dump/log/exit + build/process | Symbols/GLua locals/current layout не гарантированы. [Crash](https://wiki.facepunch.com/gmod/Crash_Reporting). **Средний** |

## 12. Неподтверждённое

- Linux exact libraries, x64 ELF/launcher contract и binary modules dependency set. [Linux guide](https://wiki.facepunch.com/gmod/Linux_Dedicated_Server_Hosting), [Debian package](https://packages.debian.org/bookworm/steamcmd).
- Полный sockets/firewall/RCON transport/port/wire limit/multipart/reconnect contract. [Valve RCON page](https://developer.valvesoftware.com/wiki/Source_RCON_Protocol) был недоступен; [dump](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod) частичен.
- Exact lua_run admission matrix, cheat/gamemode overrides. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [Blocked](https://wiki.facepunch.com/gmod/Blocked_ConCommands).
- Bootstrap/throttling/error coverage, builtin retries/queue/private URL reachability, stack/payload ceilings. [Client hook](https://wiki.facepunch.com/gmod/GM:OnClientLuaError), [Reporting](https://wiki.facepunch.com/gmod/Lua_Error_Logging).
- lua_log_cl/sv file names/semantics, console rotation и coverage game logs. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [release changes](https://gmod.facepunch.com/news/september-2026-update).
- Refresh bind-mount/atomic-save/new-deleted-file/include graph/state/cleanup coverage всех clients. [Restrictions](https://wiki.facepunch.com/gmod/Auto_Refresh).
- Facepunch DAP adapter, universal breakpoints/locals, matching engine symbols/native-Lua mapping. [sethook](https://wiki.facepunch.com/gmod/debug.sethook), [source availability](https://github.com/Facepunch/garrysmod).
- Immutable Workshop pinning/transitive dependency resolution/clean-client reproducibility. Collection и autoupdate off не доказывают lockfile. [Workshop](https://wiki.facepunch.com/gmod/Workshop_for_Dedicated_Servers), [Content](https://wiki.facepunch.com/gmod/Serving_Content).

## 13. Шесть spikes — not run

| Spike | Проверка | Exit criteria |
| --- | --- | --- |
| **1. Linux launch / sockets** | Anonymous app 4020, public/второй branch, ELF/arch/libs/map/sockets. [Install](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server), [Linux](https://wiki.facepunch.com/gmod/Linux_Dedicated_Server_Hosting), [2026 changes](https://gmod.facepunch.com/news/september-2026-update). | Зафиксированы image digest/build/depot/exact executable/libs отдельно от SteamCMD; два servers на разных ports без конфликта; измеренный network profile; корректный output/shutdown/restart worker. |
| **2. Errors / worker path** | Syntax/runtime/non-halting/bootstrap/repeats/burst server/client; hooks/builtin/console; private flag/offline/non-2xx. [Hook](https://wiki.facepunch.com/gmod/GM:OnClientLuaError), [Reporting](https://wiki.facepunch.com/gmod/Lua_Error_Logging), [HTTP](https://wiki.facepunch.com/gmod/Global.HTTP). | Coverage matrix, известны losses/empty stacks; realm/client не смешаны; stable IDs/ack; replay не создаёт ложных occurrences; missing event не объявляется отсутствием error. |
| **3. Parser fidelity** | Standard/GLua aliases/continue/comments valid-invalid corpus; LuaLS/linter/engine compile. [Syntax](https://wiki.facepunch.com/gmod/Specific_Operators), [LuaLS](https://wiki.facepunch.com/gmod/LuaLanguageServer), [Compile](https://wiki.facepunch.com/gmod/Global.CompileString). | Все fixtures classified, original file/line/revision; compile-only ничего не исполняет; static limitations отделены от engine errors; server compile не равен client smoke. |
| **4. Refresh boundaries** | Autorun/static-dynamic include/new-deleted file/SENT-SWEP base/removed callback/atomic save/bind mount; refresh/reconnect/changelevel/restart. [Refresh](https://wiki.facepunch.com/gmod/Auto_Refresh). | Для change class определён проверенный reset; нет лишних managed callbacks; каждый realm reports revision; mismatch/timeout ведут к reset, не ложному success. |
| **5. Control / debugger feasibility** | Short RCON commands/response assembly/timeouts/limits; lua_run profiles; отдельно dev JIT/sethook/infinite-loop detection и native own-module attach. [ConVars](https://wiki.facepunch.com/gmod/ConVars_In_Garrysmod), [Blocked](https://wiki.facepunch.com/gmod/Blocked_ConCommands), [sethook](https://wiki.facepunch.com/gmod/debug.sethook), [GDB](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Attach.html). | Известны limits/framing/timeouts; prod без arbitrary eval, unauthorized client не вызывает management. Breakpoints остаются experimental до coverage/overhead/JIT policy/engine-hook restoration; instrumentation работает при провале debugger. |
| **6. Clean client / content join** | Реальный client без ready cache; bridge+Workshop model/map+mounts; item/collection/updates/build parity/sv_allowcslua 0/reconnect/changelevel. [Workshop](https://wiki.facepunch.com/gmod/Workshop_for_Dedicated_Servers), [AddWorkshop](https://wiki.facepunch.com/gmod/resource.AddWorkshop), [Content](https://wiki.facepunch.com/gmod/Serving_Content), [Ready](https://wiki.facepunch.com/gmod/GM:InitPostEntity). | Client достиг InitPostEntity; hello/revision/client session корректны; assets доступны; server/client smoke/errors видны через worker; negative dependency/map mismatch распознаны; результат не зависит от prefilled cache. |

**Условие MVP:** один проверенный Linux image/build + отдельный GMod client + bridge/worker + console/error ingestion + GLua compile checks + управляемый reset. Новые builds/transports/content/reload paths требуют spike evidence; full debugger и universal hot reload не входят в подтверждённый набор.
