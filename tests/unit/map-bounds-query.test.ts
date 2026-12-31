import { describe, expect, it } from "vitest";
import {
  MapListingRequests,
  mapBboxQueryEquals,
  mapBboxQueryKey,
  normalizeMapBbox,
} from "@/lib/map-bounds-query";

describe("map listing refresh", () => {
  const initial = { west: 25, south: 44, east: 27, north: 45 };
  const moved = { ...initial, west: 25.1 };

  it("refreshes the last requested viewport after a failed pan and a confirmed bid", () => {
    const requests = new MapListingRequests();
    const first = requests.begin(initial)!;
    expect(requests.begin(initial)).toBeNull();
    const pan = requests.begin(moved)!;
    expect(first.signal.aborted).toBe(true);
    requests.invalidate(); // The pan failed during bid confirmation.
    const refresh = requests.invalidate(); // The bid succeeded.
    expect(refresh).toEqual(moved);
    expect(requests.begin(refresh!)?.normalized).toEqual(moved);
    expect(pan.signal.aborted).toBe(true);
  });

  it("cancels the old request and allows the same bounds on remount", () => {
    const requests = new MapListingRequests();
    const first = requests.begin(initial)!;
    requests.clear();
    expect(first.signal.aborted).toBe(true);
    expect(requests.invalidate()).toBeNull();
    expect(requests.begin(initial)?.signal.aborted).toBe(false);
  });
});

describe("map-bounds-query", () => {
  it("rounds bbox components for stable keys", () => {
    const a = normalizeMapBbox({
      west: 26.10391234,
      south: 44.43251234,
      east: 26.20391234,
      north: 44.53251234,
    });
    expect(a.west).toBe(26.1039);
    expect(mapBboxQueryKey(a, 11)).toBe("26.1039,44.4325,26.2039,44.5325@11");
  });

  it("treats tiny pan jitter within precision as equal", () => {
    const one = { west: 25.9, south: 44.3, east: 26.3, north: 44.5 };
    const jitter = { west: 25.90004, south: 44.30002, east: 26.29998, north: 44.49999 };
    expect(mapBboxQueryEquals(one, jitter, 11, 11)).toBe(true);
  });

  it("differs when zoom changes", () => {
    const bbox = { west: 25.9, south: 44.3, east: 26.3, north: 44.5 };
    expect(mapBboxQueryEquals(bbox, bbox, 11, 10)).toBe(false);
  });

  it("rejects non-finite bounds", () => {
    expect(() =>
      normalizeMapBbox({ west: Number.NaN, south: 44.3, east: 26.3, north: 44.5 }),
    ).toThrow(/Invalid map bounds/);
    expect(() =>
      normalizeMapBbox({
        west: 25.9,
        south: Number.POSITIVE_INFINITY,
        east: 26.3,
        north: 44.5,
      }),
    ).toThrow(/Invalid map bounds/);
  });
});