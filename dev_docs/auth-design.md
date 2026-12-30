# Аутентификация и авторизация — дизайн всех уровней

Документ описывает целевую архитектуру аутентификации и авторизации для `billing-ai-apps` (`billing-api`, `apps/gateway`, `apps/web`), подключаемых клиентских приложений (`../tyco` и др.), SaaS-продуктов со своим бэкендом (`../bloggerdog`) и программного доступа (MCP, аналитика, CLI, автоматизация).

Основной дизайн биллинг-сервиса — [billing-service-design.md](./billing-service-design.md).

**Статус:** дизайн принят; фазы 1, 2 (User JWT + S2S; PAT перенесён в фазу 5) и 3 реализованы, в фазе 4 готова кодовая часть Nuxt BFF (см. раздел 9). `apps/api` поддерживает единый OIDC-слой и внутренний контур `/api/v1/internal/*`, `apps/gateway` переведён на двухрежимную аутентификацию (User JWT и S2S `ProductApiKey`), внутренний канал и одноразовые `ws-ticket`, а `../tyco` переключён на OAuth 2.0 Authorization Code + PKCE (на базе крейта `openidconnect`) с хранением `refresh_token` в системном keyring и `access_token` в памяти. Следующие шаги — боевой Logto Cloud / Resend и фазы 5–6.

---

## 1. Принципы и инварианты

1. **Свой OIDC-провайдер не пишем.** В экземпляре `ivan-apps` (TyCo, FastCat, личный кабинет и админка) аутентификацию пользователей даёт внешний OIDC-провайдер — выбран **Logto Cloud** (запасной путь — self-hosted **Logto OSS** без смены протокола). Код биллинга зависит только от стандартного OIDC (`issuer`, `audience`, `JWKS`, алгоритмы `RS256`/`ES256`) и не содержит SDK конкретного IdP. Письма (коды входа, подтверждение email) отправляются через **Resend** (в dev — заглушка в лог).
2. **Внутренний идентификатор отделён от IdP.** Внешняя пара `(issuer, subject)` сразу отображается во внутренний `Identity` (`id = actorId`) через таблицу `IdentityBinding (issuer, subject)`. Смена IdP или добавление нового способа входа создаёт/добавляет привязку к `Identity` и не затрагивает финансовый журнал, подписки и историю.
3. **Строгое разделение классов креденшалов.**
   - **`ProductApiKey`** — серверный ключ уровня всего продукта (S2S). Его **запрещено** вшивать в десктопные/мобильные приложения, браузерный фронтенд или выдавать конечным пользователям как «API-ключ для AI».
   - **User OIDC JWT** — токен конкретного пользователя. Используется публичными приложениями (`../tyco`) и личным кабинетом; даёт доступ только к собственному `BillingAccount`.
   - **PAT / Admin API Key** — отдельные ключи с узкими `scopes` и сроком действия для неинтерактивных сценариев (MCP, аналитика, CLI, удалённое управление).
4. **Один вход — все AI-возможности.** После одного входа пользователя в приложении (`../tyco`) один и тот же `access_token` даёт доступ сразу к LLM, STT, будущим переводам (`MT`) и личному кабинету (баланс, подписки, история).
5. **Офлайн платные права не действуют.** Решения о доступе, резервировании и списании принимает сервер; локальные модели в `../tyco` не требуют аккаунта.
6. **Падение биллинга не ломает вход в IdP, и наоборот.** Проверка JWT выполняется локально по кэшируемому JWKS.

---

## 2. Сводная матрица уровней аутентификации

| Уровень | Клиенты | Механизм | Срок жизни | Область действия | Статус |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Публичные клиентские приложения** | `../tyco` (Tauri), мобильные/веб-приложения, расширения | OAuth 2.0 Authorization Code + PKCE (RFC 7636, RFC 8252) → JWT `access_token` + `refresh_token` | `access`: 1–24 ч; `refresh`: недели (с ротацией) | Конкретный `Identity` → его `BillingAccount` | ✅ Реализовано (фаза 3) |
| **2. AI-шлюз (`apps/gateway`)** | Вход: User JWT (публичные клиенты) или `ProductApiKey` (S2S, `bill_prod_...`); PAT `UserApiKey` (`bill_pat_...`) — целевой режим фазы 5. Выход в `billing-api`: внутренний сервисный ключ | Двухрежимная аутентификация на входе (User JWT / S2S, маршрутизация по формату токена) + сервисный ключ на изолированном канале `gateway → billing-api` | По типу входного токена; внутренний ключ — постоянный с ротацией без простоя (`GATEWAY_SERVICE_API_KEYS`) | User JWT (и будущий PAT): только владелец токена (игнор `x-billing-account-id`); S2S: `accountId` в рамках продукта | ✅ Реализовано (фаза 2: User JWT + S2S; PAT — фаза 5) |
| **3. SaaS-продукты со своим бэкендом** | Сервер `../bloggerdog` и будущие SaaS | Постоянный `ProductApiKey` (S2S, `Authorization: Bearer`) | Долгоживущий, ротация без простоя (2 активных ключа) | Весь `Product` + `scopes` | ✅ Реализовано |
| **4. Веб-портал (кабинет и админка)** | `apps/web` (личный кабинет, админка) | Тот же OIDC IdP + Nuxt BFF (серверная сессия в Redis + `HttpOnly; Secure; SameSite=Lax` cookie с `sessionId`); для админки — `StaffRole` + `AdminAuditLog` | Сессия в Redis + refresh на стороне BFF; мгновенный отзыв при logout | Кабинет: свой `BillingAccount`; админка: права по `StaffRole` | 🔄 Nuxt BFF реализован (ожидается подключение Logto Cloud) |
| **5. Программный доступ (MCP, аналитика, CLI)** | MCP-серверы, дашборды, скрипты, автоматизации | `UserApiKey` (PAT, `bill_pat_...`) и `StaffApiKey` (`bill_adm_...`) | Обязательный `expiresAt` + мгновенный отзыв | PAT: свой `accountId` (и `productId` для `ai:invoke`) + узкие `scopes`; Admin Key: `StaffRole` + узкие `scopes` | ⏳ План (фаза 5) |
| **6. Вебхуки** | Входящие: Polar / Paddle / RevenueCat; исходящие: продуктам | Криптографическая подпись (HMAC / подпись провайдера) + проверка timestamp (anti-replay) | По ключу эндпоинта (ротация через `previousSecretEncrypted`) | Конкретный источник оплаты / `ProductWebhookEndpoint` | 🔄 Исходящая схема готова |

