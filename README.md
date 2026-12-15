# EchoSign

EchoSign - помощник для общения посетителя с оператором на стойке обслуживания в Кыргызстане. Android передает точки кистей для распознавания ограниченного словаря РЖЯ. В обратном направлении посетитель читает согласованный текст оператора на русском или кыргызском.

**[Приемка к 21 декабря](docs/RELEASE_CHECKLIST.md)** · [Консоль стенда](https://echosign-staging.vercel.app) · [Kanban](https://github.com/users/adiletbtrv/projects/5) · [Задачи MVP](https://github.com/adiletbtrv/echosign/milestone/1)

**16 декабря.** [API](https://echosign-api.vercel.app/health) и [распознавание](https://echosign-api.vercel.app/ready) доступны на Vercel. Kotlin-клиент на JVM прошел подключение по QR, повторный запрос, WSS, карточки RU/KY и закрытие. Для проверки на телефоне [соберите APK с новым адресом](apps/mobile/README.md). Старые APK с адресом Railway не подходят.

Цель на 21 декабря 2026 года - демонстрация MVP на тестовых данных. [Проверка жестов](https://echosign-gesture-check.vercel.app/) работает отдельно на пяти записях. Для живого перевода нужна [проверка на телефоне](docs/GESTURE_CHECK.md).

| Каталог | Назначение |
| --- | --- |
| [Web](apps/web/README.md) | Консоль оператора, аналитика и проверка образцов |
| [API](apps/api/README.md) | Вход, QR-сессии, WebSocket и доступ к данным |
| [ML](apps/ml-service/README.md) | Распознавание ограниченного словаря |
| [Android](apps/mobile/README.md) | QR, камера, диалог и офлайн-карточки |

- Отслеживайте текущий статус в GitHub Issues и PR, сверяйте [архитектуру](docs/ARCHITECTURE.md) и [план до защиты](docs/WORKFLOW_AND_PIPELINE.md).
- Для работы в команде откройте [правила GitHub](CONTRIBUTING.md) и [инструкцию QA](docs/QA_GUIDE.md).
- Интеграции начинаются с [REST](docs/openapi.yaml) и [WebSocket](docs/ws-protocol.md).
