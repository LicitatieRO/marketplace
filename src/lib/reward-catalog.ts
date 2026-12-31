import type { calculate, RewardEvent, RewardRules } from "./rewards-engine";

export const offers = {
  slot: ["Căutare suplimentară", "Extra saved search", 300, "buyer"],
  frame: ["Ramă Arcul de Triumf", "Triumphal Arch frame", 100, "profile"],
  pack: ["Atelier de strategie", "Strategy workshop", 150, "academy"],
  stamp: ["Colecția București", "Bucharest collection", 120, "collection"],
  promo: ["Etichetă de promovare", "Promotion label", 500, "seller"],
  voucher: ["Voucher partener", "Partner voucher", 800, "partner"],
  gift: ["Cadou fizic", "Physical gift", 1500, "physical"],
} as const;
export type Item = keyof typeof offers;
export const items = Object.keys(offers) as Item[];
export type Offer = {
  price: number;
  stock: number;
  budget: number;
  committed: number;
  enabled: boolean;
};
export type Receipt = {
  id: string;
  item: Item;
  cost: number;
  at: string;
  expires?: string;
  usedAt?: string;
  support?: "open" | "reviewed";
  status: "held" | "delivered" | "refunded";
};
export type Config = {
  awards: boolean;
  claims: boolean;
  catalog: Record<Item, Offer>;
  rules: RewardRules[];
  audit: { at: string; actor: string; change: string }[];
};
export function defaultConfig(): Config {
  return {
    awards: true,
    claims: true,
    rules: [],
    audit: [],
    catalog: Object.fromEntries(
      items.map((item) => [
        item,
        {
          price: offers[item][2],
          stock: 100,
          budget: offers[item][2] * 100,
          committed: 0,
          enabled: ["slot", "frame", "stamp", "pack"].includes(item),
        },
      ]),
    ) as Config["catalog"],
  };
}
export type RewardState = ReturnType<typeof calculate> & {
  actor: string;
  userId: string | null;
  signed: boolean;
  verified: boolean;
  demo: boolean;
  label: string;
  admin: boolean;
  balance: number;
  receipts: Receipt[];
  history: RewardEvent[];
  completed: string[];
  asOf: string;
  config: Config;
  wishlist: Item[];
  hidden: boolean;
  referral: string | null;
  merge: null | {
    addedCoins: number;
    duplicates: number;
    adjusted: number;
    token: string;
    level: number;
  };
  reviews: { owner: string; event: RewardEvent }[];
  deliveries: { owner: string; receipt: Receipt }[];
};
export type Command = { action: string; [key: string]: unknown };
