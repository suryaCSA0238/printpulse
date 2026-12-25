export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  if (
    lat1 == null || lng1 == null || lat2 == null || lng2 == null ||
    !Number.isFinite(Number(lat1)) || !Number.isFinite(Number(lng1)) ||
    !Number.isFinite(Number(lat2)) || !Number.isFinite(Number(lng2))
  ) {
    return null;
  }
  const R = 6371;
  const dLat = ((Number(lat2) - Number(lat1)) * Math.PI) / 180;
  const dLng = ((Number(lng2) - Number(lng1)) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((Number(lat1) * Math.PI) / 180) *
      Math.cos((Number(lat2) * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function estimateMinutes(distanceKm, totalPages) {
  const walkMins = distanceKm != null ? Math.ceil(distanceKm * 12) : 6;
  const printMins = Math.max(3, Math.ceil(totalPages / 18));
  return Math.min(90, walkMins + printMins + 2);
}
