export const markets = {
  florida: { label: 'Florida', state: 'FL', theirStackId: 4155751 },
  charlotte: { label: 'Charlotte, NC', state: 'NC', theirStackId: 4460243 },
  charleston: { label: 'Charleston, SC', state: 'SC', theirStackId: 4574324 },
};

const marketPatterns = {
  florida: /\b(?:Florida|FL)\b/i,
  charlotte: /\bCharlotte(?:\s+(?:Metro(?:politan)?(?:\s+Area)?|Area))?\s*[,–—-]?\s*(?:NC|North Carolina)\b/i,
  charleston: /\bCharleston(?:\s+(?:Metro(?:politan)?(?:\s+Area)?|Area))?\s*[,–—-]?\s*(?:SC|South Carolina)\b/i,
};
const disallowed = /\b(?:excluding|except(?: for)?|outside|not (?:available|eligible|based|located) in|cannot (?:hire|work) in)\b/i;
const officeLine = /^\s*(?:office location|work location|job location|location|location requirement)\s*:\s*(.{1,180})/gim;

export function configuredMarkets(keys = []) {
  if (!Array.isArray(keys) || keys.some((key) => !Object.hasOwn(markets, key))) {
    throw new Error('Use supported career_intelligence.allowedMarkets keys in the local profile.');
  }
  return [...new Set(keys)].map((key) => ({ key, ...markets[key] }));
}

export function matchesMarkets(job, allowed) {
  if (!allowed.length) return [];
  const places = [...new Set([...(job.locations ?? []), job.location].filter(Boolean))];
  const country = String(job.country ?? '').trim().toUpperCase();
  if (country && !['US', 'USA', 'UNITED STATES'].includes(country) && places.length < 2) return [];
  const lines = String(job.description ?? '').matchAll(officeLine);
  const office = [...lines].map(([, value]) => value.trim());
  // Only use clearly labelled posting locations when the ATS omits the place or publishes a generic remote location.
  const generic = places.length === 0 || places.every((place) =>
    /^(?:remote|hybrid|on[- ]?site|united states|u\.?s\.?(?:a\.?)?)(?:\s*[-–—,(/|]\s*(?:remote|hybrid|on[- ]?site|united states|u\.?s\.?(?:a\.?)?)\)?)?$/i.test(place.trim()));
  const matches = (sources) => allowed.flatMap(({ key, label }) => {
    const place = sources.find((source) => marketPatterns[key].test(source) && !disallowed.test(source));
    return place ? [{ key, label, place }] : [];
  });
  return matches(places.length && !generic ? places : [...places, ...office]);
}