---

## 3. Детальное описание уровней

### 3.1. Уровень 1 — Публичные клиентские приложения (`../tyco`)

Десктопное приложение (`../tyco` на Tauri), мобильные клиенты и браузерные расширения — это **public clients**: они не могут безопасно хранить статический секрет.

#### Поток входа (OAuth 2.0 Authorization Code + PKCE)

```text
TyCo (Tauri/Rust)         Системный браузер          IdP (Logto / mock-OIDC)
      │                          │                            │
      │ 1. Поднимает loopback    │                            │
      │    127.0.0.1:<port>      │                            │
      │    генерирует verifier   │                            │
      │    и challenge (S256)    │                            │
      ├─────────────────────────►│ 2. Открывает /authorize    │
      │                          ├───────────────────────────►│
      │                          │ 3. Логин (email/Google/    │
      │                          │    Apple) + подтверждение  │
      │                          │◄───────────────────────────┤
      │◄─────────────────────────┤ 4. Redirect на loopback    │
      │    ?code=...&state=...   │    (или tyco://callback)   │
      │                          │                            │
      │ 5. POST /token (code + code_verifier)                 │
      ├──────────────────────────────────────────────────────►│
      │◄──────────────────────────────────────────────────────┤
      │    { access_token (JWT), refresh_token, expires_in }  │
```

- **Callback URL:** на Linux/Flatpak/Windows/macOS предпочтителен локальный **loopback** (`http://127.0.0.1:<port>/callback`), который Rust-часть Tauri поднимает только на время авторизации.
  - По документации **Logto** (проверено через MCP) для зарегистрированных **Native**-приложений wildcard в порте `redirect_uri` не поддерживается (точное совпадение строк; динамический порт на loopback документирован только для CIMD/dynamic apps). Поэтому для `../tyco` используется **пул фиксированных loopback-портов** через `TYCO_OIDC_REDIRECT_PORTS` (например, `43121,43122,43123`) либо резервная custom URI scheme (`tyco://auth/callback`).
  - Обязательны проверка `state`, короткий таймаут ожидания callback (180 сек) и немедленное закрытие локального HTTP-сервера после получения `code` или ошибки.
- **Хранение токенов:**
  - `refresh_token` (с ротацией на стороне IdP) хранится в системном хранилище секретов ОС (OS Keyring / Secret Service / Credential Manager / Keychain) через Rust.
  - `access_token` (JWT) хранится только в памяти и тихо обновляется до истечения `exp`.
  - В `localStorage` / обычные JSON-файлы конфига токены не пишутся.
- **Выход (Logout):** при выходе из аккаунта приложение не просто удаляет токены из OS Keyring и памяти, но и вызывает **OIDC token revocation** (`POST /revoke`) для `refresh_token` на стороне IdP.
- **Единый токен для всех операций:** TyCo отправляет `Authorization: Bearer <access_token>`:
  - в `billing-api`: реализованы `GET /api/v1/me`, `POST /api/v1/me/profile`, `GET /api/v1/me/wallet`, `GET /api/v1/me/entitlements`, `GET /api/v1/me/operations`, `GET /api/v1/me/usage`, `GET /api/v1/me/usage/daily`, `GET /api/v1/me/catalog`, `/api/v1/me/provider-credentials/*`; в плане — `/api/v1/me/subscriptions` и `POST /api/v1/checkout`;
  - в `apps/gateway`: `GET /api/v1/models`, `POST /api/v1/chat/completions`, `POST /api/v1/stt/*`, `WS /api/v1/stt/deepgram`, `WS /api/v1/live/google`, а позже `POST /api/v1/translate/*`.
- **WebSocket-аутентификация (STT Deepgram, Gemini Live):**
  - Если WebSocket открывается из нативного **Rust**-процесса Tauri — передаётся обычный заголовок `Authorization: Bearer <access_token>`.
  - Если WebSocket открывается из **JS внутри WebView** (где браузерный `WebSocket` API не позволяет задавать произвольные HTTP-заголовки) — клиент запрашивает одноразовый короткоживущий тикет:
    - `POST /api/v1/ws-ticket` (с `Authorization: Bearer <access_token>`) → `{ ticket, expiresInSec: 30 }`.
    - Тикет генерируется с криптостойкой энтропией (не менее 128–256 бит), хранится в Redis (одноразовый `GETDEL`, TTL ≤ 30 сек), привязан к `accountId`, `productId` и типу канала (`stt` / `live`).
    - Query string запросов в access-логах `apps/gateway` обязательно обрезается (чтобы даже одноразовый тикет не попадал в логи).
    - **Передача JWT в query string (`?token=<jwt>`) запрещена** — query string попадает в access-логи, прокси и историю.

---

### 3.2. Уровень 2 — AI-шлюз (`apps/gateway`): режимы входа и внутренний канал

`apps/gateway` поддерживает **два реализованных режима входной аутентификации** (User JWT и S2S `ProductApiKey`), целевой **третий режим PAT `UserApiKey`** (фаза 5) и отдельный **внутренний канал** к `billing-api`.

