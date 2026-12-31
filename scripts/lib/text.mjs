// The server's rule for one line of visible text (Server/auth/visible_text.go in J3vb/OwnCord).
const MAX_COMBINING_RUN = 2;
const BLANK_FILLER = /[\u034f\u115f\u1160\u3164\uffa0\u180b-\u180f\u{e0100}-\u{e01ef}]/u;
const VARIATION_BASE = /[\p{S}\p{P}]/u;
const SYMBOL = /[\p{So}\p{Sk}]/u;
const isEmojiSelector = (c) => c === "\ufe0e" || c === "\ufe0f";

function joinsSymbols(chars, i) {
  let j = i - 1;
  while (j >= 0 && isEmojiSelector(chars[j])) j--;
  return j >= 0 && i + 1 < chars.length && SYMBOL.test(chars[j]) && SYMBOL.test(chars[i + 1]);
}

function selectorAllowed(chars, i) {
  if (i === 0 || !isEmojiSelector(chars[i])) return false;
  if (VARIATION_BASE.test(chars[i - 1])) return true;
  return chars[i] === "\ufe0f" && /[0-9#*]/.test(chars[i - 1]) && chars[i + 1] === "\u20e3";
}

/** Why `text` may not be shown on one line, or "" when it may. */
export function visibleTextProblem(text) {
  const chars = [...text];
  let run = 0;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(c)) return "has control characters or line breaks";
    if (/[\ufe00-\ufe0f]/.test(c)) {
      if (!selectorAllowed(chars, i)) return "has invisible characters";
      continue;
    }
    if (BLANK_FILLER.test(c)) return "has invisible characters";
    if (/\p{Cf}/u.test(c)) {
      if (c !== "\u200d" || !joinsSymbols(chars, i)) return "has invisible characters";
      run = 0;
      continue;
    }
    run = /[\p{Mn}\p{Me}]/u.test(c) ? run + 1 : 0;
    if (run > MAX_COMBINING_RUN) return "stacks too many accents on one letter";
  }
  return "";
}

/** `text` in a code block that it cannot close, so nothing in it is a link, a mention or markup. */
export function codeBlock(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}
