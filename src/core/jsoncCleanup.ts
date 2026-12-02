interface JsoncToken {
  type: 'lbrace' | 'rbrace' | 'lbracket' | 'rbracket' | 'colon' | 'comma' | 'string' | 'atom';
  start: number;
  end: number;
  value: string;
}

interface ObjectEntry {
  key: string;
  keyToken: JsoncToken;
  valueStartIdx: number;
  valueEndIdx: number;
  commaToken?: JsoncToken;
}

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

function tokenizeJsonc(text: string): JsoncToken[] {
  const tokens: JsoncToken[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\uFEFF') {
      i++;
      continue;
    }

    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < len && text[i] !== '\n' && text[i] !== '\r') {
        i++;
      }
      continue;
    }

    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < len - 1 && !(text[i] === '*' && text[i + 1] === '/')) {
        i++;
      }
      i = Math.min(len, i + 2);
      continue;
    }

    if (ch === '{') {
      tokens.push({ type: 'lbrace', start: i, end: i + 1, value: ch });
      i++;
      continue;
    }
    if (ch === '}') {
      tokens.push({ type: 'rbrace', start: i, end: i + 1, value: ch });
      i++;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'lbracket', start: i, end: i + 1, value: ch });
      i++;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'rbracket', start: i, end: i + 1, value: ch });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon', start: i, end: i + 1, value: ch });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', start: i, end: i + 1, value: ch });
      i++;
      continue;
    }

    if (ch === '"') {
      const start = i;
      i++;
      let escaped = false;
      while (i < len) {
        const c = text[i];
        if (escaped) {
          escaped = false;
        } else if (c === '\\') {
          escaped = true;
        } else if (c === '"') {
          i++;
          break;
        }
        i++;
      }
      const raw = text.slice(start, i);
      let decoded = raw.slice(1, -1);
      try {
        decoded = JSON.parse(raw);
      } catch {
        decoded = raw.slice(1, -1);
      }
      tokens.push({ type: 'string', start, end: i, value: decoded });
      continue;
    }

    const start = i;
    while (
      i < len &&
      !' \t\r\n\uFEFF{}[]:,"'.includes(text[i]) &&
      !(text[i] === '/' && (text[i + 1] === '/' || text[i + 1] === '*'))
    ) {
      i++;
    }
    tokens.push({ type: 'atom', start, end: i, value: text.slice(start, i) });
  }

  return tokens;
}

function skipValue(tokens: readonly JsoncToken[], idx: number, limit: number): number {
  if (idx >= limit) {
    return -1;
  }
  const tok = tokens[idx];
  if (
    tok.type === 'rbrace' ||
    tok.type === 'rbracket' ||
    tok.type === 'comma' ||
    tok.type === 'colon'
  ) {
    return -1;
  }
  if (tok.type === 'lbrace' || tok.type === 'lbracket') {
    const closeType = tok.type === 'lbrace' ? 'rbrace' : 'rbracket';
    let depth = 1;
    let i = idx + 1;
    while (i < limit && depth > 0) {
      if (tokens[i].type === tok.type) {
        depth++;
      } else if (tokens[i].type === closeType) {
        depth--;
      }
      i++;
    }
    return depth === 0 ? i : -1;
  }
  return idx + 1;
}

function parseObjectEntries(
  tokens: readonly JsoncToken[],
  lbraceIdx: number,
  limit: number = tokens.length
): { entries: ObjectEntry[]; rbraceIdx: number } | null {
  if (lbraceIdx < 0 || lbraceIdx >= limit || tokens[lbraceIdx]?.type !== 'lbrace') {
    return null;
  }

  const entries: ObjectEntry[] = [];
  let i = lbraceIdx + 1;

  while (i < limit) {
    if (tokens[i].type === 'rbrace') {
      return { entries, rbraceIdx: i };
    }

    const keyToken = tokens[i];
    if (keyToken.type !== 'string' || tokens[i + 1]?.type !== 'colon') {
      return null;
    }

    const valueStartIdx = i + 2;
    const valueEndIdx = skipValue(tokens, valueStartIdx, limit);
    if (valueEndIdx < 0) {
      return null;
    }

    let nextIdx = valueEndIdx;
    let commaToken: JsoncToken | undefined;

    if (nextIdx < limit && tokens[nextIdx]?.type === 'comma') {
      commaToken = tokens[nextIdx];
      nextIdx++;
    }

    entries.push({
      key: keyToken.value,
      keyToken,
      valueStartIdx,
      valueEndIdx,
      commaToken,
    });

    i = nextIdx;
  }

  return null;
}

function containsCommentOutsideStrings(slice: string): boolean {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < slice.length - 1; i++) {
    const ch = slice[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '/' && (slice[i + 1] === '/' || slice[i + 1] === '*')) {
      return true;
    }
  }
  return false;
}

