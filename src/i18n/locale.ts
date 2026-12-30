export const languages = [
  ["en", "English"],
  ["ru", "Русский"],
  ["uk", "Українська"],
  ["be", "Беларуская"],
  ["fr", "Français"],
  ["es", "Español"],
  ["hi", "हिन्दी"],
  ["zh-CN", "简体中文"],
  ["ja", "日本語"],
  ["ar", "العربية"],
] as const;

export type Language = typeof languages[number][0];
export type Preference = "system" | Language;

function isLanguage(raw: unknown): raw is Language {
  return languages.some(([code]) => code === raw);
}

export function preference(raw: unknown): Preference {
  return raw === "system" || isLanguage(raw) ? raw : "en";
}

export function direction(language: Language): "ltr" | "rtl" {
  return language === "ar" ? "rtl" : "ltr";
}

export function resolve(value: Preference, locale: string) {
  if (value !== "system") return value;
  try {
    const tag = new Intl.Locale(locale.replace(/_/g, "-"));
    if (tag.language === "zh") return tag.maximize().script === "Hans" ? "zh-CN" : "en";
    return isLanguage(tag.language) ? tag.language : "en";
  } catch {
    return "en";
  }
}

// Display writing systems without changing stored preferences or formatting locales.
export function languageNameTag(code: Language): string {
  if (code === "zh-CN") return "zh-Hans";
  return code;
}
