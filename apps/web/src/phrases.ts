import type { Locale, Sector } from "./contracts";

export const sectors: Record<Sector, string> = {
  public_service: "ЦОН",
  healthcare: "Больница",
  banking: "Банк",
};

type Reply = Record<Locale, string> & { id: string };
export const phrases: Record<Sector, readonly Reply[]> = {
  public_service: [
    { id: "ps_show_passport", ru: "Покажите паспорт.", ky: "Паспортуңузду көрсөтүңүз." },
    { id: "ps_take_ticket", ru: "Возьмите талон.", ky: "Талон алыңыз." },
    { id: "ps_wait", ru: "Подождите, пожалуйста.", ky: "Күтө туруңуз, сураныч." },
  ],
  healthcare: [
    { id: "hc_have_appointment", ru: "У вас есть запись?", ky: "Алдын ала жазылдыңыз беле?" },
    { id: "hc_show_referral", ru: "Покажите направление.", ky: "Жолдомоңузду көрсөтүңүз." },
    { id: "hc_sit_down", ru: "Присядьте, пожалуйста.", ky: "Отура туруңуз, сураныч." },
  ],
  banking: [
    { id: "bk_show_passport", ru: "Покажите паспорт.", ky: "Паспортуңузду көрсөтүңүз." },
    { id: "bk_amount", ru: "Уточните сумму.", ky: "Сумманы тактаңыз." },
    { id: "bk_check_details", ru: "Проверьте данные.", ky: "Маалыматтарды текшериңиз." },
  ],
};
