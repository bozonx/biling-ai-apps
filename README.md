# Billing AI Apps

Инфраструктурный каркас по [дизайну](dev_docs/billing-service-design.md). Реализованы базовое ядро биллинга и временный локальный кабинет. Авторизация через IdP, платежи и выполнение AI-запросов пока не подключены. `/health` проверяет доступность процесса.

Node.js 24+, pnpm 10, Docker с Compose. Версии зависимостей закреплены в catalog и lockfile; Prisma используется стабильной ветки 7.

```sh
pnpm install
cp .env.example .env
cp apps/web/.env.example apps/web/.env
docker compose up -d --wait postgres redis
pnpm db:generate
pnpm db:deploy
pnpm db:seed
pnpm exec turbo run build --filter="./packages/*"
pnpm dev
```

Prisma читает `DATABASE_URL` из окружения или из корневого `.env`. Если
`pnpm db:deploy` сообщает, что требуется `datasource.url`, проверьте наличие
корневого `.env` и значение `DATABASE_URL`. Если файла ещё нет, создайте его
командой `cp .env.example .env`. В шаблоне указан адрес локального PostgreSQL
из Compose.

Web: localhost:3012, API: localhost:3010/health, gateway: localhost:3011/health. PostgreSQL: localhost:5433, Redis: localhost:6380. Внутри Docker используются стандартные порты 5432 и 6379. Dev-порт UI 3012 задан в `apps/web/package.json`. Команды выполняются из корня репозитория. `pnpm dev` запускает UI, API и gateway; API и gateway явно читают корневой `.env`, Nuxt — `apps/web/.env`. Worker запускается отдельно после сборки:

```sh
pnpm --filter @billing/api build
pnpm --filter @billing/api exec node --env-file=../../.env dist/worker.js
```

Seed создаёт продукт `tyco` и версию курса, а вне production — dev-аккаунт с однократным начислением 1000 кредитов. После выполнения перенесите напечатанные `DEV_ACCOUNT_ID` и `DEV_PRODUCT_ID` в корневой `.env`. С настройками по умолчанию страница входа открывается, но вход отключён. Для работы кабинета включите dev-режим по инструкции ниже и `NUXT_PUBLIC_DEV_LOGIN_ENABLED=true` в `apps/web/.env`. После изменения env перезапустите соответствующие процессы. Существующие `.env` сверяйте с примерами вручную, без перезаписи локальных значений.

```sh
pnpm check
pnpm test:unit
pnpm test:web
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
```

Integration smoke запускает изолированные PostgreSQL/Redis через Testcontainers, применяет миграции, проверяет Prisma и обработку BullMQ. Нужен работающий Docker. E2E сам запускает UI на порту 3012 и подменяет ответы API; API и Docker для этих тестов не нужны. Unit-тесты не требуют инфраструктуры. Не используйте production DATABASE_URL локально.

`apps/api` — NestJS/Fastify и отдельный worker; `apps/gateway` — отдельный HTTP-процесс; `apps/web` — Nuxt 4/UI/Pinia; `packages/core` — чистый домен, `contracts` — Zod, `client` — HTTP SDK. Prisma и миграции находятся в корне. Для новой миграции: `pnpm db:migrate --name description`.

### Профили Docker Compose

Команды выполняются из корня репозитория. Без профилей Compose запускает
PostgreSQL (`localhost:5433`) и Redis (`localhost:6380`).

| Что запустить                  | Команда                                                     | Сервисы                                                      |
| ------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------ |
| Базовая инфраструктура         | `docker compose up -d --wait`                               | `postgres`, `redis`                                          |
| Все сервисы приложения         | `docker compose --profile app up -d --build`                | `postgres`, `redis`, `api`, `worker`, `gateway`              |
| Gateway и его зависимости      | `docker compose up -d --build gateway`                      | `postgres`, `redis`, `api`, `gateway`                        |
| Только тестовый OIDC-провайдер | `docker compose --profile oidc up -d mock-oidc`             | `mock-oidc`                                                  |
| Все сервисы Compose            | `docker compose --profile app --profile oidc up -d --build` | `postgres`, `redis`, `api`, `worker`, `gateway`, `mock-oidc` |