**Детерминированная маршрутизация на входе:**
- Строка формата JWT (три сегмента, разделённые точками) → **Режим A (User JWT)**.
- Префикс `bill_pat_` → **Режим B (PAT `UserApiKey`)**.
- Префикс `bill_prod_` (или legacy S2S-ключ до миграции формата) → **Режим C (S2S `ProductApiKey`)**.
- Неизвестный формат или невалидная CRC32 (для ключей с префиксами) → немедленный отказ `401` без обращения к БД.

#### Режим A — User JWT (публичные клиенты: `../tyco`, мобильные, расширения)

1. Шлюз извлекает `Authorization: Bearer <jwt>` (или проверяет одноразовый `ws-ticket` для WebView WebSocket).
2. Локально проверяет подпись JWT, `iss`, `aud`, `exp` по кэшированному JWKS.
3. Резолвит `(issuer, sub) → { identityId, accountId, status }` через внутренний канал `billing-api` (с коротким кэшем в памяти/Redis на 30–60 сек). При `status` = `suspended` или `deleted` — отказ `403`.
4. **Обязательное правило:** клиентский заголовок `x-billing-account-id` в этом режиме **полностью игнорируется** (подмена аккаунта пользователем невозможна).
5. `productCode` определяется из OAuth-клейма `client_id` / `azp` по таблице соответствия (allowlist зарегистрированных клиентов в конфиге/БД).

#### Режим B — PAT `UserApiKey` (программные клиенты: MCP, скрипты, CLI)

1. Шлюз валидирует `bill_pat_...` (CRC32 + SHA-256 хеш) через внутренний канал `billing-api` с коротким кэшем (TTL 30–60 сек).
2. Проверяются статус ключа, `expiresAt`, отсутствие `revokedAt`, статус владельца и обязательное наличие scope `ai:invoke`.
3. **Обязательное правило:** клиентский заголовок `x-billing-account-id` в этом режиме **полностью игнорируется** — `accountId` всегда берётся из самого ключа.
4. `productCode` определяется из привязки `UserApiKey.productId` (приоритетный вариант) либо, если ключ выпущен как кросс-продуктовый, из явного заголовка продукта с проверкой allowlist, заданного на ключе.

#### Режим C — S2S `ProductApiKey` (SaaS-продукты: `../bloggerdog` и серверные интеграции)

1. Шлюз проверяет `Authorization: Bearer <ProductApiKey>` в `billing-api` (кэш валидных ключей с коротким **TTL 30–60 сек** + опциональная мгновенная инвалидация через **Redis Pub/Sub** при отзыве ключа).
2. Продукт определяется ключом.
3. `accountId` берётся из заголовка `x-billing-account-id` (доверие к бэкенду продукта, который уже сам аутентифицировал конечного пользователя).

#### Внутренний канал `apps/gateway → billing-api`

Для выполнения `reserve`, `commit`, `release`, `discrepancy`, резолва `(issuer, sub)`, валидации PAT, чтения прав и получения провайдерских ключей (`ProductProviderCredential`, `AccountProviderCredential`) `apps/gateway` использует **отдельный внутренний контур эндпоинтов** (например, `/api/v1/internal/*`) и **собственный внутренний сервисный ключ**:

- **Сетевая изоляция:** `/api/v1/internal/*` доступен только во внутренней сети (docker/k8s/private VPC) и **не проксируется** наружу через reverse proxy / ingress.
- **Явный контекст:** в отличие от S2S `ProductApiKey` (где `productId` выводится из ключа), во внутренних эндпоинтах шлюз явно передаёт уже верифицированные `productId` и `accountId` от имени конкретного режима (A, B или C).
- **Ротация без простоя:** `billing-api` принимает список активных ключей (`GATEWAY_SERVICE_API_KEYS`, например пара `current` + `previous`), хранимых в env и никогда не передаваемых клиентам.

---

### 3.3. Уровень 3 — SaaS-продукты со своим бэкендом (`../bloggerdog`)

SaaS-продукты с собственным сервером — это **confidential clients** со своей моделью пользователей, организаций, проектов и ролей.

- **Аутентификация продукта:** постоянный `ProductApiKey` (`Authorization: Bearer bill_prod_...`).
  - Хранится только в секретах окружения бэкенда продукта; никогда не попадает во фронтенд или мобильные бандлы.
  - В БД хранится только SHA-256 хеш (`keyHash`), префикс (`prefix`), `scopes[]`, `status`, `expiresAt`, `lastUsedAt`.
  - Поддерживается **ротация без простоя**: у продукта одновременно могут быть активны два ключа (новый выпускается, старый отзывается после переключения деплоя).
  - Ключ строго ограничен своим `productId`: не может читать и менять данные другого продукта (кроме явно разрешённых кросс-продуктовых операций по правилам акций).
- **Идентификация пользователей и команд SaaS:**
  - SaaS сам аутентифицирует своих пользователей и проверяет права внутри организаций/проектов.
  - При обращении к биллингу передаёт внешний `subject` через `POST /api/v1/s2s/accounts/external`: в `IdentityBinding` записывается `issuer = "product:<productId>"`, `subject = "<userId в SaaS>"`.
  - Для корпоративных подписок и командных квот (`seats`) используется `BillingAccount` с `kind = 'team'`, `productId`, `externalRef` (id команды/организации в SaaS).
- **Будущее объединение аккаунтов (SSO):** поскольку `IdentityBinding` допускает несколько записей на один `Identity`, позже можно привязать `product:<bloggerdogId>` к тому же `Identity`, что и OIDC-вход из Logto.

---

### 3.4. Уровень 4 — Веб-портал: Личный кабинет (`apps/web`) и Админка (`apps/web/admin`)

Оба веб-интерфейса используют **тот же OIDC IdP**, что и `../tyco`.

#### Личный кабинет (клиентский портал)

