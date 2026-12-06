# GLua dev bridge v1

**Status: NOT runtime-tested.** Реализация и static/protocol checks, 2026-12-06 UTC. GMod, Steam и SRCDS здесь не запускались; игровые установки и пользовательские файлы не менялись. Это первый диагностический addon для отдельного локального dev/staging стенда. Capture, gameplay input, HTTP collector и worker ingestion в этом срезе отсутствуют.

## Installation и explicit opt-in

1. Позже, при подготовке выделенного server profile, смонтировать [`bridge/vibemod_dev`](../../bridge/vibemod_dev/) как `garrysmod/addons/vibemod_dev` (read-only source mount допустим). Addon содержит `lua/autorun/vibemod_dev.lua`; server вызывает `AddCSLuaFile` для autorun/shared/client и `include` для shared/server. Server-only код и config не отправляются клиенту. Отдельная client installation addon не нужна: проверить обычную server delivery.
2. В **отдельном server DATA volume** создать `garrysmod/data/vibemod/dev/config.json` из [`config.example.json`](../../examples/bridge-smoke/config.example.json). Данный commit ничего не копирует в установленную игру. Config максимум 8192 bytes, JSON object; `environment` строго `dev` либо `staging`. Другие environments не включаются.
3. Заполнить нужные context IDs и **строковые** SteamID64 разрешённых dev clients в `authorized_dev_steamids` (до 16). IDs — непустые строки до 128 bytes из ASCII letters/digits/underscore/dot/hyphen. `instance_generation` задаёт worker для каждого нового process/map generation; addon его не угадывает. `source_revision` — заявленная worker ревизия source snapshot, не доказательство исполнения каждого файла. Не класть секреты в эти metadata.
4. Оставить `enabled: false` и явно выполнить в **server console** `vibemod_dev_enabled 1`, либо явно установить `enabled: true` в локальном config. В обоих случаях обязателен dev/staging config. ConVar default `0`, без archive/replication; без opt-in нет error hooks, timers, диагностических net sends или spool writes. Зарегистрированы только inert commands/receiver и callback включения; config читается server-side.
5. `vibemod_dev_reload` перечитывает config (только server console). Включённый через `enabled: true` config выключается изменением на false + ConVar `0` + reload. Выключение прекращает сбор, пытается flush очереди и посылает disable ранее разрешённым clients. Удалённые из allowlist/offline clients сами останавливаются при истечении 35-second lease. При невалидном config диагностика выключена; status показывает `active: false`.

Для отдельного staging использовать другой DATA/config volume. Продакшен не является поддержанным профилем этого addon. SteamID64 allowlist даёт доступ лишь к диагностическому net протоколу; не выдаёт shell, RCON, arbitrary Lua eval или изменение collector config. Любой валидный Player, включая admin, отклоняется server commands; разрешён только console actor (`NULL`). В listen server нужен именно server console route: его admission ещё проверить.

## Manual dual-realm smoke — NOT RUN

На подготовленном стенде настоящий client владельца подключается к dedicated server. Server раз в 10 s посылает разрешённым clients только `{version, op="enable", session}`. Ни config, ни run/task IDs, ни путь spool, ни секреты не передаются. Client ждёт `InitPostEntity` (при refresh — valid LocalPlayer), шлёт `hello` со своей code revision и client instance, затем heartbeat каждые 10 s. Client heartbeat не доказывает отрисовку HUD.

| Где | Явная команда | Ожидаемое наблюдение |
| --- | --- | --- |
| Server console | `vibemod_dev_status` | active/session/revision/seq/queued/dropped/delivery JSON в console |
| Server console | `vibemod_dev_heartbeat` | server heartbeat и очередной enable beacon |
| Server console | `vibemod_dev_client_heartbeat <SteamID64>` | request event и client-reported heartbeat с operation ID только выбранного connected allowlisted target |
| Client console разрешённого target | `vibemod_dev_heartbeat_cl` | client-reported heartbeat; без enable/lease нет действия |
| Server console | `vibemod_dev_test_error` | настоящий `error()` с `VIBEMOD_DEV_SERVER_MARKER` и revision; marker intent отдельно от error hook |
| Server console | `vibemod_dev_client_test_error <SteamID64>` | только этому target fixed `test_error`; настоящий client `error()` с `VIBEMOD_DEV_CLIENT_MARKER`, revision и operation ID |
| Client console разрешённого target | `vibemod_dev_test_error_cl` | локальный fixed marker error; ограничение не чаще 1/5 s, без произвольного кода |
| Server console | `vibemod_dev_flush` | одна batch публикация, до 16 events; периодический flush — каждые 2 s |

