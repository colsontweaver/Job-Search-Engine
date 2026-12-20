export const markets = {
  florida: { label: 'Florida', state: 'FL', theirStackId: 4155751 },
  charlotte: { label: 'Charlotte, NC', state: 'NC', theirStackId: 4460243 },
  charleston: { label: 'Charleston, SC', state: 'SC', theirStackId: 4574324 },
  'us-remote': { label: 'Fully remote (U.S.)' },
};

const marketPatterns = {
  florida: /\b(?:Florida|FL)\b/i,
  charlotte: /\bCharlotte(?:\s+(?:Metro(?:politan)?(?:\s+Area)?|Area))?\s*[,–—-]?\s*(?:NC|North Carolina)\b/i,
  charleston: /\bCharleston(?:\s+(?:Metro(?:politan)?(?:\s+Area)?|Area))?\s*[,–—-]?\s*(?:SC|South Carolina)\b/i,
};
const disallowed = /\b(?:excluding|except(?: for)?|outside|not (?:available|eligible|based|located) in|cannot (?:hire|work) in)\b/i;
const officeLine = /^\s*(?:office location|work location|job location|location|location requirement)\s*:\s*(.{1,180})/gim;

const usCountry = /^(?:US|USA|UNITED STATES(?: OF AMERICA)?)$/i;
const usRemoteLocation = /^(?:(?:u\.?s\.?(?:a\.?)?|united states(?: of america)?)\s*(?:[-–—,(/|]\s*)?(?:(?:fully\s+)?remote\)?)?|(?:fully\s+)?remote(?:\s+anywhere)?\s*(?:[-–—,(/|]\s*)?(?:in\s+|within\s+)?(?:u\.?s\.?(?:a\.?)?|united states(?: of america)?)\)?)$/i;
const remoteWording = /\b(?:fully remote|100\s*%\s*remote|this (?:job|position|role) is remote|remote[- ]first role)\b/i;
const usRemoteWording = /\b(?:work(?:ing)? remotely|work from home|remote (?:role|position))\s+(?:from|within|anywhere in|in)\s+(?:the\s+)?(?:U\.?S\.?(?:A\.?)?|United States)\b/i;
const officeRequirements = [
  /\b(?:fully (?:in[- ]office|on[- ]?site)|(?:mandatory|required|regular) in[- ]office|(?:no|not a) remote)\b/i,
  /\bthis(?: (?:role|job|position))? (?:is|will be) (?:an?\s+)?(?:hybrid|on[- ]?site|in[- ]office)\b/i,
  /\b(?:requir(?:e[sd]?|ing)|expected) (?:candidates |employees )?(?:to work )?(?:on[- ]?site|in[- ]office)\b/i,
  /\b(?:\d+|one|two|three|four|five) days? (?:a week |per week )?(?:in (?:the |an? )?office|on[- ]?site)\b/i,
  /\b(?:in[- ]office|on[- ]?site) (?:presence|attendance) (?:is )?required\b/i,
  /\b(?:relocation|commuting distance|commutable distance) (?:is )?required\b/i,
];
const limitedStates = /\b(?:select|certain|eligible|approved|limited to (?:the following)) (?:U\.?S\.? )?states\b|\b(?:must (?:currently )?(?:live|reside|be based)|only (?:available|eligible|open to candidates)) in (?!((?:the )?(?:U\.?S\.?(?:A\.?)?|United States))\b)/i;
const recurringClientTravel = /\b(?:regular|frequent|weekly|biweekly) (?:domestic )?travel (?:for|to|required|expected)\b|\b(?:regular|frequent|weekly|biweekly) (?:customer|client) (?:on[- ]?sites?|visits)\b/i;
const localExclusions = /\b(?:excluding|except(?: for)?|not (?:hiring|available|eligible) in|(?:cannot|unable to) (?:hire|employ) in)\b[^.!?\n]{0,130}\b(?:Florida|FL|North Carolina|NC|South Carolina|SC)\b/i;
const frequentTravel = /\b(?:travel|on[- ]?site engagements?)\b[^.!?]{0,85}\b(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\s*%|\b(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\s*%\s*(?:domestic\s+)?(?:travel|on[- ]?site)/gi;

function remoteWorkPlace(job, places, country, local) {
  const description = String(job.description ?? '').slice(0, 120_000);
  const workplace = String(job.workplaceType ?? '').toLowerCase();
  const location = places.join(' · ');
  if (['hybrid', 'onsite', 'on-site', 'on_site'].includes(workplace) ||
      /\b(?:hybrid|on[- ]?site|in[- ]office)\b/i.test(job.title + ' · ' + location) ||
      officeRequirements.some((pattern) => pattern.test(description)) || localExclusions.test(description) ||
      recurringClientTravel.test(description)) return null;
  const travel = [...(job.title + '. ' + description).matchAll(frequentTravel)];
  if (travel.some((match) => Number(match[2] ?? match[1] ?? match[4] ?? match[3]) >= 30)) return null;
  const nationalPlaces = places.filter((place) => usRemoteLocation.test(place.trim()) && !disallowed.test(place));
  const countryWide = nationalPlaces.find((place) => /\bremote\b/i.test(place)) ?? nationalPlaces[0];
  const allowedState = countryWide && !limitedStates.test(description) &&
    !disallowed.test(location);
  const remote = workplace === 'remote' || places.some((place) => /\bremote\b/i.test(place)) ||
    remoteWording.test(description) || usRemoteWording.test(description);
  if (!remote) return null;
  if (local.length && !disallowed.test(location)) return 'Remote · ' + local[0].place;
  if (allowedState) return countryWide;
  if (limitedStates.test(description) || disallowed.test(location)) return null;
  if (usRemoteWording.test(description) || (usCountry.test(country) && places.every((place) => /^(?:fully\s+)?remote$/i.test(place.trim())))) {
    return 'United States · remote';
  }
  return null;
}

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
  if (country && !usCountry.test(country) && places.length < 2) return [];
  const lines = String(job.description ?? '').matchAll(officeLine);
  const office = [...lines].map(([, value]) => value.trim());
  // Only use clearly labelled posting locations when the ATS omits the place or publishes a generic remote location.
  const generic = places.length === 0 || places.every((place) =>
    /^(?:remote|hybrid|on[- ]?site|united states|u\.?s\.?(?:a\.?)?)(?:\s*[-–—,(/|]\s*(?:remote|hybrid|on[- ]?site|united states|u\.?s\.?(?:a\.?)?)\)?)?$/i.test(place.trim()));
  const candidates = places.length && !generic ? places : [...places, ...office];
  const local = allowed.filter(({ key }) => key !== 'us-remote').flatMap(({ key, label }) => {
    const place = candidates.find((source) => marketPatterns[key].test(source) && !disallowed.test(source));
    return place ? [{ key, label, place }] : [];
  });
  const remote = allowed.find(({ key }) => key === 'us-remote');
  const place = remote && remoteWorkPlace(job, places, country, local);
  return place ? [...local, { key: remote.key, label: remote.label, place }] : local;
}
