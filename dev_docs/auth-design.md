# Аутентификация и авторизация — дизайн всех уровней

Документ описывает целевую архитектуру аутентификации и авторизации для `billing-ai-apps` (`billing-api`, `apps/gateway`, `apps/web`), подключаемых клиентских приложений (`../tyco` и др.), SaaS-продуктов со своим бэкендом (`../bloggerdog`) и программного доступа (MCP, аналитика, CLI, автоматизация).

Основной дизайн биллинг-сервиса — [billing-service-design.md](./billing-service-design.md).

**Статус:** дизайн принят, требуется реализация фаз 1–6 (см. раздел 8). На 28.12.2026 в коде реализованы проверка `STAFF_OIDC` (JWKS) и `ProductApiKey` (S2S), а `apps/gateway` принимает только `ProductApiKey` + `x-billing-account-id`; перевод публичных клиентов на OIDC/PKCE и двойную аутентификацию шлюза — ближайшие шаги.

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
| **1. Публичные клиентские приложения** | `../tyco` (Tauri), мобильные/веб-приложения, расширения | OAuth 2.0 Authorization Code + PKCE (RFC 7636, RFC 8252) → JWT `access_token` + `refresh_token` | `access`: 1–24 ч; `refresh`: недели (с ротацией) | Конкретный `Identity` → его `BillingAccount` | ⏳ План (фаза 3) |
| **2. AI-шлюз (`apps/gateway`)** | Вход: User JWT (публичные клиенты) или `ProductApiKey` (S2S). Выход в `billing-api`: внутренний сервисный ключ | Двойная аутентификация на входе + сервисный ключ на канале `gateway → billing-api` | По типу входного токена; внутренний ключ — постоянный с ротацией | User JWT: только владелец токена; S2S: `accountId` в рамках продукта | 🔄 Только S2S |
| **3. SaaS-продукты со своим бэкендом** | Сервер `../bloggerdog` и будущие SaaS | Постоянный `ProductApiKey` (S2S, `Authorization: Bearer`) | Долгоживущий, ротация без простоя (2 активных ключа) | Весь `Product` + `scopes` | ✅ Реализовано |
| **4. Веб-портал (кабинет и админка)** | `apps/web` (личный кабинет, админка) | Тот же OIDC IdP + Nuxt BFF (`HttpOnly; Secure; SameSite=Lax` cookie); для админки — `StaffRole` + `AdminAuditLog` | Сессия cookie + refresh на стороне BFF | Кабинет: свой `BillingAccount`; админка: права по `StaffRole` | 🔄 Админка `STAFF_OIDC`, кабинет dev-заглушка |
| **5. Программный доступ (MCP, аналитика, CLI)** | MCP-серверы, дашборды, скрипты, автоматизации | `UserApiKey` (PAT, `bill_pat_...`) и `StaffApiKey` (`bill_adm_...`) | Обязательный `expiresAt` + мгновенный отзыв | PAT: свой `accountId` + узкие `scopes`; Admin Key: `StaffRole` + узкие `scopes` | ⏳ План (фаза 5) |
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

- **Callback URL:** на Linux/Flatpak/Windows/macOS предпочтителен локальный **loopback** (`http://127.0.0.1:<ephemeral-port>/callback`), который Rust-часть Tauri поднимает только на время авторизации. Custom URI scheme (`tyco://auth/callback`) поддерживается как резервный вариант.
- **Хранение токенов:**
  - `refresh_token` (с ротацией на стороне IdP) хранится в системном хранилище секретов ОС (OS Keyring / Secret Service / Credential Manager / Keychain) через Rust.
  - `access_token` (JWT) хранится только в памяти и тихо обновляется до истечения `exp`.
  - В `localStorage` / обычные JSON-файлы конфига токены не пишутся.
- **Единый токен для всех операций:** TyCo отправляет `Authorization: Bearer <access_token>`:
  - в `billing-api`: `GET /api/v1/me`, `/api/v1/me/wallet`, `/api/v1/me/entitlements`, `/api/v1/me/operations`, `/api/v1/me/usage`, `/api/v1/me/subscriptions`, `POST /api/v1/checkout`;
  - в `apps/gateway`: `GET /api/v1/models`, `POST /api/v1/chat/completions`, `POST /api/v1/stt/*`, `WS /api/v1/stt/deepgram`, `WS /api/v1/live/google`, а позже `POST /api/v1/translate/*`.