При явном указании `gateway` Compose автоматически запускает его зависимости.
Проверить состояние можно через `docker compose ps`. API доступен на
`http://localhost:3010/health`, gateway — на `http://localhost:3011/health`.
При запуске этих контейнеров остановите одноимённые локальные процессы, чтобы
освободить порты. Для запуска только UI используйте `pnpm --filter @billing/web dev`.

`mock-oidc` доступен с хоста на `http://127.0.0.1:8088`. Для локальных
процессов API и gateway укажите в корневом `.env` параметры `USER_OIDC_*`
из комментария в [`.env.example`](.env.example). Для API и gateway в Compose
задайте `USER_OIDC_JWKS_URL=http://mock-oidc:8080/default/jwks` и
`USER_OIDC_USERINFO_URL=http://mock-oidc:8080/default/userinfo`. Значение
`USER_OIDC_ISSUER` должно совпадать с `iss` в токене.

### Первый срез ядра биллинга

API использует PostgreSQL из `DATABASE_URL`; перед запуском выполните
`pnpm db:generate`, `pnpm db:deploy`, `pnpm db:seed`.
Запуск API: `pnpm --filter @billing/api dev`.

S2S-запросы передают `Authorization: Bearer <key>`. В `ProductApiKey`
хранится SHA-256 ключа, продукт и явно разрешённые scopes. Ключи создаются
оператором в БД; открытого endpoint выдачи ключей нет. Scope `credits:grant`
давайте только доверенному оператору, не шлюзу.

| Метод и путь (префикс `/api/v1`)  | Scope           | Назначение        |
| --------------------------------- | --------------- | ----------------- |
| `GET /s2s/wallets/:accountId`     | `wallets:read`  | Баланс и резервы  |
| `POST /s2s/credits/grant`         | `credits:grant` | Ручное начисление |
| `POST /s2s/holds`                 | `holds:write`   | Резерв            |
| `POST /s2s/holds/:holdId/commit`  | `holds:write`   | Полное списание   |
| `POST /s2s/holds/:holdId/release` | `holds:write`   | Освобождение      |

Начисление принимает `{accountId, amountMilli, creditRateVersionId}`,
резерв — `{accountId, amountMilli, featureId}`. UUID передаются строками,
милли-кредиты — положительными десятичными строками. Оба POST требуют
`Idempotency-Key`. Повтор ключа с другим телом отклоняется. Закрытие резерва
идемпотентно по его id и действию. Продукт определяется только API-ключом.

Для проверки нужны аккаунт с Identity, активная ProductFeature с пустым
`requires` и опубликованная CreditRateVersion данного продукта. Сначала
начислите кредиты, затем создайте резерв и выполните commit либо release.
Записи журнала и материализованный баланс обновляются одной транзакцией;
конкурирующие операции сериализуются блокировкой кошелька.

Права читаются через `GET /s2s/entitlements/:accountId` со scope
`entitlements:read`: базовые подписки и гранты сливаются по `or`/`max`,
перечисления сравниваются по реестру, overrides побеждают. Для default-гранта
с `planId` выбирается текущая опубликованная версия. `read_only` сохраняет
только ключи `keepOnReadOnly`. Права проверяются перед каждым новым резервом.
Кэш пока не используется; изменения видны при следующем запросе.

Commit атомарно создаёт UsageEvent, его ключ идемпотентности и связи с журналом.
Повторный commit не создаёт второй usage. История доступна через
`GET /s2s/usage/:accountId` (scope `usage:read`, курсор `before` — id события,
до 50 событий). В этом срезе себестоимость неизвестна (`costSource=unknown`),
списывается полный резерв. Worker (отдельный запуск после сборки, см. выше) освобождает резервы каждые 5 секунд, устанавливая статус `expired`.

Ограничения среза: нет частичных и поздних списаний, получения фактической
себестоимости и лимитов частоты. Commit после срока отклоняется. Ручные партии
бессрочные. Начисление при долге отклоняется до реализации погашения долга.
Размер резерва задаёт доверенный S2S-клиент; публичным клиентам этот API не
предназначен. Автоматическая выдача бесплатного тарифа ещё не реализована.
`POST /billing/estimate` — отдельный арифметический калькулятор без изменения
баланса, а не источник окончательной цены операции.

