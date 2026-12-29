# Шаг 0: Antigravity (`agy`)

Проверено 2026-12-18 на `agy 1.6.0` (sha256 бинарника `9889c696…a74a4f`). Скрипты лежат в `probes/antigravity/`. Тела запросов после сверки удалены, сессии проверки удалены (подробности в разделе «Уборка»). Ключ «Google Gemini API» из AccordAgents не извлекался. Всё, что требует живого хода на этом ключе, помечено «не проверено».

## 1. Версия и режимы запуска

AccordAgents запускает `agy` двумя способами. Выбор делает `antigravityRunsOverAcp` ([antigravityAcp.ts](../../../src/main/services/cliAgents/gemini/antigravityAcp.ts), [geminiRuns.ts](../../../src/main/services/cliAgents/gemini/geminiRuns.ts) :68).

- **ACP — участник на своём входе Google (`geminiSettings` пуст).**
  - Процесс: `agy acp [--dangerously-skip-permissions] --add-dir …` (antigravityAcp.ts :80–84).
  - Сессии: `session/new`, затем `session/resume`, при неудаче `session/load` (:213–223).
  - Сжатие: промпт `/compact` (geminiRuns.ts :529).
  - Картинки уходят блоками `image`.
- **Print — участник на ключе Gemini API (`geminiSettings {modelProvider:"gemini"}`).**
  - Настройки: `GEMINI_API_KEY_SETTINGS` ([cliProviderHosts.ts](../../../src/shared/cliProviderHosts.ts) :55). Переменные `GEMINI_API_KEY` и `GOOGLE_GEMINI_BASE_URL` задаёт `geminiApiKeyEnv` (:385).
  - Запуск: `agy --print`, промпт на stdin, `--output-format json --conversation <id> --model … --add-dir … [--dangerously-skip-permissions]` ([geminiExec.ts](../../../src/main/services/geminiExec.ts) :111–172, :215).
  - Ручное сжатие эмулируется (geminiRuns.ts :539–590): у старой беседы просят сводку и открывают новую беседу, где первое сообщение — сводка в блоке APP/SUMMARY. Своё автосжатие agy в print-режиме тоже работает (раздел 3).
  - Картинки в print-режиме передаются только по имени файла.
- **`initialize` вернул** ([01-acp-initialize.mjs](probes/antigravity/01-acp-initialize.mjs)):
  - `loadSession: true`;
  - `sessionCapabilities {resume, close, load, list, additionalDirectories, fork}`;
  - `promptCapabilities {image, audio, embeddedContext}`;
  - `_meta.antigravity {tier, systemPrompt.append, autoReview, turnUsage}`;
  - authMethods `oauth-personal`, `gemini-api-key`, `agent-platform`.

  Метода импорта нет.
- **Как шли проверки.**
  - *ACP.* Те же аргументы, что в коде выше, на реальном входе User. Добавлен только скрытый флаг `--cloud_code_endpoint=http://127.0.0.1:8795`, который направляет запросы через локальный прокси [cloudCodeProxy.mjs](probes/antigravity/cloudCodeProxy.mjs). Прокси пишет только метод, путь и тела; заголовки держит в памяти и только пересылает. Реальные ходы: Claude Sonnet 5.5 Low и один ход gemini-4-neon-low (недельная квота Gemini у User — 9%).
  - *Print.* Те же настройки и переменные, но `HOME` временный, ключ фиктивный, а `GOOGLE_GEMINI_BASE_URL` указывает на локальную заглушку [mockGemini.mjs](probes/antigravity/mockGemini.mjs). Настоящий agy, ответы модели берутся из сценария.

## 2. Операции

| Операция | ACP (свой вход) | Print (ключ Gemini API) |
|---|---|---|
| Экспорт | **Доказано**, но есть **стоп-условие «нечитаемые части»** (подписи рассуждений) и оговорка о сжатии (вопрос 3) | **Доказано на заглушке.** Живой ход на ключе не проверен |
| Импорт с ролями | **Стоп-условие: встроенного импорта нет.** Нештатная запись во внутреннюю SQLite работает с ограничениями | **Стоп-условие** — то же |
| Расчёт места | **Не доказано полностью.** Окна, порог автосжатия и лимит вложений известны. Счётчика для конкретного запроса и доказанной верхней границы нет | **Не доказано** — то же; countTokens на ключе не проверен |
| Продолжение | **Доказано на реальной модели** (после нештатной записи) | **Доказано на заглушке.** Живой ход не проверен |

