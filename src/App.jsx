import React, { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from 'react';
import Navbar from './components/Navbar';
import ClientNavbar from './components/ClientNavbar';
import Dashboard from './components/Dashboard';
import MapView from './components/MapView';
import ParcelList from './components/ParcelList';
import AdminLocationHUD from './components/AdminLocationHUD';
import PwaInstallPrompt from './components/PwaInstallPrompt';
import { getOceanZoneInfo } from './utils/coastalZones';
import * as turf from '@turf/turf';

import PortalSelectionModal from './components/PortalSelectionModal';
import AdminLoginModal from './components/AdminLoginModal';

// Lazy load secondary modals to drastically accelerate initial loading
const ParcelModal = lazy(() => import('./components/ParcelModal'));
const ParcelFormModal = lazy(() => import('./components/ParcelFormModal'));
const KmlImporter = lazy(() => import('./components/KmlImporter'));
const KmlParcelImporterModal = lazy(() => import('./components/KmlParcelImporterModal'));
const CadastreBatchModal = lazy(() => import('./components/CadastreBatchModal'));
const ZoneManagerModal = lazy(() => import('./components/ZoneManagerModal'));
const PortalAdminModal = lazy(() => import('./components/PortalAdminModal'));
const BorneFinder = lazy(() => import('./components/BorneFinder'));
const GeoJsonImporterModal = lazy(() => import('./components/GeoJsonImporterModal'));
const SupabaseModal = lazy(() => import('./components/SupabaseModal'));
const AdminSecurityModal = lazy(() => import('./components/AdminSecurityModal'));
const AuditLogModal = lazy(() => import('./components/AuditLogModal'));

import { DEFAULT_KML_DATA } from './data/defaultConcession';
import { parseKMLToGeoJSON, extractMainConcessionPolygon } from './utils/kmlParser';
import { calculateArea, exportParcelsToGeoJSON, getNextRmbLotNumber } from './utils/geoUtils';
import { Layers3, Globe, MapPin, Pencil, Navigation, Crosshair } from 'lucide-react';

import {
  fetchParcelsFromSupabase,
  saveParcelToSupabase,
  deleteParcelFromSupabase,
  flushOutbox,
  getPendingCount,
  bulkSaveParcelsToSupabase,
  bulkDeleteParcelsFromSupabase,
  deleteAllParcelsInSupabase,
  saveConcessionToSupabase,
  fetchConcessionFromSupabase,
  subscribeToRealtimeParcels,
  getLastCloudError
} from './services/supabaseClient';

import { getCurrentSession, onSessionChange, logout, getMfaFactor } from './services/authService';
import { logActivity, clearLocalAuditLogs } from './services/auditService';
import { useShareSurveyorPosition, useLiveSurveyors } from './hooks/useSurveyorTracking';
import { useZones } from './hooks/useZones';
import { fetchPortalOccupied, removeRegistryParcelsFromPortal } from './services/portalService';
import { sanitizeParcels } from './utils/parcelSafety';
import { useOnlineStatus } from './utils/offlineTiles';
import { getSurveyorName, saveSurveyorName } from './utils/surveyorDevice';
import SurveyorNameModal from './components/SurveyorNameModal';
import OnboardingTour from './components/OnboardingTour';
import { shouldShowOnboarding } from './utils/onboarding';

const STORAGE_KEY_PARCELS = 'geocadastre_parcels_v3';
const STORAGE_KEY_ISETECH = 'geocadastre_isetech_parcels_v3';
const STORAGE_KEY_CONCESSION = 'geocadastre_concession_v3';

function getInitialConcession() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_CONCESSION);
    if (saved) {
      const parsed = JSON.parse(saved);
      const ring = parsed?.geometry?.coordinates?.[0] || parsed?.coordinates?.[0];
      if (Array.isArray(ring) && ring.length >= 20) {
        return parsed;
      }
    }
  } catch (e) {}
  const geojson = parseKMLToGeoJSON(DEFAULT_KML_DATA);
  return extractMainConcessionPolygon(geojson);
}

function getInitialParcels() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_PARCELS);
    if (saved !== null) {
      const loaded = JSON.parse(saved);
      if (Array.isArray(loaded)) return sanitizeParcels(loaded);
    }
  } catch (e) {}
  return [];
}

function getInitialIsetechParcels() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_ISETECH);
    if (saved !== null) {
      const loaded = JSON.parse(saved);
      if (Array.isArray(loaded)) return sanitizeParcels(loaded);
    }
  } catch (e) {}
  return [];
}