Проверить console и готовые batches после пары flush ticks: `revision`/server `heartbeat` от `server.bridge`, `hello`/client `heartbeat` от `client_reported.net`, marker errors от `server.OnLuaError` и `server.OnClientLuaError`. Forwarded errors могут иметь пустой stack, быть подавлены engine или отсутствовать; marker intent не заменяет error receipt. Server forwarded hook наблюдает errors всех connected clients на opt-in test server, а не только allowlisted net actors. Actor для него берётся из hook Player; для net — исключительно из `net.Receive` Player, никогда из payload.

Отрицательные smoke (ещё NOT RUN): обычный client/admin не меняет config и не выполняет server marker/target command; target вне allowlist не получает операции; ConVar без dev/staging config не включает сбор; отключение/повторное включение корректно завершает client lease; после refresh число managed hooks/timers не растёт. Не вызывать чужие команды для проверки arbitrary execution.

## Local Docker transport и envelope

Server пишет только в `garrysmod/data/vibemod/dev/spool/` собственного DATA volume. Worker должен получить scoped read access к этому каталогу (для удаления после durable ingestion — отдельно write access). Никакого HTTP, `-allowlocalhttp`, внешнего сервиса или client localhost предположения. Клиентские события идут маленьким GMod net message → server spool.

Публикация: serialize JSON batch → `pending.txt` → проверка размера → `file.Rename` в `batch-<bridge_session>-<batch_seq padded to 8>.json`. Только готовые `batch-*.json` считаются candidates; `pending.txt` worker игнорирует. Rename здесь снижает риск чтения незавершённой записи, **fsync/atomicity при crash конкретного game filesystem/volume не доказаны**. Worker обязан валидировать весь JSON/schema/limits и IDs, принять durable, дедуплицировать по event `id` и лишь затем удалять файл. Автоматического worker здесь нет. Прочитанный файл не является ACK; неизменённые ready batches addon не удаляет и не повторяет через другой транспорт.

Batch v1:

```json
{
  "schema_version": 1,
  "bridge_session": "1796590000-12345-1",
  "delivery": "best_effort",
  "batch_seq": 1,
  "dropped": {},
  "events": [
    {
      "schema_version": 1,
      "id": "1796590000-12345-1:1",
      "bridge_session": "1796590000-12345-1",
      "seq": 1,
      "source": "server.bridge",
      "realm": "server",
      "kind": "revision",
      "observed_at": 1796590000,
      "received_at": 1796590000,
      "bridge_revision": "bridge-smoke-v1",
      "project_id": "bridge-smoke",
      "target_id": "local-srcds",
      "task_id": "bridge-smoke-task",
      "run_id": "manual-smoke-001",
      "instance_generation": "process-1-map-1",
      "source_revision": "deployed-source-sha",
      "payload": { "revision": "bridge-smoke-v1" }
    }
  ]
}
```

Optional config context fields absent when unspecified. `actor`, если доступен, содержит только server-derived `steam_id64`/`user_id`. Batch `dropped` — накопительные counters текущей bridge activation; пустая Lua table может сериализоваться в empty object/array в зависимости от engine JSON encoder, consumer допускает оба только для пустых collections. IDs из времён/monotonic clock + reload epoch — локальные best-effort session IDs, не UUID и не durable fencing token. Worker должен namespace records своим target/instance identity и задавать новую `instance_generation`.

