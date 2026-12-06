# ARTEX → VibeMod: роли, передачи, память и проверки

Срез: **2026-12-06 UTC**. Изучен `BaaRai/ARTEX`, `main`, SHA **`b84e6695e1f28c69d6a23b1c80b7c6139680734a`**, commit от `2026-12-06T20:46:19Z`: [official API][api], [commit][rev], [полное дерево][tree]. README определяет repository как community continuation исходного ARTEX; выводы относятся к данному срезу ([README:1164–1166][origin]).

Метод: GitHub official API и raw на закреплённом SHA; README сопоставлен с фактическими source paths. Зависимости не устанавливались, чужой код не запускался; это статическое исследование, не измерение качества/ресурсов. Предметные операции ARTEX не переносятся.

**Вывод:** полезный образец — orchestration → intent queue → workers → запись наблюдений в граф → новое планирование. Обязательной цепочки implementer → независимый reviewer → human acceptance → Git не подтверждено: engine запускает planner и workers, последний доказанный goal автоматически завершает task ([engine.go:1000–1006][start], [tools.go:1739–1755][finish]).

## Реальные роли

| Роль | Ответственность и полномочия |
| --- | --- |
| `auto` | Межзадачный оператор: `spawn_task`, наблюдение, pause/hints/goals/constraints, управление skills/custom tools/MCP. Prompt требует немедленного task с `seed_first_intent=true`. Нет SDK file/shell/WebFetch и Skill/MCP execution; управление конфигурацией — отдельная capability ([promptcatalog.go:13–33][auto], [chat.go:89–128][autotools], [assembly.go:47–55][augment]). |
| `mainagent` | Интерфейс человека **внутри task**: читает граф/findings/traces, пишет hints/goals/constraints, прямо добавляет приоритетный intent, вызывает `steer_work`. В base нет SDK file/shell/direct HTTP. Есть частный prompt-вопрос о регистрации нового goal, общего clarification gate перед любой работой нет ([mainagent.go:90–146][main]). |
| `goals` | Выделенная декомпозиция конечных результатов и явных ограничений: `set_goals`, `set_constraints`, при наличии store `add_task_scope`; ограниченная отдельная session, не исполнитель/reviewer ([goals.go:21–48][goalprompt], [goals.go:153–195][goaltools]). |
| `planner` | Читает ситуацию, выдаёт intents, оценивает goals, умеет `kill_work`/`steer_work`. **Получает Write/Edit/MultiEdit/Bash и WebFetch**, несмотря на prompt «planner, not executor». File tools ограничены run directory: подтверждена способность писать файлы/скрипты, не редактирование source repository самого ARTEX ([planner.go:615–671][plantools], [tools.go:2899–2926][planops], [filetools.go:33–58][filetools]). |
| `worker` | Reusable slot `work#N` выполняет один claimed intent и записывает facts/assets/findings. Есть Read/Write/Edit/LS/Bash/Sleep, нет MultiEdit/Glob/Grep; `add_intent` в default WorkerTools отсутствует. Session привязана к intent, не к slot ([engine.go:1335–1396][workerloop], [worker.go:594–646][workerbase], [tools_insert.go:713–760][workerops], [worker.go:107–113][sessionid]). |
| `reporter` | Автоматический trigger после `report_finding`: читает evidence/traces и сохраняет Markdown report. Это автор отчёта, **не независимый reviewer**; seed допускает до пяти параллельных report sessions ([orchestration.go:969–1013][reporter]). |
| `retester` | Отдельная conversation для одного существующего finding; **ручной запуск** из finding details. Verdict `reproduced/fixed/inconclusive`, результат хранится отдельно; completed `fixed` меняет статус finding. Не обязательная стадия engine ([finding_retests.go:61–139][reteststart], [finding_retests.go:194–240][retestseed], [agent/retester.go:3–15][retestprompt]). |

Есть также `pentest` — отдельный solo planner/executor с самопроверкой — и custom chat agents. Они не добавляют обязательный независимый review в task engine ([promptcatalog.go:35–40][solo], [chat.go:89–128][autotools]). Описаны code defaults; изменённые prompts/bindings живого deployment не исследовались.

«Boss/master» следует раскрывать через реальные роли: Auto, task-local mainagent и planner различаются. Отсутствие built-in shell у mainagent описывает base, не произвольно расширенную конфигурацию: `AugmentTools` добавляет назначенные MCP/skills/host/custom tools и применяет DB bindings ([agent/assembly.go:59–93][resolve], [server/assembly.go:47–155][augment], [server/orchestration.go:43–84][hosttools]).

## README claim → code → граница подтверждения

