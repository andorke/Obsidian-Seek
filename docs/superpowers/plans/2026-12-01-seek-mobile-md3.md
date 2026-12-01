# Seek Gemma Mobile Material Design 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Перестроить мобильный UI поиска (`SeekSearchModal`) и мобильных настроек (`SeekSettingTab`) плагина Seek Gemma под концепт **01 · Topaz Material You** (MD3 Expressive Bottom Sheet в цветах активной темы Obsidian без хардкода палитры), не затрагивая десктоп, планшет и логику ранжирования/поиска.

**Architecture:** Слой MD3-поверхностей и акцентов строится в `styles.css` через CSS-переменные Obsidian и `color-mix()` с безопасным fallback. Внутренний порядок элементов в `.seek-modal.seek-mobile:not(.seek-tablet) .modal-content` переставляется через flex `order`, чтобы `PillQueryField` оставался прямым потомком `.modal-content` (сохраняя `.seek-sugg-open`), но визуально лежал в нижней зоне под большим пальцем с раскрытием подсказок `.seek-sugg` вверх. Чистая логика переключения стратегии, форматирования `%`-бейджа и префиксов операторов вынесена в тестируемые функции без jsdom.

**Tech Stack:** TypeScript 5.6 (`strict`), Obsidian Plugin API, CSS custom properties + `color-mix()`, Vitest 2.1 (Node environment, без jsdom), esbuild.

**Spec:** `docs/superpowers/specs/2026-12-01-seek-mobile-md3-design.md`

## Global Constraints

- Не менять плагин `Мама` (`~/pet_projects/mama`).
- Не зашивать hex/rgb-цвета в новых CSS-правилах (`styles.css`): все цвета MD3-поверхностей, акцентов и границ выводятся только из переменных темы Obsidian (`--background-primary`, `--background-secondary`, `--interactive-accent`, `--text-accent`, `--text-normal`, `--text-muted`, `--text-on-accent`, `--background-modifier-border`) через fallback + `@supports (background: color-mix(...))`.
- Не менять раскладку и поведение Desktop (`:not(.seek-mobile)`) и Tablet (`.seek-mobile.seek-tablet`).
- Не выдумывать 3-й режим поиска: переключение режима ограничено двумя существующими стратегиями — `Balanced` (`DEFAULT_SETTINGS.denseWeight = 0.85`) и `Keyword focused` (`0.3`).
- Сохранить в блоке `.seek-modal.seek-mobile.modal { ... }` ссылки на `var(--safe-area-inset-top` и `var(--header-height` (требует тест `plugin-isolation.test.ts:140`).
- Весь UI-код использует `activeDocument` / `activeWindow` (popout-safety), текст интерфейса в Seek — на английском в едином стиле плагина.

## Review Focus

- `PillQueryField.triggerOperator(opToken)` при повторном тапе или после текста с/без пробела не должен склеивать токен со словом и не должен плодить дубли `# #` или `path: path:` → пинится unit-тестами `appendOperatorPrefix` в Task 2.
- Разграничение телефон vs планшет vs десктоп: при `Platform.isMobile = true, Platform.isTablet = true` шторка телефона `.seek-mobile-sheet` и нижний док не должны включаться → пинится unit-тестом `isPhoneModal(mobile, tablet)` и проверкой условий в Task 1 и Task 3.
- Бейдж уверенности `badgeEl` и чип `after:` на edge-кейсах: на некалиброванном корпусе (`strength === null` / `< 200` заметок) или чисто фильтровом запросе (`hasTextQuery === false`) бейдж не рендерится; при `recencyEpsilon <= 0` чип `after:` скрыт → пинится unit-тестами в Task 1 и Task 3.
- Переключение стратегии (`Balanced` ↔ `Keyword`) из модалки должно сохранять `denseWeight` через `onSaveSettings`, обновлять подпись кнопки и перезапускать непустой поиск с новым весом, не теряя при этом фильтр-пилюли → пинится тестом `SeekSearchModal` в Task 3.
- Перекрытие/обрезка выпадающего меню `.seek-sugg` при перемещении `.seek-q` в низ шторки: в `.seek-modal.seek-mobile:not(.seek-tablet) .seek-sugg` обязательно `bottom: calc(100% + 8px); top: auto;`, а на `.seek-settings` телефонный стиль ограничен `.is-phone` → пинится CSS-инвариантными тестами в Task 4.

