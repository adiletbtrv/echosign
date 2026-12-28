const offlineCopy = {
  ru: ["нет связи", "Нет связи с сервером", "Проверьте подключение к интернету.", "Повторить попытку"],
  ky: ["байланыш жок", "Сервер менен байланыш жок", "Интернет байланышын текшериңиз.", "Кайра аракет кылуу"],
  en: ["offline", "No connection to the server", "Check your internet connection.", "Try again"],
};

// No application data, QR codes or authenticated responses are cached.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.mode !== "navigate" ||
      url.origin !== self.location.origin || url.pathname !== "/") return;
  const tags = [url.searchParams.get("lang"), ...self.navigator.languages];
  const language = tags.map((tag) => tag?.toLowerCase().split("-")[0])
    .find((tag) => Object.hasOwn(offlineCopy, tag)) ?? "ru";
  const [title, heading, description, retry] = offlineCopy[language];
  event.respondWith(fetch(request).catch(() => new Response(
    `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>EchoSign - ${title}</title><style>` +
    'body{margin:0;display:grid;place-items:center;min-height:100svh;background:#fafaf7;color:#101932;font:1.1rem/1.5 system-ui,sans-serif}' +
    'main{max-width:26rem;padding:1.5rem;overflow-wrap:anywhere}strong{color:#123cba}h1{line-height:1.1;letter-spacing:-.035em}' +
    'a{display:inline-block;margin-top:1rem;padding:.85rem 1.4rem;border-radius:2rem;background:#123cba;color:white;text-decoration:none;font-weight:600}' +
    'a:focus-visible{outline:3px solid;outline-offset:4px;outline-color:#101932}</style>' +
    `<main><strong>EchoSign</strong><h1>${heading}</h1><p>${description}</p>` +
    `<a href="/?lang=${language}">${retry}</a></main></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  )));
});
