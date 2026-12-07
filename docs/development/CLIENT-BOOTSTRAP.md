# Native Linux client: подготовка и граница ручного входа

Срез **2026-12-06 UTC**, исходная ревизия `bf70c3ecbc06f3c03d877a01ac6d8f42d80a236c`, worktree `.worktrees/client`, branch `feat/native-client-bootstrap`. Восстановлены шесть существовавших untracked файлов `infra/runtime/client`; исходные наработки прочитаны и сохранены. Область изменения — только этот каталог и данный документ.

Возобновление **2026-12-07 UTC** на существующей branch с HEAD `c8b539c56a633f7f881def7b3279211bc323434c`: сохранены и прочитаны partial `import_native.py` (+171/−75) и untracked `test_import_native.py`; новый worktree/scaffold не создавался. Исправления трёх findings Spec review `6b1b2781` и новые результаты записаны в отдельном разделе ниже. Значения image/probes от 2026-12-06 помечены историческими и не подменяют final-source rebuild.

Это подготовка контейнера для **платного app 4000**. Установка anonymous dedicated **4020** ведётся отдельно и не подтверждает доступность клиента. Установленный на host Windows-вариант не меняется. Steam login/Guard и установка native client остаются действиями владельца после просмотра подготовки.

Основания и acceptance: [требования R-02/03/04/10/16](../REQUIREMENTS.md), [S-01/S-02/S-08/S-11](../RISKS-AND-SPIKES.md), [runtime/capability matrix](../RUNTIME-AND-DEBUGGING.md), [client research](../research/client-runtime.md), [предыдущий baseline](2026-12-06-runtime-baseline.md). Полные S-01/S-08/S-11 этим срезом не закрываются; S-02 не получает нового разрешения на игровые AI inputs или автоматический ввод.

## Команды подготовки

Из корня checkout, обычным desktop-пользователем uid 1000:

```sh
python3 infra/runtime/client/clientctl.py plan
python3 infra/runtime/client/clientctl.py build --allow-bootstrap-egress --with-steam
python3 infra/runtime/client/clientctl.py status
python3 infra/runtime/client/clientctl.py identity
python3 infra/runtime/client/clientctl.py init
python3 infra/runtime/client/clientctl.py gpu-probe
python3 infra/runtime/client/clientctl.py display-probe --parent-wayland /run/user/1000/wayland-0
```

`plan` не обращается к Docker/Steam. `build` отдельно разрешает скачивание Ubuntu dependencies, build frontend/base image и официального Valve launcher; без флага не начинает build. Вариант без `--with-steam` собирает только prerequisites и probes. Game binaries, Steam session, пароль, Guard-коды, host Steam directories и game manifests в image не включаются. `.dockerignore` передаёт только четыре явно перечисленных source-файла и сам build recipe.

Local Docker endpoint фиксирован глобальным `--host unix:///var/run/docker.sock`. Каждый Docker subprocess получает новый private mode-0700 temporary config с пустым `config.json`, явно заданный через `--config` и `DOCKER_CONFIG`; personal Docker config, contexts, registry credentials и Buildx state не читаются и не изменяются. Все унаследованные `DOCKER_*`, `BUILDKIT_*`, `BUILDX_*` scrubbed перед каждым вызовом; единственный добавляемый `DOCKER_CONFIG` указывает на этот disposable каталог. Build дополнительно закреплён `--builder default` за локальным daemon. Recipe требует Linux AMD64 daemon с `DockerRootDir` **ровно `/mnt/storage/docker-data`**. Другой storage root не принимается. Build требует минимум 4 GiB свободного external storage и 1 GiB текущего `MemAvailable`; это подготовительные reserves, не доказанный минимальный GMod budget.

Image tag: `vibemod-client:m0`, labels `io.vibemod.managed=true`, `io.vibemod.scope=native-client-m0`, recipe SHA-256; runtime запускается по проверенному image ID. Несовпадение recipe hash с checkout требует rebuild. Все account/game state могут записываться только в новый plain-local volume `vibemod-client-m0-state` на external DockerRoot; mount options/bind-volume под этим именем и чужие labels отвергаются. Проверка volume читает только служебный ownership marker и владельца home, не содержимое session.

