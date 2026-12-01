/**
 * Service Worker Aletheia Gateway (shell offline).
 *
 * Estrategia:
 * - Navegaciones: SIEMPRE red primero (si no, un usuario que ya visitó la app
 *   seguiría viendo el HTML viejo del shell cacheado). Sin red, fallback al shell.
 * - `/data/*.json`: cache-first. Los JSON son inmutables por build porque
 *   `cacheBust()` añade `?v=<BUILD_ID>`; cada versión se guarda en su propia caché.
 * - Iconos/manifest: cache-first.
 *
 * La versión de las cachés sale del propio `?v=` con el que se registra el
 * worker (`cacheBust('/sw.js')`), así que cada despliegue instala un worker
 * nuevo, purga solo las cachés de builds anteriores del Gateway y no puede
 * quedar HTML viejo servido desde disco. El prefijo propio evita tocar las
 * cachés de los otros sitios de Aletheia en el mismo origen.
 */

const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev';
const CACHE_PREFIX = 'aletheia-gateway';
const SHELL_CACHE = `${CACHE_PREFIX}-shell-${VERSION}`;
const DATA_CACHE = `${CACHE_PREFIX}-data-${VERSION}`;
const KEEP = [SHELL_CACHE, DATA_CACHE];

// El worker vive en /<repo>/sw.js. El scope da la base real, así que las rutas
// funcionan tanto en GitHub Pages (/aletheia-gateway/) como en un dominio raíz.
const BASE = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const ROOT = `${BASE}/`;
const PRECACHE = [ROOT, `${BASE}/projection`, `${BASE}/manifest.webmanifest`, `${BASE}/favicon.svg`, `${BASE}/icon.svg`];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // addAll es todo-o-nada: si un recurso falla, no se instala el worker.
      .then((cache) => Promise.all(PRECACHE.map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                !KEEP.includes(k) &&
                (k.startsWith(`${CACHE_PREFIX}-`) ||
                  k.startsWith('aletheia-shell-') ||
                  k.startsWith('aletheia-data-')),
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

function cacheFirst(request, cacheName) {
  return caches.open(cacheName).then((cache) =>
    cache.match(request).then(
      (hit) =>
        hit ||
        fetch(request).then((res) => {
          if (res && res.ok) cache.put(request, res.clone());
          return res;
        }),
    ),
  );
}

function networkFirstShell(request) {
  return fetch(request)
    .then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
      }
      return res;
    })
    .catch(async () => {
      // Fallback: primero lo que se pidió (`/projection` es una página propia y
      // no puede servirse el shell), y sólo después el shell de la app.
      const cachesFor = await caches.open(SHELL_CACHE);
      const exacto = await cachesFor.match(request);
      if (exacto) return exacto;
      const shell = await caches.match(ROOT);
      return shell || Response.error();
    });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Navegaciones primero: una recarga tiene que traer el HTML del deploy actual.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstShell(request));
    return;
  }

  // Datos JSON: cache-first (cada `?v=` distinto se cachea aparte).
  if (url.pathname.startsWith(`${BASE}/data/`)) {
    event.respondWith(cacheFirst(request, DATA_CACHE));
    return;
  }

  // Estáticos del shell: cache-first.
  if (PRECACHE.includes(url.pathname)) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
    return;
  }
});