| README claim | Подтверждение source | Отсутствует / не подтверждено / уточнение |
| --- | --- | --- |
| Planner — «sole intent generator» ([README:1091–1095][readroles]) | `add_intent` planner, Auto seed, direct inject mainagent ([planops], [auto], [main]). | «Единственный» — только штатное автономное планирование, не все пути создания intent. |
| Event-driven closed loop ([README:188–217][readloop]) | Один planner loop, N worker goroutines; debounce notify, heartbeat; worker completion → `NotifyDone` ([start], [wake], [workerend]). | Worker slot обслуживает последовательность sessions, не отдельного постоянно живущего teammate на каждый intent. |
| Durable todolist across wake-ups ([README:220–229][readmemory]) | `map[int64]*TodoStore`, один store в новых rounds ([todos], [plansession]). | Подтверждено между wake-ups объекта; восстановления TodoStore после process restart не видно. Transcript persistence этому не равна. |
| Общая worker memory / traces ([README:226–229][readmemory]) | Worker получает search/get traces + node detail; summary → step IDs → full detail, read-only связанные tasks ([workerops], [traces]). | Упомянутый README `list_worker_traces` явно **не выдаётся worker по умолчанию**. Общая память не означает общий LLM context. |
| Два связанных графа ([README:150–158][readgraphs]) | Assets upsert/dedup; per-exploration nodes/edges и anchors; lineage записывается программно ([assets], [graph], [intent]). | Единый GMod memory graph с тематическими tabs этим не реализован. |
| Verified finding требует proof/quotes ([README:276–279][readevidence]) | `prove_goal`: task-local provenance, recorded activity/quotes для facts, bound traffic proof для findings ([proof]). | Provenance не доказывает семантическую истинность. Completed retest `reproduced/fixed` тоже повышает verification status; retest writer проверяет verdict и непустые summary/evidence ([retestdb]). Label `verified` не универсальный machine proof. |
| Dedicated retest loop ([README:283–285][readevidence]) | Manual endpoint + отдельная session + verdict; failed/cancelled run не становится успешным retest ([reteststart], [retestdb]). | Нет обязательного reviewer после каждого worker/перед завершением task; reporter его не заменяет. |
| Approvals, scope, budgets ([README:291–319][readgates]) | Hook guards, task/intent budgets, claim gating/settlement ([guard], [budget], [settle]). | `ModeBypass` SDK не отменяет hooks. Planner/mainagent: built-in deny + target gate, без обычных user intercept rules/fallback judge; persistence tools проверяются отдельно ([main], [plantools], [guard]). |
| Self-hosted UI + модели ([README:39–42][readintro]) | Go/embedded Next.js/PostgreSQL; container-required engine отказывается стартовать без runner ([README:1126–1133][readarch], [engine.go:940–967][sandbox]). | Это не подтверждение GMod client/SRCDS, полноценной IDE или экономичности; расширения допускают внешние MCP/search ([augment], [main]). |
| Human acceptance / commit / push | В разобранных engine/domain/orchestration toolsets такой протокол не обнаружен; goal judgment переводит task в `done` и отменяет running workers ([finish], [taskdone], [planops], [hosttools]). | README такой lifecycle не заявляет. `git push` там — пример argv approval rule, не delivery implementation ([README:291–297][readgates]). |

## Scheduling, handoffs, память, recovery

