export type Lang = { id: string; label: string; ocr?: string };

export const LANGUAGES: Lang[] = [
  { id: "auto", label: "Определить автоматически", ocr: "rus+eng" },
  { id: "ru", label: "Русский", ocr: "rus" },
  { id: "en", label: "Английский", ocr: "eng" },
  { id: "de", label: "Немецкий", ocr: "deu" },
  { id: "fr", label: "Французский", ocr: "fra" },
  { id: "es", label: "Испанский", ocr: "spa" },
  { id: "it", label: "Итальянский", ocr: "ita" },
  { id: "pt", label: "Португальский", ocr: "por" },
  { id: "uk", label: "Украинский", ocr: "ukr" },
  { id: "pl", label: "Польский", ocr: "pol" },
  { id: "cs", label: "Чешский" },
  { id: "bg", label: "Болгарский", ocr: "bul" },
  { id: "sr", label: "Сербский", ocr: "srp" },
  { id: "nl", label: "Нидерландский", ocr: "nld" },
  { id: "sv", label: "Шведский", ocr: "swe" },
  { id: "fi", label: "Финский", ocr: "fin" },
  { id: "hu", label: "Венгерский", ocr: "hun" },
  { id: "ro", label: "Румынский", ocr: "ron" },
  { id: "el", label: "Греческий", ocr: "ell" },
  { id: "tr", label: "Турецкий", ocr: "tur" },
  { id: "ar", label: "Арабский", ocr: "ara" },
  { id: "he", label: "Иврит", ocr: "heb" },
  { id: "fa", label: "Персидский", ocr: "fas" },
  { id: "hi", label: "Хинди", ocr: "hin" },
  { id: "zh", label: "Китайский", ocr: "chi_sim" },
  { id: "ja", label: "Японский", ocr: "jpn" },
  { id: "ko", label: "Корейский", ocr: "kor" },
  { id: "kk", label: "Казахский", ocr: "kaz" },
  { id: "be", label: "Белорусский", ocr: "bel" },
  { id: "uz", label: "Узбекский", ocr: "uzb" },
  { id: "hy", label: "Армянский", ocr: "hye" },
  { id: "ka", label: "Грузинский", ocr: "kat" },
  { id: "az", label: "Азербайджанский", ocr: "aze" },
  { id: "vi", label: "Вьетнамский", ocr: "vie" },
  { id: "id", label: "Индонезийский", ocr: "ind" },
  { id: "lt", label: "Литовский", ocr: "lit" },
  { id: "lv", label: "Латышский", ocr: "lav" },
  { id: "et", label: "Эстонский", ocr: "est" },
];

export const OCR_CHOICES: { id: string; label: string }[] = [
  { id: "auto", label: "Как у исходного текста" },
  { id: "rus+eng", label: "Русский и английский" },
  { id: "rus", label: "Русский" },
  { id: "eng", label: "Английский" },
  { id: "deu", label: "Немецкий" },
  { id: "fra", label: "Французский" },
  { id: "spa", label: "Испанский" },
  { id: "ukr", label: "Украинский" },
  { id: "pol", label: "Польский" },
  { id: "chi_sim", label: "Китайский" },
  { id: "jpn", label: "Японский" },
  { id: "kor", label: "Корейский" },
  { id: "ara", label: "Арабский" },
  { id: "kaz", label: "Казахский" },
];

export function languageLabel(id: string): string {
  return LANGUAGES.find((lang) => lang.id === id)?.label ?? id;
}

export function resolveOcr(sourceId: string, ocrChoice: string): string {
  if (ocrChoice !== "auto") return ocrChoice;
  return LANGUAGES.find((lang) => lang.id === sourceId)?.ocr ?? "rus+eng";
}

export function isRtl(targetId: string): boolean {
  return targetId === "ar" || targetId === "he" || targetId === "fa";
}
