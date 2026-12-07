# Runtime session driver: изолированная source-only интеграция

Дата: 2026-12-07. Исторический record первоначальной root preparation на driver `6b24bb7`; приведённые ниже **104 tests и hashes относятся к этому исходному snapshot**. После P2 repair выполнена новая независимая проверка полного integrated tree `68b67da8e5278f979cbacec1d898335b92aa0932`: Standards **READY**, Spec **READY**, исходный P2 закрыт, актуальные helper suites **108/108 passed**. Точные identities, независимые дополнительные probes и ограничения — в [final review record](2026-12-07-session-driver-review.md). Это source-only approval, не runtime acceptance.

## Исходная версия и ownership

- Чистый main baseline: `6c499e34b5d4fd581b1120f7b55b049428f2a84c`.
- Собственный worktree: `.worktrees/session-driver-integration`, branch `feat/session-driver-integration`, созданный от exact baseline.
- Авторский driver commit: `6b24bb7cb922ca7864ee634ca405831c706532ac`; его parent: `f72f5a9c19a54e00531a365c1e892b4a11afb16b`.
- Механический cherry-pick без конфликтов: `9a56d80e8c0952ddecab608f0acff7482fff0eab`. Перенесён только delta из восьми новых файлов, без истории или других изменений author branch.
- Дополнительно авторизованы только root [package.json](../../package.json), [README.md](../../README.md) и этот integration record. Исходники driver, client/SRCDS/bridge/control/contracts/packages не редактировались.
- Отдельный owner workspace integration работает в другом worktree; его root delta не перенесён. Последующее объединение выполняет coordinator последовательно, с исполнителем для source conflicts. Main merge, push и deploy в этой работе не выполнялись.

Разделение ролей следует [AGENT-ORCHESTRATION](../AGENT-ORCHESTRATION.md): coordinator остаётся без source writes; эта запись и root script принадлежат integration implementer. Самопроверки ниже не заменяют независимый review.

## Что поставляется и что остаётся открытым

[Driver contract](RUNTIME-MANAGER-DRIVER.md) описывает Python stdlib interface `RuntimeDriver`, deterministic adapter и bounded Docker CLI adapter. Source содержит trusted profiles, fresh authorization callbacks, exact container identity, persistent target locks и crash interlocks для неопределённых эффектов. Импорт пакета не обращается к Docker; реальные lifecycle calls требуют отдельно настроенного доверенного окружения и control authorization.

Driver **поставляется в source repository, не в production control image**. По существующему [Dockerfile](../../Dockerfile) финальный stage `control` копирует production dependencies, apps и packages, но не `infra/runtime`. Dockerfile и [Compose](../../compose.yaml) не изменены; socket, новый service, runtime mount или grant не добавлены. Это статический факт рецепта: image build, image inspection и deploy не запускались, новый production image identity не заявляется.

Private control wire, manager packaging/runner, bounded authoritative transport callback, heartbeat/report/finish integration, spool capacity policy и browser manual session остаются будущей работой. [Отключённый entrypoint](../../infra/runtime/manager/__main__.py) намеренно завершает `python3 -B -m manager` из `infra/runtime` с exit `2`; fixture проверяет это поведение. Ручной server session из Task/UI этим tree не реализован; целевой срез описан в [NEXT-RUNTIME-SLICE](NEXT-RUNTIME-SLICE.md).

`running` — наблюдение process lifecycle, а не loaded map или готовность session. Driver возвращает `ready=None`, coverage `server-only`, source attribution `incomplete`; runtime readiness остаётся неизвестной. Source revision и launch digest не создают `SourceSnapshot`, `RuntimeFingerprint` или `DeploymentReceipt`. Immutable project materialization и delivery не реализованы; runtime/delivery proof отсутствует. Исторические игровые результаты bootstrap helpers не переносятся на driver.

## Явная helper-команда

В root scripts добавлена только `test:runtime-helpers`:

```sh
pnpm run test:runtime-helpers
```

Она последовательно выполняет существующие entrypoints, прочитанные до правки:

```sh
python3 -B -m unittest discover -s infra/runtime/client -p 'test_*.py'
python3 -B infra/runtime/srcds/test_guards.py
python3 -B -m unittest discover -s infra/runtime/manager/tests -p 'test_*.py'
```

В script они соединены `&&`: ошибка предыдущего suite прекращает цепочку. Нужен локальный Python 3 на Linux; используются только stdlib, mocks, disposable synthetic files, deterministic adapter и fake executable. Реальный Docker CLI/daemon, Steam, игра и сеть не вызываются. Driver fixtures имеют отдельные timeout/output limits и проверяют reaping собственных fake subprocesses. `-B` отключает запись bytecode.

Все **9 существующих root scripts**, включая `test`, `dev`, `build`, `typecheck`, smoke/browser/Docker и doctor, сохранены буквально. Обычный `pnpm test` не стал требовать Python. Остальные поля manifest, devDependencies, lockfile и workspace config не изменены; новых зависимостей нет.

При проверке `pnpm run test:runtime-helpers` pnpm 12.13.0 неожиданно выполнил автоматическую установку в свежем worktree перед script: **102 reused / 0 downloaded** из локального content store. Отдельный `pnpm install` не вызывался. Это фактически выполненная локальная materialization, которую нельзя описывать как отсутствие любой установки. Tracked dependency/config parity после неё проверена; остальные проверки выполнялись напрямую через Python/Git.

