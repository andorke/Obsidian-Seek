# EmbeddingGemma-300m Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Перевести форк плагина Obsidian Seek (`~/pet_projects/obsidian-seek`) на модель `onnx-community/embeddinggemma-300m-ONNX` (`q4`, 768d) с правильным выходом `sentence_embedding`, асимметричными префиксами, изоляцией под ID `seek-gemma` и деплоем в `~/astorage` под Syncthing.

**Architecture:** `ModelSpec` в `src/model-registry.ts` становится единым источником конфигурации модели (`dim`, `outputMode`, `supportsWgsl`, `queryPrefix`, `webgpuModelFileName`, `approxSizeMB`). Форматирование документов `title: ... | text: ...` живёт в единой точке `embedInput` (`src/token-budget.ts`) с подъёмом `CHUNKER_VERSION` до 13. В `src/iframe-runner.ts` для `outputMode === 'sentence_embedding'` вместо `pipeline('feature-extraction')` (который в `transformers.js@4.2.0` игнорирует `sentence_embedding`) используется шим поверх `AutoModel` + `AutoTokenizer` с явным освобождением тензоров и приоритетом `model_no_gather_q4` на WebGPU.

**Tech Stack:** TypeScript 5.6, esbuild 0.24, Vitest 2.1, `@huggingface/transformers@4.2.0` (ONNX Runtime WebGPU/WASM), Node.js 24, Obsidian Plugin API.

**Spec:** `docs/superpowers/specs/2026-11-30-embeddinggemma-design.md`

## Global Constraints

