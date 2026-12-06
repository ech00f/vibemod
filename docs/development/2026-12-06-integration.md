# Проверка первого интегрированного среза

Измерено **2026-12-06 UTC**, финальная host-проверка: `2026-12-06T22:18:16Z`. Это Tasks/control/UI/read-only diagnostics и static GLua; не игровая приёмка.

Рабочее дерево: `.worktrees/integration`, branch `feat/local-task-workspace`. Исходный integration HEAD `d258a21`; baseline `30e746418dd0a6288bdcc9c21458aff4bc7f2e24`. Перед работой integration source был чистым. Lead позже обновлял только свой `AGENTS.md`; этот файл исключён из integration commit.

| Входной commit | Integration commit |
| --- | --- |
| Control `cada29d` | `3331646` |
| Runtime `a313b08` | `e429c71` |
| GLua bridge `0e0dcfa` | `d258a21` |
| Web `66b10fc28578ed22e8d7db0535c46b3c9346cc68` | `bf70c3e` |

Web cherry-pick выполнен последовательно до source integration. Итоговые исправления находятся в том же commit, что этот отчёт; push/merge/main здесь не выполнялись.

## Исправления интеграции

- Docker CMD запускает `apps/control/dist/main.js`; `index.js` — library export. Production сохраняет workspace symlinks и dist contracts/runtime/web.
- Control объявляет runtime dependency; dynamic import проверяется по настоящим shared types. Временный fallback отсутствующего workspace удалён; missing/unbuilt module остаётся 503, прочие ошибки не превращаются в успешную диагностику.
- Root dev/test/typecheck собирают contracts → runtime перед потребителями. Runtime tests входят в strict typecheck с реальными contracts.
- Полный root install объединяет все пять manifests/lock. pnpm 12 требует `allowBuilds: { esbuild: true }`; прежний `onlyBuiltDependencies` приводил к ignored-build failure.
- `pnpm run doctor` явно вызывает runtime script через `run doctor`: встроенная `pnpm doctor` проверяет сам package manager и не является runtime report. CLI smoke защищает JSON shape и реальный exit contract.
- UI использует bounded страницы по 100 с «Ещё проекты»/«Ещё задачи», отдельным cursor и закреплением выбранной записи. Additive `GET /api/projects/:id` восстанавливает URL selection одним lookup; existing task detail даёт аналогичный путь для Task. Поиск/счётчики до полной загрузки явно частичные.
- URL не переписывается до bootstrap. 404 только выбранной Task сохраняет успешно загруженный список; detail показывает свой 404 и «К списку» восстанавливает workspace. Transport/server errors продолжают отображаться.
- Runtime button имеет явный accessible name на 390px. Lifecycle совпадает с control: draft/clarifying/queued могут pause, archive разрешён cancelled/failed/completed, accepted не архивируется; очередь не создаёт running/completed.

## Воспроизводимые проверки

Host: Node `v26.11.1`, pnpm `12.13.0`, Chromium `154.0.8037.97` (Arch Linux). Все команды ниже прошли; исключение — ожидаемый doctor exit `1`.

| Команда | Результат |
| --- | --- |
| `pnpm install` | PASS, общий lockfile обновлён; esbuild allowance исправлен после первого отказа |
| `pnpm install --frozen-lockfile` | PASS после всех manifest changes |
| `pnpm build` | PASS, contracts/runtime/control/web |
| `pnpm typecheck` | PASS, в том числе runtime source/tests с фактическими contracts |
| `pnpm test` | **38/38 PASS**: contracts 1, runtime 13, web 13, control 11 |
| `node scripts/smoke-control.mjs` (`pnpm test:smoke` пересобирает сначала) | PASS: built CLI, HTML/JS/404 assets, session, project/task/message, stale409 CAS, draft/queued pause/resume, SQLite restart, fresh session, настоящий runtime import, root doctor JSON/exit, clean SIGTERM |
| `node scripts/smoke-pagination.mjs` (`pnpm test:browser`) | PASS: real Chromium, 101 projects +101 tasks, pages/search, URL/reload, missing-task 404/list/back recovery, 390px computed accessible name и открытие native diagnostics dialog |
| `pnpm dev` + реальный HTTP через `http://127.0.0.1:4311` | PASS: contracts/runtime builds, control4310/Vite4311, bootstrap cookie, same-origin POST и runtime API через `changeOrigin: true`; watchers остановлены |
| `docker compose config --quiet` | PASS |
| `pnpm test:docker` | PASS: actual Node24 build + nonroot/read-only HTTP/runtime/SQLite volume restart smoke |
| `lua5.1 examples/bridge-smoke/protocol_checks.lua` | **170/170 PASS**, pure protocol/buffer checks |
| `luac5.1 -p bridge/vibemod_dev/lua/autorun/vibemod_dev.lua bridge/vibemod_dev/lua/vibemod_dev/sh_protocol.lua bridge/vibemod_dev/lua/vibemod_dev/sv_bridge.lua bridge/vibemod_dev/lua/vibemod_dev/cl_bridge.lua examples/bridge-smoke/protocol_checks.lua` | PASS, стандартный Lua parse |
| `git diff --check` | PASS |