- **Единый вход (SSO):** если пользователь вошёл в `../tyco` и нажал «Пополнить баланс» или «Управление подпиской», в системном браузере открывается веб-портал с уже активной сессией IdP — повторный ввод пароля не требуется.
- **Рекомендуемая схема (BFF в Nuxt server routes + Redis):**
  - Обмен `authorization_code` + PKCE и хранение/обновление `refresh_token` происходят на стороне сервера Nuxt.
  - Сами OAuth-токены (`access_token`, `refresh_token`, `id_token`) хранятся в **серверной сессии в Redis** (а не внутри cookie — иначе они легко превышают лимит 4 КБ и не поддаются мгновенному серверному отзыву).
  - В браузер уходит только подписанная opaque cookie `HttpOnly; Secure; SameSite=Lax` с идентификатором `sessionId`.
  - Токены не хранятся в `localStorage` и не доступны клиентскому JS (защита от XSS).
- **Защита от CSRF:**
  - Для защиты от **Login CSRF** `state`, `nonce` и `code_verifier` сохраняются в короткоживущей подписанной cookie на время OAuth-редиректа и строго сверяются на `/auth/callback`.
  - Поскольку `SameSite=Lax` не защищает от запросов с соседних поддоменов (`same-site != same-origin`), на мутирующих BFF-запросах (особенно checkout и действия в админке) дополнительно проверяются заголовки `Origin` / `Sec-Fetch-Site`.
- **Выход (Logout):** удаление сессии из Redis, очистка cookie и (опционально) RP-Initiated Logout на стороне IdP.
- **API:** `apps/api` проверяет Bearer JWT на `/api/v1/me/*` (замена текущей dev-заглушки `DevAccountController`).

#### Админка

- Вход через **тот же IdP** с **отдельными** `STAFF_OIDC_ISSUER`, `STAFF_OIDC_AUDIENCE`, `STAFF_OIDC_JWKS_URL`. Раздельные `audience` обязательны, чтобы обычный пользовательский `access_token` гарантированно не прошёл проверку в админ-эндпоинтах.
- Обязательная MFA для сотрудников: по документации **Logto Cloud** (проверено через MCP) настройка принудительной MFA действует на уровне тенанта/организации (а не отдельного приложения); при необходимости дополнительной жёсткой изоляции выполняется проверка клеймов `amr` / `acr` на стороне `apps/api` либо выносится отдельный staff-тенант.
- Права определяются **внутри биллинга** по таблице `StaffRole` (`owner`, `admin`, `analyst`, `support`, `viewer`) и матрице `ROLE_PERMISSIONS` в `apps/api/src/staff.ts`:
  - `analytics:read`, `catalog:read`, `catalog:write`, `customers:read`, `customers:write`, `integrations:read`, `integrations:write`, `audit:read`, `staff:read`, `staff:manage`.
- Все изменяющие действия сотрудников пишутся в `AdminAuditLog` (без PII в `before`/`after`).

---

### 3.5. Уровень 5 — Программный доступ: MCP, аналитика, CLI и удалённое управление

`ProductApiKey` остаётся **строго для S2S-интеграций продуктов**. Для неинтерактивных пользовательских и административных сценариев вводятся две отдельные сущности (фаза 5):

#### `UserApiKey` (Personal Access Token — PAT)

- **Для чего:** подключение MCP-серверов пользователя, личные скрипты, выгрузка собственной статистики/истории, автоматизация.
- **Привязка:** конкретный `accountId` (пользователь не может получить доступ к чужому аккаунту). Для ключей со скоупом `ai:invoke`, используемых в `apps/gateway`, рекомендуется также привязывать ключ к `productId` (или к явному allowlist разрешённых продуктов), чтобы шлюз однозначно определял `productCode` при резервировании и выборе провайдерских ключей.
- **Примеры scopes:** `ai:invoke`, `wallet:read`, `usage:read`, `subscriptions:read`, `mcp:invoke`.
- **Ограничения:** обязательный или рекомендуемый срок действия (`expiresAt`), отображение `lastUsedAt`, мгновенный отзыв в личном кабинете (не влияет на OIDC-сессии в `../tyco`).

#### `StaffApiKey` (Admin / Automation Key)

- **Для чего:** удалённое управление каталогом, аналитика/BI-дашборды, административный MCP-сервер, CI-интеграции.
- **Привязка:** `Identity` сотрудника с `StaffRole`. Итоговые права ключа — **пересечение** прав `scopes` ключа и текущих прав `StaffRole` владельца (при понижении роли или удалении сотрудника ключ немедленно теряет доступ).
- **Примеры scopes:** `analytics:read`, `usage:read`, `catalog:read`, `catalog:write`, `customers:read`, `mcp:admin`.
- **Аудит:** каждое действие через `StaffApiKey` записывается в `AdminAuditLog` с отметкой идентификатора ключа (`keyId`).

#### Единый формат ключей

По аналогии с реализованным форматом в `../bloggerdog`:

| Тип ключа | Префикс | Формат |
| :--- | :--- | :--- |
| S2S-ключ продукта (`ProductApiKey`) | `bill_prod_` | `bill_prod_<secret><crc32>` |
| Пользовательский PAT (`UserApiKey`) | `bill_pat_` | `bill_pat_<secret><crc32>` |
| Административный ключ (`StaffApiKey`) | `bill_adm_` | `bill_adm_<secret><crc32>` |

- Контрольная сумма **CRC32** в конце токена позволяет отсекать невалидные/повреждённые строки с `401` без обращения к БД.
- Явные префиксы упрощают работу сканеров секретов (GitGuardian, GitHub secret scanning и т. п.) и быструю идентификацию типа ключа на входе.
- В БД хранится только **SHA-256 хеш** (`keyHash`) и короткий отображаемый `prefix`.

---

### 3.6. Уровень 6 — Вебхуки (входящие и исходящие)

