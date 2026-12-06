# Runtime baseline первого среза

Дата измерения: **2026-12-06 UTC**. Реальный doctor report: `2026-12-06T21:52:59.245Z`. Это local prerequisite baseline, а не приёмка игрового runtime, S-01 или S-02.

Работа выполнена в `.worktrees/runtime`, branch `feat/runtime-diagnostics`, исходная ревизия `30e746418dd0a6288bdcc9c21458aff4bc7f2e24`; рабочее дерево перед началом было чистым. Основной workspace, другие worktrees, root package/lock/tsconfig, contracts/control/web и существующие документы не изменялись.

## Экспорт и интеграция

`@vibemod/runtime` — ESM TypeScript package, Node >=24.12.0. Production implementation использует только Node builtin libraries; shared JSON type импортирован через type-only `RuntimeDiagnostics` из `@vibemod/contracts`.

```ts
export async function collect_diagnostics(options?: DiagnosticsOptions): Promise<RuntimeDiagnostics>;
export const collectDiagnostics = collect_diagnostics;
```

JSON строго сохраняет frozen поля `collected_at`, `execution_context`, `system`, `checks`; дополнительные выводы помещаются только в `checks[].details`. `ready` у отдельных prerequisite checks означает лишь описанный проверенный признак. `graphics_context` и `game_readiness` всегда `unknown`: нет game process/map/client/realm/bridge/revision evidence.

`DiagnosticsOptions` допускает `fs`, `runner`, `env`, `home`, `system`, `now`. FileSystem содержит только read/stat/list/realpath/disk; браузер не задаёт argv, пути или команды. API должен вызывать функцию без пользовательского command/path configuration и кэшировать результат 60 секунд, как требует frozen interface.

Команды: только `docker --version`, `docker compose version --short`, `docker --host unix:///var/run/docker.sock version --format '{{.Server.Version}}'`. Каждая имеет deadline 1500 ms, совместный stdout/stderr budget 4096 bytes, `shell:false`, закрытый stdin, SIGKILL по deadline/output overflow. В JSON не возвращается raw stderr или произвольный stdout; из успешного вывода выделяется только version. Docker probe принудительно обращается к локальному socket, не наследует DOCKER_HOST/DOCKER_CONTEXT и не выдает remote daemon за host. Rootless/nonstandard socket adapters пока не реализованы: такой host получает missing/unknown, а не ложный ready.

Filesystem reads ограничены 256 KiB на metadata file; directory scan — 128 entries, до 32 Steam libraries и 4 заданных директории binary candidates на installation. Читаются только `libraryfolders.vdf`, manifests 4000/4020 и container marker; Steam loginusers/config/session, account identity и credentials не используются и не публикуются. Внешние libraries обнаруживаются через KeyValues, aliases Steam roots дедуплицируются realpath. Manifest не равен исправной установке: учитываются appid, безопасный installdir, StateFlags и фактические файлы. Candidate path не равен проверенной launch chain; native candidates остаются `unknown` до отдельной integration-команды и smoke.

Context определяется по `/.dockerenv`, `/run/.containerenv`, container cgroup markers, `container` и `VIBEMOD_EXECUTION_CONTEXT=container`. Это best-effort обнаружение, не аттестация изоляции. Compose явно задаёт container marker. В control-контейнере отсутствуют Docker CLI/socket, GPU, display и Steam mounts; его JSON описывает именно контейнер. Отсутствие socket внутри control не доказывает отсутствия Docker на host.

## CLI и ожидаемые root commands

Package scripts:

```sh
pnpm --filter @vibemod/runtime build
pnpm --filter @vibemod/runtime typecheck
pnpm --filter @vibemod/runtime test
pnpm --silent --filter @vibemod/runtime run doctor
node packages/runtime/dist/doctor.js
```

`doctor` пишет реальный report JSON в stdout и не устанавливает/запускает игру. Exit contract: `1` — отсутствует/ошибочен обязательный host prerequisite; `2` — проверка выполнена из контейнера либо обязательное evidence осталось unknown; `0` — все обязательные host checks готовы, без утверждения о готовности игры. Обязательные checks: context, Linux, AMD64, Node, Docker CLI/Compose/socket/daemon, DRM/display markers, disk, Steam roots, app4000/app4020 и native launcher evidence. Текущий read-only collector не подтверждает native launch chain и потому не превращает одни найденные candidates в exit 0. `graphics_context` и `game_readiness` всегда явно остаются unknown в JSON.

