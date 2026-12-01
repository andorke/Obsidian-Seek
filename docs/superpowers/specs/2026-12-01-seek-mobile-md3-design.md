# Дизайн: мобильный Material Design 3 UI для Seek Gemma на базе темы Obsidian (Концепт 01 · Topaz Material You)

Дата: 2026-12-01  
Репозиторий: `~/pet_projects/obsidian-seek`  
Визуальный референс: `~/pet_projects/research_other/obsidian-plugins-mobile-concepts-2026-12-01/index.html` (Концепт `01 · Topaz Material You`)

## Зачем

На телефоне (целевой девайс — Pixel 10 Pro, тема Obsidian **Blue Topaz** с акцентом `#7ec1d7`) текущий мобильный интерфейс Seek Gemma выглядит как «ужатый десктоп»:

1. Окно поиска открывается сверху под статус-баром — до строки ввода и фильтров неудобно тянуться большим пальцем.
2. Подсказки `#tag:`, `after:`, `path:` и недавние запросы не адаптированы под одноручный хват.
3. Карточки выдачи жёстко режут сниппет в 1 строку (`max-height: 1.4em`), строка уверенности (`Matching %`) теряется мелким моноширином снизу, а мобильного действия для быстрой вставки `[[ссылки]]` нет (есть только `Shift+Click` на десктопе).
4. Экран настроек `.is-phone .seek-settings` рендерится плоской простынёй без визуальной иерархии MD3 Expressive.

## Цели

1. Реализовать **Концепт 01 (Topaz Material You · MD3 Expressive Bottom Sheet)** для мобильного телефона в `Seek Gemma`:
   - В поиске (`.seek-modal.seek-mobile:not(.seek-tablet)`): нижняя шторка (`28px` скругление сверху), зона поиска и фильтров внизу под большим пальцем над клавиатурой, выпадающее автодополнение `.seek-sugg` **вверх** над строкой поиска, тональные карточки результатов с 2-строчным сниппетом, верхним бейджем `Matching %` и кнопкой вставки `[[Link]]`.
   - В настройках (`.is-phone .seek-settings`): тональные MD3-контейнеры, двухколоночная сетка метрик `Files` / `Chunks`, Expressive-пилюли переключателей и выразительная карточка состояния / прогресса переиндексации.
2. **Полная привязка к активной теме Obsidian (`theme-proof`):** никаких захардкоженных hex-цветов. Все MD3-роли (`surface`, `surface-container-low/high/highest`, `primary-container`, `on-primary-container`, `outline`) строятся от системных переменных Obsidian (`--background-primary`, `--background-secondary`, `--interactive-accent`, `--text-accent`, `--text-normal`, `--text-muted`, `--text-on-accent`, `--background-modifier-border`) через `color-mix()` (с безопасным fallback до `@supports`).
3. **Desktop и Tablet не ломаются:** `:not(.seek-mobile)` и `.seek-mobile.seek-tablet` сохраняют текущую десктопную / планшетную геометрию.

## Не-цели и анти-цели

- **Не трогаем плагин Мама** (`~/pet_projects/mama` явно исключён владельцем).
- **Не меняем логику ранжирования, поиска, парсера и sidecar** — только UI-слой (`styles.css`, `src/search-modal.ts`, `src/query-field.ts`, `src/settings-tab.ts`, `src/main.ts` для сохранения переключения стратегии, плюс вынесенный общий словарь стратегий если нужно).
- **Не выдумываем несуществующих режимов поиска:** в `settings-tab.ts` существуют ровно две стратегии (`Balanced` с `denseWeight = 0.85` и `Keyword focused` с `denseWeight = 0.3`).
- **Не ломаем существующие тесты и инварианты** (`plugin-isolation.test.ts` проверка `--safe-area-inset-top` и `--header-height` в `.seek-modal.seek-mobile.modal`, `open-method.test.ts`, popout-safe `activeDocument`/`activeWindow`).

## Архитектурные решения

### 1. Палитра MD3 от переменных Obsidian (`styles.css`)

В `.seek-modal.seek-mobile:not(.seek-tablet)` и `.is-phone .seek-settings` задаются локальные MD3-токены без хардкода:

- Базовые фоны с fallback:
  - `--seek-md-surface: var(--background-primary);`
  - `--seek-md-surface-low: var(--background-secondary);`
  - `--seek-md-surface-container: var(--background-secondary);`
  - `--seek-md-surface-high: var(--background-secondary-alt, var(--background-secondary));`
  - `--seek-md-primary-container: var(--background-modifier-hover);`
  - `--seek-md-accent-ink: var(--text-accent, var(--interactive-accent));`