- **Входящие вебхуки (Polar, Paddle, RevenueCat):** аутентификация по криптографической подписи/секрету конкретного провайдера + проверка временной метки (защита от replay). Идемпотентность обеспечивается через `BillingWebhookEvent (source, externalEventId)`.
- **Исходящие вебхуки продуктам (`ProductWebhookEndpoint`):** подпись тела запроса секретом эндпоинта (хранится зашифрованно, `secretEncrypted`), защита от replay по timestamp. Ротация секрета без простоя поддерживается полями `previousSecretEncrypted` и `previousSecretExpiresAt`.

---

## 4. JWT-клеймы, TTL и защита от злоупотреблений

### Обязательные клеймы access token

| Клейм | Назначение |
| :--- | :--- |
| `iss` | URL издателя OIDC (сопоставляется с `USER_OIDC_ISSUER` / `STAFF_OIDC_ISSUER`) |
| `sub` | Устойчивый идентификатор пользователя в IdP (вместе с `iss` образует ключ `IdentityBinding`) |
| `aud` | Аудитория API биллинга (`USER_OIDC_AUDIENCE` / `STAFF_OIDC_AUDIENCE`) |
| `exp` | Время истечения токена (обязательный claim при проверке) |
| `azp` / `client_id` | Идентификатор OAuth-клиента — используется в `apps/gateway` для определения `productCode` |
| `email` *(опционально в access token)* | Email для отображения/уведомлений (сохраняется в `BillingAccount.email`). См. примечание ниже |
| `email_verified` *(опционально в access token)* | Подтверждённость email (см. примечание и раздел про антиабьюз ниже) |

> **Важно про `email` и `email_verified` в Logto Cloud / OIDC:** по стандарту OIDC (и по умолчанию в Logto) клеймы `email` и `email_verified` возвращаются в **ID Token** и **`/oidc/me` (UserInfo)**, а **не** в JWT Access Token для API Resource.
> Поэтому фиксируются два допустимых способа получения:
> 1. **Custom JWT Claims в Logto** — явно добавить `email` и `email_verified` в access token через скрипт кастомизации клеймов (проверить доступность на выбранном тарифе Logto Cloud).
> 2. **Fallback через UserInfo (`/oidc/me`)** — при первом резолве `(iss, sub)` (и повторно, пока флаг не подтверждён) `apps/api` запрашивает `/oidc/me` с тем же `access_token` и кэширует `email` / `emailVerifiedAt` в `BillingAccount`.

### Ленивое создание `Identity` и связывание аккаунтов

- **Защита от гонки (race condition):** после логина клиент (`../tyco` или `apps/web`) обычно отправляет несколько параллельных запросов (`/me`, `/me/wallet`, `/me/entitlements`). При ленивом создании `Identity`, `IdentityBinding` и личного `BillingAccount` обязательно обрабатывать конфликт уникальности `P2002` на `IdentityBinding (issuer, subject)` (через повторное чтение или идемпотентный `upsert` в транзакции), чтобы первые запросы не падали с `500`.
- **Запрет небезопасного авто-мержа:** при будущем объединении привязок `IdentityBinding` (например, `product:<id>` + OIDC из Logto) **запрещено** автоматически объединять аккаунты только по совпадению `email`, если `email_verified !== true` у обеих сторон (защита от pre-account takeover).

### TTL токенов

- В **Logto Cloud** тарификация учитывает количество выпущенных токенов, поэтому для API биллинга задаётся практичный баланс: `access_token` с TTL **1–24 часа** (в пределах 24 ч при использовании Logto Cloud; при переходе на self-hosted Logto OSS TTL можно сократить до 15–60 минут).
- Поскольку токен может жить несколько часов, блокировка аккаунта (`BillingAccount.status = 'suspended' | 'deleted'`) проверяется **на сервере** при резолве `accountId` (с коротким TTL кэша — не более 30–60 сек), поэтому блокировка вступает в силу почти мгновенно даже при действующем JWT.

### Бесплатный уровень и антиабьюз

- До любых AI-трат и начисления приветственных кредитов требуется `email_verified = true` из IdP:
  - `IdentityResolverService` выдаёт `default` `PlanGrant` только при `emailVerifiedAt !== null` и сбрасывает `emailVerifiedAt` при смене `email` на неподтверждённый (как при синхронизации из OIDC, так и при `POST /api/v1/me/profile`).
  - В `apps/gateway` (режим User JWT) запросы с `emailVerified === false` отклоняются с `403 EMAIL_NOT_VERIFIED` и не кэшируются, чтобы после подтверждения почты доступ открывался сразу.
- Ограничения числа регистраций с одного устройства/IP и защита от ботов настраиваются на стороне IdP и клиента продукта.
- Для снижения злоупотреблений на бесплатном уровне дополнительно работают оценка риска по `UsageEvent` и лимиты частоты (подробнее в [billing-service-design.md](./billing-service-design.md), §19 и §8.8).

---

## 5. Dev-контур без внешних сервисов

Чтобы разрабатывать и тестировать полный сквозной поток (`TyCo → вход → права → reserve → модель → commit → баланс в кабинете`) без обязательного облачного Logto:

1. **Локальный mock OIDC** (например, `mock-oauth2-server` в `compose.yaml`):
   - предоставляет OIDC discovery (`/.well-known/openid-configuration`), `JWKS`, Authorization Code + PKCE и loopback redirect для Tauri;
   - подключается через те же переменные окружения, что и боевой Logto:
     - `USER_OIDC_ISSUER`, `USER_OIDC_AUDIENCE`, `USER_OIDC_JWKS_URL`
     - `STAFF_OIDC_ISSUER`, `STAFF_OIDC_AUDIENCE`, `STAFF_OIDC_JWKS_URL`
   - при первом валидном токене `billing-api` лениво создаёт `Identity`, `IdentityBinding` и личный `BillingAccount`;
   - переход на боевой Logto Cloud — это смена переменных окружения и регистрация клиентов.
