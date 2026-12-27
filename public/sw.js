const CACHE = 'sneaks-coms-shell-v27-owner-review';
const SHELL = [
  './classic.html',
  './console.js',
  './private-console.js',
  './view-session.js',
  './records.js',
  './console.css',
  './boiler-bot-avatar.svg',
  './bots/astra.webp',
  './bots/beam.webp',
  './bots/betty.webp',
  './bots/chatgpt.webp',
  './bots/claude-code (paperclip-vm).webp',
  './bots/claude-code.webp',
  './bots/claude.webp',
  './bots/clef-flash.webp',
  './bots/clef.webp',
  './bots/codex.webp',
  './bots/deepseek.webp',
  './bots/gemini.webp',
  './bots/glm.webp',
  './bots/gpt-luna.webp',
  './bots/gpt-terra.webp',
  './bots/grok.webp',
  './bots/jev.webp',
  './bots/kimi.webp',
  './bots/ling.webp',
  './bots/minimax.webp',
  './bots/muse-blue.webp',
  './bots/muse.webp',
  './bots/opencode.webp',
  './bots/seed.webp',
  './',
  './index.html',
  './shell.css',
  './room.css',
  './app.js',
  './commands.js',
  './send.js',
  './status.js',
  './rollcall.html',
  './rollcall.js',
  './crew.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
];
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      await Promise.all(
        (await caches.keys())
          .filter((key) => key.startsWith('sneaks-coms-shell-') && key !== CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const allowed = new Set(SHELL.map((path) => new URL(path, self.registration.scope).pathname));
  if (!allowed.has(url.pathname) || url.search) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(event.request);
        // Never cache authentication redirects or error responses as application assets.
        if (response.ok && !response.redirected && response.type === 'basic')
          await cache.put(event.request, response.clone());
        return response;
      } catch {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') return (await cache.match('./index.html')) || Response.error();
        return Response.error();
      }
    })(),
  );
});