`seq` относится к **одному server bridge ingestion stream**, включает все источники; увеличивается до enqueue, gaps возможны. `id = bridge_session:seq` отличает occurrences, включая одинаковые errors. `batch_seq` растёт только после успешной публикации. В client payload отдельно сохраняются `session`, `client_instance`, `seq` (монотонная на жизнь client instance), `revision`, `observed_at`, `dropped`, optional `operation_id`. Client fields всегда `client_reported`; top-level context/actor/source назначает server. Client sequence gap не доказывает, какой пакет потерян. Новый client instance требует `hello`; старый session и replay/out-of-order seq отклоняются. Top-level timestamps — серверное время при ingestion; клиентское observed time только внутри payload, без общего clock-order обещания. Worker timestamp добавляет сам.

Sources не схлопываются:

- `server.bridge`: revision, heartbeat, explicit marker intent и client request.
- `server.OnLuaError`: server Lua errors; `reported_realm`, bounded message/stack, addon name/Workshop ID при наличии.
- `server.OnClientLuaError`: engine-forwarded client errors, server-derived actor, может быть пустой stack; addon ID API здесь не даёт.
- `client_reported.net`: hello, heartbeat, marker intent с отдельной client instance/seq. Это не trusted error/assertion proof.

Ошибки не получают автоматически ID последней команды. Fixed client marker содержит operation ID в error text; это лишь явный candidate для сопоставления, hook envelope не притворяется гарантированным step attribution. Builtin `lua_error_url`/console могут дать дополнительные copies той же ошибки; разные source observations сохраняются, content hash не является occurrence ID.

## Bounds и losses

- Net: JSON string до 2048 bytes (+ terminator); сервер проверяет wire bits **до** ReadString/JSON decode, allowlisted kind/точный набор полей/типы/token lengths, actor, session/sequence. Не использует `net.ReadTable`, decompression, client-selected paths или identity. Per-player token bucket — burst 6, refill 1/s, применяется до parsing. Client sender — burst 4/refill 1/s, local drops передаются следующим событием.
- Server ingress всех events — burst 40/refill 20/s. RAM queue — максимум 128 events, drop-newest. Errors: message до 2048 bytes, stack максимум 8 frames; frame file/function до 256/128 bytes, addon name до 128. Truncation указана в payload. Размер JSON после escaping проверяется отдельно.
- Flush: до 16 events каждые 2 s, JSON ≤ 65536 bytes. Не влезшая/не сериализованная batch теряется с `serialization` count. Ready spool максимум 32 files (≤ 2 MiB создаваемых этим addon) + один staging файл ≤64 KiB. При заполнении новые queued events отбрасываются, старые unread batches сохраняются. Все activations используют один fixed root, поэтому reload не обходит limit. Неизвестные/чужие files addon не чистит; DATA volume должен принадлежать одному server writer.
- `vibemod_dev_status`, server heartbeat и batch header показывают cumulative `dropped`: `event_rate`, `queue_full`, `spool_full`, `serialization`, `write_failed`, `unauthorized`, `client_rate`, `net_size`, `net_schema`, `stale_session`, `missing_hello`, `client_sequence` по мере возникновения. Server статус не доступен игровым clients. Когда spool заполнен, console status остаётся доступен; новый persisted counter появится только после освобождения места и следующего события. Известные drops считаются, engine-filtered/never-received errors посчитать невозможно.
- **До worker доставка best-effort, не lossless.** Нет disk retry/ACK/resume protocol, durable counter или гарантии surviving crash. Shutdown/refresh делает bounded flush; ошибки записи/очередь до первого event/краш могут оставить пробелы, последний counter также может потеряться. Counters и sequences сбрасываются при новой server activation. Отсутствие события не означает отсутствие ошибки.

## Reload и validation evidence

