import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Academy } from "@/components/academy";

const options = vi.hoisted(() => ({ ro: false, pack: false }));
vi.mock("@/components/platform", () => ({
  usePlatform: () => ({ language: options.ro ? "ro" : "en", t: (ro: string, en: string) => options.ro ? ro : en }),
}));
vi.mock("@/components/use-rewards", () => ({
  useRewards: () => ({
    state: {
      academyLimit: 40, academyUsed: 15, stage: 0, skills: [],
      receipts: options.pack ? [{ item: "pack", status: "delivered" }] : [],
    },
    earn: () => { throw Error("No award before completing an exercise"); },
  }),
}));

it("starts from a public display snapshot and offers only separate practice", () => {
  options.ro = false;
  options.pack = false;
  const html = renderToStaticMarkup(<Academy listings={[{ id: "x", title: "Public home", monthly: true, price: 550 }]} initialId="x" missing={false} />);
  expect(html).toContain("Public home");
  expect(html).toContain("No real bids");
  expect(html).toContain("Academy coins available today: 25");
  expect(html).toContain("Start practice");
  expect(html).not.toContain("Strategy workshop");
  expect(html).not.toMatch(/\/api\/|\/listings\/|<form/);
});

it("allows offline guided practice and a delivered workshop without a public snapshot", () => {
  options.ro = true;
  options.pack = true;
  const html = renderToStaticMarkup(<Academy listings={[]} initialId="" missing />);
  expect(html).toContain("Nicio ofertă reală");
  expect(html).toContain("Anunț indisponibil");
  expect(html).toContain("Lecție ghidată");
  expect(html).toContain("Atelier de strategie");
});