2. **Временные dev-переключатели** (работают **строго** при `NODE_ENV !== 'production'`):
   - `DEV_ACCOUNT_ENABLED=true` + `DEV_ACCOUNT_ID` + `DEV_PRODUCT_ID` — быстрый локальный старт веб-кабинета без поднятия OIDC;
   - `Authorization: Bearer dev-admin` (при `DEV_ACCOUNT_ENABLED=true`) — быстрый вход в админку под локальным `owner` (уже реализовано в `apps/api/src/staff.ts`).

---

## 6. Требования безопасности

- **Никаких `ProductApiKey` на клиентах:** только на доверенных серверах (`apps/gateway`, бэкенд `../bloggerdog`).
- **Игнорирование `x-billing-account-id` в User JWT-режиме:** при аутентификации по пользовательскому JWT аккаунт определяется исключительно из проверенного `(iss, sub)`.
- **Запрет передачи токенов и ключей в query string:** только `Authorization: Bearer ...` (или одноразовый `ws-ticket` для WebView WebSocket); access-логи `apps/gateway` обязаны срезать query string.
- **Rate limiting на auth-эндпоинтах:** обязательные лимиты частоты для `/api/v1/ws-ticket` и BFF-маршрутов `/auth/*` (вход, callback, refresh, logout).
- **Редактирование секретов в логах:** обязательный `redact` заголовков `authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-byok-api-key` и полей с токенами в Pino-логгере (реализовано в `apps/api/src/logging.ts` и `apps/gateway/src/logging.ts`).
- **Блокировка внутреннего контура в BFF:** `apps/web` прокси (`/api/v1/[...path].ts`) явно отклоняет запросы к `/api/v1/internal/*` с `404` до проксирования в `billing-api`.
- **Хранение ключей в БД:** только SHA-256 хеш; секрет показывается пользователю/админу один раз при создании.
- **Ротация без простоя:** для `ProductApiKey` (2 активных ключа), `GATEWAY_SERVICE_API_KEYS` (current + previous) и `ProductWebhookEndpoint` (`previousSecretEncrypted`).
- **Изоляция ошибок в UI:** наружу отдаются стабильные коды ошибок (без внутренних стеков и сырых сообщений верификации JWT).

---

## 7. Конфигурация переменных окружения (сводка)

| Переменная | Где | Назначение |
| :--- | :--- | :--- |
| `USER_OIDC_ISSUER` | `apps/api`, `apps/gateway`, `apps/web` | URL издателя пользовательского OIDC (Logto / mock-OIDC) |
| `USER_OIDC_AUDIENCE` | `apps/api`, `apps/gateway`, `apps/web` | Ожидаемая аудитория (`aud`) пользовательских access token |
| `USER_OIDC_JWKS_URL` | `apps/api`, `apps/gateway` | URL JWKS для локальной проверки подписей |
| `USER_OIDC_USERINFO_URL` | `apps/api` | Опциональный override URL `/userinfo` для fallback-получения `email` / `email_verified` |
| `OIDC_PRODUCT_CLIENTS` | `apps/api`, `apps/gateway` | Соответствие `client_id` / `azp` → `productCode` (например, `tyco`) |
| `STAFF_OIDC_ISSUER` / `AUDIENCE` / `JWKS_URL` | `apps/api`, `apps/web` | Параметры OIDC для входа сотрудников в админку (отдельный `audience`) |
| `STAFF_BOOTSTRAP_OWNER_SUBJECTS` | `apps/api` | Список OIDC `sub`, автоматически получающих роль `owner` при первом входе (bootstrap) |
| `WEB_SESSION_SECRET` | `apps/web` | Секрет подписи BFF-сессионных и OIDC-транзакционных cookie (≥ 32 символов, обязателен в production) |
| `WEB_PUBLIC_ORIGIN` | `apps/web` | Публичный origin портала для `redirect_uri` и CSRF-проверки `Origin`/`Referer` |
| `WEB_COOKIE_SECURE` | `apps/web` | Флаг `Secure` для cookie BFF (по умолчанию `true` при `NODE_ENV=production`) |
| `WEB_USER_OIDC_CLIENT_ID` / `CLIENT_SECRET` / `SCOPES` | `apps/web` | Настройки OAuth-клиента личного кабинета в IdP |
| `WEB_STAFF_OIDC_CLIENT_ID` / `CLIENT_SECRET` / `SCOPES` | `apps/web` | Настройки OAuth-клиента админки в IdP |
| `GATEWAY_SERVICE_API_KEYS` | `apps/api`, `apps/gateway` | Список активных внутренних сервисных ключей для изолированного канала `gateway → billing-api` (поддержка ротации `current` + `previous` без простоя) |
| `REDIS_URL` *(или `REDIS_HOST` + `REDIS_PORT`)* | `apps/web`, `apps/gateway`, `apps/api` | Единый URL подключения к Redis (приоритетнее `REDIS_HOST`/`REDIS_PORT`; поддерживает `redis://`, `rediss://`, auth и db) для BFF-сессий, `ws-ticket`, rate limit, BullMQ и Pub/Sub-инвалидации кэша |
| `DEV_ACCOUNT_ENABLED` / `DEV_ACCOUNT_ID` / `DEV_PRODUCT_ID` | `apps/api`, `apps/web` | Временные dev-переключатели (запрещены в production) |

---

## 8. Выбор библиотек и инструментов

Важно разделять **аутентификацию (AuthN)** — «кто это?» — и **авторизацию (AuthZ)** — «что ему можно?».

### Аутентификация (AuthN)

