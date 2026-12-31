"use client";

import Link from "next/link";
import { Settings2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  parseCatalogueMapFilters,
  type CatalogueMapFilterParams,
} from "@/lib/catalogue-map-path";
import {
  defaultCatalogueNeighborhoodAllowlist,
  sanitizeCatalogueMapFilters,
} from "@/lib/catalogue-map-filter-sanitize";
import { applyCatalogueFiltersToMapListings } from "@/lib/map-listing-catalogue-filters";
import {
  buildMapListingFilterMeta,
  catalogueNeighborhoodsFromListings,
  type MapListingFilterMeta,
} from "@/lib/map-listing-filter-meta";
import type { Listing } from "@/lib/types";
import {
  normalizeMapBbox,
  type MapBbox as QueryMapBbox,
} from "@/lib/map-bounds-query";
import type { MapListing } from "@/lib/map-listing-types";
import { formatEurCompact } from "@/lib/format-eur-compact";
import { dateTime, money } from "@/lib/format";
import { ROMANIA_BBOX } from "@/lib/geo-bounds";
import {
  listingsMapSearchParams,
  parseListingsMapListingId,
  type ListingsMapView,
} from "@/lib/listings-map-url";
import {
  effectiveServerNowMs,
  formatMapEndedCardLine,
  formatMapTimeLeftLabel,
} from "@/lib/map-listing-time";
import {
  OPTIONAL_CONTENT_STORAGE_KEY,
  type OptionalContentChoice,
} from "@/lib/optional-content";
import { notifyOptionalContentChanged } from "@/lib/optional-content-events";
import { useAllowsOptionalContent } from "@/components/disclosures/cookie-consent-banner";
import { LiveAuctionBidControl } from "@/components/live-auction-bid-control";
import { placeBidAmountMinor } from "@/lib/bid-confirm-amount";
import { buildLoginBidIntentUrl } from "@/lib/auth-return";
import { bidGlossary } from "@/lib/bid-copy";
import {
  mapFilterChipRent,
  mapSearchOnMoveLabel,
  mapToolbarSettingsChip,
} from "@/lib/i18n";
import { buildMapFilterChips } from "@/lib/map-filter-chips";
import { Feedback, useMutation, usePlatform } from "@/components/platform";
import { ListingsMapCanvas } from "./listings-map-canvas";

type MapBbox = { west: number; south: number; east: number; north: number };

const DEFAULT_BBOX: MapBbox = {
  west: ROMANIA_BBOX.minLng,
  south: ROMANIA_BBOX.minLat,
  east: ROMANIA_BBOX.maxLng,
  north: ROMANIA_BBOX.maxLat,
};

function listingPath(slug: string) {
  return `/listings/${slug}`;
}

function focusableCardNodes(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((node) => !node.hasAttribute("disabled") && node.tabIndex !== -1);
}

