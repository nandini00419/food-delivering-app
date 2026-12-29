export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Default approximate city centers derived from the Twiggy dataset bounds.
 * Used when a user or eval profile specifies a city without explicit lat/lng.
 */
export const CITY_DEFAULT_COORDS: Record<string, LatLng> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

export function getDefaultCoordsForCity(city?: string | null): LatLng | null {
  if (!city) return null;
  return CITY_DEFAULT_COORDS[city.trim().toLowerCase()] ?? null;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Estimates urban delivery travel time in minutes from distance (km).
 * Uses ~22 km/h effective city speed + 4 min pickup/handoff buffer.
 */
export function estimateTravelMinutes(distanceKm: number): number {
  return Math.max(5, Math.round(4 + (distanceKm / 22) * 60));
}

export function estimateDeliveryEta(
  prepMinutes: number,
  restaurantCoords: LatLng,
  userCoords: LatLng | null
): { distance_km: number | null; travel_minutes: number; eta_minutes: number } {
  if (!userCoords) {
    // Fallback typical intra-city delivery travel time when user coordinates are unavailable.
    const defaultTravel = 12;
    return {
      distance_km: null,
      travel_minutes: defaultTravel,
      eta_minutes: prepMinutes + defaultTravel,
    };
  }
  const distanceKm = Math.round(haversineKm(restaurantCoords, userCoords) * 100) / 100;
  const travelMinutes = estimateTravelMinutes(distanceKm);
  return {
    distance_km: distanceKm,
    travel_minutes: travelMinutes,
    eta_minutes: prepMinutes + travelMinutes,
  };
}
