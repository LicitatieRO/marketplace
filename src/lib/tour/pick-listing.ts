import type { Listing } from "@/lib/types";
import {
  TOUR_DEMO_LISTING_ID,
  TOUR_LISTING_ROUTE,
  TOUR_MAP_LISTING_ROUTE,
} from "./constants";
import type { TourStepDefinition } from "./types";

export type TourAuctionPhase = "live" | "scheduled" | "ended" | "none";

export function tourAuctionPhase(
  listing: Listing,
  nowMs = Date.now(),
): TourAuctionPhase {
  if (!listing.auction_id) return "none";
  const startsMs = listing.starts_at
    ? new Date(listing.starts_at).getTime()
    : null;
  const endsMs = listing.ends_at ? new Date(listing.ends_at).getTime() : null;
  if (endsMs !== null && endsMs <= nowMs) return "ended";
  if (startsMs !== null && startsMs > nowMs) return "scheduled";
  return "live";
}

function withAuction(listings: Listing[]): Listing[] {
  return listings.filter((item) => item.auction_id);
}

export function listingHasVirtualTour(listing: Listing): boolean {
  return Boolean(listing.tour_url?.trim());
}

function sortLiveByEndingSoonest(listings: Listing[]): Listing[] {
  return [...listings].sort(
    (a, b) =>
      new Date(a.ends_at!).getTime() - new Date(b.ends_at!).getTime(),
  );
}

/** Prefer the demo sale listing when still relevant; otherwise best-effort auction pick. */
export function pickTourListingId(
  listings: Listing[],
  preferredId = TOUR_DEMO_LISTING_ID,
): string {
  const preferred = listings.find((item) => item.id === preferredId);
  if (preferred) {
    const phase = tourAuctionPhase(preferred);
    if (phase === "scheduled") return preferred.id;
    if (phase === "live" && listingHasVirtualTour(preferred)) return preferred.id;
  }

  const candidates = withAuction(listings);
  const live = candidates.filter(
    (item) => tourAuctionPhase(item) === "live",
  );
  if (live.length) {
    const withTour = live.filter(listingHasVirtualTour);
    const pool = withTour.length ? withTour : live;
    return sortLiveByEndingSoonest(pool)[0]!.id;
  }

  const scheduled = candidates.filter(
    (item) => tourAuctionPhase(item) === "scheduled",
  );
  if (scheduled.length) {
    scheduled.sort(
      (a, b) =>
        new Date(a.starts_at!).getTime() - new Date(b.starts_at!).getTime(),
    );
    return scheduled[0]!.id;
  }

  const ended = candidates.filter(
    (item) => tourAuctionPhase(item) === "ended",
  );
  if (ended.length) {
    ended.sort(
      (a, b) =>
        new Date(b.ends_at!).getTime() - new Date(a.ends_at!).getTime(),
    );
    return ended[0]!.id;
  }

  if (preferred) return preferred.id;
  return listings[0]?.id ?? preferredId;
}

export function tourMapRouteForListing(listingId: string): string {
  return `/map?listing=${listingId}`;
}

export function tourListingRouteForListing(listingId: string): string {
  return `/listings/${listingId}`;
}

export function resolveTourStepRoute(
  step: TourStepDefinition,
  listingId: string,
): string | undefined {
  if (!step.route) return undefined;
  if (step.id === "B7") return tourMapRouteForListing(listingId);
  if (step.id === "B8" || step.id === "B9") {
    return tourListingRouteForListing(listingId);
  }
  if (
    step.route === TOUR_MAP_LISTING_ROUTE ||
    step.route === TOUR_LISTING_ROUTE
  ) {
    return step.id === "B7"
      ? tourMapRouteForListing(listingId)
      : tourListingRouteForListing(listingId);
  }
  return step.route;
}

/** Resolve the buyer tour listing id from the catalogue API (no-op on failure). */
export function prefetchBuyerTourListingId(
  onResolved: (listingId: string) => void,
  preferredId = TOUR_DEMO_LISTING_ID,
): Promise<void> {
  if (typeof fetch === "undefined") return Promise.resolve();
  return fetch("/api/catalogue")
    .then((response) => response.json())
    .then((body: { data?: Listing[] }) => {
      if (!body.data?.length) return;
      onResolved(pickTourListingId(body.data, preferredId));
    })
    .catch(() => {});
}