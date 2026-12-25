// The access token is never included in an HTTP URL or persisted across tabs.
(() => {
  const secret = location.hash.slice(1) || sessionStorage.getItem("diffreplay-access");
  if (location.hash) {
    sessionStorage.setItem("diffreplay-access", secret);
    history.replaceState(null, "", "/");
  }
  const panel = crypto.randomUUID();
  const handlers = new Map();
  const on = (name, fn) => {
    if (!handlers.has(name)) handlers.set(name, new Set());
    handlers.get(name).add(fn);
    return () => handlers.get(name).delete(fn);
  };
  const publish = (name, detail) => handlers.get(name)?.forEach((f) => f(detail));
  const channel = new BroadcastChannel("diffreplay");
  channel.onmessage = ({ data }) => {
    if (data.name === "recording.changed") publish(data.name, data.detail);
  };
  const request = async (method, data) => {
    const res = await fetch("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify({ method, data, panel }),
      credentials: "omit",
      redirect: "error",
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error);
    if (method === "capture.recording" && typeof data.turnOnly === "boolean") {
      publish("recording.changed", json);
      channel.postMessage({ name: "recording.changed", detail: json });
    }
    return json;
  };
  window.diffreplayWeb = true;
  window.orca = { on, locale: document.documentElement.lang, plugin: { on, request } };
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const theme = () => document.documentElement.classList.toggle("dark", dark.matches);
  dark.addEventListener("change", theme);
  theme();
})();