Никаких `docker compose up/down`, global prune, изменения DockerRoot, ремонта чужих snapshots или остановки других containers recipe не делает. Контейнеры preparation используют два фиксированных имени; если имя уже существует, запуск прекращается для осмотра. Teardown сверяет ownership labels и уникальный invocation token, затем удаляет только проверенный container ID. После harness SIGKILL сначала прочитать `docker container inspect` именно этих имён: автоматического удаления неизвестного остатка нет.

## Изоляция и бюджеты

| Операция | Разрешённый доступ | Ограничения |
| --- | --- | --- |
| Identity | Нет state, GPU, display, network | uid/gid 1000, 256 MiB/no swap, CPU 0.5, pids 64 |
| `init` | Только owned state volume | Те же runtime caps; initial volume copy только из чистого image home |
| EGL probe | Только `/dev/dri/renderD128` и его GID | 256 MiB/no swap, CPU 0.5, pids 64, network none, без display/Steam state |
| Nested display probe | Render node + один read-only parent Wayland socket | 512 MiB/no swap, CPU 0.5, pids 64, network none |
| Optional content import | Один выбранный read-only app directory + owned state volume | 512 MiB/no swap, CPU 0.5, pids 64, network none, ограниченный обход |
| Владелец: Steam bootstrap | Owned state + render node + один parent Wayland socket | 1536 MiB/no swap, CPU 1, pids 256, bridge network только с флагом; Docker log driver none |
| Владелец: `steam-local` | Те же scoped grants | Всегда network none; offline Steam availability не проверена |

Все runtime containers: read-only rootfs, `cap-drop ALL`, `no-new-privileges`, bounded `/tmp` и private mode-0700 runtime tmpfs, core dumps выключены, ограниченный shm. GPU-memory ceiling через cgroups не обещается. Docker socket, host X11, host network, весь `/run/user`, primary DRM card, input/audio devices, host home и Steam roots не передаются. Во время Steam prep проверяется отсутствие другого активного `vibemod-srcds*`/`vibemod-client-*`; чужой container при отказе не останавливается. Перед ручным Steam bootstrap нужно минимум 3 GiB `MemAvailable`.

BuildKit `RUN` steps ограничены **512 MiB/no swap и CPU 0.5 каждый**; два независимых dependency stages могут идти одновременно. `nproc=128:128` — только RLIMIT, не надёжный cgroup PID ceiling для root package installation. Текущий Buildx отверг исходный `--resource pids-limit` ещё до build; runtime pids caps от этого не меняются. Build/package installation использует root внутри build stage, итоговый runtime — всегда uid/gid 1000. Build cache/images остаются в external DockerRoot; общий Docker storage accounting не используется из-за известной чужой snapshot-ошибки.

## Scoped display route

Подготовленный маршрут: **один parent Wayland socket → отдельный Weston → отдельный rootful Xwayland `:77` → X11 application**. `rootful` здесь означает X11 desktop-window mode, процесс остаётся uid 1000. Host `DISPLAY=:1`/Xauthority не используются, `xhost` не вызывается. Weston получает только `/run/user/1000/wayland-0` как отдельный read-only socket mount. Это доступ к compositor protocol для собственного nested window; не утверждение о hostile-protocol isolation самого host compositor.

Xauthority cookie генерируется в памяти container процесса, передаётся xauth через stdin и хранится только в private tmpfs файле mode **0600**. Cookie никогда не печатается и не возвращается в модель. Xwayland TCP выключен, unauthenticated X11 не включается. Display probe печатает только `glxinfo -B` и no-login logs при отказе; Steam stdout/stderr всегда подавлены. При выходе останавливаются только созданные process groups, private auth/log files удаляются после проверки фиксированного пути; `--rm` убирает probe container.

