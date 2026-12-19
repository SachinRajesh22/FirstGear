// Pune area coordinates used for demo pick-ups, plus travel-time estimates (no external maps API needed offline).
export const SCHOOL = { lat: 18.5074, lng: 73.8077 };   // Kothrud
export const AREAS: Record<string, { lat: number; lng: number }> = {
  'Kothrud': { lat: 18.5074, lng: 73.8077 }, 'Baner': { lat: 18.5590, lng: 73.7868 }, 'Aundh': { lat: 18.5580, lng: 73.8075 }, 'Viman Nagar': { lat: 18.5679, lng: 73.9143 },
  'Hadapsar': { lat: 18.5089, lng: 73.9260 }, 'Wakad': { lat: 18.5987, lng: 73.7603 }, 'Karve Nagar': { lat: 18.4900, lng: 73.8190 }, 'Shivajinagar': { lat: 18.5308, lng: 73.8475 },
  'Pimple Saurabh': { lat: 18.5958, lng: 73.7958 }, 'Kharadi': { lat: 18.5511, lng: 73.9419 },
};
export const haversineKm = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371, rad = (d: number) => (d * Math.PI) / 180, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h));
};
/** Road distance approx = 1.3 x straight line. Speed 22 km/h city average, scaled by trafficFactor (1 = normal, 1.5 = heavy). */
export const roadKm = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => haversineKm(a, b) * 1.3;
export const travelMinutes = (a: { lat: number; lng: number }, b: { lat: number; lng: number }, trafficFactor = 1) => Math.round(((roadKm(a, b) / 22) * 60) * trafficFactor);
