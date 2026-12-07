# Runtime session driver: независимая проверка

Дата: 2026-12-07. **Финальная source-only проверка: Standards READY, Spec READY; исходный P2 закрыт.** Обе независимые reviewer sessions проверили exact integrated snapshot `68b67da8e5278f979cbacec1d898335b92aa0932` относительно published baseline `6c499e34b5d4fd581b1120f7b55b049428f2a84c`. Runtime/manual-session/delivery acceptance остаётся неполной. Эта завершающая правка README и двух evidence records меняет только документацию, не source, tests, interface или packaging.

## Идентичности

- Published baseline: `6c499e34b5d4fd581b1120f7b55b049428f2a84c`.
- Первоначальный author driver: `6b24bb7cb922ca7864ee634ca405831c706532ac`, parent `f72f5a9c19a54e00531a365c1e892b4a11afb16b`.
- Первоначальные независимые reviews использовали точный `git diff f72f5a9c19a54e00531a365c1e892b4a11afb16b...HEAD` на detached snapshot `6b24bb7`: один commit, восемь новых файлов, 1794 добавленных строки.
- Механический перенос driver на published baseline: `9a56d80e8c0952ddecab608f0acff7482fff0eab`.
- Root integration preparation: `963d19cbb5bc9cec97c6ea11d226a21ed9238429`. Source driver не менялся; добавлены helper-test command и документация. Подробнее — [integration record](2026-12-07-session-driver-integration.md).

## Первоначальные две оси

| Ось | Snapshot | Verdict | Замечания |
| --- | --- | --- | --- |
| Standards, отдельная reviewer session | `6b24bb7` | READY | 0 подтверждённых нарушений documented standards и material smell findings |
| Spec, отдельная reviewer session | `6b24bb7` | CHANGES REQUIRED | 1 P2: повторное создание известного завершённого поколения |

Standards независимо воспроизвёл 51/51 driver fixtures, 22/22 неизменённых SRCDS guards и AST parse 10 файлов; frozen worktree остался чистым. Проверялись AGENTS, architecture/module/interface rules, разделение ролей и evidence conventions. Spec не подменяется Standards.

Spec независимо воспроизвёл те же 51+22 suites и AST10. Дефект подтверждён через обе adapter implementation: deterministic и реальные inert subprocesses DockerAdapter, без обращения к Docker daemon. Последовательность: start claim C с точным ID A → stop A → отдельно разрешённый retire A → новый RuntimeDriver с теми же persistent locks → start C с явно переданной старой identity A. Неправильный результат: новый контейнер B становится running при прежних job/attempt/fence/session/instance и launch digest. Известная identity была передана; это не ошибка вызывающего, забывшего proof. Fresh authorization продолжает выполняться: finding касается identity/lifecycle, а не обхода grant.

Механизм находился в первоначальном `driver.py:524–529`: absent-state ветка вызывала create, игнорируя сохранённую observation identity. Это нарушало [driver contract](RUNTIME-MANAGER-DRIVER.md), запрещающий restart exited generation и требующий свежей session/instance. До исправления старый exited-state guard защищал только оставленный stopped container.

Spec дополнительно выполнил десять public-interface probes, четыре независимо написанных process-limit режима и SIGKILL после exact-ID removal до очистки journal. Проверялись реальные flock/process-death recovery, delayed create/start, stale grants, separate retirement authorization, malformed state/JSON, hardlink/FIFO/mode rejection, output/time bounds, descendant termination и сохранение interlocks. Две ошибки reviewer harness были исправлены и сохранены отдельно: kill-sensitive multiprocessing Event заменён private OS pipe; race проверки сразу после SIGKILL заменён bounded pidfd notification. Они не признаны дефектами driver. Все reviewer jobs были собраны; работающих probe processes не осталось.

Подробные локальные reports и raw evidence сохранены в ignored verification roots `review-session-driver-standards` и `review-session-driver-spec`; они не входят в source package. Проверяющие не меняли source, main, зависимости или исторические spools.

## Исправление и окончательная проверка

Первая fix session завершилась до правок; read-back подтвердил чистый author worktree на `6b24bb7`. Replacement implementer завершил scoped repair commit `d55ab3b684e98f4057d0f316b63f6fb553060dab` с чистым worktree. Две production-строки возвращают absent observation с известной точной identity до create/start. Caller по-прежнему обязан повторно передавать каждую известную identity; interface и journal не изменены. Дополнительно исправлена локальная ссылка на manager directory.

Два shared public regression cases выполняются через обе adapter implementation: stopped+retired exact ID и известный created ID, удалённый внешней fixture до первого запуска. Повторные fresh RuntimeDriver используют тот же persistent lock directory; старый exact ID не заменяется. Проверяется и разрешённый fresh session/instance claim. Baseline 51/51 passed; RED дал 4/4 ожидаемых failures, GREEN — 4/4 passed. Автор зафиксировал full manager discovery **55/55 passed**, неизменённые SRCDS guards **22/22**, AST10 и diff checks; tested hashes соответствуют commit. Это implementation evidence, ещё не независимый closure verdict.