EGL probe вообще не подключается к desktop: GBM открывает только render node, создаёт surfaceless GLES context, рендерит **64×64 RGBA8** с четырьмя цветными квадрантами и проверяет все 4096 пикселей после `glReadPixels`. Renderer/version/vendor и FNV-1a checksum относятся к реальному readback. Software renderers (`llvmpipe`, `softpipe`, `swrast`, `lavapipe`) дают nonzero exit. Этот frame не является GMod screenshot, capture hook или client realm evidence.

## Strict-local import

```sh
python3 infra/runtime/client/clientctl.py import-native --source /absolute/canonical/app4000-directory
```

Нужен именно app content directory с `garrysmod/gameinfo.txt` и хотя бы одним x86/x86_64 ELF candidate в `bin/linux32` или `bin/linux64`. Это ограниченная проверка кандидатов, а не проверенная native launch chain. Root symlink/components, symlinks/hardlinks в копируемом content, Steam account/config/session subtrees и пользовательские GMod cfg/data/addons/logs не импортируются. Source root и каждый directory component открываются через anchored dirfd с `O_DIRECTORY|O_NOFOLLOW`; file открывается относительно проверенного parent, с `O_NOFOLLOW`. До 250000 файлов/24 GiB; destination никогда не перезаписывается, нужен content size + 2 GiB свободного места; копия идёт через собственный staging каталог. Каждый файл ограничен admitted size, общий счётчик — admitted total и MAX_BYTES; один дополнительный байт только проверяет growth и не записывается. `fstat` перед/после чтения и повторный полный snapshot files/directories перед promotion отвергают изменение identity/size/mtime/ctime, growth/shrink и replacement. При отказе удаляется только staging с проверенной identity, прежние state files и посторонние staging остаются. Steam appmanifest/registration не создаются: локальный import не регистрирует entitlement и не устанавливает native client автоматически.

Реальная попытка с `/mnt/storage/SteamLibrary/steamapps/common/GarrysMod` в этом срезе завершилась **exit 1 до создания container/volume copy**: `no native x86/x86_64 ELF candidate in bin/linux32 or bin/linux64`. Это согласуется с предыдущим baseline: Windows `MZ`, Linux directories пусты. Host game files/manifests не изменялись, account/session files не читались.

## Историческое evidence 2026-12-06

Проверки этого раздела относятся только к историческому image `2d412c…` и выполнены **2026-12-06 UTC без Steam login и без запуска игры**. Для него `status`, `identity`, повторный `init`, обе EGL probes и nested display завершились exit 0. Source importer с тех пор изменился; это не подтверждение нового recipe. Image ID и repository digest совпали; mutable build inputs зафиксированы отдельно:

| Identity | Фактическое значение |
| --- | --- |
| Tag | `vibemod-client:m0` |
| Image ID / digest | `sha256:2d412c11233470aa5f5e0ba3fc71fb07c1f8d11dca5231fea50afaf6ba5117ed` |
| Repository digest | `vibemod-client@sha256:2d412c11233470aa5f5e0ba3fc71fb07c1f8d11dca5231fea50afaf6ba5117ed` |
| Recipe SHA-256 | `c93f9e095d68db024f0c9401d5c4a44b2c4bb0876dff370b0ff8c97f5507f8f4` |
| Ubuntu base digest | `sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391` |
| Dockerfile frontend digest | `sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183` |
| Image size | `1655884997` bytes по Docker inspect; это не shared-layer disk usage |
| Image Created | `2026-12-07T01:45:09.116879469+03:00` (`2026-12-06T22:45:09.116879469Z`) |
| Valve package | `steam-launcher`, version `1:1.0.0.87`, architecture `amd64` |
| Downloaded package SHA-256 | `765aba9a0ed339a50226ceb614fcc9879a991ba184098bc8de920efb12c714a4` |

Recipe hash охватывает `Dockerfile`, `gpu-probe.c`, `entrypoint.py`, `import_native.py`; controller/wizard/tests в image не копируются. Ubuntu tag, apt repositories, frontend tag и Valve stable URL mutable: эти digests фиксируют именно выполненный build, а не обещают воспроизвести те же bytes будущим rebuild.

