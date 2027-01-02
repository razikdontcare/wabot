import type { TixCity, TixTheater } from "../../domain/services/TixService.js";

const EARTH_RADIUS_KM = 6371.0088;

export interface GeoCoords {
  lat: number;
  lon: number;
}

export const COMPASS_DIRECTIONS_ID = [
  "Utara",
  "Timur Laut",
  "Timur",
  "Tenggara",
  "Selatan",
  "Barat Daya",
  "Barat",
  "Barat Laut",
] as const;

export const INDONESIAN_CITY_COORDS: Record<string, GeoCoords> = {
  JAKARTA: { lat: -6.2088, lon: 106.8456 },
  "JAKARTA PUSAT": { lat: -6.1862, lon: 106.8341 },
  "JAKARTA BARAT": { lat: -6.1683, lon: 106.7588 },
  "JAKARTA TIMUR": { lat: -6.225, lon: 106.9004 },
  "JAKARTA SELATAN": { lat: -6.2615, lon: 106.8106 },
  "JAKARTA UTARA": { lat: -6.1384, lon: 106.8639 },
  BOGOR: { lat: -6.5971, lon: 106.806 },
  DEPOK: { lat: -6.4025, lon: 106.7942 },
  TANGERANG: { lat: -6.1783, lon: 106.6319 },
  "TANGERANG SELATAN": { lat: -6.2886, lon: 106.7179 },
  BEKASI: { lat: -6.2383, lon: 106.9756 },
  CIKARANG: { lat: -6.2615, lon: 107.1528 },
  KARAWANG: { lat: -6.3227, lon: 107.3376 },
  BANDUNG: { lat: -6.9175, lon: 107.6191 },
  CIMAHI: { lat: -6.8722, lon: 107.5425 },
  SUMEDANG: { lat: -6.8587, lon: 107.9219 },
  GARUT: { lat: -7.2279, lon: 107.9087 },
  TASIKMALAYA: { lat: -7.3274, lon: 108.2207 },
  CIREBON: { lat: -6.7063, lon: 108.557 },
  SUKABUMI: { lat: -6.9277, lon: 106.93 },
  CIANJUR: { lat: -6.8168, lon: 107.1425 },
  SERANG: { lat: -6.1104, lon: 106.1639 },
  CILEGON: { lat: -6.0023, lon: 106.0111 },
  SEMARANG: { lat: -6.9667, lon: 110.4167 },
  SOLO: { lat: -7.5755, lon: 110.8243 },
  SURAKARTA: { lat: -7.5755, lon: 110.8243 },
  YOGYAKARTA: { lat: -7.7956, lon: 110.3695 },
  SLEMAN: { lat: -7.7156, lon: 110.3556 },
  MAGELANG: { lat: -7.4706, lon: 110.2178 },
  KLATEN: { lat: -7.7058, lon: 110.6064 },
  PURWOKERTO: { lat: -7.4243, lon: 109.2396 },
  TEGAL: { lat: -6.8694, lon: 109.1402 },
  PEKALONGAN: { lat: -6.8898, lon: 109.6753 },
  KUDUS: { lat: -6.8048, lon: 110.8405 },
  SALATIGA: { lat: -7.3305, lon: 110.5084 },
  SURABAYA: { lat: -7.2575, lon: 112.7521 },
  SIDOARJO: { lat: -7.4478, lon: 112.7183 },
  GRESIK: { lat: -7.1566, lon: 112.6555 },
  MALANG: { lat: -7.9666, lon: 112.6326 },
  BATU: { lat: -7.8671, lon: 112.5239 },
  KEDIRI: { lat: -7.848, lon: 112.0178 },
  MADIUN: { lat: -7.6298, lon: 111.5239 },
  JEMBER: { lat: -8.1845, lon: 113.6681 },
  BANYUWANGI: { lat: -8.2192, lon: 114.3691 },
  MOJOKERTO: { lat: -7.4722, lon: 112.4336 },
  PROBOLINGGO: { lat: -7.7543, lon: 113.2159 },
  PASURUAN: { lat: -7.6453, lon: 112.9075 },
  DENPASAR: { lat: -8.6705, lon: 115.2126 },
  BALI: { lat: -8.6705, lon: 115.2126 },
  BADUNG: { lat: -8.5819, lon: 115.1771 },
  GIANYAR: { lat: -8.5449, lon: 115.3256 },
  MATARAM: { lat: -8.5833, lon: 116.1167 },
  LOMBOK: { lat: -8.5833, lon: 116.1167 },
  KUPANG: { lat: -10.1772, lon: 123.607 },
  MEDAN: { lat: 3.5952, lon: 98.6722 },
  BINJAI: { lat: 3.6001, lon: 98.4854 },
  PEMATANGSIANTAR: { lat: 2.9595, lon: 99.0687 },
  "BANDA ACEH": { lat: 5.5483, lon: 95.3238 },
  PEKANBARU: { lat: 0.5071, lon: 101.4478 },
  DUMAI: { lat: 1.6671, lon: 101.4432 },
  BATAM: { lat: 1.0456, lon: 104.0305 },
  TANJUNGPINANG: { lat: 0.9168, lon: 104.4433 },
  PADANG: { lat: -0.9471, lon: 100.4172 },
  JAMBI: { lat: -1.6101, lon: 103.6131 },
  PALEMBANG: { lat: -2.9761, lon: 104.7754 },
  BENGKULU: { lat: -3.7928, lon: 102.2608 },
  "BANDAR LAMPUNG": { lat: -5.3971, lon: 105.2668 },
  LAMPUNG: { lat: -5.3971, lon: 105.2668 },
  PANGKALPINANG: { lat: -2.1316, lon: 106.1169 },
  PONTIANAK: { lat: -0.0263, lon: 109.3425 },
  SINGKAWANG: { lat: 0.9068, lon: 108.985 },
  BANJARMASIN: { lat: -3.3194, lon: 114.5908 },
  BANJARBARU: { lat: -3.44, lon: 114.83 },
  PALANGKARAYA: { lat: -2.2161, lon: 113.9135 },
  BALIKPAPAN: { lat: -1.2379, lon: 116.8529 },
  SAMARINDA: { lat: -0.5022, lon: 117.1536 },
  TARAKAN: { lat: 3.3, lon: 117.6333 },
  MAKASSAR: { lat: -5.1477, lon: 119.4327 },
  MANADO: { lat: 1.4748, lon: 124.8421 },
  PALU: { lat: -0.8917, lon: 119.8707 },
  KENDARI: { lat: -3.9985, lon: 122.5129 },
  GORONTALO: { lat: 0.5435, lon: 123.0568 },
  AMBON: { lat: -3.6954, lon: 128.1814 },
  TERNATE: { lat: 0.7893, lon: 127.3771 },
  JAYAPURA: { lat: -2.5916, lon: 140.669 },
  SORONG: { lat: -0.8762, lon: 131.2558 },
  MANOKWARI: { lat: -0.8615, lon: 134.062 },
};