Проверки: `pnpm check`, `pnpm test:unit`, `pnpm test:integration` (Docker).

### Временный локальный кабинет

До подключения OIDC можно включить фиксированный тестовый аккаунт:
`DEV_ACCOUNT_ENABLED=true`, `DEV_ACCOUNT_ID=<UUID существующего аккаунта>`,
`DEV_PRODUCT_ID=<UUID продукта>`. В production этот режим отключён независимо
от настройки. Используйте только локально: все посетители получают один аккаунт.
Endpoint `GET /api/v1/me` возвращает контекст, `/api/v1/me/wallet` — баланс,
`/api/v1/me/operations` — последние 50 операций. Секретный S2S-ключ браузеру
не нужен. Для локальной разработки аккаунт и начальные кредиты создаёт `pnpm db:seed` (вне production).

S2S-история: `GET /api/v1/s2s/wallets/:accountId/operations`, scope
`wallets:read`, до 50 записей по убыванию последовательности. Для следующей
страницы передайте `before=<walletSeq последней записи>`.
Worker освобождает истёкшие резервы каждые 5 секунд, пакетами до 100 записей.

### Веб-кабинет

`apps/web` — SPA на Nuxt. Запросы браузера идут на тот же origin в `/api/v1/**`,
Nitro проксирует их в API, поэтому CORS не нужен. Настройки — в
`apps/web/.env` (пример: `apps/web/.env.example`), читаются при запуске:

| Переменная                      | Назначение                                     |
| ------------------------------- | ---------------------------------------------- |
| `NUXT_API_URL`                  | Адрес API для прокси (`http://localhost:3010`) |
| `NUXT_PUBLIC_APP_NAME`          | Название продукта в интерфейсе                 |
| `NUXT_PUBLIC_DEV_LOGIN_ENABLED` | Кнопка «Войти как разработчик»                 |

Вход разработчика работает, только если в API включён временный кабинет
(`DEV_ACCOUNT_ENABLED=true`, см. выше). Вход через IdP показан, но пока
отключён. Тема (системная/светлая/тёмная) и язык (`ru`/`en-US`) сохраняются в
браузере. Страницы: вход, обзор кошелька, история операций, настройки
(внешний вид, аккаунт).

## Администрирование

Минимальный staff-интерфейс доступен по `/admin`. Настройте `STAFF_OIDC_ISSUER`,
`STAFF_OIDC_AUDIENCE` и `STAFF_OIDC_JWKS_URL` для доверенного OIDC-провайдера.
JWT access token проверяется по JWKS, issuer, audience и сроку действия; поддерживаются
RS256 и ES256. Привяжите пару issuer/subject к Identity через IdentityBinding и
назначьте StaffRole. `owner` и `admin` могут изменять каталог; `support` и `viewer`
могут только читать. Автоматического OIDC-входа пока нет: токен вводится на странице
и хранится только в памяти до перезагрузки. В режиме разработки при
`DEV_ACCOUNT_ENABLED=true` и `NUXT_PUBLIC_DEV_LOGIN_ENABLED=true` доступна кнопка
быстрого входа «Войти как разработчик» с правами администратора.

Админка создаёт продукты, функции, цены функций, курсы кредита, тарифы и
опубликованные версии, начисляет кредиты вручную, выпускает и отзывает API-ключи.
Ключ показывается один раз; в БД хранится SHA-256. Изменения и AdminAuditLog
записываются одной транзакцией. Списки ограничены первыми 100 записями.

API ограничивает запросы до 120 в минуту на IP через общий Redis; превышение
возвращает 429 с кодом RATE_LIMITED. Размещайте API за одним доверенным прокси и
закройте прямой внешний доступ. API и worker пишут структурированные Pino-логи;
токены, cookie и параметры URL не попадают в журнал запросов.