Autorun и обе realm implementations вызывают свой прежний `stop`, удаляют именованные hooks/timers/commands/cvar callback, заменяют единственный receiver тем же net name. Client при reload ждёт новый server beacon и посылает hello новой client instance. Никаких anonymous `timer.Simple` или накопленных listeners. При изменении include graph/shared protocol marker заново загрузить autorun в каждом realm либо reconnect/restart по profile; standalone refresh shared файла не доказывает пересоздание realm closures. Addon управляет только собственными callbacks, не откатывает весь gamemode/world/data. Универсальной hot reload или полной перезагрузки игры не обещает.

Проверено на unchanged source (Lua 5.1.5):

```sh
lua5.1 examples/bridge-smoke/protocol_checks.lua
luac5.1 -p bridge/vibemod_dev/lua/autorun/vibemod_dev.lua bridge/vibemod_dev/lua/vibemod_dev/sh_protocol.lua bridge/vibemod_dev/lua/vibemod_dev/sv_bridge.lua bridge/vibemod_dev/lua/vibemod_dev/cl_bridge.lua examples/bridge-smoke/protocol_checks.lua
git diff --check
```

170 pure protocol/buffer checks: malformed/oversized-field/provenance injection, allowlisted kind, stale session, first hello, sequence/replay/gaps/refresh, rate refill/clock reversal, queue overflow с сохранением unread entries. **Никаких mocked hooks, fake client assertions или выдачи pure tests за engine execution.** Standard Lua syntax не подтверждает доступность/поведение GMod APIs.

Ещё не проверено: AddCSLuaFile/include/boot order на actual build; InitPostEntity/net timing/reconnect; authorized target identity на dedicated/listen; реальные server/client hooks, отсутствие/формат/truncation stack и spam suppression; console marker error propagation; multi-client isolation; direct file/autorun refresh/bind mount; file.Write/size/rename failure semantics, worker volume visibility, partial/crash recovery, offline/full spool и tick impact; engine JSON empty collections; actual source marker delivery. Capture/rendering и интеграция worker/control не реализованы, E2E не пройден.

## Первичные API references

Проверены/использованы 2026-12-06 UTC; wiki подтверждает API, не данный runtime build:

- [AddCSLuaFile](https://wiki.facepunch.com/gmod/Global.AddCSLuaFile), [include/realm guide](https://wiki.facepunch.com/gmod/Understanding_AddCSLuaFile_and_include), [InitPostEntity](https://wiki.facepunch.com/gmod/GM:InitPostEntity).
- [OnLuaError](https://wiki.facepunch.com/gmod/GM:OnLuaError), [OnClientLuaError + stack example/spam limitation](https://wiki.facepunch.com/gmod/GM:OnClientLuaError).
- [net.Receive](https://wiki.facepunch.com/gmod/net.Receive), [Facepunch net source: single receiver, len minus message header](https://github.com/Facepunch/garrysmod/blob/master/garrysmod/lua/includes/extensions/net.lua), [net.Start](https://wiki.facepunch.com/gmod/net.Start), [net.WriteString](https://wiki.facepunch.com/gmod/net.WriteString), [net.ReadString](https://wiki.facepunch.com/gmod/net.ReadString), [AddNetworkString](https://wiki.facepunch.com/gmod/util.AddNetworkString).
- [file.Write](https://wiki.facepunch.com/gmod/file.Write) (DATA, lowercase, extensions), [file.Rename](https://wiki.facepunch.com/gmod/file.Rename), [file.Size](https://wiki.facepunch.com/gmod/file.Size), [file.Find](https://wiki.facepunch.com/gmod/file.Find), [file.Read](https://wiki.facepunch.com/gmod/file.Read), [file.CreateDir](https://wiki.facepunch.com/gmod/file.CreateDir).
- [concommand.Add](https://wiki.facepunch.com/gmod/concommand.Add) (Player/NULL и необходимость прав в callback), [CreateConVar](https://wiki.facepunch.com/gmod/Global.CreateConVar), [cvars callback](https://wiki.facepunch.com/gmod/cvars.AddChangeCallback), [timer.Create](https://wiki.facepunch.com/gmod/timer.Create), [hook.Add](https://wiki.facepunch.com/gmod/hook.Add), [Auto Refresh](https://wiki.facepunch.com/gmod/Auto_Refresh).