Координатор механически перенёс неизменённый fix как `8c06d08` поверх `963d19c`. Интегратор root preparation прервался после создания своего commit; координатор прочитал существующий commit и report, сохранив source и результаты. Source coordinator не исправлял. Прежние counts 104/AST16 в integration record относятся к исходному `6b24bb7` и не выдаются за повторный прогон исправленного tree.

## Финальные независимые оси

Проверенный immutable HEAD — `68b67da8e5278f979cbacec1d898335b92aa0932`; baseline и merge-base — `6c499e34b5d4fd581b1120f7b55b049428f2a84c`. Обе sessions заново прочитали полный `git diff 6c499e34b5d4fd581b1120f7b55b049428f2a84c...HEAD`: **12 файлов, +1992/-1**, commits `9a56d80`, `963d19c`, `8c06d08`, `68b67da`. Прежние verdicts автоматически не переносились. Первоначальные pending/draft формулировки в этом snapshot не объявляли approval заранее; текущая документационная правка записывает полученный результат.

| Ось | Verdict на `68b67da` | Подтверждённые findings |
| --- | --- | --- |
| Standards, независимая финальная session | **READY** | P1 **0**, P2 **0**, P3 **0**; documented-standard/material-smell findings **0** |
| Spec, отдельная независимая финальная session | **READY** | P1 **0**, P2 **0**, P3 **0**; исходный P2 **CLOSED** |

Spec независимо написал public-interface probes, сохраняя известную exact identity и persistent locks при повторном создании driver/adapter. Четыре retired/destroyed replay cases дали **4/4 ожидаемых failures** на исходных exact Git blobs `6b24bb7` и **4/4 passed** на финальном source через обе adapter implementation. После retirement/внешнего удаления старый ID остаётся absent без второго create/start; новая session/instance допускается. Отдельные probes проверили journal-recovered известный ID после прерывания manager, running idempotence, persistent inode, retained unknown create/start, literal-True/stale grants, separate retirement authorization и сохранность reused-name collision. Полный независимый дополнительный набор — **14/14 passed**.

Обе оси независимо и последовательно выполнили текущие public suites с Python `3.14.7`, `-B`, без pnpm/install или Docker daemon:

| Проверка | Standards | Spec |
| --- | --- | --- |
| Client helper fixtures | **31/31 passed** | **31/31 passed** |
| SRCDS guards | **22/22 passed** | **22/22 passed** |
| Driver fixtures, обе adapter implementation | **55/55 passed** | **55/55 passed** |
| Текущий helper total | **108/108 passed** | **108/108 passed** |
| Python AST | **16/16** | **16/16** |
| Паритет repair source | **8/8 paths и Git modes** равны exact `d55ab3b` | **8/8 paths и Git modes** равны exact `d55ab3b` |
| Local documentation links до этой завершающей правки | **64/64** | **64/64** |
| Final source status / diff checks | **clean / passed** | **clean / passed** |

Каждая ось подтвердила сохранность девяти прежних root scripts и остальных manifest fields/dependencies, lockfile/workspace config/Dockerfile/Compose и девяти существующих client/SRCDS Python files относительно baseline. Disabled runner по-прежнему не реализует manual session; production control image не включает driver. Исторические **104** tests в [initial integration record](2026-12-07-session-driver-integration.md) не выдаются за актуальные **108**.

Подробные reports и raw evidence лежат в ignored локальных directories `.vibemod/verification/review-session-driver-final-standards/` (`report.md`, suite/static results, exact diff) и `.vibemod/verification/review-session-driver-final-spec/` (`SPEC-REVIEW.md`, independently authored probes, RED/GREEN logs, identity/check results, exact diff). Они не входят в публикуемый source package; этот record сохраняет проверенные identities, outcomes и limits. Reviewer source не меняли; их jobs завершены. Git publication/deployment не являются результатами этих reviews.

## Область и не выполненные проверки

Это Python stdlib lifecycle source module. Отдельная root command запускает helper fixtures; [disabled runner](../../infra/runtime/manager/__main__.py) не подключён к control. Private Unix transport mapper, packaging manager, watchdog/deadline enforcement, bounded spool capacity policy и browser manual session этим tree не реализованы. Нет model API, gameplay, client realm или принятия S-02.

Actual Docker/game/SRCDS/Steam/account/host-doctor/build/download/volume operations в этих source reviews не выполнялись. Inert executable и real temporary files/processes — синтетическое/static evidence. Нельзя выводить из них loaded map, server heartbeat, Lua assertion, readiness, immutable SourceSnapshot delivery, RuntimeFingerprint, DeploymentReceipt или client/M0 completion. Production control image в этой интеграции не перестраивался и не развёртывался.

Protected live control и PostgreSQL не изменялись. Координатор отдельно подтвердил прежние container IDs/StartedAt/restart counts и HTTP health control; это сохранность существующего сервиса, не проверка нового driver. Publication и deployment остаются разными действиями.
