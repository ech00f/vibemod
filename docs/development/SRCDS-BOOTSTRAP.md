# SRCDS M0: explicit bootstrap and server-only probe

Этот маршрут — изолированный feasibility spike для native Linux dedicated **app 4020**. Это не runtime manager, не control/worker integration и не подтверждение client/rendering/capture. Утилита не включает произвольную remote console, HTTP collector, Docker socket в игре, Workshop или вход в пользовательский Steam account. Client app 4000 не устанавливается и не запускается.

Исходная ревизия worktree: `bf70c3ecbc06f3c03d877a01ac6d8f42d80a236c`. Требования: [REQUIREMENTS](../REQUIREMENTS.md), S-01/S-02/S-03/S-11 в [RISKS-AND-SPIKES](../RISKS-AND-SPIKES.md), существующий [GLua bridge](GLUA-BRIDGE.md). Технический server smoke не закрывает S-01 целиком и не закрывает S-02.

## Recipe и границы

[Dockerfile](../../infra/runtime/srcds/Dockerfile) содержит Debian libraries, Python и UID/GID `10000:10000`; game binaries и SteamCMD в image не встраиваются. Base digest закреплён, apt package versions записываются результатом build, но apt repository snapshot не фиксирован. Image build — отдельный явно запущенный канал Docker registry/Debian package downloads. В [m0.py](../../infra/runtime/srcds/m0.py) фиксированы VibeMod-owned names/labels; существующий одноимённый object без owner label отклоняется, включая image перед build. DATA требует также совпадающий `io.vibemod.profile`; существующая runtime network с egress отклоняется. Docker absence распознаётся по точному сообщению конкретного kind/name, daemon/permission/DNS ошибки не считаются отсутствием object. Игровые установки host, Steam login/session и manifests не используются.

- Image `vibemod-srcds:m0`, label `io.vibemod.owner=srcds-m0`.
- Единственный install/cache/home volume `vibemod-srcds-m0-install`, reused во всех запусках. Его writable ownership и пустые mountpoints инициализируются из image штатным Docker volume copy-up, без root entrypoint.
- DATA volumes `vibemod-srcds-m0-data-dev` и `vibemod-srcds-m0-data-staging`. Создаются по требованию; bridge opt-in пишется только сюда. Staging использует ту же game installation последовательно, не является immutable release artifact.
- Bootstrap container `vibemod-srcds-m0-bootstrap`: anonymous official SteamCMD, explicit public branch и Linux platform, 2 CPUs / 1 GiB RAM, swap запрещён, 256 pids, deadline 1800 s.
- Server container `vibemod-srcds-m0-server`: 2 CPUs / 1536 MiB RAM, swap запрещён, 256 pids, read-only root, bounded 128 MiB `/tmp`, local Docker logs 2 × 5 MB, `cap-drop ALL`, `no-new-privileges`, `--init`.
- Runtime network `vibemod-srcds-m0-local --internal`: без default egress. UDP/TCP публикуются только `127.0.0.1:27025 → 27015`; не используются privileged, host network или host PID. Сама engine может иметь дополнительные sockets внутри namespace; полный firewall matrix не утверждается.
- Существующий source addon `bridge/vibemod_dev` смонтирован read-only. Source revision и process generation записываются в config/launch JSON, но не являются доказательством выполнения каждого file. Перед приёмкой source mount должен быть неизменённым и отдельно reviewed.

Команда `start` проверяет настоящий app4020 manifest, native ELF кандидаты, их architecture/hash/`ldd`, наличие BSP и фиксирует фактический argv. `ldd` использует тот же `LD_LIBRARY_PATH`, что и exec: `game/bin/linux64:game/bin:game/garrysmod/bin`. Это важно для поставляемого `bin/libtcmalloc_minimal.so.4`. `srcds_run` не предполагается. Неизвестный native layout требует явного изменения adapter после inspect. Запущенный process не считается realm ready.

## Явный network bootstrap

Требуются local Linux **AMD64** Docker Engine, Python3 со stdlib `pty`/`tty` и build/install network. Только explicit bridge smoke выделяет container TTY; фиксированный host helper использует короткоживущий локальный PTY для Docker attach. Запускать из repository root:

```sh
python3 -B infra/runtime/srcds/test_guards.py
python3 -B infra/runtime/srcds/m0.py build
python3 -B infra/runtime/srcds/m0.py install --allow-steam-network
python3 -B infra/runtime/srcds/m0.py inspect
python3 -B infra/runtime/srcds/m0.py start --profile dev --bridge-smoke
# Wait for the generation-matched map heartbeat in the ready spool, then:
python3 -B infra/runtime/srcds/m0.py smoke
python3 -B infra/runtime/srcds/m0.py logs
python3 -B infra/runtime/srcds/m0.py stop
```

Без `--allow-steam-network` install прекращается до Docker/network side effects. Install скачивает официальный `https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz`, затем выполняет только `login anonymous` и `app_update 4020 -beta public validate`. Никаких passwords/GSLT. SteamCMD state остаётся только в owned volume. Повторная попытка использует его же, не создаёт game copy на каждого тестировщика. `inspect` и `start` не вызывают SteamCMD/update.

Утилита измеряет **действительный DockerRootDir filesystem**: default starting budget ≥20 GiB, reserve 8 GiB; polling каждые 3 s останавливает bootstrap при reserve/deadline. Это disk guard, не volume quota; параллельные writes на filesystem и несколько секунд между проверками остаются риском. Minimum reserve нельзя уменьшить ниже 4 GiB. Проверить ресурсы перед большим download; `/home` для game payload не использовать. `docker system df` и pruning не нужны.

`--bridge-smoke` — отдельный explicit opt-in в dedicated dev/staging DATA и локальный stdin server process. Allowlist пустой: client диагностика никому не включается. **Сначала дождаться нового `server.bridge` heartbeat с `payload.map=gm_construct` в готовой batch нужной generation**, затем выполнить `python3 -B infra/runtime/srcds/m0.py smoke`. Эта операция принимает только фиксированный набор `vibemod_dev_status`, `vibemod_dev_heartbeat`, `vibemod_dev_test_error`, `vibemod_dev_flush`; аргументов для произвольной console строки нет. `docker attach --sig-proxy=false` отключается через bounded timeout, SRCDS при этом не останавливается. Сам факт отправки не является receipt. Проверять ready `batch-*.json`: marker intent не заменяет отдельный event от `server.OnLuaError`. Ready spool read-only observation не является ACK или durable ingestion. При существующем config без explicit bridge opt-in helper отказывается запускать сервер. Server run без клиента не проверяет AddCSLuaFile delivery, client hooks или визуальный результат.

Read-only observation после `start` (тот же command повторить после `smoke`; не ACK и не delete):

```sh
docker exec vibemod-srcds-m0-server python3 -c '
import json
from pathlib import Path
root = Path("/srv/vibemod/install/game/garrysmod/data/vibemod/dev")
generation = json.loads((root / "config.json").read_text())["instance_generation"]
files = sorted((root / "spool").glob("batch-*.json"))
assert len(files) <= 32 and all(p.stat().st_size <= 65536 for p in files)
events = [e for p in files for e in json.loads(p.read_text())["events"] if e.get("instance_generation") == generation]
print(json.dumps({"generation": generation, "events": events}, indent=2))
'
```

Для staging после `stop`:

```sh
python3 -B infra/runtime/srcds/m0.py start --profile staging --bridge-smoke
python3 -B infra/runtime/srcds/m0.py stop
```

Helper не выдаёт readiness verdict и не имеет automatic idle policy. После измерений `stop` обязателен. При повторном `start` удаляется только stopped container с проверенным fixed name/label; install и DATA сохраняются. Нет delete/reset volumes или global Docker cleanup. В этой M0 утилите нет leases, fencing, queue, service endpoint, SDK tools или concurrent-writer guarantee.

## Strict-local import

Если Steam network недоступна, владелец отдельно подготавливает **чистый export Linux app4020 game files**, рядом с `steamapps/appmanifest_4020.acf`; это не Steam root, не paid app4000 и не live installation. В source нет `.steam`, credentials или login/session. VibeMod mount-ит только этот явный export read-only; allowlisted game directories/files копируются один раз в пустой owned volume, `garrysmod/{data,cfg,addons,cache,logs,download,downloads,downloadlists}` не импортируются. Symlinks/devices отклоняются. Manifest должен содержать appid4020; сам manifest не доказывает полноту install, после copy всё равно требуется inspect/map/server smoke.

