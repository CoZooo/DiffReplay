import { createContext, useContext } from "react";
import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { en } from "../shared/locales/en";
import { zh } from "../shared/locales/zh";
import { copy, type Lang } from "../shared/locales/translate";
export { copy, type Lang } from "../shared/locales/translate";

export const Language = createContext<Lang>("en");
export const StepMode = createContext(false);
export const messages = defineTranslations({ resources: { en, zh, "zh-CN": zh } });
export function useHostLanguage(): Lang {
  const { locale } = useTranslation(messages);
  return /^zh(?:-|$)/i.test(locale) ? "zh" : "en";
}
export function useCopy() {
  return copy[useContext(Language)];
}