### Чем видно фактический вход модели

- Print-режим: тело `POST /v1beta/models/<model>:streamGenerateContent?alt=sse` на заглушке.
- ACP: тело `/v1internal:streamGenerateContent?alt=sse` через прокси. Внутри обёртка `{project, requestId, request{contents, systemInstruction, tools, generationConfig, sessionId}, model, userAgent:"antigravity", requestType: agent|checkpoint}`. Значение `project` в отчёт не вносилось.
- Своя запись входа у agy тоже есть: `gen_metadata` последней генерации (раздел 3). Экспорт сверялся именно с ней.

### Экспорт

[exportConversation.py](probes/antigravity/exportConversation.py) строит из записи последней генерации тело `contents` по правилам раздела 3 и сравнивает его с перехваченным. Совпадение побайтное (по JSON) во всех 9 сверках:

| Прогон | Запрос | contents | sha256 (канон. JSON, 16 зн.) |
|---|---|---|---|
| print, родная, до автосжатия | mock #6 | 13 | `c83bbefe295070eb` |
| print, родная, после автосжатия | mock #9 | 4 | `5979eb555656d892` |
| print, записанная (обратный порядок), `--conversation` ×2 | mock #1, #2 | 10, 13 | `85188684f38a88b2`, `1f29d5ec058135c9` |
| print, записанная (порядок вызовов) | mock #1 | 10 | `38fc4fd68e8c0a92` |
| ACP Claude, родная, после `/compact` | #17 | 2 | `822081f5084ca498` |
| ACP Claude, записанная (обратный порядок) | #7 | 10 | `c8825456ae45c717` |
| ACP Claude, записанная (порядок вызовов): 1-й и 2-й ход | #14, #27 | 10, 13 | `5ed391fe1a4787e5`, `c1cb2b6c439e3497` |
| ACP gemini-4-neon-low, родная | #10 | 3 | `233aa14c4bf12224` |

Системный промпт и список инструментов в запросе тоже совпадают с записью (`chat_model.system_prompt`, `tools`).

**Ранее созданные сессии.** [surveyStore.py](probes/antigravity/surveyStore.py) смотрел только структуру; свои сессии из подсчёта исключены.
- 221 беседа, 8635 шагов. Все разбираются схемой 1.6.0, `step_format` 0.
- В 109 беседах есть CHECKPOINT, всего 139 шт.
- У 218 есть полный вход последней генерации. У 3 нет ни одной записи генерации: для них точный контекст из записи не получить, правила сборки из одних шагов не проверялись.

**Ограничения экспорта.**
- Подписи рассуждений непрозрачны (вопрос 2).
- Пока после сжатия не было следующей генерации, точного текста контекста в записи нет (вопрос 3).
- `transcript_full.jsonl` не равен входу модели. В нём к результатам добавлены строки «Created At/Completed At», нет id вызовов и рассуждений, а текст CHECKPOINT отличается от отправленного: 4429 знаков против 4390. Сам AccordAgents читает из него только текст USER_INPUT и PLANNER_RESPONSE ([agyThreads.ts](../../../src/main/services/cliImport/agyThreads.ts)).

### Импорт

**Штатного пути нет.**
- В ACP нет метода импорта (`initialize` выше).
- Среди флагов `agy --help` импорта нет. `--conversation-path` и `--trajectory` встречаются только в строках бинарника. Скрытые `--app_data_dir`/`--gemini_dir` лишь меняют папку хранилища.
- `--input-format stream-json` принимает только `{"event":"user","message":{"content": строка | [text]}}`:
  - поле `role` игнорируется: `"assistant"` становится вводом пользователя;
  - другие события — «ignoring unsupported stream input message event»;
  - блок `image` отклоняется: «stream input content block type "image" is not supported (only "text")».

  Это вставка текста от пользователя, плану она не удовлетворяет.