```sh
python3 -B infra/runtime/srcds/m0.py import \
  --from-directory /absolute/path/to/prepared-4020-export \
  --confirm-prepared-4020-export
```

Import container использует `--network none`; merge/overwrite existing installation запрещён. В текущем spike import настоящего game export не выполнен. Не копировать host Steam libraries или session в обход anonymous install failure. Installer/archive/import source — доверенный explicit provisioning input; этот M0 не sandbox для враждебного game tree.

## Evidence

Измерения **2026-12-06 UTC**, host Arch Linux / AMD Ryzen 5 5500 / 12 logical CPUs / 16622628864 bytes RAM, Docker Engine 29.9.0. Это server-only evidence. Bridge source неизменён относительно `bf70c3ecbc06f3c03d877a01ac6d8f42d80a236c`; именно эту revision передавали generations. Recipe в момент запуска дополнительно зафиксирован hashes в ignored `.vibemod/srcds-m0/final-recipe-identity.json`; последующий commit добавляет эти helpers и отчёт, не переписывает bridge.

### Bootstrap и identity — passed

Использован прежний единственный `vibemod-srcds-m0-install`, созданный `2026-12-07T01:13:16+03:00`, owner label `srcds-m0`, mountpoint `/mnt/storage/docker-data/volumes/vibemod-srcds-m0-install/_data`. DockerRootDir действительно `/mnt/storage/docker-data`. Перед resume свободно `35386490880` bytes на этом filesystem и `5929082880` bytes на `/home`; MemAvailable `4353138688` bytes. Ни game files, ни Steam state не копировались в `/home`.

Предыдущий stopped installer достиг `6571011668 / 6886933903` bytes (95.41%), затем показал `No Connection`; exit 143. Его logs/state сохранены до замены только stopped owned container. Resume выполнил тот же anonymous Linux public command в том же volume с deadline **600 s**, reserve **8 GiB**, caps **1 GiB / 2 CPUs / no swap**. `22:31:00.758Z → 22:32:21.714Z`, exit 0: **Success! App '4020' fully installed**. Это ~81 s warm resume/validate после частичного download, не cold install benchmark. Ранние 404 self-update fallback, `Missing configuration`/SteamCMD exit 8 и предыдущие bounded interruptions не скрыты: исходные logs сохранены в ignored evidence.

| Identity | Фактически проверено |
| --- | --- |
| App / branch / build | `4020 / public / 27128718`, manifest `StateFlags=4` |
| Manifest SHA-256 | `81beddb91eaa4240b08699b5eda751fc8014955d45ee3d04f3653eb45c0bed3c` |
| Native executable | `game/srcds_linux`, ELF little-endian **x86 (32-bit)**; public Linux здесь не x64 |
| Executable SHA-256 | `d7d2848378044d793b3786e508ba6d87fca352e31d9ed4de1a854ec89b7d04ba` |
| Runtime image / digest | `vibemod-srcds:m0`, `sha256:0b287a4398e41db83ab310654a0cc6257b87584cbd745155078ebda5084084c2` |
| Image size / platform | `281401693` bytes, `linux/amd64`; game payload в image отсутствует |
| Steam metadata | `PatchVersion=2026.04.29`, `ProductName=garrysmod`, `appID=4000` внутри game `steam.inf`; provisioning app остаётся **4020**, client не устанавливался |
| Dependencies | `ldd` с launch environment — exit 0, без `not found`; 172 package versions записаны в `.vibemod/srcds-m0/resume-image-packages.tsv` |

Фактический native argv; CWD `/srv/vibemod/install/game`:

```text
/srv/vibemod/install/game/srcds_linux -game garrysmod -console -norestart -noconclr -nohltv -port 27015 +maxplayers 2 +gamemode sandbox +exec vibemod_m0.cfg +map gm_construct
```

### Исправления, подтверждённые реальными попытками