Начисления активных подписок выполняются лениво при обращении к кошельку.
Необходим Payment со статусом succeeded без возврата, той же версией тарифа и
периодом, покрывающим текущий период подписки. Начисляется только текущая порция,
с учётом quantity; повторные обращения не создают второе начисление. Past_due не
начисляется. Приём и проверка вебхуков платёжных провайдеров ещё не реализованы:
данные Payment должны поступать из доверенного процесса. Trial и пропорциональные
доплаты при апгрейде пока не поддерживаются.

Ключи AI-провайдеров задаются в корневом `.env`: `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `DEEPGRAM_API_KEY`, `GROQ_API_KEY`. Все ключи необязательны; пустые значения считаются отсутствующими. Ключи читает только gateway; Docker Compose передаёт их в контейнер gateway. После изменения нужен перезапуск gateway. Не передавайте ключи в публичные переменные Nuxt и не добавляйте их в репозиторий. Текстовая генерация через ai-kit и прокси STT (Deepgram, Gemini Live) реализованы в gateway; настройка метеринга описана в README.md.

### Каталог и лимиты первого этапа

В `/admin` версии тарифов, курса кредита и ручной себестоимости создаются
черновиками. Для публикации выберите действие публикации, тип `version`, `rate`
или `modelPrice`, UUID и будущий момент `effectiveFrom` в ISO 8601 UTC.
Повторная публикация запрещена. Для версии тарифа доступны отзыв (`revokedAt`)
и завершение действия (`effectiveTo`); содержимое опубликованной версии
защищено триггерами БД. Существующие подписки сохраняют закреплённую версию.

Ручная себестоимость задаётся для существующей модели ИИ: `items` — JSON-массив
объектов с `meter`, `unitNanos` и `per` (целочисленные значения передаются
строками). Эта таблица версионируется независимо от цен функций в кредитах.

Поле `limits` версии тарифа — объект с кодами продуктов и массивами правил:
`{"tyco":[{"scope":"account","window":"day","meter":"requests","max":"100"}]}`.
Поддерживаются окна UTC `minute`, `hour`, `day`, `month`, счётчики `requests`,
`credits`, `cost_nanos`, область `account` или `actor` и необязательный
`feature` (UUID либо ключ функции). Базовые источники объединяются по максимуму,
действующие `LimitOverride` применяются после них. Лимит продукта создаётся
отдельным действием админки и действует независимо от тарифов.

S2S reserve принимает необязательные `actorId` и `estimatedCostNanos`.
Для лимита участника требуется `actorId`, для лимита себестоимости — оценка
`estimatedCostNanos` (неотрицательная целочисленная строка). Без этих данных
запрос отклоняется. Превышение лимита возвращает HTTP 429 `LIMIT_EXCEEDED`.
Счётчики PostgreSQL учитывают незавершённые резервы; commit переносит резерв
в расход, release и expire освобождают его. Hold сохраняет исходные окна,
поэтому смена правил или календарного периода не мешает закрыть резерв.

E2E запускаются против отдельной production-сборки на порту 3014, независимо
от текущего dev-сервера на порту 3012.

### Метеринг TyCo

После обновления выполните `pnpm db:deploy` и `pnpm db:generate`.
В админке создайте модель ИИ (`aiModel`), разрешите её продукту
(`productAiModel`), создайте и опубликуйте версии `modelPrice` и `markup`.
Ступени наценки задаются JSON-массивом, например
`[{"fromCostNanos":"0","multiplierBps":20000}]` (двукратная цена).
Первая ступень начинается с нуля, следующие идут по возрастанию стоимости.
Нужны опубликованный курс кредитов и функция с `pricing=metered`.
Цены задаются в нано-USD; `per` — количество единиц за указанную цену.
Для кэша добавляйте отдельный `cached_input_tokens`, для записи кэша —
`cache_write_tokens` (если они не заданы явно, используется ставка `input_tokens`). Тиры цены могут содержать `tier.fromContextTokens`,
минимальное потребление — `minBillableUnits`. Новые версии публикуются через
действие `publish` с типом `modelPrice` или `markup`.

Gateway принимает серверные запросы `POST /api/v1/generate` с
`Authorization: Bearer <PRODUCT_API_KEY>` и `Idempotency-Key`.
Каждый продукт передаёт свой `ProductApiKey` из админки биллинга со scope
`holds:write` (и `catalog:read` / `credentials:read` при необходимости);
статические `BILLING_API_KEY` и `GATEWAY_API_KEY` в окружении не используются.
Тело: `accountId`, `featureId`, `modelId`, `messages` (массив сообщений
`role=user|assistant`, `content`) и `maxOutputTokens`.
Текущий endpoint выполняет текстовую генерацию LLM на поддерживаемых в gateway моделях (`standard`, `reasoning`).
Для связи с биллингом достаточно задать `BILLING_API_URL`.

Биллинг сохраняет в резерве версии цены модели, курса и наценки.
Commit использует фактические счётчики провайдера, для OpenRouter —
`usage.cost`. Ответ провайдера сохраняется в долговечный outbox в схеме
`gateway` до передачи ответа клиенту. Gateway имеет доступ только к своему
outbox; операции биллинга выполняет через HTTP SDK.
Доставка повторяется после перезапуска. Неопределённый результат вызова
после сбоя требует сверки: для застрявшего запроса создаётся `AdminTask`,
повторный вызов провайдера автоматически не выполняется.
Резерв освобождается при явном отказе провайдера; неопределённый исход
сохраняется для сверки. Позднее списание помечается `isLate`, превышение
резерва и недостаток средств создают задачу; непокрытая сумма учитывается
как долг, остальные открытые резервы не расходуются.

Раздел админки «Выручка и себестоимость» показывает накопленные
милли-кредиты и нано-USD по продукту и модели. Эти показатели имеют разные
единицы и выводятся отдельно; их нельзя напрямую вычитать.

### OpenAI-совместимый LLM-шлюз (подключение TyCo в dev-режиме)

`apps/gateway` также предоставляет OpenAI-совместимые endpoints для подключения `../tyco` (через встроенный провайдер `billing`) и любых стандартных SDK:

- `GET /api/v1/models` — список активных моделей продукта (`<provider>/<model>`), поддерживает фильтр `?kind=llm|stt|mt|all` (по умолчанию `llm`).
- `POST /api/v1/chat/completions` — текстовая и мультимодальная генерация (streaming SSE и JSON, `system`, `temperature`, `max_tokens`, изображения, `tools`/`tool_calls`, `response_format` JSON Schema, `thinking` для DeepSeek, `reasoning_effort` для OpenAI/OpenRouter).
- `POST /api/v1/translate` — машинный перевод (Google Cloud Translate и DeepL, биллинг по символам `characters`, поддержка BYOK и `Idempotency-Key`).

Поддерживаемые ключи провайдеров в корневом `.env`: `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `DEEPL_API_KEY`, `GOOGLE_TRANSLATE_API_KEY`. Для работы в браузере/webview при необходимости задайте `GATEWAY_CORS_ORIGIN` (в dev-режиме при `DEV_ACCOUNT_ENABLED=true` CORS включён автоматически).

