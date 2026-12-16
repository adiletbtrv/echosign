package kg.echosign.mobile.data.local

object SeedPhraseCards {
    val starterDeck: List<PhraseCardEntity> = listOf(
        // Public Service (ЦОН) - RU
        PhraseCardEntity("ps_passport_ready", "ru", "public_service", "Здравствуйте, я хочу проверить готовность паспорта.", 1),
        PhraseCardEntity("ps_need_certificate", "ru", "public_service", "Мне нужна справка о месте жительства.", 1),
        PhraseCardEntity("ps_queue_ticket", "ru", "public_service", "Подскажите, пожалуйста, мой номер в очереди.", 1),
        PhraseCardEntity("ps_repeat_slowly", "ru", "public_service", "Повторите, пожалуйста, медленнее или напишите текстом.", 1),

        // Public Service (ЦОН) - KY
        PhraseCardEntity("ps_passport_ready", "ky", "public_service", "Саламатсызбы, паспортумдун даярдыгын текшергим келет.", 1),
        PhraseCardEntity("ps_need_certificate", "ky", "public_service", "Мага жашаган жерим боюнча маалымкат керек.", 1),
        PhraseCardEntity("ps_queue_ticket", "ky", "public_service", "Кезектеги номеримди айтып коюңузчу.", 1),
        PhraseCardEntity("ps_repeat_slowly", "ky", "public_service", "Сураныч, жайыраак кайталаңыз же текст түрүндө жазыңыз.", 1),

        // Healthcare (Больница) - RU
        PhraseCardEntity("hc_appointment", "ru", "healthcare", "Я записан на приём к врачу.", 1),
        PhraseCardEntity("hc_pain_help", "ru", "healthcare", "У меня сильная боль, нужна срочная помощь.", 1),
        PhraseCardEntity("hc_prescription", "ru", "healthcare", "Мне нужно получить рецепт на лекарство.", 1),
        PhraseCardEntity("hc_allergy_info", "ru", "healthcare", "У меня есть аллергия на лекарства.", 1),

        // Healthcare (Больница) - KY
        PhraseCardEntity("hc_appointment", "ky", "healthcare", "Мен дарыгердин кабыл алуусуна жазылгам.", 1),
        PhraseCardEntity("hc_pain_help", "ky", "healthcare", "Катуу ооруп жатат, тез жардам керек.", 1),
        PhraseCardEntity("hc_prescription", "ky", "healthcare", "Мага дарыга рецепт алуу керек.", 1),
        PhraseCardEntity("hc_allergy_info", "ky", "healthcare", "Менде дары-дармектерге аллергия бар.", 1),

        // Banking (Банк) - RU
        PhraseCardEntity("bk_card_blocked", "ru", "banking", "Моя банковская карта заблокирована, нужна помощь.", 1),
        PhraseCardEntity("bk_transfer_issue", "ru", "banking", "Я хочу уточнить статус денежного перевода.", 1),
        PhraseCardEntity("bk_open_account", "ru", "banking", "Я хочу открыть новый счёт или получить карту.", 1),
        PhraseCardEntity("bk_pin_reset", "ru", "banking", "Мне нужно восстановить доступ к приложению.", 1),

        // Banking (Банк) - KY
        PhraseCardEntity("bk_card_blocked", "ky", "banking", "Банк картам бөгөттөлүп калды, жардам керек.", 1),
        PhraseCardEntity("bk_transfer_issue", "ky", "banking", "Акча которуунун абалын тактагым келет.", 1),
        PhraseCardEntity("bk_open_account", "ky", "banking", "Жаңы эсеп ачкым же карта алгым келет.", 1),
        PhraseCardEntity("bk_pin_reset", "ky", "banking", "Тиркемеге кирүү мүмкүнчүлүгүн калыбына келтирүү керек.", 1)
    )
}
