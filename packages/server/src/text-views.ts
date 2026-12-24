import { html } from "hono/html";
import { readUserId } from "./identity.js";
import { visibleParts, visibleText } from "./visible-text.js";

type Html = ReturnType<typeof html>;

/** Plain text, with hidden characters written out and marked as not being part of it. */
export function visible(text: string): Html {
  return html`${visibleParts(text).map((part) =>
    part.hidden ? html`<span class="hidden-char">${part.text}</span>` : part.text,
  )}`;
}

/**
 * One argument as it was stored. A mark in its own element says what the text alone cannot: an
 * empty string is not the words （空）, and 3 is not "3". `limit` is for one-line summaries.
 */
export function shownValue(value: unknown, limit = Infinity): Html {
  if (value === "") return html`<span class="mark">（空）</span>`;
  if (value === null) return html`<span class="mark">（无）</span>`;
  let text = typeof value === "object" ? JSON.stringify(value) : String(value);
  const kind = Array.isArray(value)
    ? "列表"
    : typeof value === "string"
      ? value.trim()
        ? undefined
        : "仅空白"
      : { number: "数字", boolean: "布尔", object: "对象" }[typeof value as string];
  if (limit !== Infinity) {
    // Runs of blanks would pass for the gap between two items of the summary.
    const points = Array.from(text.replace(/[\n\p{Zs}]+/gu, " "));
    text = points.length > limit ? `${points.slice(0, limit).join("")}…` : points.join("");
  }
  return html`<bdi>${visible(text)}</bdi>${kind ? html` <small class="mark">${kind}</small>` : ""}`;
}

export const fullId = (id: string): Html => html`<code>${visible(id)}</code>`;

function short(id: string): string | undefined {
  const user = readUserId(id);
  if (!user) return undefined;
  return user.kind === "actor"
    ? `员工 …${Array.from(user.name).slice(-6).join("")}`
    : `服务账号 ${user.name}`;
}

/** What the eye makes of a name: a browser folds blanks, and one letter can be stored two ways. */
const seen = (text: string): string =>
  visibleText(text).normalize("NFKC").replace(/\s+/gu, " ").trim();

/**
 * How one page calls people. Only the tail of an account is shown, so it tells accounts apart
 * and names nobody; when two of the given ids would read the same, both are shown whole.
 */
export function people(ids: readonly string[], viewer?: string): (id: string) => Html {
  const readers = new Map<string, Set<string>>();
  for (const id of ids) {
    if (id === viewer) continue;
    const text = seen(short(id) ?? id);
    readers.set(text, (readers.get(text) ?? new Set()).add(id));
  }
  return (id) => {
    if (id === viewer) return html`你自己`;
    const text = short(id);
    return text === undefined || readers.get(seen(text))!.size > 1
      ? fullId(id)
      : html`<bdi>${visible(text)}</bdi>`;
  };
}