**Поддерживаемые интерфейсы провайдера.**
- Gemini API `generateContent` на ключе принимает роли, вызовы и результаты, но обходит agy: нет его инструментов, прав и родной сессии, продолжить в agy нельзя.
- Бэкенд Cloud Code `v1internal`, через который работает вход Google, внутренний и не публичный.

**Нештатный путь: запись во внутреннюю SQLite.** [buildImportedConversation.py](probes/antigravity/buildImportedConversation.py) пишет шаги фикстуры в копию родной беседы-шаблона: USER_INPUT с картинкой, PLANNER_RESPONSE с вызовами (id и имена из фикстуры), GENERIC на каждый результат (ошибка — status ERROR). Модель при записи не вызывается и старые вызовы не исполняются. agy принял такую беседу:
- в print-режиме через `--conversation` ([03-print-import-resume.sh](probes/antigravity/03-print-import-resume.sh));
- в ACP через `session/load` с последующим реальным ходом ([06-acp-load.mjs](probes/antigravity/06-acp-load.mjs)).

Ограничения пути:
- **Обратный порядок параллельных результатов.** agy молча выбрасывает первый вызов вместе с его результатом: нет M-ARG-1 и M-RESULT-1 (mock #1, ACP #7). Пришлось бы переставлять результаты в порядок вызовов.
- **Чужое рассуждение без подписи не отправляется никогда** (M-REASON-1).
- **Формат внутренний и привязан к версии:** protobuf-схемы извлечены из бинарника 1.6.0.

### Продолжение

- **ACP, реальная Claude Sonnet 5.5 Low.** Записанная беседа `1800605f` (результаты в порядке вызовов), `session/load` и один ход.
  - Запрос #14: каждый маркер фикстуры ровно один раз, кроме M-REASON-1. Картинка — inlineData, sha256 совпадает (`da2c590a…9c1d`). Модель перечислила маркеры.
  - Ход сохранился: после него 12 шагов, `session/load` его воспроизводит.
  - Экспорт после хода совпадает с #14. Второй ход (#27) тоже совпал с экспортом, вместе с собственным подписанным рассуждением Claude.
- **Print, заглушка.** Два `--conversation` подряд. Маркеры по одному разу, кроме M-REASON-1. Записи генераций совпадают с телами (таблица выше).
- **Не проверено:** живой ход на ключе Gemini API User.

## 3. Формат родной сессии

**Где лежит.** Каталог `~/.gemini/antigravity-cli/`:
- `conversations/<id>.db` — отдельная SQLite на беседу. Таблицы: `trajectory_meta`, `steps`, `gen_metadata`, `executor_metadata`, `parent_references`, `trajectory_metadata_blob`, `battle_mode_infos`.
- `conversation_summaries.db` — заголовки, полнотекстовый индекс и `conversation_parents`.
- `brain/<id>/.system_generated/`: `logs/transcript.jsonl`, `logs/transcript_full.jsonl`, `steps/N/output.txt` (полный вывод команд), `.user_uploaded/`, `messages/`.

**Как устроены записи.** Блобы — protobuf. Описания схем вшиты в бинарник Go: [extractDescriptors.py](probes/antigravity/extractDescriptors.py) их извлекает, [prepareDescriptors.py](probes/antigravity/prepareDescriptors.py) делает загружаемыми, чтение — [agyStore.py](probes/antigravity/agyStore.py).
- `steps.step_payload` — `gemini_coder.Step`. Колонки `metadata` и `error_details` — его побайтные копии.
- `gen_metadata.data` — `exa.cortex_pb.CortexStepGeneratorMetadata`.
- `executor_metadata` — `exa.cortex_pb.ExecutorMetadata`.

**Шаги.**
- USER_INPUT: текст и вложения inline.
- PLANNER_RESPONSE: ответ, `thinking`, подпись, `tool_calls` с id, name и arguments_json.
- Результат вызова: шаг на каждый вызов, в 1.6.0 — GENERIC. В старых беседах встречаются MCP_TOOL, VIEW_FILE, RUN_COMMAND и др. Ошибка ставит status ERROR и заполняет `error.short/full_error`.
- Также SYSTEM_MESSAGE, ERROR_MESSAGE и CHECKPOINT.

**Точный вход модели.** Его хранит только последняя генерация, у прежних он вычищен. В `chat_model` записаны:
- `system_prompt`, `tools`;
- `message_prompts` с полями source USER/SYSTEM/TOOL, prompt, tool_calls, tool_call_id, tool_result_is_error, thinking, thinking_signature, media, step_idx;
- `chat_start_metadata.context_window_metadata`: `estimated_tokens_used`, `max_context_tokens`, `token_breakdown`.

**Сборка запроса из записи** (проверено сверками выше):
- USER превращается в `user` с текстом и inlineData. Ввод обёрнут в `<USER_REQUEST>`, `<ADDITIONAL_METADATA>` (местное время; в ACP — ещё путь загруженной картинки) и `<USER_SETTINGS_CHANGE>` при смене модели.
- SYSTEM (модель) превращается в `model`: текст, затем `functionCall {id, name, args}`.
- TOOL превращается в `functionResponse {id, name, response{output|error}}`; картинка — в `functionResponse.parts[].inlineData`. И в сообщении User, и в результате запись держит один текст и отдельно картинки, поэтому модель получает сначала весь текст, потом картинки по порядку, без имён; места картинки между текстами в записи нет (проверено 2026-12-29 на 1.6.5 записанной беседой и `mockGemini.mjs`). Подряд идущие результаты сливаются в одно сообщение. Роль результатов зависит от семейства модели, не от маршрута: у Gemini это `model` (и на ключе, и через вход Google), у Claude — `user`. Ошибка получает префикс «Encountered error in tool execution: ».
- При продолжении в print-режиме agy добавляет SYSTEM_MESSAGE «All your subagents and background tasks have been stopped due to server restart…».

**Вопросы.** Инструмент `ask_question`.
- Print: agy сам отвечает «A1: User Skipped».
- ACP: вызов остаётся открытым, следующий промпт становится его результатом («A1: <текст>»).

**Рассуждения.**
- Gemini: текст мысли хранится, но не отправляется. Отправляется только подпись `thoughtSignature` на первом вызове (у gemini-4-neon — 1144 знака). Если подписи нет, на ключе подставляется фиктивная `skip_thought_signature_validator`.
- Claude: подписанное рассуждение возвращается частью `{text, thought:true}`, подпись (2140 знаков) — на текстовой части ответа.
- Рассуждение без подписи отбрасывается.

**Сжатие.**
- *Запуск.* В конец добавляется сообщение пользователя с длинным промптом сводки agy («Wrap your response in <summary> tags»). Системный промпт и инструменты те же. В ACP `/compact` уходит с `requestType=checkpoint`. В print-режиме автосжатие вызывается переменной `AGY_CLI_AUTO_COMPACT_OVERRIDE` (значение 20000 сработало, 3000 даёт ошибку «maxMessageTokens must be positive»).
- *Шаг CHECKPOINT.* Хранит `session_summary`, границу `included_step_index_end`, дословные `captured_user_requests`, `artifact_snapshots` и id содержимого промпта и сводки.
- *Что остаётся в контексте.* Одно сообщение пользователя `<CONTEXT_SUMMARY>`: время, запросы пользователя дословно, сводка, артефакты и указатели на транскрипт. В ACP туда же прикладывается картинка. За ним идут шаги после границы. Точный текст обёртки появляется в записи только со следующей генерацией.

**Ветвление и субагенты.**
- Инструменты `invoke_subagent`, `define_subagent`, `manage_subagents`, `swarm`; в ACP есть `fork`. Не проверялись.
- В хранилище User: 1 шаг INVOKE_SUBAGENT, 1 строка с родителем в сводках, 0 шагов с подтраекторией, 0 строк `parent_references`.

**Чтение штатным `session/load` — с потерями.** Нет ответа на вопрос, нет картинки, текст ошибки не тот, что у модели, вся история идёт без границы сжатия. Рассуждения при этом воспроизводятся (`agent_thought_chunk`).

## 4. Лимиты и счётчик токенов

| Что | Значение | Откуда, чем подтверждено |
|---|---|---|
| Окно | Gemini 4 (neon/carbon/hydrogen), оркестраторы — 1 048 576. Claude Opus/Sonnet 5.5 — 1 000 000 | ACP `usage_update.size` после `set_model` и `/usage` (без вызова модели), [04-acp-windows.mjs](probes/antigravity/04-acp-windows.mjs) |
| Порог автосжатия | 512 000 (gemini-3.1-pro-preview на ключе, gemini-4-neon); 840 000 (Claude Sonnet 5.5); у старых бесед ещё 256 000 и 128 000 | `max_context_tokens` в записи генерации. При `AGY_CLI_AUTO_COMPACT_OVERRIDE=20000` там стало 20 000, и сжатие сработало |
| Выход | 65 535 (3.1 Pro preview, ключ); 262 144 (gemini-4-neon); 128 000 (Claude Sonnet 5.5); вызов сжатия 16 384 / 32 768 | `generationConfig.maxOutputTokens` в перехваченных телах |
| Вложения | 24 МиБ на запрос; более старые вложения сверх лимита заменяются текстовыми описаниями | Changelog agy 1.5.32. Не проверялось на прогоне |
| Вывод инструмента | Режется при исполнении до 10 240 знаков (начало и конец). Полный текст лежит в `brain/<id>/.system_generated/steps/N/output.txt` | [07-print-big-output.sh](probes/antigravity/07-print-big-output.sh): 760 КБ вывода дали 10 240 знаков. В контексте именно урезанный текст, и экспорт видит его точно |
| Счётчик | Оценка agy: `estimated_tokens_used` и `token_breakdown` в записи. Факт провайдера: `usageMetadata`, в ACP — `usage_update.used` | В бинарнике есть `v1internal:countTokens` и countTokens из genai, но за все прогоны agy его ни разу не вызвал. countTokens Gemini API на ключе и Cloud Code **не проверены**. Доказанной верхней границы нет |

У AccordAgents таблица окон ([agentContext.ts](../../../src/shared/agentContext.ts)) не знает gemini-4 и claude-*-5-5; по умолчанию берётся 1 048 576 ([runTail.ts](../../../src/main/services/cliAgents/gemini/runTail.ts) :19).

## 5. Что получатель принимает из фикстуры

Проверено записью в хранилище; в ACP — с реальной Claude, в print-режиме — с заглушкой.

| Элемент | Итог |
|---|---|
| Сообщение APP, сообщения обеих ролей | Принимаются, каждое ровно один раз |
| Чужие инструменты (`Read`, `AskUserQuestion`) | Принимаются: уходят как `functionCall` с этими именами, хотя таких инструментов в `tools` нет. Реальная модель ответила без ошибок |
| Параллельные вызовы, результаты в обратном порядке | **Не принимаются:** первый вызов и его результат молча пропадают (M-ARG-1, M-RESULT-1). В порядке вызовов — принимаются |
| Ошибка инструмента | Принимается: `response.error` с префиксом agy |
| Вопрос с вариантами и ответ | Принимаются как вызов и его результат |
| Картинка | Принимается: inlineData, sha256 совпадает |
| Рассуждение другого провайдера (без подписи) | **Не отправляется** (M-REASON-1 нет нигде) |

## 6. Открытые вопросы для User (реальные стоп-условия)

1. **Встроенного импорта с ролями нет ни в ACP, ни в print-режиме.** Есть только вставка текста от пользователя или нештатная запись во внутреннюю SQLite agy.
   - Запись работает, но формат привязан к версии.
   - Результаты параллельных вызовов придётся переставлять в порядок вызовов.
   - Рассуждение другого провайдера в контекст не попадёт.

   Публичный интерфейс с той же сессией, инструментами и правами — только Gemini API, а он обходит agy.

   Пример: `buildImportedConversation.py` + `06-acp-load.mjs` (ACP) или `03-print-import-resume.sh` (print). Чтобы увидеть потерю, подайте фикстуру как есть, с обратным порядком результатов.
2. **Нечитаемые части контекста.**
   - У Gemini рассуждение в контексте представлено только непрозрачной `thoughtSignature`, читаемый текст мысли не отправляется.
   - У Claude текст рассуждения есть, но его подпись непрозрачна.

   При переносе к другому провайдеру эти части передать нельзя. Пример: `MODEL=gemini-4-neon-low ONLY_FIRST=1 CCPA=… node 05-acp-native-session.mjs`, затем `showRequests.py` на логе прокси.
3. **Сразу после сжатия точный контекст не записан.** Граница и сводка в CHECKPOINT есть, но готовый текст `<CONTEXT_SUMMARY>` появляется в записи только со следующей генерацией. Транскрипт даёт другой текст: 4429 знаков против 4390 отправленных. Пример: `05-acp-native-session.mjs`; сравните запись беседы после `/compact` и до следующего хода с телом следующего запроса.

## Воспроизведение (`probes/antigravity/`)

Требования: Node 24, Python 3.13 с `protobuf` 5.29.3 в venv, `protoc` 29.3. Рабочая папка — `/tmp/provider-switch-step0/antigravity`.

1. Схемы: `python3 -I extractDescriptors.py ~/.local/bin/agy agy-descriptors.pb`, затем `python3 -I prepareDescriptors.py agy-descriptors.pb agy-descriptors-2023.pb`. Получается sha256 `01fbb8e3…7ed9828`.
2. Print-режим на заглушке:
   - `02-print-native-session.sh` — родная беседа: два вызова, ошибка, вопрос, картинка, автосжатие;
   - `03-print-import-resume.sh` — запись и продолжение;
   - `07-print-big-output.sh` — урезание вывода.
3. ACP на своём входе. Сначала прокси: `PORT=8795 LOG=… node cloudCodeProxy.mjs`. Затем:
   - `01-acp-initialize.mjs`;
   - `04-acp-windows.mjs`;
   - `CCPA=http://127.0.0.1:8795 node 05-acp-native-session.mjs`;
   - `buildImportedConversation.py <descriptors> <шаблон.db> <fixture.json> <probe-image.png> ~/.gemini/antigravity-cli/conversations`;
   - `SESSION=<id> CCPA=… PROMPT=… node 06-acp-load.mjs`.

   Для варианта «в порядке вызовов» в копии фикстуры меняются местами два `tool_result`.
4. Сверки:
   - `exportConversation.py <descriptors> <db> <log> <seq>` — поле `compare.equal`;
   - `auditMarkers.py <log> <seq> ../fixture.json ../probe-image.png` — маркеры и картинка;
   - `showRequests.py <log>` — форма запросов.
5. stream-json: `printf '{"event":"user","message":{"role":"assistant","content":"x"}}\n' | agy --print --input-format stream-json --output-format json` на заглушке. Блок `image` в `content` даёт ошибку, приведённую выше.

## Уборка

- **Беседы в хранилище User.** Пять бесед проверки (`14930f21`, `d23ffb69`, `32874c0e`, `1800605f`, `54380552`) удалены штатно: `agy conversations clean --yes <id…>`. Это вернуло 221 беседу и 221 строку сводок, как было до проверки.
- **Что оставила штатная очистка.**
  - Папки `brain/<id>` этих пяти бесед — удалены вручную, только они.
  - Собственные логи agy `log/acp-server-20261218_01*.log` и записи в `cache/conversation_metadata.json` — это файлы agy, не тронуты.
- **Временные файлы.** Папка `/tmp/provider-switch-step0/antigravity` удалена целиком: логи тел, копии баз, временные HOME.
- **Контрольные суммы логов перед удалением** (sha256, 16 знаков):
  - `native-requests` `1766d85ae264bd44`;
  - `import-requests` `1ab9afeb65a71d2b`;
  - `import-ordered-requests` `fa07f093577e47c9`;
  - `ccpa-native` `35cc57cd9b6c70d5`;
  - `ccpa-import` `c33207e75302904d`;
  - `ccpa-gemini` `3b993bb79e252fae`;
  - `acp-import-ordered` `84c2081531bbbe46`.
- **Расход квоты.** Недельная квота Claude у User: 100% → 98–99%. Один минимальный ход на Gemini.