Из `identity`: Ubuntu **24.04.5 LTS**, glibc **2.39**, `libc6:amd64/i386=2.39-0ubuntu8.12`; Mesa DRI/GBM обеих архитектур **25.2.8-0ubuntu0.24.04.5**, `libegl1:amd64/i386=1.7.0-1build1`, Vulkan loader **1.3.275.0-1build1**. Display packages: Weston **13.0.0-4build3**, Xwayland **2:23.2.6-1ubuntu0.8**, Openbox **3.6.1-12build5**. Оба probe binaries — native Linux ELF, amd64 и i386; compile использовал `-Wall -Wextra -Werror`.

| Проверка | Outcome сейчас | Что доказывает |
| --- | --- | --- |
| Чтение старых owned artifacts/AGENTS/status | Passed | Source progress сохранён, исходная ревизия записана |
| Предыдущие client build/probe artifacts | Не обнаружены | Перед новым build проверены client-tag/labels, volumes, containers, build history и jobs |
| Existing Windows content rejection | Passed (expected exit 1) | Windows-only копия не выдаётся за native route |
| Focused guard contract checks | 17/17 passed | No Docker/Steam I/O; grants, stale recipe, invocation teardown, no-TTY login, strict-local egress, missing-volume errors и symlink ancestry |
| Owner wizard | `bash -n` passed, library prefix точно совпадает с skill template; shellcheck отсутствует | Wizard не запускался end-to-end |
| Dependencies/Valve launcher image | Passed | Ubuntu24.04.5/glibc2.39, amd64+i386 graphics; official launcher unpacked, Steam не запускался |
| Owned external volume init | Passed | Новый `vibemod-client-m0-state`, проверены labels/path/marker; session не читалась |
| amd64/i386 EGL offscreen | Passed, exit 0 | EGL1.5, AMD RX580 hardware, GLES3.2; обе 64×64 readback 4096/4096, FNV `24e4b669cff9c325` |
| Nested display/GLX | Passed, exit 0 | Private Weston13/Xwayland:77, direct/accelerated AMD OpenGL4.6, auth0600, TCP off |
| Steam UI/login/native app install | Not run, manual | Пароль и Guard остаются у владельца |
| GMod launch/client realm/connect/bridge/capture | Not run | Client readiness **unverified** |

Обе EGL probes сообщили `EGL 1.5`, vendor `AMD`, renderer **`AMD Radeon RX 580 Series (radeonsi, polaris10, ACO, DRM 3.64, 7.2.6-arch2-1)`**, `OpenGL ES 3.2 Mesa 25.2.8-0ubuntu0.24.04.5`, `hardware=true`. Каждая прочитала `64x64 RGBA8 quadrants`, `matched_pixels=4096/4096`, `fnv1a64=24e4b669cff9c325`. Nested `glxinfo -B` подтвердил `direct rendering: Yes`, `Accelerated: yes`, AMD RX580, VRAM 8192 MB, OpenGL core/compat **4.6** и GLES **3.2**. Отдельный image-файл кадра не экспортировался; это pixel readback/checksum, а не screenshot evidence.

Фактические cgroup samples финальных повторов, bytes:

| Команда | memory.max | memory.peak | pids.max / peak | memory.swap.max | cpu.max |
| --- | ---: | ---: | --- | ---: | --- |
| Повторный `init` | 268435456 | 9363456 | 64 / 6 | 0 | `50000 100000` |
| amd64+i386 EGL в одном container | 268435456 | 38129664 | 64 / 15 | 0 | `50000 100000` |
| Nested display/GLX | 536870912 | 100417536 | 64 / 38 | 0 | `50000 100000` |

Во всех этих финальных samples `memory.events` (`low/high/max/oom/oom_kill/oom_group_kill`) равны **0**; uid/gid **1000**, `CapEff=0000000000000000`, `NoNewPrivs=1`. Это warm/repeated runs. Предыдущий cold EGL достигал полного 256 MiB cap, но тогда OOM counters ещё не собирались; прежний display peak был `235110400` bytes. Малые warm peaks не являются измеренным минимальным budget и не распространяются на Steam/GMod.

