# API

Node.js 24, TypeScript strict, Fastify, Zod и PostgreSQL. Форматы описаны в [OpenAPI](../../docs/openapi.yaml) и [протоколе WebSocket](../../docs/ws-protocol.md).

## Локальный запуск

Из корня репозитория запусти PostgreSQL, API и Web одной командой. Нужны Node.js 24 и утилиты PostgreSQL 17 в `PATH` или в каталоге `PG_BIN`.

```sh
npm ci --prefix apps/api
npm ci --prefix apps/web
node --env-file-if-exists=.env scripts/local.mjs
```

Настройки портов и локального оператора - в [корневом примере](../../.env.example). Скрипт создает временную базу, применяет миграции и выводит ссылку на консоль и данные тестового оператора. При остановке завершает процессы и удаляет временную базу. По умолчанию Web открывается на `http://127.0.0.1:5173`, API - на `http://127.0.0.1:3000`. Для проверки через прокси Vite задай `WEB_API_MODE=proxy`.

## Отдельный запуск API

1. Создай пустую базу PostgreSQL. Из `apps/api` выполни `npm ci`, затем примени миграции командой `psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/001_session_core.sql -f migrations/002_stream_tickets.sql`. Если `001` уже применена, запусти только `002`. Для PowerShell используй `$env:DATABASE_URL`.
2. С учетной записью, которая может добавлять строки в `echosign.staff`, задай `STAFF_TENANT_ID` (UUID организации), `STAFF_EMAIL`, `STAFF_PASSWORD` и при необходимости `STAFF_ROLE` (`operator` по умолчанию или `reviewer`). Выполни `node src/provision-staff.ts`. Используй отдельные тестовые учетные записи.
3. Для процесса API задай `DATABASE_URL` и `QR_REPLAY_KEY`. Сгенерируй ключ через `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` и сохрани в защищенной конфигурации. Все реплики используют один ключ, включая перезапуски в пределах 24 часов.
4. Выполни `npm run build` и `npm start`. По умолчанию API слушает `127.0.0.1:3000`. Адрес и порт задаются через `HOST` и `PORT`.

`GET /health` проверяет процесс. Для `GET /ready` укажи `INFERENCE_READY_URL` - внутренний URL проверки готовности сервиса распознавания. Если таблицы, база или распознавание недоступны, `/ready` возвращает `503`. Для браузерного обновления токена и WebSocket укажи доверенные Origin в `AUTH_ALLOWED_ORIGINS`, через запятую. Вне локальной среды используй HTTPS и WSS. В прокси исключи строку запроса WebSocket из журналов, так как в ней передается билет.

## Web на стенде

- При раздельном размещении задай адрес API в `VITE_API_ORIGIN` до сборки Web и добавь точный HTTPS origin консоли в `AUTH_ALLOWED_ORIGINS` API. REST и WebSocket используют один адрес API. Примеры - [API](.env.example) и [Web](../web/.env.example).
- Для поддоменов одного сайта оставь `AUTH_CROSS_SITE_REFRESH_COOKIE=false`. Для разных сайтов включи `true`. API выдаст host-only cookie с `Secure`, `HttpOnly`, `SameSite=None` и `Partitioned`. Если браузер блокирует сторонние cookie и не поддерживает CHIPS, размести Web и API на одном сайте или проксируй `/v1` и WebSocket через origin консоли.
- При общем origin оставь `VITE_API_ORIGIN` пустым, настрой прокси `/v1` с поддержкой Upgrade и добавь origin консоли в список API.

Отдельной серверной роли PostgreSQL выдай `USAGE` на схему `echosign`, `SELECT` на `echosign.staff`, `SELECT, INSERT` на `echosign.staff_access`, `SELECT, INSERT, UPDATE` на `echosign.staff_login`, `echosign.staff_refresh`, `echosign.counter_session` и `echosign.idempotency`. Для `echosign.stream_ticket` нужны `SELECT, INSERT, DELETE` и `UPDATE (digest)` для блокировки просроченных записей во время очистки. Оставь схему закрытой для Supabase Data API. Учетные записи для миграций и добавления сотрудников держи отдельно от роли API.

## WebSocket

1. Оператор создает сессию, Android подключается по QR. Каждый клиент передает свой bearer-токен в `POST /v1/sessions/{sessionId}/stream-ticket` без тела запроса.
2. Открой `/v1/sessions/{sessionId}/stream?ticket=...` с подпротоколом `echosign.v1`. Билет действует до 30 секунд и погашается один раз. При переподключении получи новый билет.
3. После `session.ready` отправь `session.resume`. Начинай прикладной обмен после `session.resume.result`, повторной доставки и `session.state`.

Для текущего стенда направляй обоих участников и их переподключения в один процесс API. PostgreSQL защищает погашение билетов между процессами. Очередь повторной доставки и дедупликация живут в памяти процесса. Канал передает ручной ввод и STT-текст оператора, обновляет локаль и принимает окна точек. Пока ML и каталог фраз не подключены, пустые окна возвращают `no_hands`, а запросы к недоступным функциям дают `TEMPORARY_UNAVAILABLE`. Сохранение истории относится к отдельному этапу.

## Проверки

На отдельной тестовой базе примени обе миграции и укажи ее строку подключения в `TEST_DATABASE_URL`. Запусти `npm run lint`, `npm run typecheck`, `npm test` и `npm run build`. Тесты создают случайные учетные записи и проверяют REST и реальные WebSocket-подключения через два экземпляра API с общим PostgreSQL. CI поднимает собственную тестовую базу.

Из корня можно запустить тесты API на временной базе и проверить весь сценарий в Chromium.

```sh
node --env-file-if-exists=.env scripts/local.mjs --api-test
npm exec --prefix apps/web -- playwright-core install chromium
node --env-file-if-exists=.env scripts/local.mjs --smoke
```

Для проверки cross-site cookie задай `WEB_HOST=localhost` и `AUTH_CROSS_SITE_REFRESH_COOKIE=true`. Smoke использует браузер для входа, QR и диалога, а отдельный WebSocket-клиент имитирует Android. В GitHub Actions проверяются прямое подключение, cross-site cookie и прокси Vite.
