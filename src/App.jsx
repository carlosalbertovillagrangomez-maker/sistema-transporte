import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Truck, Monitor, Map as MapIcon, Users, FileText, Bell, AlertTriangle, X, Play, CheckSquare, Clock, Zap, Calendar, Edit, Save, History, Eye, Briefcase, Loader2, BellRing, MessageSquare, Send, Camera, RefreshCw, ShieldCheck, MapPin, LocateFixed, Route as RouteIcon, Timer, Gauge, CircleDot, Navigation2, Maximize2, Minimize2, Ban, KeyRound, LogOut } from 'lucide-react';

// GOOGLE MAPS
import { GoogleMap, useJsApiLoader, Marker, Polyline } from '@react-google-maps/api';

// COMPONENTES
import Historial from './Historial';
import Planificacion from './Planificacion';
import Conductores from './Conductores';
import Clientes from './Clientes';
import Login from './Login';
import AccesosEmpresas from './AccesosEmpresas';
import CompanyMonitor from './CompanyMonitor';
import Recuperaciones from './Recuperaciones';
import TripLogixWhatsAppConfig from './TripLogixWhatsAppConfig';
import TripLogixWhatsAppActions from './TripLogixWhatsAppActions.jsx';
import {whatsappAuth} from './TripLogixWhatsAppAuth.jsx';
import {verifiedDispatcher} from './TripLogixDispatcherSession.js';
import {signOut as signOutWhatsApp} from 'firebase/auth';

// FIREBASE
import { db } from './firebase';
import { collection, onSnapshot, query, orderBy, updateDoc, doc, arrayUnion, runTransaction } from 'firebase/firestore';

const GOOGLE_MAPS_API_KEY = "AIzaSyA-t6YcuPK1PdOoHZJOyOsw6PK0tCDJrn0"; 
const containerStyle = { width: '100%', height: '100%' };
const DEFAULT_MAP_CENTER = { lat: 19.4326, lng: -99.1332 };
const COLOMBIA_MAP_CENTER = { lat: 4.7110, lng: -74.0721 };
const CONTROL_ROOM_FORWARD_PHONE = '62142479068';

const AUTO_ASSIGN_RADIUS_KM = 15;
const AUTO_ASSIGN_MAX_PICKUP_MINUTES = 30;
const AUTO_ASSIGN_AVERAGE_KMH = 30;

const estimatePickupMinutes = (distanceKm) => {
    const safeKm = Math.max(0, Number(distanceKm) || 0);
    return Math.max(1, Math.ceil((safeKm / AUTO_ASSIGN_AVERAGE_KMH) * 60));
};

const getCountryFromTimezone = () => {
    try {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (/Bogota|Colombia/i.test(timezone)) return 'Colombia';
        if (/Mexico|Monterrey|Chihuahua|Tijuana|Hermosillo|Mazatlan|Merida|Cancun/i.test(timezone)) return 'México';
    } catch (_) {}
    return '';
};

const getCountryDefaultCenter = (country) => country === 'Colombia' ? COLOMBIA_MAP_CENTER : DEFAULT_MAP_CENTER; 

// Agregamos 'geometry' para calcular la rotación del coche en vivo
const libraries = ['places', 'geometry']; 

const ICON_START = "http://maps.google.com/mapfiles/ms/icons/green-dot.png";
const ICON_WAYPOINT = "http://maps.google.com/mapfiles/ms/icons/blue-dot.png";
const ICON_END = "http://maps.google.com/mapfiles/ms/icons/red-dot.png";

// === HELPERS DE MONITOREO Y AUDITORÍA ===
const toFiniteNumber = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const normalizePoint = (point) => {
    if (!point) return null;
    const lat = toFiniteNumber(point.lat);
    const lng = toFiniteNumber(point.lng ?? point.lon);
    if (lat === null || lng === null) return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { ...point, lat, lng };
};

const normalizePath = (path) => Array.isArray(path) ? path.map(normalizePoint).filter(Boolean) : [];

const getPlannedGeometry = (route) => {
    const candidates = [
        route?.originalPlan?.geometry,
        route?.originalPlan?.technicalData?.geometry,
        route?.technicalData?.geometry
    ];

    for (const candidate of candidates) {
        const path = normalizePath(candidate);
        if (path.length > 1) return path;
    }

    return [];
};

const getLiveGeometry = (route) => {
    // La ruta restante solo puede venir de navegación confirmada por el conductor.
    // Nunca usamos el plan original como ruta "en vivo": si se pierde señal, eso
    // puede fabricar un segmento visual que atraviese predios sin calles.
    const candidates = [
        route?.liveRouteGeometry,
        route?.liveNavigation?.geometry
    ];

    for (const candidate of candidates) {
        const path = normalizePath(candidate);
        if (path.length > 1) return path;
    }

    return [];
};

const splitGpsTraceSegments = (path, options = {}) => {
    const points = normalizePath(path);
    if (!points.length) return [];

    const maxGapMs = Number(options.maxGapMs) || 18000;
    const maxBridgeKm = Number(options.maxBridgeKm) || 0.12;
    const segments = [];
    let current = [];

    const flush = () => {
        if (current.length > 1) segments.push(current);
        current = [];
    };

    points.forEach((point, index) => {
        if (index === 0) {
            current = [point];
            return;
        }

        const previous = points[index - 1];
        const previousMs = getTimestampMs(previous?.recordedAt || previous?.timestamp);
        const currentMs = getTimestampMs(point?.recordedAt || point?.timestamp);
        const gapMs = previousMs && currentMs && currentMs > previousMs
            ? currentMs - previousMs
            : 0;
        const bridgeKm = getDistance(previous, point);
        const gapSeconds = gapMs > 0 ? gapMs / 1000 : 0;
        const impliedMetersPerSecond = gapSeconds > 0 ? (bridgeKm * 1000) / gapSeconds : 0;
        const explicitBreak = Boolean(point?.segmentStart || point?.routeBreak || point?.gpsGap);

        if (
            explicitBreak ||
            gapMs > maxGapMs ||
            (Number.isFinite(bridgeKm) && bridgeKm > maxBridgeKm) ||
            (gapSeconds > 0 && impliedMetersPerSecond > 45)
        ) {
            flush();
            current = [point];
            return;
        }

        current.push(point);
    });

    flush();
    return segments;
};

const getRoutePassengerNames = (route) => {
    const names = [];

    const pushName = (value) => {
        const clean = String(value || '').trim();
        if (!clean) return;
        clean.split(',').map(item => item.trim()).filter(Boolean).forEach(item => {
            if (!names.some(existing => existing.toLocaleLowerCase('es') === item.toLocaleLowerCase('es'))) {
                names.push(item);
            }
        });
    };

    (Array.isArray(route?.passengerSchedule) ? route.passengerSchedule : []).forEach(item => {
        pushName(item?.passengerName || item?.name);
    });

    [route?.startCoords, ...(Array.isArray(route?.waypointsData) ? route.waypointsData : []), route?.endCoords]
        .filter(Boolean)
        .forEach(point => {
            (Array.isArray(point?.passengersSchedule) ? point.passengersSchedule : []).forEach(item => {
                pushName(item?.passengerName || item?.name);
            });
            pushName(point?.passengerName || point?.contact);
        });

    return names.filter(name => !/^(oficina central|destino final)$/i.test(name));
};

const getScheduledRouteMs = (route) => {
    if (String(route?.serviceType || '').toLowerCase().includes('prioritario')) {
        return getTimestampMs(route?.createdDate) || Date.now();
    }

    const date = String(route?.scheduledDate || route?.pickupDate || route?.finalDate || '').trim();
    const rawTime = String(
        route?.startCoords?.pickupTime ||
        route?.pickupTime ||
        route?.startTime ||
        route?.scheduledTime ||
        '00:00'
    ).trim();

    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const normalizedTime = /^\d{1,2}:\d{2}$/.test(rawTime)
            ? `${rawTime.split(':')[0].padStart(2, '0')}:${rawTime.split(':')[1]}`
            : '00:00';
        const parsed = new Date(`${date}T${normalizedTime}:00`).getTime();
        if (Number.isFinite(parsed)) return parsed;
    }

    return getTimestampMs(route?.createdDate) || 0;
};

const getRouteDirectionLabel = (route) => {
    const raw = String(
        route?.technicalData?.carpool?.mode ||
        route?.carpoolMode ||
        route?.tripDirection ||
        ''
    ).toLocaleLowerCase('es');

    if (raw.includes('regreso') || raw.includes('salida')) return 'SALIDA';
    if (raw.includes('ida') || raw.includes('entrada')) return 'ENTRADA';
    return 'RUTA';
};

const getRouteScheduledDateKey = (route) => {
    const explicit = String(
        route?.scheduledDate ||
        route?.pickupDate ||
        route?.fechaServicio ||
        ''
    ).trim();

    if (/^\d{4}-\d{2}-\d{2}/.test(explicit)) return explicit.slice(0, 10);

    const ms = getScheduledRouteMs(route);
    if (!ms) return '';

    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-CA');
};

const getRouteScheduledTimeText = (route) => {
    const raw = String(
        route?.startCoords?.pickupTime ||
        route?.pickupTime ||
        route?.technicalData?.carpool?.startTime ||
        route?.startTime ||
        route?.scheduledTime ||
        ''
    ).trim();

    const match = raw.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return raw;

    return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
};

const CLOSED_OPERATIONAL_STATUSES = Object.freeze([
    'Finalizado',
    'Completado',
    'Cancelado',
    'No realizado'
]);

const isClosedOperationalRoute = (route) =>
    CLOSED_OPERATIONAL_STATUSES.includes(String(route?.status || ''));

const isEnterpriseAssignedRoute = (route) => Boolean(
    String(route?.serviceType || '').toLowerCase() === 'programado' ||
    String(route?.scheduleSource || '').toLowerCase() === 'gemini'
);

const isOverdueUnexecutedRoute = (route, nowMs = Date.now()) => {
    if (!route || isClosedOperationalRoute(route)) return false;
    if (route?.status === 'En Ruta') return false;
    if (route?.actualStartTimestamp || route?.navigationStartedAt || route?.startedAt) return false;
    if (route?.firstStopAttendedTimestamp || route?.firstBoardingTimestamp) return false;

    const dateKey = getRouteScheduledDateKey(route);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;

    const todayKey = new Date(nowMs).toLocaleDateString('en-CA');
    if (dateKey < todayKey) return true;
    if (dateKey > todayKey) return false;

    const timeText = getRouteScheduledTimeText(route);
    const match = String(timeText || '').match(/^(\d{1,2}):(\d{2})/);
    if (!match) return false;

    const scheduled = new Date(`${dateKey}T${String(Number(match[1])).padStart(2, '0')}:${match[2]}:00`).getTime();
    if (!Number.isFinite(scheduled)) return false;

    return nowMs - scheduled >= 90 * 60 * 1000;
};

const normalizeRouteSearchText = (value) => String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es')
    .trim();

const getRouteMonitorStatusRank = (route) => {
    if (route?.status === 'En Ruta') return 0;
    if (route?.status === 'Aceptada') return 1;
    if (route?.status === 'Pendiente') return 2;
    return 3;
};

const getRouteMonitorDateBucket = (route) => {
    if (route?.status === 'En Ruta') return 0;

    const routeDate = getRouteScheduledDateKey(route);
    const today = new Date().toLocaleDateString('en-CA');

    if (!routeDate) return 3;
    if (routeDate === today) return 0;
    if (routeDate > today) return 1;
    return 2;
};


const isRouteActivelyInProgress = (route) => {
    if (!route || ['Finalizado', 'Completado', 'Cancelado'].includes(route.status)) return false;
    if (route.status === 'En Ruta') return true;
    return Boolean(route.actualStartTimestamp || route.navigationStartedAt || route.startedAt);
};

const findActiveRouteForDriver = (routes = [], driver = null) => {
    if (!driver) return null;

    return routes
        .filter(route =>
            isRouteActivelyInProgress(route) &&
            ((route?.driverId && route.driverId === driver.id) || (route?.driver && route.driver === driver.name))
        )
        .sort((a, b) => (
            getTimestampMs(b?.actualStartTimestamp || b?.navigationStartedAt || b?.startedAt) || 0
        ) - (
            getTimestampMs(a?.actualStartTimestamp || a?.navigationStartedAt || a?.startedAt) || 0
        ))[0] || null;
};

const getBestDriverLocation = (route, drivers = []) => {
    if (!route) return null;
    const driver = drivers.find(item =>
        (route?.driverId && item?.id === route.driverId) ||
        (route?.driver && item?.name === route.driver)
    );

    const routePoint = normalizePoint(route?.currentLocation);
    const driverPoint = normalizePoint(driver?.currentLocation);
    if (!driverPoint) return routePoint;
    if (!routePoint) return driverPoint;

    const routeMs = getTimestampMs(
        route?.liveNavigation?.updatedAt ||
        route?.lastUpdate ||
        route?.liveRouteUpdatedAt
    ) || 0;
    const driverMs = getTimestampMs(
        driver?.lastLocationUpdate ||
        driver?.updatedAt ||
        driver?.lastTripFinishedAt
    ) || 0;

    // Tras una reconexión, el documento del conductor suele ser el dato más fresco.
    return driverMs >= routeMs - 5000 ? driverPoint : routePoint;
};

const getTimestampMs = (value) => {
    if (!value) return null;
    try {
        if (typeof value?.toDate === 'function') return value.toDate().getTime();
        if (value instanceof Date) return value.getTime();
        const parsed = new Date(value).getTime();
        return Number.isFinite(parsed) ? parsed : null;
    } catch {
        return null;
    }
};

const formatMexicoTime = (value) => {
    const milliseconds = getTimestampMs(value);
    if (!milliseconds) return '';
    return new Date(milliseconds).toLocaleTimeString('es-MX', {
        hour: '2-digit',
        minute: '2-digit'
    });
};

const formatMexicoDateTime = (value) => {
    const milliseconds = getTimestampMs(value);
    if (!milliseconds) return 'Sin registro';
    return new Date(milliseconds).toLocaleString('es-MX', {
        dateStyle: 'short',
        timeStyle: 'short'
    });
};

const getPlannedStartTime = (route) => String(
    route?.startCoords?.pickupTime ||
    route?.pickupTime ||
    route?.technicalData?.carpool?.startTime ||
    route?.startTime ||
    route?.scheduledTime ||
    ''
);

const getActualStartTime = (route) => String(
    route?.actualStartTime ||
    formatMexicoTime(route?.actualStartTimestamp || route?.navigationStartedAt || route?.startedAt) ||
    ''
);

const getActualEndTime = (route) => String(
    route?.actualEndTime ||
    route?.endTime ||
    formatMexicoTime(route?.actualEndTimestamp || route?.finishedAt || route?.completedAt) ||
    ''
);

const getLastRouteUpdateMs = (route) => getTimestampMs(
    route?.liveNavigation?.updatedAt ||
    route?.liveRouteUpdatedAt ||
    route?.lastUpdate ||
    route?.updatedAt ||
    route?.actualEndTimestamp ||
    route?.finishedAt
);

const getRouteAuditSortMs = (route) => (
    (route?.status === 'Cancelado' ? getTimestampMs(getCancellationTimestamp(route)) : null) ||
    getTimestampMs(route?.actualEndTimestamp) ||
    getTimestampMs(route?.finishedAt) ||
    getTimestampMs(route?.completedAt) ||
    getTimestampMs(route?.finalDate) ||
    getTimestampMs(route?.scheduledDate) ||
    getTimestampMs(route?.createdDate) ||
    0
);