Mesa вывела nonfatal diagnostic на EGL runs: `amdgpu: os_same_file_description couldn't determine if two DRM fds reference the same file description.` и `If they do, bad things may happen!`. Обе архитектуры после этого завершились exit 0 с полной pixel verification. Диагностика не скрыта; GPU grants и isolation не расширялись.

Совместимость текущего Docker/host проверена реальными запусками. До успешного финального image исправлены: неподдерживаемый Buildx `pids-limit` (заменён на явно ограниченный RLIMIT), Docker local log compression при `max-file=1` (`compress=false`), права traversal `/opt`/`/opt/vibemod` и чтения Python sources, а также lowercase `no such volume` для первоначального `init`. Failed preparation containers убраны только после ownership/invocation checks; force-prune или ремонт чужого storage не выполнялись.

При финальном осмотре **2026-12-06T22:48:56.354996Z** контейнеров с owned scope `native-client-m0` нет; оба точных имени `vibemod-client-m0-probe` и `vibemod-client-m0-runtime` отсутствуют. Private Weston/Xwayland/auth/log state находились только в уже удалённых probe containers. Остались final image/tag, dependency build cache и **новый** plain-local volume `vibemod-client-m0-state` с проверенными labels и mountpoint `/mnt/storage/docker-data/volumes/vibemod-client-m0-state/_data`; его account/session contents не читались. Superseded intermediate client images при точечном inspect больше не перечислялись, глобальная очистка не запускалась. Background build/probe jobs завершены и собраны, runtime bytecode в source tree удалён.

На этом же sample доступно `/home/king=5777436672` bytes, `/mnt/storage=31163154432` bytes, `MemAvailable=3946452 kB`, `SwapFree=584 kB`. В начале продолжения было около 5.6 GiB `/home`, 33 GiB external и 4.2 GiB `MemAvailable`; swap уже был почти заполнен. Это текущие headroom samples, не достаточность для игры. Host baseline: Arch Linux, RX580-family amdgpu, 8 GiB VRAM, `renderD128` GID 987, parent Wayland socket uid 1000.

Защищённые сервисы при финальном inspect остаются `running`, `RestartCount=0`, с исходным `StartedAt`: `vibemod-control-1` — `2026-12-06T22:23:26.914422165Z`; `artex-pg` — `2026-12-06T09:11:26.462927676Z`. Их конфигурация и lifecycle не менялись. Чужой anonymous4020 bootstrap не очищался и не изменялся.

## Исправления review и final-source evidence 2026-12-07 UTC

