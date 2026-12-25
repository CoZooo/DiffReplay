// Embedded once per host bundle; the language choice is scoped to each request.
const catalog = "__RUNTIME_CATALOG__";
export function locale(value) {
  const env = process.env;
  return /^zh/i.test(
    value ||
      env.DIFFREPLAY_LANG ||
      env.LC_ALL ||
      env.LC_MESSAGES ||
      env.LANG ||
      "en",
  )
    ? "zh"
    : "en";
}
export function tr(key, params = {}, lang) {
  const template = catalog[locale(lang)][key] ?? catalog.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, k) =>
    String(params[k] ?? "{" + k + "}"),
  );
}
