import { HALL_CENTER, seatNode, WalkGraph } from "../../src/web/lib/office/layout";
import { LAYOUT } from "../../src/web/lib/office/office-data";
const graph = new WalkGraph(LAYOUT);
const links = (graph as unknown as { links: Map<string, Set<string>> }).links;
console.log("center links", [...links.get(HALL_CENTER)!]);
for (const [zone, z] of Object.entries(LAYOUT.zones)) for (const seat of z.seats) if (!graph.route(HALL_CENTER, seatNode(seat.id))) console.log("unreachable", zone, seat.id, seat.approach, LAYOUT.nodes[seat.approach] ? "" : "(missing approach node)");
const ids = new Set(Object.keys(LAYOUT.nodes));
for (const [a, b] of LAYOUT.edges) if (!ids.has(a) || !ids.has(b)) console.log("bad edge", a, b);
