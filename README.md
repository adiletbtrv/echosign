# EchoSign

EchoSign - помощник для общения посетителя с оператором на стойке обслуживания в Кыргызстане. Android передает точки кистей для распознавания ограниченного словаря РЖЯ. В обратном направлении посетитель читает согласованный текст оператора на русском или кыргызском.

**[Приемка к 28 декабря](docs/RELEASE_CHECKLIST.md)** · [Консоль стенда](https://echosign-staging.vercel.app) · [Kanban](https://github.com/users/adiletbtrv/projects/5) · [Задачи MVP](https://github.com/adiletbtrv/echosign/milestone/1)

**На 19 декабря** [API](https://echosign-api.vercel.app/health) на Vercel отвечает на [проверку готовности](https://echosign-api.vercel.app/ready), проверка QR в Brave подтверждена (#27). Kotlin-клиент на JVM прошел подключение по QR, повторный запрос, WSS, карточки RU/KY и закрытие. Для проверки на телефоне [скачайте APK и SHA-256](https://github.com/adiletbtrv/echosign/actions/runs/49769479809/artifacts/16984607530) и откройте [инструкцию Android](apps/mobile/README.md).

Цель на 28 декабря 2026 года - демонстрация MVP на тестовых данных. [Проверка жестов](https://echosign-gesture-check.vercel.app/) работает отдельно на пяти записях и одном пустом окне. Для живого перевода нужна [проверка на телефоне](docs/GESTURE_CHECK.md).

| Каталог | Назначение |
| --- | --- |
| [Web](apps/web/README.md) | Демонстрация, [вход оператора](https://echosign-staging.vercel.app/#login), аналитика и проверка образцов |
| [API](apps/api/README.md) | Вход, QR-сессии, WebSocket и доступ к данным |
| [ML](apps/ml-service/README.md) | Распознавание ограниченного словаря |
| [Android](apps/mobile/README.md) | QR, камера, диалог и офлайн-карточки |

- Отслеживайте текущий статус в GitHub Issues и PR, сверяйте [архитектуру](docs/ARCHITECTURE.md) и [план до защиты](docs/WORKFLOW_AND_PIPELINE.md).
- Для работы в команде откройте [правила GitHub](CONTRIBUTING.md) и [инструкцию QA](docs/QA_GUIDE.md).
- Интеграции начинаются с [REST](docs/openapi.yaml) и [WebSocket](docs/ws-protocol.md).