Root scaffold принадлежит другому исполнителю. Ожидается root `doctor`, направленный на package CLI, и runtime test/typecheck/build в общих scripts. Для чистого JSON при запуске через pnpm нужен `--silent`; прямой compiled CLI сам не печатает служебных строк. Runtime unit tests используют builtin `node:test` через `tsx`, без стороннего test framework.

## Факты host

| Признак | Реально измерено | Граница вывода |
| --- | --- | --- |
| ОС | Arch Linux rolling; kernel `7.2.6-arch2-1`; `linux/x64` | Linux AMD64 доступен |
| CPU / RAM | AMD Ryzen 5 5500, 12 logical CPU; `16622628864` bytes RAM | Не игровой resource budget и не container cgroup limit |
| Node / pnpm | Node `v26.11.1`, pnpm `12.13.0` | Node 24 image ещё не выполнялся |
| Docker CLI / daemon | `29.9.0`, build `f415da838b`; local daemon `29.9.0` | Только version query |
| Compose | `v5.1.1` | `compose config --quiet` прошёл |
| GPU | PCI `1002:67df`, driver `amdgpu`, VRAM `8589934592` bytes | lspci family: Ellesmere RX470/480/570/570X/580/580X/590; RX580 — исходное описание владельца, точная модель не выводится только из PCI family |
| DRM | `/dev/dri/card1`, `/dev/dri/renderD128`, character device | Создание context/кадра не проверено |
| Display | `DISPLAY=:1`, `WAYLAND_DISPLAY=wayland-0`, `XDG_RUNTIME_DIR=/run/user/1000`; `/tmp/.X11-unix/X1` и `/run/user/1000/wayland-0` — sockets | Authentication/render/capture/input не проверены |
| Steam roots | `/home/king/.steam/steam` и `/home/king/.local/share/Steam` сводятся к `/home/king/.local/share/Steam` | Нет Steam login/ownership/session проверки |
| Home disk | `115964116992` total, `6052065280` available bytes в doctor sample | Свободное место меняется; ничего не скачивалось |
| External Steam library | `/mnt/storage/SteamLibrary`, `44605165568` available bytes | Обнаружена через libraryfolders; не создавалась |

### Установки игры

**App 4000:** manifest `/mnt/storage/SteamLibrary/steamapps/appmanifest_4000.acf`, install `/mnt/storage/SteamLibrary/steamapps/common/GarrysMod`, build `27128702`, StateFlags `4`, manifest SizeOnDisk `7326566277`. В корне реально существуют `gmod.exe` и `gmod_win64.exe`, оба с header `MZ`; `bin/linux32` и `bin/linux64` существуют, но пусты. В ограниченном поиске не обнаружен native Linux launcher. Это доказательство metadata/files Windows-варианта, не проверенный Linux client route и не доказательство работоспособности Proton. Depot IDs из manifest: 4001, 4002. `steam_app_4000=ready` относится только к installation markers; `native_launcher_4000=missing`, `game_readiness=unknown`.

**App 4020:** manifest `/home/king/.local/share/Steam/steamapps/appmanifest_4020.acf`, install `/home/king/.local/share/Steam/steamapps/common/GarrysModDS`, build `23150012`, StateFlags `6`, manifest SizeOnDisk `6870007094`; BytesToDownload `31908416`, BytesDownloaded `0`. **Каталог установки пуст**. Manifest нельзя считать подтверждением установленного SRCDS; `steam_app_4020=unknown`, `native_launcher_4020=missing`. Depot IDs из manifest: 1006, 4021, 4023. File size/build metadata не верифицированы запуском или download validation.

Реальный CLI doctor завершился **exit 1** по отсутствующему native launcher evidence. Никаких game/SteamCMD процессов, Steam install/update/login, изменения ветки, game files, удаления или session operations не выполнялось. Для native Linux client и настоящего SRCDS требуются отдельные разрешённые integration-действия lead; текущий module ничего не подготавливает автоматически.

## Реальный ephemeral container probe

Использован уже локально существующий `alpine:3.20`, без pull/download. Выполнена ровно проверка видимости markers:

```sh
docker run --rm --pull=never --name vibemod-prereq-probe \
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --pids-limit 32 --memory 32m --cpus 0.25 --user 1000:1000 \
  --mount type=bind,source=/dev/dri,target=/probe/dri,readonly \
  --mount type=bind,source=/tmp/.X11-unix,target=/probe/x11,readonly \
  --mount type=bind,source=/run/user/1000/wayland-0,target=/probe/wayland-0,readonly \
  alpine:3.20 sh -c 'test -c /probe/dri/renderD128 && test -S /probe/x11/X1 && test -S /probe/wayland-0 && printf "DRM character device and X11/Wayland socket markers visible; renderer/context NOT tested\n"'
```