function expandDeleteRange(text: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  while (s > 0 && (text[s - 1] === ' ' || text[s - 1] === '\t')) {
    s--;
  }
  const atLineStart = s === 0 || text[s - 1] === '\n' || text[s - 1] === '\r';
  if (!atLineStart) {
    return { start, end };
  }

  let e = end;
  while (e < text.length && (text[e] === ' ' || text[e] === '\t')) {
    e++;
  }
  const atLineEnd = e === text.length || text[e] === '\n' || text[e] === '\r';
  if (!atLineEnd) {
    return { start, end };
  }

  if (text[e] === '\r' && text[e + 1] === '\n') {
    e += 2;
  } else if (text[e] === '\n' || text[e] === '\r') {
    e += 1;
  }
  return { start: s, end: e };
}

function collectRemovalEdits(
  text: string,
  tokens: readonly JsoncToken[],
  entries: readonly ObjectEntry[],
  indicesToRemove: ReadonlySet<number>
): TextEdit[] {
  const edits: TextEdit[] = [];
  const remaining = entries.map((_, idx) => idx).filter((idx) => !indicesToRemove.has(idx));
  const lastRemainingIdx = remaining.length > 0 ? remaining[remaining.length - 1] : -1;

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (indicesToRemove.has(idx)) {
      const valEnd = tokens[entry.valueEndIdx - 1].end;
      const rawEnd = entry.commaToken ? entry.commaToken.end : valEnd;
      const range = expandDeleteRange(text, entry.keyToken.start, rawEnd);
      edits.push({ start: range.start, end: range.end, replacement: '' });
    } else if (idx === lastRemainingIdx && entry.commaToken && idx < entries.length - 1) {
      edits.push({
        start: entry.commaToken.start,
        end: entry.commaToken.end,
        replacement: '',
      });
    }
  }

  return edits;
}

export function stripManagedExcludesFromJsonc(
  text: string,
  managedBySection: Partial<Record<'files.exclude' | 'search.exclude', readonly string[]>>,
  options?: { nestedInSettings?: boolean }
): { content: string; changed: boolean } {
  const tokens = tokenizeJsonc(text);
  if (tokens.length === 0 || tokens[0].type !== 'lbrace') {
    return { content: text, changed: false };
  }

  const root = parseObjectEntries(tokens, 0);
  if (!root) {
    return { content: text, changed: false };
  }

  let container = root;
  if (options?.nestedInSettings) {
    const settingsEntry = root.entries.find((e) => e.key === 'settings');
    if (!settingsEntry) {
      return { content: text, changed: false };
    }
    const parsedSettings = parseObjectEntries(
      tokens,
      settingsEntry.valueStartIdx,
      settingsEntry.valueEndIdx
    );
    if (!parsedSettings) {
      return { content: text, changed: false };
    }
    container = parsedSettings;
  }

  const edits: TextEdit[] = [];
  const containerIndicesToRemove = new Set<number>();

  for (let rIdx = 0; rIdx < container.entries.length; rIdx++) {
    const entry = container.entries[rIdx];
    if (entry.key !== 'files.exclude' && entry.key !== 'search.exclude') {
      continue;
    }

    const managed = managedBySection[entry.key];
    if (!managed || managed.length === 0) {
      continue;
    }

    const managedSet = new Set(managed);
    const childObj = parseObjectEntries(tokens, entry.valueStartIdx, entry.valueEndIdx);
    if (!childObj) {
      continue;
    }

    const childIndicesToRemove = new Set<number>();
    for (let cIdx = 0; cIdx < childObj.entries.length; cIdx++) {
      const child = childObj.entries[cIdx];
      const valTok = tokens[child.valueStartIdx];
      const isBooleanTrue =
        child.valueEndIdx === child.valueStartIdx + 1 &&
        valTok?.type === 'atom' &&
        valTok.value === 'true';

      if (managedSet.has(child.key) && isBooleanTrue) {
        childIndicesToRemove.add(cIdx);
      }
    }

    if (childIndicesToRemove.size === 0) {
      continue;
    }

    const childStartOffset = tokens[entry.valueStartIdx].start;
    const childEndOffset = tokens[childObj.rbraceIdx].end;
    const childSlice = text.slice(childStartOffset, childEndOffset);
    const hasCommentsInside = containsCommentOutsideStrings(childSlice);

    if (childIndicesToRemove.size === childObj.entries.length && !hasCommentsInside) {
      containerIndicesToRemove.add(rIdx);
    } else {
      edits.push(...collectRemovalEdits(text, tokens, childObj.entries, childIndicesToRemove));
    }
  }

  if (containerIndicesToRemove.size > 0) {
    edits.push(...collectRemovalEdits(text, tokens, container.entries, containerIndicesToRemove));
  }

  if (edits.length === 0) {
    return { content: text, changed: false };
  }

  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const edit of edits) {
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
  }

  return { content: out, changed: out !== text };
}
