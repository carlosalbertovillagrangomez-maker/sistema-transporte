import React, { useState, useEffect, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import { Plus, MapPin, X, Trash2, User, Loader2, Zap, Calendar, Navigation, Star, Clock, MoreVertical, Users, Wand2, Car, Network, Building2, Eye, GripVertical, Search, ArrowRight, ChevronLeft, CheckCircle2 } from 'lucide-react';
// GOOGLE MAPS
import { GoogleMap, useJsApiLoader, Marker, Polyline, Autocomplete } from '@react-google-maps/api';

// FIREBASE
import { db } from './firebase';
import { collection, addDoc, onSnapshot, doc, deleteDoc, updateDoc, runTransaction } from 'firebase/firestore';
import TripLogixLiveProgram from './TripLogixLiveProgram.jsx';
import {planFingerprint} from './triplogixLiveProgram.js';
import TripLogixExcelImporter from './TripLogixExcelImporter';
import TripLogixOperationalImporter from './TripLogixOperationalImporter';
import TripLogixWhatsAppActions from './TripLogixWhatsAppActions';
import {notifyNewRoutes,createDispatchNotifier} from './TripLogixWhatsAppAutoDispatch.js';
import {manualNoticePassengers} from './triplogixPlanningNotices.js';
import {prepareRouteForFirestore} from './triplogixRouteStorage.js';
import TripLogixQuickDriver from './TripLogixQuickDriver';
import TripLogixAIAssistant from './TripLogixAIAssistant';
import TripLogixCorporatePlanner from './TripLogixCorporatePlanner.jsx';
import {corporateSpreadsheetRows,estimateFuel,haversineKm} from './triplogixCorporateSchedule.js';
import { isMeetingInstruction } from './triplogixMeetingPoint.js';
import { FINAL_DESTINATION_EARLY_MINS, PASSENGER_PICKUP_BUFFER_MINS, DROPOFF_BUFFER_MINS } from './triplogixCarpoolPolicy.js';
import { bucketByTimeAndDriver } from './triplogixAutomaticGroups.js';
import { getGroupMeetingPoints, getEmployeeMeetingPoint, buildPassengerStopsForGroup } from './triplogixPickupModes.js';

const GOOGLE_MAPS_API_KEY = "AIzaSyA-t6YcuPK1PdOoHZJOyOsw6PK0tCDJrn0";

const containerStyle = { width: '100%', height: '100%' };
const centerMX = { lat: 19.4326, lng: -99.1332 };
const libraries = ['places', 'geometry'];

// Horarios netos: duración calculada por Google Directions y sin esperas
// fijas por pasajero. Se conserva la llegada anticipada ya existente.

const TRIPLOGIX_COUNTRY_PRICING = Object.freeze({
    México: Object.freeze({
        currency: 'MXN',
        baseFare: '35',
        perKm: '15',
        perMinute: '1.5',
        serviceFee: '12',
        minimumFare: '75'
    }),
    Colombia: Object.freeze({
        currency: 'COP',
        baseFare: '8000',
        perKm: '3500',
        perMinute: '350',
        serviceFee: '3000',
        minimumFare: '18000'
    })
});

const getCountryFromTimezone = () => {
    try {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (/Bogota|Colombia/i.test(timezone)) return 'Colombia';
        if (/Mexico|Monterrey|Chihuahua|Tijuana|Hermosillo|Mazatlan|Merida|Cancun/i.test(timezone)) return 'México';
    } catch (_) {}
    return 'México';
};

const getCountryFromPoint = (rawPoint) => {
    const lat = Number(rawPoint?.lat);
    const lng = Number(rawPoint?.lng ?? rawPoint?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
    if (lat >= 14 && lat <= 33.5 && lng >= -119 && lng <= -86) return 'México';
    if (lat >= -5 && lat <= 13.8 && lng >= -82 && lng <= -66) return 'Colombia';
    return '';
};

const getPricingDefaultsForCountry = (country) => (
    TRIPLOGIX_COUNTRY_PRICING[country] || TRIPLOGIX_COUNTRY_PRICING.México
);

const createWalkUpPricingDefaults = (country = getCountryFromTimezone()) => {
    const profile = getPricingDefaultsForCountry(country);
    return {
        currency: profile.currency,
        quotedTotal: '',
        recalculateAtEnd: true,
        baseFare: profile.baseFare,
        perKm: profile.perKm,
        perMinute: profile.perMinute,
        serviceFee: profile.serviceFee,
        minimumFare: profile.minimumFare
    };
};

const parseTimeKeyToDate = (timeKey) => {
    const [h, m] = String(timeKey || '').split(':').map(Number);
    const date = new Date();
    date.setHours(
        Number.isFinite(h) ? h : 0,
        Number.isFinite(m) ? m : 0,
        0,
        0
    );
    return date;
};

const addMinutesToDate = (date, minutes) => {
    return new Date(date.getTime() + (Number(minutes) || 0) * 60000);
};

const formatHHMM = (date) => {
    const finalH = String(date.getHours()).padStart(2, '0');
    const finalM = String(date.getMinutes()).padStart(2, '0');
    return `${finalH}:${finalM}`;
};

const safeMinutes = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

const normalizeContactPhone = (...values) => {
    for (const value of values) {
        const digits = String(value || '').replace(/\D/g, '');
        if (digits.length >= 10 && digits.length <= 15) return digits;
    }

    return '';
};

const getClientUserWhatsAppConsent = (clientData, employee) => {
    const user = clientData?.users?.find(item => item?.name === employee?.assignedTo);
    return user ? user.whatsappOptIn===true&&user.whatsappOptOut!==true&&!user.whatsappRevokedAt : employee?.whatsappOptIn===true;
};

const getClientUserPhone = (clientData, personName, fallback = '') => {
    const user = clientData?.users?.find(item => item?.name === personName);

    return normalizeContactPhone(
        user?.phone,
        user?.telefono,
        user?.whatsapp,
        user?.mobile,
        user?.celular,
        fallback
    );
};

// --- HELPER: CALCULAR HORA REAL DE INICIO DEL CHOFER ---
const getCalculatedStartTime = (timeKey, durationMins, mode, passengerCount = 0) => {
    if (!timeKey || durationMins == null) return timeKey;

    // En regreso se respeta la hora oficial de salida.
    if (mode !== 'Ida') return timeKey;

    const officialArrivalDate = parseTimeKeyToDate(timeKey);
    const targetFinalArrivalDate = addMinutesToDate(officialArrivalDate, -FINAL_DESTINATION_EARLY_MINS);
    const totalPassengerBufferMins = safeMinutes(passengerCount) * PASSENGER_PICKUP_BUFFER_MINS;

    const startDate = addMinutesToDate(
        targetFinalArrivalDate,
        -(safeMinutes(durationMins) + totalPassengerBufferMins)
    );

    return formatHHMM(startDate);
};

// --- HELPER: PLAN COMPLETO DE TIEMPOS PARA CARPOOLING ---
// En ENTRADAS, timeKey representa la hora oficial de llegada a la empresa.
// Calculamos HACIA ATRÁS para que cada pasajero tenga una hora distinta.
const buildCarpoolTimePlan = ({
    timeKey,
    totalDurationMins,
    routeSegments = [],
    mode,
    passengerCount = 0,
    isShared = false,
    passengerBufferMins = PASSENGER_PICKUP_BUFFER_MINS
}) => {
    if (!timeKey || totalDurationMins == null || mode !== 'Ida') {
        return {
            officialScheduledTime: timeKey,
            startTime: timeKey,
            targetFinalArrivalTime: timeKey,
            estimatedFinalArrivalTime: timeKey,
            finalEarlyBufferMins: 0,
            passengerBufferMins: 0,
            totalPassengerBufferMins: 0,
            pickupTimes: []
        };
    }

    const effectivePassengerBufferMins = Math.max(0, safeMinutes(passengerBufferMins));
    const officialArrivalDate = parseTimeKeyToDate(timeKey);
    const targetFinalArrivalDate = addMinutesToDate(officialArrivalDate, -FINAL_DESTINATION_EARLY_MINS);
    const safeSegments = Array.isArray(routeSegments) ? routeSegments : [];
    const pickupTimes = Array(Math.max(0, passengerCount)).fill('');
    let cursor = new Date(targetFinalArrivalDate);

    // Un único punto compartido: todos comparten horario de recogida.
    if (isShared && safeSegments.length <= 1) {
        cursor = addMinutesToDate(cursor, -safeMinutes(safeSegments[0]?.duration ?? totalDurationMins));
        cursor = addMinutesToDate(cursor, -(Math.max(1, passengerCount) * effectivePassengerBufferMins));
        pickupTimes.fill(formatHHMM(cursor));
    } else {
        for (let i = passengerCount - 1; i >= 0; i -= 1) {
            cursor = addMinutesToDate(cursor, -safeMinutes(safeSegments[i]?.duration));
            cursor = addMinutesToDate(cursor, -effectivePassengerBufferMins);
            pickupTimes[i] = formatHHMM(cursor);
        }
    }

    return {
        officialScheduledTime: timeKey,
        startTime: pickupTimes[0] || formatHHMM(cursor),
        targetFinalArrivalTime: formatHHMM(targetFinalArrivalDate),
        estimatedFinalArrivalTime: formatHHMM(targetFinalArrivalDate),
        finalEarlyBufferMins: FINAL_DESTINATION_EARLY_MINS,
        passengerBufferMins: effectivePassengerBufferMins,
        totalPassengerBufferMins: passengerCount * effectivePassengerBufferMins,
        pickupTimes
    };
};

const TimeField = ({ value, onChange, disabled = false, compact = false }) => {
    const raw = String(value || '');
    const match = raw.match(/^(\d{1,2}):(\d{2})$/);
    const hour24 = match ? Math.min(23, Math.max(0, Number(match[1]))) : null;
    const minute = match ? String(Math.min(59, Math.max(0, Number(match[2])))).padStart(2, '0') : '';
    const period = hour24 == null ? 'AM' : (hour24 >= 12 ? 'PM' : 'AM');
    const hour12 = hour24 == null ? '' : String((hour24 % 12) || 12);

    const commit = ({ nextHour = hour12, nextMinute = minute || '00', nextPeriod = period } = {}) => {
        const parsedHour = Number(nextHour || 8);
        let nextHour24 = parsedHour % 12;
        if (nextPeriod === 'PM') nextHour24 += 12;
        onChange?.(`${String(nextHour24).padStart(2, '0')}:${String(nextMinute || '00').padStart(2, '0')}`);
    };

    const selectClass = compact
        ? 'bg-transparent text-[11px] font-black text-slate-800 outline-none px-1 py-1'
        : 'bg-white text-xs font-black text-slate-800 outline-none px-2 py-2';

    return (
        <div className={`inline-flex items-center rounded-lg border border-slate-200 bg-white ${disabled ? 'opacity-50' : ''}`}>
            <select aria-label="Hora" disabled={disabled} value={hour12} onChange={(e) => commit({ nextHour: e.target.value })} className={selectClass}>
                <option value="" disabled>--</option>
                {Array.from({ length: 12 }, (_, index) => index + 1).map(hour => <option key={hour} value={String(hour)}>{hour}</option>)}
            </select>
            <span className="text-slate-400 font-black">:</span>
            <select aria-label="Minutos" disabled={disabled} value={minute} onChange={(e) => commit({ nextMinute: e.target.value })} className={selectClass}>
                <option value="" disabled>--</option>
                {Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0')).map(item => <option key={item} value={item}>{item}</option>)}
            </select>
            <select aria-label="Periodo" disabled={disabled} value={period} onChange={(e) => commit({ nextPeriod: e.target.value })} className={selectClass}>
                <option value="AM">A.M.</option>
                <option value="PM">P.M.</option>
            </select>
        </div>
    );
};

// --- COMPONENTES AUXILIARES ---
const RECENT_ADDRESS_STORAGE_KEY = 'triplogix_recent_addresses_v1';

const readRecentAddresses = () => {
    try {
        const parsed = JSON.parse(localStorage.getItem(RECENT_ADDRESS_STORAGE_KEY) || '[]');
        return Array.isArray(parsed) ? parsed.filter(item => item?.address).slice(0, 6) : [];
    } catch (_) {
        return [];
    }
};

const rememberRecentAddress = (place) => {
    if (!place?.address) return readRecentAddresses();
    const current = readRecentAddresses();
    const normalized = String(place.address).trim().toLocaleLowerCase('es');
    const next = [place, ...current.filter(item => String(item.address || '').trim().toLocaleLowerCase('es') !== normalized)].slice(0, 6);
    try { localStorage.setItem(RECENT_ADDRESS_STORAGE_KEY, JSON.stringify(next)); } catch (_) {}
    return next;
};

const AddressAutocomplete = ({ isLoaded, value, onSelect, onInputChange, placeholder, iconColor = "text-slate-400", zIndex = 50, favorites = [] }) => {
    const [inputValue, setInputValue] = useState(value || '');
    const autocompleteRef = useRef(null);
    const [recentAddresses, setRecentAddresses] = useState(() => readRecentAddresses());
    useEffect(() => { setInputValue(value || ''); }, [value]);
    const generalFavs = favorites.filter(f => !f.assignedTo || f.assignedTo === 'General');
    const personalFavs = favorites.filter(f => f.assignedTo && f.assignedTo !== 'General');
    const options = { fields: ["address_components", "geometry", "formatted_address"] };

    const handlePlaceChanged = () => {
        if (autocompleteRef.current !== null) {
            const place = autocompleteRef.current.getPlace();
            if (place.geometry && place.geometry.location) {
                const address = place.formatted_address;
                const lat = place.geometry.location.lat();
                const lng = place.geometry.location.lng();
                setInputValue(address);
                setRecentAddresses(rememberRecentAddress({ address, lat, lng }));
                onSelect({ address, lat, lng });
            }
        }
    };
    const handleFavoriteClick = (fav) => {
        const place = { address: fav.address, lat: parseFloat(fav.lat), lng: parseFloat(fav.lon || fav.lng) };
        setInputValue(fav.address);
        setRecentAddresses(rememberRecentAddress(place));
        onSelect(place);
    };
    const handleRecentClick = (place) => {
        setInputValue(place.address);
        setRecentAddresses(rememberRecentAddress(place));
        onSelect({ address: place.address, lat: Number(place.lat), lng: Number(place.lng ?? place.lon) });
    };

    return (
        <div className="relative" style={{ zIndex: zIndex }}>
            <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-full ${iconColor === 'green' ? 'bg-green-100 border-green-200' : iconColor === 'red' ? 'bg-red-100 border-red-200' : iconColor === 'orange' ? 'bg-orange-100 border-orange-200' : 'bg-slate-100 border-slate-200'} border flex items-center justify-center shrink-0 shadow-sm relative z-10 bg-white`}>
                    <MapPin className={`w-4 h-4 ${iconColor === 'green' ? 'text-green-700' : iconColor === 'red' ? 'text-red-600' : iconColor === 'orange' ? 'text-orange-600' : 'text-slate-600'}`} />
                </div>
                <div className="flex-1 relative">
                    {isLoaded ? (
                        <Autocomplete onLoad={(ref) => (autocompleteRef.current = ref)} onPlaceChanged={handlePlaceChanged} options={options}>
                            <input type="text" placeholder={placeholder} className="w-full bg-slate-50 border border-slate-300 text-sm rounded-lg p-2.5 outline-none focus:border-orange-500 focus:bg-white transition shadow-sm" value={inputValue} onChange={(e) => { setInputValue(e.target.value); onInputChange?.(e.target.value); }} />
                        </Autocomplete>
                    ) : ( <input type="text" placeholder="Cargando mapas..." className="w-full bg-slate-100 border border-slate-200 text-sm rounded-lg p-2.5 outline-none animate-pulse" disabled /> )}
                </div>
            </div>
            {recentAddresses.length > 0 && (
                <div className="pl-0 sm:pl-[52px] mt-2">
                    <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Búsquedas recientes</p>
                    <div className="flex gap-2 overflow-x-auto pb-1">
                        {recentAddresses.map((place, index) => (
                            <button
                                type="button"
                                key={`${place.address}-${index}`}
                                onClick={() => handleRecentClick(place)}
                                className="shrink-0 max-w-[220px] truncate text-[10px] bg-white text-slate-600 border border-slate-200 px-2.5 py-1.5 rounded-lg hover:border-orange-300 hover:bg-orange-50 transition shadow-sm"
                                title={place.address}
                            >
                                🕘 {place.address}
                            </button>
                        ))}
                    </div>
                </div>
            )}
            {favorites && favorites.length > 0 && (
                <div className="pl-[52px] mt-2 space-y-2">
                    {generalFavs.length > 0 && ( <div><p className="text-[9px] font-bold text-slate-400 uppercase mb-1 ml-1 mt-1">🏢 Sedes de la Empresa</p><div className="flex flex-wrap gap-2">{generalFavs.map((fav, i) => (<button type="button" key={i} onClick={() => handleFavoriteClick(fav)} className="text-[10px] bg-yellow-50 text-slate-600 border border-yellow-200 px-2 py-1 rounded-lg hover:bg-yellow-100 flex items-center gap-1 transition shadow-sm whitespace-nowrap"><Star className="w-3 h-3 fill-yellow-400 text-yellow-500"/> <span className="font-bold">{fav.alias}</span></button>))}</div></div> )}
                    {personalFavs.length > 0 && <div className="flex flex-wrap gap-2"><span className="text-[9px] text-slate-500 w-full font-bold">Ubicaciones favoritas:</span>{personalFavs.map((f,i) => <button type="button" key={i} onClick={() => handleFavoriteClick(f)} className="text-[10px] px-2 py-1 bg-orange-50 border border-orange-200 rounded text-orange-800">★ {f.alias || f.assignedTo || f.address}</button>)}</div>}
                </div>
            )}
        </div>
    );
};

const EmployeeSearch = ({ employees, value, onSelect, placeholder }) => {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    useEffect(() => { setQuery(value || ''); }, [value]);
    const filtered = employees.filter(e => e.assignedTo?.toLowerCase().includes(query.toLowerCase()) || e.address?.toLowerCase().includes(query.toLowerCase()));

    return (
        <div className="relative w-full">
            <div className="flex items-center absolute left-3 top-2.5 text-orange-500"><Search className="w-4 h-4"/></div>
            <input type="text" className="w-full bg-white border border-slate-300 rounded-lg p-2 pl-9 text-xs font-bold text-slate-800 outline-none focus:border-orange-400 shadow-sm" placeholder={placeholder} value={query} onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 200)} />
            {open && query && (
                <div className="absolute z-[100] w-full mt-1 bg-white border border-slate-200 shadow-xl max-h-40 overflow-y-auto rounded-lg">
                    {filtered.length === 0 ? <p className="p-2 text-xs text-slate-400">Sin resultados</p> : filtered.map((emp, i) => (
                        <div key={i} className="p-2 border-b border-slate-50 hover:bg-orange-50 cursor-pointer transition" onClick={() => { setQuery(''); onSelect(emp); setOpen(false); }}>
                            <p className="text-xs font-black text-slate-700">{emp.assignedTo}</p><p className="text-[9px] text-slate-400 truncate">{emp.address}</p>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}

const InlineSummaryBox = ({ distance, duration, eta, color = "slate", showEta }) => {
    if (!distance) return null;
    const bgClass = color === 'red' ? 'bg-red-50/80 border-red-200 text-red-800' : 'bg-slate-50/80 border-slate-200 text-slate-800';
    const iconClass = color === 'red' ? 'text-red-500' : 'text-slate-500';
    return (
        <div className="pl-[52px] mt-3 relative animate-in fade-in slide-in-from-top-2 duration-300">
            <div className={`w-full p-2.5 border rounded-lg shadow-sm flex items-center justify-between text-xs font-bold ${bgClass}`}>
                <div className="flex gap-4"><span className="flex items-center gap-1.5"><Navigation className={`w-4 h-4 ${iconClass}`}/> {distance} km</span><span className="flex items-center gap-1.5"><Clock className={`w-4 h-4 ${iconClass}`}/> {duration} min</span></div>
                {showEta && eta && <span className="flex items-center gap-1.5 text-orange-600"><Zap className="w-4 h-4 text-orange-500"/> LLEGADA: {eta}</span>}
            </div>
        </div>
    );
};

const getMarkerLabel = (index) => String.fromCharCode(65 + index);
const PREVIEW_COLORS = ['#f97316', '#3b82f6', '#22c55e', '#a855f7', '#ef4444', '#06b6d4', '#eab308', '#ec4899'];
const comparePeopleAZ = (a, b) => String(a?.assignedTo || a?.name || '').localeCompare(String(b?.assignedTo || b?.name || ''), 'es', { sensitivity: 'base' });

const normalizeRosterIdentity = (value = '') => String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('es');

const buildCanonicalClientRoster = (clientObj) => {
    const users = Array.isArray(clientObj?.users) ? clientObj.users : [];
    const locations = Array.isArray(clientObj?.locations) ? clientObj.locations : [];
    const seenUsers = new Set();
    const roster = [];

    users.forEach((user) => {
        const userName = String(user?.name || '').trim();
        const userKey = normalizeRosterIdentity(userName);
        if (!userKey || seenUsers.has(userKey)) return;
        seenUsers.add(userKey);

        const userAddress = String(
            user?.address ||
            user?.domicilio ||
            user?.direccion ||
            ''
        ).trim();
        const userAddressKey = normalizeRosterIdentity(userAddress);

        const byAddress = userAddressKey
            ? locations.find(location =>
                normalizeRosterIdentity(location?.address) === userAddressKey
              )
            : null;

        const byAssignedTo = locations.find(location =>
            normalizeRosterIdentity(location?.assignedTo) === userKey
        ) || null;

        const matchedLocation = user?.homeSource==='profile' ? null : (byAddress || byAssignedTo);

        const finalAddress = String(
            matchedLocation?.address ||
            userAddress ||
            ''
        ).trim();

        const lat = matchedLocation?.lat ?? user?.lat ?? null;
        const lon = matchedLocation?.lon ?? matchedLocation?.lng ?? user?.lon ?? user?.lng ?? null;
        const lng = matchedLocation?.lng ?? matchedLocation?.lon ?? user?.lng ?? user?.lon ?? null;

        roster.push({
            ...(matchedLocation || {}),
            assignedTo: userName,
            address: finalAddress,
            lat,
            lon,
            lng,
            included: false,
            entrada: user?.entrada ?? '',
            salida: user?.salida ?? '',
            phone: normalizeContactPhone(
                user?.phone,
                user?.telefono,
                user?.whatsapp,
                user?.mobile,
                user?.celular,
                matchedLocation?.phone
            ),
            rosterUserKey: userKey
        });
    });

    return roster.sort(comparePeopleAZ);
};


// FUNCIONES MATEMÁTICAS DE DISTANCIA
const getDistance = (p1, p2) => {
    const R = 6371; const dLat = (p2.lat - p1.lat) * Math.PI / 180; const dLon = (p2.lng - p1.lng) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(p1.lat * Math.PI / 180) * Math.cos(p2.lat * Math.PI / 180) * Math.sin(dLon/2) * Math.sin(dLon/2);
    return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
};

const getPlanSortTimestamp = (route) => {
    if (String(route?.serviceType || '').toLowerCase().includes('prioritario')) {
        return new Date(route?.createdDate || 0).getTime() || Date.now();
    }
    const date = String(route?.scheduledDate || route?.finalDate || '').trim();
    const time = String(route?.startTime || route?.pickupTime || route?.scheduledTime || '00:00').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const normalized = /^\d{1,2}:\d{2}$/.test(time)
            ? `${time.split(':')[0].padStart(2, '0')}:${time.split(':')[1]}`
            : '00:00';
        const parsed = new Date(`${date}T${normalized}:00`).getTime();
        if (Number.isFinite(parsed)) return parsed;
    }
    return new Date(route?.createdDate || 0).getTime() || 0;
};

const buildImmutableOriginalPlan = ({ routeInfo, startPoint, waypoints, endPoint, createdAt }) => ({
    version: 1,
    createdAt,
    geometry: Array.isArray(routeInfo?.geometry) ? routeInfo.geometry : [],
    totalDistance: routeInfo?.totalDistance ?? null,
    totalDuration: routeInfo?.totalDuration ?? null,
    segments: Array.isArray(routeInfo?.segments) ? routeInfo.segments : [],
    start: startPoint?.address || '',
    startCoords: startPoint ? { lat: startPoint.lat, lng: startPoint.lng } : null,
    waypoints: (waypoints || []).map(item => item?.address || ''),
    waypointsData: (waypoints || []).map(item => ({
        address: item?.address || '',
        lat: item?.lat ?? null,
        lng: item?.lng ?? item?.lon ?? null
    })),
    end: endPoint?.address || '',
    endCoords: endPoint ? { lat: endPoint.lat, lng: endPoint.lng } : null
});

export default function Planificacion({currentUser}={}) {
  const dispatcherUid=currentUser?.secureDispatcher===true?currentUser.id:null;
  const manualSavingRef=useRef(false);
  const [manualSaving,setManualSaving]=useState(false);
  const [showModal, setShowModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [routeToAssign, setRouteToAssign] = useState(null);
  const [quickDriverTarget, setQuickDriverTarget] = useState(null);
  const [operationalWorkbook, setOperationalWorkbook] = useState(null);
  const aiGeocodeCache = useRef(new Map());
  const [temporaryDriverSuggestions, setTemporaryDriverSuggestions] = useState([]);

  const { isLoaded } = useJsApiLoader({ id: 'google-map-script', googleMapsApiKey: GOOGLE_MAPS_API_KEY, libraries, language: 'es' });
  const mapRef = useRef(null);
  const previewMapRef = useRef(null);
  const carpoolRoutingRequestRef = useRef(0);
  const [localMapCenter, setLocalMapCenter] = useState(centerMX);

  useEffect(() => {
      if (!('geolocation' in navigator)) return undefined;
      navigator.geolocation.getCurrentPosition(
          position => setLocalMapCenter({ lat: position.coords.latitude, lng: position.coords.longitude }),
          () => {
              try {
                  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
                  if (/Bogota|Colombia/i.test(timezone)) setLocalMapCenter({ lat: 4.7110, lng: -74.0721 });
              } catch (_) {}
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 }
      );
      return undefined;
  }, []);

  const [availableDrivers, setAvailableDrivers] = useState([]);
  const [availableClients, setAvailableClients] = useState([]);
  const [routesList, setRoutesList] = useState([]);
  const [programSync,setProgramSync]=useState('loading');
  const editBaseline=useRef('');
  const [planDriverSearch, setPlanDriverSearch] = useState('');
  const [planDriverFilter, setPlanDriverFilter] = useState('');
  const [planDateFilter, setPlanDateFilter] = useState('');
  const [planTimeFrom, setPlanTimeFrom] = useState('');
  const [planTimeTo, setPlanTimeTo] = useState('');

  const [viewRoute, setViewRoute] = useState(null);
  const [manualNoticeDirection,setManualNoticeDirection]=useState('Ida');
  const [newRoute, setNewRoute] = useState({ client: '', requestUser: '', driver: '', driverId: '', status: 'Pendiente', serviceType: 'Programado', scheduledDate: '', scheduledTime: '' });
  const [selectedClientData, setSelectedClientData] = useState(null);

  const [startPoint, setStartPoint] = useState({ address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' });
  const [endPoint, setEndPoint] = useState({ address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' });
  const [waypoints, setWaypoints] = useState([]);

  const [routeInfo, setRouteInfo] = useState({ totalDistance: 0, totalDuration: 0, segments: [], geometry: [] });
  const [calculatedEtas, setCalculatedEtas] = useState([]);
  const [startTimeDisplay, setStartTimeDisplay] = useState('');
  const [isLoadingRoute, setIsLoadingRoute] = useState(false);

  // === ESTADOS MÓDULO CARPOOLING INTELIGENTE (WIZARD) ===
  const [showCarpoolModal, setShowCarpoolModal] = useState(false);
  const [showCorporatePlanner,setShowCorporatePlanner] = useState(false);
  const [showCarpoolExcel,setShowCarpoolExcel] = useState(false);
  const [corporateFuelSettings,setCorporateFuelSettings] = useState({efficiency:'',price:''});
  const [carpoolStep, setCarpoolStep] = useState(1);
  const [employeeRoster, setEmployeeRoster] = useState([]);
  const [rosterSearch, setRosterSearch] = useState('');

  const [carpoolGroups, setCarpoolGroups] = useState([]);


  const [dispatchingGroups, setDispatchingGroups] = useState(false);
  const [previewGroupId, setPreviewGroupId] = useState('all');
  const [fetchingRealRoutes, setFetchingRealRoutes] = useState(false);
  const [globalCarpool, setGlobalCarpool] = useState({ mode: 'Ida' });

  // === SERVICIO OCASIONAL / CENTRO DE ACOPIO ===
  const [walkUpMode, setWalkUpMode] = useState(false);
  const [walkUpPassengers, setWalkUpPassengers] = useState([{ name: '', phone: '' }]);
  const [walkUpPricing, setWalkUpPricing] = useState(() => createWalkUpPricingDefaults());
  const [editingPlannedRouteId, setEditingPlannedRouteId] = useState(null);

  const isProgramado = newRoute.serviceType === 'Programado';

  useEffect(() => {
      if (!walkUpMode || !startPoint?.lat || !startPoint?.lng) return;

      const detectedCountry = getCountryFromPoint(startPoint);
      if (!detectedCountry) return;
      const defaults = createWalkUpPricingDefaults(detectedCountry);

      setWalkUpPricing(prev => {
          if (String(prev.quotedTotal || '').trim()) return prev;
          if (prev.currency === defaults.currency) return prev;
          return {
              ...prev,
              ...defaults
          };
      });
  }, [walkUpMode, startPoint?.lat, startPoint?.lng]);

  useEffect(() => {
      if(isLoaded && mapRef.current) {
          const bounds = new window.google.maps.LatLngBounds();
          let hasPoints = false;
          if (viewRoute?.technicalData?.geometry) { viewRoute.technicalData.geometry.forEach(coord => bounds.extend(coord)); hasPoints = true; }
          else {
              if (startPoint?.lat) { bounds.extend(startPoint); hasPoints = true; }
              if (endPoint?.lat) { bounds.extend(endPoint); hasPoints = true; }
              waypoints.forEach(wp => { if(wp.lat && wp.lng) { bounds.extend(wp); hasPoints = true; } });
              if (routeInfo.geometry.length > 0) { routeInfo.geometry.forEach(coord => bounds.extend(coord)); hasPoints = true; }
          }
          if (hasPoints) mapRef.current.fitBounds(bounds);
      }
  }, [startPoint, endPoint, waypoints, routeInfo, viewRoute, isLoaded]);

  useEffect(() => {
    const u1 = onSnapshot(collection(db, "conductores"), (s) => setAvailableDrivers(s.docs.map(d => ({id: d.id, ...d.data()})).sort(comparePeopleAZ)));
    const u2 = onSnapshot(collection(db, "clientes"), (s) => setAvailableClients(s.docs.map(d => ({id: d.id, ...d.data()})).sort(comparePeopleAZ)));
    const u3 = onSnapshot(collection(db,"rutas"),{includeMetadataChanges:true},s=>{
      setRoutesList(s.docs.map(d=>({...d.data(),id:d.id})));
      setProgramSync(s.metadata.hasPendingWrites?'pending':s.metadata.fromCache?'cache':'live');
    },error=>{console.error('Programación sin sincronización',error);setProgramSync('error');});
    return () => { u1(); u2(); u3(); };
  }, []);

  const handleClientChange = (e) => {
      const clientObj = availableClients.find(c => c.name === e.target.value);
      setSelectedClientData(clientObj || null);
      setNewRoute({ ...newRoute, client: e.target.value, requestUser: '' });
  };
  const handleDriverChange = (e) => {
    const driverName = e.target.value; const selectedDriver = availableDrivers.find(d => d.name === driverName);
    if (selectedDriver) setNewRoute({ ...newRoute, driver: driverName, driverId: selectedDriver.id }); else setNewRoute({ ...newRoute, driver: '', driverId: '' });
  };
  const getFilteredFavorites = () => {
      if (!selectedClientData?.locations) return [];
      return selectedClientData.locations.filter(loc => {
          if (!loc.assignedTo || loc.assignedTo === 'General') return true;
          if (newRoute.requestUser && loc.assignedTo === newRoute.requestUser) return true;
          return false;
      });
  };

  const handlePassengerSelectForPoint = (pointType, waypointIndex, empObj) => {
    if (!empObj) {
        if (pointType === 'start') setStartPoint({ address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' });
        if (pointType === 'end') setEndPoint({ address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' });
        if (pointType === 'waypoint') { const w = [...waypoints]; w[waypointIndex] = { address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' }; setWaypoints(w); }
        return;
    }
    const newPointData = {
        address: empObj.address,
        lat: parseFloat(empObj.lat),
        lng: parseFloat(empObj.lon || empObj.lng),
        contact: empObj.assignedTo,
        passengerName: empObj.assignedTo,
        phone: getClientUserPhone(selectedClientData, empObj.assignedTo, empObj.phone)
    };
    if (pointType === 'start') setStartPoint(newPointData);
    else if (pointType === 'end') setEndPoint(newPointData);
    else if (pointType === 'waypoint') { const updatedWaypoints = [...waypoints]; updatedWaypoints[waypointIndex] = newPointData; setWaypoints(updatedWaypoints); }
  };

  useEffect(() => { if (startPoint?.address && endPoint?.address) calculateRoute(); }, [startPoint?.address, endPoint?.address, waypoints]);

  const toGoogleRouteLocation = (point) => {
      if (!point) return null;
      const address = String(point.address || '').trim();
      if (address.length >= 6) return address;
      const lat = Number(point.lat);
      const lng = Number(point.lng ?? point.lon);
      return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  };

  const requestGoogleDrivingRoute = async (points, {optimizeWaypoints=false}={}) => {
      if (!isLoaded || !window.google?.maps?.DirectionsService) throw new Error('Google Maps todavía no está listo.');
      const valid = points.filter(Boolean).map(point => ({ source: point, location: toGoogleRouteLocation(point) })).filter(item => item.location);
      if (valid.length < 2) return null;

      const service = new window.google.maps.DirectionsService();
      const result = await new Promise((resolve, reject) => {
          service.route({
              origin: valid[0].location,
              destination: valid[valid.length - 1].location,
              waypoints: valid.slice(1, -1).map(item => ({ location: item.location, stopover: true })),
              optimizeWaypoints: optimizeWaypoints === true,
              travelMode: window.google.maps.TravelMode.DRIVING,
              provideRouteAlternatives: valid.length === 2,
              drivingOptions: {
                  departureTime: new Date(),
                  trafficModel: window.google.maps.TrafficModel?.BEST_GUESS || 'bestguess'
              }
          }, (response, status) => {
              if (status === window.google.maps.DirectionsStatus.OK && response?.routes?.[0]) resolve(response);
              else reject(new Error(`Google Directions: ${status}`));
          });
      });

      const route = [...result.routes].sort((a, b) => {
          const distanceA = (a.legs || []).reduce((sum, leg) => sum + (Number(leg.distance?.value) || 0), 0);
          const distanceB = (b.legs || []).reduce((sum, leg) => sum + (Number(leg.distance?.value) || 0), 0);
          return distanceA - distanceB;
      })[0];
      const legs = route.legs || [];
      const geometry = [];
      legs.forEach(leg => (leg.steps || []).forEach(step => (step.path || []).forEach(point => {
          const lat = typeof point.lat === 'function' ? point.lat() : point.lat;
          const lng = typeof point.lng === 'function' ? point.lng() : point.lng;
          if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) geometry.push({ lat: Number(lat), lng: Number(lng) });
      })));

      const segments = legs.map(leg => ({
          distance: ((Number(leg.distance?.value) || 0) / 1000).toFixed(1),
          duration: Math.round((Number(leg.duration_in_traffic?.value || leg.duration?.value) || 0) / 60)
      }));
      const totalMeters = legs.reduce((sum, leg) => sum + (Number(leg.distance?.value) || 0), 0);
      const totalSeconds = legs.reduce((sum, leg) => sum + (Number(leg.duration_in_traffic?.value || leg.duration?.value) || 0), 0);
      const routedStopLocations = [];
      if (legs[0]?.start_location) routedStopLocations.push({ lat: legs[0].start_location.lat(), lng: legs[0].start_location.lng() });
      legs.forEach(leg => {
          if (leg?.end_location) routedStopLocations.push({ lat: leg.end_location.lat(), lng: leg.end_location.lng() });
      });

      return {
          geometry,
          segments,
          totalDistance: (totalMeters / 1000).toFixed(1),
          totalDuration: Math.round(totalSeconds / 60),
          routedStopLocations,
          // Google devuelve el orden de los waypoints intermedios realmente
          // optimizados; sin este mapeo las horas y pasajeros se desalinearían.
          waypointOrder:Array.isArray(route.waypoint_order)?route.waypoint_order:[]
      };
  };

  const calculateRoute = async () => {
      setIsLoadingRoute(true);
      try {
          const result = await requestGoogleDrivingRoute([startPoint, ...waypoints, endPoint]);
          if (!result) {
              setRouteInfo({ totalDistance: 0, totalDuration: 0, segments: [], geometry: [] });
              return;
          }
          setRouteInfo({
              totalDistance: result.totalDistance,
              totalDuration: result.totalDuration,
              segments: result.segments,
              geometry: result.geometry,
              routedStopLocations: result.routedStopLocations
          });
      } catch (error) {
          console.error('No se pudo calcular la ruta con Google:', error);
          setRouteInfo({ totalDistance: 0, totalDuration: 0, segments: [], geometry: [] });
      } finally { setIsLoadingRoute(false); }
  };

  useEffect(() => {
      let baseDateObj = new Date();
      if (isProgramado && newRoute.scheduledTime) { const [hours, minutes] = newRoute.scheduledTime.split(':'); baseDateObj.setHours(parseInt(hours, 10), parseInt(minutes, 10), 0); }
      setStartTimeDisplay(baseDateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      if (routeInfo.segments && routeInfo.segments.length > 0) {
          let currentEta = new Date(baseDateObj); const etas = [];
          routeInfo.segments.forEach(seg => { currentEta = new Date(currentEta.getTime() + (seg.duration || 0) * 60000); etas.push(currentEta.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })); });
          setCalculatedEtas(etas);
      } else { setCalculatedEtas([]); }
  }, [routeInfo, isProgramado, newRoute.scheduledTime]);

  const addWaypoint = () => setWaypoints([...waypoints, { address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' }]);
  const removeWaypoint = (i) => setWaypoints(waypoints.filter((_, idx) => idx !== i));
  const updateWaypoint = (i, item) => { const w = [...waypoints]; w[i] = item; setWaypoints(w); };

  const resetManualRouteForm = () => {
      setShowModal(false);
      setEditingPlannedRouteId(null);
      setWalkUpMode(false);
      setWalkUpPassengers([{ name: '', phone: '' }]);
      setWalkUpPricing(createWalkUpPricingDefaults());
      setManualNoticeDirection('Ida');
      setNewRoute({ client: '', requestUser: '', driver: '', driverId: '', status: 'Pendiente', serviceType: 'Programado', scheduledDate: '', scheduledTime: '' });
      setStartPoint({ address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' });
      setEndPoint({ address: '', lat: null, lng: null, contact: '', passengerName: '', phone: '' });
      setWaypoints([]);
      setRouteInfo({ totalDistance: 0, totalDuration: 0, segments: [], geometry: [] });
      setSelectedClientData(null);
  };

  const handleSaveRoute = async () => {
      const validWalkUpPassengers = walkUpPassengers
          .map(item => ({ name: String(item.name || '').trim(), phone: normalizeContactPhone(item.phone) }))
          .filter(item => item.name);

      if ((!newRoute.client && !walkUpMode) || !startPoint?.address || !endPoint?.address) {
          return alert(walkUpMode
              ? "Faltan datos obligatorios (Origen y Destino)."
              : "Faltan datos obligatorios (Empresa, Origen, Destino)."
          );
      }

      if (walkUpMode && validWalkUpPassengers.length === 0) {
          return alert("Agrega al menos un pasajero para el servicio ocasional.");
      }

      if (walkUpMode && validWalkUpPassengers.length > 4) {
          return alert("El servicio ocasional admite máximo 4 pasajeros por unidad.");
      }

      const quotedTotal = Number(walkUpPricing.quotedTotal);
      if (walkUpMode && (!Number.isFinite(quotedTotal) || quotedTotal <= 0)) {
          return alert("Define la cotización inicial del servicio.");
      }

      if (walkUpMode && walkUpPricing.recalculateAtEnd) {
          const rateValues = [
              walkUpPricing.baseFare,
              walkUpPricing.perKm,
              walkUpPricing.perMinute,
              walkUpPricing.serviceFee,
              walkUpPricing.minimumFare
          ].map(value => Number(value) || 0);
          if (rateValues.every(value => value <= 0)) {
              return alert("Para recalcular al final, define las tarifas aplicables a la moneda seleccionada.");
          }
      }

      const nowIso = new Date().toISOString();
      const today = nowIso.split('T')[0];
      const serviceCountry = getCountryFromPoint(startPoint) || getCountryFromTimezone();
      const countryPricing = getPricingDefaultsForCountry(serviceCountry);
      const serviceCurrency = String(countryPricing.currency || 'MXN').toUpperCase();
      const existingRoute = editingPlannedRouteId
          ? routesList.find(item => item.id === editingPlannedRouteId)
          : null;

      if (editingPlannedRouteId && !existingRoute) return alert('La ruta ya no está disponible. No se guardó otra ruta.');
      const occasionalSchedule = validWalkUpPassengers.map((passenger, index) => ({
          stopIndex: 0,
          passengerName: passenger.name,
          phone: passenger.phone,
          contactPhone: passenger.phone,
          pickupTime: newRoute.scheduledTime || '',
          seat: index + 1
      }));

      const startContact = walkUpMode
          ? validWalkUpPassengers.map(item => item.name).join(', ')
          : (startPoint.contact || '');

      const startCoordsSave = {
          lat: startPoint.lat,
          lng: startPoint.lng,
          contact: startContact,
          passengerName: walkUpMode
              ? (validWalkUpPassengers.length === 1 ? validWalkUpPassengers[0].name : startContact)
              : (startPoint.passengerName || startPoint.contact || ''),
          phone: walkUpMode && validWalkUpPassengers.length === 1
              ? validWalkUpPassengers[0].phone
              : normalizeContactPhone(startPoint.phone),
          contactPhone: walkUpMode && validWalkUpPassengers.length === 1
              ? validWalkUpPassengers[0].phone
              : normalizeContactPhone(startPoint.phone)
      };

      if (walkUpMode) {
          startCoordsSave.passengersSchedule = occasionalSchedule;
          startCoordsSave.pickupTime = newRoute.scheduledTime || '';
      } else if (Array.isArray(existingRoute?.startCoords?.passengersSchedule)) {
          startCoordsSave.passengersSchedule = existingRoute.startCoords.passengersSchedule;
          startCoordsSave.sharedMeetingPoint = existingRoute.startCoords.sharedMeetingPoint === true;
          startCoordsSave.pickupTime = existingRoute.startCoords.pickupTime || newRoute.scheduledTime || '';
      }

      const technicalData = {
          ...(existingRoute?.technicalData || {}),
          ...routeInfo,
          routingProvider: 'google-directions'
      };

      const immutablePlan = existingRoute?.originalPlan || (
          existingRoute
              ? {
                  version: 1,
                  createdAt: existingRoute.createdDate || nowIso,
                  geometry: Array.isArray(existingRoute.technicalData?.geometry) ? existingRoute.technicalData.geometry : [],
                  totalDistance: existingRoute.technicalData?.totalDistance ?? null,
                  totalDuration: existingRoute.technicalData?.totalDuration ?? null,
                  segments: Array.isArray(existingRoute.technicalData?.segments) ? existingRoute.technicalData.segments : [],
                  start: existingRoute.start || '',
                  startCoords: existingRoute.startCoords ? {
                      lat: existingRoute.startCoords.lat ?? null,
                      lng: existingRoute.startCoords.lng ?? existingRoute.startCoords.lon ?? null
                  } : null,
                  waypoints: existingRoute.waypoints || [],
                  waypointsData: (existingRoute.waypointsData || []).map(item => ({
                      address: item.address || '',
                      lat: item.lat ?? null,
                      lng: item.lng ?? item.lon ?? null
                  })),
                  end: existingRoute.end || '',
                  endCoords: existingRoute.endCoords ? {
                      lat: existingRoute.endCoords.lat ?? null,
                      lng: existingRoute.endCoords.lng ?? existingRoute.endCoords.lon ?? null
                  } : null
              }
              : buildImmutableOriginalPlan({
                  routeInfo,
                  startPoint,
                  waypoints,
                  endPoint,
                  createdAt: nowIso
              })
      );

      const rutaSave = {
          ...newRoute,
          client: walkUpMode ? (newRoute.client || 'Servicio ocasional') : newRoute.client,
          clientId: walkUpMode?'':(selectedClientData?.id||existingRoute?.clientId||''),
          driver: newRoute.driver,
          driverId: newRoute.driverId,
          driverQuickRegistration: Boolean(availableDrivers.find(d => d.id === newRoute.driverId)?.quickRegistration),
          status: existingRoute?.status || (newRoute.driver ? 'Aceptada' : 'Pendiente'),
          start: startPoint.address,
          end: endPoint.address,
          tripSource: 'dispatcher',
          createdBy: 'dispatcher',
          serviceCountry,
          serviceCurrency,
          currency: existingRoute?.currency || serviceCurrency,
          chat: existingRoute?.chat || [],
          startCoords: startCoordsSave,
          endCoords: {
              lat: endPoint.lat,
              lng: endPoint.lng,
              contact: endPoint.contact || (walkUpMode ? 'Destino del servicio' : ''),
              passengerName: endPoint.passengerName || endPoint.contact || '',
              phone: normalizeContactPhone(endPoint.phone),
              contactPhone: normalizeContactPhone(endPoint.phone)
          },
          waypointsData: waypoints.map(w => ({
              address: w.address,
              lat: w.lat,
              lng: w.lng,
              contact: w.contact || '',
              passengerName: w.passengerName || w.contact || '',
              phone: normalizeContactPhone(w.phone),
              contactPhone: normalizeContactPhone(w.phone),
              ...(Array.isArray(w.passengersSchedule) ? { passengersSchedule: w.passengersSchedule } : {})
          })),
          waypoints: waypoints.map(w => w.address),
          technicalData,
          originalPlan: immutablePlan,
          finalDate: isProgramado ? newRoute.scheduledDate : today,
          createdDate: existingRoute?.createdDate || nowIso,
          updatedAt: nowIso
      };

      // New scheduled manual routes use the same notice schema as cuadrillas.
      // Preserve past plans and do not send new-service notices when editing.
      if (!existingRoute && !walkUpMode && isProgramado) {
          rutaSave.tripDirection=manualNoticeDirection;
          rutaSave.startTime=newRoute.scheduledTime;
          rutaSave.passengerSchedule=manualNoticePassengers({
              company:selectedClientData,start:startPoint,waypoints,end:endPoint,
              direction:manualNoticeDirection,time:newRoute.scheduledTime,segments:routeInfo.segments
          });
          if(newRoute.driverId){
              rutaSave.ofertaPara=newRoute.driverId;
              rutaSave.ofertaNombre=newRoute.driver;
              rutaSave.ofertaEstado='Pendiente';
              rutaSave.ofertaTiempo=Date.now();
              rutaSave.assignmentRequestedAt=nowIso;
          }
      }
      if (!walkUpMode && Array.isArray(existingRoute?.endCoords?.passengersSchedule)) {
          rutaSave.endCoords.passengersSchedule = existingRoute.endCoords.passengersSchedule;
          rutaSave.endCoords.sharedMeetingPoint = existingRoute.endCoords.sharedMeetingPoint === true;
      }

      if (walkUpMode) {
          rutaSave.serviceModel = 'walk_up';
          rutaSave.serviceType = newRoute.serviceType || 'Prioritario';
          rutaSave.passengerSchedule = occasionalSchedule;
          rutaSave.pricingVisibility = 'visible';
          rutaSave.showPricingDuringTrip = true;
          rutaSave.pricingPolicy = 'dispatcher_visible_quote';
          rutaSave.currency = String(walkUpPricing.currency || serviceCurrency).toUpperCase();
          rutaSave.serviceCurrency = rutaSave.currency;
          rutaSave.recalculateAtEnd = Boolean(walkUpPricing.recalculateAtEnd);
          rutaSave.pricingMode = walkUpPricing.recalculateAtEnd ? 'quoted_then_recalculate' : 'fixed_quote';
          rutaSave.pricing = {
              ...(existingRoute?.pricing || {}),
              currency: rutaSave.currency,
              quotedTotal,
              initialQuote: quotedTotal,
              estimatedTotal: quotedTotal,
              total: quotedTotal,
              fixedQuote: !walkUpPricing.recalculateAtEnd,
              recalculateAtEnd: Boolean(walkUpPricing.recalculateAtEnd),
              baseFare: Number(walkUpPricing.baseFare) || 0,
              perKm: Number(walkUpPricing.perKm) || 0,
              perMinute: Number(walkUpPricing.perMinute) || 0,
              serviceFee: Number(walkUpPricing.serviceFee) || 0,
              minimumFare: Number(walkUpPricing.minimumFare) || 0,
              quoteSource: 'dispatcher_walk_up',
              quotedAt: existingRoute?.pricing?.quotedAt || nowIso,
              updatedAt: nowIso
          };
      } else {
          rutaSave.pricingVisibility = existingRoute?.pricingVisibility || 'hidden_during_trip';
          rutaSave.showPricingDuringTrip = existingRoute?.showPricingDuringTrip ?? false;
          rutaSave.pricingPolicy = existingRoute?.pricingPolicy || 'dispatcher_hidden_during_trip';
      }

      if(manualSavingRef.current)return;
      manualSavingRef.current=true;setManualSaving(true);
      try {
          if (editingPlannedRouteId && existingRoute) {
              if (!['Pendiente', 'Aceptada'].includes(existingRoute.status)) {
                  return alert("Solo se pueden modificar rutas que aún no han iniciado.");
              }

              const revision = {
                  changedAt: nowIso,
                  previousTechnicalData: existingRoute.technicalData || null,
                  previousStart: existingRoute.start || '',
                  previousEnd: existingRoute.end || '',
                  previousWaypoints: existingRoute.waypoints || [],
                  previousScheduledDate: existingRoute.scheduledDate || '',
                  previousScheduledTime: existingRoute.scheduledTime || ''
              };

              rutaSave.planRevisions = [...(existingRoute.planRevisions || []), revision];
              rutaSave.planEditedAt = nowIso;
              rutaSave.planEditCount = Number(existingRoute.planEditCount || 0) + 1;

              // Mantener siempre la primera fotografía del plan, aunque se edite.
              rutaSave.originalPlan = existingRoute.originalPlan || immutablePlan;

              const ref=doc(db,"rutas",editingPlannedRouteId);
              await runTransaction(db,async tx=>{
                  const current=await tx.get(ref);
                  if(!current.exists()||planFingerprint(current.data())!==editBaseline.current)
                      throw new Error('Otro operador cambió esta ruta. Cierra la edición y vuelve a abrirla desde la programación actual; no se sobrescribieron los cambios.');
                  const patch={...rutaSave};
                  delete patch.chat;
                  const compact=prepareRouteForFirestore({...current.data(),...patch},{editing:true,preserveOriginal:Boolean(current.data().originalPlan)});
                  for (const key of Object.keys(patch)) patch[key]=compact[key];
                  tx.update(ref,patch);
              });
              alert("✅ Ruta planeada actualizada. El plan original quedó conservado para auditoría.");
          } else {
              const prepared=prepareRouteForFirestore(rutaSave);
              const created=await addDoc(collection(db, "rutas"), prepared);
              const noticeSummary=!walkUpMode&&isProgramado
                  ? await notifyNewRoutes([{routeId:created.id,route:prepared}],dispatcherUid) : '';
              alert(walkUpMode
                  ? `✅ Servicio ocasional creado. Cotización inicial: ${rutaSave.currency} ${quotedTotal.toFixed(2)}.`
                  : "✅ Ruta creada correctamente."+noticeSummary
              );
          }

          resetManualRouteForm();
      } catch (e) {
          console.error(e);
          alert(e.message || "No se pudo guardar la ruta.");
      }finally{manualSavingRef.current=false;setManualSaving(false);}
  };

  const openEditPlannedRoute = (route, event) => {
      event?.stopPropagation?.();
      if (!route?.id) return;
      if (route.actualStartTimestamp || ['En Ruta', 'Finalizado', 'Completado', 'Cancelado'].includes(route.status)) {
          alert("Solo se pueden editar rutas que todavía no han iniciado.");
          return;
      }

      editBaseline.current=planFingerprint(route);
      setEditingPlannedRouteId(route.id);
      const isWalkUp = route?.serviceModel === 'walk_up';
      setWalkUpMode(isWalkUp);
      setNewRoute({
          client: route.client || '',
          requestUser: route.requestUser || '',
          driver: route.driver || '',
          driverId: route.driverId || '',
          status: route.status || 'Pendiente',
          serviceType: route.serviceType || 'Programado',
          scheduledDate: route.scheduledDate || route.finalDate || '',
          scheduledTime: route.scheduledTime || ''
      });

      const clientObj = availableClients.find(c => c.name === route.client);
      setSelectedClientData(clientObj || null);
      setStartPoint({
          address: route.start || '',
          lat: route.startCoords?.lat ?? null,
          lng: route.startCoords?.lng ?? route.startCoords?.lon ?? null,
          contact: route.startCoords?.contact || '',
          passengerName: route.startCoords?.passengerName || '',
          phone: route.startCoords?.phone || route.startCoords?.contactPhone || ''
      });
      setEndPoint({
          address: route.end || '',
          lat: route.endCoords?.lat ?? null,
          lng: route.endCoords?.lng ?? route.endCoords?.lon ?? null,
          contact: route.endCoords?.contact || '',
          passengerName: route.endCoords?.passengerName || '',
          phone: route.endCoords?.phone || route.endCoords?.contactPhone || ''
      });
      setWaypoints((route.waypointsData || []).map(item => ({
          ...item,
          address: item.address || '',
          lng: item.lng ?? item.lon ?? null
      })));
      setRouteInfo({
          totalDistance: route.technicalData?.totalDistance || 0,
          totalDuration: route.technicalData?.totalDuration || 0,
          segments: route.technicalData?.segments || [],
          geometry: route.technicalData?.geometry || [],
          routedStopLocations: route.technicalData?.routedStopLocations || []
      });

      if (isWalkUp) {
          const passengers = Array.isArray(route.passengerSchedule)
              ? route.passengerSchedule
              : Array.isArray(route.startCoords?.passengersSchedule)
                  ? route.startCoords.passengersSchedule
                  : [];
          setWalkUpPassengers(
              passengers.length
                  ? passengers.slice(0, 4).map(item => ({
                      name: item.passengerName || item.name || '',
                      phone: item.phone || item.contactPhone || ''
                  }))
                  : [{ name: route.startCoords?.passengerName || '', phone: route.startCoords?.phone || '' }]
          );
          const routeCountry = route.serviceCountry || getCountryFromPoint(route.startCoords) || getCountryFromTimezone();
          const routeDefaults = getPricingDefaultsForCountry(routeCountry);
          setWalkUpPricing({
              currency: route.pricing?.currency || route.currency || route.serviceCurrency || routeDefaults.currency,
              quotedTotal: String(route.pricing?.quotedTotal ?? route.pricing?.initialQuote ?? route.pricing?.total ?? ''),
              recalculateAtEnd: route.pricing?.recalculateAtEnd !== false && route.recalculateAtEnd !== false,
              baseFare: String(route.pricing?.baseFare ?? routeDefaults.baseFare),
              perKm: String(route.pricing?.perKm ?? routeDefaults.perKm),
              perMinute: String(route.pricing?.perMinute ?? routeDefaults.perMinute),
              serviceFee: String(route.pricing?.serviceFee ?? routeDefaults.serviceFee),
              minimumFare: String(route.pricing?.minimumFare ?? routeDefaults.minimumFare)
          });
      }

      setShowModal(true);
  };

  // =================================================================================
  // === LÓGICA DEL MÓDULO DE CARPOOLING INTELIGENTE (WIZARD ETAPAS) ===
  // =================================================================================

  const openCarpoolModal = () => {
      setShowCarpoolExcel(false);
      setCorporateFuelSettings({efficiency:'',price:''});
      setShowCarpoolModal(true);
      setCarpoolStep(1);
      setNewRoute({...newRoute, client: '', serviceType: 'Programado', scheduledDate: ''});
      setCarpoolGroups([]);
      setEmployeeRoster([]);
      setRosterSearch('');
      setPreviewGroupId('all');
      setGlobalCarpool({ mode: 'Ida' });
      setSelectedClientData(null);
  };

  const openPreparedCorporatePlan = ({client,date,mode,groups,fuelEfficiency,fuelPrice}) => {
      if(!client||!groups?.length)return;
      setSelectedClientData(client);
      setNewRoute(prev=>({...prev,client:client.name,serviceType:'Programado',scheduledDate:date,driver:'',driverId:''}));
      setGlobalCarpool({mode});
      setEmployeeRoster(groups.flatMap(group=>group.employees.map(employee=>({...employee,included:true}))));
      setCarpoolGroups(groups);
      setCarpoolStep(2);
      setShowCarpoolExcel(false);
      setCorporateFuelSettings({efficiency:fuelEfficiency,price:fuelPrice});
      setPreviewGroupId('all');
      setShowCorporatePlanner(false);
      setShowCarpoolModal(true);
      // Evita usar estado React anterior (empresa o sentido equivocado).
      fetchRealRoutesForGroups(groups,{client,mode});
  };

  const handleCarpoolClientChange = (e) => {
      const clientName = e.target.value;
      setNewRoute({ ...newRoute, client: clientName });

      const clientObj = availableClients.find(c => c.name === clientName);
      setSelectedClientData(clientObj || null);
      setCarpoolGroups([]);
      setRosterSearch('');

      if (!clientObj) {
          setEmployeeRoster([]);
          return;
      }

      // La identidad del pasajero nace de USERS.
      // LOCATIONS sólo aporta la ubicación de esa misma persona.
      setEmployeeRoster(buildCanonicalClientRoster(clientObj));
  };


  const normalizeAiValue = (value = '') => String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLocaleLowerCase('es');

  const geocodeAiAddress = async (address) => {
      const clean = String(address || '').trim();
      if (!clean || !isLoaded || !window.google?.maps?.Geocoder) return null;
      const key = clean.toLocaleLowerCase('es');
      if (aiGeocodeCache.current.has(key)) return aiGeocodeCache.current.get(key);
      const pending = new Promise(resolve => {
          const geocoder = new window.google.maps.Geocoder();
          const attempt = (tries = 0) => {
              geocoder.geocode({ address: clean, region: 'MX' }, (results, status) => {
                  if (status === 'OVER_QUERY_LIMIT' && tries < 2) {
                      setTimeout(() => attempt(tries + 1), (tries + 1) * 650);
                      return;
                  }
                  if (status !== 'OK' || !results?.[0]?.geometry?.location) return resolve(null);
                  const location = results[0].geometry.location;
                  resolve({
                      address: results[0].formatted_address || clean,
                      lat: location.lat(),
                      lng: location.lng()
                  });
              });
          };
          attempt();
      });
      aiGeocodeCache.current.set(key, pending);
      const found = await pending;
      if (!found) aiGeocodeCache.current.delete(key);
      return found;
  };

  const applyAiScheduleToCarpool = async ({ clientName, date, mode, rows = [] }) => {
      const clientObj = availableClients.find(client => normalizeAiValue(client?.name) === normalizeAiValue(clientName));
      if (!clientObj) throw new Error('No se encontró la empresa seleccionada en TripLogix.');
      if (!Array.isArray(rows) || rows.length === 0) throw new Error('La IA no devolvió personas para programar.');

      const prepared = [];
      const missing = [];
      let geocoded = 0;
      const seenNames = new Map();

      for (const row of rows) {
          const personName = String(row?.name || '').trim();
          const normalizedName = normalizeAiValue(personName);
          if (!normalizedName) continue;
          const serviceIdentity = [String(row.time || '').trim(), normalizeAiValue(row.route),
            normalizeAiValue(row.meetingPointAddress || row.address), String(row.order || '').trim()].join('|');
          if (seenNames.has(normalizedName)) {
              if (seenNames.get(normalizedName) === serviceIdentity) continue;
              throw new Error('Hay más de un servicio de este sentido para ' + personName +
                  '. Selecciona una sola fila en el importador antes de crear las rutas.');
          }
          seenNames.set(normalizedName, serviceIdentity);

          const userData = (clientObj.users || []).find(user => normalizeAiValue(user?.name) === normalizedName) || {};
          const homeSavedLocation = (clientObj.locations || []).find(location => normalizeAiValue(location?.assignedTo) === normalizedName) || null;
          const homeUserAddress = String(userData?.address || userData?.domicilio || userData?.direccion || '').trim();

          const aiMeetingPointLabel = String(row?.meetingPoint || '').trim();
          const aiMeetingPointAddress = String(row?.meetingPointAddress || '').trim();
          // Nunca convertir "PROGRAMAR RUTA A PUNTO DE ENCUENTRO" en un
          // pin de Google Maps ni reemplazarlo silenciosamente por su casa.
          if ((row?.requiresMeetingPoint === true && !aiMeetingPointAddress) ||
              isMeetingInstruction(aiMeetingPointAddress)) {
              missing.push(personName + ' (falta dirección del punto de encuentro)');
              continue;
          }
          const normalizedMeetingLabel = normalizeAiValue(aiMeetingPointLabel);
          const normalizedMeetingAddress = normalizeAiValue(aiMeetingPointAddress);

          const configuredMeetingLocation = aiMeetingPointLabel
              ? (clientObj.locations || []).find(location => {
                  const aliases = [location?.alias, location?.name, location?.assignedTo, location?.address]
                      .map(normalizeAiValue)
                      .filter(Boolean);
                  return aliases.some(value =>
                      value === normalizedMeetingLabel ||
                      (normalizedMeetingLabel.length >= 5 && (value.includes(normalizedMeetingLabel) || normalizedMeetingLabel.includes(value))) ||
                      (normalizedMeetingAddress && value === normalizedMeetingAddress)
                  );
              }) || null
              : null;

          const sourceAddressAuthoritative =
              row?.sourceAddressAuthoritative === true &&
              Boolean(aiMeetingPointAddress);
          const sourceUsesIntermediate = row?.sourceUsesIntermediate === true;
          const hasExplicitMeetingPoint = Boolean(aiMeetingPointLabel || aiMeetingPointAddress);

          const savedLocation = sourceAddressAuthoritative
              ? null
              : (hasExplicitMeetingPoint ? configuredMeetingLocation : homeSavedLocation);

          const rawAddress = sourceAddressAuthoritative
              ? aiMeetingPointAddress
              : (hasExplicitMeetingPoint
                  ? (configuredMeetingLocation?.address || aiMeetingPointAddress || row?.address || homeUserAddress || '')
                  : (homeSavedLocation?.address || row?.address || homeUserAddress || ''));

          let lat = savedLocation?.lat === null || savedLocation?.lat === undefined || savedLocation?.lat === ''
              ? NaN : Number(savedLocation.lat);
          const savedLng = savedLocation?.lng ?? savedLocation?.lon;
          let lng = savedLng === null || savedLng === undefined || savedLng === '' ? NaN : Number(savedLng);
          let finalAddress = rawAddress;

          if ((!Number.isFinite(lat) || !Number.isFinite(lng)) && rawAddress) {
              const geocodedPoint = await geocodeAiAddress(rawAddress);
              if (geocodedPoint) {
                  lat = geocodedPoint.lat;
                  lng = geocodedPoint.lng;
                  finalAddress = geocodedPoint.address;
                  geocoded += 1;
              }
          }

          if (!Number.isFinite(lat) || !Number.isFinite(lng) || !finalAddress) {
              missing.push(personName + (finalAddress ? ' (revisar ubicación)' : ' (sin domicilio)'));
          }

          const officialTime = String(row?.time || '').trim();
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(officialTime)) {
              throw new Error('Falta la hora oficial del servicio para ' + personName + '. Selecciona la hora en el importador.');
          }
          prepared.push({
              ...(savedLocation || {}),
              assignedTo: personName,
              address: finalAddress,
              lat: Number.isFinite(lat) ? lat : null,
              lon: Number.isFinite(lng) ? lng : null,
              lng: Number.isFinite(lng) ? lng : null,
              phone: normalizeContactPhone(row?.phone, userData?.phone, userData?.telefono, userData?.whatsapp, savedLocation?.phone),
              entrada: mode === 'Ida' ? (officialTime || userData?.entrada || '08:00') : (userData?.entrada || '08:00'),
              salida: mode === 'Regreso' ? (officialTime || userData?.salida || '17:00') : (userData?.salida || '17:00'),
              included: true,
              aiImported: true,
              aiReferenceTime: row?.referenceTime || '',
              aiRoute: row?.route || '',
              aiOrder: Number(row?.order) || 0,
              aiDriver: row?.driver || '',
              aiOriginalAddress: String(row?.address || '').trim(),
              aiSourceAddressAuthoritative: sourceAddressAuthoritative,
              aiSourceUsesIntermediate: sourceUsesIntermediate,
              aiMeetingPointLabel,
              aiMeetingPointAddress: sourceAddressAuthoritative
                  ? aiMeetingPointAddress
                  : (configuredMeetingLocation?.address || aiMeetingPointAddress || ''),
              aiMeetingPointKey: sourceUsesIntermediate && aiMeetingPointAddress
                  ? normalizeAiValue(aiMeetingPointAddress)
                  : (aiMeetingPointLabel
                      ? normalizeAiValue(configuredMeetingLocation?.alias || configuredMeetingLocation?.address || aiMeetingPointLabel)
                      : '')
          });
      }

      if (!prepared.length) throw new Error('No fue posible preparar ningún pasajero de la programación.');
      const validPrepared=prepared.filter(item => Number.isFinite(item.lat) &&
          Number.isFinite(item.lng) && String(item.address||'').trim());
      if(!validPrepared.length)throw new Error(
          'Google Maps no pudo validar la ubicación de ningún pasajero. Revisa las direcciones y vuelve a intentar; ninguna ruta fue alterada.'
      );
      if(missing.length>0){
          const sample=missing.slice(0,10).join(', ') +
              (missing.length>10 ? ' y '+(missing.length-10)+' más' : '');
          const proceed=window.confirm(
              'Google Maps no pudo localizar a '+missing.length+' pasajeros: '+sample+
              '. ¿Continuar ÚNICAMENTE con los '+validPrepared.length+
              ' que sí tienen ubicación validada? Los demás NO serán programados ni eliminados. '+
              'Pulsa Cancelar si prefieres corregir los domicilios antes de continuar.'
          );
          if(!proceed)throw new Error('No se generaron rutas. Corrige las direcciones pendientes y repite la importación.');
      }

      setSelectedClientData(clientObj);
      setNewRoute(prev => ({
          ...prev,
          client: clientObj.name,
          requestUser: '',
          serviceType: 'Programado',
          scheduledDate: date || prev.scheduledDate
      }));
      setGlobalCarpool({ mode: mode === 'Regreso' ? 'Regreso' : 'Ida' });
      setEmployeeRoster(validPrepared.sort((a, b) => {
          const routeA = normalizeAiValue(a?.aiRoute);
          const routeB = normalizeAiValue(b?.aiRoute);
          if (routeA !== routeB) return routeA.localeCompare(routeB, 'es');
          const orderA = Number(a?.aiOrder) || Number.MAX_SAFE_INTEGER;
          const orderB = Number(b?.aiOrder) || Number.MAX_SAFE_INTEGER;
          if (orderA !== orderB) return orderA - orderB;
          return comparePeopleAZ(a, b);
      }));
      setCarpoolGroups([]);
      setRosterSearch('');
      setPreviewGroupId('all');
      setCarpoolStep(1);
      setShowCarpoolModal(true);

      return { matched: validPrepared.length, geocoded, missing };
  };

  const updateRosterItem = (originalIndex, field, value) => {
      setEmployeeRoster(prev => {
          const newRoster = [...prev];
          newRoster[originalIndex][field] = value;
          return newRoster;
      });
  };

  // --- CALCULAR RUTAS VEHICULARES CON GOOGLE DIRECTIONS ---
  // Soporta varios puntos compartidos dentro de la misma unidad.
  const fetchRealRoutesForGroups = async (groups, options={}) => {
      const requestId = ++carpoolRoutingRequestRef.current;
      setFetchingRealRoutes(true);
      const client=options.client||selectedClientData;
      const mode=options.mode||globalCarpool.mode;
      const oficina = client?.locations?.find(l => l.assignedTo === 'General');
      let updatedGroups = [...groups];

      try {
          for (let i = 0; i < updatedGroups.length; i++) {
              if (requestId !== carpoolRoutingRequestRef.current) return;

              const g = updatedGroups[i];
              const passengerStops = buildPassengerStopsForGroup(g);
              const points = [];
              const optimize = g.generatedFromWeeklySchedule === true &&
                  (g.pickupMode === 'home' || g.pickupMode === 'scheduled') && passengerStops.length > 1 && oficina;
              const orderedByProximity = optimize
                  ? [...passengerStops].sort((a,b)=>haversineKm(b,oficina)-haversineKm(a,oficina))
                  : passengerStops;
              // ENTRADA: domicilio exterior como origen y empresa como final.
              // SALIDA: empresa como origen y domicilio exterior como final.
              // Google Maps optimiza los puntos interiores y devuelve waypoint_order.
              if (mode === 'Ida') {
                  orderedByProximity.forEach(stop => points.push(stop));
                  if (oficina) points.push(oficina);
              } else {
                  if (oficina) points.push(oficina);
                  if (optimize) {
                      orderedByProximity.slice(1).forEach(stop=>points.push(stop));
                      points.push(orderedByProximity[0]);
                  } else passengerStops.forEach(stop => points.push(stop));
              }

              if (points.length < 2) {
                  updatedGroups[i] = {
                      ...g,
                      routeGeometry: [],
                      routeSegments: [],
                      routedStopLocations: [],
                      passengerStops,
                      totalDistanceKm: null,
                      totalDurationMins: null
                  };
                  continue;
              }

              try {
                  const result = await requestGoogleDrivingRoute(points,{optimizeWaypoints:optimize});
                  if (requestId !== carpoolRoutingRequestRef.current) return;
                  if (!result) continue;

                  let finalStops=passengerStops;
                  if(optimize){
                      const intermediate=points.slice(1,-1);
                      const order=result.waypointOrder.length===intermediate.length
                          ? result.waypointOrder
                          : intermediate.map((_,index)=>index);
                      const orderedPoints=[points[0],...order.map(index=>intermediate[index]),points[points.length-1]];
                      finalStops=orderedPoints.filter(point=>point!==oficina);
                  }
                  updatedGroups[i] = {
                      ...g,
                      employees:optimize?finalStops.flatMap(stop=>stop.employees):g.employees,
                      passengerStops:finalStops,
                      routeGeometry: result.geometry,
                      routeSegments: result.segments,
                      routedStopLocations: result.routedStopLocations,
                      totalDistanceKm: result.totalDistance,
                      totalDurationMins: result.totalDuration,
                      routingProvider: 'google-directions',
                      optimizedWaypointOrder:optimize
                  };
              } catch (routeError) {
                  if (requestId !== carpoolRoutingRequestRef.current) return;
                  console.error('Google Directions Error', routeError);
                  updatedGroups[i] = {
                      ...g,
                      passengerStops,
                      routeGeometry: [],
                      routeSegments: [],
                      routedStopLocations: [],
                      totalDistanceKm: null,
                      totalDurationMins: null
                  };
              }
          }

          if (requestId === carpoolRoutingRequestRef.current) {
              setCarpoolGroups(updatedGroups);
          }
      } finally {
          if (requestId === carpoolRoutingRequestRef.current) {
              setFetchingRealRoutes(false);
          }
      }
  };

  const isEmpInAnyGroup = (name) => { return carpoolGroups.some(g => g.employees.some(e => e.assignedTo === name)); };

  const addEmployeeToGroup = async (groupId, empObj) => {
      if(!empObj) return;
      let newGroups = [];
      setCarpoolGroups(prev => {
          const cleanedGroups = prev.map(g => ({
              ...g,
              employees: g.employees.filter(e => e.assignedTo !== empObj.assignedTo),
              sharedMeetingPoints: (g.sharedMeetingPoints || []).map(point => ({
                  ...point,
                  passengerNames: (point.passengerNames || []).filter(name => name !== empObj.assignedTo)
              }))
          }));
          newGroups = cleanedGroups.map(g => {
              if (g.id === groupId) {
                  if (g.employees.length >= 4) { alert("El vehículo ya está lleno."); return g; }
                  return { ...g, employees: [...g.employees, empObj] };
              }
              return g;
          });
          return newGroups;
      });
      setTimeout(() => fetchRealRoutesForGroups(newGroups), 100);
  };

  const handleGenerateStep2 = () => {
      if(!selectedClientData) return alert("Selecciona una empresa primero.");
      const mode = globalCarpool.mode;

      const activeEmps = employeeRoster
          .filter(emp => emp.included)
          .map(({ rosterUserKey, ...employee }) => employee);

      if(activeEmps.length === 0) return alert("No hay empleados seleccionados para planificar.");
      const invalidTimes=activeEmps.filter(emp=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(mode==='Ida'?emp.entrada:emp.salida));
      if(invalidTimes.length)return alert('Falta la hora del sentido seleccionado para: '+invalidTimes.map(e=>e.assignedTo).join(', ')+'. Corrige o desmarca esos pasajeros antes de continuar.');

      const duplicateNames = new Map();
      activeEmps.forEach(employee => {
          const key = normalizeRosterIdentity(employee?.assignedTo);
          if (key) duplicateNames.set(key, (duplicateNames.get(key) || 0) + 1);
      });

      if ([...duplicateNames.values()].some(count => count > 1)) {
          return alert(
              "TripLogix detectó pasajeros duplicados antes de crear el Carpooling. " +
              "No se generó ninguna ruta."
          );
      }

      const incomplete = activeEmps.filter(employee => {
          const rawLat = employee?.lat;
           const rawLng = employee?.lng ?? employee?.lon;
           const lat = rawLat === null || rawLat === undefined || rawLat === '' ? NaN : Number(rawLat);
           const lng = rawLng === null || rawLng === undefined || rawLng === '' ? NaN : Number(rawLng);
          return (
              !String(employee?.assignedTo || '').trim() ||
              !String(employee?.address || '').trim() ||
              !Number.isFinite(lat) ||
              !Number.isFinite(lng)
          );
      });

      if (incomplete.length > 0) {
          const names = incomplete
              .map(employee => employee?.assignedTo || 'Pasajero sin nombre')
              .join(', ');

          return alert(
              "No se generó ninguna ruta porque faltan datos de ubicación válidos para: " +
              names +
              ". La programación actual se conserva sin cambios."
          );
      }

      const oficina = selectedClientData.locations.find(l => l.assignedTo === 'General');
      if(!oficina || !oficina.lat) return alert("La empresa no tiene una ubicación 'General' configurada.");
      const ofiCoords = { lat: parseFloat(oficina.lat), lng: parseFloat(oficina.lon || oficina.lng) };

      let newGroups = [];
      let groupIdx = 0;
      const driverWarnings = new Set();

      const getOfficialTime = (emp) => mode === 'Ida'
          ? emp.entrada
          : emp.salida;

      const resolveAiDriver = (employees, routeLabel = '') => {
          const sourceNames = [...new Set(
              employees
                  .map(emp => String(emp?.aiDriver || '').trim())
                  .filter(Boolean)
          )];
          if (sourceNames.length === 0) return { driverId: '', driverName: '' };

          if (sourceNames.length > 1) {
              driverWarnings.add((routeLabel ? 'Ruta ' + routeLabel + ': ' : '') + 'el archivo contiene más de un conductor (' + sourceNames.join(', ') + '). Se usará el primero y conviene revisar.');
          }

          const sourceName = sourceNames[0];
          const target = normalizeAiValue(sourceName);
          const exact = availableDrivers.find(driver => normalizeAiValue(driver?.name) === target);
          const partial = availableDrivers.filter(driver => {
              const normalized = normalizeAiValue(driver?.name);
              return normalized && target && (normalized.includes(target) || target.includes(normalized));
          });
          const matched = exact || (partial.length === 1 ? partial[0] : null);

          if (!matched) {
              driverWarnings.add((routeLabel ? 'Ruta ' + routeLabel + ': ' : '') + 'no encontré en Conductores a "' + sourceName + '". El nombre se conservó, pero debes seleccionarlo manualmente.');
          }

          return {
              driverId: matched?.id || '',
              driverName: matched?.name || sourceName
          };
      };

      const createGroup = ({ employees, tKey, routeLabel = '', preserveSourceOrder = false }) => {
          const groupId = `group_${groupIdx++}`;
          let orderedEmployees = [...employees];

          if (preserveSourceOrder) {
              orderedEmployees.sort((a, b) => {
                  const orderA = Number(a?.aiOrder) || Number.MAX_SAFE_INTEGER;
                  const orderB = Number(b?.aiOrder) || Number.MAX_SAFE_INTEGER;
                  if (orderA !== orderB) return orderA - orderB;
                  return comparePeopleAZ(a, b);
              });
          } else if (mode === 'Regreso') {
              orderedEmployees.sort((a, b) => {
                  const distA = Math.pow(parseFloat(a.lat) - ofiCoords.lat, 2) + Math.pow(parseFloat(a.lon || a.lng) - ofiCoords.lng, 2);
                  const distB = Math.pow(parseFloat(b.lat) - ofiCoords.lat, 2) + Math.pow(parseFloat(b.lon || b.lng) - ofiCoords.lng, 2);
                  return distA - distB;
              });
          }

          // Una ruta explícita de archivo conserva puntos individuales y no fuerza
          // punto compartido: el archivo manda sobre la optimización automática.
          let isShared = false;
          if (!routeLabel && !orderedEmployees.some(emp => emp?.aiImported)) {
              const hourStr = tKey ? tKey.split(':')[0] : '8';
              const hour = parseInt(hourStr, 10) || 8;
              if (mode === 'Ida' && hour >= 7) isShared = true;
              if (mode === 'Regreso' && hour < 20) isShared = true;
          }

          const driver = resolveAiDriver(orderedEmployees, routeLabel);
          return {
              id: groupId,
              employees: orderedEmployees,
              timeKey: tKey,
              driverId: driver.driverId,
              driverName: driver.driverName,
              aiRoute: routeLabel,
              aiImported: orderedEmployees.some(emp => emp?.aiImported),
              preserveAiPassTimes: orderedEmployees.some(emp => emp?.aiImported && String(emp?.aiReferenceTime || '').trim()),
              sharedMeetingPoint: { active: false, address: '', lat: null, lng: null },
              pickupMode: 'home',
               singleMeetingPoint: { address:'',lat:null,lng:null },
               sharedMeetingPoints: [],
              routeGeometry: [],
              routeSegments: [],
              totalDistanceKm: null,
              totalDurationMins: null
          };
      };

      // A) RUTAS EXPLÍCITAS DE GEMINI/ARCHIVO: no se mezclan ni se reoptimizan.
      const routedEmployees = activeEmps.filter(emp => String(emp?.aiRoute || '').trim());
      const automaticEmployees = activeEmps.filter(emp => !String(emp?.aiRoute || '').trim());
      const explicitBuckets = new Map();

      routedEmployees.forEach(emp => {
          const routeLabel = String(emp.aiRoute).trim();
          const tKey = getOfficialTime(emp);
          const key = normalizeAiValue(routeLabel) + '|' + tKey;
          if (!explicitBuckets.has(key)) explicitBuckets.set(key, { routeLabel, tKey, employees: [] });
          explicitBuckets.get(key).employees.push(emp);
      });

      explicitBuckets.forEach(bucket => {
          const pending = [...bucket.employees].sort((a, b) => {
              const orderA = Number(a?.aiOrder) || Number.MAX_SAFE_INTEGER;
              const orderB = Number(b?.aiOrder) || Number.MAX_SAFE_INTEGER;
              return orderA - orderB;
          });
          while (pending.length > 0) {
              newGroups.push(createGroup({
                  employees: pending.splice(0, 4),
                  tKey: bucket.tKey,
                  routeLabel: bucket.routeLabel,
                  preserveSourceOrder: true
              }));
          }
      });

      // B) PERSONAS SIN RUTA EXPLÍCITA: conservan la optimización automática existente.
      // Agrupar por turno y conductor elegido en D; para quienes no indican
      // conductor se conserva el agrupamiento geográfico existente.
      const timeBuckets = bucketByTimeAndDriver(automaticEmployees, getOfficialTime, normalizeAiValue);
      timeBuckets.forEach(({ tKey, employees }) => {
          let unassignedValid = employees.filter(e => e.lat);
          const invalidEmps = employees.filter(e => !e.lat);

          while(unassignedValid.length > 0) {
              let currentGrp = [];
              unassignedValid.sort((a,b) => {
                  const distA = Math.pow(parseFloat(a.lat) - ofiCoords.lat, 2) + Math.pow(parseFloat(a.lon||a.lng) - ofiCoords.lng, 2);
                  const distB = Math.pow(parseFloat(b.lat) - ofiCoords.lat, 2) + Math.pow(parseFloat(b.lon||b.lng) - ofiCoords.lng, 2);
                  return distB - distA;
              });

              const seed = unassignedValid.shift();
              currentGrp.push(seed);

              while(currentGrp.length < 4 && unassignedValid.length > 0) {
                  unassignedValid.sort((a,b) => {
                      const distA = Math.pow(parseFloat(a.lat) - parseFloat(seed.lat), 2) + Math.pow(parseFloat(a.lon||a.lng) - parseFloat(seed.lon||seed.lng), 2);
                      const distB = Math.pow(parseFloat(b.lat) - parseFloat(seed.lat), 2) + Math.pow(parseFloat(b.lon||b.lng) - parseFloat(seed.lon||seed.lng), 2);
                      return distA - distB;
                  });
                  currentGrp.push(unassignedValid.shift());
              }

              newGroups.push(createGroup({ employees: currentGrp, tKey }));
          }

          while(invalidEmps.length > 0) {
              newGroups.push(createGroup({
                  employees: invalidEmps.splice(0, 4),
                  tKey,
                  preserveSourceOrder: true
              }));
          }
      });

      if (newGroups.length === 0) return alert("No fue posible generar grupos para la programación.");

      setCarpoolGroups(newGroups);
      setCarpoolStep(2);
      fetchRealRoutesForGroups(newGroups);

      if (driverWarnings.size > 0) {
          setTimeout(() => alert('Gemini respetó las rutas del archivo, pero revisa conductor:\n\n' + [...driverWarnings].join('\n')), 180);
      }
  };

  const removeEmployeeFromGroup = (groupId, empIndex) => {
      let newGroups = [];
      setCarpoolGroups(prev => {
          newGroups = prev.map(g => {
              if (g.id === groupId) {
                  const newEmp = [...g.employees];
                  const removed = newEmp[empIndex];
                  newEmp.splice(empIndex, 1);
                  return {
                      ...g,
                      employees: newEmp,
                      sharedMeetingPoints: (g.sharedMeetingPoints || []).map(point => ({
                          ...point,
                          passengerNames: (point.passengerNames || []).filter(name => name !== removed?.assignedTo)
                      }))
                  };
              }
              return g;
          });
          return newGroups;
      });
      fetchRealRoutesForGroups(newGroups);
  };

  const reorderEmployeeWithinGroup = (groupId, sourceEmpIndex, targetEmpIndex) => {
      if (sourceEmpIndex === targetEmpIndex || sourceEmpIndex < 0 || targetEmpIndex < 0) return;

      const nextGroups = carpoolGroups.map(group => {
          if (group.id !== groupId) return group;
          const employees = [...group.employees];
          if (sourceEmpIndex >= employees.length || targetEmpIndex >= employees.length) return group;
          const [moved] = employees.splice(sourceEmpIndex, 1);
          employees.splice(targetEmpIndex, 0, moved);
          return { ...group, employees };
      });

      carpoolRoutingRequestRef.current += 1;
      setCarpoolGroups(nextGroups);
      setTimeout(() => fetchRealRoutesForGroups(nextGroups), 80);
  };

  const handleDragStart = (e, groupId, empIndex) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('sourceGroupId', groupId);
      e.dataTransfer.setData('sourceEmpIndex', empIndex.toString());
  };

  const handleDrop = (e, targetGroupId, targetEmpIndex) => {
      e.preventDefault();
      const sourceGroupId = e.dataTransfer.getData('sourceGroupId');
      const sourceEmpIndex = parseInt(e.dataTransfer.getData('sourceEmpIndex'), 10);

      let resultedGroups = [];

      if (sourceGroupId === targetGroupId) {
          reorderEmployeeWithinGroup(targetGroupId, sourceEmpIndex, targetEmpIndex);
          return;
      } else {
          setCarpoolGroups(prev => {
              const newGroups = [...prev];
              const sIdx = newGroups.findIndex(g => g.id === sourceGroupId);
              const tIdx = newGroups.findIndex(g => g.id === targetGroupId);
              if (newGroups[tIdx].employees.length >= 4) { alert("Este grupo ya está lleno"); resultedGroups = newGroups; return prev; }
              const sEmps = [...newGroups[sIdx].employees];
              const [moved] = sEmps.splice(sourceEmpIndex, 1);
              const tEmps = [...newGroups[tIdx].employees];
              tEmps.splice(targetEmpIndex, 0, moved);
              newGroups[sIdx] = {
                  ...newGroups[sIdx],
                  employees: sEmps,
                  sharedMeetingPoints: (newGroups[sIdx].sharedMeetingPoints || []).map(point => ({
                      ...point,
                      passengerNames: (point.passengerNames || []).filter(name => name !== moved?.assignedTo)
                  }))
              };
              newGroups[tIdx] = { ...newGroups[tIdx], employees: tEmps };
              resultedGroups = newGroups; return newGroups;
          });
      }
      setTimeout(() => fetchRealRoutesForGroups(resultedGroups), 100);
  };

  const setGroupDriver = (groupId, driverId) => {
      const driver = availableDrivers.find(d => d.id === driverId);
      setCarpoolGroups(prev => prev.map(g => g.id === groupId ? { ...g, driverId, driverName: driver?.name || '' } : g));
  };

  const refreshGroupsAfterChange = (nextGroups) => {
      // Invalida las rutas anteriores para no guardar geometría obsoleta.
      carpoolRoutingRequestRef.current += 1;
      const cleared = nextGroups.map(g => ({...g,routeGeometry:[],routeSegments:[],
          routedStopLocations:[],totalDurationMins:null,totalDistanceKm:null}));
      setCarpoolGroups(cleared);
      setFetchingRealRoutes(true);
      setTimeout(() => fetchRealRoutesForGroups(cleared), 80);
  };

  const dropImportedPassTimes = group => ({...group,preserveAiPassTimes:false,
      employees:group.employees.map(e => ({...e,aiReferenceTime:''}))});

  const setGroupPickupMode = (groupId, pickupMode) => {
      if (!['home','meeting','multiple','scheduled'].includes(pickupMode)) return;
       if(pickupMode==='scheduled'&&!carpoolGroups.some(g=>g.id===groupId&&g.generatedFromWeeklySchedule))return;
      refreshGroupsAfterChange(carpoolGroups.map(g => g.id === groupId ? dropImportedPassTimes({...g,pickupMode}) : g));
  };
  const setGroupSingleMeetingPoint = (groupId, loc) => {
      refreshGroupsAfterChange(carpoolGroups.map(g => g.id === groupId ? dropImportedPassTimes({...g,
          singleMeetingPoint:{address:loc.address,lat:Number(loc.lat),lng:Number(loc.lng ?? loc.lon)}}) : g));
  };
  const setGroupEmployeeHome = (groupId, name, loc) => {
      refreshGroupsAfterChange(carpoolGroups.map(g => g.id !== groupId ? g : dropImportedPassTimes({...g,
          employees:g.employees.map(e => e.assignedTo !== name ? e : ({
              ...e,
              ...(g.generatedFromWeeklySchedule
                  ? {homeAddress:loc.address,homeLat:Number(loc.lat),
                     homeLng:Number(loc.lng??loc.lon),homeLon:Number(loc.lng??loc.lon)}
                  : {address:loc.address,lat:Number(loc.lat),lng:Number(loc.lng??loc.lon),
                     lon:Number(loc.lng??loc.lon)}),
              aiMeetingPointKey:'',aiMeetingPointLabel:'',aiMeetingPointAddress:''}))
      })));
  };

  const setGroupTypedAddress = (groupId, address, passengerName = '') => {
      // El texto todavía no tiene coordenadas. Se prohíbe reutilizar
      // geometría anterior hasta elegir un resultado preciso de Google.
      carpoolRoutingRequestRef.current += 1;
      setFetchingRealRoutes(false);
      setCarpoolGroups(prev => prev.map(g => {
          if (g.id !== groupId) return g;
          const clear = {routeGeometry:[],routeSegments:[],routedStopLocations:[],totalDurationMins:null,totalDistanceKm:null};
          if (!passengerName) return {...g,...clear,singleMeetingPoint:{address,lat:null,lng:null}};
          return {...g,...clear,employees:g.employees.map(e => e.assignedTo === passengerName
              ? {...e,...(g.generatedFromWeeklySchedule&&g.pickupMode==='home'
                ? {homeAddress:address,homeLat:null,homeLng:null,homeLon:null}
                : {address,lat:null,lng:null,lon:null})} : e)};
      }));
  };

  const addGroupMeetingPoint = (groupId) => {
      const nextGroups = carpoolGroups.map(group => {
          if (group.id !== groupId) return group;
          const current = Array.isArray(group.sharedMeetingPoints) ? group.sharedMeetingPoints : [];
          if (current.length >= 4) {
              alert("Puedes configurar hasta 4 puntos de reunión por unidad.");
              return group;
          }
          return {
              ...group,
              sharedMeetingPoints: [
                  ...current,
                  {
                      id: `meeting_${group.id}_${Date.now()}`,
                      active: true,
                      address: '',
                      lat: null,
                      lng: null,
                      passengerNames: []
                  }
              ]
          };
      });
      setCarpoolGroups(nextGroups);
  };

  const updateGroupMeetingPoint = (groupId, meetingId, updates, recalculate = false) => {
      const nextGroups = carpoolGroups.map(group => {
          if (group.id !== groupId) return group;
          return {
              ...group,
              sharedMeetingPoints: (group.sharedMeetingPoints || []).map(point =>
                  point.id === meetingId ? { ...point, ...updates } : point
              )
          };
      });
      if (recalculate) refreshGroupsAfterChange(nextGroups);
      else setCarpoolGroups(nextGroups);
  };

  const removeGroupMeetingPoint = (groupId, meetingId) => {
      const nextGroups = carpoolGroups.map(group =>
          group.id === groupId
              ? {
                  ...group,
                  sharedMeetingPoints: (group.sharedMeetingPoints || []).filter(point => point.id !== meetingId)
              }
              : group
      );
      refreshGroupsAfterChange(nextGroups);
  };

  const toggleMeetingPassenger = (groupId, meetingId, employeeName) => {
      const nextGroups = carpoolGroups.map(group => {
          if (group.id !== groupId) return group;

          const currentMeeting = (group.sharedMeetingPoints || [])
              .find(item => item.id === meetingId);
          const wasAssignedHere = Boolean(
              currentMeeting?.passengerNames?.includes(employeeName)
          );

          // Primero quita al pasajero de cualquier punto compartido del mismo vehículo.
          const cleared = (group.sharedMeetingPoints || []).map(point => ({
              ...point,
              passengerNames: (point.passengerNames || [])
                  .filter(name => name !== employeeName)
          }));

          return {
              ...group,
              sharedMeetingPoints: cleared.map(point => {
                  if (point.id !== meetingId) return point;
                  return {
                      ...point,
                      passengerNames: wasAssignedHere
                          ? point.passengerNames
                          : [...(point.passengerNames || []), employeeName]
                  };
              })
          };
      });

      refreshGroupsAfterChange(nextGroups);
  };

  useEffect(() => {
      if(isLoaded && previewMapRef.current && carpoolGroups.length > 0 && selectedClientData) {
          const bounds = new window.google.maps.LatLngBounds();
          const oficina = selectedClientData.locations.find(loc => loc.assignedTo === 'General');
          let pointCount = 0;

          const extendPoint = (point) => {
              const lat = Number(point?.lat);
              const lng = Number(point?.lng ?? point?.lon);
              if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
              bounds.extend({ lat, lng });
              pointCount += 1;
          };

          extendPoint(oficina);

          carpoolGroups.forEach(group => {
              if (previewGroupId !== 'all' && previewGroupId !== group.id) return;
              buildPassengerStopsForGroup(group).forEach(extendPoint);
          });

          if (pointCount === 1 && oficina) {
              previewMapRef.current.panTo({
                  lat: Number(oficina.lat),
                  lng: Number(oficina.lng ?? oficina.lon)
              });
              previewMapRef.current.setZoom(14);
              return;
          }

          if (pointCount > 1) {
              previewMapRef.current.fitBounds(bounds, 60);
              if (window.google?.maps?.event?.addListenerOnce) {
                  window.google.maps.event.addListenerOnce(previewMapRef.current, 'idle', () => {
                      const zoom = Number(previewMapRef.current?.getZoom?.());
                      if (Number.isFinite(zoom) && zoom > 15) {
                          previewMapRef.current.setZoom(15);
                      }
                  });
              }
          }
      }
  }, [previewGroupId, carpoolGroups, selectedClientData, isLoaded]);

  const handleConfirmAndDispatch = async () => {
      if (dispatchingGroups || fetchingRealRoutes) return;

      if(!newRoute.client || !newRoute.scheduledDate) return alert("Falta configurar Empresa y Fecha.");
      const oficina = selectedClientData?.locations.find(loc => loc.assignedTo === 'General');
      if(!oficina) return alert("Esta empresa no tiene configurada la Sede 'General'.");
      const validGroups = carpoolGroups.filter(g => g.employees.length > 0);
      if(validGroups.length === 0) return alert("No hay grupos para programar.");

      for (const group of validGroups) {
          if(!group.driverId) return alert("⚠️ Todos los grupos deben tener un conductor asignado.");
          if (!Array.isArray(group.routeGeometry) || group.routeGeometry.length < 2 ||
              !Array.isArray(group.routeSegments) || !group.routeSegments.length ||
              !Number.isFinite(Number(group.totalDurationMins))) {
              return alert("⚠️ Google Maps no ha confirmado un recorrido vial para una de las unidades. Recalcula la ruta antes de guardar; no se crearán trayectos en línea recta.");
          }

          const stopsForValidation=buildPassengerStopsForGroup(group);
           const mappedPassengers=stopsForValidation.flatMap(stop=>stop.employees);
           if(mappedPassengers.length!==group.employees.length ||
               new Set(mappedPassengers.map(e=>e.assignedTo)).size!==group.employees.length){
               return alert('⚠️ Hay personas sin ubicación válida en esta cuadrilla. Revisa los domicilios y puntos intermedios antes de crear rutas.');
           }
          for (const point of getGroupMeetingPoints(group)) {
              if (!point.address || isMeetingInstruction(point.address) || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng ?? point.lon))) {
                  return alert("⚠️ Hay un punto de reunión sin ubicación válida.");
              }
              if (!Array.isArray(point.passengerNames) || point.passengerNames.length === 0) {
                  return alert("⚠️ Asigna al menos un pasajero a cada punto de reunión.");
              }
          }
      }

      setDispatchingGroups(true);
      try {
          const createdRouteIds = [];
          const preparedTrips = [];
          for (const g of validGroups) {
              const passengerStops = buildPassengerStopsForGroup(g);
              if (!passengerStops.length) {
                  throw new Error(`La unidad de ${g.driverName || 'conductor'} no tiene puntos válidos.`);
              }

              const resolveEmployeePhone = (employee) =>
                  getClientUserPhone(selectedClientData, employee?.assignedTo, employee?.phone);

              const hasSharedStops = passengerStops.some(stop => stop.employees.length > 1 || stop.stopType === 'shared_meeting');

              const preserveAiPassTimes = Boolean(
                  g.preserveAiPassTimes ||
                  g.employees.some(employee => employee?.aiImported && String(employee?.aiReferenceTime || '').trim())
              );
              const effectivePickupBufferMins = preserveAiPassTimes ? 0 : PASSENGER_PICKUP_BUFFER_MINS;

              const timePlan = buildCarpoolTimePlan({
                  timeKey: g.timeKey,
                  totalDurationMins: g.totalDurationMins,
                  routeSegments: g.routeSegments || [],
                  mode: globalCarpool.mode,
                  passengerCount: g.employees.length,
                  isShared: hasSharedStops,
                  passengerBufferMins: effectivePickupBufferMins
              });

              const routePoints = globalCarpool.mode === 'Ida'
                  ? [...passengerStops, {
                      stopType: 'office',
                      address: oficina.address,
                      lat: Number(oficina.lat),
                      lng: Number(oficina.lng ?? oficina.lon),
                      employees: []
                  }]
                  : [{
                      stopType: 'office',
                      address: oficina.address,
                      lat: Number(oficina.lat),
                      lng: Number(oficina.lng ?? oficina.lon),
                      // En SALIDAS todos los pasajeros se validan primero en la empresa.
                      // El conductor decide quién realmente abordó antes de visitar domicilios.
                      employees: passengerStops.flatMap(stop => stop.employees || [])
                  }, ...passengerStops];

              const routedPointAt = (index, fallback) => {
                  const point = g.routedStopLocations?.[index];
                  if (
                      point &&
                      Number.isFinite(Number(point.lat)) &&
                      Number.isFinite(Number(point.lng))
                  ) {
                      return { lat: Number(point.lat), lng: Number(point.lng) };
                  }
                  return {
                      lat: Number(fallback?.lat),
                      lng: Number(fallback?.lng ?? fallback?.lon)
                  };
              };

              // Hora por punto. Cada punto recibe una hora calculada según los
              // segmentos de Google; no repetimos la misma hora para todos.
              const pickupTimeByPassenger = new Map();
              const dropoffTimeByPassenger = new Map();
              const pointTimeByRouteIndex = new Map();

              if (globalCarpool.mode === 'Ida') {
                  const targetArrival = parseTimeKeyToDate(timePlan.targetFinalArrivalTime || g.timeKey);
                  let backwardsCursor = new Date(targetArrival);

                  for (let stopIndex = passengerStops.length - 1; stopIndex >= 0; stopIndex -= 1) {
                      backwardsCursor = addMinutesToDate(
                          backwardsCursor,
                          -safeMinutes(g.routeSegments?.[stopIndex]?.duration)
                      );
                      backwardsCursor = addMinutesToDate(
                          backwardsCursor,
                          -(Math.max(1, passengerStops[stopIndex]?.employees?.length || 1) * effectivePickupBufferMins)
                      );

                      const currentTime = formatHHMM(backwardsCursor);
                      pointTimeByRouteIndex.set(stopIndex, currentTime);
                      passengerStops[stopIndex].employees.forEach(employee => {
                          pickupTimeByPassenger.set(employee.assignedTo, currentTime);
                      });
                  }
              } else {
                  // SALIDA: la empresa es el ORIGEN. Cada pasajero tiene una hora estimada
                  // de DESCARGA distinta a medida que el vehículo avanza por sus puntos.
                  let dropoffCursor = parseTimeKeyToDate(g.timeKey);
                  pointTimeByRouteIndex.set(0, formatHHMM(dropoffCursor));
                  passengerStops.forEach((stop, stopIndex) => {
                      dropoffCursor = addMinutesToDate(
                          dropoffCursor,
                          safeMinutes(g.routeSegments?.[stopIndex]?.duration)
                      );
                      const currentTime = formatHHMM(dropoffCursor);
                      pointTimeByRouteIndex.set(stopIndex + 1, currentTime);
                      stop.employees.forEach(employee => {
                          dropoffTimeByPassenger.set(employee.assignedTo, currentTime);
                      });
                      // Tiempo neto: sin minutos adicionales por descenso.
                      dropoffCursor = addMinutesToDate(dropoffCursor, DROPOFF_BUFFER_MINS);
                  });
              }

              const passengerSchedule = [];
              passengerStops.forEach((stop, stopIndexWithinPassengers) => {
                  const routeStopIndex = globalCarpool.mode === 'Ida'
                      ? stopIndexWithinPassengers
                      : stopIndexWithinPassengers + 1;

                  stop.employees.forEach(employee => {
                      const exactPhone = resolveEmployeePhone(employee);
                      const sourceReferenceTime = String(employee?.aiReferenceTime || '').trim();
                      const calculatedTime = globalCarpool.mode === 'Ida'
                          ? (pickupTimeByPassenger.get(employee.assignedTo) || timePlan.startTime)
                          : (dropoffTimeByPassenger.get(employee.assignedTo) || '');
                      const authoritativeTime = sourceReferenceTime || calculatedTime;

                      passengerSchedule.push({
                          stopIndex: routeStopIndex,
                          passengerName: employee.assignedTo,
                          phone: exactPhone,
                          contactPhone: exactPhone,
                          whatsappOptIn: getClientUserWhatsAppConsent(selectedClientData, employee),
                          stopAddress: stop.address,
                          pickupTime: globalCarpool.mode === 'Ida' ? authoritativeTime : '',
                          dropoffTime: globalCarpool.mode === 'Regreso' ? authoritativeTime : '',
                          plannedTime: authoritativeTime,
                          movementType: globalCarpool.mode === 'Regreso' ? 'dropoff' : 'pickup',
                          bufferMins: sourceReferenceTime ? 0 : (globalCarpool.mode === 'Ida' ? effectivePickupBufferMins : 0),
                          timeSource: sourceReferenceTime ? 'source_file' : 'calculated',
                          sourceRoute: String(employee?.aiRoute || '').trim(),
                          sourceDriver: String(employee?.aiDriver || '').trim(),
                          sourceOrder: Number(employee?.aiOrder) || 0,
                          meetingPointId: stop.stopType === 'shared_meeting' ? stop.id : ''
                      });
                  });
              });

              const authoritativeStartTime = globalCarpool.mode === 'Ida'
                  ? (passengerSchedule.map(item => item.pickupTime).filter(Boolean).sort()[0] || timePlan.startTime)
                  : g.timeKey;

              const buildSavedPoint = (routePoint, routeIndex) => {
                  const snapped = routedPointAt(routeIndex, routePoint);
                  const schedules = (routePoint.employees || []).map(employee => {
                      return passengerSchedule.find(item => item.passengerName === employee.assignedTo);
                  }).filter(Boolean);
                  const contact = (routePoint.employees || []).map(employee => employee.assignedTo).join(', ');

                  const saved = {
                      address: routePoint.address,
                      lat: snapped.lat,
                      lng: snapped.lng,
                      contact: routePoint.stopType === 'office' ? 'Oficina Central' : contact,
                      passengerName: routePoint.stopType === 'office'
                          ? 'Oficina Central'
                          : (routePoint.employees.length === 1 ? routePoint.employees[0].assignedTo : contact),
                      phone: routePoint.employees.length === 1
                          ? resolveEmployeePhone(routePoint.employees[0])
                          : '',
                      contactPhone: routePoint.employees.length === 1
                          ? resolveEmployeePhone(routePoint.employees[0])
                          : '',
                      stopType: routePoint.stopType
                  };

                  const isSalidaOfficeManifest =
                      globalCarpool.mode === 'Regreso' &&
                      routePoint.stopType === 'office' &&
                      schedules.length > 0;

                  if (schedules.length > 1 || routePoint.stopType === 'shared_meeting' || isSalidaOfficeManifest) {
                      saved.passengersSchedule = schedules;
                      if (schedules.length > 1 || routePoint.stopType === 'shared_meeting') {
                          saved.sharedMeetingPoint = true;
                      }
                      if (isSalidaOfficeManifest) {
                          saved.boardingManifest = true;
                          saved.boardingManifestRequired = true;
                      }
                  }

                  const pointPlannedTime = schedules
                      .map(item => item.plannedTime)
                      .filter(Boolean)
                      .sort()[0] || pointTimeByRouteIndex.get(routeIndex) || '';
                  saved.plannedTime = pointPlannedTime;

                  if (globalCarpool.mode === 'Ida' && schedules.length) {
                      saved.pickupTime = schedules
                          .map(item => item.pickupTime)
                          .filter(Boolean)
                          .sort()[0] || timePlan.startTime;
                      saved.pickupBufferMins = schedules.some(item => item.timeSource === 'source_file') ? 0 : effectivePickupBufferMins;
                  }

                  if (globalCarpool.mode === 'Regreso') {
                      if (routePoint.stopType === 'office') {
                          saved.departureTime = g.timeKey;
                          saved.pickupTime = g.timeKey;
                      } else if (schedules.length) {
                          saved.dropoffTime = schedules
                              .map(item => item.dropoffTime)
                              .filter(Boolean)
                              .sort()[0] || pointPlannedTime;
                          saved.movementType = 'dropoff';
                      }
                  }

                  return saved;
              };

              const savedRoutePoints = routePoints.map(buildSavedPoint);
              const startCoordsSave = savedRoutePoints[0];
              const endCoordsSave = savedRoutePoints[savedRoutePoints.length - 1];
              const intermediateSaved = savedRoutePoints.slice(1, -1);

              const finalOperationalArrivalTime = globalCarpool.mode === 'Regreso'
                  ? (endCoordsSave.dropoffTime || endCoordsSave.plannedTime || '')
                  : timePlan.targetFinalArrivalTime;

              if (globalCarpool.mode === 'Ida') {
                  endCoordsSave.targetArrivalTime = timePlan.targetFinalArrivalTime;
                  endCoordsSave.officialScheduledTime = g.timeKey;
                  endCoordsSave.finalEarlyBufferMins = FINAL_DESTINATION_EARLY_MINS;
              } else {
                  endCoordsSave.targetArrivalTime = finalOperationalArrivalTime;
                  endCoordsSave.officialScheduledTime = g.timeKey;
              }

              const createdAt = new Date().toISOString();
              const technicalData = {
                  geometry: g.routeGeometry || [],
                  routingProvider: 'google-directions',
                  segments: g.routeSegments || [],
                  totalDistance: g.totalDistanceKm || null,
                  totalDuration: g.totalDurationMins || 0,
                  totalDurationMins: g.totalDurationMins || 0,
                  routedStopLocations: g.routedStopLocations || [],
                  carpool: {
                      mode: globalCarpool.mode,
                      officialScheduledTime: g.timeKey,
                      startTime: authoritativeStartTime,
                      targetArrivalTime: finalOperationalArrivalTime,
                      estimatedFinalArrivalTime: finalOperationalArrivalTime || timePlan.estimatedFinalArrivalTime,
                      direction: globalCarpool.mode,
                      sourceRoute: g.aiRoute || '',
                      scheduleSource: g.aiImported ? 'gemini' : 'dispatcher',
                      finalEarlyBufferMins: timePlan.finalEarlyBufferMins,
                      passengerBufferMins: timePlan.passengerBufferMins,
                      totalPassengerBufferMins: timePlan.totalPassengerBufferMins,
                      passengerCount: g.employees.length,
                      passengerSchedule,
                      meetingPoints: getGroupMeetingPoints(g).map(point => ({
                          id: point.id,
                          address: point.address,
                          lat: Number(point.lat),
                          lng: Number(point.lng ?? point.lon),
                          passengerNames: point.passengerNames || []
                      }))
                  }
              };

              const originalPlan = {
                  version: 1,
                  createdAt,
                  geometry: [...(g.routeGeometry || [])],
                  totalDistance: g.totalDistanceKm || null,
                  totalDuration: g.totalDurationMins || 0,
                  segments: [...(g.routeSegments || [])],
                  start: startCoordsSave.address,
                  startCoords: { lat: startCoordsSave.lat, lng: startCoordsSave.lng },
                  waypoints: intermediateSaved.map(item => item.address),
                  waypointsData: intermediateSaved.map(item => ({
                      address: item.address,
                      lat: item.lat,
                      lng: item.lng
                  })),
                  end: endCoordsSave.address,
                  endCoords: { lat: endCoordsSave.lat, lng: endCoordsSave.lng }
              };

              const newTrip = {
                  client: newRoute.client,
                  clientId: selectedClientData?.id||'',
                  driver: g.driverName,
                  driverId: g.driverId,
                  driverQuickRegistration: Boolean(availableDrivers.find(d => d.id === g.driverId)?.quickRegistration),
                  status: 'Aceptada',
                  assignmentRequestedAt: createdAt,
                  assignedAt: createdAt,
                  ofertaPara: g.driverId,
                  ofertaNombre: g.driverName,
                  ofertaEstado: 'Pendiente',
                  ofertaTiempo: Date.now(),
                  serviceType: 'Programado',
                  serviceCountry: getCountryFromPoint(startCoordsSave) || getCountryFromTimezone(),
                  serviceCurrency: getPricingDefaultsForCountry(getCountryFromPoint(startCoordsSave) || getCountryFromTimezone()).currency,
                  currency: getPricingDefaultsForCountry(getCountryFromPoint(startCoordsSave) || getCountryFromTimezone()).currency,
                  tripSource: 'dispatcher',
                  createdBy: 'dispatcher',
                  pricingVisibility: 'hidden_during_trip',
                  showPricingDuringTrip: false,
                  pricingPolicy: 'dispatcher_hidden_during_trip',
                  chat: [],
                  scheduledDate: newRoute.scheduledDate,
                  scheduledTime: g.timeKey,
                  startTime: authoritativeStartTime,
                  targetArrivalTime: finalOperationalArrivalTime,
                  officialScheduledTime: g.timeKey,
                  estimatedFinalArrivalTime: finalOperationalArrivalTime || timePlan.estimatedFinalArrivalTime,
                  carpoolMode: globalCarpool.mode,
                  tripDirection: globalCarpool.mode,
                  pickupMode: g.pickupMode || 'home',
                  sourceRoute: g.aiRoute || '',
                  scheduleSource: g.aiImported ? 'gemini' : 'dispatcher',
                  finalEarlyBufferMins: timePlan.finalEarlyBufferMins,
                  passengerBufferMins: timePlan.passengerBufferMins,
                  totalPassengerBufferMins: timePlan.totalPassengerBufferMins,
                  passengerSchedule,
                  start: startCoordsSave.address,
                  startCoords: startCoordsSave,
                  end: endCoordsSave.address,
                  endCoords: endCoordsSave,
                  waypointsData: intermediateSaved,
                  waypoints: intermediateSaved.map(item => item.address),
                  technicalData,
                  originalPlan,
                  finalDate: newRoute.scheduledDate,
                  createdDate: createdAt
              };

              preparedTrips.push(prepareRouteForFirestore(newTrip));
          }
          const notifier=createDispatchNotifier(dispatcherUid);
          for (const prepared of preparedTrips) {
              const created = await addDoc(collection(db, "rutas"), prepared);
              createdRouteIds.push({routeId:created.id,route:prepared});
              await notifier.notify(created.id,prepared);
          }
          const noticeSummary = notifier.summary();
          alert(`✅ ${createdRouteIds.length} rutas de ${globalCarpool.mode} creadas.${noticeSummary}`);
          setShowCarpoolModal(false);
      } catch(e) {
          console.error(e);
          alert(e?.message || "Error al generar las rutas. Las que se guardaron antes del fallo permanecen registradas.");
      } finally { setDispatchingGroups(false); }
  };

  const handleDeleteRoute = async (id, e) => { e.stopPropagation(); if(confirm("¿Eliminar ruta permanentemente?")) { await deleteDoc(doc(db, "rutas", id)); if(viewRoute?.id === id) setViewRoute(null); } };
  const confirmAssignDriver = async () => {
      if (!newRoute.driver) return alert("Selecciona un conductor primero.");
      try {
          const assignedAt = new Date().toISOString();
          await updateDoc(doc(db, "rutas", routeToAssign.id), {
              driver: newRoute.driver,
              driverId: newRoute.driverId,
              driverQuickRegistration: Boolean(availableDrivers.find(d => d.id === newRoute.driverId)?.quickRegistration),
              status: 'Aceptada',
              assignmentRequestedAt: assignedAt,
              assignedAt,
              ofertaPara: newRoute.driverId,
              ofertaNombre: newRoute.driver,
              ofertaEstado: 'Pendiente',
              ofertaTiempo: Date.now()
          });
          setShowAssignModal(false);
          setRouteToAssign(null);
          setNewRoute({ ...newRoute, driver: '', driverId: '' });
      } catch (e) {
          console.error('No se pudo asignar el conductor:', e);
          alert('No fue posible asignar la unidad.');
      }
  };
  const handleMapLoad = useCallback((map) => { mapRef.current = map; }, []);
  const handlePreviewMapLoad = useCallback((map) => { previewMapRef.current = map; }, []);
  const routeToDisplay = viewRoute?.technicalData?.geometry ? viewRoute.technicalData.geometry : [];
  let mapCenter = localMapCenter; if(routeToDisplay.length > 0) mapCenter = routeToDisplay[0];
  const activePlanRoutes = routesList
      .filter(r => r.status === 'Pendiente' || r.status === 'Aceptada' || r.status === 'En Ruta')
      .sort((a, b) => {
          if (a.status === 'En Ruta' && b.status !== 'En Ruta') return -1;
          if (b.status === 'En Ruta' && a.status !== 'En Ruta') return 1;
          return getPlanSortTimestamp(a) - getPlanSortTimestamp(b);
      });

  const normalizeFilterText = (value) => String(value || '').trim().toLocaleLowerCase('es');
  const getRouteFilterDate = (route) => String(route?.scheduledDate || route?.pickupDate || route?.finalDate || '').slice(0, 10);
  const getRouteFilterTime = (route) => String(
      route?.scheduledTime ||
      route?.officialScheduledTime ||
      route?.pickupTime ||
      route?.startTime ||
      route?.startCoords?.pickupTime ||
      ''
  ).slice(0, 5);
  const timeToMinutes = (value) => {
      const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
      if (!match) return null;
      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
      return (hours * 60) + minutes;
  };

  const normalizedDriverSearch = normalizeFilterText(planDriverSearch);
  const selectedDriverFilter = normalizeFilterText(planDriverFilter);
  const fromMinutes = timeToMinutes(planTimeFrom);
  const toMinutes = timeToMinutes(planTimeTo);

  const filteredPlanRoutes = activePlanRoutes.filter(route => {
      const driverName = normalizeFilterText(route?.driver || route?.ofertaNombre);
      if (normalizedDriverSearch && !driverName.includes(normalizedDriverSearch)) return false;
      if (selectedDriverFilter && driverName !== selectedDriverFilter) return false;
      if (planDateFilter && getRouteFilterDate(route) !== planDateFilter) return false;

      if (fromMinutes !== null || toMinutes !== null) {
          const routeMinutes = timeToMinutes(getRouteFilterTime(route));
          if (routeMinutes === null) return false;
          if (fromMinutes !== null && routeMinutes < fromMinutes) return false;
          if (toMinutes !== null && routeMinutes > toMinutes) return false;
      }

      return true;
  });

  const carpoolExcelRows = corporateSpreadsheetRows(carpoolGroups,globalCarpool.mode);
  const exportCarpoolExcel = () => {
      if(!carpoolExcelRows.length)return;
      const book=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(carpoolExcelRows),globalCarpool.mode==='Ida'?'Entradas':'Salidas');
      XLSX.writeFile(book,'TripLogix_Rutas_Confirmadas_'+(newRoute.scheduledDate||'sin-fecha')+'.xlsx');
  };

  const planDriverOptions = Array.from(new Set(
      activePlanRoutes
          .map(route => String(route?.driver || route?.ofertaNombre || '').trim())
          .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));

  const hasPlanFilters = Boolean(planDriverSearch || planDriverFilter || planDateFilter || planTimeFrom || planTimeTo);
  const clearPlanFilters = () => {
      setPlanDriverSearch('');
      setPlanDriverFilter('');
      setPlanDateFilter('');
      setPlanTimeFrom('');
      setPlanTimeTo('');
  };

  if (!isLoaded) return <div className="flex h-full items-center justify-center"><Loader2 className="animate-spin w-8 h-8 text-slate-800"/></div>;

  return (
    <div className="flex-1 min-h-0 p-3 sm:p-4 md:p-6 bg-slate-50 h-full flex flex-col overflow-y-auto overscroll-y-contain touch-pan-y xl:overflow-hidden relative">
      <div className="flex flex-col lg:flex-row lg:justify-between lg:items-center gap-4 mb-5 md:mb-6 shrink-0">
          <div>
              <h2 className="text-2xl font-bold text-slate-800">Planificador de Rutas</h2>
              <p className="text-slate-500 text-sm">
                  {hasPlanFilters ? `${filteredPlanRoutes.length} de ${activePlanRoutes.length}` : activePlanRoutes.length} viajes pendientes o activos
              </p>
          </div>
          <div className="grid grid-cols-1 sm:flex gap-2 sm:gap-3 flex-wrap sm:justify-end w-full lg:w-auto">
              <TripLogixAIAssistant clients={availableClients} onApply={applyAiScheduleToCarpool} />
              <TripLogixExcelImporter dispatcherUid={dispatcherUid} onOperationalWorkbook={data => {
                setTemporaryDriverSuggestions(Array.isArray(data.drivers) ? data.drivers : []);
                setOperationalWorkbook(data);
              }} />
              <button onClick={() => setShowCorporatePlanner(true)} className="bg-orange-500 text-white px-4 py-2 rounded-lg text-sm font-black flex items-center gap-2 hover:bg-orange-600 transition shadow"><Building2 className="w-4 h-4"/> Planeación automática</button>
              <button onClick={openCarpoolModal} className="bg-orange-100 text-orange-700 border border-orange-200 px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-2 hover:bg-orange-200 transition"><Network className="w-4 h-4" /> Optimizar Grupos de Personal</button>
              <button onClick={() => { setViewRoute(null); setEditingPlannedRouteId(null); setWalkUpMode(false); setShowModal(true); }} className="bg-slate-800 text-white px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 shadow-lg hover:bg-slate-900 transition"><Plus className="w-4 h-4" /> Nueva Ruta Manual</button>
          </div>
      </div>

      <TripLogixLiveProgram routes={routesList} sync={programSync}/>
      <div className="flex-1 flex flex-col xl:flex-row gap-4 xl:gap-6 overflow-visible xl:overflow-hidden min-h-0">
          {/* LISTA DE RUTAS MANUALES */}
          <div className="w-full xl:w-1/3 flex flex-col gap-4 overflow-visible xl:overflow-y-auto xl:pr-2 pb-4 scrollbar-thin shrink-0">
              <div className="sticky top-0 z-20 bg-white/95 backdrop-blur border border-slate-200 rounded-2xl p-3 shadow-sm space-y-3">
                  <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                          type="search"
                          value={planDriverSearch}
                          onChange={(e) => setPlanDriverSearch(e.target.value)}
                          placeholder="Buscar por nombre de conductor..."
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl py-2.5 pl-9 pr-3 text-xs font-bold text-slate-700 outline-none focus:border-orange-400 focus:bg-white"
                      />
                  </div>

                  <select
                      value={planDriverFilter}
                      onChange={(e) => setPlanDriverFilter(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 outline-none focus:border-orange-400"
                  >
                      <option value="">Todos los conductores</option>
                      {planDriverOptions.map(driverName => <option key={driverName} value={driverName}>{driverName}</option>)}
                  </select>

                  <div className="grid grid-cols-1 2xl:grid-cols-2 gap-2">
                      <label className="text-[9px] font-black uppercase tracking-wider text-slate-500">
                          Día / fecha
                          <input
                              type="date"
                              value={planDateFilter}
                              onChange={(e) => setPlanDateFilter(e.target.value)}
                              className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 outline-none focus:border-orange-400"
                          />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                          <label className="text-[9px] font-black uppercase tracking-wider text-slate-500">
                              Desde
                              <div className="mt-1"><TimeField value={planTimeFrom} onChange={setPlanTimeFrom} /></div>
                          </label>
                          <label className="text-[9px] font-black uppercase tracking-wider text-slate-500">
                              Hasta
                              <div className="mt-1"><TimeField value={planTimeTo} onChange={setPlanTimeTo} /></div>
                          </label>
                      </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold text-slate-400">{filteredPlanRoutes.length} ruta{filteredPlanRoutes.length === 1 ? '' : 's'} visible{filteredPlanRoutes.length === 1 ? '' : 's'}</span>
                      <button
                          type="button"
                          onClick={clearPlanFilters}
                          disabled={!hasPlanFilters}
                          className={`text-[10px] font-black uppercase tracking-wider px-3 py-2 rounded-lg transition ${hasPlanFilters ? 'bg-slate-800 text-white hover:bg-slate-900' : 'bg-slate-100 text-slate-300 cursor-not-allowed'}`}
                      >
                          Limpiar filtros
                      </button>
                  </div>
              </div>

              {activePlanRoutes.length === 0 && <div className="text-center text-slate-400 mt-10">No hay viajes programados.</div>}
              {activePlanRoutes.length > 0 && filteredPlanRoutes.length === 0 && <div className="text-center text-slate-400 mt-6 bg-white border border-dashed border-slate-300 rounded-xl p-5">No hay rutas que coincidan con los filtros.</div>}
              {filteredPlanRoutes.map((ruta) => (
                <div key={ruta.id} onClick={() => setViewRoute(ruta)} className={`bg-white p-4 rounded-xl shadow-sm border transition cursor-pointer group ${viewRoute?.id === ruta.id ? 'border-orange-500 ring-1 ring-orange-500 shadow-md' : 'border-slate-200 hover:shadow-md'}`}>
                    <div className="flex justify-between items-start mb-2">
                          {ruta.serviceType === 'Prioritario' ? <span className="text-[10px] font-bold px-2 py-1 rounded bg-orange-100 text-orange-700 flex items-center gap-1"><Zap className="w-3 h-3"/> INMEDIATO</span> : <span className="text-[10px] font-bold px-2 py-1 rounded bg-slate-100 text-slate-700 flex items-center gap-1"><Calendar className="w-3 h-3"/> {ruta.scheduledDate} {ruta.scheduledTime}</span>}
                          <div className="flex gap-1">
                              <TripLogixWhatsAppActions route={ruta} drivers={availableDrivers} />
                              {!ruta.actualStartTimestamp && !['En Ruta', 'Finalizado', 'Completado', 'Cancelado'].includes(ruta.status) && (
                                  <button
                                      type="button"
                                      onClick={(e) => openEditPlannedRoute(ruta, e)}
                                      className="text-blue-600 bg-blue-50 px-2 py-1.5 rounded hover:bg-blue-100 transition text-[9px] font-black uppercase"
                                      title="Modificar ruta planeada antes de iniciar"
                                  >
                                      EDITAR
                                  </button>
                              )}
                              <button onClick={(e) => handleDeleteRoute(ruta.id, e)} className="text-red-400 bg-red-50 p-1.5 rounded hover:bg-red-100 transition"><Trash2 className="w-4 h-4"/></button>
                          </div>
                    </div>
                    <h4 className="font-bold text-slate-800 text-sm mb-0.5 truncate">{ruta.client}</h4>
                    {ruta.serviceModel === 'walk_up' && Number(ruta.pricing?.quotedTotal ?? ruta.pricing?.total) > 0 && (
                        <div className="mt-1 mb-2 inline-flex items-center gap-1 rounded-lg bg-emerald-50 border border-emerald-200 px-2 py-1 text-[9px] font-black text-emerald-700">
                            COTIZADO: {ruta.pricing?.currency || ruta.currency || 'MXN'} {Number(ruta.pricing?.quotedTotal ?? ruta.pricing?.total).toFixed(2)}
                            {ruta.pricing?.recalculateAtEnd !== false && <span className="text-emerald-500">· RECÁLCULO FINAL</span>}
                        </div>
                    )}


                    {(() => {
                        const passengers = [ ruta.startCoords?.contact, ...(ruta.waypointsData?.map(w => w.contact) || []), ruta.endCoords?.contact ].filter(Boolean);
                        if (passengers.length === 0) return null;
                        return (
                            <div className="flex flex-wrap gap-1 mt-1 mb-3">
                                {passengers.map((p, i) => <span key={i} className="text-[9px] font-bold bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded border border-slate-200 flex items-center gap-1"><User className="w-2.5 h-2.5"/> {p}</span>)}
                            </div>
                        );
                    })()}

                    <div className="space-y-2 mt-3">
                        <div className="flex items-center gap-2 text-slate-600 text-xs"><MapPin className="w-3 h-3 text-green-600 shrink-0" /> <span className="truncate">{ruta.start?.split(',')[0]}</span></div>
                        {ruta.waypointsData && ruta.waypointsData.length > 0 && <div className="pl-5"><div className="text-[10px] text-slate-500 font-bold bg-slate-50 border border-slate-100 rounded px-2 py-1 inline-flex items-center gap-1"><Users className="w-3 h-3"/> {ruta.waypointsData.length} paradas</div></div>}
                        <div className="flex items-center gap-2 text-slate-600 text-xs"><MapPin className="w-3 h-3 text-red-600 shrink-0" /> <span className="truncate">{ruta.end?.split(',')[0]}</span></div>
                    </div>

                    {ruta.status === 'Pendiente' && <button onClick={(e) => { e.stopPropagation(); setRouteToAssign(ruta); setShowAssignModal(true); }} className="w-full mt-3 bg-orange-100 hover:bg-orange-200 text-orange-700 border border-orange-200 font-black p-2 rounded-lg text-[10px] flex items-center justify-center gap-1.5 transition-colors shadow-sm animate-pulse"><User className="w-3.5 h-3.5"/> ASIGNAR UNIDAD</button>}
                    {ruta.driver && <div className="w-full mt-3 bg-slate-50 text-slate-600 border border-slate-200 font-bold p-2 rounded-lg text-[10px] flex items-center justify-center gap-1.5 shadow-sm"><Car className="w-3.5 h-3.5 text-slate-500"/> {ruta.driver}</div>}
                </div>
              ))}
          </div>

          <div className="flex-none xl:flex-1 h-[42vh] min-h-[300px] xl:h-auto bg-slate-200 rounded-xl border border-slate-300 relative overflow-hidden flex items-center justify-center shadow-inner">
             <GoogleMap mapContainerStyle={containerStyle} center={mapCenter} zoom={12} onLoad={handleMapLoad} options={{ streetViewControl: false, mapTypeControl: false }}>
                 {routeToDisplay.length > 0 && (
                     <>
                        <Polyline path={routeToDisplay} options={{ strokeColor: "#f97316", strokeOpacity: 1, strokeWeight: 5 }} />
                        <Marker position={routeToDisplay[0]} label="A" />
                        {viewRoute?.waypointsData && viewRoute.waypointsData.map((wp, idx) => ( wp.lat && wp.lng && <Marker key={idx} position={{lat: wp.lat, lng: wp.lng}} label={getMarkerLabel(idx + 1)} /> ))}
                        <Marker position={routeToDisplay[routeToDisplay.length - 1]} label={getMarkerLabel((viewRoute?.waypointsData?.length || 0) + 1)} />
                     </>
                 )}
             </GoogleMap>
          </div>
      </div>

      {showAssignModal && routeToAssign && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-[fadeIn_0.2s_ease-out]">
              <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl flex flex-col overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50 shrink-0">
                      <div><h3 className="text-lg font-bold text-slate-800">Asignar Operador</h3></div><button onClick={() => { setShowAssignModal(false); setRouteToAssign(null); }}><X className="w-5 h-5 text-slate-400 hover:text-red-500 transition" /></button>
                  </div>
                  <div className="p-6">
                      <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                          <label className="text-xs font-bold text-slate-500 uppercase">Unidad / Conductor</label>
                          <select className="w-full mt-1.5 bg-white border border-slate-300 rounded-lg p-2.5 text-sm outline-none focus:border-orange-400 font-bold text-slate-700" value={newRoute.driver} onChange={handleDriverChange}>
                              <option value="">Seleccionar conductor...</option>{availableDrivers.map(d => <option key={d.id} value={d.name}>{d.name}{d.quickRegistration ? " · Alta rápida" : ""}</option>)}
                          </select>
                          <button type="button" onClick={() => setQuickDriverTarget({ mode: 'assign' })} className="mt-3 text-xs font-bold text-orange-600 hover:underline">+ Registrar conductor nuevo (nombre, vehículo, placas y celular)</button>
                          {availableDrivers.find(d => d.id === newRoute.driverId)?.quickRegistration && <p className="text-[11px] text-amber-700 mt-2">Este conductor tiene alta operativa, pero no acceso a la app Conductor hasta completar su registro.</p>}
                      </div>
                  </div>
                  <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3 shrink-0">
                      <button onClick={() => { setShowAssignModal(false); setRouteToAssign(null); }} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-200 rounded-lg transition">Cancelar</button>
                      <button onClick={confirmAssignDriver} className="px-6 py-2 text-sm font-bold text-white bg-slate-800 hover:bg-slate-900 rounded-lg shadow-md transition">Confirmar Asignación</button>
                  </div>
              </div>
          </div>
      )}

      {showCorporatePlanner && <TripLogixCorporatePlanner companies={availableClients} onGenerate={openPreparedCorporatePlan} onClose={()=>setShowCorporatePlanner(false)} />}

      {/* --- MODAL 2: CARPOOLING INTELIGENTE (WIZARD ETAPAS) --- */}
      {showCarpoolModal && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-0 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-[fadeIn_0.2s_ease-out]">
              <div className="bg-white w-full max-w-[95vw] h-[100dvh] sm:h-[92vh] rounded-none sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
                  <div className="px-6 py-4 border-b border-orange-300 flex justify-between items-center bg-slate-900 text-white shrink-0">
                      <div><h3 className="text-lg font-bold flex items-center gap-2"><Network className="w-5 h-5 text-orange-500"/> Optimizador Logístico por Turnos</h3></div>
                      <button onClick={() => setShowCarpoolModal(false)}><X className="w-6 h-6 text-slate-400 hover:text-white transition" /></button>
                  </div>

                  <div className="flex-1 flex flex-col xl:flex-row overflow-y-auto xl:overflow-hidden min-h-0">
                      {/* COLUMNA 1: CONFIGURACIÓN MAESTRA (SIEMPRE VISIBLE) */}
                      <div className="w-full xl:w-1/4 bg-slate-50 border-b xl:border-b-0 xl:border-r border-slate-200 p-4 sm:p-6 overflow-visible xl:overflow-y-auto min-w-0 xl:min-w-[280px] shrink-0">
                          <div className="space-y-5">
                              <div>
                                  <label className="text-xs font-bold text-slate-600 uppercase flex items-center gap-1.5 mb-2"><Building2 className="w-4 h-4"/> Empresa Corporativa</label>
                                  <select className="w-full bg-white border border-slate-300 rounded-lg p-2.5 text-sm outline-none font-bold text-slate-700 shadow-sm" value={newRoute.client} onChange={handleCarpoolClientChange}>
                                      <option value="">Selecciona la empresa...</option>
                                      {availableClients.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                                  </select>
                              </div>

                              <div>
                                  <label className="text-xs font-bold text-slate-600 uppercase flex items-center gap-1.5 mb-2"><Calendar className="w-4 h-4"/> Fecha Programada</label>
                                  <input type="date" className="w-full bg-white border border-slate-300 rounded-lg p-2.5 text-sm outline-none shadow-sm" value={newRoute.scheduledDate} onChange={(e) => setNewRoute({...newRoute, scheduledDate: e.target.value})} />
                              </div>

                              <div className="bg-white p-4 rounded-xl border-2 border-orange-100 shadow-sm">
                                  <label className="text-xs font-black text-orange-600 uppercase mb-3 block">Modo de Planificación</label>
                                  <div className="flex gap-2 mb-4">
                                      <button
                                          onClick={() => { setGlobalCarpool({mode: 'Ida'}); setCarpoolStep(1); }}
                                          className={`flex-1 py-3 px-2 rounded-lg text-xs font-bold border transition ${globalCarpool.mode === 'Ida' ? 'bg-orange-500 text-white border-orange-500 shadow-md' : 'bg-slate-50 text-slate-500 border-slate-200'}`}
                                      >🌅 ENTRADAS (Ida)</button>
                                      <button
                                          onClick={() => { setGlobalCarpool({mode: 'Regreso'}); setCarpoolStep(1); }}
                                          className={`flex-1 py-3 px-2 rounded-lg text-xs font-bold border transition ${globalCarpool.mode === 'Regreso' ? 'bg-slate-800 text-white border-slate-800 shadow-md' : 'bg-slate-50 text-slate-500 border-slate-200'}`}
                                      >🌃 SALIDAS (Regreso)</button>
                                  </div>
                              </div>
                          </div>
                      </div>

                      {/* AREA PRINCIPAL: CAMBIA SEGÚN LA ETAPA */}
                      <div className="flex-1 flex flex-col xl:flex-row overflow-visible xl:overflow-hidden min-h-0">

                          {/* === ETAPA 1: FILTRO Y AJUSTE DE ASISTENCIA === */}
                          {carpoolStep === 1 && (
                              <div className="flex-1 bg-slate-100 p-4 sm:p-6 xl:p-8 overflow-visible xl:overflow-y-auto animate-[fadeIn_0.3s_ease-out]">
                                  <div className="max-w-3xl mx-auto">
                                      <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 mb-6">
                                          <h2 className="text-xl font-black text-slate-800 flex items-center gap-2 mb-2"><Users className="w-6 h-6 text-orange-500"/> Confirmación de Asistencia y Horarios</h2>
                                          <p className="text-sm text-slate-500">Selecciona los empleados que <b>SÍ</b> asistirán y ajusta su horario si es necesario. Luego presiona Siguiente para armar las rutas.</p>
                                      </div>

                                      {employeeRoster.length > 0 && (
                                          <div className="sticky top-0 z-30 mb-4 flex justify-end">
                                              <button
                                                  type="button"
                                                  onClick={handleGenerateStep2}
                                                  className="pointer-events-auto px-5 py-3 bg-orange-500 text-white rounded-2xl font-black shadow-xl shadow-orange-500/30 hover:bg-orange-600 active:scale-[0.98] transition flex items-center gap-2 uppercase tracking-widest text-xs border border-orange-400"
                                              >
                                                  <span className="bg-white/20 rounded-full px-2 py-1 text-[10px]">{employeeRoster.filter(emp => emp.included).length} seleccionados</span>
                                                  Siguiente Paso <ArrowRight className="w-4 h-4"/>
                                              </button>
                                          </div>
                                      )}

                                      {employeeRoster.length === 0 ? (
                                          <div className="text-center p-12 text-slate-400 font-bold border-2 border-dashed border-slate-300 rounded-2xl">
                                              Selecciona una empresa para cargar su plantilla de personal.
                                          </div>
                                      ) : (
                                          <div className="space-y-4">
                                              <div className="relative mb-4">
                                                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                                      <Search className="h-4 w-4 text-slate-400" />
                                                  </div>
                                                  <input
                                                      type="text"
                                                      placeholder="Buscar empleado por nombre o dirección..."
                                                      className="w-full pl-10 pr-4 py-3 bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-orange-500 outline-none transition text-sm font-bold text-slate-700 shadow-sm"
                                                      value={rosterSearch}
                                                      onChange={(e) => setRosterSearch(e.target.value)}
                                                  />
                                              </div>

                                              <div className="mb-5 bg-orange-50 border border-orange-200 rounded-xl p-4">
                                                  <div className="flex items-center justify-between gap-3 mb-2">
                                                      <p className="text-[10px] font-black uppercase tracking-widest text-orange-700">Pasajeros seleccionados</p>
                                                      <span className="text-[10px] font-black bg-orange-500 text-white rounded-full px-2.5 py-1">{employeeRoster.filter(emp => emp.included).length}</span>
                                                  </div>
                                                  {employeeRoster.filter(emp => emp.included).length === 0 ? (
                                                      <p className="text-xs font-bold text-orange-400">Aún no has seleccionado pasajeros.</p>
                                                  ) : (
                                                      <div className="flex flex-wrap gap-2">
                                                          {employeeRoster.filter(emp => emp.included).sort(comparePeopleAZ).map((emp, index) => (
                                                              <span key={`selected-${emp.assignedTo}-${index}`} className="inline-flex items-center gap-1.5 bg-white border border-orange-200 rounded-full px-3 py-1.5 text-[10px] font-black text-slate-700 shadow-sm">
                                                                  <CheckCircle2 className="w-3 h-3 text-orange-500" /> {emp.assignedTo}
                                                              </span>
                                                          ))}
                                                      </div>
                                                  )}
                                              </div>

                                              <div className="space-y-3">
                                                  {employeeRoster
                                                      .map((emp, originalIndex) => ({ ...emp, originalIndex }))
                                                      .sort((a, b) => {
                                                          if (a.included !== b.included) return a.included ? -1 : 1;
                                                          return comparePeopleAZ(a, b);
                                                      })
                                                      .filter(emp =>
                                                          emp.assignedTo?.toLowerCase().includes(rosterSearch.toLowerCase()) ||
                                                          emp.address?.toLowerCase().includes(rosterSearch.toLowerCase())
                                                      )
                                                      .map((emp) => (
                                                      <div key={emp.originalIndex} className={`flex items-center gap-4 bg-white p-4 rounded-xl border shadow-sm transition ${emp.included ? 'border-orange-200 ring-1 ring-orange-100' : 'border-slate-200 opacity-60 grayscale'}`}>
                                                          <input type="checkbox" className="w-5 h-5 text-orange-500 rounded cursor-pointer" checked={emp.included} onChange={(e) => updateRosterItem(emp.originalIndex, 'included', e.target.checked)} />
                                                          <div className="flex-1">
                                                              <h4 className="font-black text-slate-800 text-sm">{emp.assignedTo}</h4>
                                                              <p className="text-[10px] text-slate-500 truncate mt-0.5">{emp.address}</p>
                                                          </div>
                                                          {globalCarpool.mode === 'Ida' ? (
                                                              <div className="flex items-center gap-2 bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                                                                  <span className="text-[10px] font-bold text-slate-500 uppercase">ENTRADA:</span>
                                                                  <TimeField compact value={emp.entrada} onChange={(value) => updateRosterItem(emp.originalIndex, 'entrada', value)} disabled={!emp.included} />
                                                              </div>
                                                          ) : (
                                                              <div className="flex items-center gap-2 bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                                                                  <span className="text-[10px] font-bold text-slate-500 uppercase">SALIDA:</span>
                                                                  <TimeField compact value={emp.salida} onChange={(value) => updateRosterItem(emp.originalIndex, 'salida', value)} disabled={!emp.included} />
                                                              </div>
                                                          )}
                                                      </div>
                                                  ))}

                                                  {employeeRoster.filter(emp => emp.assignedTo?.toLowerCase().includes(rosterSearch.toLowerCase()) || emp.address?.toLowerCase().includes(rosterSearch.toLowerCase())).length === 0 && (
                                                      <div className="text-center p-6 text-slate-400 font-bold text-sm">
                                                          No se encontró ningún empleado con "{rosterSearch}"
                                                      </div>
                                                  )}
                                              </div>

                                              <div className="pt-6 flex justify-end">
                                                  <button onClick={handleGenerateStep2} className="px-8 py-4 bg-orange-500 text-white rounded-2xl font-black shadow-xl shadow-orange-500/30 hover:bg-orange-600 transition flex items-center gap-2 uppercase tracking-widest text-sm">
                                                      Siguiente Paso <ArrowRight className="w-5 h-5"/>
                                                  </button>
                                              </div>
                                          </div>
                                      )}
                                  </div>
                              </div>
                          )}

                          {/* === ETAPA 2: CUADRILLAS Y MAPA REAL === */}
                          {carpoolStep === 2 && (
                              <>
                                  <div className="w-full xl:w-[45%] bg-slate-100 p-3 sm:p-6 overflow-visible xl:overflow-y-auto border-b xl:border-b-0 xl:border-r border-slate-200 shadow-inner animate-[slideIn_0.3s_ease-out]">
                                      <div className="flex justify-between items-center bg-white p-3 rounded-xl border border-slate-200 shadow-sm sticky top-0 z-10 mb-6">
                                          <div className="flex items-center gap-3">
                                              <button onClick={() => setCarpoolStep(1)} className="text-slate-400 hover:text-orange-500 transition"><ChevronLeft className="w-5 h-5"/></button>
                                              <h4 className="text-sm font-black text-slate-700">Cuadrillas Armadas</h4>
                                          </div>
                                          <div className="flex gap-2 flex-wrap items-center"><button onClick={() => setShowCarpoolExcel(v=>!v)} className="text-[10px] font-black px-3 py-1.5 rounded-lg bg-orange-50 border border-orange-200 text-orange-700">{showCarpoolExcel?'Ver tarjetas':'Vista Excel'}</button><button onClick={exportCarpoolExcel} className="text-[10px] font-black px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700">Exportar .xlsx</button><button onClick={() => setPreviewGroupId('all')} className={`text-[10px] font-black uppercase px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition ${previewGroupId === 'all' ? 'bg-slate-800 text-white shadow' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}><Eye className="w-3 h-3"/> Ver Todas</button></div>
                                      </div>

                                      {showCarpoolExcel && <div className="overflow-x-auto bg-white border border-slate-200 rounded-2xl mb-5 shadow-sm">
                                          <table className="min-w-[780px] text-[11px] border-collapse w-full">
                                              <thead className="bg-slate-800 text-white"><tr>
                                                  {['Unidad','Hora oficial','Conductor','Pasajero','Nombre','Domicilio','Km Google','Min Google'].map(h=><th key={h} className="p-2.5 text-left border-r border-white/10">{h}</th>)}
                                              </tr></thead>
                                              <tbody>{carpoolGroups.flatMap((g,index)=>g.employees.map((emp,passengerIndex)=>(
                                                  <tr key={g.id+'_'+emp.assignedTo} className={index%2?'bg-slate-50':'bg-white'}>
                                                      <td className="p-2 border-b">{index+1}</td><td className="p-2 border-b">{g.timeKey}</td>
                                                      <td className="p-2 border-b"><select value={g.driverId||''} onChange={event=>setGroupDriver(g.id,event.target.value)} className="border rounded p-1.5 text-[10px] max-w-[160px] bg-white">
                                                          <option value="">Sin asignar</option>{availableDrivers.map(driver=><option key={driver.id} value={driver.id}>{driver.name}</option>)}
                                                      </select></td>
                                                      <td className="p-2 border-b">{passengerIndex+1}/4</td>
                                                      <td className="p-2 border-b font-bold">{emp.assignedTo}</td>
                                                      <td className="p-2 border-b max-w-[250px]">{g.pickupMode==='meeting'?g.singleMeetingPoint?.address||'Punto pendiente':g.pickupMode==='home'&&g.generatedFromWeeklySchedule?emp.homeAddress:emp.address}</td>
                                                      <td className="p-2 border-b">{g.totalDistanceKm??'Pendiente'}</td>
                                                      <td className="p-2 border-b">{g.totalDurationMins??'Pendiente'}</td>
                                                  </tr>
                                              )))}</tbody>
                                          </table>
                                          <p className="p-3 text-[10px] text-slate-500">Los kilómetros y tiempos son recorridos reales calculados con Google Maps, no distancias en línea recta.</p>
                                      </div>}
                                      <div className={showCarpoolExcel?'hidden':'space-y-6'}>
                                          {carpoolGroups.map((grupo, idx) => {
                                              const isPreviewing = previewGroupId === grupo.id;
                                              const groupColor = PREVIEW_COLORS[idx % PREVIEW_COLORS.length];
                                              const previewPreservesSourceTimes = grupo.employees.some(employee =>
                                                  employee?.aiImported && String(employee?.aiReferenceTime || '').trim()
                                              );
                                              const timePlan = buildCarpoolTimePlan({
                                                  timeKey: grupo.timeKey,
                                                  totalDurationMins: grupo.totalDurationMins,
                                                  routeSegments: grupo.routeSegments || [],
                                                  mode: globalCarpool.mode,
                                                  passengerCount: grupo.employees.length,
                                                  isShared: getGroupMeetingPoints(grupo).length > 0,
                                                  passengerBufferMins: previewPreservesSourceTimes ? 0 : PASSENGER_PICKUP_BUFFER_MINS
                                              });

                                              return (
                                              <div key={grupo.id} className={`bg-white rounded-2xl shadow-sm border overflow-hidden transition-all ${isPreviewing ? 'border-orange-500 ring-2 ring-orange-500/20' : 'border-slate-200'}`}>
                                                  <div className="bg-slate-800 text-white px-3 sm:px-4 py-3 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2">
                                                      <div className="flex items-center gap-2">
                                                          <div className="w-3 h-3 rounded-full" style={{ backgroundColor: groupColor }}></div>
                                                          <h4 className="font-black text-sm">Vehículo {idx + 1}</h4>
                                                          {grupo.aiRoute && (
                                                              <span className="text-[10px] bg-violet-500/20 text-violet-200 border border-violet-400/30 px-2 py-1 rounded font-black">RUTA: {grupo.aiRoute}</span>
                                                          )}

                                                          {/* --- ETIQUETA COHERENTE CON EL MODO DE PLANIFICACIÓN --- */}
                                                          {globalCarpool.mode === 'Ida' ? (
                                                              <span
                                                                  className="ml-2 text-[10px] bg-slate-700 px-2 py-1 rounded font-bold border border-slate-600 text-green-400"
                                                                  title={grupo.totalDurationMins != null
                                                                      ? `Entrada oficial ${grupo.timeKey}. Recogida estimada ${getCalculatedStartTime(grupo.timeKey, grupo.totalDurationMins, 'Ida', grupo.employees.length)}.`
                                                                      : `Entrada oficial ${grupo.timeKey}`}
                                                              >
                                                                  <Clock className="w-3 h-3 inline mr-1"/>ENTRADA: {grupo.timeKey}
                                                              </span>
                                                          ) : (
                                                              <span className="ml-2 text-[10px] bg-slate-600 px-2 py-1 rounded font-bold border border-slate-500">
                                                                  <Clock className="w-3 h-3 inline mr-1"/>SALIDA: {grupo.timeKey}
                                                              </span>
                                                          )}
                                                      </div>
                                                      <div className="flex gap-2">
                                                          <span className="text-[10px] bg-slate-700 px-2 py-1 rounded font-bold">{grupo.employees.length}/4 pax</span>
                                                          {grupo.totalDistanceKm != null && <span className="text-[10px] bg-slate-700 px-2 py-1 rounded font-bold">{grupo.totalDistanceKm} km</span>}
                                                          {grupo.totalDurationMins != null && <span className="text-[10px] bg-slate-700 px-2 py-1 rounded font-bold">{grupo.totalDurationMins} min</span>}
                                                          {grupo.totalDistanceKm != null && estimateFuel(grupo.totalDistanceKm,corporateFuelSettings.efficiency,corporateFuelSettings.price) &&
                                                              <span className="text-[10px] bg-emerald-700 text-white px-2 py-1 rounded font-bold" title="Estimación: km / rendimiento × precio por litro. No es tarifa real ni garantía de consumo.">
                                                                  Combustible estimado {getPricingDefaultsForCountry(getCountryFromPoint(selectedClientData?.locations?.find(loc=>loc.assignedTo==='General'))||getCountryFromTimezone()).currency} {estimateFuel(grupo.totalDistanceKm,corporateFuelSettings.efficiency,corporateFuelSettings.price).cost.toFixed(2)}
                                                              </span>}
                                                          <button onClick={() => setPreviewGroupId(grupo.id)} className={`text-[10px] font-black uppercase px-2 py-1 rounded transition ${isPreviewing ? 'bg-orange-500 text-white' : 'bg-slate-600 text-slate-300 hover:bg-slate-500'}`}>Ver Ruta</button>
                                                      </div>
                                                  </div>

                                                  <div className="p-4 space-y-4">
                                                      <div>
                                                          <label className="block text-[10px] font-black text-slate-500 uppercase mb-1.5">Conductor Asignado</label>
                                                          <select className="w-full bg-slate-50 border border-slate-200 rounded p-2 text-xs font-bold text-slate-700 outline-none focus:border-orange-400" value={grupo.driverId} onChange={(e) => setGroupDriver(grupo.id, e.target.value)}>
                                                              <option value="">👤 Seleccionar chofer...</option>
                                                              {availableDrivers.map(d => <option key={d.id} value={d.id}>{d.name}{d.quickRegistration ? ' · Alta rápida' : ''}</option>)}
                                                          </select>
                                                          <button type="button" onClick={() => setQuickDriverTarget({ mode: 'group', groupId: grupo.id })} className="text-[10px] text-orange-600 font-bold mt-1 hover:underline">+ Registrar conductor nuevo</button>
                                                          {grupo.aiImported && grupo.driverName && (
                                                              <p className={grupo.driverId ? 'mt-1 text-[9px] font-bold text-emerald-600' : 'mt-1 text-[9px] font-bold text-amber-600'}>
                                                                  {grupo.driverId ? '✓ Conductor tomado del archivo: ' : '⚠ Conductor indicado en archivo, sin coincidencia automática: '}{grupo.driverName}
                                                              </p>
                                                          )}
                                                      </div>

                                                                                                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                                                          <p className="text-[10px] font-black text-slate-500 uppercase mb-2">Pasajeros seleccionados</p>
                                                          <div className="flex flex-wrap gap-2">
                                                              {grupo.employees.map((emp, empIdx) => (
                                                                  <span key={`sel-${grupo.id}-${empIdx}`} className="text-[10px] font-bold px-2 py-1 rounded-full bg-white border border-slate-200 text-slate-700">
                                                                      {globalCarpool.mode === 'Ida' ? String.fromCharCode(65 + empIdx) : String.fromCharCode(66 + empIdx)} · {emp.assignedTo}
                                                                  </span>
                                                              ))}
                                                          </div>
                                                      </div>

                                                      <div>
                                                          <label className="block text-[10px] font-black text-slate-500 uppercase mb-1.5">Orden de Recorrido <span className="normal-case text-slate-400">(arrastra con mouse o usa las flechas en móvil)</span></label>

                                                          <div className="space-y-2 min-h-[50px]">
                                                              {grupo.employees.map((emp, eIdx) => (
                                                                  <div
                                                                      key={`${grupo.id}-${eIdx}`}
                                                                      draggable
                                                                      onDragStart={(e) => handleDragStart(e, grupo.id, eIdx)}
                                                                      onDragOver={(e) => e.preventDefault()}
                                                                      onDrop={(e) => handleDrop(e, grupo.id, eIdx)}
                                                                      className={`flex items-center gap-2 bg-slate-50 border p-2 rounded cursor-grab active:cursor-grabbing hover:border-orange-300 transition ${getEmployeeMeetingPoint(grupo, emp.assignedTo) ? 'border-orange-200 bg-orange-50/50' : 'border-slate-100'}`}
                                                                  >
                                                                      <GripVertical className="w-4 h-4 text-slate-300 shrink-0"/>
                                                                      {!getEmployeeMeetingPoint(grupo, emp.assignedTo) && (
                                                                         <div className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0 bg-slate-400" style={{ backgroundColor: groupColor }}>
                                                                             {globalCarpool.mode === 'Ida' ? String.fromCharCode(65+eIdx) : String.fromCharCode(66+eIdx)}
                                                                         </div>
                                                                      )}
                                                                      <div className="flex-1 overflow-hidden">
                                                                          <p className="text-xs font-bold text-slate-700 truncate">{emp.assignedTo}</p>
                                                                          {(emp.aiReferenceTime || timePlan.pickupTimes?.[eIdx]) && (
                                                                              <p className={emp.aiReferenceTime ? 'text-[10px] font-bold mt-0.5 text-violet-600' : 'text-[10px] font-bold mt-0.5 text-emerald-600'}>
                                                                                  {emp.aiReferenceTime ? 'Hora de paso (archivo): ' : 'Paso estimado: '}{emp.aiReferenceTime || timePlan.pickupTimes[eIdx]}
                                                                              </p>
                                                                          )}
                                                                      </div>
                                                                      <div className="flex items-center gap-1 shrink-0">
                                                                          <button
                                                                              type="button"
                                                                              aria-label="Mover pasajero arriba"
                                                                              disabled={eIdx === 0}
                                                                              onClick={(event) => { event.stopPropagation(); reorderEmployeeWithinGroup(grupo.id, eIdx, eIdx - 1); }}
                                                                              className="min-w-8 h-8 rounded-lg border border-slate-200 bg-white text-slate-600 font-black disabled:opacity-30"
                                                                          >↑</button>
                                                                          <button
                                                                              type="button"
                                                                              aria-label="Mover pasajero abajo"
                                                                              disabled={eIdx === grupo.employees.length - 1}
                                                                              onClick={(event) => { event.stopPropagation(); reorderEmployeeWithinGroup(grupo.id, eIdx, eIdx + 1); }}
                                                                              className="min-w-8 h-8 rounded-lg border border-slate-200 bg-white text-slate-600 font-black disabled:opacity-30"
                                                                          >↓</button>
                                                                          <button type="button" onClick={() => removeEmployeeFromGroup(grupo.id, eIdx)} className="text-slate-300 hover:text-red-500 p-2 bg-white rounded-lg border border-slate-100 shadow-sm"><X className="w-3 h-3"/></button>
                                                                      </div>
                                                                  </div>
                                                              ))}
                                                          </div>

                                                          {grupo.employees.length < 4 && (
                                                              <div className="mt-2 pt-2 border-t border-slate-100">
                                                                  <EmployeeSearch
                                                                      employees={selectedClientData?.locations?.filter(l =>
                                                                          l.assignedTo !== 'General' &&
                                                                          (selectedClientData.users?.map(u => u.name) || []).includes(l.assignedTo) &&
                                                                          !grupo.employees.some(e => e.assignedTo === l.assignedTo)
                                                                      ) || []}
                                                                      placeholder="🔍 Buscar para agregar/mover aquí..."
                                                                      onSelect={(emp) => addEmployeeToGroup(grupo.id, emp)}
                                                                  />
                                                              </div>
                                                          )}
                                                      </div>

                                                      <div className="rounded-xl bg-orange-50 border border-orange-200 p-3 space-y-3 mb-3">
                                                          <p className="text-xs font-black text-slate-800">Tipo de recogida / entrega por unidad</p>
                                                          {grupo.generatedFromWeeklySchedule && <div className="rounded-lg bg-white border border-orange-200 px-3 py-2 space-y-2">
                                                              <label className="flex items-center gap-2 text-xs font-black text-orange-800">
                                                                  <input type="checkbox" checked={grupo.pickupMode==='scheduled'} onChange={e=>setGroupPickupMode(grupo.id,e.target.checked?'scheduled':'home')}/>
                                                                  Respetar los puntos configurados por empleado y día
                                                              </label>
                                                              {grupo.pickupMode==='scheduled' && <div className="space-y-1.5">
                                                                  {grupo.employees.map(emp=><div key={emp.assignedTo} className="flex items-start justify-between gap-2 text-[11px] text-slate-700">
                                                                      <span className="font-bold">{emp.assignedTo}</span>
                                                                      <span className="text-right max-w-[65%]">{emp.scheduledPickupType==='meeting'?'📍 '+(emp.meetingPointAlias||'Punto intermedio'):'🏠 Casa'} · {emp.address}</span>
                                                                  </div>)}
                                                              </div>}
                                                          </div>}
                                                          <label className="flex gap-2 items-center text-xs font-bold">
                                                              <input type="checkbox" checked={grupo.pickupMode === 'meeting'} onChange={e => setGroupPickupMode(grupo.id,e.target.checked?'meeting':'home')} /> Un solo punto para todos
                                                          </label>
                                                          <label className="flex gap-2 items-center text-xs font-bold">
                                                              <input type="checkbox" checked={grupo.pickupMode === 'home'} onChange={e => setGroupPickupMode(grupo.id,e.target.checked?'home':'meeting')} /> Recogida / entrega en casa de cada pasajero
                                                          </label>
                                                          {grupo.pickupMode === 'meeting' && <div className="space-y-2">
                                                              <p className="text-[10px] text-orange-800 font-bold">Escribe la dirección y selecciona la sugerencia de Google Maps, o elige una ubicación favorita. Una sola parada para todo el grupo.</p>
                                                              <AddressAutocomplete isLoaded={isLoaded} value={grupo.singleMeetingPoint?.address || ''} onInputChange={text => setGroupTypedAddress(grupo.id,text)} placeholder="Punto común: buscar dirección..." iconColor="orange" zIndex={320-idx}
                                                                  favorites={[...(selectedClientData?.meetingPoints || []),...(selectedClientData?.locations || [])]} onSelect={loc => setGroupSingleMeetingPoint(grupo.id,loc)} />
                                                          </div>}
                                                          {grupo.pickupMode === 'home' && <div className="space-y-3">
                                                              <p className="text-[10px] text-slate-600 font-bold">Puedes escribir o elegir una dirección favorita por pasajero. Sólo modifica esta planificación.</p>
                                                              {grupo.employees.map((emp,empIndex) => <div key={emp.assignedTo} className="p-2 bg-white border rounded-lg">
                                                                  <p className="text-[10px] font-black text-slate-700 mb-2">{emp.assignedTo}</p>
                                                                  <AddressAutocomplete isLoaded={isLoaded} value={(grupo.generatedFromWeeklySchedule?emp.homeAddress:emp.address) || ''} onInputChange={text => setGroupTypedAddress(grupo.id,text,emp.assignedTo)} placeholder="Buscar domicilio..." iconColor="green" zIndex={280-idx*6-empIndex}
                                                                      favorites={(selectedClientData?.locations || []).filter(loc => !loc.assignedTo || loc.assignedTo === 'General' || loc.assignedTo === emp.assignedTo)}
                                                                      onSelect={loc => setGroupEmployeeHome(grupo.id,emp.assignedTo,loc)} />
                                                              </div>)}
                                                          </div>}
                                                          <button type="button" onClick={() => setGroupPickupMode(grupo.id,'multiple')} className="text-[10px] text-orange-700 underline font-bold">Configurar varios puntos (avanzado)</button>
                                                      </div>
                                                      {grupo.pickupMode === 'multiple' && (
                                                      <div className="pt-3 border-t border-slate-200 mt-2">
                                                          <div className="flex items-center justify-between gap-3 mb-3">
                                                              <div>
                                                                  <p className="text-[10px] font-black text-slate-600 uppercase">Puntos de reunión compartidos</p>
                                                                  <p className="text-[9px] text-slate-400 font-bold mt-0.5">Puedes usar varios puntos en la misma ruta, tanto de ida como de regreso.</p>
                                                              </div>
                                                              <button
                                                                  type="button"
                                                                  onClick={() => addGroupMeetingPoint(grupo.id)}
                                                                  className="px-3 py-2 rounded-lg bg-orange-100 text-orange-700 border border-orange-200 text-[9px] font-black uppercase hover:bg-orange-200"
                                                              >
                                                                  + Agregar punto
                                                              </button>
                                                          </div>

                                                          {(grupo.sharedMeetingPoints || []).length === 0 && (
                                                              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3 text-center">
                                                                  <p className="text-[10px] font-bold text-slate-400">Sin puntos compartidos. Cada pasajero se recoge/entrega en su dirección.</p>
                                                              </div>
                                                          )}

                                                          <div className="space-y-3">
                                                              {(grupo.sharedMeetingPoints || []).map((meeting, meetingIndex) => (
                                                                  <div key={meeting.id} className="rounded-xl border border-orange-200 bg-orange-50/40 p-3 space-y-3">
                                                                      <div className="flex items-center justify-between gap-2">
                                                                          <p className="text-[10px] font-black uppercase text-orange-700">Punto compartido {meetingIndex + 1}</p>
                                                                          <button
                                                                              type="button"
                                                                              onClick={() => removeGroupMeetingPoint(grupo.id, meeting.id)}
                                                                              className="p-1.5 bg-white border border-red-100 text-red-400 rounded-lg hover:text-red-600"
                                                                              title="Eliminar punto compartido"
                                                                          >
                                                                              <X className="w-3.5 h-3.5"/>
                                                                          </button>
                                                                      </div>

                                                                      <AddressAutocomplete
                                                                          isLoaded={isLoaded}
                                                                          placeholder="Buscar plaza, acceso, evento, centro de reunión..."
                                                                          value={meeting.address}
                                                                          onSelect={(loc) => updateGroupMeetingPoint(
                                                                              grupo.id,
                                                                              meeting.id,
                                                                              { address: loc.address, lat: loc.lat, lng: loc.lon || loc.lng },
                                                                              true
                                                                          )}
                                                                          iconColor="orange"
                                                                          zIndex={150 - (idx * 10) - meetingIndex}
                                                                      />

                                                                      <div>
                                                                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-2">Pasajeros en este punto</p>
                                                                          <div className="flex flex-wrap gap-2">
                                                                              {grupo.employees.map((emp) => {
                                                                                  const assignedPoint = getEmployeeMeetingPoint(grupo, emp.assignedTo);
                                                                                  const selectedHere = assignedPoint?.id === meeting.id;
                                                                                  return (
                                                                                      <button
                                                                                          key={`${meeting.id}-${emp.assignedTo}`}
                                                                                          type="button"
                                                                                          onClick={() => toggleMeetingPassenger(grupo.id, meeting.id, emp.assignedTo)}
                                                                                          className={`px-2.5 py-1.5 rounded-full border text-[9px] font-black transition ${
                                                                                              selectedHere
                                                                                                  ? 'bg-orange-500 border-orange-500 text-white'
                                                                                                  : assignedPoint
                                                                                                      ? 'bg-slate-100 border-slate-200 text-slate-400'
                                                                                                      : 'bg-white border-slate-200 text-slate-600 hover:border-orange-300'
                                                                                          }`}
                                                                                          title={assignedPoint && !selectedHere ? 'Asignado a otro punto compartido' : ''}
                                                                                      >
                                                                                          {selectedHere ? '✓ ' : ''}{emp.assignedTo}
                                                                                      </button>
                                                                                  );
                                                                              })}
                                                                          </div>
                                                                      </div>
                                                                  </div>
                                                              ))}
                                                          </div>
                                                      </div>
                                                  )}
                                                  </div>
                                              </div>
                                          )})}
                                      </div>
                                  </div>

                                  <div className="flex-none xl:flex-1 h-[45vh] min-h-[320px] xl:h-auto bg-slate-300 relative">
                                      {fetchingRealRoutes && ( <div className="absolute top-4 right-4 bg-slate-900/80 text-white px-4 py-2 rounded-full text-xs font-bold flex items-center gap-2 z-20 backdrop-blur"><Loader2 className="animate-spin w-4 h-4"/> Trazando Rutas Reales...</div> )}
                                      {!isLoaded ? ( <div className="h-full flex items-center justify-center text-slate-500 font-bold"><Loader2 className="animate-spin mr-2"/> Cargando Mapas...</div> ) : (
                                          <GoogleMap mapContainerStyle={containerStyle} center={localMapCenter} zoom={11} onLoad={handlePreviewMapLoad} options={{ streetViewControl: false, mapTypeControl: false, gestureHandling: "greedy" }}>
                                              {selectedClientData && (
                                                  <Marker
                                                      position={{ lat: parseFloat(selectedClientData.locations.find(l => l.assignedTo === 'General')?.lat || localMapCenter.lat), lng: parseFloat(selectedClientData.locations.find(l => l.assignedTo === 'General')?.lon || selectedClientData.locations.find(l => l.assignedTo === 'General')?.lng || localMapCenter.lng) }}
                                                      icon="http://maps.google.com/mapfiles/kml/pal3/icon21.png" title="Oficina Central"
                                                  />
                                              )}

                                              {carpoolGroups.map((g, idx) => {
                                                  if (previewGroupId !== 'all' && previewGroupId !== g.id) return null;
                                                  const gColor = PREVIEW_COLORS[idx % PREVIEW_COLORS.length];
                                                  const passengerStops = buildPassengerStopsForGroup(g);

                                                  // RENDERIZAR RUTA REAL CALCULADA POR GOOGLE
                                                  if (g.routeGeometry && g.routeGeometry.length > 0) {
                                                      return (
                                                          <React.Fragment key={`real-route-${g.id}`}>
                                                              <Polyline path={g.routeGeometry} options={{ strokeColor: gColor, strokeOpacity: 0.8, strokeWeight: 5 }} />
                                                              {passengerStops.map((stop, stopIndex) => (
                                                                  <Marker
                                                                      key={`stop-${g.id}-${stop.id}-${stopIndex}`}
                                                                      position={{ lat: Number(stop.lat), lng: Number(stop.lng) }}
                                                                      icon={{ path: window.google.maps.SymbolPath.CIRCLE, scale: stop.stopType === 'shared_meeting' ? 7 : 5, fillColor: gColor, fillOpacity: 1, strokeColor: "white", strokeWeight: 2 }}
                                                                      label={{
                                                                          text: String.fromCharCode(65 + stopIndex),
                                                                          color: 'white',
                                                                          fontSize: '10px'
                                                                      }}
                                                                      title={stop.stopType === 'shared_meeting'
                                                                          ? `Punto compartido: ${stop.employees.map(item => item.assignedTo).join(', ')}`
                                                                          : stop.employees[0]?.assignedTo || 'Pasajero'}
                                                                  />
                                                              ))}
                                                          </React.Fragment>
                                                      );
                                                  }
                                                  return null;
                                              })}
                                          </GoogleMap>
                                      )}
                                  </div>
                              </>
                          )}
                      </div>
                  </div>

                  <div className="p-3 sm:p-4 border-t border-slate-100 bg-white flex flex-wrap justify-end gap-2 sm:gap-3 shrink-0 shadow-[0_-10px_15px_rgba(0,0,0,0.05)] z-10">
                      {carpoolStep===2&&<p className="mr-auto text-xs text-slate-500">WhatsApp: si la automatización está habilitada, se enviarán avisos a los contactos autorizados al confirmar. Pueden generar cargos de Meta.</p>}
                      <button onClick={() => setShowCarpoolModal(false)} className="px-6 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-100 rounded-lg transition">Cancelar</button>
                      {carpoolStep === 2 && (
                          <button disabled={dispatchingGroups || fetchingRealRoutes} onClick={handleConfirmAndDispatch} className="px-8 py-2.5 text-sm font-black text-white bg-orange-500 hover:bg-orange-600 rounded-lg shadow-xl shadow-orange-500/30 transition flex items-center gap-2 disabled:opacity-50"><Wand2 className="w-4 h-4"/> {dispatchingGroups ? "Guardando rutas..." : "Confirmar y Despachar"}</button>
                      )}
                  </div>
              </div>
          </div>
      )}

      {/* --- MODAL 3: NUEVA RUTA MANUAL (SE MANTIENE INTACTO) --- */}
      {showModal && (
        <div className="fixed inset-0 z-[9990] flex items-center justify-center p-0 sm:p-4 bg-slate-900/60 backdrop-blur-sm">
            <div className="bg-white w-full max-w-6xl h-[100dvh] sm:h-[95vh] rounded-none sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50 shrink-0">
                    <div><h3 className="text-lg font-bold text-slate-800">{editingPlannedRouteId ? 'Modificar Ruta Planeada' : walkUpMode ? 'Servicio Ocasional / Centro de Acopio' : 'Planificar Ruta de Personal'}</h3></div>
                    <button onClick={resetManualRouteForm}><X className="w-6 h-6 text-slate-400 hover:text-red-500 transition" /></button>
                </div>
                <div className="flex-1 flex flex-col xl:flex-row overflow-y-auto xl:overflow-hidden min-h-0">
                    <div className="w-full xl:w-[45%] p-4 sm:p-6 overflow-visible xl:overflow-y-auto border-b xl:border-b-0 xl:border-r border-slate-100 bg-white z-10 shadow-[5px_0_15px_-5px_rgba(0,0,0,0.1)] relative scrollbar-thin shrink-0">
                        <div className="space-y-6">
                            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                                <div className="flex items-center justify-between gap-3 mb-3">
                                    <label className="block text-xs font-bold text-slate-500 uppercase">Configuración de Viaje</label>
                                    {editingPlannedRouteId && (
                                        <span className="text-[9px] font-black uppercase tracking-widest bg-blue-100 text-blue-700 border border-blue-200 px-2 py-1 rounded">
                                            Editando ruta planeada
                                        </span>
                                    )}
                                </div>

                                <div className="grid grid-cols-2 gap-2 mb-4">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setWalkUpMode(false);
                                            if (newRoute.client === 'Servicio ocasional') setNewRoute({...newRoute, client: ''});
                                        }}
                                        className={`py-2.5 rounded-lg text-[10px] font-black uppercase border transition ${!walkUpMode ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-500 border-slate-200'}`}
                                    >
                                        Cuenta / Empresa
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setWalkUpMode(true);
                                            setSelectedClientData(null);
                                            setNewRoute({...newRoute, client: 'Servicio ocasional'});
                                        }}
                                        className={`py-2.5 rounded-lg text-[10px] font-black uppercase border transition ${walkUpMode ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-slate-500 border-slate-200'}`}
                                    >
                                        Servicio ocasional / acopio
                                    </button>
                                </div>

                                <div className="flex gap-3 mb-3">
                                    <button type="button" onClick={() => setNewRoute({...newRoute, serviceType: 'Prioritario'})} className={`flex-1 py-2.5 px-3 rounded-lg border text-xs font-bold flex items-center justify-center gap-2 transition ${newRoute.serviceType === 'Prioritario' ? 'bg-orange-50 border-orange-300 text-orange-700 shadow-sm' : 'bg-white border-slate-200 text-slate-400'}`}><Zap className="w-4 h-4" /> INMEDIATO</button>
                                    <button type="button" onClick={() => setNewRoute({...newRoute, serviceType: 'Programado'})} className={`flex-1 py-2.5 px-3 rounded-lg border text-xs font-bold flex items-center justify-center gap-2 transition ${newRoute.serviceType === 'Programado' ? 'bg-slate-800 border-slate-800 text-white shadow-sm' : 'bg-white border-slate-200 text-slate-400'}`}><Calendar className="w-4 h-4" /> PROGRAMADO</button>
                                </div>

                                {isProgramado && (<>
                                    <div className="grid grid-cols-2 gap-3 mt-3">
                                        <input type="date" className="w-full bg-white border border-slate-300 rounded-lg p-2.5 text-sm outline-none focus:border-orange-400" value={newRoute.scheduledDate} onChange={(e) => setNewRoute({...newRoute, scheduledDate: e.target.value})} />
                                        <TimeField value={newRoute.scheduledTime} onChange={(value) => setNewRoute({...newRoute, scheduledTime: value})} />
                                    </div>
                                    {isProgramado&&!walkUpMode&&!editingPlannedRouteId&&<div className="mt-3">
                                      <label className="text-xs font-bold text-slate-500 uppercase">Trayecto para aviso WhatsApp</label>
                                      <select value={manualNoticeDirection} onChange={e=>setManualNoticeDirection(e.target.value)} className="w-full mt-1.5 bg-white border border-slate-300 rounded-lg p-2.5 text-sm">
                                        <option value="Ida">Ida · recogida de pasajeros</option>
                                        <option value="Regreso">Regreso · salida desde empresa</option>
                                      </select>
                                      <p className="text-xs text-slate-500 mt-1">Se avisa solo a pasajeros y conductores autorizados con horario y contacto válidos.</p>
                                    </div>}
                                </>)}

                                {!walkUpMode ? (
                                    <div className="mt-4">
                                        <label className="text-xs font-bold text-slate-500 uppercase">Empresa / Cuenta Responsable</label>
                                        <select className="w-full mt-1.5 bg-white border border-slate-300 rounded-lg p-2.5 text-sm outline-none focus:border-orange-400" value={newRoute.client} onChange={handleClientChange}>
                                            <option value="">Selecciona la empresa...</option>
                                            {availableClients.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                                        </select>
                                    </div>
                                ) : (
                                    <div className="mt-4 space-y-4">
                                        <div className="rounded-xl bg-orange-50 border border-orange-200 p-3">
                                            <div className="flex items-center justify-between gap-3 mb-3">
                                                <div>
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-orange-700">Pasajeros ocasionales</p>
                                                    <p className="text-[9px] font-bold text-orange-500 mt-0.5">1 a 4 plazas sin crear usuarios permanentes.</p>
                                                </div>
                                                <button
                                                    type="button"
                                                    disabled={walkUpPassengers.length >= 4}
                                                    onClick={() => setWalkUpPassengers(prev => [...prev, { name: '', phone: '' }])}
                                                    className="px-2.5 py-1.5 rounded-lg bg-white border border-orange-200 text-orange-700 text-[9px] font-black disabled:opacity-40"
                                                >
                                                    + PLAZA
                                                </button>
                                            </div>

                                            <div className="space-y-2">
                                                {walkUpPassengers.map((passenger, index) => (
                                                    <div key={`walkup-${index}`} className="grid grid-cols-[1fr_0.8fr_auto] gap-2">
                                                        <input
                                                            type="text"
                                                            value={passenger.name}
                                                            onChange={(event) => setWalkUpPassengers(prev => prev.map((item, itemIndex) => itemIndex === index ? {...item, name: event.target.value} : item))}
                                                            placeholder={`Pasajero ${index + 1}`}
                                                            className="w-full p-2.5 rounded-lg border border-orange-200 bg-white text-xs outline-none focus:border-orange-500"
                                                        />
                                                        <input
                                                            type="tel"
                                                            value={passenger.phone}
                                                            onChange={(event) => setWalkUpPassengers(prev => prev.map((item, itemIndex) => itemIndex === index ? {...item, phone: event.target.value} : item))}
                                                            placeholder="WhatsApp"
                                                            className="w-full p-2.5 rounded-lg border border-orange-200 bg-white text-xs outline-none focus:border-orange-500"
                                                        />
                                                        <button
                                                            type="button"
                                                            disabled={walkUpPassengers.length <= 1}
                                                            onClick={() => setWalkUpPassengers(prev => prev.filter((_, itemIndex) => itemIndex !== index))}
                                                            className="p-2.5 rounded-lg bg-white border border-red-100 text-red-400 disabled:opacity-30"
                                                        >
                                                            <X className="w-4 h-4"/>
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-3">
                                            <div className="grid grid-cols-[0.7fr_1.3fr] gap-2">
                                                <select
                                                    value={walkUpPricing.currency}
                                                    onChange={(event) => setWalkUpPricing(prev => ({
                                                        ...prev,
                                                        currency: event.target.value,
                                                        ...(event.target.value === 'COP' ? {
                                                            baseFare: '',
                                                            perKm: '',
                                                            perMinute: '',
                                                            serviceFee: '',
                                                            minimumFare: ''
                                                        } : {})
                                                    }))}
                                                    className="p-2.5 rounded-lg border border-emerald-200 bg-white text-xs font-black"
                                                >
                                                    <option value="MXN">MXN</option>
                                                    <option value="COP">COP</option>
                                                </select>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="0.01"
                                                    value={walkUpPricing.quotedTotal}
                                                    onChange={(event) => setWalkUpPricing(prev => ({...prev, quotedTotal: event.target.value}))}
                                                    placeholder="Cotización inicial al usuario"
                                                    className="p-2.5 rounded-lg border border-emerald-200 bg-white text-xs font-black outline-none focus:border-emerald-500"
                                                />
                                            </div>

                                            <label className="flex items-start gap-2 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={walkUpPricing.recalculateAtEnd}
                                                    onChange={(event) => setWalkUpPricing(prev => ({...prev, recalculateAtEnd: event.target.checked}))}
                                                    className="mt-0.5 w-4 h-4"
                                                />
                                                <span className="text-[10px] font-bold text-emerald-800">
                                                    Recalcular al finalizar con kilómetros y tiempo reales. Si se desactiva, la cotización queda fija.
                                                </span>
                                            </label>

                                            {walkUpPricing.recalculateAtEnd && (
                                                <div className="grid grid-cols-2 gap-2">
                                                    {[
                                                        ['baseFare', 'Tarifa base'],
                                                        ['perKm', 'Por km'],
                                                        ['perMinute', 'Por minuto'],
                                                        ['serviceFee', 'Cuota operativa'],
                                                        ['minimumFare', 'Tarifa mínima']
                                                    ].map(([field, label]) => (
                                                        <label key={field} className="text-[9px] font-black uppercase text-emerald-700">
                                                            {label}
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                step="0.01"
                                                                value={walkUpPricing[field]}
                                                                onChange={(event) => setWalkUpPricing(prev => ({...prev, [field]: event.target.value}))}
                                                                className="mt-1 w-full p-2 rounded-lg border border-emerald-200 bg-white text-xs text-slate-700 outline-none"
                                                            />
                                                        </label>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="relative pt-2 pb-6">
                                <div className="flex justify-between items-center mb-4">
                                    <label className="text-sm font-black text-slate-700 uppercase flex items-center gap-2"><MapPin className="w-4 h-4 text-slate-800"/> Itinerario del Viaje</label>
                                </div>
                                <div className="absolute left-[39px] top-[70px] bottom-[30px] w-0.5 bg-slate-200 -z-10"></div>

                                <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-200 mb-0 relative shadow-sm">
                                    <div className="flex justify-between items-center mb-3">
                                        <h5 className="text-xs font-black text-slate-800 flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5 text-green-600"/> Punto de Inicio</h5>
                                        {isProgramado && startTimeDisplay && <span className="text-[10px] font-bold bg-green-100 text-green-800 px-2 py-1 rounded border border-green-200 flex items-center gap-1"><Clock className="w-3 h-3"/> SALIDA: {startTimeDisplay}</span>}
                                    </div>
                                    {selectedClientData?.locations?.some(loc => loc.assignedTo && loc.assignedTo !== 'General') && (
                                        <div className="mb-3">
                                            <EmployeeSearch employees={selectedClientData.locations.filter(l => l.assignedTo !== 'General' && selectedClientData.users?.some(u => u.name === l.assignedTo))} placeholder="🔍 Buscar empleado por nombre..." onSelect={(val) => handlePassengerSelectForPoint('start', null, val)} />
                                        </div>
                                    )}
                                    <AddressAutocomplete isLoaded={isLoaded} placeholder="Dirección exacta de Inicio..." value={startPoint?.address} onSelect={(loc) => setStartPoint(prev => ({...(prev || {}), ...loc, passengerName: prev?.passengerName || ''}))} iconColor="green" zIndex={50} favorites={getFilteredFavorites()} />
                                    <div className="pl-[52px] mt-2 mb-1 relative">
                                        <User className="w-3 h-3 text-slate-400 absolute left-[62px] top-[11px]" />
                                        <input type="text" placeholder="Pasajero o Referencia (Ej. Juan Pérez)" className="w-full pl-8 text-xs p-2.5 border border-slate-200 rounded-lg bg-white text-slate-700 outline-none focus:border-green-400 shadow-sm font-medium" value={startPoint?.contact || ''} onChange={e => setStartPoint(prev => ({...(prev || {}), contact: e.target.value}))} />
                                    </div>
                                </div>

                                {waypoints.map((wp, index) => (
                                    <div key={index} className="relative" style={{zIndex: 40-index}}>
                                        <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-200 mb-0 mt-3 relative shadow-sm">
                                            <button type="button" onClick={() => removeWaypoint(index)} className="absolute right-2 top-2 text-slate-300 hover:text-red-500 transition bg-white p-1 rounded-full shadow-sm border border-slate-100"><Trash2 className="w-4 h-4"/></button>
                                            <div className="flex justify-between items-center mb-3 pr-8">
                                                <h5 className="text-xs font-black text-slate-800 flex items-center gap-1.5"><MoreVertical className="w-3.5 h-3.5 text-slate-800"/> Parada Intermedia {getMarkerLabel(index + 1)}</h5>
                                            </div>
                                            {selectedClientData?.locations?.some(loc => loc.assignedTo && loc.assignedTo !== 'General') && (
                                                <div className="mb-3">
                                                    <EmployeeSearch employees={selectedClientData.locations.filter(l => l.assignedTo !== 'General' && selectedClientData.users?.some(u => u.name === l.assignedTo))} placeholder="🔍 Buscar empleado por nombre..." onSelect={(val) => handlePassengerSelectForPoint('waypoint', index, val)} />
                                                </div>
                                            )}
                                            <AddressAutocomplete isLoaded={isLoaded} placeholder={`Dirección de Parada ${getMarkerLabel(index + 1)}...`} value={wp.address} onSelect={(loc) => updateWaypoint(index, {...wp, ...loc, passengerName: wp.passengerName || ''})} iconColor="slate" zIndex={40-index} favorites={getFilteredFavorites()} />
                                            <div className="pl-[52px] mt-2 mb-1 relative">
                                                <User className="w-3 h-3 text-slate-400 absolute left-[62px] top-[11px]" />
                                                <input type="text" placeholder="Pasajero a abordar (Ej. María López)" className="w-full pl-8 text-xs p-2.5 border border-slate-200 rounded-lg bg-white text-slate-700 outline-none focus:border-slate-800 shadow-sm font-medium" value={wp.contact || ''} onChange={e => updateWaypoint(index, {...wp, contact: e.target.value})} />
                                            </div>
                                            <InlineSummaryBox distance={routeInfo.segments[index]?.distance} duration={routeInfo.segments[index]?.duration} eta={calculatedEtas[index]} color="slate" showEta={isProgramado} />
                                        </div>
                                    </div>
                                ))}

                                <button type="button" onClick={addWaypoint} className="ml-[52px] mt-3 text-xs text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 px-3 py-2 rounded-lg font-bold flex items-center gap-1 transition shadow-sm relative z-10"><Plus className="w-4 h-4"/> Añadir Parada Manualmente</button>

                                <div className="bg-slate-50/50 p-4 rounded-xl border border-slate-200 mb-6 mt-3 relative shadow-sm z-10">
                                    <div className="flex justify-between items-center mb-3">
                                        <h5 className="text-xs font-black text-slate-800 flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5 text-red-600"/> Punto de Destino Final</h5>
                                    </div>
                                    {selectedClientData?.locations?.some(loc => loc.assignedTo && loc.assignedTo !== 'General') && (
                                        <div className="mb-3">
                                            <EmployeeSearch employees={selectedClientData.locations.filter(l => l.assignedTo !== 'General' && selectedClientData.users?.some(u => u.name === l.assignedTo))} placeholder="🔍 Buscar empleado por nombre..." onSelect={(val) => handlePassengerSelectForPoint('end', null, val)} />
                                        </div>
                                    )}
                                    <AddressAutocomplete isLoaded={isLoaded} placeholder="Dirección Destino Final (Ej. Oficina Central)" value={endPoint?.address} onSelect={(loc) => setEndPoint(prev => ({...(prev || {}), ...loc, passengerName: prev?.passengerName || ''}))} iconColor="red" zIndex={10} favorites={getFilteredFavorites()} />
                                    <div className="pl-[52px] mt-2 mb-1 relative">
                                        <User className="w-3 h-3 text-slate-400 absolute left-[62px] top-[11px]" />
                                        <input type="text" placeholder="Referencia Destino (Ej. Corporativo o Juan Pérez)" className="w-full pl-8 text-xs p-2.5 border border-slate-200 rounded-lg bg-white text-slate-700 outline-none focus:border-red-400 shadow-sm font-medium" value={endPoint?.contact || ''} onChange={e => setEndPoint(prev => ({...(prev || {}), contact: e.target.value}))} />
                                    </div>
                                    <InlineSummaryBox distance={routeInfo.segments[waypoints.length]?.distance} duration={routeInfo.segments[waypoints.length]?.duration} eta={calculatedEtas[waypoints.length]} color="red" showEta={isProgramado} />
                                </div>

                                {routeInfo.totalDistance > 0 && (
                                    <div className="p-5 bg-slate-800 rounded-xl border border-slate-700 text-white flex justify-between items-center shadow-lg relative z-10 animate-in zoom-in-95 duration-300">
                                        <div>
                                            <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-1">Resumen Total del Viaje</p>
                                            <div className="flex items-center gap-4 text-sm font-black">
                                                <span className="flex items-center gap-1.5"><Navigation className="w-4 h-4 text-blue-400"/> {routeInfo.totalDistance} km</span>
                                                <span className="flex items-center gap-1.5"><Clock className="w-4 h-4 text-green-400"/> {routeInfo.totalDuration} min</span>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                            <hr className="border-slate-100" />
                            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                                <label className="text-xs font-bold text-slate-500 uppercase">Unidad / Conductor Asignado</label>
                                <select className="w-full mt-1.5 bg-white border border-slate-300 rounded-lg p-2.5 text-sm outline-none focus:border-orange-400" value={newRoute.driver} onChange={handleDriverChange}>
                                    <option value="">Dejar huérfano para Auto-Asignación (Opcional)</option>
                                    {availableDrivers.map(d => <option key={d.id} value={d.name}>{d.name}{d.quickRegistration ? ' · Alta rápida' : ''}</option>)}
                                </select>
                                <button type="button" onClick={() => setQuickDriverTarget({ mode: 'manual' })} className="mt-2 text-xs font-bold text-orange-600 hover:underline">+ Registrar conductor nuevo</button>
                            </div>
                        </div>
                    </div>
                    <div className="flex-1 bg-slate-200 relative">
                        <GoogleMap mapContainerStyle={containerStyle} center={localMapCenter} zoom={12} onLoad={handleMapLoad} options={{ streetViewControl: false }}>
                            {startPoint?.lat && <Marker position={startPoint} label="A" />}
                            {waypoints.map((wp, idx) => (
                                wp.lat && wp.lng && <Marker key={idx} position={{lat: wp.lat, lng: wp.lng}} label={getMarkerLabel(idx + 1)} />
                            ))}
                            {endPoint?.lat && <Marker position={endPoint} label={getMarkerLabel(waypoints.length + 1)} />}
                            {routeInfo.geometry.length > 0 && <Polyline path={routeInfo.geometry} options={{ strokeColor: "#f97316", strokeOpacity: 1, strokeWeight: 5 }} />}
                        </GoogleMap>
                    </div>
                </div>
                <div className="p-4 border-t border-slate-200 flex justify-end gap-3 shrink-0 bg-white">
                    <button onClick={resetManualRouteForm} className="px-6 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-100 rounded-lg transition">Cancelar</button>
                    <button disabled={manualSaving} onClick={handleSaveRoute} className="px-6 py-2.5 text-sm font-black text-white bg-slate-800 rounded-lg hover:bg-slate-900 shadow-lg flex items-center gap-2 transition"><Navigation className="w-4 h-4"/> {manualSaving?'Guardando…':editingPlannedRouteId ? 'Guardar Cambios' : 'Confirmar Ruta'}</button>
                </div>
            </div>
        </div>
      )}

      {operationalWorkbook && <TripLogixOperationalImporter
        key={operationalWorkbook.importKey || 'operational-data'}
        data={operationalWorkbook}
        clients={availableClients}
        onApply={applyAiScheduleToCarpool}
        onClose={() => setOperationalWorkbook(null)}
      />}
      {quickDriverTarget && <TripLogixQuickDriver
        existing={availableDrivers}
        suggestedDrivers={temporaryDriverSuggestions}
        onCancel={() => setQuickDriverTarget(null)}
        onCreated={driver => {
          setAvailableDrivers(prev => prev.some(d => d.id === driver.id) ? prev : [...prev, driver].sort(comparePeopleAZ));
          if (quickDriverTarget.mode === 'group') {
            setCarpoolGroups(prev => prev.map(group => group.id === quickDriverTarget.groupId ? { ...group, driverId: driver.id, driverName: driver.name } : group));
          } else {
            setNewRoute(prev => ({ ...prev, driver: driver.name, driverId: driver.id }));
          }
          setQuickDriverTarget(null);
        }}
      />}
      {/* ESTILOS DEL AUTOCOMPLETE Y SCROLLBAR */}
      <style>{`
        .pac-container { z-index: 20000 !important; border-radius: 8px; margin-top: 5px; box-shadow: 0 10px 25px -5px rgb(0 0 0 / 0.1); font-family: inherit; min-width: 400px !important; }
        .pac-item { padding: 12px 10px; font-size: 13px; cursor: pointer; border-top: 1px solid #f1f5f9; white-space: normal !important; line-height: 1.4; }
        .pac-item:hover { background-color: #f8fafc; }
        .pac-item-query { font-size: 13px; color: #1e293b; font-weight: 600; }
        .scrollbar-thin::-webkit-scrollbar { width: 6px; }
        .scrollbar-thin::-webkit-scrollbar-track { background: transparent; }
        .scrollbar-thin::-webkit-scrollbar-thumb { background-color: #cbd5e1; border-radius: 20px; }
      `}</style>
    </div>
  );
}