function isValidCoord(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  if (!isValidCoord(lat1, lon1) || !isValidCoord(lat2, lon2)) {
    return NaN;
  }
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export function compassDirectionId(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): string {
  const phi1 = toRadians(fromLat);
  const phi2 = toRadians(toLat);
  const dLon = toRadians(toLon - fromLon);

  const y = Math.sin(dLon) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  const bearing = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const idx = Math.round(bearing / 45) % 8;
  return COMPASS_DIRECTIONS_ID[idx];
}

export function parseCoordinateString(raw: string): GeoCoords | null {
  const cleaned = raw.trim().replace(/\s+/g, "");
  const match = cleaned.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number.parseFloat(match[1]);
  const lon = Number.parseFloat(match[2]);
  return isValidCoord(lat, lon) ? { lat, lon } : null;
}

function parseSingleBmkgAxis(
  raw: string | undefined,
  negativeTokens: readonly string[],
  positiveTokens: readonly string[],
): number | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase().replace(",", ".");
  const match = upper.match(/^(-?\d+(?:\.\d+)?)\s*([A-Z]+)?$/);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  if (!Number.isFinite(val)) return null;
  const dir = match[2];
  if (dir && negativeTokens.includes(dir)) return -Math.abs(val);
  if (dir && positiveTokens.includes(dir)) return Math.abs(val);
  return val;
}

export function parseBmkgCoordinates(entry: {
  Coordinates?: string;
  Lintang?: string;
  Bujur?: string;
}): GeoCoords | null {
  if (entry.Coordinates) {
    const parsed = parseCoordinateString(entry.Coordinates);
    if (parsed) return parsed;
  }

  const lat = parseSingleBmkgAxis(entry.Lintang, ["LS", "S"], ["LU", "N"]);
  const lon = parseSingleBmkgAxis(entry.Bujur, ["BB", "W"], ["BT", "E"]);
  if (lat === null || lon === null || !isValidCoord(lat, lon)) {
    return null;
  }
  return { lat, lon };
}

function normalizeCityKey(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function findNearestTixCity(
  lat: number,
  lon: number,
  cities: readonly TixCity[],
): { city: TixCity; distanceKm: number } | null {
  if (!isValidCoord(lat, lon) || cities.length === 0) return null;

  let best: { city: TixCity; distanceKm: number } | null = null;
  for (const city of cities) {
    const key = normalizeCityKey(city.name);
    const coords = INDONESIAN_CITY_COORDS[key];
    if (!coords) continue;
    const distanceKm = haversineKm(lat, lon, coords.lat, coords.lon);
    if (!Number.isFinite(distanceKm)) continue;
    if (!best || distanceKm < best.distanceKm) {
      best = { city, distanceKm };
    }
  }
  return best;
}

export function sortTheatersByDistance(
  lat: number,
  lon: number,
  theaters: readonly TixTheater[],
): Array<TixTheater & { distanceKm: number }> {
  if (!isValidCoord(lat, lon)) return [];
  return theaters
    .filter(
      (theater) =>
        Number.isFinite(theater.latitude) &&
        Number.isFinite(theater.longitude) &&
        !(theater.latitude === 0 && theater.longitude === 0) &&
        isValidCoord(theater.latitude, theater.longitude),
    )
    .map((theater) => ({
      ...theater,
      distanceKm: haversineKm(lat, lon, theater.latitude, theater.longitude),
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
}