---

### Task 1: Общие хелперы стратегии поиска и чистые функции мобильного UI

**Files:**
- Modify: `src/types.ts:640-676`
- Modify: `src/settings-tab.ts:157-166,716-724`
- Create: `src/mobile-ui.ts`
- Test: `src/mobile-ui.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_SETTINGS` из `src/types.ts`.
- Produces (`src/types.ts`): `SearchStrategy = 'balanced' | 'keyword'`, `STRATEGY_VALUE: Record<SearchStrategy, number>`, `strategyOf(denseWeight: number): SearchStrategy`, `nextStrategy(denseWeight: number): SearchStrategy`.
- Produces (`src/mobile-ui.ts`): `isPhoneModal(isMobile: boolean, isTablet: boolean): boolean`, `formatMatchBadgePercent(strength: number | null | undefined, hasTextQuery: boolean, scoresMeaningful: boolean): string | null`.

- [ ] **Step 1: Write the failing test**

Создать `src/mobile-ui.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, STRATEGY_VALUE, strategyOf, nextStrategy } from './types';
import { isPhoneModal, formatMatchBadgePercent } from './mobile-ui';

describe('search strategy helpers', () => {
    it('maps denseWeight around 0.55 midpoint and toggles cleanly', () => {
        expect(strategyOf(DEFAULT_SETTINGS.denseWeight)).toBe('balanced');
        expect(strategyOf(0.3)).toBe('keyword');
        expect(nextStrategy(DEFAULT_SETTINGS.denseWeight)).toBe('keyword');
        expect(nextStrategy(0.3)).toBe('balanced');
        expect(STRATEGY_VALUE.balanced).toBe(DEFAULT_SETTINGS.denseWeight);
        expect(STRATEGY_VALUE.keyword).toBe(0.3);
    });
});

describe('mobile modal UI helpers', () => {
    it('enables phone bottom sheet only when mobile and not tablet', () => {
        expect(isPhoneModal(false, false)).toBe(false);
        expect(isPhoneModal(true, true)).toBe(false);
        expect(isPhoneModal(true, false)).toBe(true);
    });

    it('formats confidence badge independently of showScores but only when calibrated + text query', () => {
        expect(formatMatchBadgePercent(0.936, true, true)).toBe('94%');
        expect(formatMatchBadgePercent(0.8, false, true)).toBeNull();
        expect(formatMatchBadgePercent(0.8, true, false)).toBeNull();
        expect(formatMatchBadgePercent(null, true, true)).toBeNull();
        expect(formatMatchBadgePercent(undefined, true, true)).toBeNull();
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/mobile-ui.test.ts`
Expected: FAIL (`STRATEGY_VALUE`, `./mobile-ui` not exported).

- [ ] **Step 3: Implement shared strategy helpers in `src/types.ts`, update `src/settings-tab.ts`, and create `src/mobile-ui.ts`**

- В `src/types.ts` экспортировать `SearchStrategy`, `STRATEGY_VALUE` (`{ balanced: DEFAULT_SETTINGS.denseWeight, keyword: 0.3 }`), `strategyOf(denseWeight: number): SearchStrategy` и `nextStrategy(denseWeight: number): SearchStrategy`.
- В `src/settings-tab.ts` удалить локальные дубли `Strategy` / `STRATEGY_VALUE` / `strategyOf` и импортировать их из `./types`.
- В `src/mobile-ui.ts` реализовать `isPhoneModal` и `formatMatchBadgePercent` с краткими JSDoc-комментариями.

- [ ] **Step 4: Run test + typecheck to verify they pass**

