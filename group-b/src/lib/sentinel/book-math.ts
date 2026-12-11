// Pure parsing of XRPL book_offers results into top-of-book. Prices are quote currency per XRP.
// NOTE: book_offers returns raw ledger Offer objects: TakerGets / TakerPays (capitalised), plus
// taker_gets_funded / taker_pays_funded (lowercase) when the owner is under-funded.

type Amt = string | { currency?: string; issuer?: string; value: string };

export interface BookOffer {
  TakerGets: Amt;
  TakerPays: Amt;
  taker_gets_funded?: Amt;
  taker_pays_funded?: Amt;
}

const val = (a: Amt): number => (typeof a === "string" ? Number(a) / 1e6 : Number(a.value));

export interface Side {
  price: number;
  sizeXrp: number;
}

/** Asks: owners GIVE XRP (TakerGets = XRP) and want quote currency (TakerPays = IOU). */
export function topAsk(offers: BookOffer[]): Side | null {
  for (const o of offers) {
    const gets = val(o.TakerGets);
    const pays = val(o.TakerPays);
    const fundedGets = o.taker_gets_funded ? val(o.taker_gets_funded) : gets;
    if (gets > 0 && pays > 0 && fundedGets > 0 && Number.isFinite(gets + pays + fundedGets)) {
      return { price: pays / gets, sizeXrp: Math.min(gets, fundedGets) };
    }
  }
  return null;
}

/** Bids: owners GIVE quote currency (TakerGets = IOU) and want XRP (TakerPays = XRP). */
export function topBid(offers: BookOffer[]): Side | null {
  for (const o of offers) {
    const gets = val(o.TakerGets); // quote currency offered
    const pays = val(o.TakerPays); // XRP wanted
    const fundedGets = o.taker_gets_funded ? val(o.taker_gets_funded) : gets;
    if (gets > 0 && pays > 0 && fundedGets > 0 && Number.isFinite(gets + pays + fundedGets)) {
      return { price: gets / pays, sizeXrp: pays * Math.min(1, fundedGets / gets) };
    }
  }
  return null;
}
