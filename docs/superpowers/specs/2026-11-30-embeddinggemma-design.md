# Дизайн: перевод форка Obsidian Seek на EmbeddingGemma-300m

Дата: 2026-11-30  
Репозиторий: `~/pet_projects/obsidian-seek` (`origin`: `git@github.com:andorke/Obsidian-Seek.git`, `upstream`: `ryan-manor/Obsidian-Seek` v1.3.0)

## Зачем

На личном хранилище `~/astorage` (3809 заметок, 19 147 чанков, преимущественно русский язык) штатная модель Seek (`granite-embedding-97m-multilingual-r2-GBQ4`) показала слабое качество на 116 тестовых запросах:

- `granite_q4 + BM25`: Hit@1 25%, Hit@5 47%, Hit@10 53%, MRR@10 0.34 (на чисто смысловых запросах Hit@5 34%).
- `embeddinggemma-300m-ONNX (q4, 768d) + BM25`: Hit@1 43%, Hit@5 72%, Hit@10 80%, MRR@10 0.55 (на чисто смысловых Hit@5 67%).
- Прямые дуэли (одна модель в топ-3, другая за топ-10): **27 : 4** в пользу EmbeddingGemma.

При этом на Mac M4 Pro индексация и поиск занимают 8.5 мс на запрос (CPU), а целевой телефон — Pixel 10 Pro (Android, 16 ГБ RAM), которому нужно только кодировать один короткий запрос и читать синхронизированный через Syncthing индекс (~15 МБ в int8).

## Цели

1. Заменить активную модель Seek на `onnx-community/embeddinggemma-300m-ONNX` (`q4`, 768d, pinned commit `5090578d9565bb06545b4552f76e6bc2c93e4a66`).
2. Использовать официальный выход `sentence_embedding` (после двух Dense-слоёв) и асимметричные префиксы Gemma (`task: search result | query: ` для запросов и `title: <title|none> | text: ` для документов).
3. Сохранить совместимость с архитектурой Seek: гибридное ранжирование BM25 + dense (`theoreticalNormDense`), синхронизацию индекса через sidecar (Syncthing), работу на macOS Desktop и Android Mobile (вызов через pull-down action `Seek Gemma: Search`).
4. Изолировать форк от официального плагина Seek (свой ID `seek-gemma`, своя IndexedDB и папка индекса), чтобы обновления в Community Plugins не перезатирали сборку.
5. Сделать воспроизводимый деплой в `~/astorage/.obsidian/plugins/seek-gemma/` без симлинков (для Syncthing).

## Не-цели (вне этапа 1)

- Отдельное нативное Android-приложение с Tensor G5 NPU (LiteRT) — выносится в этап 2 только если замер на Pixel 10 Pro покажет неприемлемую задержку (>300–500 мс) или падения по памяти в WebView.
- Русский стемминг в BM25 — бенчмарк показал 0.00 разницы по MRR@10 в паре с Gemma (0.55 с и без стемминга).
- Самописный WebGPU WGSL-движок под архитектуру Gemma 3 — идём через штатный ONNX Runtime в `@huggingface/transformers@4.2.0`.

## Анти-цели