Run: `npm run typecheck && npx vitest run src/mobile-ui.test.ts`
Expected: PASS (typecheck exit 0, `src/mobile-ui.test.ts` all pass).

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/settings-tab.ts src/mobile-ui.ts src/mobile-ui.test.ts
git commit -m "feat: вынести общие хелперы стратегии поиска и мобильного UI"
```

---

### Task 2: `PillQueryField` — быстрый вызов операторов и кнопка очистки

**Files:**
- Modify: `src/query-field.ts:230-370,940-965`
- Modify: `src/query-field.test.ts`

**Interfaces:**
- Produces (`src/query-field.ts`): `appendOperatorPrefix(current: string, opToken: string): string` (pure export), `PillQueryField.triggerOperator(opToken: string): void`, `PillQueryField.clearQuery(): void`, DOM элемент `.seek-q-clear` внутри `.seek-q`.

- [ ] **Step 1: Write the failing test**

В `src/query-field.test.ts` добавить блок тестов для `appendOperatorPrefix`:
```typescript
import { propPillNumericError, appendOperatorPrefix } from './query-field';

describe('appendOperatorPrefix', () => {
    it('returns the operator directly on an empty query', () => {
        expect(appendOperatorPrefix('', '#')).toBe('#');
        expect(appendOperatorPrefix('   ', 'path:')).toBe('');
        // wait: normalize whitespace rule so empty/whitespace-only starts cleanly:
    });
});
```
Точные кейсы в тесте:
- `appendOperatorPrefix('', '#') === '#'`
- `appendOperatorPrefix('   ', 'path:') === 'path:'`
- `appendOperatorPrefix('offline', '#') === 'offline #'`
- `appendOperatorPrefix('offline ', 'after:') === 'offline after:'`
- `appendOperatorPrefix('#', '#') === '#'` (повторный тап не дублирует)
- `appendOperatorPrefix('offline path:', 'path:') === 'offline path:'` (повторный тап не дублирует)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/query-field.test.ts`
Expected: FAIL with `appendOperatorPrefix is not a function` / undefined export.

- [ ] **Step 3: Implement `appendOperatorPrefix`, `clearBtn`, `triggerOperator`, `clearQuery` in `src/query-field.ts`**

- Экспортировать `appendOperatorPrefix(current: string, opToken: string): string`: если `current.trim() === ''` → вернуть `opToken`; если уже оканчивается на `opToken` (отдельный токен в конце) → вернуть `current`; иначе добавить пробел при отсутствии хвостового пробела и присоединить `opToken`.
- В конструкторе `PillQueryField`:
  - Добавить `<button type="button" class="seek-q-clear" aria-label="Clear search">` после `.seek-field` (с иконкой `x` через `setIcon`), вешая `mousedown` `preventDefault()` + `click` -> `this.clearQuery()`, с `this.clearBtnEl.toggle(!empty)` внутри `updatePlaceholder()` и классом `.has-query` на `this.rootEl`.
  - В обработчике `this.rootEl.addEventListener('mousedown', ...)` пропускать `t.closest('.seek-q-clear')` наряду с `.seek-pill` / `.seek-sugg`.
- Добавить метод `triggerOperator(opToken: string): void`: обновляет `this.editEl.textContent = appendOperatorPrefix(this.readText(), opToken)`, фокусирует `this.editEl`, ставит `caretToEnd(this.editEl)`, вызывает `this.refresh()`, и помечает `this.menuEngaged = this.sugg.open`.
- Добавить метод `clearQuery(): void`: сбрасывает `this.tokens = []`, `this.selectedPill = null`, `this.editEl.textContent = ''`, вызывает `this.renderPills()`, фокусирует `this.editEl`, вызывает `this.refresh()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run typecheck && npx vitest run src/query-field.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/query-field.ts src/query-field.test.ts
git commit -m "feat: добавить триггер фильтров и кнопку очистки в PillQueryField"
```

---

### Task 3: `SeekSearchModal` & `main.ts` — Bottom Sheet разметка, чипы фильтров, бейдж `%` и кнопка `[[Link]]`

**Files:**
- Modify: `src/search-modal.ts:190-206,398-545,875-1275`
- Modify: `src/main.ts:2110-2135`
- Create: `src/search-modal-md3.test.ts`

