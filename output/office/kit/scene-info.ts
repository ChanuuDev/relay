import { BUILDINGS } from "../../../src/web/lib/office/buildings";
import { cellCenter } from "../../../src/web/lib/office/layout";
const out: Record<string, unknown> = {};
for (const b of BUILDINGS) {
  const g = b.layout.grid!;
  const seat = (id: string) => { const s = Object.values(b.layout.zones).flatMap((z) => z.seats).find((x) => x.id === id)!; return cellCenter(g, ...s.cell!); };
  out[b.id] = { size: b.layout.image, work: seat("w-b1"), lobby: seat("d-sofa1"), hand: seat("h-1"), blocked: seat("b-a1") };
}
console.log(JSON.stringify(out));
