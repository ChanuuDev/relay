import { expect, test } from "bun:test";
import { crc32 } from "node:zlib";
import { gripsOf, GRIPS, snapResize, straighten } from "../src/web/lib/sketch";
import { embed, extract } from "../src/web/lib/sketch-drawing";

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

test("도면 정보는 올바른 PNG 조각으로 들어가고 그대로 나온다", async () => {
  const data = crypto.getRandomValues(new Uint8Array(5000));
  const png = new Uint8Array(await embed(PNG, data).arrayBuffer());
  expect(extract(PNG)).toBeNull();
  expect(extract(new Uint8Array([1, 2, 3]))).toBeNull();
  expect(extract(png)).toEqual(data);
  // 조각마다 길이와 CRC가 맞고 IEND로 끝난다.
  const view = new DataView(png.buffer), names: string[] = [];
  let at = 8;
  while (at < png.length) {
    const size = view.getUint32(at);
    names.push(new TextDecoder().decode(png.subarray(at + 4, at + 8)));
    expect(view.getUint32(at + 8 + size)).toBe(crc32(png.subarray(at + 4, at + 8 + size)));
    at += size + 12;
  }
  expect(at).toBe(png.length);
  expect(names).toEqual(["IHDR", "IDAT", "rlSk", "IEND"]);
  expect(extract(png.slice(0, png.length - 20))).toBeNull();
});

test("크기 자석은 잡은 변만 움직이고, 먼 개체와 뒤집은 방향도 다룬다", () => {
  const from = { x: 100, y: 100, w: 100, h: 50 }, grip = (dir: string) => GRIPS.find((g) => g.dir === dir)!;
  const target = { x: 300, y: 100, w: 160, h: 90 };
  // 대상의 왼쪽 선(300)과 같은 너비(160)
  expect(snapResize(from, grip("e"), 97, 30, [target], 1).box).toEqual({ x: 100, y: 100, w: 200, h: 50 });
  expect(snapResize(from, grip("e"), 57, 30, [target], 1).box).toEqual({ x: 100, y: 100, w: 160, h: 50 });
  expect(snapResize(from, grip("s"), 9, 43, [target], 1).box).toEqual({ x: 100, y: 100, w: 100, h: 90 });
  // 두 배로 확대하면 같은 거리가 화면에서는 멀다. 240px 넘게 떨어진 개체에는 붙지 않는다.
  expect(snapResize(from, grip("e"), 97, 0, [target], 2).box.w).toBe(197);
  expect(snapResize(from, grip("e"), 97, 0, [{ ...target, y: 500 }], 1).box.w).toBe(197);
  // 왼쪽 변을 오른쪽 변 너머로 끌면 뒤집힌다.
  expect(snapResize(from, grip("w"), 198, 0, [target], 1).box).toEqual({ x: 200, y: 100, w: 100, h: 50 });
  expect(gripsOf({ x: 0, y: 0, w: 100, h: 20 }, 1).map((g) => g.dir)).toEqual(["nw", "ne", "se", "sw", "n", "s"]);
});

test("선은 5도 안에서만 곧게 편다", () => {
  const at = (degree: number, length = 1000) => ({ x: Math.cos(degree * Math.PI / 180) * length, y: Math.sin(degree * Math.PI / 180) * length });
  const origin = { x: 0, y: 0 };
  for (const base of [0, 90, 180, 270]) for (const tilt of [-4.9, 4.9]) {
    const end = straighten(origin, at(base + tilt));
    expect(base % 180 ? end.x : end.y).toBe(0);
  }
  for (const degree of [5.1, 45, 84.9, 95.1, 174.9]) expect(straighten(origin, at(degree))).toEqual(at(degree));
});
