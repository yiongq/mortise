// Arguments are written by a model and names by whoever deploys: what an approver reads must be
// what is really there. Characters that draw nothing or reorder the text around them count as
// hidden, except the newline and ordinary blanks (page-polish spec §2 lists the range).
const HIDDEN = /(?!\n)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;
const HIDDEN_RUNS = new RegExp(`((?:${HIDDEN.source})+)`, "u");

export const hasHidden = (text: string): boolean => HIDDEN.test(text);

function codes(text: string): string {
  return Array.from(text, (point) => {
    const hex = point.codePointAt(0)!.toString(16).toUpperCase();
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
  }).join("");
}

/** The text cut into plain pieces and hidden ones, the latter already written as their codes. */
export function visibleParts(text: string): { text: string; hidden: boolean }[] {
  // split() with one capture group puts the separators at the odd places.
  return text
    .split(HIDDEN_RUNS)
    .map((part, index) =>
      index % 2 === 1 ? { text: codes(part), hidden: true } : { text: part, hidden: false },
    )
    .filter((part) => part.text !== "");
}

export const visibleText = (text: string): string =>
  visibleParts(text)
    .map((part) => part.text)
    .join("");
