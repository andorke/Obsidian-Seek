# Folder Priorities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить настраиваемые приоритеты директорий в поиск Seek (`rank()` + гарантия отбора на Stage-1) и UI управления приоритетами в разделе Relevance настроек.

**Architecture:** Чистый модуль `src/folder-priority.ts` отвечает за нормализацию путей, поиск самого длинного совпадающего префикса (`matchFolderRule`), вычисление скалярного буста (`resolveFolderBoost`), иммутабельное редактирование списка и сбор папок хранилища (`collectVaultFolders`). `src/ranker.ts` применяет `folderBoost` в `final`, `src/binary.ts` / `src/binary-worker.ts` / `src/binary-scorer.ts` + `src/search.ts` добирают позитивно-приоритетные кандидаты в одном Stage-1 скане без повторного прохода, а `src/settings-tab.ts` + `styles.css` добавляют подбор папок с автокомплитом и 4-кнопочным переключателем уровней.

**Tech Stack:** TypeScript 5.6, Vitest 2.1, esbuild 0.24, Obsidian Plugin API, CSS theme variables (zero hardcoded hex colors).

**Spec:** `docs/superpowers/specs/2026-12-01-folder-priorities-design.md`

## Global Constraints

- Десктопная и планшетная модалка поиска не затрагиваются (никаких новых кнопок/чипсов в десктопной выдаче; только `Display scores` debug-строка дополняется `· folder ±X.XX` при включённом `showScores` и ненулевом бусте).
- Цвета новых CSS-правил строятся строго на переменных темы Obsidian (`var(--background-*)`, `var(--interactive-accent)` и др.), без жёстких hex-кодов.
- Иммутабельные обновления `folderPriorities` — запрещено мутировать `DEFAULT_SETTINGS.folderPriorities`.
- Совместимость с оффлайн-воркером `binary-worker.ts` и синхронным мобильным фоллбэком: единый `binaryCandidates(...)` с опциональными параметрами, побитово идентичный результат.
- Все существующие тесты (`vitest run`) и `tsc --noEmit` обязаны оставаться зелёными.

## Review Focus

1. Вложенные правила + отрицание: если `ZETTELKASTEN` = `low` (+0.06), а `ZETTELKASTEN/drafts` = `demote` (-0.12), заметка в `ZETTELKASTEN/drafts/a.md` должна получить только `-0.12` и **не** должна попадать в `boostMask` положительного добора Stage-1.
2. Граница префикса: правило `brain` / `ZETTELKASTEN/BRAIN` не должно совпадать с `brainstorm/note.md` или `ZETTELKASTEN/BRAIN2/note.md`.
3. Взаимодействие с inline-фильтром и удалёнными строками: `buildBoostCandidateMask` обязан пересекаться с `mask` (`validRows` + inline `#tag`/`path:`/`-term`), чтобы скрытые/фильтрованные заметки никогда не пролезли через приоритетный добор.
4. Мутация дефолтов и кривой JSON: `migrateSettings` при битом/дублирующемся `folderPriorities` в `data.json` не ломает старт, а `renderReset` не разделяет одну ссылку массива с `DEFAULT_SETTINGS`.
5. Мобильные настройки `.is-phone .seek-settings`: длинный путь папки и 4 кнопки (`Demote | Low | Med | High`) не переполняют карточку по ширине и стили не завязаны на hover.

---

### Task 1: Модель правил, нормализация префиксов и коллектор папок

**Files:**
- Create: `src/folder-priority.ts`
- Modify: `src/types.ts`
- Test: `src/folder-priority.test.ts`
- Test: `src/settings-migrate.test.ts`

**Interfaces:**
- Produces in `src/types.ts`:
  - `export type FolderPriorityLevel = 'demote' | 'low' | 'medium' | 'high';`
  - `export interface FolderPriorityRule { path: string; level: FolderPriorityLevel; }`
  - `export const FOLDER_PRIORITY_BOOST: Record<FolderPriorityLevel, number>` (`demote: -0.12, low: 0.06, medium: 0.12, high: 0.25`)
  - `SeekSettings.folderPriorities: FolderPriorityRule[]` (default `[]`)
  - `ScoredChunk['ranking_signals']` optional `folder_boost?: number`
- Produces in `src/folder-priority.ts`:
  - `normalizeFolderPrefix(rawPath: string): string`
  - `sanitizeFolderPriorities(raw: unknown): FolderPriorityRule[]`
  - `matchFolderRule(notePath: string, rules: readonly FolderPriorityRule[]): FolderPriorityRule | null`
  - `resolveFolderBoost(notePath: string, rules: readonly FolderPriorityRule[]): number`
  - `upsertFolderPriority(rules: readonly FolderPriorityRule[], path: string, level: FolderPriorityLevel): FolderPriorityRule[]`
  - `removeFolderPriority(rules: readonly FolderPriorityRule[], path: string): FolderPriorityRule[]`
  - `collectVaultFolders(app: VaultFolderSource): VaultFolderInfo[]` (`{ path: string; noteCount: number }`)
  - `buildBoostCandidateMask(chunks: ReadonlyArray<{ note_path: string }>, baseMask: boolean[] | null | undefined, rules: readonly FolderPriorityRule[]): boolean[] | null`