- Модель: `onnx-community/embeddinggemma-300m-ONNX`, revision `5090578d9565bb06545b4552f76e6bc2c93e4a66`, `dim: 768`, `dtype: 'q4'`.
- `q4f16` запрещён (ORT #26732 на LayerNorm в Dawn).
- Для Gemma нельзя читать `last_hidden_state` — только `outputs.sentence_embedding` (косинус `mean(last_hidden_state)` с `sentence_embedding` = `0.0057`).
- Префиксы Gemma: query = `task: search result | query: `, document = `title: <title|none> | text: `.
- `manifest.json`: `id: "seek-gemma"`, `name: "Seek Gemma"`, `version: "1.3.0-gemma.1"`, `isDesktopOnly: false`.
- Все существующие и новые проверки (`npm run typecheck`, `npm test`, `npm run build`) должны проходить с кодом выхода 0.
- Деплой в vault — только копированием файлов (без симлинков, чтобы работал Syncthing на Android).
- Коммиты на русском в стиле conventional commits, без AI co-author footer.

## Review Focus

1. **Частично скачанная внешняя модель (`.onnx` есть, `.onnx_data` нет):** пользователь оборвал загрузку после 0.5 МБ графа — `probeModelDownloaded` обязан вернуть `{ downloaded: false }`, а при наличии `model_no_gather_q4.onnx_data` ИЛИ `model_q4.onnx_data` — `{ downloaded: true }`. (Покрыто тестами в Task 1.)
2. **Отсутствующий выход `sentence_embedding`:** если подставлена модель без тензора `sentence_embedding`, шим обязан бросить явную ошибку, а не откатиться молча на `last_hidden_state` (что незаметно разрушит поиск). (Покрыто тестом в Task 4.)
3. **Заметка с пустым заголовком (например, корневой файл `.md`):** `embedInput` обязан подставить `title: none | text: ...`, а не `title:  | text: ...`. (Покрыто тестом в Task 2.)
4. **Длинный запрос на границе бакета:** добавление `task: search result | query: ` (~8 токенов) может перевести запрос из одного бакета `QUERY_SEQ_BUCKETS` в следующий — бакет обязан выбираться ПОСЛЕ добавления префикса. (Покрыто тестом в Task 4.)
5. **Отказ `model_no_gather_q4` на WebGPU / переход на WASM:** если `model_no_gather_q4` недоступен или падает на WebGPU, `tryWebgpu` обязан откатиться на `model_q4`, а при полном падении WebGPU — на WASM с `overrideGlueForWasm` (plain glue, поддерживающий `GatherBlockQuantized`). (Покрыто тестами в Task 4.)

---

### Task 1: Модель `EMBEDDING_GEMMA_300M_Q4` в реестре и проверка весов `.onnx_data`

**Files:**
- Modify: `src/model-registry.ts:27-75,180-223`
- Modify: `src/embedder.ts:94-165`
- Modify: `src/model-registry.test.ts`
- Modify: `src/identity.test.ts`, `src/sidecar.test.ts`, `src/sidecar-sync.test.ts`, `src/binary.test.ts`, `src/binary-scorer.test.ts`, `src/quant.test.ts`, `src/resident-rerank.test.ts`, `src/index-size.test.ts` (только где захардкожены старый `MODEL_ID` / `384` вместо `ACTIVE_MODEL_SPEC`)

**Interfaces:**
- Produces in `src/model-registry.ts`:
  - `export type ModelOutputMode = 'cls' | 'sentence_embedding';`
  - Расширенный `ModelSpec`: добавляет `outputMode: ModelOutputMode`, `supportsWgsl: boolean`, `queryPrefix: string`, `webgpuModelFileName?: string`, `approxSizeMB: number`.
  - `export const EMBEDDING_GEMMA_300M_Q4: ModelSpec` (`key/repo: 'onnx-community/embeddinggemma-300m-ONNX'`, `revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66'`, `dim: 768`, `dtype: 'q4'`, `outputMode: 'sentence_embedding'`, `supportsWgsl: false`, `queryPrefix: 'task: search result | query: '`, `webgpuModelFileName: 'model_no_gather'`, `approxSizeMB: 215`, `files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'onnx/model_q4.onnx', 'onnx/model_q4.onnx_data', 'onnx/model_no_gather_q4.onnx', 'onnx/model_no_gather_q4.onnx_data']`).
  - `export const ACTIVE_MODEL_KEY = EMBEDDING_GEMMA_300M_Q4.key;`
  - `probeModelDownloaded(caches: CacheStorage, spec: ModelSpec): Promise<ModelCacheStatus>` — проверяет наличие любого `.onnx_data` из `spec.files` (если в `spec.files` есть `.onnx_data`), иначе `.onnx`.
- Consumes: нет.

- [ ] **Step 1: Написать падающие тесты в `src/model-registry.test.ts`**

Добавить тесты:
```ts
it('active model spec is EmbeddingGemma-300m q4 768d with sentence_embedding and no wgsl', () => {
    expect(ACTIVE_MODEL_SPEC.repo).toBe('onnx-community/embeddinggemma-300m-ONNX');
    expect(ACTIVE_MODEL_SPEC.revision).toBe('5090578d9565bb06545b4552f76e6bc2c93e4a66');
    expect(ACTIVE_MODEL_SPEC.dim).toBe(768);
    expect(ACTIVE_MODEL_SPEC.dtype).toBe('q4');
    expect(ACTIVE_MODEL_SPEC.outputMode).toBe('sentence_embedding');
    expect(ACTIVE_MODEL_SPEC.supportsWgsl).toBe(false);
    expect(ACTIVE_MODEL_SPEC.queryPrefix).toBe('task: search result | query: ');
    expect(ACTIVE_MODEL_SPEC.webgpuModelFileName).toBe('model_no_gather');
    expect(ACTIVE_MODEL_SPEC.approxSizeMB).toBe(215);
});

it('probeModelDownloaded requires .onnx_data when spec declares external weights', async () => {
    const base = `https://huggingface.co/${EMBEDDING_GEMMA_300M_Q4.repo}/resolve/${EMBEDDING_GEMMA_300M_Q4.revision}`;
    const graphOnly = fakeCaches([`${base}/onnx/model_q4.onnx`, `${base}/tokenizer.json`]);
    expect((await probeModelDownloaded(graphOnly, EMBEDDING_GEMMA_300M_Q4)).downloaded).toBe(false);

    const withWasmData = fakeCaches([`${base}/onnx/model_q4.onnx`, `${base}/onnx/model_q4.onnx_data`]);
    expect((await probeModelDownloaded(withWasmData, EMBEDDING_GEMMA_300M_Q4)).downloaded).toBe(true);

    const withNoGatherData = fakeCaches([`${base}/onnx/model_no_gather_q4.onnx`, `${base}/onnx/model_no_gather_q4.onnx_data`]);
    expect((await probeModelDownloaded(withNoGatherData, EMBEDDING_GEMMA_300M_Q4)).downloaded).toBe(true);
});
```

- [ ] **Step 2: Запустить тест и убедиться, что он падает**

Run: `npx vitest run src/model-registry.test.ts`  
Expected: FAIL (`EMBEDDING_GEMMA_300M_Q4` not exported / `ACTIVE_MODEL_SPEC.dim` is 384).

- [ ] **Step 3: Обновить `src/model-registry.ts` и `src/embedder.ts`**

- В `src/model-registry.ts`: добавить `ModelOutputMode`, новые поля в `ModelSpec` и `ML97_GBQ4` (`outputMode: 'cls'`, `supportsWgsl: true`, `queryPrefix: ''`, `approxSizeMB: 100`), определить `EMBEDDING_GEMMA_300M_Q4`, добавить в `MODEL_REGISTRY`, переключить `ACTIVE_MODEL_KEY = EMBEDDING_GEMMA_300M_Q4.key`, обновить `resolveOverrideSpec` (наследовать поля от `ACTIVE_MODEL_SPEC`).
- В `probeModelDownloaded`: собрать `dataFiles = spec.files.filter(f => f.endsWith('.onnx_data'))`; если не пустой — `downloaded = dataFiles.some(f => reqs.some(r => r.url.includes('/' + spec.repo + '/resolve/') && r.url.includes(f)))`, иначе прежняя проверка по `.onnx`.
- В `src/embedder.ts`: обновить устаревший комментарий у `MODEL_ID` / `EMBEDDING_DIM` (значения уже берутся из `ACTIVE_MODEL_SPEC`).
- Обновить тесты, где старый размер `384` или `ML97_GBQ4` сравнивался с `ACTIVE_MODEL_SPEC` напрямую (сверить через `npx vitest run`).

- [ ] **Step 4: Проверить прохождение всех тестов**

Run: `npx vitest run src/model-registry.test.ts src/dim-consistency.test.ts src/identity.test.ts src/sidecar.test.ts` и затем полный `npx vitest run`  
Expected: PASS (0 failures).

- [ ] **Step 5: Коммит**

```bash
git add src/model-registry.ts src/embedder.ts src/*.test.ts
git commit -m "feat: переключить реестр моделей на EmbeddingGemma-300m q4 (768d)"
```

---

### Task 2: Документный префикс Gemma в `embedInput` и `CHUNKER_VERSION = 13`

**Files:**
- Modify: `src/chunker.ts:165-175`
- Modify: `src/token-budget.ts:173-196`
- Modify: `src/dense-keyed.test.ts`, `src/small-note.test.ts`, `src/token-budget.test.ts`

**Interfaces:**
- Consumes: `goForwardDenseParts(c)` (`src/chunker.ts`), `collapsePadding` (`src/token-budget.ts`).
- Produces:
  - `export const CHUNKER_VERSION = 13;` in `src/chunker.ts`.
  - `export function embedInput(c: Chunk): string` in `src/token-budget.ts` — форматирует `title: ${title || 'none'} | text: ${body}` (где `body = suffix ? `${c.content}\n\n${suffix}` : c.content`), затем применяет `collapsePadding` и `.slice(0, TOKEN_BUDGET * MAX_COLLAPSED_CHARS_PER_TOKEN)`.

- [ ] **Step 1: Написать падающие тесты в `src/dense-keyed.test.ts` и `src/small-note.test.ts`**

Добавить/обновить проверки:
```ts
it('embedInput wraps title and body in EmbeddingGemma document prompt format', () => {
    const text = embedInput(overview);
    expect(text).toBe(`title: ${expectedTitle} | text: ${overview.content}\n\n${expectedSuffix}`);
});

it('embedInput uses "none" when chunk title is empty', () => {
    const untitled: Chunk = { ...baseChunk, title: '', content: 'Содержимое заметки без имени' };
    expect(embedInput(untitled)).toBe('title: none | text: Содержимое заметки без имени');
});
```
Проверить, что `CHUNKER_VERSION === 13` (если есть тест на версию, обновить; иначе добавить в `src/dense-keyed.test.ts`).

- [ ] **Step 2: Запустить тесты и убедиться, что они падают**

Run: `npx vitest run src/dense-keyed.test.ts src/small-note.test.ts src/token-budget.test.ts`  
Expected: FAIL (формат `title\n\ncontent` вместо `title: ... | text: ...`).

- [ ] **Step 3: Обновить `src/token-budget.ts` и `src/chunker.ts`**

- В `src/token-budget.ts:173-195`: заменить `const base = \`${title}\n\n${c.content}\`;` на `const safeTitle = title.trim() || 'none'; const body = suffix ? \`${c.content}\n\n${suffix}\` : c.content; const full = \`title: ${safeTitle} | text: ${body}\`;`, далее прежний `collapsePadding(full).slice(0, TOKEN_BUDGET * MAX_COLLAPSED_CHARS_PER_TOKEN)`.
- В `src/chunker.ts:172`: поднять `CHUNKER_VERSION = 13` с комментарием про Gemma document prefix.
- Убедиться, что все тесты `token-budget.test.ts` и `index-store-split.test.ts` (где проверяется `embedInput(t!.chunk) === embedInput(c)`) зелёные.

- [ ] **Step 4: Проверить тесты**

Run: `npx vitest run src/dense-keyed.test.ts src/small-note.test.ts src/token-budget.test.ts src/index-store-split.test.ts`  
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add src/chunker.ts src/token-budget.ts src/dense-keyed.test.ts src/small-note.test.ts src/token-budget.test.ts
git commit -m "feat: добавить документный префикс Gemma в embedInput и поднять CHUNKER_VERSION до 13"
```

---

### Task 3: Выбор устройства без WGSL для Gemma (`platform.ts`) и размер модели в UI

**Files:**
- Modify: `src/platform.ts:95-120`
- Modify: `src/platform.test.ts`
- Modify: `src/settings-tab.ts:830-900`

**Interfaces:**
- Consumes: `ACTIVE_MODEL_SPEC` (`src/model-registry.ts`, Task 1: `supportsWgsl`, `approxSizeMB`), `RequestedDevice` (`src/types.ts`).
- Produces:
  - `export function resolveDevice(supportsWgsl?: boolean): RequestedDevice` in `src/platform.ts` (по умолчанию `supportsWgsl = ACTIVE_MODEL_SPEC.supportsWgsl`):
    - При `supportsWgsl === true`: сохраняет прежнее поведение (`'wgsl' | 'wgsl-wasm' | 'wasm'`).
    - При `supportsWgsl === false`:
      - `override === 'wasm'` → `'wasm'`
      - `override === 'webgpu'` → `'auto'` (пробует ORT WebGPU даже на мобиле с безопасным откатом на WASM, как в оригинале)
      - `Platform.isMobile && isWebgpuDemoted()` → `'wasm'`
      - `capabilityDefault() === 'gpu'` (Desktop + iPad) → `'auto'`
      - `capabilityDefault() === 'gpu-cpu-fallback'` (Android + iPhone) → `'wasm'`

- [ ] **Step 1: Написать падающие тесты в `src/platform.test.ts`**

Добавить блок `describe('resolveDevice with supportsWgsl=false (EmbeddingGemma)')`:
- Desktop + no override → `'auto'`
- Mobile (Android/iPhone) + no override → `'wasm'`
- Mobile + override `'webgpu'` → `'auto'`
- Desktop + override `'wasm'` → `'wasm'`
- Desktop + `supportsWgsl=true` → `'wgsl'` (регрессия не сломана)

- [ ] **Step 2: Запустить тест и убедиться, что он падает**

Run: `npx vitest run src/platform.test.ts`  
Expected: FAIL (возвращает `'wgsl'` / `'wgsl-wasm'` вместо `'auto'` / `'wasm'`).

- [ ] **Step 3: Обновить `src/platform.ts` и `src/settings-tab.ts`**

- В `src/platform.ts`: импортировать `ACTIVE_MODEL_SPEC` и `RequestedDevice`, обновить `resolveDevice(supportsWgsl: boolean = ACTIVE_MODEL_SPEC.supportsWgsl): RequestedDevice` по правилам выше.
- В `src/settings-tab.ts:835,871,892`: заменить зашитые `≈100 MB` на ``≈${ACTIVE_MODEL_SPEC.approxSizeMB} MB`` (в `settings-tab.ts` также обновить текст Notice со «Seek:» на `${this.plugin.manifest.name}:`).

- [ ] **Step 4: Проверить тесты и typecheck**

Run: `npm run typecheck && npx vitest run src/platform.test.ts`  
Expected: exit 0, PASS.

- [ ] **Step 5: Коммит**

```bash
git add src/platform.ts src/platform.test.ts src/settings-tab.ts
git commit -m "feat: отключить WGSL-движок Granite для Gemma и подставить размер модели в UI"
```

---

### Task 4: Инференс Gemma (`AutoModel` + `sentence_embedding`, `model_no_gather_q4`, query prefix) в `iframe-runner.ts`

**Files:**
- Modify: `src/iframe-runner.ts` (конструктор/шаблон srcdoc, `freshTransformers`, `tryWebgpu`, `loadModel`, `embedText`, `embedBatch`, `profileRuntime`)
- Modify: `src/embedder.ts` (передача конфига модели в `IframeRunner` при необходимости, если не берётся прямо из `ACTIVE_MODEL_SPEC`)
- Modify: `src/iframe-runner.test.ts`

**Interfaces:**
- Consumes: `ACTIVE_MODEL_SPEC` (`dim`, `outputMode`, `supportsWgsl`, `queryPrefix`, `webgpuModelFileName`) из Task 1; `RequestedDevice` из Task 3.
- Produces in `src/iframe-runner.ts`:
  - В шаблон iframe инжектируются константы: `OUTPUT_DIM`, `OUTPUT_MODE`, `QUERY_PREFIX`, `WEBGPU_MODEL_FILE_NAME`, `SUPPORTS_WGSL`.
  - Вспомогательная чистая (экспортируемая для unit-тестов!) функция или хелпер в `src/iframe-runner.ts` (или `src/gemma-runtime.ts`, импортируемая в тесты и встраиваемая в шаблон):
    - `export function formatQueryText(text: string, prefix: string): string` — возвращает `prefix ? prefix + text : text`.
    - `export function createSentenceEmbeddingRunner(model, tokenizer)` — асинхронная функция `(texts, { padding, truncation, max_length }) => Promise<{ data: Float32Array, dims: number[], dispose(): void }>`, с полями `.tokenizer = tokenizer`, `.model = model`:
      1. Вызывает `const inputs = tokenizer(texts, { padding, truncation, max_length })`.
      2. Вызывает `const outputs = await model(inputs)` (в `try/finally` освобождает входные тензоры `inputs.input_ids?.dispose?.()`, `inputs.attention_mask?.dispose?.()`, `inputs.token_type_ids?.dispose?.()`).
      3. Проверяет `outputs.sentence_embedding`: если отсутствует — освобождает все тензоры из `outputs` и бросает `new Error('sentence_embedding output missing from model — refusing to fall back to last_hidden_state')`.
      4. Освобождает побочные выходы (например `outputs.last_hidden_state?.dispose?.()`), возвращает `outputs.sentence_embedding`.
  - В `tryWebgpu(modelId, preferredDtype, revision)`:
    - Строит список попыток: если `WEBGPU_MODEL_FILE_NAME` задан и `d === 'q4'`, сначала пробует `{ model_file_name: WEBGPU_MODEL_FILE_NAME, dtype: 'q4', ... }`, затем (при ошибке) `{ dtype: 'q4', ... }`, затем остальные `WEBGPU_DTYPE_LADDER` (`'fp32'`).
    - Для `OUTPUT_MODE === 'sentence_embedding'` загружает `AutoTokenizer.from_pretrained` + `AutoModel.from_pretrained` (на WASM — тот же путь с `overrideGlueForWasm` и proxy-воркером / SIMD-retry) и возвращает `createSentenceEmbeddingRunner(model, tokenizer)`.
    - Для `OUTPUT_MODE === 'cls'` сохраняет прежний `createPipeline('feature-extraction', ...)`.
  - В `embedText(text)`:
    - `const queryText = formatQueryText(text, QUERY_PREFIX);`
    - Токенизирует и выбирает `selectQueryBucket` по `queryText` (ПОСЛЕ добавления префикса!).
    - Передаёт `queryText` в `pipeline(queryText, ...)`.
  - В `loadModel`:
    - Ветка `loadWgsl` выполняется только при `SUPPORTS_WGSL && (requestedDevice === 'wgsl' || requestedDevice === 'wgsl-wasm')`. Если `!SUPPORTS_WGSL`, `'wgsl'` сразу превращается в `'auto'`, `'wgsl-wasm'` — в `'wasm'`.
  - В warmup и `embedBatch`: при `OUTPUT_MODE === 'sentence_embedding'` не передавать `pooling: 'cls'`; освобождать результат warmup-вызовов (`if (typeof out?.dispose === 'function') out.dispose()`), чтобы warmup на WebGPU не держал 72 тензора в памяти.

- [ ] **Step 1: Написать падающие тесты в `src/iframe-runner.test.ts`**

Добавить тесты:
1. `createSentenceEmbeddingRunner` читает `outputs.sentence_embedding`, возвращает его `data`/`dims` и вызывает `dispose()` на `inputs.input_ids`, `inputs.attention_mask`, `outputs.last_hidden_state` (но не диспоузит `sentence_embedding` до вызова `result.dispose()`).
2. `createSentenceEmbeddingRunner` бросает явную ошибку (`sentence_embedding output missing`), если `model()` вернул только `{ last_hidden_state }`, и при этом всё равно освобождает `last_hidden_state` и `inputs`.
3. `formatQueryText('как починить vpn', 'task: search result | query: ')` возвращает `'task: search result | query: как починить vpn'`; при пустом префиксе возвращает исходный текст без изменений.
4. Проверка сгенерированного `buildIframeHtml` (если функция экспортируется) / строковых инвариантов шаблона:
   - `OUTPUT_DIM` равен `768`, `OUTPUT_MODE` равен `'sentence_embedding'`, `SUPPORTS_WGSL` равен `false`, `WEBGPU_MODEL_FILE_NAME` равен `'model_no_gather'`.
   - В `embedText` `QUERY_PREFIX` применяется ДО `pipeline.tokenizer(...)` / `selectQueryBucket(...)`.
   - `tryWebgpu` содержит попытку с `model_file_name: WEBGPU_MODEL_FILE_NAME` перед откатом на стандартный `model_q4`.

- [ ] **Step 2: Запустить тесты и убедиться, что они падают**

Run: `npx vitest run src/iframe-runner.test.ts`  
Expected: FAIL (`createSentenceEmbeddingRunner` / `formatQueryText` not exported).

- [ ] **Step 3: Реализовать изменения в `src/iframe-runner.ts`**

- Экспортировать `formatQueryText` и `createSentenceEmbeddingRunner` (и внедрить их логику в шаблон iframe, чтобы unit-тесты и runtime-код не расходились).
- Обновить `freshTransformers`, чтобы экспортировать `AutoModel` вместе с `AutoTokenizer`, `createPipeline`, `env`.
- Реализовать `createModelRunner(mod, modelId, opts)` внутри iframe: для `'sentence_embedding'` грузит `AutoTokenizer` + `AutoModel` и оборачивает в `createSentenceEmbeddingRunner`; для `'cls'` вызывает `createPipeline('feature-extraction', ...)`.
- Обновить `tryWebgpu` (попытка `model_no_gather` на `q4` с откатом на стандартный `model_q4`), WASM-ветки (proxy / normal / no-SIMD retry), `loadModel` (пропуск WGSL при `!SUPPORTS_WGSL`), warmup (вызов `dispose()`), `embedText` (`QUERY_PREFIX` до токенизации и бакетирования) и `profileRuntime`.
- Проверить `esbuild.config.mjs` / `npm run build` — убедиться, что шаблонные литералы внутри srcdoc не содержат неэкранированных backticks (как предупреждает комментарий в `iframe-runner.ts`).

- [ ] **Step 4: Проверить тесты, typecheck и сборку**

Run: `npm run typecheck && npx vitest run && npm run build`  
Expected: 0 ошибок TypeScript, все тесты зелёные, `main.js` собран.

- [ ] **Step 5: Коммит**

```bash
git add src/iframe-runner.ts src/iframe-runner.test.ts
git commit -m "feat: поддержать AutoModel sentence_embedding, model_no_gather_q4 и префикс запроса в iframe-runner"
```

---

### Task 5: Изоляция форка (`seek-gemma`), скрипт деплоя в vault и тест паритета JS vs Python

**Files:**
- Modify: `manifest.json`
- Modify: `package.json` (добавить скрипт `"deploy:vault": "node scripts/deploy-vault.mjs"`)
- Create: `scripts/deploy-vault.mjs`
- Create: `scripts/verify-gemma-parity.mjs`

**Interfaces:**
- Consumes: собранные `main.js`, `manifest.json`, `styles.css`; эталонные векторы и запросы из `~/pet_projects/research_other/obsidian-semantic-search/bench/`.
- Produces:
  - `manifest.json`: `id: "seek-gemma"`, `name: "Seek Gemma"`, `version: "1.3.0-gemma.1"`, описание про EmbeddingGemma-300m.
  - `npm run deploy:vault`: копирует `main.js`, `manifest.json`, `styles.css` (без симлинков!) в `${process.env.OBSIDIAN_VAULT ?? path.join(os.homedir(), 'astorage')}/.obsidian/plugins/seek-gemma/`, проверяет совпадение SHA-256 всех трёх файлов, печатает размеры и хеши.
  - `node scripts/verify-gemma-parity.mjs`: прогоняет `@huggingface/transformers@4.2.0` (`AutoModel` + `AutoTokenizer` + `sentence_embedding` + `task: search result | query: ` / `title: ... | text: `) на 3 русских запросах и 1 документе из `bench/queries.jsonl`, сравнивает косинус с Python `bench.py` (`onnxruntime`). Зелёный порог: `min_cos >= 0.999`.

- [ ] **Step 1: Обновить `manifest.json` и `package.json`**

- В `manifest.json`: установить `id: "seek-gemma"`, `name: "Seek Gemma"`, `version: "1.3.0-gemma.1"`.
- В `package.json`: добавить `"deploy:vault": "node scripts/deploy-vault.mjs"`.

- [ ] **Step 2: Создать `scripts/deploy-vault.mjs` и проверить на временной папке**

Скрипт:
- Проверяет существование `main.js`, `manifest.json`, `styles.css` в корне репо.
- Берёт `id` из `manifest.json` (`seek-gemma`).
- Создаёт `<vault>/.obsidian/plugins/<id>` (`fs.mkdirSync(..., { recursive: true })`).
- Копирует файлы (`fs.copyFileSync`), вычисляет SHA-256 источника и копии, падает с exit 1 при несовпадении.

Run: `npm run build && OBSIDIAN_VAULT=/tmp/test-vault npm run deploy:vault && rm -rf /tmp/test-vault`  
Expected: `OK` + одинаковые SHA-256 для `main.js`, `manifest.json`, `styles.css`.

- [ ] **Step 3: Создать `scripts/verify-gemma-parity.mjs` и прогнать паритет JS vs Python**

Скрипт использует локальные файлы модели из `~/pet_projects/research_other/obsidian-semantic-search/bench/models/embeddinggemma-300m-ONNX` (не качает повторно 200 МБ!) через `@huggingface/transformers@4.2.0` (поставить в `/tmp/tx42-parity`, чтобы не засорять `package.json` форка!), вызывает логику `formatQueryText` + `createSentenceEmbeddingRunner` на 3 русских текстах и сверяет косинус с выводом Python `bench.py` (`Encoder('gemma_q4')`).

Run: `node scripts/verify-gemma-parity.mjs`  
Expected: `min_cos >= 0.999` для всех 3 запросов и 1 документа, exit 0.

- [ ] **Step 4: Полная проверка репо**

Run: `npm run typecheck && npm test && npm run build`  
Expected: exit 0, 0 failed tests.

- [ ] **Step 5: Коммит и push в форк `origin`**

```bash
git add manifest.json package.json scripts/deploy-vault.mjs scripts/verify-gemma-parity.mjs docs/superpowers/
git commit -m "feat: изолировать плагин как seek-gemma, добавить деплой в vault и проверку паритета Gemma"
git push -u origin main
```

---

### Task 6: Живой деплой в `~/astorage`, индексация на Mac и тест на Pixel 10 Pro (ручная приёмка с Иваном)

**Files:**
- Target: `~/astorage/.obsidian/plugins/seek-gemma/`

- [ ] **Step 1: Задеплоить плагин в `~/astorage`**

Run: `npm run build && npm run deploy:vault`  
Expected: скопированы `main.js`, `manifest.json`, `styles.css`, SHA-256 совпали.

- [ ] **Step 2: Включить «Seek Gemma» в Obsidian на Mac и запустить индексацию**

Проверить (по `Seek Gemma` settings + логу):
- Скачивание `onnx-community/embeddinggemma-300m-ONNX` (~215 МБ), статус `Downloaded`.
- Активный бэкенд на Mac: `webgpu` (`model_no_gather_q4`, fallback `wasm` если WebGPU недоступен).
- Полная индексация 3809 заметок, время индексации и размер папки индекса в `~/astorage/.obsidian/plugins/seek-gemma/index/` (ожидание ~15–20 МБ).
- Проверка 5 русских смысловых запросов из `bench/queries.jsonl` в окне поиска на Mac (например: «из каких частей состоит отзыв подчинённому о его работе», «бежать в турцию от мобилизации», «что меня заряжает вдохновением, чтобы браться за дела»).

- [ ] **Step 3: Проверить синхронизацию и свайп на Pixel 10 Pro**

- Дождаться синка `.obsidian/plugins/seek-gemma/` через Syncthing.
- Включить «Seek Gemma» на Android, настроить `Settings → Toolbar / Mobile → Configure mobile Quick Action → Seek Gemma: Search`.
- Первый запуск (скачает ~215 МБ модели на телефон и подгрузит готовый индекс из sidecar без переиндексации).
- Замерить задержку запроса на WASM (и при желании сравнить с Force WebGPU) + потребление памяти.
- **Критерий решения по этапу 2 (NPU Tensor G5):** если запрос в WebView быстрее ~300–500 мс и не падает — задача полностью закрыта. Если тормозит или падает — переходим к этапу 2 (нативное Android-приложение на LiteRT Tensor G5).
