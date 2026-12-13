# API

Node.js 24, TypeScript strict, Fastify, Zod и PostgreSQL. Форматы описаны в [OpenAPI](../../docs/openapi.yaml) и [протоколе WebSocket](../../docs/ws-protocol.md).

## Локальный запуск

Из корня репозитория запустите PostgreSQL, API и Web одной командой. Нужны Node.js 24 и утилиты PostgreSQL 17 в `PATH` или в каталоге `PG_BIN`.

```sh
npm ci --prefix apps/api
npm ci --prefix apps/web
node --env-file-if-exists=.env scripts/local.mjs
```

Настройки портов и локального оператора - в [корневом примере](../../.env.example). Скрипт создает временную базу, применяет миграции и выводит ссылку на консоль и данные тестового оператора. При остановке завершает процессы и удаляет временную базу. По умолчанию Web открывается на `http://127.0.0.1:5173`, API - на `http://127.0.0.1:3000`. Для проверки через прокси Vite задайте `WEB_API_MODE=proxy`.

## Отдельный запуск API

1. Создайте пустую базу PostgreSQL. Из `apps/api` выполните `npm ci`, затем примените миграции командой `psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/001_session_core.sql -f migrations/002_stream_tickets.sql -f migrations/003_mvp_operations.sql`. В существующей базе примените только недостающие миграции по порядку, затем повторно выдайте права сервисной роли. Для PowerShell используйте `$env:DATABASE_URL`.
2. С учетной записью, которая может добавлять строки в `echosign.staff`, задайте `STAFF_TENANT_ID` (UUID организации), `STAFF_EMAIL`, `STAFF_PASSWORD` и при необходимости `STAFF_ROLE` (`operator` по умолчанию или `reviewer`). Выполните `node src/provision-staff.ts`. Используйте отдельные тестовые учетные записи.
3. Для процесса API задайте `DATABASE_URL` и `QR_REPLAY_KEY`. Сгенерируйте ключ через `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` и сохраните в защищенной конфигурации. Все реплики используют один ключ, включая перезапуски в пределах 24 часов.
4. Выполните `npm run build` и `npm start`. По умолчанию API слушает `127.0.0.1:3000`. Адрес и порт задаются через `HOST` и `PORT`.

`GET /health` проверяет процесс. Для `GET /ready` укажите `INFERENCE_READY_URL` - внутренний URL проверки готовности сервиса распознавания. Если таблицы, база или распознавание недоступны, `/ready` возвращает `503`. Для браузерного обновления токена и WebSocket укажите доверенные Origin в `AUTH_ALLOWED_ORIGINS`, через запятую. Вне локальной среды используйте HTTPS и WSS. В прокси исключите строку запроса WebSocket из журналов, так как в ней передается билет.

## Web на стенде

- При раздельном размещении задайте адрес API в `VITE_API_ORIGIN` до сборки Web и добавьте точный HTTPS origin консоли в `AUTH_ALLOWED_ORIGINS` API. REST и WebSocket используют один адрес API. Примеры - [API](.env.example) и [Web](../web/.env.example).
- Для поддоменов одного сайта оставьте `AUTH_CROSS_SITE_REFRESH_COOKIE=false`. Для разных сайтов включите `true`. API выдаст host-only cookie с `Secure`, `HttpOnly`, `SameSite=None` и `Partitioned`. Если браузер блокирует сторонние cookie и не поддерживает CHIPS, разместите Web и API на одном сайте или проксируйте `/v1` и WebSocket через origin консоли.
- При общем origin оставьте `VITE_API_ORIGIN` пустым, настройте прокси `/v1` с поддержкой Upgrade и добавьте origin консоли в список API.

Отдельной серверной роли PostgreSQL выдайте `USAGE` на схему `echosign`, `SELECT` на `echosign.staff`, `SELECT, INSERT` на `echosign.staff_access`, `SELECT, INSERT, UPDATE` на `echosign.staff_login`, `echosign.staff_refresh`, `echosign.counter_session` и `echosign.idempotency`. Для `echosign.stream_ticket` нужны `SELECT, INSERT, DELETE` и `UPDATE (digest)` для блокировки просроченных записей во время очистки. Оставьте схему закрытой для Supabase Data API. Учетные записи для миграций и добавления сотрудников держите отдельно от роли API.

## WebSocket

1. Оператор создает сессию, Android подключается по QR. Каждый клиент передает свой bearer-токен в `POST /v1/sessions/{sessionId}/stream-ticket` без тела запроса.
2. Откройте `/v1/sessions/{sessionId}/stream?ticket=...` с подпротоколом `echosign.v1`. Билет действует до 30 секунд и погашается один раз. При переподключении получите новый билет.
3. После `session.ready` отправьте `session.resume`. Начинайте прикладной обмен после `session.resume.result`, повторной доставки и `session.state`.

Для текущего стенда направляйте обоих участников и их переподключения в один процесс API. PostgreSQL защищает погашение билетов между процессами. Очередь повторной доставки и дедупликация живут в памяти процесса. Канал передает ручной ввод и STT-текст оператора, обновляет локаль и принимает окна точек. Пустые окна возвращают `no_hands`. Для непустых окон задайте `INFERENCE_URL` с путем `/v1/inference` и `INFERENCE_READY_URL` с путем `/ready` во внутренней сети. При отказе модели ручной ввод остается доступен.

История по умолчанию отключена. Оператор дает согласие при создании сессии, посетитель - при подключении. Только после согласия обоих участников API сохраняет финальные реплики и успешные переводы. Для чтения используйте `GET /v1/sessions/{sessionId}/messages` с действующим токеном владельца или подключенного посетителя. Каждый участник получает свою языковую версию. Через 24 часа запись исключается из выдачи. Запущенный API удаляет просроченные записи раз в минуту. Для сбора примеров жестов требуется отдельное согласие.

## Проверки

На отдельной тестовой базе примените все три миграции и укажите ее строку подключения в `TEST_DATABASE_URL`. Запустите `npm run lint`, `npm run typecheck`, `npm test` и `npm run build`. Тесты создают случайные учетные записи и проверяют REST и реальные WebSocket-подключения через два экземпляра API с общим PostgreSQL. CI поднимает собственную тестовую базу.

Из корня можно запустить тесты API на временной базе и проверить весь сценарий в Chromium.

```sh
node --env-file-if-exists=.env scripts/local.mjs --api-test
npm exec --prefix apps/web -- playwright-core install chromium
node --env-file-if-exists=.env scripts/local.mjs --smoke
```

Для проверки cross-site cookie задайте `WEB_HOST=localhost` и `AUTH_CROSS_SITE_REFRESH_COOKIE=true`. Smoke использует браузер для входа, QR и диалога, а отдельный WebSocket-клиент имитирует Android. В GitHub Actions проверяются прямое подключение, cross-site cookie и прокси Vite.
