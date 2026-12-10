import { BUILDINGS } from "../src/web/lib/office/buildings";
for (const b of BUILDINGS) {
  const z = b.layout.zones;
  console.log(b.id, b.layout.image, Object.fromEntries(Object.entries(z).map(([k, v]) => [k, v.seats.length + " (" + v.seats.filter(s=>s.stand).length + " stand, " + v.seats.filter(s=>s.lounge).length + " lounge)"])), "wander", b.layout.hall.wander.length, "spawn", b.layout.hall.spawn.length, "nodes", Object.keys(b.layout.nodes).length);
}
