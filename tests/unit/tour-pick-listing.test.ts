import { describe, expect, it } from "vitest";
import type { Listing } from "@/lib/types";
import { TOUR_DEMO_LISTING_ID } from "@/lib/tour/constants";
import {
  pickTourListingId,
  tourAuctionPhase,
} from "@/lib/tour/pick-listing";

function listing(partial: Partial<Listing> & { id: string }): Listing {
  return {
    property_id: "10000000-0000-4000-8000-000000000001",
    owner_id: "11111111-1111-4111-8111-111111111111",
    title: "Test",
    description: "",
    neighborhood: "Floreasca",
    judet: "București",
    property_type: "apartment",
    transaction_type: "sale",
    price_minor: 100_00,
    currency: "EUR",
    area_sqm: 50,
    rooms: 2,
    floor: 1,
    built_year: 2020,
    image_urls: [],
    tenancy_status: "vacant",
    status: "active",
    auction_id: null,
    auction_mode: null,
    auction_access: null,
    starts_at: null,
    ends_at: null,
    current_bid_minor: null,
    bid_count: 0,
    min_increment_minor: null,
    starting_price_minor: null,
    ...partial,
  };
}

describe("pickTourListingId", () => {
  it("keeps demo listing when live with a 360 tour", () => {
    const now = Date.now();
    const demo = listing({
      id: TOUR_DEMO_LISTING_ID,
      auction_id: "a1",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 86_400_000).toISOString(),
      tour_url: "https://kuula.co/share/collection/demo",
    });
    expect(pickTourListingId([demo], TOUR_DEMO_LISTING_ID)).toBe(
      TOUR_DEMO_LISTING_ID,
    );
  });

  it("prefers live listing with 360 tour over sooner-ending live without tour", () => {
    const now = Date.now();
    const demo = listing({
      id: TOUR_DEMO_LISTING_ID,
      auction_id: "a1",
      ends_at: new Date(now - 1000).toISOString(),
    });
    const soonNoTour = listing({
      id: "20000000-0000-4000-8000-000000000002",
      auction_id: "a2",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 3600_000).toISOString(),
    });
    const laterWithTour = listing({
      id: "20000000-0000-4000-8000-000000000003",
      auction_id: "a3",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 7200_000).toISOString(),
      tour_url: "https://kuula.co/share/collection/demo",
    });
    expect(
      pickTourListingId([demo, soonNoTour, laterWithTour], TOUR_DEMO_LISTING_ID),
    ).toBe(laterWithTour.id);
  });

  it("falls back to soonest-ending live when none has a 360 tour", () => {
    const now = Date.now();
    const demo = listing({
      id: TOUR_DEMO_LISTING_ID,
      auction_id: "a1",
      ends_at: new Date(now - 1000).toISOString(),
    });
    const soon = listing({
      id: "20000000-0000-4000-8000-000000000002",
      auction_id: "a2",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 3600_000).toISOString(),
    });
    const later = listing({
      id: "20000000-0000-4000-8000-000000000003",
      auction_id: "a3",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 7200_000).toISOString(),
    });
    expect(
      pickTourListingId([demo, later, soon], TOUR_DEMO_LISTING_ID),
    ).toBe(soon.id);
  });

  it("skips live demo without tour in favour of another live listing", () => {
    const now = Date.now();
    const demo = listing({
      id: TOUR_DEMO_LISTING_ID,
      auction_id: "a1",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 86_400_000).toISOString(),
    });
    const withTour = listing({
      id: "20000000-0000-4000-8000-000000000004",
      auction_id: "a4",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 172_800_000).toISOString(),
      tour_url: "https://my.matterport.com/show/?m=demo",
    });
    expect(
      pickTourListingId([demo, withTour], TOUR_DEMO_LISTING_ID),
    ).toBe(withTour.id);
  });

  it("picks soonest-ending live auction when demo ended", () => {
    const now = Date.now();
    const demo = listing({
      id: TOUR_DEMO_LISTING_ID,
      auction_id: "a1",
      ends_at: new Date(now - 1000).toISOString(),
    });
    const soon = listing({
      id: "20000000-0000-4000-8000-000000000002",
      auction_id: "a2",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 3600_000).toISOString(),
    });
    const later = listing({
      id: "20000000-0000-4000-8000-000000000003",
      auction_id: "a3",
      starts_at: new Date(now - 3600_000).toISOString(),
      ends_at: new Date(now + 7200_000).toISOString(),
    });
    expect(
      pickTourListingId([demo, later, soon], TOUR_DEMO_LISTING_ID),
    ).toBe(soon.id);
  });

  it("classifies auction phase", () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    expect(
      tourAuctionPhase(
        listing({
          id: "x",
          auction_id: "a",
          ends_at: new Date(now - 1).toISOString(),
        }),
        now,
      ),
    ).toBe("ended");
    expect(
      tourAuctionPhase(
        listing({
          id: "x",
          auction_id: "a",
          starts_at: new Date(now + 3600_000).toISOString(),
          ends_at: new Date(now + 7200_000).toISOString(),
        }),
        now,
      ),
    ).toBe("scheduled");
  });
});