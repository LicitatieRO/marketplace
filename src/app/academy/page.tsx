import { Academy } from "@/components/academy";
import { getPublicComparisonSnapshot } from "@/lib/server/comparison";

export const dynamic = "force-dynamic";
export const metadata = { title: "Academia LicitatieRO · Auction practice" };

export default async function AcademyPage({
  searchParams,
}: {
  searchParams: Promise<{ listing?: string | string[] }>;
}) {
  const { listing } = await searchParams;
  const { options } = await getPublicComparisonSnapshot();
  const snapshots = options
    .filter(row => row.auctionState !== "invite" && row.auctionState !== "unavailable")
    .map(({ id, title, priceMinor, transactionType }) => ({
      id, title, price: Math.max(1, Math.round(priceMinor / 100)), monthly: transactionType === "rent",
    }));
  const requested = typeof listing === "string" ? listing.toLowerCase() : "";
  const available = snapshots.some(row => row.id === requested);
  return (
    <Academy
      key={requested}
      listings={snapshots}
      initialId={available ? requested : ""}
      missing={listing !== undefined && !available}
    />
  );
}