const getFirstBoardingTime = (route) => {
    if (route?.firstBoardingTime) return String(route.firstBoardingTime);
    if (route?.firstBoardingTimestamp) return formatMexicoTime(route.firstBoardingTimestamp);

    const evidences = Array.isArray(route?.evidenciasLlegada) ? route.evidenciasLlegada : [];
    if (!evidences.length) return '';
    const ordered = [...evidences].sort((a, b) => (getTimestampMs(a?.timestamp) || 0) - (getTimestampMs(b?.timestamp) || 0));
    return ordered[0]?.time || formatMexicoTime(ordered[0]?.timestamp) || '';
};

const getFirstStopAttendedTime = (route) => String(
    route?.firstStopAttendedTime ||
    formatMexicoTime(route?.firstStopAttendedTimestamp) ||
    ''
);

const calculatePathDistanceKm = (path = []) => {
    const points = normalizePath(path);
    if (points.length < 2) return 0;

    let totalKm = 0;
    for (let index = 1; index < points.length; index += 1) {
        const segmentKm = getDistance(points[index - 1], points[index]);
        if (Number.isFinite(segmentKm) && segmentKm >= 0.001 && segmentKm <= 1) {
            totalKm += segmentKm;
        }
    }
    return totalKm;
};

const getActualDistanceKm = (route) => {
    const candidates = [
        route?.officialGoogleDistanceKm,
        route?.googleMatchedDistanceKm,
        route?.finalDistanceKm,
        route?.realDistanceDriven,
        route?.receipt?.distanceKm,
        route?.actualDistanceKm
    ];

    for (const candidate of candidates) {
        const value = Number(candidate);
        if (Number.isFinite(value) && value > 0) return value;
    }

    return calculatePathDistanceKm(route?.rutaReal);
};

const getRouteCurrentStopLabel = (route) => {
    const stopIndex = Number(route?.currentStopIndex ?? route?.nextStopIdx ?? route?.liveNavigation?.stopIndex ?? 0);
    const waypoints = Array.isArray(route?.waypointsData) ? route.waypointsData : [];
    if (stopIndex <= 0) return route?.startCoords?.passengerName || route?.startCoords?.contact || 'Origen';
    if (stopIndex <= waypoints.length) {
        const point = waypoints[stopIndex - 1] || {};
        return point.passengerName || point.contact || `Parada ${stopIndex}`;
    }
    return route?.endCoords?.passengerName || route?.endCoords?.contact || 'Destino final';
};

const buildLiveTimeline = (route) => {
    if (!route) return [];
    const events = [];
    const seen = new Set();
    const push = (label, timestamp, detail = '', tone = 'slate', eventId = '') => {
        const ms = getTimestampMs(timestamp);
        const key = eventId || `${label}|${ms || timestamp || ''}|${detail}`;
        if (seen.has(key)) return;
        seen.add(key);
        events.push({ label, timestamp, ms: ms || 0, time: ms ? formatMexicoDateTime(timestamp) : String(timestamp || ''), detail, tone });
    };

    push('Viaje creado', route.createdDate, route.serviceType || '', 'slate', `${route.id}-created`);
    if (route.assignmentRequestedAt) push('Oferta enviada al conductor', route.assignmentRequestedAt, route.ofertaParaNombre || route.driver || '', 'blue', `${route.id}-assignment`);
    if (route.actualStartTimestamp || route.navigationStartedAt) push('Conductor inició el viaje', route.actualStartTimestamp || route.navigationStartedAt, `Inicio real: ${getActualStartTime(route) || 'registrado'}`, 'green', `${route.id}-started`);
    if (route.firstStopAttendedTimestamp || route.firstStopAttendedTime) {
        push(
            'Primer punto atendido',
            route.firstStopAttendedTimestamp || route.firstStopAttendedTime,
            `${route.firstStopAttendedPassenger || 'Pasajero'} · ${route.firstStopAttendedStatus || 'Atendido'}`,
            route.firstStopAttendedStatus === 'Pasajero a bordo' ? 'green' : 'orange',
            `${route.id}-first-stop-attended`
        );
    }

    const stopEvents = Array.isArray(route.stopEvents) ? route.stopEvents : [];
    stopEvents.forEach((item, index) => {
        if (item?.type === 'boarding' || item?.type === 'destination_arrival' || item?.type === 'dropoff') {
            push(
                item.type === 'dropoff'
                    ? `Pasajero descargado / en destino en ${item.label || `punto ${Number(item.stopIndex) + 1 || index + 1}`}`
                    : item.type === 'destination_arrival'
                        ? 'Llegada al destino final'
                        : `Pasajero abordó en ${item.label || `punto ${Number(item.stopIndex) + 1 || index + 1}`}`,
                item.timestamp || item.time,
                item.passenger || item.response || '',
                'green',
                item.eventId
            );
        } else if (item?.type === 'absence') {
            push(`Ausencia reportada en ${item.label || `punto ${Number(item.stopIndex) + 1 || index + 1}`}`, item.timestamp || item.time, item.passenger || '', 'red', item.eventId);
        } else if (item?.type === 'client_arrival_acknowledgement') {
            push(`Cliente confirmó el punto ${Number(item.stopIndex) + 1}`, item.timestamp || item.time, item.response || item.passenger || '', 'blue', item.eventId);
        }
    });

    (Array.isArray(route.evidenciasLlegada) ? route.evidenciasLlegada : []).forEach((item, index) => {
        push(`Pasajero abordó en ${item.label || `punto ${Number(item.stopIndex) + 1 || index + 1}`}`, item.timestamp || item.time, item.passenger || '', 'green', item.eventId);
    });

    (Array.isArray(route.evidencias) ? route.evidencias : []).forEach((item, index) => {
        push(`Ausencia reportada en ${item.label || `punto ${Number(item.stopIndex) + 1 || index + 1}`}`, item.timestamp || item.time, item.passenger || '', 'red', item.eventId);
    });

    (Array.isArray(route.arrivalAcknowledgements) ? route.arrivalAcknowledgements : []).forEach((item, index) => {
        push(`Cliente confirmó el punto ${Number(item.stopIndex) + 1}`, item.timestamp || item.time, item.response || item.passenger || '', 'blue', item.eventId || `${route.id}-ack-${index}`);
    });

    (Array.isArray(route.bitacora) ? route.bitacora : []).forEach((item, index) => {
        push(item.evento || 'Evento de bitácora', item.timestamp || item.time, item.motivo || item.punto || '', 'orange', item.eventId || `${route.id}-log-${index}-${item.timestamp || item.time || ''}`);
    });

    if (isCurrentProximityAlert(route) && route.proximityAlert?.timestamp) {
        push('Conductor próximo al punto', route.proximityAlert.timestamp, `${route.proximityAlert.passenger || getRouteCurrentStopLabel(route)} · ${route.proximityAlert.etaMins ?? '--'} min`, 'orange', `${route.id}-proximity-${route.proximityAlert.stopIndex}-${route.proximityAlert.timestamp}`);
    }

    if (route.actualEndTimestamp || route.finishedAt || route.endTime) {
        push('Viaje finalizado', route.actualEndTimestamp || route.finishedAt || route.endTime, `Fin real: ${getActualEndTime(route) || 'registrado'}`, 'green', `${route.id}-finished`);
    }

    return events.sort((a, b) => a.ms - b.ms);
};

// === HELPER PARA CALCULAR DISTANCIA ===
const getPointCountry = (rawPoint) => {
    const point = normalizePoint(rawPoint);
    if (!point) return 'Sin ubicación';
    if (point.lat >= 14 && point.lat <= 33.5 && point.lng >= -119 && point.lng <= -86) return 'México';
    if (point.lat >= -5 && point.lat <= 13.8 && point.lng >= -82 && point.lng <= -66) return 'Colombia';
    return 'Otros';
};

const getDriverCountry = (driver) => getPointCountry(driver?.currentLocation);

const getRouteCountry = (route) => {
    const candidates = [route?.currentLocation, route?.startCoords, route?.endCoords];
    for (const candidate of candidates) {
        const country = getPointCountry(candidate);
        if (country !== 'Sin ubicación') return country;
    }
    return 'Sin ubicación';
};

const isCurrentProximityAlert = (route) => {
    if (isClosedOperationalRoute(route)) return false;
    if (!route?.proximityAlert?.active) return false;
    const currentStop = Number(route?.currentStopIndex ?? route?.nextStopIdx ?? route?.liveNavigation?.stopIndex ?? 0);
    const alertStop = Number(route?.proximityAlert?.stopIndex ?? currentStop);
    return alertStop === currentStop;
};

const isDispatcherNotificationUnread = (route) => {
    if (!isCurrentProximityAlert(route)) return false;
    const alertMs = getTimestampMs(route?.proximityAlert?.timestamp) || 0;
    const readMs = getTimestampMs(route?.dispatcherNotificationReadAt) || 0;
    return alertMs === 0 ? !route?.dispatcherNotificationReadAt : alertMs > readMs;
};

const getCancellationReason = (route) => String(
    route?.cancellation?.reasonText ||
    route?.cancellationReason ||
    route?.cancelReason ||
    route?.cancellation?.reason ||
    route?.cancellationDetail ||
    'Sin motivo'
).trim();

const getCancellationTimestamp = (route) => (
    route?.cancelledAt ||
    route?.canceledAt ||
    route?.cancellation?.timestamp ||
    route?.lastUpdate ||
    route?.updatedAt ||
    route?.createdDate
);

const getCancellationActor = (route) => String(
    route?.cancelledByDriverName ||
    route?.cancellation?.driverName ||
    route?.cancellationBy ||
    route?.canceledBy ||
    route?.cancelledBy ||
    'Conductor'
).trim();

const isDispatcherCancellationUnread = (route) => {
    if (route?.status !== 'Cancelado') return false;
    const cancelMs = getTimestampMs(getCancellationTimestamp(route)) || 0;
    const readMs = getTimestampMs(route?.dispatcherCancellationReadAt) || 0;
    return cancelMs === 0 ? !route?.dispatcherCancellationReadAt : cancelMs > readMs;
};

const getDistance = (p1, p2) => {
    if (!p1 || !p2 || !p1.lat || !p2.lat) return Infinity;
    const R = 6371; 
    const dLat = (p2.lat - p1.lat) * Math.PI / 180;
    const dLon = (p2.lng - p1.lng) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(p1.lat * Math.PI / 180) * Math.cos(p2.lat * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
    return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
};


let controlRoomAudioContext = null;

const getControlRoomAudioContext = () => {
    try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;
        if (!controlRoomAudioContext || controlRoomAudioContext.state === 'closed') {
            controlRoomAudioContext = new AudioContextClass();
        }
        return controlRoomAudioContext;
    } catch (_) {
        return null;
    }
};

const primeControlRoomAudio = async () => {
    const context = getControlRoomAudioContext();
    if (context?.state === 'suspended') {
        try { await context.resume(); } catch (_) {}
    }
};

const playControlRoomAlert = (message = 'Nuevo mensaje recibido') => {
    try {
        const context = getControlRoomAudioContext();
        if (context) {
            if (context.state === 'suspended') context.resume().catch(() => {});
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(880, context.currentTime);
            gain.gain.setValueAtTime(0.0001, context.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.18, context.currentTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.38);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start();
            oscillator.stop(context.currentTime + 0.4);
        }
        if ('vibrate' in navigator) navigator.vibrate([180, 80, 180]);
        if ('speechSynthesis' in window && document.visibilityState === 'visible') {
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(message);
            utterance.lang = 'es-419';
            utterance.rate = 1;
            utterance.volume = 0.9;
            window.speechSynthesis.speak(utterance);
        }
    } catch (error) {
        console.warn('No se pudo reproducir el aviso del monitor:', error);
    }
};

class SectionErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Error inesperado' };
  }

  componentDidCatch(error, info) {
    console.error('Error en módulo del despachador:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 m-6 p-8 rounded-2xl border border-red-200 bg-red-50 text-red-700">
          <h2 className="font-black text-lg">No fue posible abrir este módulo</h2>
          <p className="text-sm mt-2">{this.state.message}</p>
          <p className="text-xs mt-2">Si el navegador está traduciendo TripLogix, desactiva la traducción automática. Los cambios del navegador sobre el texto pueden interferir con Planificación.</p>
          <button type="button" onClick={() => window.location.reload()} className="mt-4 px-4 py-2 rounded-lg bg-red-600 text-white font-bold">Recargar aplicación</button>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  const [currentUser, setCurrentUser] = useState(null);
  const [restoringDispatcher,setRestoringDispatcher]=useState(true); 
  const [activeTab, setActiveTab] = useState('monitoreo');
  
  const { isLoaded } = useJsApiLoader({ id: 'google-map-script', googleMapsApiKey: GOOGLE_MAPS_API_KEY, libraries, language: 'es' });
  const mapRef = useRef(null);
  const selectedRouteListenerRef = useRef(null);
  const programmaticCameraRef = useRef(true);
  const previousIncomingChatRef = useRef(new Map());
  const previousRouteStatusRef = useRef(new Map());
  const [localMapCenter, setLocalMapCenter] = useState(() => getCountryDefaultCenter(getCountryFromTimezone()));
  const [manualMapInteraction, setManualMapInteraction] = useState(false);

  const [liveRoutes, setLiveRoutes] = useState([]);
  const [allDrivers, setAllDrivers] = useState([]);
  const [onlineDrivers, setOnlineDrivers] = useState([]); 
  const [editingRoute, setEditingRoute] = useState(null); 
  const [viewHistory, setViewHistory] = useState(false);
  const [historyServiceFilter, setHistoryServiceFilter] = useState('Todos');
  const [historyDateFilter, setHistoryDateFilter] = useState('');
  const [selectedRoute, setSelectedRoute] = useState(null);
  const [activeAlertsCount, setActiveAlertsCount] = useState(0);
  const [unreadChatRouteIds, setUnreadChatRouteIds] = useState([]);
  const [unreadCancellationRouteIds, setUnreadCancellationRouteIds] = useState([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [evidencePreview, setEvidencePreview] = useState(null);
  const [selectedDriverId, setSelectedDriverId] = useState(null);
  const [followSelectedRoute, setFollowSelectedRoute] = useState(true);
  const [clockTick, setClockTick] = useState(Date.now());
  const [detectedLocalCountry, setDetectedLocalCountry] = useState(() => getCountryFromTimezone());
  const [driverCountryFilter, setDriverCountryFilter] = useState('Local');
  const [mapExpanded, setMapExpanded] = useState(false);
  const [routeSearchTerm, setRouteSearchTerm] = useState('');
  const [routeDriverFilter, setRouteDriverFilter] = useState('Todos');
  const [routeTimeFilter, setRouteTimeFilter] = useState('Todos');
  const [routeStatusFilter, setRouteStatusFilter] = useState('Todos');
  const [routeSortMode, setRouteSortMode] = useState('Hora');

  const [chatModalRoute, setChatModalRoute] = useState(null);
  const [chatInput, setChatInput] = useState('');
  const chatScrollRef = useRef(null);

  // NUEVO: Estados para Reasignación
  const [reassigningRoute, setReassigningRoute] = useState(null);
  const [newDriverSelection, setNewDriverSelection] = useState('');

  // Estados para estabilizar la brújula del coche en el Despachador
  const prevLocRef = useRef(null);
  const [carHeading, setCarHeading] = useState(0);

  // Restore a verified Firebase session without another login in WhatsApp.
  useEffect(() => {
      let active=true;
      (async()=>{
          try{
              const auth=whatsappAuth();
              await auth.authStateReady();
              if(auth.currentUser){
                  try{
                      const user=await verifiedDispatcher(auth.currentUser);
                      if(active){setCurrentUser(user);localStorage.removeItem('triplogix_dispatcher_session');}
                      return;
                  }catch{await signOutWhatsApp(auth).catch(()=>{});}
              }
              const raw=localStorage.getItem('triplogix_dispatcher_session');
              if(raw){
                  const saved=JSON.parse(raw);
                  if(saved?.name&&!saved.secureDispatcher&&active)setCurrentUser(saved);
              }
          }catch{localStorage.removeItem('triplogix_dispatcher_session');}
          finally{if(active)setRestoringDispatcher(false);}
      })();
      return()=>{active=false;};
  }, []);

  const handleDispatcherLogin = useCallback((user) => {
      setCurrentUser(user);
      try {
          if(user.secureDispatcher)localStorage.removeItem('triplogix_dispatcher_session');
          else localStorage.setItem('triplogix_dispatcher_session',JSON.stringify(user));
      } catch (_) {}
  }, []);

  const handleDispatcherLogout = useCallback(() => {
      try { localStorage.removeItem('triplogix_dispatcher_session'); } catch (_) {}
      signOutWhatsApp(whatsappAuth()).catch(()=>{});
      setCurrentUser(null);
  }, []);

  useEffect(() => {
      const prime = () => { primeControlRoomAudio().catch(() => {}); };
      window.addEventListener('pointerdown', prime, { once: true });
      window.addEventListener('touchstart', prime, { once: true, passive: true });
      window.addEventListener('keydown', prime, { once: true });
      return () => {
          window.removeEventListener('pointerdown', prime);
          window.removeEventListener('touchstart', prime);
          window.removeEventListener('keydown', prime);
      };
  }, []);

  useEffect(() => {
      if (!('geolocation' in navigator)) return undefined;
      navigator.geolocation.getCurrentPosition(
          position => {
              const point = normalizePoint({ lat: position.coords.latitude, lng: position.coords.longitude });
              if (point) {
                  setLocalMapCenter(point);
                  const country = getPointCountry(point);
                  if (country !== 'Sin ubicación') setDetectedLocalCountry(country);
              }
          },
          () => {},
          { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 }
      );
      return undefined;
  }, []);

  // 1. CARGAR RUTAS Y CONDUCTORES
  useEffect(() => {
    // Las cuentas EmpresaMonitor usan un monitor independiente y nunca cargan
    // el conjunto completo de rutas/conductores del despachador.
    if (!currentUser || currentUser?.role === 'EmpresaMonitor') return undefined;

    const qRoutes = query(collection(db, "rutas"), orderBy("createdDate", "desc"));
    const unsubRoutes = onSnapshot(qRoutes, (snapshot) => {
        const routesArr = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        routesArr.forEach(route => {
            const chat = Array.isArray(route.chat) ? route.chat : [];
            const lastMessage = chat[chat.length - 1];
            const lastKey = lastMessage ? `${lastMessage.timestamp || lastMessage.time || ''}|${lastMessage.sender || ''}|${lastMessage.text || ''}` : '';
            const previousKey = previousIncomingChatRef.current.get(route.id);
            if (previousKey && lastKey && previousKey !== lastKey && !['Despacho', 'Sistema'].includes(lastMessage?.sender)) {
                playControlRoomAlert(`Nuevo mensaje de ${lastMessage?.sender === 'Conductor' ? 'conductor' : 'cliente'}`);
                setUnreadChatRouteIds(prev => prev.includes(route.id) ? prev : [...prev, route.id]);
            }
            previousIncomingChatRef.current.set(route.id, lastKey);

            const previousStatus = previousRouteStatusRef.current.get(route.id);
            if (previousStatus && previousStatus !== 'Cancelado' && route.status === 'Cancelado') {
                playControlRoomAlert('Viaje cancelado por conductor');
                setUnreadCancellationRouteIds(prev => prev.includes(route.id) ? prev : [...prev, route.id]);
            }
            previousRouteStatusRef.current.set(route.id, route.status || '');
        });
        setLiveRoutes(routesArr);
        setActiveAlertsCount(routesArr.filter(isDispatcherNotificationUnread).length);
        setSelectedRoute(prev => prev ? (routesArr.find(r => r.id === prev.id) || prev) : null);
        setChatModalRoute(prev => prev ? (routesArr.find(r => r.id === prev.id) || prev) : null);
    });

    const qDrivers = query(collection(db, "conductores"));
    const unsubDrivers = onSnapshot(qDrivers, (snapshot) => {
        const driversArr = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        const approvedDrivers = driversArr
            .filter(driver => driver?.status === 'Aprobado')
            .sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'es'));
        setAllDrivers(approvedDrivers);
        setOnlineDrivers(approvedDrivers.filter(driver => driver?.isOnline));
    });

    return () => { unsubRoutes(); unsubDrivers(); };
  }, [currentUser?.id, currentUser?.role]);



  useEffect(() => {
      const proximityIds = liveRoutes.filter(isDispatcherNotificationUnread).map(route => route.id);
      const cancellationIds = liveRoutes.filter(isDispatcherCancellationUnread).map(route => route.id);
      setActiveAlertsCount(new Set([...proximityIds, ...cancellationIds, ...unreadChatRouteIds, ...unreadCancellationRouteIds]).size);
  }, [liveRoutes, unreadChatRouteIds, unreadCancellationRouteIds]);

  useEffect(() => {
      const interval = setInterval(() => setClockTick(Date.now()), 5000);
      return () => clearInterval(interval);
  }, []);

  useEffect(() => {
      if (!currentUser || currentUser?.role === 'EmpresaMonitor') return;

      const overdue = liveRoutes.filter(route => isOverdueUnexecutedRoute(route, clockTick));
      if (overdue.length === 0) return;

      overdue.slice(0, 20).forEach(route => {
          const routeRef = doc(db, 'rutas', route.id);

          // El monitor puede tener un snapshot unos milisegundos detrás del conductor.
          // Releemos el documento dentro de una transacción antes de marcarlo como
          // "No realizado" para no pisar un Inicio de viaje que acaba de guardarse.
          runTransaction(db, async transaction => {
              const freshSnapshot = await transaction.get(routeRef);
              if (!freshSnapshot.exists()) return;

              const freshRoute = {
                  id: freshSnapshot.id,
                  ...freshSnapshot.data()
              };
              const nowMs = Date.now();

              if (!isOverdueUnexecutedRoute(freshRoute, nowMs)) return;

              const now = new Date(nowMs).toISOString();
              transaction.update(routeRef, {
                  status: 'No realizado',
                  reviewRequired: true,
                  reviewReason: 'Servicio vencido sin inicio registrado',
                  missedTripAt: now,
                  missedTripPreviousStatus: freshRoute?.status || '',
                  ofertaEstado: 'Vencida',
                  ofertaPara: '',
                  ofertaNombre: '',
                  'proximityAlert.active': false,
                  lastUpdate: now
              });
          }).catch(error => console.warn('No se pudo archivar un servicio vencido:', route.id, error));
      });
  }, [liveRoutes, clockTick, currentUser?.id, currentUser?.role]);

  useEffect(() => {
      if (selectedRouteListenerRef.current) {
          selectedRouteListenerRef.current();
          selectedRouteListenerRef.current = null;
      }

      if (!selectedRoute?.id) return undefined;

      selectedRouteListenerRef.current = onSnapshot(
          doc(db, 'rutas', selectedRoute.id),
          (snapshot) => {
              if (!snapshot.exists()) return;
              const updatedRoute = { id: snapshot.id, ...snapshot.data() };
              setSelectedRoute(updatedRoute);
              setChatModalRoute(prev => prev?.id === updatedRoute.id ? updatedRoute : prev);
          },
          (listenerError) => console.error('No se pudo actualizar el monitor del viaje:', listenerError)
      );

      return () => {
          selectedRouteListenerRef.current?.();
          selectedRouteListenerRef.current = null;
      };
  }, [selectedRoute?.id]);

  // 2. EL CEREBRO DE AUTO-ASIGNACIÓN
  useEffect(() => {
      const viajesParaAsignar = liveRoutes.filter(r => r.status === 'Pendiente' && !r.driverId && r.serviceType === 'Prioritario' && r.ofertaEstado !== 'Pendiente');

      if (viajesParaAsignar.length === 0 || onlineDrivers.length === 0) return;

      viajesParaAsignar.forEach(async (viaje) => {
          const choferesOcupadosIds = liveRoutes.filter(r => r.status === 'En Ruta' && r.driverId).map(r => r.driverId);
          const choferesQueRechazaron = viaje.rechazadoPor || [];

          const routeCountry = getRouteCountry(viaje);
          const choferesElegibles = onlineDrivers.filter(d => 
              !choferesOcupadosIds.includes(d.id) &&
              !choferesQueRechazaron.includes(d.id) &&
              (!routeCountry || routeCountry === 'Sin ubicación' || routeCountry === 'Otros' || getDriverCountry(d) === routeCountry)
          );

          if (choferesElegibles.length === 0) return;

          let choferMasCercano = null;
          let menorDistancia = Infinity;
          let menorEsperaMinutos = Infinity;

          choferesElegibles.forEach(chofer => {
              const dist = (chofer.currentLocation && viaje.startCoords)
                  ? getDistance(chofer.currentLocation, viaje.startCoords)
                  : Infinity;
              const esperaMinutos = estimatePickupMinutes(dist);

              if (
                  Number.isFinite(dist) &&
                  dist <= AUTO_ASSIGN_RADIUS_KM &&
                  esperaMinutos <= AUTO_ASSIGN_MAX_PICKUP_MINUTES &&
                  (esperaMinutos < menorEsperaMinutos || (esperaMinutos === menorEsperaMinutos && dist < menorDistancia))
              ) {
                  menorDistancia = dist;
                  menorEsperaMinutos = esperaMinutos;
                  choferMasCercano = chofer;
              }
          });

          if (choferMasCercano) {
              try {
                  await updateDoc(doc(db, "rutas", viaje.id), {
                      ofertaPara: choferMasCercano.id,
                      ofertaNombre: choferMasCercano.name,
                      ofertaEstado: 'Pendiente',
                      ofertaTiempo: new Date().getTime(),
                      assignmentDistanceMeters: Math.round(menorDistancia * 1000),
                      assignmentEtaMinutes: menorEsperaMinutos,
                      assignmentSearchRadiusKm: AUTO_ASSIGN_RADIUS_KM,
                      assignmentMaxEtaMinutes: AUTO_ASSIGN_MAX_PICKUP_MINUTES,
                      assignmentCountry: routeCountry
                  });
              } catch (assignmentError) {
                  console.error('No se pudo asignar automáticamente el viaje:', assignmentError);
              }
          }
      });
  }, [liveRoutes, onlineDrivers]);

  useEffect(() => { if (chatScrollRef.current) chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight; }, [chatModalRoute?.chat]);

  // Lógica para calcular la rotación del coche con filtro estabilizador
  useEffect(() => {
      if (selectedRoute?.status === 'En Ruta' && selectedRoute?.currentLocation && window.google?.maps?.geometry) {
          const loc = selectedRoute.currentLocation;
          if (prevLocRef.current) {
              const p1 = new window.google.maps.LatLng(prevLocRef.current.lat, prevLocRef.current.lng);
              const p2 = new window.google.maps.LatLng(loc.lat, loc.lng);
              const dist = window.google.maps.geometry.spherical.computeDistanceBetween(p1, p2);
              
              if (dist > 3) {
                  const newHeading = window.google.maps.geometry.spherical.computeHeading(p1, p2);
                  setCarHeading(newHeading);
                  prevLocRef.current = loc;
              }
          } else {
              prevLocRef.current = loc;
          }
      } else if (!selectedRoute?.id) {
          prevLocRef.current = null;
      }
  }, [selectedRoute?.id, selectedRoute?.currentLocation, selectedRoute?.status]);

  const focusSelectedRoute = useCallback((map = mapRef.current, forceFit = false) => {
      if (!map || !isLoaded || !selectedRoute || !window.google?.maps) return;
      if (manualMapInteraction && !forceFit) return;

      programmaticCameraRef.current = true;
      try {
          const currentLocation = getBestDriverLocation(selectedRoute, onlineDrivers);
          const path = getLiveGeometry(selectedRoute);

          if (followSelectedRoute && currentLocation && !forceFit) {
              map.panTo(currentLocation);
              const currentZoom = Number(map.getZoom?.());
              if (!Number.isFinite(currentZoom) || currentZoom < 15) map.setZoom(16);
              return;
          }

          const points = [
              ...path,
              normalizePoint(selectedRoute.startCoords),
              ...(Array.isArray(selectedRoute.waypointsData) ? selectedRoute.waypointsData.map(normalizePoint) : []),
              normalizePoint(selectedRoute.endCoords),
              currentLocation
          ].filter(Boolean);

          if (points.length > 1) {
              const bounds = new window.google.maps.LatLngBounds();
              points.forEach(point => bounds.extend(point));
              map.fitBounds(bounds, 48);
          } else if (points[0]) {
              map.panTo(points[0]);
              map.setZoom(15);
          }
      } catch (error) {
          console.error('No se pudo enfocar el viaje en el mapa:', error);
      } finally {
          setTimeout(() => { programmaticCameraRef.current = false; }, 300);
      }
  }, [isLoaded, selectedRoute, followSelectedRoute, manualMapInteraction, onlineDrivers]);

  useEffect(() => {
      if (activeTab !== 'monitoreo' || !mapRef.current || manualMapInteraction) return;
      const timer = setTimeout(() => {
          try {
              window.google?.maps?.event?.trigger(mapRef.current, 'resize');
              focusSelectedRoute(mapRef.current, false);
          } catch (error) {
              console.error('No se pudo restaurar el monitor:', error);
          }
      }, 250);
      return () => clearTimeout(timer);
  }, [activeTab, selectedRoute?.id, isLoaded, focusSelectedRoute, followSelectedRoute, manualMapInteraction]);

  useEffect(() => {
      if (activeTab !== 'monitoreo' || !followSelectedRoute || selectedRoute?.status !== 'En Ruta') return;
      focusSelectedRoute();
  }, [activeTab, followSelectedRoute, selectedRoute?.status, selectedRoute?.currentLocation?.lat, selectedRoute?.currentLocation?.lng, selectedRoute?.liveNavigation?.updatedAt, focusSelectedRoute]);

  const handleMapLoad = useCallback((map) => {
      mapRef.current = map;
      programmaticCameraRef.current = true;
      setTimeout(() => {
          if (selectedRoute) focusSelectedRoute(map, !followSelectedRoute);
          setTimeout(() => { programmaticCameraRef.current = false; }, 500);
      }, 100);
  }, [focusSelectedRoute, followSelectedRoute, selectedRoute]);

  const handleUserMapInteraction = useCallback(() => {
      if (programmaticCameraRef.current) return;
      setManualMapInteraction(true);
      setFollowSelectedRoute(false);
  }, []);

  const selectDriverOnMonitor = useCallback((driver) => {
      setSelectedDriverId(driver?.id || null);
      // Limpiamos primero la selección anterior para que nunca sobreviva
      // visualmente la ruta de otro conductor.
      setSelectedRoute(null);
      setManualMapInteraction(false);

      if (!driver) {
          setFollowSelectedRoute(false);
          return;
      }

      const activeDriverRoute = findActiveRouteForDriver(liveRoutes, driver);
      if (activeDriverRoute) {
          setSelectedRoute(activeDriverRoute);
          setFollowSelectedRoute(true);
          return;
      }

      setFollowSelectedRoute(false);
      const point = normalizePoint(driver.currentLocation);
      if (point && mapRef.current) {
          programmaticCameraRef.current = true;
          try {
              mapRef.current.panTo(point);
              mapRef.current.setZoom(16);
          } finally {
              setTimeout(() => { programmaticCameraRef.current = false; }, 250);
          }
      }
  }, [liveRoutes]);

  useEffect(() => {
      if (!isLoaded || selectedRoute || !mapRef.current || !window.google?.maps || onlineDrivers.length === 0) return;
      const effectiveCountry = driverCountryFilter === 'Local' ? detectedLocalCountry : driverCountryFilter;
      const countryDrivers = onlineDrivers.filter(driver => !effectiveCountry || effectiveCountry === 'Todos' || getDriverCountry(driver) === effectiveCountry);
      const points = countryDrivers.map(driver => normalizePoint(driver.currentLocation)).filter(Boolean);
      if (!points.length) return;
      programmaticCameraRef.current = true;
      try {
          if (points.length === 1) {
              mapRef.current.panTo(points[0]);
              mapRef.current.setZoom(13);
          } else {
              const bounds = new window.google.maps.LatLngBounds();
              points.forEach(point => bounds.extend(point));
              mapRef.current.fitBounds(bounds, 60);
          }
      } finally {
          setTimeout(() => { programmaticCameraRef.current = false; }, 300);
      }
  }, [isLoaded, selectedRoute?.id, onlineDrivers, driverCountryFilter, detectedLocalCountry]);

  // Seguimiento independiente del viaje: permite seguir a un conductor que ya terminó
  // mientras conserve la app encendida y su estado En Línea.
  useEffect(() => {
      if (!selectedDriverId || selectedRoute || manualMapInteraction || !mapRef.current) return;
      const driver = onlineDrivers.find(item => item.id === selectedDriverId);
      const point = normalizePoint(driver?.currentLocation);
      if (!point) return;

      programmaticCameraRef.current = true;
      try {
          mapRef.current.panTo(point);
          const currentZoom = Number(mapRef.current.getZoom?.());
          if (!Number.isFinite(currentZoom) || currentZoom < 15) mapRef.current.setZoom(16);
      } finally {
          setTimeout(() => { programmaticCameraRef.current = false; }, 250);
      }
  }, [selectedDriverId, selectedRoute?.id, onlineDrivers, manualMapInteraction]);

  const updateRouteStatus = async (id, status, updates = {}) => {
      try {
          await updateDoc(doc(db, 'rutas', id), { status, ...updates });
      } catch (error) {
          console.error('No se pudo actualizar el viaje:', error);
      }
  };

  const handleStartTrip = (id) => {
      const now = new Date();
      return updateRouteStatus(id, 'En Ruta', {
          actualStartTime: now.toLocaleTimeString('es-419', { hour: '2-digit', minute: '2-digit' }),
          actualStartTimestamp: now.toISOString(),
          navigationStartedAt: now.toISOString()
      });
  };

  const handleEndTrip = (id) => {
      const now = new Date();
      return updateRouteStatus(id, 'Finalizado', {
          endTime: now.toLocaleTimeString('es-419', { hour: '2-digit', minute: '2-digit' }),
          actualEndTime: now.toLocaleTimeString('es-419', { hour: '2-digit', minute: '2-digit' }),
          actualEndTimestamp: now.toISOString(),
          finishedAt: now.toISOString(),
          ofertaEstado: 'Finalizada',
          ofertaPara: '',
          ofertaNombre: '',
          reviewRequired: false,
          'proximityAlert.active': false
      });
  };

  const handleCancelTrip = async (route) => {
      if (!route?.id) return;
      if (['Finalizado', 'Completado'].includes(route.status)) {
          alert('Un viaje finalizado no puede cancelarse. Debe conservarse para auditoría.');
          return;
      }
      if (route.status === 'Cancelado') return;

      const hasExecution = Boolean(
          route.status === 'En Ruta' ||
          route.actualStartTimestamp ||
          route.firstStopAttendedTimestamp ||
          (Array.isArray(route.stopEvents) && route.stopEvents.length > 0)
      );

      const reason = window.prompt(
          hasExecution
              ? 'El viaje ya tiene ejecución registrada. Escribe el motivo de cancelación (mínimo 5 caracteres):'
              : 'Escribe el motivo de cancelación (mínimo 5 caracteres):',
          ''
      );
      if (reason === null) return;
      if (String(reason).trim().length < 5) {
          alert('Indica un motivo de cancelación más claro.');
          return;
      }

      const confirmationText = hasExecution
          ? 'Este viaje ya inició o tiene actividad auditada. La información se conservará y el viaje quedará marcado como CANCELADO. ¿Confirmas?'
          : '¿Confirmas cancelar este viaje? La ruta se conservará en historial para auditoría.';
      if (!window.confirm(confirmationText)) return;

      const plannedDistanceKm = Math.max(
          0,
          Number(route?.originalPlan?.totalDistance) || 0,
          Number(route?.technicalData?.totalDistance) || 0
      );
      const executedDistanceKm = hasExecution
          ? Math.max(
              0,
              Number(route?.realDistanceDriven) || 0,
              Number(route?.officialGoogleDistanceKm) || 0,
              Number(route?.googleMatchedDistanceKm) || 0,
              Number(route?.actualDistanceKm) || 0
          )
          : 0;

      const now = new Date().toISOString();
      try {
          await updateDoc(doc(db, 'rutas', route.id), {
              status: 'Cancelado',
              cancelReason: String(reason).trim(),
              canceledAt: now,
              canceledBy: currentUser?.name || 'Despacho',
              cancelPreviousStatus: route.status || '',
              cancelExecutionStarted: hasExecution,
              cancelPlannedDistanceKm: Math.round(plannedDistanceKm * 100) / 100,
              cancelExecutedDistanceKm: Math.round(executedDistanceKm * 100) / 100,
              cancelDistancePolicy: 'planned_kept_for_audit_executed_counts_operational',
              ofertaEstado: 'Cancelada',
              ofertaPara: '',
              ofertaNombre: '',
              cancellationDistance: {
                  executionStarted: hasExecution,
                  plannedDistanceKm: Math.round(plannedDistanceKm * 100) / 100,
                  executedDistanceKm: Math.round(executedDistanceKm * 100) / 100,
                  policy: 'planned_kept_for_audit_executed_counts_operational'
              },
              'proximityAlert.active': false,
              lastUpdate: now
          });
          if (selectedRoute?.id === route.id) setSelectedRoute(prev => prev ? { ...prev, status: 'Cancelado', cancelReason: String(reason).trim(), canceledAt: now } : prev);
      } catch (error) {
          console.error('No se pudo cancelar el viaje:', error);
          alert('No fue posible cancelar el viaje. Revisa la conexión.');
      }
  };
  
  const saveTimeEdit = async () => {
      if (!editingRoute) return;
      const actualStartTime = editingRoute.actualStartTime || '';
      const actualEndTime = editingRoute.actualEndTime || editingRoute.endTime || '';
      const newStatus = actualEndTime ? 'Finalizado' : (actualStartTime ? 'En Ruta' : editingRoute.status);
      const updates = {
          actualStartTime,
          actualEndTime,
          endTime: actualEndTime
      };

      if (actualStartTime && !editingRoute.actualStartTimestamp) updates.actualStartTimestamp = new Date().toISOString();
      if (actualEndTime && !editingRoute.actualEndTimestamp) {
          updates.actualEndTimestamp = new Date().toISOString();
          updates.finishedAt = updates.actualEndTimestamp;
      }

      await updateRouteStatus(editingRoute.id, newStatus, updates);
      setEditingRoute(null);
  };

  // LÓGICA DE REASIGNACIÓN
  const confirmReassignDriver = async () => {
      if (!newDriverSelection || !reassigningRoute) return alert("Selecciona un conductor primero.");
      if (isClosedOperationalRoute(reassigningRoute)) {
          setReassigningRoute(null);
          setNewDriverSelection('');
          return alert('Este viaje ya está en historial y no puede reasignarse.');
      }
      const selectedDriverObj = allDrivers.find(d => d.id === newDriverSelection);
      if (!selectedDriverObj) return alert('No se encontró el conductor seleccionado.');

      try {
          await updateDoc(doc(db, "rutas", reassigningRoute.id), {
              driver: selectedDriverObj.name,
              driverId: selectedDriverObj.id,
              status: 'Aceptada', // Se reinicia a Aceptada para que el nuevo chofer inicie el viaje
              ofertaEstado: null,
              ofertaPara: null,
              ofertaNombre: null,
              rechazadoPor: [] // Limpiamos rechazos por si acaso
          });
          setReassigningRoute(null);
          setNewDriverSelection('');
      } catch (error) {
          console.error("Error reasignando:", error);
          alert("Hubo un error al reasignar el viaje.");
      }
  };

  const forwardLatestToSupervisor = () => {
      if (!chatModalRoute) return;
      const chat = Array.isArray(chatModalRoute.chat) ? chatModalRoute.chat : [];
      const lastIncoming = [...chat].reverse().find(item => !['Despacho', 'Sistema'].includes(item?.sender));
      const text = [
          'TripLogix - Torre de Control',
          chatModalRoute.driver ? `Conductor: ${chatModalRoute.driver}` : '',
          chatModalRoute.client ? `Servicio: ${chatModalRoute.client}` : '',
          lastIncoming ? `Mensaje: ${lastIncoming.text || ''}` : 'Revisar viaje en Torre de Control.',
          `Viaje: ${chatModalRoute.id}`
      ].filter(Boolean).join('\n');
      window.open(`https://wa.me/${CONTROL_ROOM_FORWARD_PHONE}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  };

  const sendDispatchMessage = async () => {
      if (!chatInput.trim() || !chatModalRoute || !currentUser) return;
      const msg = { sender: 'Despacho', text: chatInput.trim(), time: new Date().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}), timestamp: new Date().toISOString(), sentBy: currentUser.name };
      try {
          await updateDoc(doc(db, "rutas", chatModalRoute.id), { chat: arrayUnion(msg) });
          setChatInput('');
      } catch (messageError) {
          console.error('No se pudo enviar el mensaje del despacho:', messageError);
      }
  };

  const getHistoryRouteDateKey = (ruta) => {
      const explicitDate = String(ruta?.scheduledDate || ruta?.finalDate || '').trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(explicitDate)) return explicitDate.slice(0, 10);

      const timestamp = getTimestampMs(
          (ruta?.status === 'Cancelado' ? getCancellationTimestamp(ruta) : null) ||
          ruta?.actualStartTimestamp ||
          ruta?.actualEndTimestamp ||
          ruta?.finishedAt ||
          ruta?.createdDate
      );

      if (!timestamp) return '';

      const date = new Date(timestamp);
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
  };

  const getHistoryServiceKind = (ruta) => {
      const serviceType = String(ruta?.serviceType || '').toLowerCase();
      if (serviceType.includes('prioritario') || serviceType.includes('inmediato')) return 'Inmediatos';
      return 'Programados';
  };

const getFilteredAndSortedRoutes = () => {
    let filtered = liveRoutes.filter(ruta => viewHistory
        ? isClosedOperationalRoute(ruta)
        : !isClosedOperationalRoute(ruta)
    );

    if (viewHistory && historyServiceFilter === 'Cancelados') {
        filtered = filtered.filter(ruta => ruta?.status === 'Cancelado');
    } else if (viewHistory && historyServiceFilter === 'No realizados') {
        filtered = filtered.filter(ruta => ruta?.status === 'No realizado');
    } else if (viewHistory && historyServiceFilter !== 'Todos') {
        filtered = filtered.filter(ruta => getHistoryServiceKind(ruta) === historyServiceFilter);
    }

    if (viewHistory && historyDateFilter) {
        filtered = filtered.filter(ruta => getHistoryRouteDateKey(ruta) === historyDateFilter);
    }

    if (!viewHistory) {
        const search = normalizeRouteSearchText(routeSearchTerm);

        if (search) {
            filtered = filtered.filter(ruta => {
                const haystack = normalizeRouteSearchText([
                    ruta?.id,
                    ruta?.driver,
                    ruta?.client,
                    ruta?.start,
                    ruta?.origin,
                    ruta?.end,
                    ruta?.destination,
                    getRouteDirectionLabel(ruta),
                    getRouteScheduledDateKey(ruta),
                    getRouteScheduledTimeText(ruta),
                    ruta?.status
                ].filter(Boolean).join(' | '));

                return haystack.includes(search);
            });
        }

        if (routeDriverFilter !== 'Todos') {
            filtered = filtered.filter(ruta => String(ruta?.driver || '') === routeDriverFilter);
        }

        if (routeTimeFilter !== 'Todos') {
            filtered = filtered.filter(ruta => getRouteScheduledTimeText(ruta) === routeTimeFilter);
        }

        if (routeStatusFilter !== 'Todos') {
            filtered = filtered.filter(ruta => ruta?.status === routeStatusFilter);
        }
    }

    const effectiveCountry = driverCountryFilter === 'Local' ? detectedLocalCountry : driverCountryFilter;
    if (effectiveCountry && effectiveCountry !== 'Todos') {
        filtered = filtered.filter(ruta => {
            const routeCountry = getRouteCountry(ruta);
            return routeCountry === effectiveCountry || routeCountry === 'Sin ubicación';
        });
    }

    return filtered.sort((a, b) => {
        if (viewHistory) return getRouteAuditSortMs(b) - getRouteAuditSortMs(a);

        const aMs = getScheduledRouteMs(a);
        const bMs = getScheduledRouteMs(b);
        const aStatusRank = getRouteMonitorStatusRank(a);
        const bStatusRank = getRouteMonitorStatusRank(b);

        if (routeSortMode === 'Conductor') {
            const driverDiff = String(a?.driver || 'Sin conductor').localeCompare(
                String(b?.driver || 'Sin conductor'),
                'es'
            );
            if (driverDiff !== 0) return driverDiff;
            if (aMs !== bMs) return aMs - bMs;
            return aStatusRank - bStatusRank;
        }

        if (routeSortMode === 'Estado') {
            if (aStatusRank !== bStatusRank) return aStatusRank - bStatusRank;
            if (aMs !== bMs) return aMs - bMs;
            return String(a?.driver || '').localeCompare(String(b?.driver || ''), 'es');
        }

        if (routeSortMode === 'Operativo') {
            if (a.status === 'En Ruta' && b.status !== 'En Ruta') return -1;
            if (b.status === 'En Ruta' && a.status !== 'En Ruta') return 1;
            if (a.serviceType === 'Prioritario' && b.serviceType !== 'Prioritario') return -1;
            if (b.serviceType === 'Prioritario' && a.serviceType !== 'Prioritario') return 1;

            const now = Date.now();
            const aPast = aMs < now && a.status !== 'En Ruta';
            const bPast = bMs < now && b.status !== 'En Ruta';
            if (aPast !== bPast) return aPast ? 1 : -1;
            return aMs - bMs;
        }

        // Orden por hora (predeterminado):
        // 1) rutas activas y del día, 2) futuras, 3) rezagadas de días anteriores.
        // Dentro de cada grupo manda la hora planificada; el estado sólo desempata.
        const aBucket = getRouteMonitorDateBucket(a);
        const bBucket = getRouteMonitorDateBucket(b);
        if (aBucket !== bBucket) return aBucket - bBucket;
        if (aMs !== bMs) return aMs - bMs;
        if (aStatusRank !== bStatusRank) return aStatusRank - bStatusRank;

        const driverDiff = String(a?.driver || '').localeCompare(String(b?.driver || ''), 'es');
        if (driverDiff !== 0) return driverDiff;

        return String(a?.id || '').localeCompare(String(b?.id || ''), 'es');
    });
};


  const rutasVisibles = getFilteredAndSortedRoutes();
  const activeRouteDriverOptions = Array.from(new Set(
      liveRoutes
          .filter(route => !CLOSED_OPERATIONAL_STATUSES.includes(route?.status))
          .map(route => String(route?.driver || '').trim())
          .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b, 'es'));

  const activeRouteTimeOptions = Array.from(new Set(
      liveRoutes
          .filter(route => !CLOSED_OPERATIONAL_STATUSES.includes(route?.status))
          .map(getRouteScheduledTimeText)
          .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b, 'es'));
  const effectiveDriverCountry = driverCountryFilter === 'Local' ? detectedLocalCountry : driverCountryFilter;
  const visibleOnlineDrivers = onlineDrivers.filter(driver => !effectiveDriverCountry || effectiveDriverCountry === 'Todos' || getDriverCountry(driver) === effectiveDriverCountry);
  const selectedRouteGeometry = selectedRoute && !isClosedOperationalRoute(selectedRoute) ? getLiveGeometry(selectedRoute) : [];
  const selectedPlannedGeometry = selectedRoute ? getPlannedGeometry(selectedRoute) : [];
  const selectedTravelledSegments = selectedRoute ? splitGpsTraceSegments(selectedRoute?.rutaReal) : [];
  const selectedRouteDriverLocation = selectedRoute ? getBestDriverLocation(selectedRoute, onlineDrivers) : null;
  const selectedPassengerNames = selectedRoute ? getRoutePassengerNames(selectedRoute) : [];
  const selectedLastUpdateMs = getLastRouteUpdateMs(selectedRoute);
  const selectedUpdateAgeSeconds = selectedLastUpdateMs ? Math.max(0, Math.floor((clockTick - selectedLastUpdateMs) / 1000)) : null;
  const selectedSignalState = selectedUpdateAgeSeconds === null
      ? 'unknown'
      : selectedUpdateAgeSeconds > 60
          ? 'stale'
          : selectedUpdateAgeSeconds > 30
              ? 'delayed'
              : 'live';
  const activeNotificationRoutes = liveRoutes.filter(route => isDispatcherNotificationUnread(route) || isDispatcherCancellationUnread(route) || unreadChatRouteIds.includes(route.id) || unreadCancellationRouteIds.includes(route.id));
  const selectedOnlineDriver = onlineDrivers.find(driver => driver.id === selectedDriverId) || null;

  if (restoringDispatcher) return <div className="min-h-screen grid place-items-center text-slate-500">Verificando sesión…</div>;
  if (!currentUser) return <Login onLogin={handleDispatcherLogin} />;

  if (currentUser?.role === 'EmpresaMonitor') {
      return <CompanyMonitor currentUser={currentUser} onLogout={handleDispatcherLogout} isLoaded={isLoaded} />;
  }

  return (
    <div className="flex flex-col md:flex-row h-[100dvh] bg-slate-50 font-sans overflow-hidden">
      <aside className="hidden md:flex w-20 xl:w-64 bg-slate-900 text-slate-300 flex-col shrink-0 transition-all duration-300">
        <div className="h-16 flex items-center justify-center px-3 xl:px-6 border-b border-slate-800 bg-slate-950">
           <img src="/logo.png" alt="TripLogix" className="h-8 w-auto mr-2" />
           <span className="hidden xl:inline text-white font-black text-lg uppercase tracking-wider">Trip<span className="text-orange-500">Logix</span></span>
        </div>
        <nav className="flex-1 p-2 xl:p-4 space-y-2">
          <button onClick={() => setActiveTab('monitoreo')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'monitoreo' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><Monitor className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Monitor en Vivo</span></button>
          <button onClick={() => setActiveTab('planificacion')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'planificacion' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><MapIcon className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Planificación</span></button>
          <button onClick={() => setActiveTab('clientes')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'clientes' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><Briefcase className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Clientes</span></button>
          <button onClick={() => setActiveTab('conductores')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'conductores' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><Users className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Conductores</span></button>
          <button onClick={() => setActiveTab('recuperaciones')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'recuperaciones' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><ShieldCheck className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Recuperaciones</span></button>
          <button onClick={() => setActiveTab('reportes')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'reportes' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><FileText className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Reportes</span></button>
          <button onClick={() => setActiveTab('accesos')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'accesos' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><KeyRound className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Accesos Empresas</span></button>
          <button onClick={() => setActiveTab('whatsapp')} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${activeTab === 'whatsapp' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20' : 'hover:bg-slate-800 hover:text-white'}`}><MessageSquare className="w-5 h-5" /><span className="hidden xl:inline font-bold text-sm">Configurar WhatsApp</span></button>
        </nav>
        <div className="p-2 xl:p-4 border-t border-slate-800 bg-slate-950">
            <button onClick={handleDispatcherLogout} className="w-full flex items-center justify-center gap-2 text-xs font-bold text-slate-500 hover:text-red-400 transition py-3 rounded-xl hover:bg-red-500/10"><X className="w-4 h-4"/> <span className="hidden xl:inline">CERRAR SESIÓN</span></button>
        </div>
      </aside>

      <main className="flex-1 flex flex-col min-w-0 min-h-0 relative overflow-hidden pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0">
        <header className="h-14 md:h-16 bg-white border-b border-slate-200 flex items-center justify-between px-3 sm:px-4 md:px-6 xl:px-8 shadow-sm z-10 shrink-0">
          <h1 className="text-base md:text-xl font-black text-slate-800 tracking-tight">{activeTab === 'monitoreo' && 'Torre de Control'}{activeTab === 'planificacion' && 'Planificación de Rutas'}{activeTab === 'clientes' && 'Cartera de Clientes'}{activeTab === 'conductores' && 'Directorio de Conductores'}{activeTab === 'recuperaciones' && 'Recuperación de Cuentas'}{activeTab === 'reportes' && 'Historial y Reportes'}{activeTab === 'accesos' && 'Accesos Empresariales'}{activeTab === 'whatsapp' && 'Configuración WhatsApp'}</h1>
          <div className="flex items-center gap-2 sm:gap-4">
              <button type="button" onClick={() => setShowNotifications(value => !value)} className="relative cursor-pointer p-2 rounded-xl hover:bg-slate-100 transition" aria-label="Ver notificaciones">
                  <Bell className="text-slate-400 hover:text-slate-800 w-6 h-6 transition" />
                  {activeAlertsCount > 0 && <span className="absolute top-0 right-0 h-4 w-4 bg-red-500 text-white text-[10px] font-bold flex items-center justify-center rounded-full border-2 border-white animate-pulse">{activeAlertsCount}</span>}
              </button>
              <div className="flex items-center gap-3 cursor-pointer hover:bg-slate-50 p-2 rounded-xl transition border border-transparent hover:border-slate-200">
                  <div className="w-9 h-9 rounded-xl bg-orange-100 flex items-center justify-center text-orange-600 font-black text-xs border border-orange-200">{currentUser.name.substring(0, 2).toUpperCase()}</div>
                  <div className="hidden sm:block leading-tight">
                      <p className="text-slate-800 font-bold text-sm">{currentUser.name}</p>
                      <p className="text-[10px] text-green-500 font-bold uppercase tracking-widest">● En Línea</p>
                  </div>
              </div>
              <button type="button" onClick={handleDispatcherLogout} title="Cerrar sesión" aria-label="Cerrar sesión" className="shrink-0 p-2 sm:px-3 sm:py-2 rounded-xl border border-slate-200 text-slate-500 hover:text-red-600 hover:bg-red-50 hover:border-red-200 transition flex items-center gap-2 text-xs font-black">
                  <LogOut className="w-4 h-4"/><span className="hidden md:inline">Salir</span>
              </button>
          </div>
        </header>

        {showNotifications && (
            <div className="fixed top-16 right-4 md:right-8 z-[2200] w-[min(92vw,380px)] max-h-[70vh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-slate-200 p-3">
                <div className="flex items-center justify-between px-2 py-2 border-b border-slate-100">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-orange-500">Notificaciones activas</p>
                        <p className="text-xs font-bold text-slate-500 mt-1">Llegadas, mensajes y cancelaciones que requieren atención.</p>
                    </div>
                    <button type="button" onClick={() => setShowNotifications(false)} className="p-2 rounded-lg hover:bg-slate-100 text-slate-400"><X className="w-4 h-4"/></button>
                </div>
                {activeNotificationRoutes.length === 0 ? (
                    <div className="py-8 text-center text-slate-400 text-xs font-bold">No hay alertas activas.</div>
                ) : (
                    <div className="space-y-2 mt-2">
                        {activeNotificationRoutes.map(route => (
                            <button key={route.id} type="button" onClick={async () => {
                                const readAt = new Date().toISOString();
                                const hasUnreadChat = unreadChatRouteIds.includes(route.id);
                                const hasUnreadCancellation = isDispatcherCancellationUnread(route) || unreadCancellationRouteIds.includes(route.id);
                                try {
                                    const readUpdates = {};
                                    if (isDispatcherNotificationUnread(route)) readUpdates.dispatcherNotificationReadAt = readAt;
                                    if (hasUnreadCancellation) readUpdates.dispatcherCancellationReadAt = readAt;
                                    if (Object.keys(readUpdates).length > 0) {
                                        await updateDoc(doc(db, 'rutas', route.id), readUpdates);
                                    }
                                } catch (error) {
                                    console.warn('No se pudo marcar la alerta como leída:', error);
                                }
                                setUnreadChatRouteIds(prev => prev.filter(id => id !== route.id));
                                setUnreadCancellationRouteIds(prev => prev.filter(id => id !== route.id));
                                if (hasUnreadCancellation || route.status === 'Cancelado') setViewHistory(true);
                                setActiveTab('monitoreo');
                                setSelectedDriverId(route.driverId || null);
                                setSelectedRoute({ ...route, dispatcherNotificationReadAt: readAt });
                                if (hasUnreadChat) setChatModalRoute(route);
                                setManualMapInteraction(false);
                                setFollowSelectedRoute(true);
                                setShowNotifications(false);
                            }} className={`w-full text-left p-3 rounded-xl border transition ${(isDispatcherCancellationUnread(route) || unreadCancellationRouteIds.includes(route.id)) ? 'border-red-200 bg-red-50 hover:bg-red-100' : 'border-orange-100 bg-orange-50 hover:bg-orange-100'}`}>
                                <p className={`text-[10px] font-black uppercase ${(isDispatcherCancellationUnread(route) || unreadCancellationRouteIds.includes(route.id)) ? 'text-red-600' : 'text-orange-600'}`}>{(isDispatcherCancellationUnread(route) || unreadCancellationRouteIds.includes(route.id)) ? 'Viaje cancelado' : unreadChatRouteIds.includes(route.id) ? 'Nuevo mensaje' : (route.proximityAlert?.passenger || 'Conductor próximo')}</p>
                                <p className="text-xs font-bold text-slate-800 mt-1">{route.driver || 'Conductor'} · {route.client || 'Servicio'}</p>
                                <p className="text-[10px] font-bold text-slate-500 mt-1">{(isDispatcherCancellationUnread(route) || unreadCancellationRouteIds.includes(route.id)) ? `Motivo: ${getCancellationReason(route)} · ${getCancellationActor(route)}` : unreadChatRouteIds.includes(route.id) ? 'Toca para abrir el monitor/chat' : `Llegada estimada: ${route.proximityAlert?.etaMins ?? '--'} min`}</p>
                            </button>
                        ))}
                    </div>
                )}
            </div>
        )}

        {activeTab === 'monitoreo' && (
            <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_24rem] overflow-y-auto overscroll-y-contain touch-pan-y xl:overflow-hidden p-2 sm:p-3 md:p-4 xl:p-6 gap-3 sm:gap-4 xl:gap-6 animate-[fadeIn_0.3s_ease-out]">
                {/* MAPA GOOGLE */}
                <div className={mapExpanded ? "fixed inset-0 z-[2400] bg-slate-200 overflow-hidden" : "relative h-[42vh] min-h-[300px] sm:h-[48vh] sm:min-h-[360px] xl:h-auto xl:min-h-0 bg-slate-200 rounded-2xl sm:rounded-3xl shadow-sm overflow-hidden border border-slate-200"}>
                    {isLoaded ? (
                        <GoogleMap 
                            mapContainerStyle={containerStyle} 
                            center={localMapCenter} 
                            zoom={12} 
                            onLoad={handleMapLoad}
                            onDragStart={handleUserMapInteraction}
                            onZoomChanged={handleUserMapInteraction}
                            options={{ mapId: "73f56298887c80075f6fc648", streetViewControl: false, mapTypeControl: false, gestureHandling: "greedy", fullscreenControl: false, zoomControl: true }}
                        >
                            {visibleOnlineDrivers.map(d => d.currentLocation && <Marker key={d.id} position={d.currentLocation} icon={{ path: window.google.maps.SymbolPath.CIRCLE, scale: mapExpanded ? 9 : 7, fillColor: "#22c55e", fillOpacity: 0.8, strokeWeight: 2, strokeColor: "white" }} title={`Operador: ${d.name}`} onClick={() => selectDriverOnMonitor(d)} />)}
                            {selectedRoute && (
                                <>
                                    {selectedPlannedGeometry.length > 1 && (
                                        <Polyline
                                            path={selectedPlannedGeometry}
                                            options={{ strokeColor: '#475569', strokeOpacity: 0.72, strokeWeight: 9, zIndex: 1 }}
                                        />
                                    )}
                                    {selectedTravelledSegments.map((segment, segmentIndex) => (
                                        <Polyline
                                            key={`gps-trace-${selectedRoute.id}-${segmentIndex}`}
                                            path={segment}
                                            options={{ strokeColor: '#2563eb', strokeOpacity: 0.95, strokeWeight: 5, zIndex: 3 }}
                                        />
                                    ))}
                                    {selectedRouteGeometry.length > 1 && (
                                        <Polyline
                                            path={selectedRouteGeometry}
                                            options={{ strokeColor: '#f97316', strokeOpacity: 0.98, strokeWeight: 5, zIndex: 2 }}
                                        />
                                    )}
                                    {normalizePoint(selectedRoute.startCoords) && <Marker position={normalizePoint(selectedRoute.startCoords)} icon={ICON_START} />}
                                    {Array.isArray(selectedRoute.waypointsData) && selectedRoute.waypointsData.map((wp, idx) => {
                                        const point = normalizePoint(wp);
                                        return point ? <Marker key={idx} position={point} icon={ICON_WAYPOINT} /> : null;
                                    })}
                                    {normalizePoint(selectedRoute.endCoords) && <Marker position={normalizePoint(selectedRoute.endCoords)} icon={ICON_END} />}

                                    {selectedRouteDriverLocation && selectedRoute.status === 'En Ruta' && (
                                        <Marker
                                            position={selectedRouteDriverLocation}
                                            icon={{
                                                path: window.google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
                                                scale: 7,
                                                fillColor: '#f97316',
                                                fillOpacity: 1,
                                                strokeWeight: 2,
                                                strokeColor: 'white',
                                                rotation: Number(selectedRoute.liveHeading ?? selectedRoute.liveNavigation?.heading ?? carHeading) || 0
                                            }}
                                            zIndex={999}
                                        />
                                    )}
                                </>
                            )}
                        </GoogleMap>
                    ) : <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-2"><Loader2 className="animate-spin w-8 h-8 text-orange-500"/><span className="text-xs font-bold uppercase tracking-widest">Cargando Mapas...</span></div>}

                    <div className="absolute top-4 right-4 z-[800] flex items-center gap-2">
                        {mapExpanded && (
                            <select
                                value={selectedDriverId || ''}
                                onChange={(event) => {
                                    const driver = onlineDrivers.find(item => item.id === event.target.value) || null;
                                    selectDriverOnMonitor(driver);
                                }}
                                className="bg-white/95 border border-slate-200 rounded-xl px-3 py-2.5 text-[10px] font-black text-slate-700 shadow-lg outline-none max-w-[250px]"
                                aria-label="Seleccionar conductor en pantalla completa"
                            >
                                <option value="">Seleccionar conductor...</option>
                                {visibleOnlineDrivers.slice().sort((a,b) => String(a.name || '').localeCompare(String(b.name || ''), 'es')).map(driver => (
                                    <option key={driver.id} value={driver.id}>{driver.name}</option>
                                ))}
                            </select>
                        )}
                        <select
                            value={driverCountryFilter}
                            onChange={(event) => {
                                setDriverCountryFilter(event.target.value);
                                setSelectedRoute(null);
                                setSelectedDriverId(null);
                                setManualMapInteraction(false);
                                setFollowSelectedRoute(false);
                            }}
                            className="bg-white/95 border border-slate-200 rounded-xl px-3 py-2.5 text-[10px] font-black uppercase tracking-widest text-slate-700 shadow-lg outline-none"
                            aria-label="Filtrar conductores por país"
                        >
                            <option value="Local">Mi país{detectedLocalCountry ? ` (${detectedLocalCountry})` : ''}</option>
                            <option value="Todos">Todos los países</option>
                            <option value="México">México</option>
                            <option value="Colombia">Colombia</option>
                            <option value="Otros">Otros</option>
                        </select>
                        <button
                            type="button"
                            onClick={() => {
                                setMapExpanded(value => !value);
                                setTimeout(() => {
                                    try { window.google?.maps?.event?.trigger(mapRef.current, 'resize'); } catch (_) {}
                                }, 120);
                            }}
                            className="bg-slate-900 text-white w-11 h-11 rounded-xl shadow-xl flex items-center justify-center hover:bg-slate-800 active:scale-95 transition"
                            title={mapExpanded ? 'Salir de pantalla completa' : 'Pantalla completa'}
                        >
                            {mapExpanded ? <Minimize2 className="w-5 h-5"/> : <Maximize2 className="w-5 h-5"/>}
                        </button>
                    </div>

                    {(selectedRoute || selectedOnlineDriver) && (
                        <div className="absolute top-[4.25rem] right-2 sm:right-4 z-[700] bg-slate-900/90 text-white px-2.5 py-1.5 sm:px-3 sm:py-2 rounded-xl shadow-lg border border-white/10 max-w-[155px] sm:max-w-[260px] pointer-events-none">
                            <p className="text-[7px] sm:text-[8px] font-black uppercase tracking-widest text-orange-300">Viendo conductor</p>
                            <p className="text-[10px] sm:text-xs font-black truncate">{selectedRoute?.driver || selectedOnlineDriver?.name || 'Conductor'}</p>
                            {selectedRoute && selectedPassengerNames.length > 0 && (
                                <p className="hidden sm:block text-[9px] font-bold text-slate-200 mt-1 line-clamp-2">
                                    Lleva: {selectedPassengerNames.join(' · ')}
                                </p>
                            )}
                        </div>
                    )}

                    {selectedRoute && (
                        <div className="absolute bottom-4 right-4 z-[700] bg-white/95 backdrop-blur border border-slate-200 rounded-xl px-3 py-2 shadow-lg">
                            <p className="text-[8px] font-black uppercase tracking-widest text-slate-500 mb-1.5">Lectura de ruta</p>
                            <div className="flex items-center gap-2 text-[9px] font-bold text-slate-700"><span className="w-5 h-1 rounded bg-blue-600"></span>Recorrido</div>
                            <div className="flex items-center gap-2 text-[9px] font-bold text-slate-700 mt-1"><span className="w-5 h-1.5 rounded bg-orange-500"></span>Por recorrer</div>
                            <div className="flex items-center gap-2 text-[9px] font-bold text-slate-700 mt-1"><span className="w-5 h-1 rounded bg-slate-500 opacity-50"></span>Plan original</div>
                        </div>
                    )}

                    {selectedRoute || selectedOnlineDriver ? (
                        <div className="absolute top-4 left-4 z-[500] flex items-center gap-2">
                            <button type="button" onClick={() => { setSelectedRoute(null); setSelectedDriverId(null); setManualMapInteraction(false); setFollowSelectedRoute(false); }} className="bg-white/95 backdrop-blur px-4 py-2.5 rounded-xl shadow-lg border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-700 hover:bg-slate-50">
                                Ver todos los conductores
                            </button>
                            {!selectedRoute && selectedOnlineDriver && <span className="bg-green-600 text-white px-3 py-2.5 rounded-xl shadow-lg text-[10px] font-black uppercase tracking-widest">Siguiendo: {selectedOnlineDriver.name}</span>}
                        </div>
                    ) : (
                        <div className="absolute top-4 left-4 bg-white/90 backdrop-blur px-5 py-3 rounded-2xl shadow-sm z-[500] border border-slate-100 max-w-xs"><h5 className="font-black text-slate-800 text-sm mb-1">Radar en Vivo</h5><p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></span> {visibleOnlineDrivers.length} unidades activas</p></div>
                    )}
                    
                    {selectedRoute?.status === 'En Ruta' && selectedRouteDriverLocation && (
                        <>
                            <div className={`absolute top-16 right-4 bg-white/95 backdrop-blur px-4 py-2.5 rounded-2xl shadow-lg z-[500] border flex items-center gap-2 ${selectedSignalState === 'stale' ? 'border-red-300' : selectedSignalState === 'delayed' ? 'border-amber-300' : selectedRoute.proximityAlert?.active ? 'border-orange-300' : 'border-green-200'}`}>
                                <div className={`w-2.5 h-2.5 rounded-full ${selectedSignalState === 'stale' ? 'bg-red-500' : selectedSignalState === 'delayed' ? 'bg-amber-500 animate-pulse' : selectedRoute.proximityAlert?.active ? 'bg-orange-500 animate-pulse' : 'bg-green-500 animate-pulse'}`}></div>
                                <div>
                                    <p className={`text-[10px] font-black uppercase tracking-widest ${selectedSignalState === 'stale' ? 'text-red-600' : selectedSignalState === 'delayed' ? 'text-amber-700' : selectedRoute.proximityAlert?.active ? 'text-orange-600' : 'text-slate-700'}`}>
                                        {selectedSignalState === 'stale' ? 'Señal sin actualizar' : selectedSignalState === 'delayed' ? 'Señal retrasada' : selectedRoute.proximityAlert?.active ? 'Conductor llegando' : 'GPS en vivo'}
                                    </p>
                                    <p className="text-[9px] font-bold text-slate-400 mt-0.5">
                                        {selectedUpdateAgeSeconds === null ? 'Sin hora de actualización' : `Último dato hace ${selectedUpdateAgeSeconds} s`}
                                    </p>
                                </div>
                            </div>

                            <div className="absolute bottom-4 left-4 z-[500] flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setManualMapInteraction(false);
                                        setFollowSelectedRoute(true);
                                        setTimeout(() => focusSelectedRoute(mapRef.current, false), 50);
                                    }}
                                    className={`px-4 py-3 rounded-2xl shadow-lg border text-[10px] font-black uppercase tracking-widest flex items-center gap-2 ${followSelectedRoute ? 'bg-orange-500 text-white border-orange-600' : 'bg-white text-slate-700 border-slate-200'}`}
                                >
                                    <LocateFixed className="w-4 h-4" /> Seguir unidad
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setManualMapInteraction(false);
                                        setFollowSelectedRoute(false);
                                        setTimeout(() => focusSelectedRoute(mapRef.current, true), 50);
                                    }}
                                    className={`px-4 py-3 rounded-2xl shadow-lg border text-[10px] font-black uppercase tracking-widest flex items-center gap-2 ${!followSelectedRoute ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200'}`}
                                >
                                    <RouteIcon className="w-4 h-4" /> Ver ruta completa
                                </button>
                            </div>
                        </>
                    )}
                </div>

                {/* LISTA LATERAL DE RUTAS */}
                <div className="w-full min-h-[420px] xl:min-h-0 bg-white rounded-3xl border border-slate-200 shadow-sm flex flex-col overflow-hidden">
                    <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center shrink-0">
                        <h2 className="font-black text-slate-800 flex items-center gap-2 text-sm uppercase tracking-widest"><Clock className="w-4 h-4 text-orange-500"/> {viewHistory ? 'Historial' : 'Activos'}</h2>
                        <button onClick={() => setViewHistory(!viewHistory)} className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] uppercase tracking-widest font-black transition ${viewHistory ? 'bg-slate-800 text-white shadow-md shadow-slate-800/20' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{viewHistory ? <><Eye className="w-3 h-3"/> Activos</> : <><History className="w-3 h-3"/> Pasados</>}</button>
                    </div>
                    
                    {viewHistory && (
                        <div className="px-5 py-3 border-b border-slate-100 bg-white grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
                            <select
                                value={historyServiceFilter}
                                onChange={(event) => setHistoryServiceFilter(event.target.value)}
                                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 bg-slate-50 outline-none focus:border-orange-400"
                            >
                                <option value="Todos">Todos los viajes</option>
                                <option value="Inmediatos">Inmediatos</option>
                                <option value="Programados">Programados</option>
                                <option value="Cancelados">Cancelados</option>
                                <option value="No realizados">No realizados / revisar</option>
                            </select>
                            <input
                                type="date"
                                value={historyDateFilter}
                                onChange={(event) => setHistoryDateFilter(event.target.value)}
                                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 bg-slate-50 outline-none focus:border-orange-400"
                                aria-label="Filtrar viajes pasados por fecha"
                            />
                            <button
                                type="button"
                                onClick={() => {
                                    setHistoryServiceFilter('Todos');
                                    setHistoryDateFilter('');
                                }}
                                className="px-3 py-2.5 rounded-xl border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-50"
                            >
                                Limpiar
                            </button>
                        </div>
                    )}

{!viewHistory && (
    <div className="px-5 py-3 border-b border-slate-100 bg-white space-y-2">
        <input
            type="search"
            value={routeSearchTerm}
            onChange={(event) => setRouteSearchTerm(event.target.value)}
            placeholder="Buscar conductor, cliente, origen, destino o ID..."
            className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 bg-slate-50 outline-none focus:border-orange-400"
        />

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <select
                value={routeDriverFilter}
                onChange={(event) => setRouteDriverFilter(event.target.value)}
                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 bg-slate-50 outline-none focus:border-orange-400"
            >
                <option value="Todos">Todos los conductores</option>
                {activeRouteDriverOptions.map(driverName => (
                    <option key={driverName} value={driverName}>{driverName}</option>
                ))}
            </select>

            <select
                value={routeTimeFilter}
                onChange={(event) => setRouteTimeFilter(event.target.value)}
                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 bg-slate-50 outline-none focus:border-orange-400"
            >
                <option value="Todos">Todas las horas</option>
                {activeRouteTimeOptions.map(time => (
                    <option key={time} value={time}>{time}</option>
                ))}
            </select>

            <select
                value={routeStatusFilter}
                onChange={(event) => setRouteStatusFilter(event.target.value)}
                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 bg-slate-50 outline-none focus:border-orange-400"
            >
                <option value="Todos">Todos los estados</option>
                <option value="En Ruta">En Ruta</option>
                <option value="Aceptada">Aceptada</option>
                <option value="Pendiente">Pendiente</option>
            </select>

            <select
                value={routeSortMode}
                onChange={(event) => setRouteSortMode(event.target.value)}
                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-black text-slate-700 bg-orange-50 outline-none focus:border-orange-400"
            >
                <option value="Hora">Orden: hora</option>
                <option value="Conductor">Orden: conductor</option>
                <option value="Estado">Orden: estado</option>
                <option value="Operativo">Orden: operativo</option>
            </select>
        </div>

        {(routeSearchTerm || routeDriverFilter !== 'Todos' || routeTimeFilter !== 'Todos' || routeStatusFilter !== 'Todos' || routeSortMode !== 'Hora') && (
            <div className="flex justify-end">
                <button
                    type="button"
                    onClick={() => {
                        setRouteSearchTerm('');
                        setRouteDriverFilter('Todos');
                        setRouteTimeFilter('Todos');
                        setRouteStatusFilter('Todos');
                        setRouteSortMode('Hora');
                    }}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-[9px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-50"
                >
                    Limpiar filtros
                </button>
            </div>
        )}
    </div>
)}

                    <div className="flex-1 overflow-y-auto p-5 space-y-4">
                        {rutasVisibles.length === 0 && <div className="text-center py-10 text-slate-400 text-sm font-medium"><p>{viewHistory ? 'No hay viajes pasados que coincidan con los filtros.' : 'No hay rutas pendientes hoy.'}</p></div>}

                        {rutasVisibles.map((ruta) => {
                            const hasChatOrEvidence = (ruta.chat && ruta.chat.length > 0) || (ruta.evidencias && ruta.evidencias.length > 0) || (ruta.evidenciasLlegada && ruta.evidenciasLlegada.length > 0) || (ruta.stopEvents && ruta.stopEvents.length > 0);
                            const routeUpdateMs = getLastRouteUpdateMs(ruta);
                            const routeUpdateAge = routeUpdateMs ? Math.max(0, Math.floor((clockTick - routeUpdateMs) / 1000)) : null;
                            const liveDistance = Number(ruta.liveNavigation?.distanceKm);
                            const liveDuration = Number(ruta.liveNavigation?.durationMinutes);
                            
                            return (
                                <div key={ruta.id} onClick={() => { setSelectedRoute(ruta); setManualMapInteraction(false); setFollowSelectedRoute(ruta.status === 'En Ruta'); }} className={`border-2 rounded-2xl p-4 transition-all shadow-sm cursor-pointer relative overflow-hidden ${selectedRoute?.id === ruta.id ? 'border-orange-500 bg-orange-50/30 shadow-orange-500/10' : 'bg-white border-slate-100 hover:border-slate-200 hover:shadow-md'} ${isCurrentProximityAlert(ruta) ? 'border-orange-400 bg-orange-50/50' : ''}`}>
<div className={`mb-3 rounded-2xl bg-slate-900 text-white p-3 shadow-sm ${isCurrentProximityAlert(ruta) ? 'mt-5' : ''}`}>
    <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className={`px-2.5 py-1 rounded-full text-[9px] font-black tracking-widest ${getRouteDirectionLabel(ruta) === 'SALIDA' ? 'bg-blue-500/20 text-blue-200 border border-blue-400/30' : getRouteDirectionLabel(ruta) === 'ENTRADA' ? 'bg-orange-500/20 text-orange-200 border border-orange-400/30' : 'bg-white/10 text-slate-200 border border-white/10'}`}>
                {getRouteDirectionLabel(ruta)}
            </span>
            <span className="text-[9px] font-black text-slate-300 truncate">
                {ruta.driver || 'Sin conductor'}
            </span>
        </div>
        <div className="text-right shrink-0">
            <p className="text-xl font-black text-orange-400 leading-none">
                {getRouteScheduledTimeText(ruta) || '--:--'}
            </p>
            <p className="text-[8px] font-bold text-slate-400 mt-1">
                {getRouteScheduledDateKey(ruta) || 'Sin fecha'}
            </p>
        </div>
    </div>

    <div className="mt-3 grid grid-cols-[1fr_auto_1fr] gap-2 items-start">
        <div className="min-w-0">
            <p className="text-[8px] font-black uppercase tracking-widest text-green-400">Origen</p>
            <p className="text-sm font-black leading-snug mt-1 line-clamp-2">
                {ruta.start || ruta.origin || 'Origen no registrado'}
            </p>
        </div>
        <div className="text-orange-400 font-black text-lg pt-4">→</div>
        <div className="min-w-0 text-right">
            <p className="text-[8px] font-black uppercase tracking-widest text-red-400">Destino</p>
            <p className="text-sm font-black leading-snug mt-1 line-clamp-2">
                {ruta.end || ruta.destination || 'Destino no registrado'}
            </p>
        </div>
    </div>

    <div className="mt-3 flex items-center justify-between gap-2">
        <p className="text-[9px] font-bold text-slate-300 truncate">
            Cliente: {ruta.client || 'Sin cliente'}
        </p>
        <span className={`px-2 py-1 rounded-full text-[8px] font-black ${ruta.status === 'En Ruta' ? 'bg-green-500 text-white' : ruta.status === 'Aceptada' ? 'bg-violet-500/30 text-violet-100' : 'bg-slate-700 text-slate-200'}`}>
            {ruta.status || 'Pendiente'}
        </span>
    </div>
</div>

                                    {isCurrentProximityAlert(ruta) && <div className="absolute top-0 left-0 right-0 bg-orange-500 text-white text-[10px] font-black text-center py-1 flex items-center justify-center gap-1 animate-pulse"><BellRing className="w-3 h-3"/> ¡LLEGANDO A: {ruta.proximityAlert.passenger.toUpperCase()}!</div>}

                                    <div className={`flex justify-between items-start mb-3 ${isCurrentProximityAlert(ruta) ? 'mt-4' : ''}`}>
                                        <div>
                                            {ruta.serviceType === 'Prioritario' ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-widest bg-orange-100 text-orange-700 mb-2"><Zap className="w-3 h-3 fill-orange-500 text-orange-600" /> INMEDIATO</span> : <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-widest bg-slate-100 text-slate-600 mb-2"><Calendar className="w-3 h-3" /> PROGRAMADO: {ruta.scheduledDate}</span>}
                                            <h4 className="font-black text-slate-800 text-sm truncate">{ruta.client}</h4>
                                            {getRoutePassengerNames(ruta).length > 0 && (
                                                <p className="text-[9px] font-bold text-slate-500 mt-1 line-clamp-2">
                                                    Pasajeros: {getRoutePassengerNames(ruta).join(' · ')}
                                                </p>
                                            )}
                                        </div>
                                        <button onClick={(e) => { e.stopPropagation(); setEditingRoute(ruta); }} className="text-slate-300 hover:text-orange-500 transition p-1 bg-slate-50 hover:bg-orange-50 rounded-lg"><Edit className="w-4 h-4" /></button>
                                    </div>

                                    {/* --- AQUÍ ESTÁ EL BOTÓN DE REASIGNACIÓN --- */}
                                    {!viewHistory && !isClosedOperationalRoute(ruta) && ruta.ofertaEstado === 'Pendiente' && !isEnterpriseAssignedRoute(ruta) ? (
                                        <div className="bg-yellow-50 border border-yellow-200 text-yellow-700 text-[10px] font-black px-3 py-2 rounded-xl uppercase flex items-center justify-between gap-2 mb-4 animate-pulse">
                                            <div className="flex items-center gap-2">
                                                <Loader2 className="w-3 h-3 animate-spin"/> OFRECIENDO A: {ruta.ofertaNombre?.split(' ')[0]}
                                            </div>
                                            <button onClick={(e) => { e.stopPropagation(); setReassigningRoute(ruta); }} className="px-2 py-1 bg-white border border-yellow-300 text-yellow-800 rounded hover:bg-yellow-100 transition shadow-sm">Cambiar</button>
                                        </div>
                                    ) : (
                                        <div className="flex justify-between items-center mb-4">
                                            <p className="text-xs text-slate-500 flex items-center gap-2"><Users className="w-4 h-4 text-slate-400"/> <span className="font-bold text-slate-700">{ruta.driver || 'Sin Asignar'}</span></p>
                                            {(ruta.status === 'Aceptada' || ruta.status === 'En Ruta' || ruta.status === 'Pendiente') && (
                                                <button onClick={(e) => { e.stopPropagation(); setReassigningRoute(ruta); }} className="text-[9px] font-black uppercase tracking-widest text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2 py-1.5 rounded-lg transition flex items-center gap-1 shadow-sm">
                                                    <RefreshCw className="w-3 h-3"/> Reasignar
                                                </button>
                                            )}
                                        </div>
                                    )}
                                    
                                    <div className="mb-2"><TripLogixWhatsAppActions route={ruta}/></div>
                                    <div className="flex gap-2 mb-4">
                                        <div className="flex-1 bg-slate-50 rounded-xl border border-slate-100 p-3 space-y-1.5">
                                            <div className="flex justify-between text-[10px] gap-3"><span className="text-slate-400 uppercase font-black tracking-widest">Programado:</span><span className="font-mono font-bold text-slate-700">{getPlannedStartTime(ruta) || '--:--'}</span></div>
                                            <div className="flex justify-between text-[10px] gap-3"><span className="text-slate-400 uppercase font-black tracking-widest">Inicio real:</span><span className="font-mono font-bold text-green-700">{getActualStartTime(ruta) || '--:--'}</span></div>
                                            <div className="flex justify-between text-[10px] gap-3"><span className="text-slate-400 uppercase font-black tracking-widest">Primer punto atendido:</span><span className="font-mono font-bold text-orange-700">{getFirstStopAttendedTime(ruta) || '--:--'}</span></div>
                                            <div className="flex justify-between text-[10px] gap-3"><span className="text-slate-400 uppercase font-black tracking-widest">Primer abordaje:</span><span className="font-mono font-bold text-blue-700">{getFirstBoardingTime(ruta) || '--:--'}</span></div>
                                            <div className="flex justify-between text-[10px] gap-3"><span className="text-slate-400 uppercase font-black tracking-widest">Fin real:</span><span className="font-mono font-bold text-slate-800">{getActualEndTime(ruta) || '--:--'}</span></div>
                                        </div>
                                        {(ruta.status === 'En Ruta' || hasChatOrEvidence || ruta.bitacora?.length > 0) && (
                                            <button onClick={(e) => { e.stopPropagation(); setUnreadChatRouteIds(prev => prev.filter(id => id !== ruta.id)); setChatModalRoute(ruta); }} className={`flex flex-col items-center justify-center px-4 rounded-xl border transition-colors ${hasChatOrEvidence ? 'bg-orange-100 text-orange-700 border-orange-200 hover:bg-orange-200' : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'} relative`}>
                                                <Monitor className="w-5 h-5"/>
                                                <span className="text-[9px] font-black uppercase tracking-widest mt-1">Monitor</span>
                                                {ruta.chat && ruta.chat.length > 0 && ruta.chat[ruta.chat.length-1].sender !== 'Despacho' && ruta.chat[ruta.chat.length-1].sender !== 'Sistema' && <div className="absolute top-1 right-1 w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse border-2 border-white"></div>}
                                            </button>
                                        )}
                                    </div>

                                    {ruta.status === 'En Ruta' && isCurrentProximityAlert(ruta) && ruta.proximityAlert?.etaMins && (
                                        <div className="mb-3 px-3 py-2 bg-green-50 border border-green-200 rounded-xl text-center">
                                            <p className="text-[10px] font-black text-green-700 uppercase tracking-widest flex items-center justify-center gap-1.5">
                                                <Clock className="w-3.5 h-3.5"/> LLEGADA ESTIMADA: {ruta.proximityAlert.etaMins} MIN A {(ruta.proximityAlert.passenger || getRouteCurrentStopLabel(ruta)).split(' ')[0].toUpperCase()}
                                            </p>
                                        </div>
                                    )}

                                    {ruta.status === 'En Ruta' && (
                                        <div className="mb-4 grid grid-cols-3 gap-2">
                                            <div className="rounded-xl bg-blue-50 border border-blue-100 p-2 text-center">
                                                <p className="text-[8px] font-black uppercase tracking-widest text-blue-500">Punto actual</p>
                                                <p className="text-[10px] font-black text-slate-700 truncate mt-1">{getRouteCurrentStopLabel(ruta)}</p>
                                            </div>
                                            <div className="rounded-xl bg-orange-50 border border-orange-100 p-2 text-center">
                                                <p className="text-[8px] font-black uppercase tracking-widest text-orange-500">Restante</p>
                                                <p className="text-[10px] font-black text-slate-700 mt-1">{Number.isFinite(liveDistance) ? `${liveDistance.toFixed(1)} km` : '--'}</p>
                                            </div>
                                            <div className={`rounded-xl border p-2 text-center ${routeUpdateAge !== null && routeUpdateAge > 60 ? 'bg-red-50 border-red-200' : routeUpdateAge !== null && routeUpdateAge > 30 ? 'bg-amber-50 border-amber-200' : 'bg-green-50 border-green-100'}`}>
                                                <p className="text-[8px] font-black uppercase tracking-widest text-slate-500">Actualización</p>
                                                <p className="text-[10px] font-black text-slate-700 mt-1">{routeUpdateAge === null ? '--' : `${routeUpdateAge} s`}</p>
                                                {Number.isFinite(liveDuration) && <p className="text-[8px] font-bold text-slate-400 mt-0.5">{Math.round(liveDuration)} min</p>}
                                            </div>
                                        </div>
                                    )}

                                    <div className="flex gap-2 flex-wrap">
                                        {!['Finalizado', 'Completado', 'Cancelado'].includes(ruta.status) && (
                                            <button onClick={(e) => { e.stopPropagation(); handleCancelTrip(ruta); }} className="px-3 bg-white hover:bg-red-50 text-red-600 border border-red-200 py-2.5 rounded-xl text-[9px] uppercase tracking-widest font-black flex items-center justify-center gap-1.5 transition shadow-sm" title="Cancelar conservando auditoría">
                                                <Ban className="w-3 h-3" /> CANCELAR
                                            </button>
                                        )}
                                        {ruta.status !== 'En Ruta' && !['Finalizado', 'Completado', 'Cancelado'].includes(ruta.status) && (<button onClick={(e) => { e.stopPropagation(); handleStartTrip(ruta.id); }} className="flex-1 bg-slate-800 hover:bg-slate-900 text-white py-2.5 rounded-xl text-[10px] uppercase tracking-widest font-black flex items-center justify-center gap-2 transition shadow-sm"><Play className="w-3 h-3 fill-current" /> INICIAR</button>)}
                                        {ruta.status === 'En Ruta' && (<button onClick={(e) => { e.stopPropagation(); handleEndTrip(ruta.id); }} className="flex-1 bg-red-500 hover:bg-red-600 text-white py-2.5 rounded-xl text-[10px] uppercase tracking-widest font-black flex items-center justify-center gap-2 transition shadow-sm animate-pulse shadow-red-500/20"><CheckSquare className="w-3 h-3" /> FINALIZAR</button>)}
                                        {['Finalizado', 'Completado'].includes(ruta.status) && <div className="w-full text-center text-[10px] tracking-widest font-black text-green-600 py-2.5 bg-green-50 rounded-xl border border-green-100 uppercase">✅ FINALIZADO</div>}
                                        {ruta.status === 'Cancelado' && <div className="w-full text-center text-[10px] tracking-widest font-black text-red-600 py-2.5 bg-red-50 rounded-xl border border-red-100 uppercase">✕ CANCELADO · {getCancellationReason(ruta)} · {getCancellationActor(ruta)}</div>}
{ruta.status === 'No realizado' && <div className="w-full text-center text-[10px] tracking-widest font-black text-amber-700 py-2.5 bg-amber-50 rounded-xl border border-amber-200 uppercase">⚠ NO REALIZADO · REVISAR POR COORDINACIÓN</div>}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        )}
        
        {activeTab === 'planificacion' && <SectionErrorBoundary><Planificacion currentUser={currentUser} /></SectionErrorBoundary>}
        {activeTab === 'clientes' && <SectionErrorBoundary><Clientes /></SectionErrorBoundary>}
        {activeTab === 'conductores' && <SectionErrorBoundary><Conductores /></SectionErrorBoundary>}
        {activeTab === 'recuperaciones' && <SectionErrorBoundary><Recuperaciones currentUser={currentUser} /></SectionErrorBoundary>}
        {activeTab === 'reportes' && <SectionErrorBoundary><Historial /></SectionErrorBoundary>}
        {activeTab === 'accesos' && <SectionErrorBoundary><AccesosEmpresas currentUser={currentUser} /></SectionErrorBoundary>}
        {activeTab === 'whatsapp' && <SectionErrorBoundary><TripLogixWhatsAppConfig /></SectionErrorBoundary>}
      </main>

      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-[2100] grid grid-cols-8 bg-slate-950 border-t border-slate-800 pb-[max(0.35rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(15,23,42,0.28)]">
          {[
              ['monitoreo', Monitor, 'Monitor'],
              ['planificacion', MapIcon, 'Planear'],
              ['clientes', Briefcase, 'Clientes'],
              ['conductores', Users, 'Choferes'],
              ['recuperaciones', ShieldCheck, 'Recuperar'],
              ['reportes', FileText, 'Reportes'],
              ['accesos', KeyRound, 'Accesos'],
              ['whatsapp', MessageSquare, 'WhatsApp']
          ].map(([tab, Icon, label]) => (
              <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`min-w-0 px-1 py-2 flex flex-col items-center justify-center gap-1 text-[9px] font-black ${activeTab === tab ? 'text-orange-400 bg-slate-900' : 'text-slate-400'}`}
              >
                  <Icon className="w-4 h-4"/>
                  <span className="truncate w-full text-center">{label}</span>
              </button>
          ))}
      </nav>

      {/* MODAL CHAT Y EVIDENCIAS */}
      {chatModalRoute && (
          <div className="fixed inset-0 z-[2600] flex items-center justify-center p-2 md:p-4 bg-slate-900/60 backdrop-blur-sm animate-[fadeIn_0.2s_ease-out]">
              <div className="bg-white w-full max-w-6xl h-[92dvh] rounded-[2rem] shadow-2xl flex flex-col xl:flex-row overflow-hidden border border-slate-200">
                  <div className="w-full xl:w-1/2 h-1/2 xl:h-full flex flex-col border-b xl:border-b-0 xl:border-r border-slate-200 bg-slate-50">
                      <div className="p-5 bg-slate-800 text-white flex justify-between items-center shadow-md z-10 shrink-0">
                          <div>
                              <h3 className="font-black text-sm uppercase tracking-widest flex items-center gap-2"><MessageSquare className="w-4 h-4"/> Registro de Chat</h3>
                              <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-1">Operador: <span className="text-white">{chatModalRoute.driver}</span></p>
                          </div>
                      </div>
                      <div ref={chatScrollRef} className="flex-1 overflow-y-auto p-6 space-y-4">
                          {(!chatModalRoute.chat || chatModalRoute.chat.length === 0) && <p className="text-center text-slate-400 text-xs font-bold mt-10 uppercase tracking-widest">Sin mensajes en esta ruta</p>}
                          {(chatModalRoute.chat || []).map((msg, i) => {
                              if (msg.sender === 'Sistema') return <div key={i} className="text-center"><span className="bg-red-50 text-red-600 border border-red-100 px-4 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest shadow-sm">{msg.text}</span></div>;
                              const isDespacho = msg.sender === 'Despacho';
                              return (
                                  <div key={i} className={`flex w-full ${isDespacho ? 'justify-end' : 'justify-start'}`}>
                                      <div className={`max-w-[85%] p-4 rounded-2xl shadow-sm ${isDespacho ? 'bg-orange-500 text-white rounded-tr-sm' : 'bg-white border border-slate-200 text-slate-700 rounded-tl-sm'}`}>
                                          <div className="flex justify-between items-center mb-1">
                                            <p className={`text-[9px] font-black uppercase tracking-widest ${isDespacho ? 'text-orange-200' : msg.sender === 'Conductor' ? 'text-slate-400' : 'text-blue-500'}`}>{msg.sender}</p>
                                            {isDespacho && msg.sentBy && <p className="text-[8px] text-orange-200/70 font-bold">POR: {msg.sentBy}</p>}
                                          </div>
                                          <p className="text-sm font-medium leading-snug">{msg.text}</p>
                                          <p className={`text-[9px] mt-2 text-right font-bold ${isDespacho ? 'text-orange-200' : 'text-slate-400'}`}>{msg.time}</p>
                                      </div>
                                  </div>
                              );
                          })}
                      </div>
                      <div className="sticky bottom-0 z-20 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-white border-t border-slate-200 flex items-center gap-3 shrink-0 shadow-[0_-8px_20px_rgba(15,23,42,0.08)]">
                          <input type="text" value={chatInput} onChange={e=>setChatInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && sendDispatchMessage()} placeholder="Escribe al conductor o cliente..." className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm outline-none focus:border-orange-500 focus:bg-white transition-colors" />
                          <button type="button" onClick={forwardLatestToSupervisor} title="Reenviar al celular de supervisión" className="px-3 py-3 bg-emerald-600 text-white rounded-xl text-[10px] font-black uppercase shadow-md hover:bg-emerald-700">WhatsApp supervisor</button>
                          <button onClick={sendDispatchMessage} className="p-3 bg-orange-500 text-white rounded-xl shadow-md hover:bg-orange-600 active:scale-95 transition-transform"><Send className="w-5 h-5"/></button>
                      </div>
                  </div>
                  <div className="w-full xl:w-1/2 h-1/2 xl:h-full flex flex-col bg-white">
                      <div className="p-5 border-b border-slate-100 flex justify-between items-center shrink-0">
                          <h3 className="font-black text-slate-800 text-sm uppercase tracking-widest flex items-center gap-2"><Monitor className="w-4 h-4 text-orange-500"/> Actividad en vivo y evidencias</h3>
                          <button onClick={() => setChatModalRoute(null)} className="p-2 bg-slate-50 hover:bg-red-50 hover:text-red-500 text-slate-400 rounded-xl transition"><X className="w-5 h-5"/></button>
                      </div>
                      <div className="flex-1 overflow-y-auto p-4 md:p-6 bg-slate-50/50 space-y-6">
                          <div className="grid grid-cols-2 gap-3">
                              <div className="bg-white border border-blue-100 rounded-2xl p-4 shadow-sm">
                                  <p className="text-[9px] font-black uppercase tracking-widest text-blue-500">Plan inicial</p>
                                  <p className="text-xs font-bold text-slate-500 mt-2">Salida prevista: <span className="text-slate-800">{getPlannedStartTime(chatModalRoute) || '--:--'}</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Distancia: <span className="text-slate-800">{chatModalRoute.technicalData?.totalDistance || '--'} km</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Duración: <span className="text-slate-800">{chatModalRoute.technicalData?.totalDuration || '--'} min</span></p>
                              </div>
                              <div className="bg-white border border-green-100 rounded-2xl p-4 shadow-sm">
                                  <p className="text-[9px] font-black uppercase tracking-widest text-green-600">Ejecución real</p>
                                  <p className="text-xs font-bold text-slate-500 mt-2">Inicio real: <span className="text-slate-800">{getActualStartTime(chatModalRoute) || '--:--'}</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Primer punto atendido: <span className="text-slate-800">{getFirstStopAttendedTime(chatModalRoute) || '--:--'}</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Resultado inicial: <span className="text-slate-800">{chatModalRoute.firstStopAttendedStatus || '--'}</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Primer abordaje: <span className="text-slate-800">{getFirstBoardingTime(chatModalRoute) || '--:--'}</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Fin real: <span className="text-slate-800">{getActualEndTime(chatModalRoute) || '--:--'}</span></p>
                                  <p className="text-xs font-bold text-slate-500 mt-1">Distancia GPS: <span className="text-slate-800">{getActualDistanceKm(chatModalRoute).toFixed(1)} km</span></p>
                              </div>
                          </div>

                          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
                              <div className="flex items-center justify-between gap-3 mb-4">
                                  <div>
                                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-700">Bitácora en vivo</p>
                                      <p className="text-[9px] font-bold text-slate-400 mt-1">Se actualiza automáticamente mientras el conductor avanza.</p>
                                  </div>
                                  {chatModalRoute.status === 'En Ruta' && (
                                      <span className="px-3 py-1 rounded-full bg-green-100 text-green-700 text-[9px] font-black uppercase tracking-widest animate-pulse">En curso</span>
                                  )}
                              </div>
                              <div className="space-y-3">
                                  {buildLiveTimeline(chatModalRoute).map((event, index) => (
                                      <div key={`${event.label}-${index}`} className="flex gap-3">
                                          <div className={`mt-1 w-3 h-3 rounded-full shrink-0 ${event.tone === 'green' ? 'bg-green-500' : event.tone === 'red' ? 'bg-red-500' : event.tone === 'orange' ? 'bg-orange-500' : event.tone === 'blue' ? 'bg-blue-500' : 'bg-slate-400'}`}></div>
                                          <div className="min-w-0 flex-1 pb-3 border-b border-slate-100 last:border-0">
                                              <div className="flex justify-between gap-3">
                                                  <p className="text-xs font-black text-slate-800">{event.label}</p>
                                                  <p className="text-[9px] font-bold text-slate-400 whitespace-nowrap">{event.time || 'Sin hora'}</p>
                                              </div>
                                              {event.detail && <p className="text-[10px] font-medium text-slate-500 mt-1">{event.detail}</p>}
                                          </div>
                                      </div>
                                  ))}
                                  {buildLiveTimeline(chatModalRoute).length === 0 && <p className="text-xs text-slate-400 text-center py-5">Todavía no hay eventos registrados.</p>}
                              </div>
                          </div>

                          <div>
                              <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-3 flex items-center gap-2"><Camera className="w-4 h-4 text-green-600"/> Evidencias de abordaje</h4>
                              {(!chatModalRoute.evidenciasLlegada || chatModalRoute.evidenciasLlegada.length === 0) ? (
                                  <div className="text-center py-8 text-slate-400 bg-white rounded-2xl border border-slate-200"><p className="text-xs font-black uppercase tracking-widest">Sin abordajes registrados</p></div>
                              ) : (
                                  <div className="space-y-3">
                                      {chatModalRoute.evidenciasLlegada
                                          .slice()
                                          .sort((a, b) => (Number(a.stopIndex) || 0) - (Number(b.stopIndex) || 0))
                                          .map((ev, idx) => (
                                          <div key={ev.eventId || `${ev.stopIndex}-${ev.timestamp}-${idx}`} className="bg-white rounded-2xl shadow-sm border border-green-200 overflow-hidden">
                                              <div className="bg-green-50 p-4 border-b border-green-100 flex justify-between items-center"><div><p className="text-[10px] font-black text-green-600 uppercase tracking-widest mb-0.5">{ev.label || `Punto ${Number(ev.stopIndex) + 1}`}</p><p className="text-sm font-black text-slate-800">{ev.passenger || 'Pasajero'}</p></div><div className="text-right"><p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Hora</p><p className="text-sm font-mono font-black text-slate-700">{ev.time || formatMexicoTime(ev.timestamp) || '--:--'}</p></div></div>
                                              <div className="p-4"><p className="text-xs text-slate-600 font-medium mb-4 flex items-start gap-2"><MapPin className="w-4 h-4 mt-0.5 shrink-0 text-green-500"/> {ev.address || 'Sin dirección registrada'}</p>{ev.photo ? (<div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100 relative group cursor-pointer" onClick={() => setEvidencePreview({ photo: ev.photo, passenger: ev.passenger || 'Pasajero', label: ev.label || 'Evidencia de abordaje' })}><img src={ev.photo} alt="Evidencia de abordaje" className="w-full h-48 object-cover" /><div className="absolute inset-0 bg-slate-900/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"><p className="text-white text-xs font-black uppercase tracking-widest border-2 border-white px-4 py-2 rounded-lg">Ver completa</p></div></div>) : (<div className="w-full h-20 bg-slate-100 rounded-xl flex items-center justify-center text-slate-400 text-[10px] font-black uppercase tracking-widest border border-slate-200">ABORDAJE SIN FOTO</div>)}</div>
                                          </div>
                                      ))}
                                  </div>
                              )}
                          </div>

                          <div>
                              <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-3 flex items-center gap-2"><Camera className="w-4 h-4 text-red-500"/> Evidencias de ausencia</h4>
                          {(!chatModalRoute.evidencias || chatModalRoute.evidencias.length === 0) ? (
                              <div className="text-center py-20 text-slate-400"><ShieldCheck className="w-16 h-16 mx-auto mb-3 opacity-20"/><p className="text-xs font-black uppercase tracking-widest">No hay reportes de ausencia</p></div>
                          ) : (
                              chatModalRoute.evidencias.map((ev, idx) => (
                                  <div key={idx} className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                                      <div className="bg-red-50 p-4 border-b border-red-100 flex justify-between items-center"><div><p className="text-[10px] font-black text-red-500 uppercase tracking-widest mb-0.5">Reporte de Ausencia</p><p className="text-sm font-black text-slate-800">{ev.passenger}</p></div><div className="text-right"><p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Hora</p><p className="text-sm font-mono font-black text-slate-700">{ev.time}</p></div></div>
                                      <div className="p-4"><p className="text-xs text-slate-600 font-medium mb-4 flex items-start gap-2"><MapPin className="w-4 h-4 mt-0.5 shrink-0 text-red-400"/> {ev.address}</p>{ev.photo ? (<div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100 relative group cursor-pointer" onClick={() => setEvidencePreview({ photo: ev.photo, passenger: ev.passenger || 'Pasajero', label: ev.label || 'Evidencia de abordaje' })}><img src={ev.photo} alt="Evidencia" className="w-full h-48 object-cover" /><div className="absolute inset-0 bg-slate-900/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"><p className="text-white text-xs font-black uppercase tracking-widest border-2 border-white px-4 py-2 rounded-lg">Ver Completa</p></div></div>) : (<div className="w-full h-24 bg-slate-100 rounded-xl flex items-center justify-center text-slate-400 text-[10px] font-black uppercase tracking-widest border border-slate-200">SIN FOTO</div>)}</div>
                                  </div>
                              ))
                          )}
                          </div>
                      </div>
                  </div>
              </div>
          </div>
      )}

      {evidencePreview?.photo && (
          <div className="fixed inset-0 z-[3200] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4" onClick={() => setEvidencePreview(null)}>
              <div className="w-full max-w-5xl max-h-[94dvh] bg-white rounded-2xl overflow-hidden shadow-2xl flex flex-col" onClick={(event) => event.stopPropagation()}>
                  <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between shrink-0">
                      <div>
                          <p className="text-[10px] uppercase tracking-widest font-black text-orange-400">{evidencePreview.label}</p>
                          <p className="text-sm font-bold mt-0.5">{evidencePreview.passenger}</p>
                      </div>
                      <button type="button" onClick={() => setEvidencePreview(null)} className="p-2 rounded-xl bg-white/10 hover:bg-white/20"><X className="w-5 h-5"/></button>
                  </div>
                  <div className="flex-1 min-h-0 overflow-auto bg-slate-100 p-3 flex items-center justify-center">
                      <img src={evidencePreview.photo} alt={evidencePreview.label} className="max-w-full max-h-[82dvh] object-contain rounded-xl shadow" />
                  </div>
              </div>
          </div>
      )}

      {/* --- MODAL PARA REASIGNAR CONDUCTOR --- */}
      {reassigningRoute && (
          <div className="fixed inset-0 z-[400] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-[fadeIn_0.2s_ease-out]">
              <div className="bg-white rounded-[2rem] shadow-2xl p-8 w-full max-w-sm">
                  <div className="flex justify-between items-center mb-6">
                      <h3 className="font-black text-slate-800 text-lg flex items-center gap-2"><RefreshCw className="w-5 h-5 text-blue-500"/> Reasignar Viaje</h3>
                      <button onClick={() => setReassigningRoute(null)} className="text-slate-400 hover:text-red-500 transition"><X className="w-6 h-6"/></button>
                  </div>
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-4">Ruta: <span className="text-orange-500">{reassigningRoute.client}</span></p>
                  
                  <div className="space-y-4">
                      <div>
                          <label className="block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Seleccionar Nuevo Operador</label>
                          <select 
                              className="w-full border border-slate-200 rounded-xl p-3 text-sm font-bold text-slate-700 focus:border-blue-500 outline-none shadow-sm"
                              value={newDriverSelection}
                              onChange={(e) => setNewDriverSelection(e.target.value)}
                          >
                              <option value="">👤 Seleccionar conductor...</option>
                              {allDrivers.filter(d => d.id !== reassigningRoute.driverId).map(d => (
                                  <option key={d.id} value={d.id}>{d.name}{d.isOnline ? ' · En línea' : ' · Fuera de línea'}</option>
                              ))}
                          </select>
                      </div>
                      <p className="text-[9px] text-slate-400 font-bold leading-relaxed bg-slate-50 p-3 rounded-lg border border-slate-100">
                          ⚠️ Al confirmar, este viaje desaparecerá inmediatamente del teléfono del conductor actual y se le enviará al nuevo operador seleccionado.
                      </p>
                  </div>
                  
                  <div className="flex gap-3 mt-8">
                      <button onClick={() => setReassigningRoute(null)} className="flex-1 py-3 text-xs font-black uppercase tracking-widest text-slate-500 hover:bg-slate-100 rounded-xl transition">Cancelar</button>
                      <button onClick={confirmReassignDriver} className="flex-1 py-3 bg-blue-600 text-white rounded-xl text-[10px] font-black uppercase tracking-widest shadow-lg shadow-blue-500/20 hover:bg-blue-700 flex items-center justify-center gap-2 transition active:scale-95"><CheckSquare className="w-4 h-4" /> Confirmar</button>
                  </div>
              </div>
          </div>
      )}

      {editingRoute && (
          <div className="fixed inset-0 z-[300] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
              <div className="bg-white rounded-[2rem] shadow-2xl p-8 w-full max-w-sm animate-[fadeIn_0.2s_ease-out]">
                  <h3 className="font-black text-slate-800 text-lg mb-1">Ajuste de Tiempos</h3>
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-6">Ruta: <span className="text-orange-500">{editingRoute.client}</span></p>
                  <div className="space-y-4">
                      <div><label className="block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Hora de Inicio Real</label><input type="time" className="w-full border border-slate-200 rounded-xl p-3 text-sm font-mono font-bold text-slate-700 focus:border-orange-500 outline-none" value={editingRoute.actualStartTime || ''} onChange={(e) => setEditingRoute({...editingRoute, actualStartTime: e.target.value})} /></div>
                      <div><label className="block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Hora de Finalización Real</label><input type="time" className="w-full border border-slate-200 rounded-xl p-3 text-sm font-mono font-bold text-slate-700 focus:border-orange-500 outline-none" value={editingRoute.actualEndTime || editingRoute.endTime || ''} onChange={(e) => setEditingRoute({...editingRoute, actualEndTime: e.target.value})} /></div>
                  </div>
                  <div className="flex gap-3 mt-8">
                      <button onClick={() => setEditingRoute(null)} className="flex-1 py-3 text-xs font-black uppercase tracking-widest text-slate-500 hover:bg-slate-100 rounded-xl transition">Cancelar</button>
                      <button onClick={saveTimeEdit} className="flex-1 py-3 bg-orange-500 text-white rounded-xl text-xs font-black uppercase tracking-widest shadow-lg shadow-orange-500/20 hover:bg-orange-600 flex items-center justify-center gap-2 transition active:scale-95"><Save className="w-4 h-4" /> Guardar</button>
                  </div>
              </div>
          </div>
      )}
    </div>
  );
}

export default App;
