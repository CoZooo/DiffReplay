import { en } from "./en";
import { zh } from "./zh";

export type Lang = "zh" | "en";
type Catalog = { [Group in keyof typeof en]: { [Key in keyof (typeof en)[Group]]: string } };
type Base<K> = K extends `${infer Stem}_${"one" | "other"}` ? Stem : K;
type MessageKey = {
  [Group in keyof Catalog]: `${Group}.${Base<keyof Catalog[Group] & string>}`;
}[keyof Catalog];
const catalogs: Record<Lang, Catalog> = { en, zh };

// The SDK translates registered labels. The same catalogs also serve
// server errors and panels displaying a language other than the host's.
function translator(lang: Lang) {
  const catalog = catalogs[lang];
  const plural = new Intl.PluralRules(lang);
  const dateFormat = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  function t(key: MessageKey, values: Record<string, string | number> = {}) {
    const [section, name] = key.split(".");
    const group: Record<string, string> = catalog[section as keyof Catalog];
    const text = group[name] ?? group[name + "_" + plural.select(Number(values.count))];
    return text.replace(/{{(\w+)}}/g, (_, field: string) => String(values[field]));
  }
  return Object.assign(t, {
    local(s: string) {
      if (Object.hasOwn(catalog.status, s)) return t(`status.${s as keyof Catalog["status"]}`);
      if (Object.hasOwn(catalog.provider, s)) return t(`provider.${s as keyof Catalog["provider"]}`);
      return s;
    },
    date: (time: number) => dateFormat.format(time),
    join: (paths: string[]) => paths.join(t("common.listSeparator")),
  });
}
export const copy = { zh: translator("zh"), en: translator("en") };
export type Translator = typeof copy.en;