- **WebSocket-аутентификация (STT Deepgram, Gemini Live):**
  - Если WebSocket открывается из нативного **Rust**-процесса Tauri — передаётся обычный заголовок `Authorization: Bearer <access_token>`.
  - Если WebSocket открывается из **JS внутри WebView** (где браузерный `WebSocket` API не позволяет задавать произвольные HTTP-заголовки) — клиент запрашивает одноразовый короткоживущий тикет:
    - `POST /api/v1/ws-ticket` (с `Authorization: Bearer <access_token>`) → `{ ticket, expiresInSec: 30 }`.
    - Тикет хранится в Redis (одноразовый `GETDEL`), привязан к `accountId`, `productId` и типу канала (`stt` / `live`).
    - **Передача JWT в query string (`?token=<jwt>`) запрещена** — query string попадает в access-логи, прокси и историю.

---

### 3.2. Уровень 2 — AI-шлюз (`apps/gateway`): двойной вход и внутренний канал

Сейчас `apps/gateway` принимает только `ProductApiKey` + `x-billing-account-id`. В целевой архитектуре шлюз поддерживает **два режима входной аутентификации** и отдельный **внутренний канал** к `billing-api`.

#### Режим A — User JWT (публичные клиенты: `../tyco`, мобильные, расширения)

1. Шлюз извлекает `Authorization: Bearer <jwt>` (или проверяет одноразовый `ws-ticket` для WebView WebSocket).
2. Локально проверяет подпись JWT, `iss`, `aud`, `exp` по кэшированному JWKS.
3. Резолвит `(issuer, sub) → { identityId, accountId, status }` через `billing-api` (с коротким кэшем в памяти/Redis). При `status` = `suspended` или `deleted` — отказ `403`.
4. **Обязательное правило:** клиентский заголовок `x-billing-account-id` в этом режиме **полностью игнорируется** (подмена аккаунта пользователем невозможна).
5. `productCode` определяется из OAuth-клейма `client_id` / `azp` по таблице соответствия (allowlist зарегистрированных клиентов в конфиге/БД).

#### Режим B — S2S `ProductApiKey` (SaaS-продукты: `../bloggerdog` и серверные интеграции)

1. Шлюз проверяет `Authorization: Bearer <ProductApiKey>` в `billing-api` (или по кэшу валидных ключей с быстрой инвалидацией при отзыве).
2. Продукт определяется ключом.
3. `accountId` берётся из заголовка `x-billing-account-id` (доверие к бэкенду продукта, который уже сам аутентифицировал конечного пользователя).

#### Внутренний канал `apps/gateway → billing-api`

Для выполнения `reserve`, `commit`, `release`, `discrepancy`, чтения прав и получения провайдерских ключей (`ProductProviderCredential`, `AccountProviderCredential`) `apps/gateway` использует **собственный внутренний сервисный ключ** (хранится только в переменных окружения шлюза и никогда не отдаётся клиентам). В пользовательском режиме (Режим A) этот ключ используется шлюзом от имени уже верифицированного `accountId` и `productId`.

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
- **Рекомендуемая схема (BFF в Nuxt server routes):**
  - Обмен `authorization_code` + PKCE и хранение/обновление `refresh_token` происходят на стороне сервера Nuxt.
  - В браузер уходит только зашифрованная cookie `HttpOnly; Secure; SameSite=Lax`.
  - Токены не хранятся в `localStorage` и не доступны клиентскому JS (защита от XSS).
- **API:** `apps/api` проверяет Bearer JWT на `/api/v1/me/*` (замена текущей dev-заглушки `DevAccountController`).

#### Админка

- Вход через **тот же IdP** (отдельные env `STAFF_OIDC_ISSUER`, `STAFF_OIDC_AUDIENCE`, `STAFF_OIDC_JWKS_URL` позволяют при необходимости выделить отдельное приложение/аудиторию в Logto или включить обязательную MFA для сотрудников).
- Права определяются **внутри биллинга** по таблице `StaffRole` (`owner`, `admin`, `analyst`, `support`, `viewer`) и матрице `ROLE_PERMISSIONS` в `apps/api/src/staff.ts`:
  - `analytics:read`, `catalog:read`, `catalog:write`, `customers:read`, `customers:write`, `integrations:read`, `integrations:write`, `audit:read`, `staff:read`, `staff:manage`.
- Все изменяющие действия сотрудников пишутся в `AdminAuditLog` (без PII в `before`/`after`).

---

### 3.5. Уровень 5 — Программный доступ: MCP, аналитика, CLI и удалённое управление

`ProductApiKey` остаётся **строго для S2S-интеграций продуктов**. Для неинтерактивных пользовательских и административных сценариев вводятся две отдельные сущности (фаза 5):