export function ListingsMapPage({
  initialMobileView = "list",
}: {
  initialMobileView?: ListingsMapView;
}) {
  const { t, language, viewer, configured } = usePlatform();
  const bidTerms = bidGlossary(language);
  const globalAllows = useAllowsOptionalContent();
  const [localAccepted, setLocalAccepted] = useState(false);
  const allowsTiles = globalAllows || localAccepted;
  const [mobileView, setMobileView] =
    useState<ListingsMapView>(initialMobileView);
  const [listings, setListings] = useState<MapListing[]>([]);
  const searchParams = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [searchOnMove, setSearchOnMove] = useState(true);
  const [mapSettingsOpen, setMapSettingsOpen] = useState(false);
  const [bbox, setBbox] = useState<MapBbox>(DEFAULT_BBOX);
  const [confirmAmount, setConfirmAmount] = useState<number | null>(null);
  const [bidMinor, setBidMinor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [clientNowMs, setClientNowMs] = useState(0);
  const [rawUrlFilters, setRawUrlFilters] =
    useState<CatalogueMapFilterParams>({});
  const [neighborhoodAllowlist, setNeighborhoodAllowlist] = useState(() =>
    defaultCatalogueNeighborhoodAllowlist(),
  );
  const [filterMeta, setFilterMeta] = useState<
    Map<string, MapListingFilterMeta>
  >(new Map());
  const catalogueFilters = useMemo(
    () => sanitizeCatalogueMapFilters(rawUrlFilters, neighborhoodAllowlist),
    [rawUrlFilters, neighborhoodAllowlist],
  );
  const mutation = useMutation();
  const cardTitleRef = useRef<HTMLHeadingElement>(null);
  const cardPanelRef = useRef<HTMLDivElement>(null);
  const confirmPrimaryRef = useRef<HTMLButtonElement>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const listingSearchParamRef = useRef<string | null>(null);
  const listingsRef = useRef(listings);
  useEffect(() => {
    listingsRef.current = listings;
  }, [listings]);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const lastFetchedBboxRef = useRef<{ key: string; bounds: MapBbox } | null>(null);
  const panFetchCountRef = useRef(0);
  const panFetchResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const MAP_PAN_FETCH_LIMIT = 3;

  const visibleListings = useMemo(
    () =>
      applyCatalogueFiltersToMapListings(
        listings,
        catalogueFilters,
        filterMeta,
      ),
    [listings, catalogueFilters, filterMeta],
  );

  const filterChips = useMemo(
    () =>
      buildMapFilterChips(catalogueFilters, {
        rent: t(mapFilterChipRent.ro, mapFilterChipRent.en),
        rooms: (n) =>
          t(`${n} camere`, `${n} rooms`),
        maxPrice: (n) =>
          t(`Până la €${n}`, `Up to €${n}`),
        neighborhood: (n) => n,
        query: (q) => `“${q}”`,
        propertyType: (type) => type,
      }),
    [catalogueFilters, t],
  );

  const selected = visibleListings.find((l) => l.id === selectedId) ?? null;
  const serverNowMs = effectiveServerNowMs(clientNowMs, serverClockOffsetMs);

  const syncMapUrl = useCallback(() => {
    const params = listingsMapSearchParams({
      listingId: selectedId,
      bbox,
      mobileView,
      existing: new URLSearchParams(window.location.search),
    });
    const next = `/map?${params.toString()}`;
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState(null, "", next);
    }
  }, [bbox, mobileView, selectedId]);

  const returnFocusToListing = useCallback((listingId: string | null) => {
    if (!listingId) return;
    const listCard = document.querySelector<HTMLElement>(
      `[data-testid="map-list-card-${listingId}"]`,
    );
    const mapPill = document.querySelector<HTMLElement>(
      `[data-listing-id="${listingId}"]`,
    );
    (listCard ?? mapPill)?.focus();
  }, []);

  const closeMapCard = useCallback(() => {
    const previous = lastSelectedIdRef.current ?? selectedId;
    setSelectedId(null);
    setConfirmAmount(null);
    setBidMinor(null);
    const params = listingsMapSearchParams({
      listingId: null,
      bbox,
      mobileView,
      existing: new URLSearchParams(window.location.search),
    });
    const next = `/map?${params.toString()}`;
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState(null, "", next);
    }
    requestAnimationFrame(() => returnFocusToListing(previous));
  }, [bbox, mobileView, returnFocusToListing, selectedId]);

  const fetchListings = useCallback(async (nextBbox: MapBbox) => {
    const normalized = normalizeMapBbox(nextBbox as QueryMapBbox);
    const key = `${normalized.west},${normalized.south},${normalized.east},${normalized.north}`;
    if (key === lastFetchedBboxRef.current?.key) return;
    lastFetchedBboxRef.current = { key, bounds: nextBbox };

    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    setLoading(true);
    setFetchError(null);
    const clientAtFetch = Date.now();
    try {
      const qs = new URLSearchParams({
        west: String(normalized.west),
        south: String(normalized.south),
        east: String(normalized.east),
        north: String(normalized.north),
      });
      const response = await fetch(`/api/map/listings?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        lastFetchedBboxRef.current = null;
        setFetchError(
          t(
            "Nu am putut încărca anunțurile pe hartă.",
            "Could not load listings for the map.",
          ),
        );
        return;
      }
      const json = (await response.json()) as {
        data?: MapListing[];
        serverNowMs?: number;
      };
      if (controller.signal.aborted) return;
      if (typeof json.serverNowMs === "number") {
        setServerClockOffsetMs(json.serverNowMs - clientAtFetch);
        setClientNowMs(clientAtFetch);
      }
      setListings(json.data ?? []);
    } catch {
      if (controller.signal.aborted) return;
      lastFetchedBboxRef.current = null;
      setFetchError(
        t(
          "Nu am putut încărca anunțurile pe hartă.",
          "Could not load listings for the map.",
        ),
      );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [t]);

  useEffect(
    () => () => {
      fetchAbortRef.current?.abort();
      lastFetchedBboxRef.current = null;
    },
    [],
  );

  /* eslint-disable react-hooks/set-state-in-effect -- URL hydration */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const listing = parseListingsMapListingId(params.get("listing"));
    listingSearchParamRef.current = listing;
    if (listing) setSelectedId(listing);
    setClientNowMs(Date.now());
    setRawUrlFilters(parseCatalogueMapFilters(params));
    // An effect replay can abort the mount request before the list is populated.
    // Wait until this mount survives cleanup and avoid duplicating a viewport fetch.
    let active = true;
    queueMicrotask(() => {
      if (active && !lastFetchedBboxRef.current) void fetchListings(DEFAULT_BBOX);
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const listing = parseListingsMapListingId(searchParams.get("listing"));
    const prev = listingSearchParamRef.current;
    if (listing === prev) return;
    listingSearchParamRef.current = listing;
    if (!listing) return;
    setSelectedId((current) => (current === listing ? current : listing));
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileView("map");
    }
  }, [searchParams]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/catalogue", { cache: "no-store" });
        if (!response.ok || !active) return;
        const body = (await response.json()) as { data?: Listing[] };
        const catalogue = body.data ?? [];
        if (!active || catalogue.length === 0) return;
        setFilterMeta(buildMapListingFilterMeta(catalogue));
        setNeighborhoodAllowlist(catalogueNeighborhoodsFromListings(catalogue));
      } catch {
        /* keep demo allowlist */
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    syncMapUrl();
    if (selectedId) {
      lastSelectedIdRef.current = selectedId;
      cardTitleRef.current?.focus();
    }
  }, [selectedId, bbox, mobileView, syncMapUrl]);

  useEffect(() => {
    if (clientNowMs <= 0) return;
    const tick = () => setClientNowMs(Date.now());
    const urgent =
      selected?.status === "live" &&
      selected.endsAt &&
      new Date(selected.endsAt).getTime() - serverNowMs < 3_600_000;
    const interval = window.setInterval(tick, urgent ? 1_000 : 30_000);
    return () => window.clearInterval(interval);
  }, [clientNowMs, selected?.endsAt, selected?.status, serverNowMs]);

  useEffect(() => {
    if (confirmAmount !== null) {
      confirmPrimaryRef.current?.focus();
      return;
    }
    if (selectedId) {
      cardTitleRef.current?.focus();
    }
  }, [confirmAmount, selectedId]);

  useEffect(() => {
    if (!selectedId || confirmAmount !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeMapCard();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeMapCard, confirmAmount, selectedId]);

  useEffect(() => {
    if (confirmAmount === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setConfirmAmount(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmAmount]);

  useEffect(() => {
    const panel = cardPanelRef.current;
    if (!panel || mobileView !== "map" || !selectedId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const nodes = focusableCardNodes(panel);
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    panel.addEventListener("keydown", onKeyDown);
    return () => panel.removeEventListener("keydown", onKeyDown);
  }, [mobileView, selectedId]);

  const acceptMap = () => {
    setLocalAccepted(true);
    if (!globalAllows) {
      const choice: OptionalContentChoice = "accepted";
      localStorage.setItem(OPTIONAL_CONTENT_STORAGE_KEY, choice);
      notifyOptionalContentChanged();
    }
  };

  const onBoundsChange = useCallback(
    (next: MapBbox) => {
      setBbox(next);
      if (!searchOnMove) return;
      panFetchCountRef.current += 1;
      if (panFetchCountRef.current > MAP_PAN_FETCH_LIMIT) return;
      if (panFetchResetRef.current) clearTimeout(panFetchResetRef.current);
      panFetchResetRef.current = setTimeout(() => {
        panFetchCountRef.current = 0;
        panFetchResetRef.current = null;
      }, 800);
      void fetchListings(next);
    },
    [fetchListings, searchOnMove],
  );

  const minimumBid = selected
    ? selected.currentBidCents + selected.minIncrementCents
    : 0;

  const selectListing = useCallback((id: string) => {
    setSelectedId(id);
    const item = listingsRef.current.find((entry) => entry.id === id);
    if (item) {
      setBidMinor(item.currentBidCents + item.minIncrementCents);
    }
    setConfirmAmount(null);
  }, []);

  const submitBid = async () => {
    if (!selected || confirmAmount === null) return;
    if (!selected.auctionId) return;
    const amountMinor = placeBidAmountMinor(confirmAmount, bidMinor);
    if (amountMinor === null) return;
    const ok = await mutation.mutate(
      "place_bid",
      {
        p_auction_id: selected.auctionId,
        p_amount_minor: amountMinor,
      },
      bidTerms.bidRecordedSimulation,
    );
    setConfirmAmount(null);
    // The viewport may have moved while awaiting the confirmation.
    const current = lastFetchedBboxRef.current;
    if (ok && current) {
      lastFetchedBboxRef.current = null;
      void fetchListings(current.bounds);
    }
  };

  const selectedTimeLeft = selected
    ? formatMapTimeLeftLabel(
        selected.status,
        selected.startsAt,
        selected.endsAt,
        serverNowMs,
        language,
      )
    : null;

  const card = selected ? (
    <div
      ref={cardPanelRef}
      className="lr-map-card panel"
      role="dialog"
      aria-modal={mobileView === "map" ? true : undefined}
      aria-labelledby="lr-map-card-title"
      data-testid="listings-map-card"
    >
      {selected.photoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={selected.photoUrl}
          alt={selected.title}
          className="lr-map-card-photo"
          loading="lazy"
        />
      ) : null}
      <p className="chip">{selected.status === "live" ? t("Live", "Live") : selected.status === "scheduled" ? t("Programat", "Scheduled") : t("Încheiat", "Ended")}</p>
      <h2 id="lr-map-card-title" ref={cardTitleRef} tabIndex={-1} className="lr-map-card-title">
        {selected.title}
      </h2>
      <p className="muted">
        {selected.sector} · {selected.neighbourhood}{" "}
        <span className="small">
          ({t("zonă aproximativă", "approximate area")})
        </span>
      </p>
      <div className="lr-map-card-bid" data-tour="map-card-bid">
        <strong>{money(selected.currentBidCents, language)}</strong>
        <span className="chip poc">POC / Simulare</span>
      </div>
      <p className="muted small">
        {t("Pas minim:", "Min. increment:")} +
        {money(selected.minIncrementCents, language)}
      </p>
      {selectedTimeLeft ? (
        <p
          className={`lr-map-card-time small${selectedTimeLeft.urgent ? " is-urgent" : ""}`}
          data-testid="map-card-time-left"
        >
          {selectedTimeLeft.text}
        </p>
      ) : null}
      {selected.status === "ended" ? (
        <p className="muted" data-testid="map-card-ended-copy">
          {formatMapEndedCardLine(selected.currentBidCents, language)}
        </p>
      ) : null}
      {!viewer ? (
        selected.status === "live" ? (
          <Link
            className="button primary"
            data-testid="map-guest-bid-login"
            href={buildLoginBidIntentUrl(`/map?listing=${selected.id}`)}
          >
            {bidTerms.signInToBid}
          </Link>
        ) : null
      ) : selected.isOwn ? (
        <p className="feedback notice" data-testid="map-own-no-bid">
          {t(
            "Aceasta este proprietatea ta, nu poți licita.",
            "This is your listing; you can't bid.",
          )}{" "}
          <Link href="/workspace">{t("Gestionează", "Manage")}</Link>
        </p>
      ) : selected.status === "scheduled" ? (
        <p className="muted" data-testid="map-card-scheduled-copy">
          {selected.startsAt
            ? t(
                `Începe pe ${dateTime(selected.startsAt, "ro")}`,
                `Starts ${dateTime(selected.startsAt, "en")}`,
              )
            : t("Licitație programată", "Scheduled auction")}
        </p>
      ) : selected.status === "live" && configured ? (
        <LiveAuctionBidControl
          language={language}
          variant="map"
          inputId="map-bid-amount"
          testIdPrefix="map"
          amountMinor={bidMinor}
          onAmountMinorChange={setBidMinor}
          confirmAmountMinor={confirmAmount}
          onOpenConfirm={() => {
            if (bidMinor === null) return;
            setConfirmAmount(bidMinor);
          }}
          onCancelConfirm={() => setConfirmAmount(null)}
          onConfirmSubmit={() => void submitBid()}
          minimumBidMinor={minimumBid}
          minIncrementMinor={selected.minIncrementCents}
          busy={mutation.busy}
          currentBidMinor={selected.currentBidCents}
          outbid={selected.outbid}
          leadingBid={selected.leadingBid}
          confirmButtonRef={confirmPrimaryRef}
        />
      ) : null}
      {selected.status === "scheduled" && viewer ? (
        <Link href={listingPath(selected.slug)} className="button">
          {t("Urmărește", "Watch")}
        </Link>
      ) : null}
      <Link href={listingPath(selected.slug)} className="button">
        {t("Vezi proprietatea →", "View property →")}
      </Link>
    </div>
  ) : null;

  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const mapSurface = (
    <ListingsMapCanvas
      allowsTiles={allowsTiles}
      showOnLayout={desktop || mobileView === "map"}
      listings={visibleListings}
      selectedId={selectedId}
      highlightedId={highlightedId}
      serverClockOffsetMs={serverClockOffsetMs}
      onSelect={selectListing}
      onBoundsChange={onBoundsChange}
      onAcceptMap={acceptMap}
    />
  );

  return (
    <div className="listings-map-page page-width" data-testid="listings-map-page">
      <a href="#map-list-panel" className="skip-link" onClick={() => setMobileView("list")}>
        {t("Sari la listă", "Skip to list")}
      </a>
      <header className="listings-map-toolbar">
        <div className="listings-map-toolbar-head">
          <h1>{t("Hartă licitații", "Auction map")}</h1>
          <button
            type="button"
            className="button secondary listings-map-mobile-toggle"
            aria-controls="map-list-panel"
            data-testid="listings-map-mobile-toggle"
            onClick={() =>
              setMobileView((v) => (v === "list" ? "map" : "list"))
            }
          >
            {mobileView === "list"
              ? t(`Hartă · ${visibleListings.length}`, `Map · ${visibleListings.length}`)
              : t("Listă", "List")}
          </button>
          <button
            type="button"
            className="button listings-map-settings-chip"
            data-testid="listings-map-settings-chip"
            aria-expanded={mapSettingsOpen}
            onClick={() => setMapSettingsOpen((open) => !open)}
          >
            <Settings2 size={14} aria-hidden />
            {t(mapToolbarSettingsChip.ro, mapToolbarSettingsChip.en)}
          </button>
        </div>
        {filterChips.length > 0 ? (
          <div
            className="listings-map-filter-chips"
            aria-label={t("Filtre active", "Active filters")}
          >
            {filterChips.map((chip) => (
              <span key={chip.id} className="chip listings-map-filter-chip">
                {chip.label}
              </span>
            ))}
          </div>
        ) : null}
        {mapSettingsOpen ? (
          <div
            className="listings-map-settings-panel"
            data-testid="listings-map-settings-panel"
          >
            <label className="small listings-map-search-on-move">
              <input
                type="checkbox"
                checked={searchOnMove}
                onChange={(e) => setSearchOnMove(e.target.checked)}
              />{" "}
              {t(mapSearchOnMoveLabel.ro, mapSearchOnMoveLabel.en)}
            </label>
            {!searchOnMove ? (
              <button
                type="button"
                className="button"
                onClick={() => void fetchListings(bbox)}
              >
                {t("Caută în această zonă", "Search this area")}
              </button>
            ) : null}
          </div>
        ) : null}
        {loading ? <span aria-live="polite">{t("Se încarcă…", "Loading…")}</span> : null}
        {fetchError ? (
          <p className="feedback error" role="alert" data-testid="listings-map-fetch-error">
            {fetchError}
          </p>
        ) : null}
      </header>
      <div
        className="listings-map-layout"
        data-map-layout-view={mobileView}
      >
        <aside tabIndex={-1} id="map-list-panel" className="listings-map-list" aria-label={t("Listă proprietăți", "Property list")}>
          {visibleListings.length === 0 ? (
            <p>
              {t(
                "Nicio proprietate în această zonă. Micșorează harta sau resetează filtrele.",
                "No properties in this area. Zoom out or reset filters.",
              )}
            </p>
          ) : (
            visibleListings.map((item) => {
              const rowTime = formatMapTimeLeftLabel(
                item.status,
                item.startsAt,
                item.endsAt,
                serverNowMs,
                language,
              );
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`listings-map-list-card${item.id === selectedId ? " is-selected" : ""}`}
                  data-testid={`map-list-card-${item.id}`}
                  onMouseEnter={() => setHighlightedId(item.id)}
                  onMouseLeave={() => setHighlightedId(null)}
                  onClick={() => selectListing(item.id)}
                >
                  <span className="listings-map-list-card-row">
                    {item.photoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.photoUrl}
                        alt=""
                        className="listings-map-list-card-thumb"
                        loading="lazy"
                      />
                    ) : (
                      <span
                        className="listings-map-list-card-thumb is-placeholder"
                        aria-hidden="true"
                      />
                    )}
                    <span className="listings-map-list-card-body">
                      <strong>{item.title}</strong>
                      <span className="muted small">
                        {formatEurCompact(item.currentBidCents, language)} ·{" "}
                        {item.neighbourhood}
                      </span>
                      {rowTime ? (
                        <span
                          className={`small listings-map-list-card-time${rowTime.urgent ? " is-urgent" : ""}`}
                          data-testid={`map-list-row-time-${item.id}`}
                        >
                          {rowTime.text}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </aside>
        <section className="listings-map-map" data-tour="map-surface">
          {mapSurface}
          {selected ? card : null}
        </section>
      </div>
      <Feedback error={mutation.error} message={mutation.message} />
    </div>
  );
}