- Не использовать `pipeline('feature-extraction')` с `pooling: 'mean'/'cls'` на `last_hidden_state` — для `embeddinggemma-300m-ONNX` косинус `mean(last_hidden_state)` с `sentence_embedding` составляет `0.0057` (потеря Dense-слоёв).
- Не использовать `q4f16` (LayerNorm shader fails on Dawn, ORT #26732).
- Не считать модель скачанной по одному `.onnx`-файлу (0.5 МБ), пока отсутствует внешний файл весов `.onnx_data` (~195 МБ).
- Не оставлять `manifest.id = "seek"` (риск перезатирания обновлением из магазина плагинов).

## Рассмотренные подходы

| Вопрос | Выбрано | Альтернатива и почему отклонена |
|---|---|---|
| Размерность (MRL) | **768d** (~15 МБ индекс int8) | `512d` (~10 МБ) экономит всего 5 МБ, но теряет 7 п.п. на чисто смысловых запросах (60% vs 67% Hit@5). |
| Среда на Android (этап 1) | **Внутри Obsidian WebView** (`wasm` по умолчанию, опция Force WebGPU в настройках) | Отдельное нативное NPU-приложение требует Kotlin/LiteRT, лицензии Gemma, переключения контекста через `obsidian://` и калибровки векторов NPU vs ONNX. Делаем только при доказанной необходимости. |
| Инференс Gemma в iframe | **`AutoModel` + `AutoTokenizer` → `outputs.sentence_embedding`** | `pipeline('feature-extraction')` в `transformers.js@4.2.0` жёстко читает `last_hidden_state` и игнорирует `sentence_embedding`. |
| Имя и ID плагина | **`seek-gemma` / «Seek Gemma»** | Оставить `seek` — риск перезатирания при «Update all plugins» и смешивания баз. |
| Деплой в vault | **Копирование файлов** (`npm run deploy:vault`) | Симлинки не синхронизируются через Syncthing на Android. |

## Ключевые проектные решения

1. **Реестр моделей (`src/model-registry.ts`):**
   - Расширить `ModelSpec` полями: `outputMode: 'cls' | 'sentence_embedding'`, `supportsWgsl: boolean`, `queryPrefix: string`, `webgpuModelFileName?: string`, `approxSizeMB: number`.
   - Зарегистрировать `EMBEDDING_GEMMA_300M_Q4` (`onnx-community/embeddinggemma-300m-ONNX`, revision `5090578d9565bb06545b4552f76e6bc2c93e4a66`, `dim: 768`, `dtype: 'q4'`, `outputMode: 'sentence_embedding'`, `supportsWgsl: false`, `queryPrefix: 'task: search result | query: '`, `webgpuModelFileName: 'model_no_gather'`, `approxSizeMB: 215`) и сделать его `ACTIVE_MODEL_KEY`.
   - `probeModelDownloaded` проверяет наличие любого файла весов `.onnx_data` из `spec.files` (а для однофайловых моделей — `.onnx`).

2. **Подготовка текстов (`src/token-budget.ts`, `src/chunker.ts`):**
   - `embedInput(c)` возвращает `title: ${title || 'none'} | text: ${c.content}` (с `\n\n${suffix}` при наличии `suffix`), прогнанный через `collapsePadding` и cap.
   - `CHUNKER_VERSION` повышается `12 → 13`, чтобы гарантировать изоляцию `chunk_id` и пересчёт бюджета 512 токенов с учётом префикса.

3. **Выбор бэкенда (`src/platform.ts`, `src/types.ts`):**
   - Когда `supportsWgsl === false`:
     - Desktop / iPad (`auto`) → `'auto'` (ORT WebGPU → WASM).
     - Mobile (`auto`) → `'wasm'` (без прогрева 72 WebGPU-шейдеров; единичный запрос на Pixel 10 Pro быстрый и без риска OOM WebGPU).
     - Ручной `override === 'webgpu'` → `'auto'` (пробует ORT WebGPU даже на мобиле с безопасным откатом на WASM, как в оригинале).
     - Ручной `override === 'wasm'` → `'wasm'`.

4. **Рантайм в iframe (`src/iframe-runner.ts`):**
   - При `OUTPUT_MODE === 'sentence_embedding'` загрузка через `AutoModel.from_pretrained` + `AutoTokenizer.from_pretrained` и обёртка-шим с контрактом `pipeline(texts, opts) → { data, dims, dispose }` + `.tokenizer` + `.model`.
   - Шим читает строго `outputs.sentence_embedding` (ошибка, если выход отсутствует), L2-нормализация не портит единичный вектор, `sliceAndRenormalize` и явный `dispose()` освобождают `inputs`, `outputs.last_hidden_state` и `outputs.sentence_embedding`.
   - На WebGPU с `WEBGPU_MODEL_FILE_NAME === 'model_no_gather'` сначала пробуется `model_no_gather_q4`, при ошибке — стандартный `model_q4` (и далее WASM с `overrideGlueForWasm`).
   - В `embedText(text)` добавляется `QUERY_PREFIX` до токенизации и выбора `selectQueryBucket`.
   - При `!SUPPORTS_WGSL` ветка `loadWgsl` не вызывается.

5. **Изоляция, деплой и проверка:**
   - `manifest.json`: `id: "seek-gemma"`, `name: "Seek Gemma"`, `version: "1.3.0-gemma.1"`.
   - `scripts/deploy-vault.mjs`: копирует `main.js`, `manifest.json`, `styles.css` в `<vault>/.obsidian/plugins/seek-gemma/` и сверяет SHA-256.
   - `scripts/verify-gemma-parity.mjs`: проверяет в Node на `@huggingface/transformers@4.2.0` косинус `>= 0.999` против Python-векторов из `bench/cache/gemma_q4.npy` / `bench.py`.
   - Оставляется на усмотрение исполнителя: внутреннее именование хелперов в `iframe-runner.ts` и текст диагностики, не ломающий существующий формат отчётов.
