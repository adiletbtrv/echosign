import { digest } from './credentials.ts'
import type { Locale, Sector } from './contract.ts'

type Card = { id: string; sector: Sector; ru: string; ky: string }
const cards: Card[] = [
  { id: 'ps_passport_ready', sector: 'public_service', ru: 'Здравствуйте, я хочу проверить готовность паспорта.', ky: 'Саламатсызбы, паспортумдун даярдыгын текшергим келет.' },
  { id: 'ps_need_certificate', sector: 'public_service', ru: 'Мне нужна справка о месте жительства.', ky: 'Мага жашаган жерим боюнча маалымкат керек.' },
  { id: 'ps_queue_ticket', sector: 'public_service', ru: 'Подскажите, пожалуйста, мой номер в очереди.', ky: 'Кезектеги номеримди айтып коюңузчу.' },
  { id: 'ps_repeat_slowly', sector: 'public_service', ru: 'Повторите, пожалуйста, медленнее или напишите текстом.', ky: 'Сураныч, жайыраак кайталаңыз же текст түрүндө жазыңыз.' },
  { id: 'hc_appointment', sector: 'healthcare', ru: 'Я записан на прием к врачу.', ky: 'Мен дарыгердин кабыл алуусуна жазылгам.' },
  { id: 'hc_pain_help', sector: 'healthcare', ru: 'У меня сильная боль, нужна срочная помощь.', ky: 'Катуу ооруп жатат, тез жардам керек.' },
  { id: 'hc_prescription', sector: 'healthcare', ru: 'Мне нужно получить рецепт на лекарство.', ky: 'Мага дарыга рецепт алуу керек.' },
  { id: 'hc_allergy_info', sector: 'healthcare', ru: 'У меня есть аллергия на лекарства.', ky: 'Менде дары-дармектерге аллергия бар.' },
  { id: 'bk_card_blocked', sector: 'banking', ru: 'Моя банковская карта заблокирована, нужна помощь.', ky: 'Банк картам бөгөттөлүп калды, жардам керек.' },
  { id: 'bk_transfer_issue', sector: 'banking', ru: 'Я хочу уточнить статус денежного перевода.', ky: 'Акча которуунун абалын тактагым келет.' },
  { id: 'bk_open_account', sector: 'banking', ru: 'Я хочу открыть новый счет или получить карту.', ky: 'Жаңы эсеп ачкым же карта алгым келет.' },
  { id: 'bk_pin_reset', sector: 'banking', ru: 'Мне нужно восстановить доступ к приложению.', ky: 'Тиркемеге кирүү мүмкүнчүлүгүн калыбына келтирүү керек.' },
]

// Operator replies are separate from the visitor's offline deck and cannot
// be used to label a donated gesture.
const replies: Card[] = [
  { id: 'ps_show_passport', sector: 'public_service', ru: 'Покажите паспорт.', ky: 'Паспортуңузду көрсөтүңүз.' },
  { id: 'ps_take_ticket', sector: 'public_service', ru: 'Возьмите талон.', ky: 'Талон алыңыз.' },
  { id: 'ps_wait', sector: 'public_service', ru: 'Подождите, пожалуйста.', ky: 'Күтө туруңуз, сураныч.' },
  { id: 'hc_have_appointment', sector: 'healthcare', ru: 'У вас есть запись?', ky: 'Алдын ала жазылдыңыз беле?' },
  { id: 'hc_show_referral', sector: 'healthcare', ru: 'Покажите направление.', ky: 'Жолдомоңузду көрсөтүңүз.' },
  { id: 'hc_sit_down', sector: 'healthcare', ru: 'Присядьте, пожалуйста.', ky: 'Отура туруңуз, сураныч.' },
  { id: 'bk_show_passport', sector: 'banking', ru: 'Покажите паспорт.', ky: 'Паспортуңузду көрсөтүңүз.' },
  { id: 'bk_amount', sector: 'banking', ru: 'Уточните сумму.', ky: 'Сумманы тактаңыз.' },
  { id: 'bk_check_details', sector: 'banking', ru: 'Проверьте данные.', ky: 'Маалыматтарды текшериңиз.' },
]

export function findReply(id: string, sector: Sector) {
  return replies.find(card => card.id === id && card.sector === sector)
}

export function findPhraseCard(id: string, sector: Sector) {
  return cards.find(card => card.id === id && card.sector === sector)
}

export function phraseDeck(locale: Locale, sector?: Sector) {
  const deck = {
    version: 1, locale,
    cards: cards.filter(card => !sector || card.sector === sector)
      .map(card => ({ id: card.id, sector: card.sector, text: card[locale] })),
  }
  return { deck, etag: '"' + digest(JSON.stringify(deck)) + '"' }
}