- Улучшение в `@supports (background: color-mix(in srgb, red 50%, transparent))`:
  - `--seek-md-surface-low: color-mix(in srgb, var(--background-secondary) 70%, var(--background-primary));`
  - `--seek-md-surface-container: color-mix(in srgb, var(--interactive-accent) 7%, var(--background-secondary));`
  - `--seek-md-surface-high: color-mix(in srgb, var(--interactive-accent) 12%, var(--background-primary));`
  - `--seek-md-surface-highest: color-mix(in srgb, var(--interactive-accent) 18%, var(--background-primary));`
  - `--seek-md-primary-container: color-mix(in srgb, var(--interactive-accent) 20%, var(--background-primary));`
  - `--seek-md-secondary-container: color-mix(in srgb, var(--interactive-accent) 13%, var(--background-secondary));`
  - `--seek-md-outline: color-mix(in srgb, var(--interactive-accent) 30%, var(--background-modifier-border));`

### 2. Bottom Sheet и эргономика одной руки (`SeekSearchModal`, телефоны)

Используем `Platform.isMobile && !Platform.isTablet` (чтобы планшеты оставались на центрированной колонке `.seek-tablet`). На `this.containerEl` при телефоне вешается класс `seek-mobile-sheet` для надёжного нижнего выравнивания без зависимости от `:has()`.

- **Контейнер и геометрия шторки (`.seek-modal-container.seek-mobile-sheet`, `.seek-modal.seek-mobile:not(.seek-tablet)`):**
  - Контейнер выравнивается к низу видимой области (`align-items: flex-end; justify-content: flex-end;`).
  - `.seek-modal.seek-mobile.modal` сохраняет расчёт `--seek-mobile-gap` и `--seek-top` через `var(--safe-area-inset-top, 0px)` и `var(--header-height, 44px)` (инвариант теста `plugin-isolation.test.ts`), а для телефона:
    - `margin-top: 0;` (прижимается к нижней кромке над клавиатурой `--seek-vvh`);
    - `width: 100vw; max-width: 100vw;`
    - `max-height: calc(var(--seek-vvh, 100vh) - var(--seek-top));` — верхняя граница шторки никогда не заходит под статус-бар Pixel даже при скрытой клавиатуре;
    - `border-radius: 28px 28px 0 0; border-top: 1px solid var(--seek-md-outline); background: var(--seek-md-surface);`
- **Порядок блоков внутри `.modal-content` на телефоне (через flex `order`, чтобы не ломать `rootEl.parentElement === contentEl` у `PillQueryField`):**
  1. `.seek-sheet-head` (`order: 1`, рендерится только при `Platform.isMobile && !Platform.isTablet`): drag-handle сверху, строка заголовка `Seek Gemma` (имя плагина), пилюля состояния модели (`Ready` / `Loading…` / `Error`) и `padding-inline-end: 52px` под нативную кнопку закрытия `.modal-header-button` (центрируется по `.seek-sheet-head` на `top: 14px; right: 12px`).
  2. `.seek-banner-slot` (`order: 2`)
  3. `.seek-results` (`order: 3`, `flex: 1 1 auto; min-height: 0; overflow-y: auto`) — **порядок результатов остаётся сверху вниз** (ранг 1 сверху), как на визуальном макете Концепта 01, без ломки `IntersectionObserver` (`sentinelEl`) и `applySelection()`.
  4. `.seek-mobile-chips` (`order: 4`, рендерится только при `Platform.isMobile && !Platform.isTablet`): горизонтальная лента быстрых MD3 Filter Chips прямо над строкой поиска:
     - `#tag` (вызывает `field.triggerOperator('#')`, открывая автодополнение тегов вверх);
     - `folder/` (вызывает `field.triggerOperator('path:')`, открывая папки вверх);
     - `after:` (вызывает `field.triggerOperator('after:')`, рендерится **только если `recencyEpsilon > 0`** — сохраняем правило `D4`);
     - Капсула режима: `Balanced` ↔ `Keyword` (переключает `settings.denseWeight` между `DEFAULT_SETTINGS.denseWeight` и `0.3`, вызывает `onSaveSettings`, перезапускает непустой поиск).
  5. `.seek-q` (`order: 5`): капсульный Search Bar (`border-radius: 999px` внутри док-подложки `--seek-md-surface-container`, `min-height: 50px`, кнопка `Clear` при непустом вводе).
  6. `.seek-foot`: на телефоне скрыт целиком (`display: none`), чтобы не занимать высоту над клавиатурой.

### 3. Автодополнение вверх (`PillQueryField`)

- В `src/query-field.ts` добавить метод `triggerOperator(opToken: string)`:
  - добавляет при необходимости пробел + `opToken` (`#`, `path:`, `after:`) через чистую вспомогательную функцию `appendOperatorPrefix(currentText, opToken)` (не дублирует, если текст уже заканчивается на тот же префикс), ставит каретку в конец, фокусирует `editEl` и вызывает `refresh()`, открывая `.seek-sugg`.