Три findings закрыты в коде: P1 Docker builder/config isolation; P2 замена source parent на ссылку в excluded `cfg`; P2 рост source после admission и во время копирования. Существующий dirfd partial сохранён и дополнен bounded copy и full snapshot validation. Первичный источник Docker прочитан **2026-12-07**: [`docker build` может выбирать builder через `BUILDX_BUILDER`; default builder привязан к daemon](https://docs.docker.com/build/builders/#difference-between-docker-build-and-docker-buildx-build). Проверка через fixed `--host`, disposable empty config и `--builder default` исключает унаследованный выбор external builder без чтения personal config.

Public seams tests — `clientctl.main()` с перехватом только Docker subprocess boundary и `copy_native`/`inspect_source` с disposable synthetic filesystem. Исходные review `guard-repros.py`/`evidence.md` прочитаны read-only из main `.vibemod/verification/review-client-spec`; positive exploit script не запускался с его persist-artifacts path и не редактировался. Повторён его observable сценарий: оба preserved importer regression tests на исходном `c8b539c` (модуль загружен в памяти через `git show`) дали **2 failures, 0 errors** до фикса; три новых Docker tests до фикса дали **3 failures**. На preserved partial growth ещё давал failure, parent-swap уже был отвергнут. После завершения фиксов **31/31 passed**: исходные 17 контрактов (два старых path-mock tests переведены на настоящий synthetic filesystem), 11 importer tests, 3 Docker isolation tests.

Новые tests подтверждают, что synthetic excluded payload не читается/не сохраняется при parent-swap, destination/staging не публикуются при отказе, прежний marker и чужой staging остаются; source growth до open и после первого read, shrink, same-size rewrite с восстановленным mtime и изменение другого admitted file отвергаются. Positive import на точных scaled limits **4 files / 46 bytes** проходит, большие excluded subtrees не расходуют budget и не копируются; превышение count/bytes, symlink/hardlink и overwrite отвергаются. Docker tests проверяют public build/status, scrub всех selector prefixes, пустой temporary config mode 0700/config 0600, default local builder и cleanup после process timeout, неизменность synthetic personal config и отсутствие credential bytes в output.

Фактические команды проверки (из корня этого worktree):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/runtime/client -p 'test_*.py' -v
bash -n infra/runtime/client/owner-login.sh
git diff --check
PYTHONDONTWRITEBYTECODE=1 python3 infra/runtime/client/clientctl.py build --allow-bootstrap-egress --with-steam
PYTHONDONTWRITEBYTECODE=1 python3 infra/runtime/client/clientctl.py gpu-probe
PYTHONDONTWRITEBYTECODE=1 python3 infra/runtime/client/clientctl.py display-probe --parent-wayland /run/user/1000/wayland-0
```

`identity` вызван в отдельном read-only Python script через `ctl.checked_image(steam=True)` и `ctl.run_container('identity')`; этот же script напечатал Docker image ID/digest/labels/User/Created/Size. Python `ast.parse` прошёл для всех шести `*.py` в module; wizard проверен только `bash -n`, не исполнялся. Preflight **2026-12-07T12:00:21Z**: `MemAvailable=2448776 kB`, `SwapFree=40 kB`, `/home/king=5706661888` bytes free, `/mnt/storage=30345252864` bytes free; DockerRoot ровно external path. Активны только protected control/DB, client/SRCDS containers отсутствуют. Build подтвердил **`default` instance using docker driver**; оба тяжёлых apt/dependency stages и обе компиляции probes были **CACHED**. Повторились только source COPY/permissions и загрузка/unpack официального Valve launcher (1:1.0.0.87); Steam application не запускался. `RUN` limits остались 512 MiB/no swap, CPU 0.5; новый host grant, dependency install redo или paid-game download не выполнялись.

| Final-source identity | Фактическое значение |
| --- | --- |
| Image ID / repository digest | `sha256:9027b1c0bfba7ccfcff54ea99aea6c4720358e8ec18e96b9b46e1457a3d3bcbc` |
| Recipe SHA-256 | `1a1141af9c2fa02d5a35caa74bb973d0b42ccffd6e6b330e35a191d18511614e` |
| Tag / Config.User | `vibemod-client:m0` / `1000:1000` |
| Image Created | `2026-12-07T15:01:13.519821836+03:00` (`2026-12-07T12:01:13.519821836Z`) |
| Size | `1655889966` bytes, не shared-layer disk usage |
| Ubuntu base | `sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391` |
| Dockerfile frontend | `sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183` |
| Valve package SHA-256 | `765aba9a0ed339a50226ceb614fcc9879a991ba184098bc8de920efb12c714a4` |

Новый image `identity` подтвердил те же Ubuntu24.04.5/glibc2.39/Mesa25.2.8/Weston13/Xwayland23.2.6 и launcher-package values, перечисленные в историческом разделе. Это package identity, не запуск Steam. `gpu-probe` и `display-probe` прошли на **этом новом image**, с неизменными network none/read-only/cap-drop/no-new-privileges и прежними scoped grants. Обе архитектуры EGL снова дали RX580 hardware GLES3.2, `matched_pixels=4096/4096`, FNV `24e4b669cff9c325`; GLX — `direct rendering: Yes`, `Accelerated: yes`, RX580 OpenGL4.6, auth0600/TCP off. Не экспортирован игровой кадр и не проверен client realm.

| Новый probe, exit 0 | memory.max / peak bytes | pids.max / peak | memory.events max / oom / oom_kill | swap.max / cpu.max |
| --- | --- | --- | --- | --- |
| Identity | 268435456 / 20987904 | 64 / 6 | 0 / 0 / 0 | 0 / `50000 100000` |
| amd64+i386 EGL | 268435456 / **268435456** | 64 / 13 | **859** / 0 / 0 | 0 / `50000 100000` |
| Private nested GLX | 536870912 / 286949376 | 64 / 39 | 0 / 0 / 0 | 0 / `50000 100000` |

EGL достиг memory cap и зарегистрировал reclaim pressure (`max=859`), хотя обе pixel assertions прошли без OOM/kill. Это не запас для Steam/GMod и не новый минимальный budget. Прежний nonfatal `amdgpu os_same_file_description` diagnostic повторился для обеих EGL architectures и не скрывался; grants не расширялись. Во всех трёх runtime samples uid/gid1000, CapEff0, NoNewPrivs1.

На **2026-12-07T12:04:40Z** оба точных client container names и все containers со scope `native-client-m0` отсутствуют; background jobs `bash-1844`, `bash-1847`, `bash-1852` завершены exit0 и output собран. Удаление других containers не потребовалось. Protected `vibemod-control-1`/`artex-pg` продолжают `running`, RestartCount0, прежние StartedAt `2026-12-06T22:23:26.914422165Z`/`2026-12-06T09:11:26.462927676Z`. Existing state/shared volumes, host Steam/account/session files и owner files не читались/не менялись; `init` и real import в этом продолжении не выполнялись. Global prune/storage repair, subagents, push/main writes отсутствуют. Финальный headroom sample: home5671010304 bytes, external30302134272 bytes, MemAvailable1878452 kB, SwapFree268 kB.

Оставшиеся gaps: Steam UI/login/install/entitlement, native launch chain, игра/client realm/connect/bridge/capture/input/audio, full M0 и resource budget игры **не проверены**. Client readiness остаётся **unverified**; ручной owner login допускается только после final independent review и publication подготовки.

## Следующее действие владельца после review

Три этапа wizard: (1) просмотр container identity/storage/grants, без account values; (2) собственный вход/Guard и native app4000 install в отдельном Steam window, без вывода секретов в терминал; (3) подтверждение оставшихся gates. Никаких secret values wizard не получает и никуда не записывает.

```sh
bash infra/runtime/client/owner-login.sh
```

Запустить из собственного graphical terminal uid 1000 после просмотра recipe и освобождения другого VibeMod game/preparation container. Wizard показывает конкретные grants и отдельно подтверждает network/UI launch. Только владелец вводит login/Guard в Steam, выбирает лицензированный Garry’s Mod, выключает Windows/Proton overrides, устанавливает в container home/library и завершает Steam через Exit. Игру в этом шаге не запускать. Все новые state/installation остаются внутри `vibemod-client-m0-state` на external DockerRoot; существующие host Steam installation/session не монтируются.

После этого отдельно подтвердить не содержащие секретов branch/build, native launch metadata/argv/runtime, client process architecture, libraries и renderer; затем согласованный настоящий runtime smoke: три старта, map, client realm/revision heartbeat, соединение с 4020 и допустимый кадр. Положительный EGL/GLX результат не закрывает ни один из этих игровых критериев. Steam bootstrap UI, install entitlement, Steam offline mode, sandbox/runtime compatibility, input/audio и сам GMod resource budget этим preparatory срезом не проверены.

Локальная проверка source:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/runtime/client -p 'test_*.py' -v
bash -n infra/runtime/client/owner-login.sh
```

Первоисточники для official bootstrap и требований (используются как provenance recipe, не как новый game acceptance): [Valve Steam for Linux README](https://github.com/ValveSoftware/steam-for-linux/blob/master/README.md), [Valve launcher package](https://repo.steampowered.com/steam/archive/stable/steam_latest.deb), [Steam app4000](https://store.steampowered.com/app/4000/Garrys_Mod/). Downloaded package identity/SHA и digests выполненного build записаны в evidence выше; сами mutable URLs не служат immutable pin.