**Interfaces:**
- Consumes: `isPhoneModal`, `formatMatchBadgePercent` из `src/mobile-ui.ts`; `strategyOf`, `nextStrategy`, `STRATEGY_VALUE` из `src/types.ts`; `PillQueryField.triggerOperator` из `src/query-field.ts`.
- Produces: `SeekSearchModal` (новый опциональный последний параметр `onSaveSettings?: () => Promise<void> | void` с сохранением обратной совместимости всех вызовов), классы `.seek-mobile-sheet` (на `containerEl`), `.seek-sheet-head`, `.seek-mobile-chips`, `.seek-result-badge`, `.seek-result-linkbtn`.

- [ ] **Step 1: Write the failing test**

Создать `src/search-modal-md3.test.ts` по шаблону DOM-fake из `src/open-method.test.ts` (используя минимальный fake DOM helper на базе plain objects/Node без jsdom, либо тестируя методы `toggleSearchStrategy()` и мобильную разметку через lightweight mock elements `createDiv`/`createEl`/`createSpan`/`toggleClass`):
- Тест 1: `toggleSearchStrategy()` переключает `settings.denseWeight` (`0.85 -> 0.3 -> 0.85`), вызывает `onSaveSettings` и перезапускает активный непустой поиск (`scheduleSearch(lastQuery, true)`).
- Тест 2: мобильная панель (`Platform.isMobile = true, Platform.isTablet = false`) создаёт `.seek-sheet-head`, вешает `.seek-mobile-sheet` на `containerEl`, создаёт `.seek-mobile-chips` без чипа `after:` когда `recencyEpsilon === 0` и с чипом `after:` когда `recencyEpsilon > 0`.
- Тест 3: карточка результата в телефоне показывает `badgeEl` (`94%`) при калиброванном корпусе даже если `showScores === false`, а на десктопе или некалиброванном индексе `badgeEl` скрыт; нажатие на `.seek-result-linkbtn` вызывает `insertResultLink` и не открывает заметку.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/search-modal-md3.test.ts`
Expected: FAIL (`toggleSearchStrategy` / `.seek-sheet-head` / `onSaveSettings` not implemented).

- [ ] **Step 3: Implement mobile MD3 modal chrome, chip dock, result badge & `[[Link]]` button in `src/search-modal.ts` and wire `onSaveSettings` in `src/main.ts`**

- В `SeekSearchModal`:
  - Добавить `private onSaveSettings?: () => Promise<void> | void` в конец конструктора.
  - В `onOpen()` при `isPhoneModal(Platform.isMobile, Platform.isTablet)`:
    - Вешать `seek-mobile-sheet` на `this.containerEl`.
    - Вызывать `this.buildSheetHeader(contentEl)` (drag-handle `.seek-sheet-handle` + строка с названием `this.pluginName` и бейджем состояния модели `.seek-sheet-state` `'Ready'` / `'Loading model…'` / `'Model error'`).
    - После `resultsEl` вызывать `this.buildMobileChips(contentEl)`: чипы `#tag` (`field.triggerOperator('#')`), `folder/` (`field.triggerOperator('path:')`), условный `after:` (`if (this.settings.recencyEpsilon > 0)` → `field.triggerOperator('after:')`), и чип-переключатель режима (`Balanced` / `Keyword`) через `this.toggleSearchStrategy()`. На `mousedown` чипов ставить `e.preventDefault()`, чтобы не сбрасывать фокус клавиатуры, а потом вызывать `triggerOperator`.
    - Обновлять `sheetStateEl` при разрешении/ошибке `modelReadyPromise` в `onOpen()`.
    - На `resultsEl` и `bannerSlot`: добавлять/обновлять класс `.seek-has-recents` / `.seek-has-results` при необходимости.
  - В `SeekResultRow` (`ensureRow`, `applyRow`):
    - Создать `badgeEl = top.createSpan({ cls: 'seek-result-badge' })` (`badgeEl.hide()` по умолчанию).
    - В `applyRow`: через `formatMatchBadgePercent(strength, hasTextQuery, scoresMeaningful)` обновлять `badgeEl` (`setText` + `show()/hide()`), когда `isPhoneModal(Platform.isMobile, Platform.isTablet)`. Существующая строка `scoreEl` (`this.settings.showScores`) работает как прежде (в CSS на телефоне можно скрыть дубль `Matching %` или оставить компактные бусты).
    - В `ensureRow`: создать `linkBtn = el.createEl('button', { cls: 'seek-result-linkbtn', text: '[[Link]]', attr: { type: 'button', 'aria-label': 'Insert wikilink' } })`, скрытый на десктопе по CSS; по клику `e.stopPropagation(); this.insertResultLink(row.data);`. (Хранится в `SeekResultRow` или в `.seek-result-foot` вместе с `metaEl`, чтобы на мобиле meta + `[[Link]]` стояли в одной нижней строке карточки!).
  - Добавить `public`/`private` `toggleSearchStrategy(): void` (для тестирования — чистый метод `toggleStrategy()`): переключает `this.settings.denseWeight = STRATEGY_VALUE[nextStrategy(this.settings.denseWeight)]`, обновляет текст/состояние кнопки режима, вызывает `void this.onSaveSettings?.()`, и если `this.lastQuery.trim()` не пуст, вызывает `this.scheduleSearch(this.lastQuery, true)`.
