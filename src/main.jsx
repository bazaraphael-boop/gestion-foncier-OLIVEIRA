import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import PortalSplash from './components/PortalSplash.jsx'
// Each page loads only its own code: the client portal no longer downloads the whole admin app
const App = lazy(() => import('./App.jsx'))
const VerifyRelevePage = lazy(() => import('./components/VerifyRelevePage.jsx'))

// Clickjacking protection: the app refuses to run inside another site's frame
if (window.top !== window.self) {
  window.top.location.replace(window.self.location.href);
}

// Actively purge obsolete caches from previous builds on every visit
if (typeof window !== 'undefined' && 'caches' in window) {
  caches.keys().then((keys) => {
    keys.forEach((key) => {
      if (key !== 'cadastre-oliveira-pwa-v6' && key !== 'cadastre-tiles-v1') {
        caches.delete(key);
      }
    });
  }).catch(() => {});
}

// iOS ignores user-scalable=no: a pinch outside the map would zoom the whole page and
// break the layout. Pinches stay for the map, which zooms itself (Leaflet).
['gesturestart', 'gesturechange'].forEach((type) => {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
});

// QR code of a relevé: public verification page, without sign-in
const params = new URLSearchParams(window.location.search);
const isVerifyPage = params.has('verifier');
// Bornes tool (…/?bornes): its own installable app (home-screen icon « Bornes », opens on the parcel search)
if (params.has('bornes')) {
  // Own name and icon, read by Android (manifest) and by the iPhone (apple-touch-icon, app title)
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', './manifest-bornes.webmanifest');
  document.querySelectorAll('link[rel="apple-touch-icon"]').forEach((l) => l.setAttribute('href', './bornes-apple-touch-icon.png'));
  document.querySelectorAll('link[rel="icon"]').forEach((l) => l.setAttribute('href', './bornes-192x192.png'));
  document.querySelector('meta[name="application-name"]')?.setAttribute('content', 'Bornes');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#055f3a');
  const title = document.querySelector('meta[name="apple-mobile-web-app-title"]') || document.createElement('meta');
  title.name = 'apple-mobile-web-app-title';
  title.content = 'Bornes';
  document.head.appendChild(title);
  document.title = 'Bornes | Concession d’Oliveira';
}
// Android: the install offer is kept so the tool can show its own « Installer » button
window.addEventListener('beforeinstallprompt', (e) => {
  window.__installPrompt = e;
});

// Client portal: public, without an account (…/?portail)
const isPortalPage = params.has('portail');
const PortalPage = lazy(() => import('./components/PortalPage.jsx'));

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      {isPortalPage ? (
        <Suspense fallback={<PortalSplash />}>
          <PortalPage />
        </Suspense>
      ) : (
        <Suspense
          fallback={
            <div role="status" className="h-dvh w-full bg-[#0B1120] flex items-center justify-center text-[#34D399] text-[12px] font-semibold">
              Chargement…
            </div>
          }
        >
          {isVerifyPage ? <VerifyRelevePage token={params.get('verifier')} /> : <App />}
        </Suspense>
      )}
    </ErrorBoundary>
  </StrictMode>,
)

// Register PWA Service Worker with auto-update
// Not on the client portal: it would download the whole admin app in the background for offline use
if ('serviceWorker' in navigator && !isPortalPage) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        // Check for updates immediately
        reg.update();
        console.log('PWA Service Worker actif avec succès:', reg.scope);
      })
      .catch((err) => {
        console.warn('Erreur enregistrement PWA Service Worker:', err);
      });
  });
}