## Выполненные проверки

Проверки выполнялись последовательно, без параллельных suites. Локальные версии: Python `3.14.7`, pnpm `12.13.0`, Node `v26.11.1`; minimum Python/Node этой работой отдельно не проверялся.

| Проверка | Наблюдаемый результат |
| --- | --- |
| `pnpm run test:runtime-helpers`: client unittest discovery | **31/31 passed**, 0.055 s |
| Та же serial chain: SRCDS guard entrypoint | **22/22 passed**, 0.049 s |
| Та же serial chain: driver unittest discovery | **51/51 passed**, 12.165 s |
| Всего Python fixtures в этой проверке | **104/104 passed**; реальные runtime операции отсутствуют |
| `ast.parse` с `python3 -B` | **16/16 files**: все 6 client, 3 SRCDS и 7 driver Python files |
| Root manifest preservation | Все 9 исходных scripts и остальные поля равны exact main; добавлен один helper script |
| Author source parity | Все 8 импортированных файлов и их file modes равны авторскому commit; hashes ниже |
| Reviewed helper source parity | Все 9 client/SRCDS Python files равны exact main |
| Packaging/config parity | Lockfile, workspace config, Dockerfile и Compose byte-identical exact main |
| Authored documentation links | **40 README + 17 integration record** local links существуют |
| Whitespace | `git diff --check` для baseline delta и `git diff --cached --check` passed |
| Allowed paths и artifacts | Ровно 3 authored root/doc paths + 8 mechanical additions; Python bytecode/cache отсутствуют |

Fixture stdout может показывать строки `local_command=docker ...`; это вывод замоканного client helper, не реальный вызов Docker. Driver suite использует копию [fake_docker.py](../../infra/runtime/manager/tests/fake_docker.py) в disposable temporary directory и проверяет lifecycle через public interface. Наличие имени socket в проверяемых argv не открывает socket.

Bash validation не требуется: shell source не изменён. Полный root `pnpm test`, typecheck/build и smoke/browser/Docker tests не запускались: TypeScript/build source не менялся, а runtime/image/network операции находятся за пределами этого задания. Финальный local commit SHA и clean status передаются coordinator отдельно; эта запись не может содержать собственный commit SHA.

## Паритет импортированного delta

SHA-256 вычислены по файлам integration worktree и сравнены byte-for-byte с Git blobs авторского commit `6b24bb7cb922ca7864ee634ca405831c706532ac`:

| Файл | SHA-256 |
| --- | --- |
| [Driver contract](RUNTIME-MANAGER-DRIVER.md) | `b5acaa688a0928b69eec319da5e59b0e40b85a80aacd0c83e172b6f2bd278e4a` |
| [manager/__init__.py](../../infra/runtime/manager/__init__.py) | `edc849954ae1e25eda62f50bd7adfd7d895d3c80a9dff1619cf4f93a373a68af` |
| [manager/__main__.py](../../infra/runtime/manager/__main__.py) | `0234f4dda6ed6d499b0190cba050eb3e7f2a31351c17e48e6629e011b65ad63f` |
| [deterministic.py](../../infra/runtime/manager/deterministic.py) | `b8f57de77b3ffdb69a7cebe0fda1a088b6b0e5370c41d4ea4d382fc70d995073` |
| [docker_adapter.py](../../infra/runtime/manager/docker_adapter.py) | `f7c1a151e77007cb3f719796f13cc1e45136e9dd2a44850f5cf6c12c8806fb18` |
| [driver.py](../../infra/runtime/manager/driver.py) | `32e882872a933f20950c70ca7e300851228d311b7edea28d9f5abd31782987f7` |
| [fake_docker.py](../../infra/runtime/manager/tests/fake_docker.py) | `dfb8ef1576f529cf0435b505fd52143d1a503924aa6c7094f7d27c0d04e07c24` |
| [test_driver.py](../../infra/runtime/manager/tests/test_driver.py) | `8c4dc7ed60d1b5a7a9802f260bcc8a86779d733f8fe9b64ea5ca82b7c645d7a7` |

## Не выполнялось и условия дальнейшей интеграции

Docker daemon/game/Steam/account/doctor/probes/image build/volumes/network/runtime operations не выполнялись. Protected live `vibemod-control-1` и `artex-pg` этой работой не инспектировались и не изменялись; реальные runtime resources и исторические spools не затрагивались. Синтетические files/processes не являются native evidence. S-02, client realm, loaded map, bridge heartbeat, Lua assertions, capture/GPU, game input и delivery этой работой не проверены.

Финальные независимые Standards/Spec source verdicts получены после repair и привязаны к `68b67da8e5278f979cbacec1d898335b92aa0932` в [review record](2026-12-07-session-driver-review.md). Workspace/root delta остаётся отдельно; его последующее объединение требует новой combined-tree проверки. Настоящий runner допускается только после заморозки private control wire и отдельной проверки packaging/grants. Эта source-only интеграция не завершает manual session, M0 или deployment; Git publication — отдельное действие coordinator.