- **Очередь:** `ReadyFrontier` берёт `open` с наступившим `not_before`, сортирует `priority DESC, id ASC`; engine пробует первые 20. Claim — атомарный условный UPDATE с новым token ([intent_schedule.go:8–58][schedule], [engine.go:1768–1775][claimnext], [exploration.go:1399–1416][claim]).
- **Handoff:** intent несёт summary/assets/priority/schedule и capability metadata; `parent_ids` принимают существующие fact/finding, формируют lineage. Назначение и anchored assets закреплены в system prompt worker; bounded `get_intent_context`/`node_detail` догружают evidence. Последовательную цепочку planner ведёт по facts/todos; это не готовый patch/integration DAG ([tools.go:1367–1476][intent], [workerbase], [intent_context.go:12–68][intentcontext], [planner.go:517–522][serial]).
- **Связь:** основной обмен — graph/activity/traces + notify. `steer_work` кладёт сообщение в in-memory FIFO; перед следующим tool call hook возвращает steering вместо выполнения этого вызова. Полная conversation между ролями не пересылается ([traces], [engine.go:655–679][steer], [engine.go:742–753][steerhook]).
- **Artifacts/context:** `tasks/<taskID>/i<intentID>`, для mainagent/planner — `tasks/<taskID>/main`. Большой tool output сохраняется на диске с pointer; transcript отдельный на intent, rerun восстанавливает его, повреждение блокирует run. Это не Git worktrees или evidence identity по source tree ([worker.go:351–418][artifacts], [worker.go:748–817][resume]).
- **Долгая память:** compactor сворачивает cold nodes в summaries со source node IDs; детерминированные lessons происходят из findings/retests и retract/retire при изменении оснований. Selection scoped/bounded, injection opt-in: `off/shadow/inject`, не самостоятельное переписывание prompt ([compaction.go:555–596][compact], [db/lessons.go:134–170][lessoncode], [docs/rsi-lessons.md:12–24,79–117][lessonmodes]).
- **Остановка:** normal → `done`, ошибка → `blocked`, time/turn exhaustion → `exhausted`, kill → `stopped`; pause/loop guards — отдельные ветки. Model errors имеют ограниченный retry/backoff; повторные tool failures могут привести к paused/operator handoff. Эти статусы не равны independent acceptance ([engine.go:1497–1516][retry], [engine.go:1565–1686][workerend]).
- **Recovery:** heartbeat 15 секунд, TTL 90; sweep возвращает только просроченные `running` в `open`, token проверяется при heartbeat/settlement. Task registry восстанавливается из PostgreSQL; retests при restart становятся `stopped` и требуют нового запуска. Exactly-once для произвольных side effects этим не обещан ([exploration.go:22–38][ttl], [exploration.go:385–407][reclaim], [exploration.go:1443–1496][fence], [manager.go:1470–1503][load], [finding_retests.go:296–298][retestrecover]).
- **Ресурсы:** task/intent token/turn budgets опциональны: unset/0/invalid = unlimited. Лимит → drain/write-back, финальный planner без новых intents, `done` либо `timeout`; hard ceiling может исключить последний LLM call. Spend восстанавливается из `llm_usage`, estimates начинают с defaults; это не измеренный GMod resource profile ([budget], [settle], [engine_budget.go:14–49][budgetrestore]).

## Mapping к VibeMod — предложение, не реализация

Основание — [требования владельца](../REQUIREMENTS.md), особенно R-02–R-10, R-12–R-18. ARTEX permalinks ниже показывают аналог или точку отличия, не существование механизма VibeMod.

| ARTEX → VibeMod | Сохраняем / сознательно меняем |
| --- | --- |
| Auto/mainagent → coordinator | Общий вход, наблюдение, делегирование. **Сначала уточнения и acceptance criteria**, затем автономное выполнение; немедленный Auto seed не переносим ([auto], [main]). |
| Planner → planning capability coordinator | План/очередь/полнота, но весь coordinator путь **без source writes, arbitrary shell/eval и custom/MCP обхода**. Typed read/delegate/review/delivery строже ARTEX planner с Write/Bash ([plantools], [resolve]). |
| Worker → implementer | Scoped intent, baseline/result tree, patch и check artifacts; отдельный worktree. Source, конфликты и интеграцию пишет implementer/integration implementer. ARTEX run directory — аналог организации, не готовая Git isolation ([workerops], [artifacts]). |
| Retester → mandatory independent reviewer | Отдельная от автора patch session, каждый критерий и повторный review после исправлений. Сначала compile/Lua errors, client/server state assertions, затем on-demand кадры; verdict на source/runtime identity. У ARTEX manual retester, поэтому обязательность — **наше добавление** ([retestprompt], [retestdb]). |
| Reporter → итог с evidence | Coordinator показывает критерии, ограничения, диагностику/кадры; отдельный reviewer проверяет **совместный tree** после интеграции. Report writer ARTEX не выдаём за combined-tree проверку ([reporter], [proof]). |
| Assets + exploration → общая project memory | Различаем «что известно» и «что/на чём проверено», даём общие IDs/backlinks и tabs: заметки, код, решения, проверки, история. GMod files/symbols/realm/hooks/net channels/ConVars/scenarios/evidence; revision/provenance/stale applicability обязательны ([readgraphs], [graph], [lessoncode]). |
| Goals met → human acceptance → Git | Review success даёт `awaiting_acceptance`, а не автоматический final `done`. Человек принимает integrated snapshot; coordinator вызывает typed local commit и optional push выбранного remote. Acceptance/commit receipts и retry push без второго commit — **добавления VibeMod** ([finish], [taskdone], [hosttools]). |
| Runner/N slots → экономный local runtime | Docker Linux control/исполнители + один leased Linux client/SRCDS стенд on demand; малая concurrency, implementer/reviewer могут идти последовательно одной API-моделью. Роль не требует постоянно живущего контейнера; внешний inference только model API ([start], [sandbox], [budget]). |
| ARTEX UI/интеграции → web IDE | Локальные editor/diff, tasks, graph tabs, кадры, errors/state checks; memory/artifacts/search/queue локальны. Внешние search/MCP/services не наследуем; optional Git push — явно настроенный канал доставки ([readarch], [augment], [hosttools]). |
| Transcript/lease → durable checkpoint | Хранить цель, ответы, plan revision, tree/runtime identities, tasks/reviews/evidence/delivery receipts; resume сверяет runtime generations и применимость verdict. In-memory todos/steering ARTEX недостаточны ([todos], [resume], [steer], [reclaim]). |

