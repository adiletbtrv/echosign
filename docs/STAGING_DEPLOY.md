# Стенд EchoSign для приемки

Стенд использует тестовые учетные записи и вымышленные диалоги. Для ES-04 Атаю нужны HTTPS-ссылка на консоль и отдельная учетная запись оператора. Пароль передайте через согласованный закрытый канал.

## 1. База данных Supabase

1. Создайте отдельный проект EchoSign для стенда. Убедитесь, что схема `echosign` отсутствует в списке Exposed schemas в настройках Data API.
2. Через `psql` подключитесь как администратор стенда по адресу Session Pooler, порт `5432`, с проверкой TLS. Используйте защищенную конфигурацию подключения и интерактивный ввод пароля. В примере `echosign-staging-admin` - имя локального сервиса подключения `pg_service.conf`.

   ```powershell
   psql "service=echosign-staging-admin" -X -v ON_ERROR_STOP=1 `
     -f apps/api/migrations/001_session_core.sql `
     -f apps/api/migrations/002_stream_tickets.sql `
     -f apps/api/migrations/003_mvp_operations.sql `
     -f apps/api/scripts/setup-staging-role.sql
   ```

3. В той же базе выполните `\password echosign_api` в интерактивном `psql`. Применяйте миграции только один раз по порядку. Скрипт прав можно повторить отдельно. Храните пароль роли в настройках сервиса API.
4. Подготовьте тестовую учетную запись через `apps/api/src/provision-staff.ts` с временным административным `DATABASE_URL`. Добавьте в этот URL параметры `sslmode=verify-full` и `sslrootcert` с URL-кодированным путем к файлу CA. Переменные для учетной записи описаны в [инструкции API](../apps/api/README.md). Для отдельного подключения API через Session Pooler используйте имя `echosign_api.<PROJECT_REF>`. [Подключение Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 2. API в Railway

1. Привяжите отдельный сервис к согласованной версии исходников. В настройках укажите корень `/apps/api`. Railway использует [Dockerfile](../apps/api/Dockerfile). Установите одну реплику, проверку `/health` и таймаут проверки 30 секунд. Создайте HTTPS-домен сервиса. [Корневой каталог Railway](https://docs.railway.com/deployments/monorepo) · [Проверки Railway](https://docs.railway.com/deployments/healthchecks)
2. Задайте `HOST=0.0.0.0`, `DATABASE_URL` роли `echosign_api`, `QR_REPLAY_KEY` и точный HTTPS origin консоли в `AUTH_ALLOWED_ORIGINS`. Загрузите CA Supabase из настроек базы и передайте его в `DATABASE_SSL_CA` как PEM. Оставьте `DATABASE_SSL_REJECT_UNAUTHORIZED=true`. Уберите параметры `ssl*` из URL, чтобы драйвер использовал проверку TLS из настроек API. Сохраните `QR_REPLAY_KEY` между перезапусками. [SSL для PostgreSQL в Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement)
3. Для разных сайтов Web и API задайте `AUTH_CROSS_SITE_REFRESH_COOKIE=true`. Настройки доверия прокси меняйте после подтверждения, что доверенный прокси устанавливает входной `X-Forwarded-For` и приложение недоступно в обход него. `TRUST_PROXY` действует на REST. Лимит WSS учитывает IP непосредственного соединения, поэтому клиенты за одним прокси могут делить лимит.
4. Исключите строку запроса WebSocket из журналов. API принимает `PORT` от Railway. Маршрутизируйте оба WebSocket-клиента на одну реплику, чтобы восстановление использовало тот же буфер.

## 3. Консоль в Vercel

1. Привяжите проект Vite к согласованной версии исходников, выберите `/apps/web` как корневой каталог и Node.js 24. Задайте `VITE_API_ORIGIN` равным HTTPS origin Railway перед сборкой.
2. Откройте URL стенда из браузера с доступом Атая. Добавьте именно этот origin в `AUTH_ALLOWED_ORIGINS` на Railway. При смене URL повторите проверку входа и WSS. [Настройка Vite в Vercel](https://vercel.com/docs/frameworks/frontend/vite)

## 4. Проверка перед передачей Атаю

1. Откройте Web по HTTPS. Проверьте, что API отвечает `200` на `/health`. До загрузки проверенной модели `/ready` может отвечать `503`. Укажите внутренние адреса `INFERENCE_URL` и `INFERENCE_READY_URL`. После применения миграции 003 повторите выдачу прав через `apps/api/scripts/setup-staging-role.sql` до переключения API. Пройдите вход и создание сессии, чтобы отдельно подтвердить доступ API к базе.
2. Перезагрузите консоль и подтвердите восстановление входа в браузере QA. При блокировке cross-site cookie проверьте настройки браузера и используйте согласованные поддомены одного сайта.
3. Создайте QR, погасите его клиентом и проверьте двустороннее соединение WSS через тестовый диалог. Повторное погашение QR должно дать `410 QR_UNAVAILABLE`. Проверьте завершение сессии. Шаги и ожидаемые результаты описаны в [гайде QA](QA_GUIDE.md).
4. Запишите проверенный URL и версию сборки в ES-02 и передайте ссылку Атаю. Храните учетные данные отдельно от карточки.