- `COPY --chmod=0444` оставлял нетраверсируемый parent: explicit directory `0555` и build-time `USER 10000` help-check проверены actual build.
- Plain `ldd` ложно сообщал `libtcmalloc_minimal.so.4 => not found`; library есть в `game/bin`. Inspector теперь использует launch `LD_LIBRARY_PATH`; regression red→green и реальный read-only inspect прошли.
- Docker 29 network absence — `network <name> not found`, а не `no such …`. Exact kind/name recognition позволяет создать только отсутствующую сеть и не скрывает daemon/permission/DNS errors; regression red→green и actual create/start прошли.
- Startup `+vibemod_dev_*` не дали marker intent/error, хотя actual map heartbeat уже шёл. Поздний pipe stdin тоже не дал receipt; Docker отказал pipe stdin для TTY container. Рабочий маршрут: container TTY + локальный raw PTY у bounded fixed-command `smoke`, только после heartbeat. Docker attach игнорировал SIGTERM; cleanup теперь kill/reap только CLI с `--sig-proxy=false`. Все failed attempts сохранены отдельно, их не считали pass.
- Public build отверг `sv_hibernate_when_empty`; ConVar удалена из собственного config. Сохранились нефатальные builtin `cl_cmdrate`/`cl_updaterate` warnings и отсутствие optional 32-bit readline (`libtinfo.so.5`/`libncurses.so.5`). Фиксированные console commands выполняются без readline. Steamclient сначала не найден по bare name, затем успешно загружен из owned `.steam/sdk32` link; это не доказательство внешнего Steam login.

### Три последовательных server runs — passed

Новый ready spool фильтровался **по текущей `instance_generation`**, а не по наличию старого batch. В каждом run подтверждены `gm_construct`, `bridge-smoke-v1` revision, `server.bridge` heartbeat, marker intent и **одна отдельная `server.OnLuaError` / `kind=lua_error`**. Реальная error message: `addons/vibemod_dev/lua/vibemod_dev/sv_bridge.lua:237: VIBEMOD_DEV_SERVER_MARKER revision=bridge-smoke-v1`, `reported_realm=server`, непустой stack из 3 frames, без truncation. Console отдельно показывает тот же error. Это не mock и не подмена hook receipt marker intent.

| Run / profile | Generation | Docker started → stopped (UTC) | Map/revision/heartbeat/error | Stop / OOM |
| --- | --- | --- | --- | --- |
| 1 / dev | `dev-1796597199796812709` | `22:46:40.463 → 22:47:27.117` | passed | 143 / false |
| 2 / staging | `staging-1796597247890100406` | `22:47:28.392 → 22:48:11.619` | passed | 143 / false |
| 3 / staging | `staging-1796597292445634471` | `22:48:12.972 → 22:48:56.292` | passed | 143 / false |

Exit 143 — последствие явного `docker stop`/SIGTERM после проверки, не startup crash. Во всех трёх containers один image digest выше, UID/GID `10000:10000`, 2 CPUs / 1536 MiB / no swap / 256 pids / read-only root / cap-drop ALL / no-new-privileges. Mounts подтверждены inspect: **тот же** install volume, только соответствующий DATA и read-only source addon. Runtime network `Internal=true`, внутри нет default route; actual TCP/UDP host bindings только `127.0.0.1:27025`. Наблюдались попытки Steam anonymous server initialization без внешнего route; сетевой endpoint inventory и client connect не проверены.

### Resource sample — measured, server-only

CPU — delta cgroup `usage_usec` / monotonic duration, **100% = одно logical CPU** (cap 200%); sample включает периодические bridge timers. RSS — `docker top … rss` только `srcds_linux`. Cgroup значения включают cache/accounting и observer process и не равны RSS; это не доказательство минимальной RAM для клиента, multiplayer или host целиком.

| Run | Idle sample, s | CPU, % one core | Server RSS, KiB (MiB) | cgroup current / peak, bytes | First heartbeat / full marker observation, s |
| --- | ---: | ---: | ---: | ---: | ---: |
| dev | 30.112 | 1.8220 | 182440 (178.16) | 348897280 / 351670272 | ~3.5 / 16.35 |
| staging 1 | 30.118 | 1.8498 | 178292 (174.11) | 175239168 / 181723136 | ~1.6 / 12.89 |
| staging 2 | 30.222 | 1.8453 | 186052 (181.69) | 271392768 / 301801472 | ~2.0 / 12.90 |

Cgroup pids 19 во время observation; `oom`, `oom_kill`, `max`, CPU throttling — 0 в samples. Первый heartbeat использует game timestamp с секундной точностью; полное observation включает Docker calls, 3-second attach и polling. Resume installer sample: SteamCMD RSS 100020 KiB, Docker working set 72.57 MiB, cgroup peak **на момент sample** 549961728 bytes; это не peak всей установки. Cold install, cap/no-cap comparison, GPU, client+server/capture, tick/FPS и product-idle budget не измерены.