Browser regression сначала воспроизвёл каждый исправленный дефект: URL выбирал чужой проект после 100 записей; mobile button терял имя; selected-task 404 удалял валидный sidebar. На финальном product bundle `index-CA7ihXc0.js` все эти проверки зелёные. Lead отдельно подтвердил independent browser **30/30 PASS**, `2026-12-06T22:15:05Z–22:15:23Z`: raw report start/end соответствуют тому же CA7 bundle, SHA256 `d4101e866fe1378442f3ae394e12b43acd6abe602f7abd507b65312a9d4efd60`. Его сценарий включал 101 project/102 tasks и создание 103-й через UI, explicit409 recovery, actual Node restart, mobile/404 recovery, отсутствие внешних запросов и JS exceptions. Raw artifacts сохраняет lead отдельно в ignored verification data основного worktree; pinned final source review остаётся за lead.

Root doctor sample `2026-12-06T22:18:16.408Z`: context `host`, exit **1**; native launchers 4000/4020 `missing`, app4020 `unknown`, graphics context/game readiness `unknown`. Никакого install/login/game launch нет; подробности исходных marker observations — [runtime baseline](2026-12-06-runtime-baseline.md).

## Docker identity и teardown

- Измеренный base: `node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f`; фактический Node **v24.23.0**. Corepack и pnpm12 install/build работают в этом образе.
- Проверенный product image: `vibemod-control:integration`, ID `sha256:b7d93c144597429bfdb75e2c8b84fc5aa0e95d2bdd9519eb81f597a7b7749428`, reported size `369870626` bytes; web bundle `index-CA7ihXc0.js`.
- Smoke использует UID1000, read-only rootfs, limited tmpfs/CPU/RAM/pids, dropped capabilities, no-new-privileges и отдельный labelled volume. Control отдаёт web; runtime workspace/dist успешно импортируются. Diagnostics наблюдают `container`: Docker CLI/socket/DRM/display/Steam missing, host daemon/graphics/game unknown. После restart сохраняются Task/message/version и pause history, browser session требуется заново.
- Все собственные probe processes, containers и volumes остановлены/удалены. На loopback4310/4311/4312 listener не оставлен; temporary dev SQLite/WAL/SHM удалены только после проверки, что содержат один собственный smoke project. Image/build cache остаются локально. Игровые установки, external storage и `artex-pg` не менялись.
- Preflight `docker system df` выявил существующий daemon storage error: missing rw snapshot container `04a9b73d50ad…`. Он не препятствовал VibeMod builds/smoke; чужие containers/storage не исправлялись и не удалялись.

## Оставшиеся границы

GLua addon не проверен в GMod/SRCDS: realm hooks/net/spool/refresh, client frame, GPU/display context и game readiness **NOT RUN**. Executor/intent engine/agents/reviews/acceptance/Git delivery из UI отсутствуют; queued не считается исполнением. UI policy пока дублирует control eligibility: sharing через browser-safe contracts оставлен отдельным nonblocking refactor, lifecycle здесь проверен. Цели игровых spikes и resource budget этим срезом не закрыты.