export default function App() {
  // Authentication & Role Session State ('admin' | 'arpenteur' | 'client' | null)
  const [session, setSession] = useState(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [authView, setAuthView] = useState(() => {
    try {
      const search = window.location.search || '';
      const hash = window.location.hash || '';
      const pathname = window.location.pathname || '';
      if (search.includes('admin') || hash.includes('admin') || pathname.endsWith('/admin')) {
        return 'admin_login';
      }
    } catch (e) {}
    return 'portal';
  });

  // Navigation View Mode: 'isetech' | 'global' (Defaults to the true cadastre ISETECH from Image 2)
  const [activeView, setActiveView] = useState('isetech');

  // Zones of the concession (Zone ISETECH…): visible to all, added and deleted by the admin only
  const { zones, addZone, removeZone } = useZones({ signedIn: !!session?.user?.id, isAdmin: session?.role === 'admin' });
  const activeZone = zones.find((z) => z.id === activeView) || null;
  // A zone that no longer exists (deleted on another device) brings the view back to the whole concession
  if (activeView !== 'global' && !activeZone) setActiveView('global');

  // Sidebar Collapsed state for 100% Full Width Map (collapsed by default on mobile)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.innerWidth < 768;
    } catch (e) {
      return false;
    }
  });

  // Synchronous INSTANT initialization
  const [concessionPolygon, setConcessionPolygon] = useState(getInitialConcession);

  // Main Parcels array state & Sub-parcels array state
  const [globalParcels, setGlobalParcels] = useState(getInitialParcels);
  const [isetechParcels, setIsetechParcels] = useState(getInitialIsetechParcels);

  // Single selected parcel for detail view
  const [selectedParcel, setSelectedParcel] = useState(null);

  // Multi-selection array state for batch actions
  const [selectedParcelIds, setSelectedParcelIds] = useState([]);

  // Initial points for form when created via map drawing tool
  const [initialFormPoints, setInitialFormPoints] = useState(null);

  // Modals visibility state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isKmlImporterOpen, setIsKmlImporterOpen] = useState(false);
  const [isKmlParcelImporterOpen, setIsKmlParcelImporterOpen] = useState(false);
  const [isCadastreBatchOpen, setIsCadastreBatchOpen] = useState(false);
  const [isZoneManagerOpen, setIsZoneManagerOpen] = useState(false);
  const [isPortalAdminOpen, setIsPortalAdminOpen] = useState(false);
  // Field guidance to the bornes: opened from Outils, from a parcel, or by the link …/?bornes=RMB/385
  const [borneFinder, setBorneFinder] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.has('bornes') ? { query: params.get('bornes') || '', parcel: null } : null;
  });
  const [portalOccupied, setPortalOccupied] = useState([]); // occupied areas drawn for the client portal, shown on the admin map
  const [portalAdminTab, setPortalAdminTab] = useState('link');
  const [drawingForOccupied, setDrawingForOccupied] = useState(false); // trace started from "Portail client → Zones occupées"
  const [occupiedDraftPoints, setOccupiedDraftPoints] = useState(null); // [[lat, lng]] of that trace
  const [portalEditZoneId, setPortalEditZoneId] = useState(null); // portal zone whose outline is being retraced
  const [zoneDraftPoints, setZoneDraftPoints] = useState(null); // [[lat, lng]] traced on the map for a new zone
  const [isGeoJsonImporterOpen, setIsGeoJsonImporterOpen] = useState(false);
  const [isSupabaseModalOpen, setIsSupabaseModalOpen] = useState(false);
  const [isAdminSecurityOpen, setIsAdminSecurityOpen] = useState(false);
  const [isAuditLogOpen, setIsAuditLogOpen] = useState(false);

  // Admin Real-Time GPS Geolocation States
  const [userLocation, setUserLocation] = useState(null);
  const [isLocating, setIsLocating] = useState(false);
  const [surveyorName, setSurveyorName] = useState(getSurveyorName);
  const [nameModal, setNameModal] = useState(null); // null | 'start' (then starts the GPS) | 'edit'
  const [locationAccuracy, setLocationAccuracy] = useState(null);
  const [isSimulated, setIsSimulated] = useState(false);
  const [flyToTrigger, setFlyToTrigger] = useState(0);
  const [drawTrigger, setDrawTrigger] = useState(0);
  const [drawingForZone, setDrawingForZone] = useState(false); // trace started from "Zones de la concession"
  const [editConcessionTrigger, setEditConcessionTrigger] = useState(0);
  const watchIdRef = useRef(null);
  const isFirstFixRef = useRef(true);

  // Stop GPS watch and reset location states
  const stopLocation = () => {
    if (watchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setIsLocating(false);
    setUserLocation(null);
    setLocationAccuracy(null);
    setIsSimulated(false);
    isFirstFixRef.current = true;
  };

  // Cleanup GPS watcher on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  // Toggle GPS geolocation watcher
  const handleToggleLocation = () => {
    if (isLocating) {
      stopLocation();
      return;
    }

    // Shared account: each phone says who is using it before sharing its position
    if (session?.role === 'arpenteur' && !getSurveyorName()) {
      setNameModal('start');
      return;
    }

    if (!('geolocation' in navigator)) {
      alert("La géolocalisation n'est pas supportée par votre appareil ou navigateur.");
      return;
    }

    setIsLocating(true);
    setIsSimulated(false);
    isFirstFixRef.current = true;

    const successCallback = (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;

      // Filter stationary jitter (under 1.5 meters) to avoid map and beacon jumping
      setUserLocation((prevLoc) => {
        if (!prevLoc) return [latitude, longitude];
        const dLat = (latitude - prevLoc[0]) * 111320;
        const dLng = (longitude - prevLoc[1]) * 111320 * Math.cos((latitude * Math.PI) / 180);
        const distMeters = Math.sqrt(dLat * dLat + dLng * dLng);
        if (distMeters < 1.5) {
          return prevLoc;
        }
        return [latitude, longitude];
      });

      setLocationAccuracy(accuracy || null);

      // Trigger map flyTo ONLY on the very first GPS fix
      if (isFirstFixRef.current) {
        isFirstFixRef.current = false;
        setFlyToTrigger((prev) => prev + 1);
      }
    };

    const errorCallback = (err) => {
      console.warn('Erreur géolocalisation GPS:', err);
      if (err.code === 1) {
        alert("Accès à la géolocalisation refusé. Veuillez autoriser la localisation dans les paramètres de votre navigateur.");
        stopLocation();
      } else if (isFirstFixRef.current) {
        // No position yet: fallback retry with getCurrentPosition. Once located, a passing loss of
        // signal (trees, buildings) must not stop the tracking: the watch simply continues.
        
        navigator.geolocation.getCurrentPosition(
          successCallback,
          (fallbackErr) => {
            if (!isFirstFixRef.current) return;
            alert("Impossible de déterminer votre position GPS: " + fallbackErr.message);
            stopLocation();
          },
          { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
        );
      }
    };

    try {
      watchIdRef.current = navigator.geolocation.watchPosition(
        successCallback,
        errorCallback,
        { enableHighAccuracy: true, timeout: 30000, maximumAge: 5000 }
      );
    } catch (e) {
      console.error("WatchPosition error:", e);
      navigator.geolocation.getCurrentPosition(successCallback, errorCallback);
    }
  };

  // Simulation coordinates for testing Zones UP, A, B, C, D even on desktop
  const SIMULATION_POINTS = {
    UP: [-5.8794, 12.2848], // Zone UP (Utilité Publique): ~50 m de l'océan
    A: [-5.8788, 12.2855],  // Zone A: ~150 m de l'océan
    B: [-5.8790, 12.2870],  // Zone B: ~270 m de l'océan
    C: [-5.8780, 12.2890],  // Zone C: ~514 m de l'océan
    D: [-5.9050, 12.3350]   // Zone D: ~1 775 m de l'océan (dans Zone ISETECH)
  };

  const handleSimulateLocation = (zoneCode) => {
    if (watchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    const target = SIMULATION_POINTS[zoneCode] || SIMULATION_POINTS.B;
    setUserLocation(target);
    setLocationAccuracy(8);
    setIsSimulated(true);
    setIsLocating(true);
    setFlyToTrigger((prev) => prev + 1);
  };

  const handleRecenterLocation = () => {
    if (userLocation) {
      setFlyToTrigger((prev) => prev + 1);
    }
  };

  // Real-time spatial analysis for active GPS position
  const locationAnalysis = useMemo(() => {
    if (!userLocation) {
      return {
        zoneInfo: null,
        isInConcession: false,
        insideZoneName: null,
        locatedParcel: null
      };
    }

    const [lat, lng] = userLocation;
    const pt = turf.point([lng, lat]);

    // 1. Coastal Zone and exact distance from ocean
    const zoneInfo = getOceanZoneInfo(userLocation);

    // 2. Check if inside Concession Manuel Joaquim d'Oliveira (5 310,21 ha)
    let inConcession = false;
    if (concessionPolygon && concessionPolygon.geometry) {
      try {
        inConcession = turf.booleanPointInPolygon(pt, concessionPolygon);
      } catch (e) {}
    }

    // 3. Zone of the concession containing the position (Zone ISETECH…)
    const insideZone = zones.find((zone) => {
      try {
        return turf.booleanPointInPolygon(pt, zone);
      } catch (e) {
        return false;
      }
    });

    // 4. Check if inside a specific parcel
    let foundParcel = null;
    const allParcelsToCheck = [...(globalParcels || []), ...(isetechParcels || [])];
    for (const p of allParcelsToCheck) {
      if (p && p.geometry) {
        try {
          if (turf.booleanPointInPolygon(pt, p)) {
            foundParcel = p;
            break;
          }
        } catch (e) {}
      }
    }

    return {
      zoneInfo,
      isInConcession: inConcession,
      insideZoneName: insideZone?.properties?.name || null,
      locatedParcel: foundParcel
    };
  }, [userLocation, concessionPolygon, zones, globalParcels, isetechParcels]);

  // Role session flags
  const isClientRole = session?.role === 'client';
  const isArpenteur = session?.role === 'arpenteur';
  const isAdmin = session?.role === 'admin';

  // Right after sign-in, the phone asks once for its position (needed by the GPS, the bornes guidance and
  // the live tracking), so the field tools work at once. Never asked again when already granted or refused.
  useEffect(() => {
    if (!session?.role || session.role === 'client' || !navigator.geolocation) return undefined;
    let cancelled = false;
    const ask = () => {
      if (cancelled) return;
      navigator.geolocation.getCurrentPosition(() => {}, () => {}, { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
    };
    try {
      if (sessionStorage.getItem('geocadastre_location_asked')) return undefined;
      sessionStorage.setItem('geocadastre_location_asked', '1');
    } catch {
      // Storage unavailable: asked once per page load
    }
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((st) => st.state === 'prompt' && ask())
        .catch(ask);
    } else {
      ask();
    }
    return () => {
      cancelled = true;
    };
  }, [session?.role]);

  // Client portal: occupied areas drawn by the admin are also shown on the admin map
  const refreshPortalOccupied = useCallback(() => {
    if (!isAdmin) return;
    fetchPortalOccupied().then(setPortalOccupied).catch(() => {});
  }, [isAdmin]);
  useEffect(() => {
    refreshPortalOccupied();
  }, [refreshPortalOccupied]);

  // Client portal: clients' parcels must never be published. At the admin's sign-in, any registry parcel
  // still in the public portal data (earlier versions sent them) is removed.
  useEffect(() => {
    if (!isAdmin) return;
    removeRegistryParcelsFromPortal()
      .then(refreshPortalOccupied)
      .catch((err) => console.warn('Portail client : nettoyage des parcelles impossible :', err.message));
  }, [isAdmin, refreshPortalOccupied]);

  // Live tracking: the arpenteur's real GPS position is sent while it is on (nothing is shown to him),
  // the admin follows it on the map
  useShareSurveyorPosition({
    enabled: isArpenteur && isLocating && !isSimulated && !!userLocation && !!surveyorName,
    session,
    position: userLocation,
    accuracy: locationAccuracy
  });
  const liveSurveyors = useLiveSurveyors(isAdmin);

  // Signed out: lots (owners, documents) and journal do not stay on a possibly shared device.
  // Everything comes back from the cloud at the next sign-in.
  const clearPrivateLocalData = () => {
    setGlobalParcels([]);
    setIsetechParcels([]);
    clearLocalAuditLogs();
  };

  // Restore the Supabase session on load and react to sign-out / token expiration
  useEffect(() => {
    let isMounted = true;
    getCurrentSession().then((restored) => {
      if (!isMounted) return;
      setSession(restored);
      setIsAuthReady(true);
    });
    const unsubscribe = onSessionChange((next) => {
      if (isMounted && !next) {
        setSession(null);
        setAuthView('portal');
        clearPrivateLocalData();
      }
    });
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  const sessionUserId = session?.user?.id;

  // Guide at the first sign-in of this account on this device
  const [showOnboarding, setShowOnboarding] = useState(false);
  useEffect(() => {
    if (shouldShowOnboarding(sessionUserId)) setShowOnboarding(true);
  }, [sessionUserId]);

  // The admin is reminded until two-step verification is on: until then, a stolen password gives everything
  const [adminMfaMissing, setAdminMfaMissing] = useState(false);
  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    getMfaFactor().then((factor) => !cancelled && setAdminMfaMissing(!factor));
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  // Cache version migration to clear obsolete local storage on all devices
  const CACHE_VERSION = 'v7_restore_concession_5326ha';
  useEffect(() => {
    try {
      const v = localStorage.getItem('geocadastre_cache_ver');
      if (v !== CACHE_VERSION) {
        localStorage.removeItem(STORAGE_KEY_CONCESSION);
        localStorage.setItem('geocadastre_cache_ver', CACHE_VERSION);
        const geojson = parseKMLToGeoJSON(DEFAULT_KML_DATA);
        const officialPoly = extractMainConcessionPolygon(geojson);
        if (officialPoly) {
          // Cloud save happens through the admin-only effect below
          setConcessionPolygon(officialPoly);
        }
      }
    } catch (e) {}
  }, []);

  const [isSyncing, setIsSyncing] = useState(false);

  // Automatic Real-Time WebSockets Subscription & Polling Sync (signed-in users only:
  // RLS returns no rows to anonymous visitors, which must not wipe the local cache)
  useEffect(() => {
    if (!sessionUserId) return;
    let isMounted = true;

    const syncLatestData = async () => {
      try {
        // 0. Changes made offline are sent first, so the server copy includes them
        await flushOutbox();

        // 1. Sync latest Concession from Supabase Cloud
        const cloudConcession = await fetchConcessionFromSupabase();
        if (isMounted && cloudConcession && cloudConcession.geometry) {
          const ring = cloudConcession.geometry.coordinates?.[0];
          if (Array.isArray(ring) && ring.length >= 20) {
            setConcessionPolygon((prev) => {
              const prevStr = JSON.stringify(prev);
              const cloudStr = JSON.stringify(cloudConcession);
              if (prevStr === cloudStr) return prev;
              try {
                localStorage.setItem(STORAGE_KEY_CONCESSION, cloudStr);
              } catch (e) {}
              return cloudConcession;
            });
          }
        }

        // 2. Sync latest Parcels from Supabase Cloud
        const cloudParcels = await fetchParcelsFromSupabase();
        if (isMounted && cloudParcels !== null) {
          setGlobalParcels((prev) => {
            if (prev && prev.length === cloudParcels.length && JSON.stringify(prev) === JSON.stringify(cloudParcels)) {
              return prev;
            }
            return cloudParcels;
          });
          setIsetechParcels((prev) => {
            if (prev && prev.length === cloudParcels.length && JSON.stringify(prev) === JSON.stringify(cloudParcels)) {
              return prev;
            }
            return cloudParcels;
          });
        }
      } catch (err) {
        console.warn('Auto-sync error:', err);
      }
    };

    // 1. Initial Cloud Sync
    syncLatestData();

    // 2. Realtime WebSocket Channel Subscription
    const channel = subscribeToRealtimeParcels(() => {
      if (isMounted) {
        syncLatestData();
      }
    });

    // 3. Periodic Background Polling Fallback (Every 25 Seconds)
    const intervalId = setInterval(() => {
      if (isMounted) {
        syncLatestData();
      }
    }, 25000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      if (channel) {
        channel.unsubscribe();
      }
    };
  }, [sessionUserId]);

  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      const cloudConcession = await fetchConcessionFromSupabase();
      if (cloudConcession && cloudConcession.geometry) {
        setConcessionPolygon(cloudConcession);
        try {
          localStorage.setItem(STORAGE_KEY_CONCESSION, JSON.stringify(cloudConcession));
        } catch (e) {}
      }

      const cloudParcels = await fetchParcelsFromSupabase();
      if (cloudParcels !== null) {
        setGlobalParcels(cloudParcels);
        setIsetechParcels(cloudParcels);
        logActivity({
          role: isArpenteur ? 'arpenteur' : 'admin',
          actor: isArpenteur ? 'Arpenteur Géomètre' : 'Administrateur',
          action: 'CLOUD_SYNC',
          actionLabel: 'Synchronisation Cloud Supabase réussie',
          details: `Concession et ${cloudParcels.length} parcelle(s) synchronisées avec le Cloud`,
          severity: 'info'
        });
      }
    } catch (e) {
      console.warn('Manual sync error:', e);
    } finally {
      setTimeout(() => setIsSyncing(false), 500);
    }
  };

  // Save to LocalStorage & Supabase Cloud
  useEffect(() => {
    if (concessionPolygon && session?.role === 'admin') {
      try {
        localStorage.setItem(STORAGE_KEY_CONCESSION, JSON.stringify(concessionPolygon));
      } catch (e) {}
      saveConcessionToSupabase(concessionPolygon);
    }
  }, [concessionPolygon, session]);

  useEffect(() => {
    if (globalParcels !== null) {
      localStorage.setItem(STORAGE_KEY_PARCELS, JSON.stringify(globalParcels));
    }
  }, [globalParcels]);

  useEffect(() => {
    if (isetechParcels !== null) {
      localStorage.setItem(STORAGE_KEY_ISETECH, JSON.stringify(isetechParcels));
    }
  }, [isetechParcels]);

  const loadDefaultConcession = () => {
    const geojson = parseKMLToGeoJSON(DEFAULT_KML_DATA);
    const mainPoly = extractMainConcessionPolygon(geojson);
    setConcessionPolygon(mainPoly);
  };

  const currentParcels = useMemo(() => {
    return activeView === 'global' ? globalParcels : isetechParcels;
  }, [activeView, isetechParcels, globalParcels]);

  // Auth Success Handlers
  const handleAuthSuccess = (validSession) => {
    setSession(validSession);
    setAuthView('portal');
    setDrawTrigger(0);
    setEditConcessionTrigger(0);
    setSelectedParcel(null);
    setSelectedParcelIds([]);
  };

  const handleLogout = async () => {
    if (
      getPendingCount() > 0 &&
      !confirm(`${getPendingCount()} modification(s) faite(s) hors connexion n'ont pas encore été envoyées. Elles seront envoyées à votre prochaine connexion sur cet appareil. Se déconnecter quand même ?`)
    ) {
      return;
    }
    await logout(session);
    clearPrivateLocalData();
    setSession(null);
    setAuthView('portal');
    setDrawTrigger(0);
    setEditConcessionTrigger(0);
    setSelectedParcel(null);
    setSelectedParcelIds([]);
    stopLocation();
  };

  // Offline: changes waiting to be sent, shown in a bar and sent as soon as the network returns
  const isOnline = useOnlineStatus();
  const [pendingChanges, setPendingChanges] = useState(getPendingCount);
  useEffect(() => {
    const onOutbox = (e) => setPendingChanges(e.detail);
    const onRefused = (e) =>
      alert(
        `Modification(s) faite(s) hors connexion refusée(s) par le serveur :\n\n${e.detail
          .map((r) => `• Lot ${r.lot} : ${r.reason}`)
          .join('\n')}`
      );
    window.addEventListener('geocadastre:outbox', onOutbox);
    window.addEventListener('geocadastre:outbox-refused', onRefused);
    return () => {
      window.removeEventListener('geocadastre:outbox', onOutbox);
      window.removeEventListener('geocadastre:outbox-refused', onRefused);
    };
  }, []);
  useEffect(() => {
    if (isOnline && sessionUserId && pendingChanges > 0) flushOutbox();
  }, [isOnline, sessionUserId, pendingChanges]);

  // A write refused by the server is shown with its reason instead of failing silently
  const reportCloudRefusal = (ok, parcel) => {
    if (ok) return; // true: saved; 'queued': kept on the device until the network returns
    const lotRef = parcel?.properties?.lotNumber || parcel?.id || '';
    alert(`Le lot ${lotRef} n'a pas pu être enregistré sur le serveur.

Raison : ${getLastCloudError() || 'inconnue (connexion Internet ?)'}

La modification reste visible sur cet appareil mais n'est pas partagée.`);
  };

  // Add new single parcel (Admin or Arpenteur)
  const handleAddParcel = (newParcel) => {
    if (isClientRole) return;
    setIsetechParcels((prev) => [newParcel, ...prev]);
    setGlobalParcels((prev) => [newParcel, ...prev]);
    saveParcelToSupabase(newParcel).then((ok) => reportCloudRefusal(ok, newParcel));
    setSelectedParcel(newParcel);
    setInitialFormPoints(null);

    const lotRef = newParcel.properties?.lotNumber || newParcel.id;
    logActivity({
      role: isArpenteur ? 'arpenteur' : 'admin',
      actor: isArpenteur ? 'Arpenteur Géomètre' : 'Administrateur',
      action: 'PARCEL_CREATE',
      actionLabel: `Création de la parcelle ${lotRef}`,
      target: lotRef,
      details: `Superficie: ${newParcel.properties?.formattedHa || 'N/A'}, Statut: ${newParcel.properties?.status || 'disponible'}, Affectataire: ${newParcel.properties?.occupantName || 'Aucun'}`,
      severity: 'success'
    });
  };

  // Bulk add parcels imported from KML or GeoJSON (Admin only)
  const handleAddParcelsFromExternal = (newParcelsList, source = null) => {
    if (isClientRole) return;
    setIsetechParcels((prev) => [...newParcelsList, ...prev]);
    setGlobalParcels((prev) => [...newParcelsList, ...prev]);
    bulkSaveParcelsToSupabase(newParcelsList).then((ok) =>
      reportCloudRefusal(ok, { properties: { lotNumber: newParcelsList.map((p) => p.properties?.lotNumber).join(', ') } })
    );
    if (newParcelsList.length > 0) {
      setSelectedParcel(newParcelsList[0]);
    }

    logActivity({
      role: isArpenteur ? 'arpenteur' : 'admin',
      actor: isArpenteur ? 'Arpenteur Géomètre' : 'Administrateur',
      action: 'PARCEL_IMPORT',
      actionLabel: source ? `${source} : ${newParcelsList.length} parcelle(s)` : `Import externe de ${newParcelsList.length} parcelle(s)`,
      target: `${newParcelsList.length} lots`,
      details: source ? `${source} (${newParcelsList[0]?.properties?.lotNumber} à ${newParcelsList[newParcelsList.length - 1]?.properties?.lotNumber})` : 'Lots importés depuis fichier GeoJSON/KML',
      severity: 'info'
    });
  };

  // Automatic lotissement (Mesure & quota): one parcel per lot, numbered after the existing RMB lots.
  // Returns true when the parcels were created.
  const handleCreateLotsFromSubdivision = (rings, { lotW, lotL }) => {
    if (!isAdmin || !rings?.length) return false;
    if (!window.confirm(`Créer ${rings.length} parcelle(s) de ${lotW} × ${lotL} m dans le registre, au statut « Disponible » ?`)) return false;
    const existing = [...(globalParcels || []), ...(isetechParcels || [])];
    const now = Date.now();
    const today = new Date().toISOString().split('T')[0];
    const numbered = [...existing];
    const created = rings.map((ring, i) => {
      const lotNumber = getNextRmbLotNumber(numbered);
      numbered.push({ properties: { lotNumber } });
      const geometry = { type: 'Polygon', coordinates: [ring] };
      const area = calculateArea(geometry);
      return {
        type: 'Feature',
        id: `parcelle_${now}_${i + 1}`,
        properties: {
          lotNumber,
          status: 'disponible',
          occupantName: '',
          notes: `Lotissement automatique : lot ${i + 1}/${rings.length} (${lotW} × ${lotL} m)`,
          createdAt: today,
          areaSqM: area.sqMeters,
          areaHa: area.hectares,
          formattedSqM: area.formattedSqM,
          formattedHa: area.formattedHa
        },
        geometry
      };
    });
    handleAddParcelsFromExternal(created, 'Lotissement automatique');
    return true;
  };

  // Update existing parcel (Admin, or Arpenteur for attributes only: bornes are Admin only)
  const handleUpdateParcel = (updatedParcel) => {
    if (isClientRole) return;
    const existing = currentParcels.find((p) => p.id === updatedParcel.id);
    const verticesChanged = existing && JSON.stringify(existing.geometry?.coordinates) !== JSON.stringify(updatedParcel.geometry?.coordinates);
    if (verticesChanged && isArpenteur) {
      alert("Seul l'Administrateur est habilité à modifier les bornes d'une parcelle.");
      return;
    }
    const lotRef = updatedParcel.properties?.lotNumber || updatedParcel.id;
    const actorRole = isArpenteur ? 'arpenteur' : 'admin';
    const actorLabel = isArpenteur ? 'Arpenteur Géomètre' : 'Administrateur';

    const updater = (prev) => prev.map((p) => (p.id === updatedParcel.id ? updatedParcel : p));
    setIsetechParcels(updater);
    setGlobalParcels(updater);
    saveParcelToSupabase(updatedParcel).then((ok) => reportCloudRefusal(ok, updatedParcel));
    setSelectedParcel(updatedParcel);

    if (verticesChanged) {
      logActivity({
        role: actorRole,
        actor: actorLabel,
        action: 'PARCEL_VERTICES_EDIT',
        actionLabel: `Bornage GPS modifié pour le lot ${lotRef}`,
        target: lotRef,
        details: `Bornage technique recalculé (${updatedParcel.geometry?.coordinates?.[0]?.length || 0} sommets). Superficie: ${updatedParcel.properties?.formattedHa || 'N/A'}`,
        severity: 'warning'
      });
    } else {
      logActivity({
        role: actorRole,
        actor: actorLabel,
        action: 'PARCEL_UPDATE',
        actionLabel: `Modification de la fiche du lot ${lotRef}`,
        target: lotRef,
        details: `Statut: ${updatedParcel.properties?.status}, Affectataire: ${updatedParcel.properties?.occupantName || 'Aucun'}`,
        severity: 'info'
      });
    }
  };

  // Delete single parcel (Admin only - Forbidden for Arpenteur)
  const handleDeleteParcel = (parcelId) => {
    if (isClientRole || isArpenteur) return;
    const deleted = currentParcels.find((p) => p.id === parcelId);
    const lotRef = deleted?.properties?.lotNumber || parcelId;

    setIsetechParcels((prev) => prev.filter((p) => p.id !== parcelId));
    setGlobalParcels((prev) => prev.filter((p) => p.id !== parcelId));
    deleteParcelFromSupabase(parcelId);
    setSelectedParcel(null);
    setSelectedParcelIds((prev) => prev.filter((id) => id !== parcelId));

    logActivity({
      role: 'admin',
      actor: 'Administrateur',
      action: 'PARCEL_DELETE',
      actionLabel: `Suppression du lot ${lotRef}`,
      target: lotRef,
      details: 'Parcelle définitivement retirée du cadastre',
      severity: 'danger'
    });
  };

  // Morcellement (admin): the parcel is replaced by its lots, numbered « LOT-1 », « LOT-2 »…
  // They keep its occupant and status, and record where they come from. Returns true when done.
  const handleSplitParcel = (parent, pieces, { keepParent = false } = {}) => {
    if (!isAdmin || !pieces?.length) return false;
    const lot = parent.properties?.lotNumber || parent.id;
    const question = keepParent
      ? `Créer ${pieces.length} lots (${lot}-1 à ${lot}-${pieces.length}) à l'intérieur de ${lot} ? ${lot} reste au registre comme contour d'ensemble.`
      : `Remplacer ${lot} par ${pieces.length} lots (${lot}-1 à ${lot}-${pieces.length}) ? La parcelle d'origine sera retirée du registre.`;
    if (!window.confirm(question)) return false;
    const now = Date.now();
    const today = new Date().toISOString().split('T')[0];
    const {
      sourceCoordinates: _src,
      photos: _photos,
      documents: _docs,
      releveIssuedOn: _rel,
      areaSqM: _a,
      areaHa: _h,
      formattedSqM: _fs,
      formattedHa: _fh,
      ...inherited
    } = parent.properties || {};
    const children = pieces.map((piece, i) => {
      const area = calculateArea(piece.geometry);
      return {
        type: 'Feature',
        id: `parcelle_${now}_m${i + 1}`,
        properties: {
          ...inherited,
          lotNumber: `${lot}-${i + 1}`,
          parentLot: lot,
          notes: [inherited.notes, `Issu du morcellement de ${lot} le ${new Date().toLocaleDateString('fr-FR')} (lot ${i + 1}/${pieces.length})`].filter(Boolean).join(' — '),
          createdAt: today,
          areaSqM: area.sqMeters,
          areaHa: area.hectares,
          formattedSqM: area.formattedSqM,
          formattedHa: area.formattedHa
        },
        geometry: piece.geometry
      };
    });
    const isParent = (p) => !keepParent && p.id === parent.id;
    setIsetechParcels((prev) => [...children, ...prev.filter((p) => !isParent(p))]);
    setGlobalParcels((prev) => [...children, ...prev.filter((p) => !isParent(p))]);
    bulkSaveParcelsToSupabase(children).then((ok) => {
      reportCloudRefusal(ok, { properties: { lotNumber: children.map((c) => c.properties.lotNumber).join(', ') } });
      if (ok && !keepParent) deleteParcelFromSupabase(parent.id);
    });
    setSelectedParcel(children[0]);
    if (!keepParent) setSelectedParcelIds((prev) => prev.filter((id) => id !== parent.id));
    logActivity({
      role: 'admin',
      actor: 'Administrateur',
      action: 'PARCEL_SPLIT',
      actionLabel: `Morcellement du lot ${lot} en ${children.length} lots${keepParent ? ` (${lot} gardé comme contour)` : ''}`,
      target: lot,
      details:
        children.length > 20
          ? `${children.length} lots de ${children[0].properties.formattedSqM} (${children[0].properties.lotNumber} à ${children[children.length - 1].properties.lotNumber})`
          : children.map((c) => `${c.properties.lotNumber} : ${c.properties.formattedHa}`).join(' ; '),
      severity: 'warning'
    });
    return true;
  };

  const handleToggleSelectParcel = (parcelId) => {
    setSelectedParcelIds((prev) =>
      prev.includes(parcelId) ? prev.filter((id) => id !== parcelId) : [...prev, parcelId]
    );
  };

  const handleSelectAllParcels = (allIds) => {
    setSelectedParcelIds(allIds);
  };

  const handleClearSelection = () => {
    setSelectedParcelIds([]);
  };

  // Bulk delete parcels (Admin only - Forbidden for Arpenteur)
  const handleBulkDeleteParcels = (idsToDelete) => {
    if (isClientRole || isArpenteur) return;
    setIsetechParcels((prev) => prev.filter((p) => !idsToDelete.includes(p.id)));
    setGlobalParcels((prev) => prev.filter((p) => !idsToDelete.includes(p.id)));
    bulkDeleteParcelsFromSupabase(idsToDelete);
    setSelectedParcel(null);
    setSelectedParcelIds([]);

    logActivity({
      role: 'admin',
      actor: 'Administrateur',
      action: 'PARCEL_BULK_DELETE',
      actionLabel: `Suppression groupée de ${idsToDelete.length} parcelle(s)`,
      target: `${idsToDelete.length} lots`,
      details: 'Suppression collective exécutée par la direction',
      severity: 'danger'
    });
  };

  const handleBulkChangeStatus = (idsToUpdate, newStatus) => {
    if (isClientRole) return;
    const updater = (prev) =>
      prev.map((p) => (idsToUpdate.includes(p.id) ? { ...p, properties: { ...p.properties, status: newStatus } } : p));

    setIsetechParcels(updater);
    setGlobalParcels(updater);

    const updatedParcels = currentParcels.filter((p) => idsToUpdate.includes(p.id)).map((p) => ({
      ...p,
      properties: { ...p.properties, status: newStatus }
    }));
    bulkSaveParcelsToSupabase(updatedParcels);

    logActivity({
      role: isArpenteur ? 'arpenteur' : 'admin',
      actor: isArpenteur ? 'Arpenteur Géomètre' : 'Administrateur',
      action: 'PARCEL_BULK_STATUS',
      actionLabel: `Changement de statut en masse (${idsToUpdate.length} lots -> ${newStatus})`,
      target: `${idsToUpdate.length} lots`,
      details: `Statut modifié en : ${newStatus}`,
      severity: 'info'
    });
  };

  const handleBulkExportGeoJSON = (idsToExport) => {
    const selectedParcels = currentParcels.filter((p) => idsToExport.includes(p.id));
    const geojsonStr = exportParcelsToGeoJSON(selectedParcels);
    const blob = new Blob([geojsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Selection_${idsToExport.length}_Parcels_${new Date().toISOString().split('T')[0]}.geojson`;
    a.click();

    logActivity({
      role: isArpenteur ? 'arpenteur' : 'admin',
      actor: isArpenteur ? 'Arpenteur Géomètre' : 'Administrateur',
      action: 'PARCEL_EXPORT',
      actionLabel: `Export GeoJSON de ${idsToExport.length} parcelle(s)`,
      target: `${idsToExport.length} lots`,
      details: 'Export cartographique GeoJSON généré',
      severity: 'info'
    });
  };

  const handleOpenCreateFormWithPoints = (pointsList) => {
    if (isClientRole) return;
    setInitialFormPoints(pointsList);
    setIsFormOpen(true);
  };

  const handleExploreSubZone = (zoneId) => {
    if (zones.some((z) => z.id === zoneId)) {
      setActiveView(zoneId);
      setSelectedParcel(null);
      setSelectedParcelIds([]);
    }
  };

  const handleReturnToGlobal = () => {
    setActiveView('global');
    setSelectedParcel(null);
    setSelectedParcelIds([]);
  };

  const handleClearAllData = async () => {
    if (isClientRole || isArpenteur) return;
    if (confirm('Voulez-vous supprimer définitivement TOUTES les parcelles (Local & Supabase Cloud) ?')) {
      localStorage.setItem(STORAGE_KEY_PARCELS, JSON.stringify([]));
      localStorage.setItem(STORAGE_KEY_ISETECH, JSON.stringify([]));
      setGlobalParcels([]);
      setIsetechParcels([]);
      setSelectedParcel(null);
      setSelectedParcelIds([]);
      await deleteAllParcelsInSupabase();

      logActivity({
        role: 'admin',
        actor: 'Administrateur',
        action: 'DATA_PURGE',
        actionLabel: 'Purge intégrale du cadastre',
        target: 'Toutes les parcelles',
        details: 'Suppression totale des parcelles effectuée (Local & Supabase)',
        severity: 'danger'
      });
    }
  };

  const handleUpdateConcessionPolygon = (newPolygon) => {
    if (isClientRole || isArpenteur) {
      alert("Seul l'Administrateur en chef est habilité à ajuster les bornes de la concession.");
      return;
    }
    setConcessionPolygon(newPolygon);
    try {
      localStorage.setItem(STORAGE_KEY_CONCESSION, JSON.stringify(newPolygon));
      saveConcessionToSupabase(newPolygon);
    } catch (e) {
      console.warn('Erreur sauvegarde concession:', e);
    }

    const area = calculateArea(newPolygon);
    const verticesCount = newPolygon?.geometry?.coordinates?.[0]?.length
      ? newPolygon.geometry.coordinates[0].length - 1
      : 0;

    logActivity({
      role: 'admin',
      actor: session?.user?.email || 'Administrateur',
      action: 'CONCESSION_VERTICES_EDIT',
      actionLabel: 'Ajustement officiel des bornes de la concession',
      target: "Périmètre Manuel J. d'Oliveira",
      details: `${verticesCount} bornes calibrées, nouvelle superficie: ${area.formattedHa}`,
      severity: 'warning'
    });
  };

  const handleResetConcession = () => {
    if (isClientRole || isArpenteur) return;
    if (confirm('Voulez-vous réinitialiser le tracé du périmètre officiel de la concession ?')) {
      localStorage.removeItem(STORAGE_KEY_CONCESSION);
      loadDefaultConcession();

      logActivity({
        role: 'admin',
        actor: 'Administrateur',
        action: 'CONCESSION_RESET',
        actionLabel: 'Réinitialisation du périmètre de la concession',
        target: 'Périmètre Manuel J. d\'Oliveira (5 310 ha)',
        details: 'Restauration du tracé géodésique officiel par défaut',
        severity: 'warning'
      });
    }
  };

  const handleSyncCloud = async () => {
    const cloudParcels = await fetchParcelsFromSupabase();
    if (cloudParcels !== null) {
      setGlobalParcels(cloudParcels);
    } else {
      await bulkSaveParcelsToSupabase(globalParcels);
    }
  };

  // --- RESTORING SESSION ---
  if (!isAuthReady) {
    return (
      <div className="min-h-screen h-[100dvh] w-full bg-slate-900 flex items-center justify-center text-slate-400 text-xs font-sans">
        Vérification de la session…
      </div>
    );
  }

  // --- UNAUTHENTICATED GATE (Portal Selection / Professional Login) ---
  if (!session) {
    if (authView === 'admin_login') {
      return (
        <AdminLoginModal
          onSuccess={handleAuthSuccess}
          onBack={() => setAuthView('portal')}
        />
      );
    }

    return (
      <PortalSelectionModal
        onSelectAdmin={() => setAuthView('admin_login')}
      />
    );
  }

  // --- AUTHENTICATED APP WORKSPACE ---
  return (
    <div className="fixed inset-0 w-full bg-slate-100 font-sans flex flex-col antialiased text-slate-800 overflow-hidden select-none">
      {/* Top Header Navbar depending on role */}
      {isClientRole ? (
        <ClientNavbar
          onLogout={handleLogout}
          onSync={handleManualSync}
          isSyncing={isSyncing}
        />
      ) : (
        <Navbar
          onOpenCreateForm={() => {
            setInitialFormPoints(null);
            setIsFormOpen(true);
          }}
          onOpenKmlImporter={() => setIsKmlImporterOpen(true)}
          onOpenKmlParcelImporter={() => setIsKmlParcelImporterOpen(true)}
          onOpenCadastreBatch={() => setIsCadastreBatchOpen(true)}
          onOpenGeoJsonImporter={() => setIsGeoJsonImporterOpen(true)}
          parcels={currentParcels}
          concessionPolygon={concessionPolygon}
          onResetConcession={handleResetConcession}
          onClearAllData={handleClearAllData}
          onOpenSupabaseModal={() => setIsSupabaseModalOpen(true)}
          onOpenSecurityModal={() => setIsAdminSecurityOpen(true)}
          onOpenAuditModal={() => setIsAuditLogOpen(true)}
          onLogout={handleLogout}
          onSync={handleManualSync}
          isSyncing={isSyncing}
          onToggleLocation={handleToggleLocation}
          isLocating={isLocating}
          locationZoneInfo={locationAnalysis.zoneInfo}
          isArpenteur={isArpenteur}
          onStartDrawing={() => {
            setDrawingForZone(false);
                setDrawingForOccupied(false);
            setDrawTrigger((prev) => prev + 1);
          }}
          onStartEditConcession={() => setEditConcessionTrigger((prev) => prev + 1)}
          activeView={activeView}
          zones={zones}
          onSelectView={(view) => (view === 'global' ? handleReturnToGlobal() : handleExploreSubZone(view))}
          onOpenZoneManager={isAdmin ? () => setIsZoneManagerOpen(true) : undefined}
          onOpenPortalAdmin={isAdmin ? () => setIsPortalAdminOpen(true) : undefined}
          onOpenGuide={() => setShowOnboarding(true)}
          onOpenBorneFinder={() => setBorneFinder({ query: '', parcel: null })}
        />
      )}

      {/* Admin Real-Time GPS HUD Banner */}
      {!isClientRole && isLocating && userLocation && (
        <AdminLocationHUD
          userLocation={userLocation}
          locationAccuracy={locationAccuracy}
          locationZoneInfo={locationAnalysis.zoneInfo}
          isInConcession={locationAnalysis.isInConcession}
          insideZoneName={locationAnalysis.insideZoneName}
          locatedParcel={locationAnalysis.locatedParcel}
          isSimulated={isSimulated}
          onRecenter={handleRecenterLocation}
          onSimulate={handleSimulateLocation}
          onClose={stopLocation}
        />
      )}

      {isAdmin && adminMfaMissing && (
        <div role="alert" className="px-3 py-1.5 text-[12px] text-amber-900 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-center gap-x-3">
          <span>Activez la double vérification : aujourd’hui, le mot de passe seul donne tous les droits.</span>
          <button type="button" onClick={() => setIsAdminSecurityOpen(true)} className="font-semibold underline underline-offset-2 cursor-pointer">
            Activer maintenant
          </button>
        </div>
      )}

      {session && (!isOnline || pendingChanges > 0) && (
        <div role="status" className="px-3 py-1 text-[12px] text-amber-900 bg-amber-50 border-b border-amber-200 text-center">
          {!isOnline
            ? `Hors connexion : vous pouvez continuer, vos modifications sont gardées sur cet appareil${pendingChanges ? ` (${pendingChanges} en attente)` : ''}.`
            : `Envoi de ${pendingChanges} modification(s) faite(s) hors connexion…`}
        </div>
      )}

      {/* Discreet notice: the arpenteur is told that his position is shared while the GPS is on */}
      {isArpenteur && isLocating && !isSimulated && (
        <p className="px-3 py-0.5 text-[9px] leading-tight text-slate-400 text-center bg-white">
          Position de {surveyorName} partagée avec l’administrateur tant que le GPS est activé.{' '}
          <button type="button" onClick={() => setNameModal('edit')} className="underline underline-offset-1 cursor-pointer">
            Changer de nom
          </button>
        </p>
      )}

      {showOnboarding && session && (
        <OnboardingTour role={session.role} userId={session.user.id} onClose={() => setShowOnboarding(false)} />
      )}

      {nameModal && (
        <SurveyorNameModal
          initialName={surveyorName}
          onCancel={() => setNameModal(null)}
          onSubmit={(name) => {
            setSurveyorName(saveSurveyorName(name));
            const startGps = nameModal === 'start';
            setNameModal(null);
            if (startGps) handleToggleLocation();
          }}
        />
      )}

      {/* Dashboard Analytics */}
      <Dashboard
        concessionPolygon={activeZone || concessionPolygon}
        parcels={currentParcels}
      />

      {/* Main Workspace */}
      <div className={`flex-1 flex flex-col md:flex-row relative overflow-hidden min-h-0 ${isClientRole ? '' : 'pb-[calc(60px+max(0.5rem,env(safe-area-inset-bottom)))] md:pb-0'}`}>
        <main className="flex-1 h-full w-full relative transition-all duration-300 min-h-0">
          <MapView
            concessionPolygon={concessionPolygon}
            subZones={zones}
            portalOccupied={isAdmin ? portalOccupied : []}
            drawingForZone={drawingForZone}
            drawingForOccupied={drawingForOccupied}
            onCreateOccupiedFromPoints={
              isAdmin
                ? (points) => {
                    setDrawingForOccupied(false);
                    setOccupiedDraftPoints(points);
                    setPortalAdminTab('occupied');
                    setIsPortalAdminOpen(true);
                  }
                : undefined
            }
            onCreateZoneFromPoints={
              isAdmin
                ? (points) => {
                    setDrawingForZone(false);
                setDrawingForOccupied(false);
                    setZoneDraftPoints(points);
                    setIsZoneManagerOpen(true);
                  }
                : undefined
            }
            parcels={currentParcels}
            selectedParcel={selectedParcel}
            selectedParcelIds={selectedParcelIds}
            onSelectParcel={(p) => setSelectedParcel(p)}
            onUpdateParcel={handleUpdateParcel}
            onOpenCreateFormWithPoints={handleOpenCreateFormWithPoints}
            onCreateLotsFromSubdivision={isAdmin ? handleCreateLotsFromSubdivision : undefined}
            activeView={activeView}
            onExploreSubZone={handleExploreSubZone}
            onReturnToGlobal={handleReturnToGlobal}
            isSidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
            isVisitorMode={isClientRole}
            userLocation={userLocation}
            locationAccuracy={locationAccuracy}
            locationZoneInfo={locationAnalysis.zoneInfo}
            isInConcession={locationAnalysis.isInConcession}
            locatedParcel={locationAnalysis.locatedParcel}
            flyToTrigger={flyToTrigger}
            drawTrigger={drawTrigger}
            onToggleLocation={handleToggleLocation}
            isLocating={isLocating}
            onUpdateConcessionPolygon={handleUpdateConcessionPolygon}
            isAdmin={isAdmin}
            isArpenteur={isArpenteur}
            liveSurveyors={liveSurveyors}
            editConcessionTrigger={editConcessionTrigger}
            onCancelConcessionEditing={() => setEditConcessionTrigger(0)}
          />
        </main>

        {/* Desktop Sidebar */}
        {!isSidebarCollapsed && !isClientRole && (
          <div className="hidden md:flex flex-col h-full z-10">
            <ParcelList
              parcels={currentParcels}
              selectedParcel={selectedParcel}
              selectedParcelIds={selectedParcelIds}
              onSelectParcel={(p) => setSelectedParcel(p)}
              onToggleSelectParcel={handleToggleSelectParcel}
              onSelectAllParcels={handleSelectAllParcels}
              onClearSelection={handleClearSelection}
              onBulkDelete={handleBulkDeleteParcels}
              onBulkChangeStatus={handleBulkChangeStatus}
              onBulkExportGeoJSON={handleBulkExportGeoJSON}
              onOpenCreateForm={() => {
                setInitialFormPoints(null);
                setIsFormOpen(true);
              }}
              onToggleCollapse={() => setIsSidebarCollapsed(true)}
              isVisitorMode={false}
              isArpenteur={isArpenteur}
            />
          </div>
        )}
      </div>

      {/* Mobile Drawer (Bottom Sheet) for ParcelList */}
      {!isSidebarCollapsed && !isClientRole && (
        <div className="md:hidden fixed inset-0 z-[1250] flex flex-col justify-end">
          <div
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs transition-opacity"
            onClick={() => setIsSidebarCollapsed(true)}
          />
          <div className="relative z-10 w-full max-h-[85dvh] h-[82dvh] bg-white rounded-t-2xl shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom duration-250">
            <div
              className="w-full flex justify-center py-2.5 bg-slate-100/90 border-b border-slate-200 cursor-pointer"
              onClick={() => setIsSidebarCollapsed(true)}
            >
              <div className="w-12 h-1.5 rounded-full bg-slate-400/60"></div>
            </div>
            <div className="flex-1 overflow-hidden flex flex-col">
              <ParcelList
                parcels={currentParcels}
                selectedParcel={selectedParcel}
                selectedParcelIds={selectedParcelIds}
                onSelectParcel={(p) => {
                  setSelectedParcel(p);
                  setIsSidebarCollapsed(true);
                }}
                onToggleSelectParcel={handleToggleSelectParcel}
                onSelectAllParcels={handleSelectAllParcels}
                onClearSelection={handleClearSelection}
                onBulkDelete={handleBulkDeleteParcels}
                onBulkChangeStatus={handleBulkChangeStatus}
                onBulkExportGeoJSON={handleBulkExportGeoJSON}
                onOpenCreateForm={() => {
                  setInitialFormPoints(null);
                  setIsFormOpen(true);
                }}
                onToggleCollapse={() => setIsSidebarCollapsed(true)}
                isVisitorMode={false}
                isArpenteur={isArpenteur}
              />
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Dock Bar */}
      {!isClientRole && (
        <nav
          aria-label="Navigation principale"
          className="md:hidden fixed bottom-0 inset-x-0 z-[1000] bg-white border-t border-slate-200 px-2 pt-1.5 grid grid-cols-4 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          {[
            {
              key: 'map',
              label: 'Carte',
              icon: <Globe className="w-5 h-5" />,
              active: isSidebarCollapsed,
              onClick: () => setIsSidebarCollapsed(true)
            },
            {
              key: 'draw',
              label: 'Tracer',
              icon: <Pencil className="w-5 h-5" />,
              active: false,
              onClick: () => {
                setIsSidebarCollapsed(true);
                setDrawingForZone(false);
                setDrawingForOccupied(false);
                setDrawTrigger((prev) => prev + 1);
              }
            },
            {
              key: 'gps',
              label: isLocating ? 'GPS actif' : 'GPS',
              icon: <Navigation className="w-5 h-5" />,
              active: isLocating,
              onClick: handleToggleLocation
            },
            {
              key: 'list',
              label: `Registre (${currentParcels.length})`,
              icon: <Layers3 className="w-5 h-5" />,
              active: !isSidebarCollapsed,
              onClick: () => setIsSidebarCollapsed(false)
            }
          ].map((item) => (
            <button
              key={item.key}
              onClick={item.onClick}
              aria-pressed={item.active}
              className={`flex flex-col items-center gap-0.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                item.active ? 'text-brand-700' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <span className={`w-12 h-7 rounded-full flex items-center justify-center transition-colors ${item.active ? 'bg-brand-50' : ''}`}>
                {item.icon}
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}

      {/* Lazy Loaded Admin Modals & Detail Views */}
      {!isClientRole && (
        <Suspense fallback={null}>
          {selectedParcel && (
            <ParcelModal
              parcel={selectedParcel}
              onClose={() => setSelectedParcel(null)}
              onUpdateParcel={handleUpdateParcel}
              onDeleteParcel={handleDeleteParcel}
              isVisitorMode={false}
              isArpenteur={isArpenteur}
              concessionPolygon={concessionPolygon}
              onSplitParcel={isAdmin ? handleSplitParcel : undefined}
              onFindBornes={() => {
                setBorneFinder({ query: '', parcel: selectedParcel });
                setSelectedParcel(null);
              }}
            />
          )}

          {isSupabaseModalOpen && (
            <SupabaseModal
              isOpen={isSupabaseModalOpen}
              onClose={() => setIsSupabaseModalOpen(false)}
              onSyncCloud={handleSyncCloud}
            />
          )}

          {isFormOpen && (
            <ParcelFormModal
              isOpen={isFormOpen}
              onClose={() => setIsFormOpen(false)}
              onAddParcel={handleAddParcel}
              concessionPolygon={concessionPolygon}
              existingParcels={currentParcels}
              initialPoints={initialFormPoints}
              onStartDrawing={() => {
                setIsFormOpen(false);
                setDrawingForZone(false);
                setDrawingForOccupied(false);
                setDrawTrigger((prev) => prev + 1);
              }}
              onOpenCadastreBatch={() => {
                setIsFormOpen(false);
                setIsCadastreBatchOpen(true);
              }}
            />
          )}

          {borneFinder && (
            <BorneFinder
              parcels={[...(globalParcels || []), ...(isetechParcels || [])]}
              initialQuery={borneFinder.query}
              initialParcel={borneFinder.parcel}
              onClose={() => setBorneFinder(null)}
            />
          )}

          {isPortalAdminOpen && isAdmin && (
            <PortalAdminModal
              isOpen={isPortalAdminOpen}
              onClose={() => {
                setIsPortalAdminOpen(false);
                setOccupiedDraftPoints(null);
                setPortalEditZoneId(null);
                setPortalAdminTab('link');
                refreshPortalOccupied();
              }}
              initialTab={portalAdminTab}
              occupiedDraftPoints={occupiedDraftPoints}
              editingZoneId={portalEditZoneId}
              onOccupiedDraftUsed={() => {
                // The trace was saved: the form goes back to a new, empty zone
                setOccupiedDraftPoints(null);
                setPortalEditZoneId(null);
              }}
              onStartOccupiedDrawing={(zoneId) => {
                setPortalEditZoneId(zoneId || null);
                setIsPortalAdminOpen(false);
                setOccupiedDraftPoints(null);
                setDrawingForZone(false);
                setDrawingForOccupied(true);
                setDrawTrigger((prev) => prev + 1);
              }}
              defaultPosition={(() => {
                try {
                  const [lng, lat] = turf.centroid(concessionPolygon).geometry.coordinates;
                  return [lat, lng];
                } catch {
                  return null;
                }
              })()}
            />
          )}

          {isZoneManagerOpen && isAdmin && (
            <ZoneManagerModal
              isOpen={isZoneManagerOpen}
              onClose={() => {
                setIsZoneManagerOpen(false);
                setZoneDraftPoints(null);
              }}
              zones={zones}
              concessionPolygon={concessionPolygon}
              initialPoints={zoneDraftPoints}
              onAddZone={async (zone) => {
                await addZone(zone);
                logActivity({
                  role: 'admin',
                  actor: 'Administrateur',
                  action: 'ZONE_CREATE',
                  actionLabel: `Zone ajoutée : ${zone.properties.name}`,
                  target: zone.properties.name,
                  details: `Zone de la concession ajoutée (${zone.geometry.coordinates[0].length - 1} bornes)`,
                  severity: 'info'
                });
              }}
              onRemoveZone={async (id) => {
                const zone = zones.find((z) => z.id === id);
                await removeZone(id);
                if (activeView === id) handleReturnToGlobal();
                logActivity({
                  role: 'admin',
                  actor: 'Administrateur',
                  action: 'ZONE_DELETE',
                  actionLabel: `Zone supprimée : ${zone?.properties?.name || id}`,
                  target: zone?.properties?.name || id,
                  details: 'Zone retirée de la carte (les parcelles sont conservées)',
                  severity: 'warning'
                });
              }}
              onStartDrawing={() => {
                setIsZoneManagerOpen(false);
                setZoneDraftPoints(null);
                setDrawingForZone(true);
                setDrawingForOccupied(false);
                setDrawTrigger((prev) => prev + 1);
              }}
            />
          )}

          {isCadastreBatchOpen && (
            <CadastreBatchModal
              isOpen={isCadastreBatchOpen}
              onClose={() => setIsCadastreBatchOpen(false)}
              onAddParcels={handleAddParcelsFromExternal}
              concessionPolygon={concessionPolygon}
              existingParcels={currentParcels}
            />
          )}

          {isGeoJsonImporterOpen && (
            <GeoJsonImporterModal
              isOpen={isGeoJsonImporterOpen}
              onClose={() => setIsGeoJsonImporterOpen(false)}
              onAddParcels={handleAddParcelsFromExternal}
            />
          )}

          {isKmlParcelImporterOpen && (
            <KmlParcelImporterModal
              isOpen={isKmlParcelImporterOpen}
              onClose={() => setIsKmlParcelImporterOpen(false)}
              onAddParcels={handleAddParcelsFromExternal}
              concessionPolygon={concessionPolygon}
            />
          )}

          {isKmlImporterOpen && (
            <KmlImporter
              isOpen={isKmlImporterOpen}
              onClose={() => setIsKmlImporterOpen(false)}
              onSetConcession={(poly) => setConcessionPolygon(poly)}
            />
          )}

          {isAdminSecurityOpen && (
            <AdminSecurityModal
              onMfaChange={(active) => setAdminMfaMissing(!active)}
              isOpen={isAdminSecurityOpen}
              onClose={() => setIsAdminSecurityOpen(false)}
              onLogout={handleLogout}
              session={session}
            />
          )}

          {isAuditLogOpen && (
            <AuditLogModal
              isOpen={isAuditLogOpen}
              onClose={() => setIsAuditLogOpen(false)}
            />
          )}
        </Suspense>
      )}

      {/* PWA Mobile Add to Home Screen Prompt */}
      {/* The bornes tool offers its own install (separate « Bornes » app) */}
      {!new URLSearchParams(window.location.search).has('bornes') && <PwaInstallPrompt />}
    </div>
  );
}