Быстрый запуск для `../tyco` локально:

1. Выполните `pnpm db:deploy && pnpm db:seed` — вне production seed автоматически создаёт dev-аккаунт (1000 кредитов), `ProductApiKey` (`tyco_dev_billing_key_local`), наценку v1, фичи `llm.chat`, `stt.live`, `mt.translate` и базовые модели ИИ с ценами (LLM, STT, а также MT: `deepl/quality_optimized`, `google_translate/nmt`).
2. Пропишите в корневом `.env`: `DEV_ACCOUNT_ENABLED=true`, `DEV_ACCOUNT_ID`, `DEV_PRODUCT_ID` и нужные ключи провайдеров (например, `GEMINI_API_KEY` или `OPENROUTER_API_KEY`).
3. Запустите `pnpm db:deploy && pnpm dev`. В `../tyco` используйте встроенный провайдер `billing` с `baseUrl: http://localhost:3011/api/v1` (войдите в аккаунт или укажите продуктовый ключ биллинга `tyco_dev_billing_key_local` / ключ из админки) и выберите модель из `GET /api/v1/models` (например, `google/gemini-2.5-flash`). Вне production при отсутствии заголовка `X-Billing-Account-Id` шлюз автоматически использует `DEV_ACCOUNT_ID` и фичу `llm.chat`.
