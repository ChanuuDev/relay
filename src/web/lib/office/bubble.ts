/** 말풍선 한 줄에 둘 글자 수 */
export const LINE_LENGTH = 24;

/** 글의 첫 줄을 한 줄 길이로 줄인다. */
export function clip(text: string, length = LINE_LENGTH) {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
  const flat = line.replace(/\s+/g, " ");
  const chars = Array.from(flat);
  return chars.length > length ? `${chars.slice(0, length - 1).join("").trimEnd()}…` : flat;
}
