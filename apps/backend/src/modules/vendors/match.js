// Aditya: Week 4 vendor matching (plan module 2, "AI integration"): exact GSTIN → link automatically;
// otherwise similar names are only suggested, never linked, because names alone are ambiguous.
const NOISE = new Set(['m', 's', 'ms', 'the', 'and', 'pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'corp', 'inc', 'india']);
const tokens = (name) => new Set((name ?? '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter((t) => t && !NOISE.has(t)));

export function nameSimilarity(a, b) {
  const [x, y] = [tokens(a), tokens(b)];
  if (!x.size || !y.size) return 0;
  const shared = [...x].filter((t) => y.has(t)).length;
  return shared / (x.size + y.size - shared);
}

// vendors: [{ id, name, gstin, status }]
export function matchVendor(vendors, { gstin, name }) {
  const exact = gstin ? vendors.find((v) => v.gstin === gstin && v.status === 'active') : null;
  if (exact) return { vendor: exact, suggestions: [] };
  const suggestions = vendors
    .filter((v) => v.status === 'active')
    .map((v) => ({ ...v, score: nameSimilarity(name, v.name) }))
    .filter((v) => v.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  return { vendor: null, suggestions };
}