Результат: **exit 0**, stdout как в printf. Это marker visibility без открытия GPU/display, без graphics libraries, без Steam, без игры и без Docker socket в контейнере. GPU device access/DRI permissions и rendering этим не подтверждены. Контейнер удалился только через свой `--rm`; финальный `docker ps -a --filter name=vibemod-prereq-probe` пуст.

Существующий `artex-pg` не изменялся и не останавливался: до/после он running, `StartedAt=2026-12-06T09:11:26.462927676Z`.

## Проверки реализации

- **13/13 passed:** frozen shape/alias/fixed argv/deadlines, missing Docker, daemon timeout, sensitive stderr exclusion, container/socket distinction, missing display, external Steam library and incomplete 4020, traversal rejection, permissions vs missing metadata, cgroup/environment context, bounded KeyValues, doctor exit contract, missing/denied DRM, actual subprocess output cap and deadline kill. `node:test`, deterministic adapters; ни один test не использует настоящий Steam или game launch.
- **Strict compile passed against frozen declaration:** TypeScript `5.9.3`, `NodeNext`, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`; проверены src и tests. Tooling установлено только в ignored `packages/runtime/.validation/node_modules`, без root lock/package изменения; `tsx=4.23.15`, `@types/node=24.10.1`.
- **Actual shared-contract compile not run successfully in isolation:** package `@vibemod/contracts` в исходной runtime worktree отсутствует. Прямой `tsc -p packages/runtime/tsconfig.json` дал TS2307; затем временная ignored `.validation/contracts.d.ts`, дословно описывающая frozen diagnostics shape, позволила проверить собственный source. Это не заменяет общий build/typecheck с реальными contracts после интеграции. В production нет shim или declaration fallback.
- **Real host doctor passed as diagnostic execution, exit 1 expected:** реальные версии, paths, отсутствие native route; fake game readiness не создаётся.
- **Compose syntax passed:** `docker compose config --quiet`.
- **Full Docker build and HTTP/browser smoke: not run.** В этой изолированной ветке отсутствуют root package/lock/workspace scaffold, contracts, control, web. Образ нельзя честно считать собранным либо сервер на 4310 проверенным. `docker compose up` не выполнялся.
- Game smoke, SRCDS map/realm, client realm, graphics context, actual frame, GLua bridge/capture, startup libraries, three restarts, GPU budget и Steam session import: **not run**.

Локальные воспроизводимые команды проверки без root scaffold:

```sh
npm install --prefix packages/runtime/.validation --no-package-lock --no-save --ignore-scripts typescript@5.9.3 tsx@4.23.15 @types/node@24.10.1
node --import ./packages/runtime/.validation/node_modules/tsx/dist/loader.mjs --test packages/runtime/test/*.test.ts
node --import ./packages/runtime/.validation/node_modules/tsx/dist/loader.mjs packages/runtime/src/doctor.ts
```

## Docker/control slice и оставшаяся интеграция

Добавлены multi-stage `Dockerfile`, `compose.yaml`, `.dockerignore`. Build использует Node24 bookworm slim, workspace frozen-lockfile pnpm build и отдельную production dependency stage; runtime содержит проверку импорта builtin `node:sqlite`, пользователя `node`, read-only rootfs, persistent volume `/app/.vibemod`, bounded tmpfs, dropped capabilities, no-new-privileges и CPU/RAM/pids caps. Публикация только `127.0.0.1:4310:4310`. Docker socket, host Steam, display/GPU devices и game binaries не включены. Game service в этом control-only срезе отсутствует.

Первоначально предполагался control entry `apps/control/dist/index.js`; интеграция установила, что это library export, и исправила Docker CMD на `apps/control/dist/main.js`. Production web assets: `apps/web/dist`; env `HOST=0.0.0.0`, `PORT=4310`, `VIBEMOD_DATA_DIR=/app/.vibemod`. Root script собирает contracts до runtime/control и web до запуска production server. Результаты actual shared-contract build, Node24 Docker/HTTP/SQLite restart и browser smoke после интеграции находятся в [integrated verification](2026-12-06-integration.md); отметки `not run` выше относятся к исходной изолированной runtime worktree.

Внешние blockers: native Linux client install/launch metadata не подтверждены, SRCDS files отсутствуют, graphics context/capture ещё не испытаны, actual shared scaffold/build ещё не интегрирован. Наличие доступного Docker, GPU/display markers и Steam manifests не закрывает эти пункты.
