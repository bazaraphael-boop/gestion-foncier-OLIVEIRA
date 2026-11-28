import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import PortalSplash from './components/PortalSplash.jsx'
import VerifyRelevePage from './components/VerifyRelevePage.jsx'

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
      ) : isVerifyPage ? (
        <VerifyRelevePage token={params.get('verifier')} />
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
)

// Register PWA Service Worker with auto-update
if ('serviceWorker' in navigator) {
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
