import { describe, expect, it } from "vitest";
import { topAsk, topBid, type BookOffer } from "@/lib/sentinel/book-math";

const ISS = "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De";
const iou = (v: string) => ({ currency: "524C555344000000000000000000000000000000", issuer: ISS, value: v });

describe("book_offers top-of-book (raw ledger Offer shape)", () => {
  it("parses asks (TakerGets = XRP drops)", () => {
    const offers: BookOffer[] = [{ TakerGets: "100000000", TakerPays: iou("200") }];
    expect(topAsk(offers)).toEqual({ price: 2, sizeXrp: 100 });
  });
  it("parses bids (TakerGets = IOU, TakerPays = XRP drops)", () => {
    const offers: BookOffer[] = [{ TakerGets: iou("190"), TakerPays: "100000000" }];
    expect(topBid(offers)).toEqual({ price: 1.9, sizeXrp: 100 });
  });
  it("respects under-funded offers and skips fully unfunded ones", () => {
    const asks: BookOffer[] = [
      { TakerGets: "100000000", TakerPays: iou("200"), taker_gets_funded: "0" },
      { TakerGets: "100000000", TakerPays: iou("210"), taker_gets_funded: "40000000" },
    ];
    expect(topAsk(asks)).toEqual({ price: 2.1, sizeXrp: 40 });
    const bids: BookOffer[] = [{ TakerGets: iou("190"), TakerPays: "100000000", taker_gets_funded: iou("95") }];
    expect(topBid(bids)?.sizeXrp).toBeCloseTo(50, 9);
  });
  it("returns null for an empty or garbage book", () => {
    expect(topAsk([])).toBeNull();
    expect(topBid([{ TakerGets: "0", TakerPays: "0" }])).toBeNull();
  });
});