| Слой | Рекомендация | Почему / что **не** брать |
| :--- | :--- | :--- |
| **`apps/api` и `apps/gateway` (NestJS/Fastify)** | Уже подключённый **`jose`** + свой тонкий `OidcJwtVerifier` и NestJS Guards | `jose` — стандарт де-факто для JWT/JWKS в Node.js. **`passport` / `passport-jwt`** не нужны (устарели, плохо сочетаются с Fastify). **Better Auth / Lucia** не нужны, так как IdP внешний (Logto) |
| **`apps/web` (Nuxt 4 BFF)** | **`openid-client` (v6)** (от автора `jose`) + серверные сессии в Redis (через Nitro `useStorage` или `nuxt-auth-utils` с Redis-хранилищем) | Не пишем OAuth/OIDC-клиент (discovery, PKCE, `state`/`nonce`, refresh, revocation) вручную, но при этом не привязываемся к `@logto/nuxt` — сохраняется Принцип #1 |
| **`../tyco` (Tauri / Rust)** | Крейты **`oauth2`** (или **`openidconnect`**) + **`keyring`** | Стандартная и проверенная реализация PKCE/loopback/refresh и работа с системным хранилищем секретов ОС без самописной криптографии |

### Авторизация (AuthZ)

- **Внешние движки (CASL, Casbin, Oso, Cerbos) на текущем этапе не подключаем.**
- Текущая модель прав плоская и прозрачная:
  - админка: 5 ролей × 10 permissions (уже реализовано в `apps/api/src/staff.ts`);
  - программные ключи: проверка массива `scopes` и пересечение `key.scopes ∩ role.permissions`;
  - пользовательские данные: владение по `accountId` из токена + доменные правила `entitlements`.
- Обычные **NestJS Guards** и декларативные декораторы (`@RequireStaffPermission(...)`, `@RequireScope(...)`) здесь проще, типобезопаснее и легче тестируются, чем политика на внешнем DSL.
- Вернуться к выбору AuthZ-библиотеки (например, CASL или ReBAC-движка) имеет смысл только тогда, когда **внутри самого биллинга** появятся сложные иерархические ABAC/ReBAC-правила (пока командные роли и проекты живут на стороне SaaS-продуктов).

---

## 9. Порядок внедрения

Внедрение разбито на 6 последовательных фаз, чтобы не ломать существующий dev-поток и последовательно перевести продукты на правильную модель.

### Фаза 1. Единый OIDC-слой в `apps/api` ✅

- ✅ Вынести общий `OidcJwtVerifier` (на базе уже используемого в `apps/api/src/staff.ts` пакета `jose`) с кэшированием JWKS и валидацией `issuer`, `audience`, `exp`, алгоритмов `RS256`/`ES256`.
- ✅ Реализовать сервис резолва `(issuer, subject) → { identityId, accountId, status }` с ленивым созданием `Identity`, `IdentityBinding` и личного `BillingAccount` (с обработкой гонки `P2002` при параллельных первых запросах и выдачей `default` `PlanGrant` только при `emailVerifiedAt !== null`, если она включена).
- ✅ Зафиксировать получение `email` / `email_verified` (Custom JWT Claims в Logto или fallback-запрос `/oidc/me` с кэшированием в БД; транзиентные ошибки discovery не кэшируются навсегда; смена `email` сбрасывает `emailVerifiedAt`).
- ✅ Перевести `/api/v1/me/*` с заглушки `DevAccountController` на проверку Bearer JWT (оставив `DEV_ACCOUNT_ENABLED` как fallback только для локального dev).
- ✅ Добавить изолированный внутренний контур (`/api/v1/internal/*`) с авторизацией по `GATEWAY_SERVICE_API_KEYS` (для `apps/gateway`).
- ✅ Добавить `x-api-key` в `redact` Pino-логгера (`apps/api/src/logging.ts`), локальный mock-OIDC в `compose.yaml` и документировать `.env.example`.

**Критерий готовности:** ✅ тесты на валидный/просроченный/поддельный JWT, гонку при ленивом создании аккаунта (`P2002`), блокировку `suspended` аккаунта; `/api/v1/me` работает через mock-OIDC.

### Фаза 2. Двухрежимная аутентификация в `apps/gateway` ✅

- ✅ Перевести вызовы `apps/gateway → billing-api` на изолированный внутренний контур (`/api/v1/internal/*`) с `GATEWAY_SERVICE_API_KEYS` (ротация `current` + `previous`).
- ✅ Поддержать на всех клиентских эндпоинтах (`GET /api/v1/models`, `POST /api/v1/chat/completions`, `POST/WS /api/v1/stt/*`, `WS /api/v1/live/*`, будущий `/api/v1/translate/*`) детерминированную маршрутизацию и оба текущих режима:
  - ✅ **User JWT:** проверка по `USER_OIDC_*`, определение `productCode` по `azp`/`client_id`, резолв `accountId`, проверка `emailVerified === true` (`403 EMAIL_NOT_VERIFIED` без кэширования), принудительное игнорирование `x-billing-account-id`.
  - ✅ **S2S `ProductApiKey` (`bill_prod_...`):** проверка CRC32/хеша (включая раннюю отсечку на `/api/v1/s2s/*`), кэш TTL 30–60 сек и публикация инвалидации в Redis Pub/Sub канал `billing:api-keys:invalidate` из `apps/api` при отзыве/обновлении ключа и смене статуса продукта (с очисткой `s2sKeyCache` и `productByCodeCache`).
  - ⏳ **PAT `UserApiKey` (`bill_pat_...`):** перенесено целиком в фазу 5 вместе с Prisma-моделью `UserApiKey` и UI выпуска/отзыва.
- ✅ Реализовать `POST /api/v1/ws-ticket` (одноразовый тикет в Redis с энтропией ≥ 128–256 бит и TTL ≤ 30 сек, с rate limit через `onRoute`, зарегистрированный до `@fastify/rate-limit`) для WebView WebSocket-клиентов; убедиться, что query string обрезается в логах `apps/gateway`.

**Критерий готовности:** ✅ интеграционный тест подтверждает, что User JWT работает для LLM и STT, чужой `x-billing-account-id` в заголовке игнорируется в режиме User JWT, а S2S `ProductApiKey` продолжает работать.

### Фаза 3. Переключение `../tyco` на OAuth 2.0 + PKCE ✅