- [ ] **Step 1: Write failing tests** in `src/folder-priority.test.ts` (cover `normalizeFolderPrefix`, boundary safety `BRAIN` vs `BRAIN2`, longest-prefix override `ZETTELKASTEN` low vs `ZETTELKASTEN/BRAIN` high, `ZETTELKASTEN/drafts` demote inside parent, `upsertFolderPriority`/`removeFolderPriority` immutability, `collectVaultFolders` nested note counts skipping `.obsidian`/root, and `buildBoostCandidateMask` honoring `baseMask` + skipping `<= 0` demotes) and corrupt-array/duplicate sanitization test in `src/settings-migrate.test.ts`.
- [ ] **Step 2: Run tests to verify RED**
  Run: `npx vitest run src/folder-priority.test.ts src/settings-migrate.test.ts`
  Expected: FAIL (missing `folder-priority.ts` / `folderPriorities`).
- [ ] **Step 3: Implement types & helper module**
  - Add `FolderPriorityLevel`, `FolderPriorityRule`, `FOLDER_PRIORITY_BOOST`, `SeekSettings.folderPriorities`, `ScoredChunk.ranking_signals.folder_boost?` to `src/types.ts`, plus sanitize `raw.folderPriorities` in `migrateSettings(raw)` when present.
  - Create `src/folder-priority.ts` implementing all exported helpers cleanly.
- [ ] **Step 4: Run tests and typecheck to verify GREEN**
  Run: `npm run typecheck && npx vitest run src/folder-priority.test.ts src/settings-migrate.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit Task 1**
  Commit: `feat: добавить модель приоритетов директорий и резолвер префиксов`

---

### Task 2: Интеграция буста в `rank()` и дебаг-строку выдачи

**Files:**
- Modify: `src/ranker.ts`
- Modify: `src/search.ts` (`rankConfig`, `fusedTop50`)
- Modify: `src/search-modal.ts` (`showScores` debug line)
- Test: `src/ranker.test.ts`
- Test: `src/search-modal-md3.test.ts`

**Interfaces:**
- Consumes: `FolderPriorityRule`, `resolveFolderBoost`, `matchFolderRule`
- Produces:
  - `RankingConfig.folderPriorities?: readonly FolderPriorityRule[]`
  - `RankBreakdown.folderBoost: Float64Array`
  - `final[i] = hybrid[i] + config.recencyEpsilon * recency[i] + titleBoost[i] + folderBoost[i]`

- [ ] **Step 1: Write failing tests**
  - In `src/ranker.test.ts`: test boosted `ZETTELKASTEN/BRAIN` outranks near-tie non-boosted note, nested rule uses longest prefix, `demote` sinks folder without erasing an overwhelmingly strong semantic/lexical hit, empty `folderPriorities` leaves scores unchanged, and `ranking_signals.folder_boost` is set only when non-zero.
  - In `src/search-modal-md3.test.ts`: verify `.seek-result-score` renders `· folder +0.25` when `settings.showScores = true` and `folder_boost = 0.25`.
- [ ] **Step 2: Run tests to verify RED**
  Run: `npx vitest run src/ranker.test.ts src/search-modal-md3.test.ts`
  Expected: FAIL on missing `folderPriorities` / `folder_boost` formatting.
- [ ] **Step 3: Implement ranking & display formatting**
  - Update `RankingConfig`, `RankBreakdown`, `rank()` in `src/ranker.ts`.
  - Pass `folderPriorities: this.settings.folderPriorities` in `src/search.ts` (`rankConfig`) and include `folder_boost` in `fusedTop50` when non-zero.
  - Update `showScores` label formatting in `src/search-modal.ts`.
- [ ] **Step 4: Verify GREEN**
  Run: `npm run typecheck && npx vitest run src/ranker.test.ts src/search-modal-md3.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit Task 2**
  Commit: `feat: учитывать приоритет директорий в ранжировании и дебаг-метриках`

---

### Task 3: Гарантия отбора приоритетных папок на Stage-1

**Files:**
- Modify: `src/pool.ts` (`priorityPoolCaps`)
- Modify: `src/binary.ts` (`binaryCandidates` trailing `extraMask`, `extraTopN`)
- Modify: `src/binary-worker.ts`
- Modify: `src/binary-scorer.ts`
- Modify: `src/search.ts` (`buildBoostCandidateMask`, Stage-1 binary + BM25 union)
- Test: `src/binary-scorer.test.ts`
- Test: `src/search-stage1-priority.test.ts` (or in `src/folder-priority.test.ts` / `src/binary-scorer.test.ts`)

