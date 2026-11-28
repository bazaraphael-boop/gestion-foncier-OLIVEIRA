import React from 'react';

// Welcome screen of the client portal, shown while the prices and the map load.
// The picture is landscape: on a phone it is shown whole (its text stays readable), on a wide screen it fills.
export default function PortalSplash({ leaving = false }) {
  return (
    <div
      role="status"
      aria-label="Bienvenue au portail client de la concession. Chargement…"
      className={`fixed inset-0 z-[3000] bg-white flex flex-col items-center justify-center transition-opacity duration-500 ${leaving ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      {/* Same picture, blurred, fills the screen around it on a phone */}
      <img src="./portal-welcome-m.webp" alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-60 sm:hidden" />
      <img
        src="./portal-welcome.webp"
        srcSet="./portal-welcome-m.webp 900w, ./portal-welcome.webp 1600w"
        sizes="(max-width: 640px) 300px, 100vw"
        alt=""
        fetchpriority="high"
        className="relative w-full max-h-full object-contain shadow-2xl sm:shadow-none sm:object-cover sm:h-full"
      />
      <div className="absolute bottom-[max(2rem,env(safe-area-inset-bottom))] inset-x-0 flex justify-center">
        <div className="h-1.5 w-40 rounded-full bg-slate-200 overflow-hidden">
          <div className="h-full w-1/3 rounded-full bg-[#0b7a43] animate-[portal-load_1.1s_ease-in-out_infinite]" />
        </div>
      </div>
      <style>{'@keyframes portal-load{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}'}</style>
    </div>
  );
}