- ✅ Реализован в Rust-части Tauri поток Authorization Code + PKCE (`src-tauri/src/services/billing_auth/`: `oidc.rs`, `loopback.rs`, `account.rs`, `mod.rs`) на крейте **`openidconnect`** с адаптером поверх `reqwest` (верификация `id_token` и `nonce`, без самописного `pkce.rs`), локальным loopback-сервером (`127.0.0.1:0`, проверкой `state`, таймаутом 180 сек, отменой и немедленным закрытием).
- ✅ Поддержан как эфемерный порт loopback (`127.0.0.1:0`, RFC 8252 §7.3), так и пул фиксированных портов через `TYCO_OIDC_REDIRECT_PORTS` (обязателен для зарегистрированных Native-приложений в Logto Cloud).
- ✅ `refresh_token` хранится в системном keyring ОС отдельно от `SecretStore` (`auth.billing.refresh_token`), `access_token` — только в памяти с single-flight тихим обновлением (запас 60 сек); при **Logout** вызывается OIDC token revocation (`POST <revocation_endpoint>`), очищаются память и keyring, а следующий вход запрашивает `prompt=login`.
- ✅ Убран ручной ввод `ProductApiKey` для провайдера `billing` в UI настроек (`LlmConnectionCard.vue`); заменён на блок аккаунта с кнопками «Войти / Выйти», отменой входа, обновлением профиля и отображением баланса.
- ✅ Единый `access_token` прозрачно подставляется Rust-прокси (`commands/net.rs`) для LLM, STT (Deepgram и Gemini Live) и синхронизации моделей без передачи токена в WebView; `GET /api/v1/me` используется для отображения аккаунта и баланса (при старте профиль догружается автоматически, если в keyring есть `refresh_token`). В `exchange_code` передаётся RFC 8707 параметр `resource` для совместимости с Logto Cloud.

**Критерий готовности:** ✅ пользователь в `../tyco` один раз логинится в системном браузере и без ввода ключей сразу пользуется LLM и STT; logout отзывает токен и очищает keyring. *(Проверка против боевого Logto Cloud — в фазе 4.)*

### Фаза 4. Веб-портал `apps/web` (личный кабинет + админка) и боевой Logto Cloud

- ✅ Реализовать Nuxt BFF-аутентификацию на базе **`openid-client` (v6)** с серверными сессиями в **Redis** и подписанной `HttpOnly; Secure; SameSite=Lax` cookie с `sessionId` (без токенов в cookie/`localStorage`). Раздельные контуры для личного кабинета (`/auth/*`, `USER_OIDC_*`) и админки (`/auth/admin/*`, `STAFF_OIDC_*`).
- ✅ Добавить защиту от CSRF (`state` + `nonce` + `code_verifier` в короткоживущей подписанной cookie, проверка `Origin`/`Sec-Fetch-Site`/`Referer` на мутирующих BFF-запросах с запретом пустых заголовков в production), атомарный rate limiting на `/auth/*`, блокировку `/api/v1/internal/*` в прокси и полный **Logout** (удаление сессии в Redis + revocation + RP-Initiated Logout при наличии `end_session_endpoint`).
- ✅ В dev-тенанте Logto Cloud `Bozonx` (`3d06nc`, проверено через MCP) зарегистрированы все три приложения с ротацией `refresh_token`: `Bozonx Billing User Profile` (`http://localhost:3012/auth/callback`), `Bozonx Billing Admin` (`http://localhost:3012/auth/admin/callback`), `TyCo` (Native, фиксированные порты `http://127.0.0.1:43121–43123/callback`).
- ⏳ Настроить боевой тенант **Logto Cloud**, подключить Resend для писем, настроить раздельные API Resources для `USER_OIDC_*` и `STAFF_OIDC_*` (разные `audience`, MFA на уровне тенанта/организации).
- ⏳ Проверить сквозной SSO-сценарий: вход в `../tyco` → переход в личный кабинет в браузере без повторного логина.

**Критерий готовности:** боевой Logto Cloud работает для `../tyco`, личного кабинета и админки; dev-флаг `DEV_ACCOUNT_ENABLED` отключён в production; user-токен не принимается админкой.

### Фаза 5. Программные ключи (`UserApiKey` и `StaffApiKey`)

- Добавить миграцию Prisma для `UserApiKey` (PAT, включая опциональную/обязательную привязку `productId` для `ai:invoke`) и `StaffApiKey` с полями `keyHash`, `prefix`, `scopes[]`, `expiresAt`, `lastUsedAt`, `revokedAt`.
- Реализовать формат с префиксами (`bill_pat_`, `bill_adm_`; `bill_prod_` уже реализован) и контрольной суммой CRC32.
- Поддержать **третий режим PAT (`bill_pat_...`) в `apps/gateway`** (маршрутизация, валидация через `/api/v1/internal/*`, scope `ai:invoke`, игнор `x-billing-account-id`, `productCode` из ключа) и ключи на эндпоинтах аналитики, статистики, удалённого управления и будущего MCP-сервера.
- Добавить UI выпуска/просмотра/отзыва PAT в личном кабинете и `StaffApiKey` в админке.

**Критерий готовности:** можно выпустить PAT с узким scope, использовать его в CLI/MCP и мгновенно отозвать без сброса входа в `../tyco`.

### Фаза 6. Подключение `../bloggerdog` по S2S

- Выпустить `ProductApiKey` (с ротацией) для бэкенда `../bloggerdog`.
- Интегрировать маппинг пользователей (`POST /api/v1/s2s/accounts/external`, `issuer = product:<productId>`) и при необходимости командные аккаунты (`kind = 'team'`).
- Настроить исходящие вебхуки (`ProductWebhookEndpoint`) для мгновенной инвалидации кэша прав на стороне `../bloggerdog`.

**Критерий готовности:** запросы пользователей `../bloggerdog` проходят через его бэкенд по S2S `ProductApiKey` в `billing-api` и `apps/gateway` без раскрытия ключей на фронтенде.