- В `src/query-field.ts` добавить `clearQuery()`: сбрасывает `tokens` и текст `editEl`, вызывает `refresh()` и сохраняет фокус. Внутри `.seek-q` добавляется кнопка очистки `.seek-q-clear` (скрыта когда поле пустое и на десктопе по желанию, видима на мобиле при непустом вводе).
- В `styles.css` для `.seek-modal.seek-mobile:not(.seek-tablet) .seek-sugg`:
  - Позиционировать **над полем поиска**: `top: auto; bottom: calc(100% + 8px); margin: 0;` с MD3-округлением `18px`, тональным фоном `--seek-md-surface-high`, `max-height: min(260px, calc(var(--seek-vvh, 100vh) - var(--seek-top) - 140px))` и элементами высотой от `44px`.
  - `.seek-modal.seek-mobile:not(.seek-tablet) .modal-content.seek-sugg-open` гарантирует достаточную высоту (`min-height: min(360px, calc(var(--seek-vvh, 100vh) - var(--seek-top)))`), чтобы выпадающее вверх меню не обрезалось сверху даже при пустом теле результатов.

### 4. Карточки выдачи на телефоне (`SeekSearchModal` + `styles.css`)

- В `SeekResultRow` (`src/search-modal.ts`) добавляем:
  - `badgeEl: HTMLElement` (`.seek-result-badge`) внутри `.seek-result-top` — на десктопе скрыт (`display: none`), на телефоне показывает `Math.round(strength * 100)%` в тональной пилюле сверху справа, когда `(scoresMeaningful && hasTextQuery && strength != null)` (при калиброванном индексе и текстовом запросе, **независимо от `settings.showScores`**, чтобы карточки сразу соответствовали Концепту 01 на телефоне). Детальная отладочная строка `.seek-result-score` (`Matching % · recency · title`) по-прежнему управляется флагом `settings.showScores` (на телефоне при видимом `badgeEl` и включённом `showScores` показывает только `recency · title` или полный лейбл, не ломая логику).
  - `linkBtn: HTMLElement` (`.seek-result-linkbtn`) внутри `.seek-result-meta` — на десктопе скрыт (`display: none`), на телефоне кнопка-пилюля `[[Link]]`, по нажатию (`e.stopPropagation()`) вызывающая `this.insertResultLink(row.data)`.
- В `styles.css` для `.seek-modal.seek-mobile:not(.seek-tablet)`:
  - `.seek-result`: MD3 tonal container `--seek-md-surface-low`, `border-radius: 18px`, отступ `12px 14px`, между карточками `gap: 8px`; `.is-selected` красится в `--seek-md-primary-container`; `:active { transform: scale(0.985); }`.
  - `.seek-result-snippet`: расширяется до **2 строк** (`white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; min-height: 2.8em; max-height: 2.85em;`).

### 5. Мобильный экран настроек MD3 Expressive (`SeekSettingTab` + `styles.css`)

Сохраняем структуру DOM `Setting()` в `settings-tab.ts`, добавляя минимальные улучшения и MD3-стили для `.is-phone .seek-settings`:

- В `renderStatusCard` (`src/settings-tab.ts`) добавить классы `seek-status-metrics` (обёртка вокруг метрик `files`, `chunks`, `last`) и на телефоне разложить: верхняя плашка статуса + 2-колоночная сетка плиток `files` / `chunks` + нижняя строка даты.
- Секции `.setting-item` на `.is-phone .seek-settings`: оформляются как тональные MD3 карточки `--seek-md-surface-low` (`border-radius: 18px`, внутренние отступы `14px 16px`, разделение `margin-bottom: 8px` вместо плоской таблицы с линиями).
- Сегментированные контролы `.seek-seg` на `.is-phone`: мягкая капсульная форма (`border-radius: 14px`, опции `min-height: 40px`), активная пилюля `--interactive-accent` с `--text-on-accent`.
- Прогресс-бар `.seek-progress-track`: скруглённая MD3 шкала `8px` высоты.
- Кнопки `.mod-cta` / обычные `button` в `.is-phone .seek-settings`: скругление пилюлей (`999px`), удобный тап `min-height: 44px`.

## Что остаётся на этап планирования и реализацию

1. Зафиксировать точные сигнатуры/колбэки (`saveSettings` прокидывается в `SeekSearchModal` для переключателя `Balanced` / `Keyword`).
2. Разбить реализацию на атомарные TDD-задачи (`styles.css` + чистые хелперы режима/фильтров + `query-field.ts` + `search-modal.ts` + `settings-tab.ts` + unit-тесты без jsdom + финальная сборка и деплой в `~/astorage/.obsidian/plugins/seek-gemma/`).