После остановки, `22:49:58Z`:

| Owned data | Allocated bytes |
| --- | ---: |
| Весь `vibemod-srcds-m0-install` | 7123451904 |
| В том числе game | 6893436928 |
| SteamCMD/cache | 225206272 |
| Isolated Steam HOME | 4804608 |
| `vibemod-srcds-m0-data-dev` | 102400 |
| `vibemod-srcds-m0-data-staging` | 61440 |

External filesystem свободно `31163158528` bytes (~29.02 GiB), `/home` — `5773942784` bytes; это меняющийся общий filesystem, не измерение всех writes этого spike. Native game/cache остаются только в external Docker-owned volume. Image size `281401693` bytes — отдельная метрика image, не additive уникальный disk use общих Docker layers/cache.

### Guard/build и оставленное состояние

**16/16 guard tests passed**, включая network opt-in до Docker side effects, unowned volume/image refusal, exact missing network vs daemon/DNS errors, running-container protection, DATA profile labels, internal-only runtime network, ELF vs Windows MZ/symlink, wrong app manifest, prepared import filtering/non-empty destination, одинаковое inspector/runtime library environment, фиксированный console payload/TTY admission и attach timeout kill/reap. Также реальный `m0.py install` без opt-in завершился exit 1 с ожидаемым refusal. Actual final Docker build прошёл с non-root help check; hashes image entrypoint/config совпали с source. Это отдельные static/guard/build результаты; server execution доказывается run receipts выше.

Сохранены для reuse, без pruning/reset:

- Tagged dependency image `vibemod-srcds:m0` с digest выше. Предыдущие build/cache/snapshot records не чистились.
- Единственный install volume `vibemod-srcds-m0-install`; DATA `vibemod-srcds-m0-data-dev`, `vibemod-srcds-m0-data-staging`; все label-owned, DATA с точным profile label.
- Internal network `vibemod-srcds-m0-local`, после teardown без attached containers.
- Stopped `vibemod-srcds-m0-bootstrap` (install exit 0) и `vibemod-srcds-m0-server` (последний server stop 143). **Running owned containers: 0.** Transient readonly probes удалились собственным `--rm`.
- Ready spool не ACK-ался и не удалялся: dev **20 files / 16797 bytes** (включая ранние failed-console runs), staging **10 files / 10784 bytes**. Для каждого из трёх успешных generations — ровно один hook marker error; persisted `dropped` пусты. При достижении 32 ready files последующие runs могут терять новые events: автоматического consumer/cleanup нет.
- Ignored `.vibemod/srcds-m0/`: original/resume logs, build logs, installed identity, recipe hashes, `actual-*`/`late-*`/`terminal-*` failures, `pty-run-{1,2,3}.json` и console logs, `pty-restart-journal.json`, `final-metrics.json`, `final-inventory.json`, volume sizes и fixed opt-in rejection. Эти artifacts не включены в Git и не содержат game payload/session credentials.

`vibemod-control-1` и `artex-pg` не менялись: ID, Running, StartedAt и RestartCount совпали с baseline (`22:23:26.914Z` и `09:11:26.463Z` соответственно). Host Steam installations app4020/app4000 не монтировались и не использовались, credentials/auth/client operations не выполнялись.

**Оставшиеся outcomes:** actual strict-local import — **not run** (только fixture filtering guard, не новая game copy); client/rendering/AddCSLuaFile delivery/client Lua error — **not run**; durable ingestion/ACK/UI error integration, loss/failure matrix — **not implemented/not run**; immutable staging, refresh, reset, concurrent writers/leases/idle manager — **not implemented/not run**. Server-only slices S-01/S-03/S-11 получили evidence, полные spikes и full M0 не объявлены passed; S-02 не закрыт техническим запуском.

Первичные инструкции для bootstrap и realm boundary: [Facepunch dedicated server](https://wiki.facepunch.com/gmod/Downloading_a_Dedicated_Server), [states](https://wiki.facepunch.com/gmod/States), [server errors](https://wiki.facepunch.com/gmod/GM:OnLuaError). Ссылки из существующего исследования, read 2026-12-06 UTC; применимость конкретных binaries доказывается только установленными файлами и запуском ниже.