- В `src/main.ts:2116-2132`: передать `() => this.saveSettings()` последним аргументом в `new SeekSearchModal(...)`.

- [ ] **Step 4: Run tests + typecheck**

Run: `npm run typecheck && npx vitest run src/search-modal-md3.test.ts src/open-method.test.ts src/plugin-isolation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/search-modal.ts src/main.ts src/search-modal-md3.test.ts
git commit -m "feat: перенести мобильную модалку поиска Seek на нижнюю шторку MD3"
```

---

### Task 4: Стили MD3 Dynamic Topaz для поиска и мобильных настроек (`styles.css`)

**Files:**
- Modify: `styles.css:50-165,420-470,565-795,990-1383`
- Modify: `src/plugin-isolation.test.ts:140-148`

**Interfaces:**
- Consumes: классы `.seek-modal-container.seek-mobile-sheet`, `.seek-modal.seek-mobile:not(.seek-tablet)`, `.seek-sheet-head`, `.seek-mobile-chips`, `.seek-q-clear`, `.seek-result-badge`, `.seek-result-linkbtn`, `.seek-status-metrics`, `.is-phone .seek-settings`.

- [ ] **Step 1: Write failing CSS structural tests in `src/plugin-isolation.test.ts`**

Добавить тесты в `src/plugin-isolation.test.ts`:
- Проверить сохранность `.seek-modal.seek-mobile.modal { ... }` (содержит `var(--safe-area-inset-top` и `var(--header-height`).
- Проверить наличие секции `.seek-modal.seek-mobile:not(.seek-tablet)` с MD3-переменными `--seek-md-surface` (без захардкоженных `#hex` внутри новых MD3-правил), `border-radius: 28px 28px 0 0`, нижним выравниванием `.seek-mobile-sheet` и раскрытием `.seek-sugg` вверх (`bottom:` + `top: auto`).
- Проверить правило 2-строчного сниппета (`-webkit-line-clamp: 2`) на телефоне и наличие мобильных MD3-карточек `.is-phone .seek-settings .setting-item`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/plugin-isolation.test.ts`
Expected: FAIL (новые CSS-правила ещё не добавлены в `styles.css`).

- [ ] **Step 3: Apply Topaz Material Design 3 styles in `styles.css` (plus small DOM wrapper `.seek-status-metrics` in `src/settings-tab.ts` if needed)**

- В `src/settings-tab.ts` (`renderStatusCard`): обернуть `metric(...)` и `last` в `const metrics = card.createDiv({ cls: 'seek-status-metrics' })`, не меняя тексты и классы дочерних блоков (`seek-status-metric`, `seek-status-last`), чтобы на десктопе `display: contents` оставлял 1:1 текущий вид, а на `.is-phone` складывал метрики в аккуратную 2-колоночную плитку MD3.
- В `styles.css`:
  - Определить theme-proof токены `--seek-md-*` с fallback + `@supports (background: color-mix(...))` только на переменные Obsidian.
  - Перенести телефонный контейнер `.seek-modal-container.seek-mobile-sheet` в `align-items: flex-end;`, задать `.seek-modal.seek-mobile:not(.seek-tablet)` вид MD3 Bottom Sheet (`border-radius: 28px 28px 0 0`, `margin-top: 0`, `max-height: calc(var(--seek-vvh, 100vh) - var(--seek-top))`), сохранить `.seek-modal.seek-mobile.seek-tablet` нетронутым для планшетов.
  - Задать flex `order` внутри `.seek-modal.seek-mobile:not(.seek-tablet) .modal-content`: `1` (`.seek-sheet-head`) -> `2` (`.seek-banner-slot`) -> `3` (`.seek-results`) -> `4` (`.seek-mobile-chips`) -> `5` (`.seek-q`), скрыть `.seek-foot`.
  - Оформить `.seek-sheet-head`, `.seek-sheet-handle`, `.seek-sheet-state`, выровнять `.modal-header-button` в правый верхний угол шапки шторки.
  - Оформить `.seek-mobile-chips` и `.seek-chip` (горизонтальный скролл, `height: 34px`, капсула с `--seek-md-primary-container` в активном состоянии).
  - Оформить `.seek-q` в нижней док-панели (`background: var(--seek-md-surface-container)`, капсульный внутренний контейнер инпута `--seek-md-surface`, кнопка `.seek-q-clear`).
  - Развернуть `.seek-sugg` **вверх** (`bottom: calc(100% + 8px); top: auto; border-radius: 18px;`), а `.seek-modal.seek-mobile:not(.seek-tablet) .modal-content.seek-sugg-open` расширить до `min-height: min(360px, calc(var(--seek-vvh, 100vh) - var(--seek-top)))`.
  - Обновить мобильные карточки `.seek-result` (тональный `--seek-md-surface-low`, `18px`, `.is-selected` -> `--seek-md-primary-container`), 2-строчный `.seek-result-snippet`, бейдж `.seek-result-badge`, нижний ряд `.seek-result-foot` с кнопкой `.seek-result-linkbtn`, скрыть `<kbd>` на мобиле.
  - Обновить `.is-phone .seek-settings`: статус-карточка + 2-колоночная сетка `.seek-status-metrics`, тональные карточки `.setting-item`, скруглённые пилюли кнопок и `.seek-seg`.

- [ ] **Step 4: Run full Vitest suite, typecheck, and production build**

Run: `npm run typecheck && npm test && npm run build`
Expected: `typecheck` exit 0, все тесты Vitest проходят (за исключением условного бенчмарка `binary.test.ts` без `BENCH=1`), `Seek: production build complete`.

- [ ] **Step 5: Deploy to vault, verify Pixel sync & commit**

```bash
npm run deploy:vault
git add styles.css src/settings-tab.ts src/plugin-isolation.test.ts docs/superpowers/specs/2026-12-01-seek-mobile-md3-design.md docs/superpowers/plans/2026-12-01-seek-mobile-md3.md
git commit -m "feat: оформить мобильные стили Search Modal и настроек в Material Design 3"
```

---

## Self-Review

1. **Spec coverage:**
   - MD3-токены от переменных Obsidian (`theme-proof`, без хардкода hex): Task 4.
   - Bottom Sheet `.seek-mobile-sheet` с безопасным потолком `--seek-top` и сохранённым тестом `plugin-isolation`: Task 3 + Task 4.
   - Нижний док (`.seek-mobile-chips` + `.seek-q` + `Clear`) с открытием `.seek-sugg` вверх: Task 2 + Task 3 + Task 4.
   - Карточки с 2-строчным сниппетом, `%`-бейджем, кнопкой `[[Link]]` и переключателем `Balanced ↔ Keyword`: Task 1 + Task 3 + Task 4.
   - Мобильные настройки `.is-phone .seek-settings`: Task 1 + Task 4.
2. **Step scan:** каждый тест описан до кода, команды проверки и ожидаемый вывод указаны, тела функций не перегружены.
3. **Type consistency:** `SearchStrategy`, `STRATEGY_VALUE`, `strategyOf`, `nextStrategy`, `isPhoneModal`, `formatMatchBadgePercent`, `appendOperatorPrefix`, `triggerOperator`, `clearQuery` названы одинаково во всех задачах и блоках `Interfaces`.
4. **Scope check:** `Мама` не затрагивается, ранжирование/парсер/sidecar не меняются.
