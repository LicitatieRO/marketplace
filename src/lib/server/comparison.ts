import 'server-only';
import { isConfigured } from '@/lib/config';
import { getCatalogue } from './catalogue';
import { publicComparisonListing, type ComparisonListing } from '@/lib/listing-comparison';

/** Request-bound I/O samples time before returning an immutable public display snapshot. */
export async function getPublicComparisonSnapshot() {
  try {
    const catalogue = await getCatalogue();
    const now = Date.now();
    // Local fixtures predate the published status. Never broaden real catalogue visibility.
    const demo = !isConfigured();
    const options = catalogue.map(item => publicComparisonListing(
      demo && item.status === "active" ? { ...item, status: "published" } : item, now)).filter((item): item is ComparisonListing => Boolean(item));
    return { options, sampledAt: new Date(now).toISOString(), unavailable: false };
  } catch {
    return { options: [] as ComparisonListing[], sampledAt: new Date().toISOString(), unavailable: true };
  }
}