## Лицензия и применимость

Repository содержит **GNU AGPL v3**; §5 задаёт условия передачи modified source, §13 — предложение Corresponding Source пользователям модифицированной программы при удалённом сетевом взаимодействии ([LICENSE:1–6][licensehead], [LICENSE:196–218][license], [LICENSE:540–551][networklicense]). README отдельно объявляет usage terms maintainers, их не смешиваем с LICENSE ([README:1181–1195][licreadme]). Norma закреплена отдельно: `replace` на `BaaRai/Norma v0.4.13` ([go.mod:1–6,83][gomod]). Записка не принимает решения копировать код, о совместимости лицензий или лицензии VibeMod.

[api]: https://api.github.com/repos/BaaRai/ARTEX/commits/b84e6695e1f28c69d6a23b1c80b7c6139680734a
[rev]: https://github.com/BaaRai/ARTEX/commit/b84e6695e1f28c69d6a23b1c80b7c6139680734a
[tree]: https://api.github.com/repos/BaaRai/ARTEX/git/trees/b84e6695e1f28c69d6a23b1c80b7c6139680734a?recursive=1
[origin]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L1164-L1166
[start]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1000-L1006
[finish]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/tools.go#L1739-L1755
[auto]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/promptcatalog.go#L13-L33
[solo]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/promptcatalog.go#L35-L40
[autotools]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/chat.go#L89-L128
[augment]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/assembly.go#L47-L155
[main]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/mainagent.go#L90-L146
[goalprompt]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/goals.go#L21-L48
[goaltools]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/goals.go#L153-L195
[plantools]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/planner.go#L615-L671
[planops]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/tools.go#L2899-L2926
[filetools]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/filetools.go#L33-L58
[workerloop]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1335-L1396
[workerbase]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/worker.go#L594-L646
[workerops]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/tools_insert.go#L713-L760
[sessionid]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/worker.go#L107-L113
[reporter]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/orchestration.go#L969-L1013
[reteststart]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/finding_retests.go#L61-L139
[retestseed]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/finding_retests.go#L194-L240
[retestprompt]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/retester.go#L3-L15
[resolve]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/assembly.go#L59-L93
[hosttools]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/orchestration.go#L43-L84
[readroles]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L1091-L1095
[readloop]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L188-L217
[wake]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1068-L1115
[workerend]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1565-L1686
[readmemory]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L220-L229
[todos]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/planner.go#L60-L138
[plansession]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/planner.go#L687-L738
[traces]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/tools.go#L2690-L2838
[readgraphs]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L150-L158
[assets]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/assets.go#L278-L315
[graph]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/exploration.go#L227-L338
[intent]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/tools.go#L1367-L1476
[readevidence]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L276-L285
[proof]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/tools.go#L1607-L1759
[retestdb]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/finding_retests.go#L199-L293
[readgates]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L291-L319
[guard]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/guard/guard.go#L142-L184
[budget]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/budget.go#L29-L102
[settle]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine_timeout.go#L238-L320
[readintro]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L39-L42
[readarch]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L1126-L1133
[sandbox]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L940-L967
[taskdone]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1222-L1231
[schedule]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/intent_schedule.go#L8-L58
[claimnext]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1768-L1775
[claim]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/exploration.go#L1399-L1416
[intentcontext]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/intent_context.go#L12-L68
[serial]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/planner.go#L517-L522
[steer]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L655-L679
[steerhook]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L742-L753
[artifacts]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/worker.go#L351-L418
[resume]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/worker.go#L748-L817
[compact]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/agent/compaction.go#L555-L596
[lessoncode]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/lessons.go#L134-L170
[lessonmodes]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/docs/rsi-lessons.md#L12-L117
[retry]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine.go#L1497-L1516
[ttl]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/exploration.go#L22-L38
[reclaim]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/exploration.go#L385-L407
[fence]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/exploration.go#L1443-L1496
[load]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/manager.go#L1470-L1503
[retestrecover]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/db/finding_retests.go#L296-L298
[budgetrestore]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/server/engine_budget.go#L14-L49
[licensehead]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/LICENSE#L1-L6
[license]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/LICENSE#L196-L218
[networklicense]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/LICENSE#L540-L551
[licreadme]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/README.md#L1181-L1195
[gomod]: https://github.com/BaaRai/ARTEX/blob/b84e6695e1f28c69d6a23b1c80b7c6139680734a/go.mod#L1-L83