#### `UserApiKey` (Personal Access Token — PAT)

- **Для чего:** подключение MCP-серверов пользователя, личные скрипты, выгрузка собственной статистики/истории, автоматизация.
- **Привязка:** конкретный `accountId` (пользователь не может получить доступ к чужому аккаунту).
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
| `email` | Email для отображения/уведомлений (сохраняется в `BillingAccount.email`) |
| `email_verified` | Подтверждённость email (см. ниже) |

### TTL токенов

- В **Logto Cloud** тарификация учитывает количество выпущенных токенов, поэтому для API биллинга задаётся практичный баланс: `access_token` с TTL **1–24 часа** (в пределах 24 ч при использовании Logto Cloud; при переходе на self-hosted Logto OSS TTL можно сократить до 15–60 минут).
- Поскольку токен может жить несколько часов, блокировка аккаунта (`BillingAccount.status = 'suspended' | 'deleted'`) проверяется **на сервере** при резолве `accountId` (с коротким TTL кэша — не более 30–60 сек), поэтому блокировка вступает в силу почти мгновенно даже при действующем JWT.

### Бесплатный уровень и антиабьюз

- До любых AI-трат и начисления приветственных кредитов требуется `email_verified = true` из IdP.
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
- **Запрет передачи токенов и ключей в query string:** только `Authorization: Bearer ...` (или одноразовый `ws-ticket` для WebView WebSocket).
- **Редактирование секретов в логах:** обязательный `redact` заголовков `authorization`, `cookie`, `x-api-key`, `x-byok-api-key` и полей с токенами в Pino-логгере.
- **Хранение ключей в БД:** только SHA-256 хеш; секрет показывается пользователю/админу один раз при создании.
- **Ротация без простоя:** для `ProductApiKey` (2 активных ключа) и `ProductWebhookEndpoint` (`previousSecretEncrypted`).
- **Изоляция ошибок в UI:** наружу отдаются стабильные коды ошибок (без внутренних стеков и сырых сообщений верификации JWT).

---

## 7. Конфигурация переменных окружения (сводка)

| Переменная | Где | Назначение |
| :--- | :--- | :--- |
| `USER_OIDC_ISSUER` | `apps/api`, `apps/gateway` | URL издателя пользовательского OIDC (Logto / mock-OIDC) |
| `USER_OIDC_AUDIENCE` | `apps/api`, `apps/gateway` | Ожидаемая аудитория (`aud`) пользовательских access token |
| `USER_OIDC_JWKS_URL` | `apps/api`, `apps/gateway` | URL JWKS для локальной проверки подписей |
| `OIDC_PRODUCT_CLIENTS` | `apps/gateway` | Соответствие `client_id` / `azp` → `productCode` (например, `tyco`) |
| `STAFF_OIDC_ISSUER` / `AUDIENCE` / `JWKS_URL` | `apps/api` | Параметры OIDC для входа сотрудников в админку |
| `GATEWAY_SERVICE_API_KEY` | `apps/gateway` | Внутренний сервисный ключ для канала `gateway → billing-api` |
| `DEV_ACCOUNT_ENABLED` / `DEV_ACCOUNT_ID` / `DEV_PRODUCT_ID` | `apps/api` | Временные dev-переключатели (запрещены в production) |

---

## 8. Порядок внедрения

Внедрение разбито на 6 последовательных фаз, чтобы не ломать существующий dev-поток и последовательно перевести продукты на правильную модель.

### Фаза 1. Единый OIDC-слой в `apps/api`

- Вынести общий `OidcJwtVerifier` (на базе уже используемого в `apps/api/src/staff.ts` пакета `jose`) с кэшированием JWKS и валидацией `issuer`, `audience`, `exp`, алгоритмов `RS256`/`ES256`.
- Реализовать сервис резолва `(issuer, subject) → { identityId, accountId, status }` с ленивым созданием `Identity`, `IdentityBinding` и личного `BillingAccount` (плюс выдача `default` `PlanGrant`, если включена).
- Перевести `/api/v1/me/*` с заглушки `DevAccountController` на проверку Bearer JWT (оставив `DEV_ACCOUNT_ENABLED` как fallback только для локального dev).
- Добавить внутренний/S2S-эндпоинт для резолва `accountId` по `(issuer, subject)` (для `apps/gateway`).
- Добавить локальный mock-OIDC в `compose.yaml` и документировать `.env.example`.