**Interfaces:**
- Consumes: `buildBoostCandidateMask` (`src/folder-priority.ts`)
- Produces:
  - `priorityPoolCaps(caps: PoolCaps): { binary: number; bm25: number }` (`min(100, caps.binary)`, `min(60, caps.bm25)`) in `src/pool.ts`
  - Updated `binaryCandidates(queryVec, packed, n, bytesPerVec, topN, mask, extraMask?, extraTopN?)` + matching `binaryCandidatesAsync` / worker protocol

- [ ] **Step 1: Write failing tests**
  - In `src/binary-scorer.test.ts`: verify `binaryCandidates` / `binaryCandidatesAsync` returns primary `topN(mask)` unioned with deduplicated `topExtra(extraMask)` in a single call, and survives worker `extraMaskU8` round-trip.
  - Add Stage-1 test proving a chunk inside `ZETTELKASTEN/BRAIN` excluded from global top-`caps` still enters the candidate union via `extraMask` when `boost > 0`, while chunks filtered out by `mask` or nested `demote` stay excluded.
- [ ] **Step 2: Run tests to verify RED**
  Run: `npx vitest run src/binary-scorer.test.ts`
  Expected: FAIL (extra arguments ignored / unsupported).
- [ ] **Step 3: Implement single-pass Stage-1 union**
  - Add `priorityPoolCaps` to `src/pool.ts`.
  - Update `binaryCandidates` in `src/binary.ts`, `WorkerInMsg` handler in `src/binary-worker.ts`, and `BinaryScorerWorker.score` / `binaryCandidatesAsync` in `src/binary-scorer.ts`.
  - Wire `buildBoostCandidateMask` in `src/search.ts` for both `binaryCandidatesAsync` and `bm25Scores` (`topNIndices`), keeping `binaryCount + bm25Count + recencyCount === unionSet.size`.
- [ ] **Step 4: Verify GREEN + production build**
  Run: `npm run typecheck && npx vitest run src/binary-scorer.test.ts src/binary.test.ts src/quota-preempt.test.ts && npm run build`
  Expected: PASS and `esbuild` worker IIFE builds cleanly.
- [ ] **Step 5: Commit Task 3**
  Commit: `feat: добирать кандидатов из приоритетных папок в одном проходе Stage-1`

---

### Task 4: UI настройки приоритетов директорий и стили (`Relevance`)

**Files:**
- Modify: `src/settings-tab.ts`
- Modify: `styles.css`
- Test: `src/folder-priority-ui.test.ts`
- Test: `src/plugin-isolation.test.ts`

**Interfaces:**
- Consumes: `collectVaultFolders`, `upsertFolderPriority`, `removeFolderPriority`, `normalizeFolderPrefix`, `FolderPriorityRule`, `FolderPriorityLevel`
- Exports testable helper/method or renders cleanly via exported `renderFolderPriorityControls(containerEl, opts)` used by `SeekSettingTab.renderFolderPriorities` so Node fake-DOM tests exercise real DOM behavior without fragile Obsidian `SettingTab` stubs.

- [ ] **Step 1: Write failing tests**
  - Create `src/folder-priority-ui.test.ts`: render folder priorities UI over fake vault folders (`ZETTELKASTEN/BRAIN` 1499 notes, `UNSORTED WORK` 254 notes), verify typing `'brain'` shows `ZETTELKASTEN/BRAIN` suggestion with note count, clicking suggestion calls `onChange` with `[{ path: 'ZETTELKASTEN/BRAIN', level: 'high' }]` without mutating input array, changing level button updates to `'medium'`, clicking remove deletes row, and empty state renders helpful message.
  - Extend `src/plugin-isolation.test.ts`: verify `.seek-settings .seek-fp-*` rules exist in `styles.css` with zero hardcoded hex colors.
- [ ] **Step 2: Run tests to verify RED**
  Run: `npx vitest run src/folder-priority-ui.test.ts src/plugin-isolation.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement UI in `src/settings-tab.ts` and CSS in `styles.css`**
  - Update `renderPipeline` `Bonuses` sub-labels (`recency · title · folders`).
  - Add exported `renderFolderPrioritySection` / `SeekSettingTab.renderFolderPriorities` inside `renderRelevance()` (with searchable folder autocomplete dropdown, Add button, live nested note counts, 4-stage `Demote | Low | Med | High` segmented pills, and `×` remove).
  - Fix `renderReset` to reset `folderPriorities: []` without sharing `DEFAULT_SETTINGS.folderPriorities` array reference.
  - Add `.seek-settings .seek-fp-*` desktop + `.is-phone .seek-settings .seek-fp-*` mobile MD3 card styles to `styles.css` strictly via Obsidian CSS vars / `--seek-md-*`.
- [ ] **Step 4: Run full check suite**
  Run: `npm run typecheck && npm test && npm run build`
  Expected: PASS (`0` failures; benchmark in `src/binary.test.ts` skipped without `BENCH=1`).
- [ ] **Step 5: Commit Task 4**
  Commit: `feat: добавить UI настройки приоритетов директорий и стили`
