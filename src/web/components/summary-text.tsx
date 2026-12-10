import { summaryBlocks } from "../lib/format";

/**
 * A summary as its paragraphs and lists, with the label that opens an item set apart.
 * Every piece is rendered as text, so nothing an agent wrote can act as markup.
 */
export function SummaryText({ text }: { text: string }) {
  return <>{summaryBlocks(text).map((block, index) => {
    if (block.kind === "paragraph") return <p key={index}>{block.text}</p>;
    const List = block.ordered ? "ol" : "ul";
    return <List key={index}>{block.items.map((item, order) =>
      <li key={order} data-depth={item.depth || undefined}>{item.label !== null && <><strong>{item.label}:</strong>{" "}</>}{item.text}</li>)}</List>;
  })}</>;
}