**Критерий готовности:** тесты на валидный/просроченный/поддельный JWT, ленивое создание аккаунта, блокировку `suspended` аккаунта; `/api/v1/me` работает через mock-OIDC.

### Фаза 2. Двойная аутентификация в `apps/gateway`

- Выделить `apps/gateway` собственный внутренний сервисный ключ (`GATEWAY_SERVICE_API_KEY`) для вызовов в `billing-api` (`reserve`, `commit`, `release`, `entitlements`, `provider-credentials`).
- Поддержать на всех клиентских эндпоинтах (`GET /api/v1/models`, `POST /api/v1/chat/completions`, `POST/WS /api/v1/stt/*`, `WS /api/v1/live/*`, будущий `/api/v1/translate/*`) оба режима:
  - **User JWT:** проверка по `USER_OIDC_*`, определение `productCode` по `azp`/`client_id`, резолв `accountId`, принудительное игнорирование `x-billing-account-id`.
  - **S2S `ProductApiKey`:** сохранение текущего поведения для бэкендов SaaS.
- Реализовать `POST /api/v1/ws-ticket` (одноразовый тикет в Redis с TTL ~30 сек) для WebView WebSocket-клиентов.

**Критерий готовности:** интеграционный тест подтверждает, что User JWT работает для LLM и STT, чужой `x-billing-account-id` в заголовке игнорируется, а S2S `ProductApiKey` продолжает работать.

### Фаза 3. Переключение `../tyco` на OAuth 2.0 + PKCE

- Реализовать в Rust-части Tauri поток Authorization Code + PKCE с локальным loopback-сервером (`127.0.0.1:<port>/callback`).
- Хранить `refresh_token` в системном keyring ОС, `access_token` — в памяти с тихим обновлением.
- Убрать ручной ввод `ProductApiKey` для провайдера `billing` в UI настроек; заменить на кнопку «Войти / Выйти» и отображение статуса аккаунта.
- Использовать единый `access_token` для LLM, STT (и будущих переводов), а также для отображения баланса/подписки.

**Критерий готовности:** пользователь в `../tyco` один раз логинится в системном браузере и без ввода ключей сразу пользуется LLM и STT.

### Фаза 4. Веб-портал `apps/web` (личный кабинет + админка) и боевой Logto Cloud

- Реализовать Nuxt BFF-аутентификацию для личного кабинета и админки (`HttpOnly; Secure; SameSite=Lax` cookie, без токенов в `localStorage`).
- Зарегистрировать приложения (`tyco`, `billing-web`, `billing-admin`) в боевом **Logto Cloud**, подключить Resend для писем, настроить `USER_OIDC_*` и `STAFF_OIDC_*` (для админки — отдельная политика/MFA).
- Проверить сквозной SSO-сценарий: вход в `../tyco` → переход в личный кабинет в браузере без повторного логина.

**Критерий готовности:** боевой Logto Cloud работает для `../tyco`, личного кабинета и админки; dev-флаг `DEV_ACCOUNT_ENABLED` отключён в production.

### Фаза 5. Программные ключи (`UserApiKey` и `StaffApiKey`)

- Добавить миграцию Prisma для `UserApiKey` (PAT) и `StaffApiKey` с полями `keyHash`, `prefix`, `scopes[]`, `expiresAt`, `lastUsedAt`, `revokedAt`.
- Реализовать формат с префиксами (`bill_pat_`, `bill_adm_`, миграция формата `bill_prod_`) и контрольной суммой CRC32.
- Поддержать ключи на эндпоинтах аналитики, статистики, удалённого управления и будущего MCP-сервера.
- Добавить UI выпуска/просмотра/отзыва PAT в личном кабинете и `StaffApiKey` в админке.

**Критерий готовности:** можно выпустить PAT с узким scope, использовать его в CLI/MCP и мгновенно отозвать без сброса входа в `../tyco`.

### Фаза 6. Подключение `../bloggerdog` по S2S

- Выпустить `ProductApiKey` (с ротацией) для бэкенда `../bloggerdog`.
- Интегрировать маппинг пользователей (`POST /api/v1/s2s/accounts/external`, `issuer = product:<productId>`) и при необходимости командные аккаунты (`kind = 'team'`).
- Настроить исходящие вебхуки (`ProductWebhookEndpoint`) для мгновенной инвалидации кэша прав на стороне `../bloggerdog`.

**Критерий готовности:** запросы пользователей `../bloggerdog` проходят через его бэкенд по S2S `ProductApiKey` в `billing-api` и `apps/gateway` без раскрытия ключей на фронтенде.
