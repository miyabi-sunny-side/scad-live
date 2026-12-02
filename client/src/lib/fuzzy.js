const MATCH_SCORE = 16;
const CONSECUTIVE_BONUS = 24;
const GAP_START = -10;
const GAP_EXTEND = -1;
const NEG_INF = -1e9;

const isDigit = (code) => code >= 48 && code <= 57;
const isUpper = (code) => code >= 65 && code <= 90;
const isLower = (code) => code >= 97 && code <= 122;
const isAlpha = (code) => isUpper(code) || isLower(code);

function computeBoundaries(raw) {
  const bonuses = new Int16Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    if (i === 0 || raw[i - 1] === '/') {
      bonuses[i] = 10;
    } else if (
      raw[i - 1] === '-' ||
      raw[i - 1] === '_' ||
      raw[i - 1] === '.' ||
      raw[i - 1] === ' '
    ) {
      bonuses[i] = 6;
    } else {
      const prev = raw.charCodeAt(i - 1);
      const curr = raw.charCodeAt(i);
      if (
        (isLower(prev) && isUpper(curr)) ||
        (isDigit(prev) && isAlpha(curr)) ||
        (isAlpha(prev) && isDigit(curr))
      ) {
        bonuses[i] = 4;
      }
    }
  }
  return bonuses;
}

function isSubsequence(q, t) {
  let qi = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
    if (t[ti] === q[qi]) qi += 1;
  }
  return qi === q.length;
}

/**
 * Smith-Waterman style DP optimal alignment for a single query token.
 * Prefers contiguous runs and tail-segment matches while penalizing gaps.
 */
function matchToken(token, text, stripExtension) {
  const target =
    stripExtension &&
    !token.includes('.') &&
    text.toLowerCase().endsWith('.3mf')
      ? text.slice(0, -4)
      : text;

  const q = token.toLowerCase();
  const t = target.toLowerCase();
  const m = q.length;
  const n = t.length;

  if (m === 0) return { score: 0, indices: [] };
  if (m > n || !isSubsequence(q, t)) return null;

  const boundary = computeBoundaries(target);
  const baseStart = target.lastIndexOf('/') + 1;
  const tailBonus = (j) => (j >= baseStart ? (j === baseStart ? 8 : 4) : 0);

  let prev = new Float64Array(n).fill(NEG_INF);
  const back = new Int32Array(m * n).fill(-1);

  for (let j = 0; j < n; j += 1) {
    if (t[j] === q[0]) {
      prev[j] = MATCH_SCORE + boundary[j] + tailBonus(j);
    }
  }

  for (let i = 1; i < m; i += 1) {
    const curr = new Float64Array(n).fill(NEG_INF);
    let bestGapVal = NEG_INF;
    let bestGapK = -1;

    for (let j = i; j < n; j += 1) {
      if (j >= i + 1) {
        const k = j - 2;
        if (prev[k] > NEG_INF / 2) {
          const cand = prev[k] - GAP_EXTEND * k;
          if (cand >= bestGapVal) {
            bestGapVal = cand;
            bestGapK = k;
          }
        }
      }

      if (t[j] !== q[i]) continue;

      let bestPrev = NEG_INF;
      let bestK = -1;

      if (prev[j - 1] > NEG_INF / 2) {
        bestPrev = prev[j - 1] + CONSECUTIVE_BONUS;
        bestK = j - 1;
      }

      if (bestGapK !== -1) {
        const gapScore = bestGapVal + GAP_START + GAP_EXTEND * (j - 1);
        if (gapScore > bestPrev) {
          bestPrev = gapScore;
          bestK = bestGapK;
        }
      }

      if (bestK !== -1) {
        curr[j] = bestPrev + MATCH_SCORE + boundary[j] + tailBonus(j);
        back[i * n + j] = bestK;
      }
    }

    prev = curr;
  }

  let bestScore = NEG_INF;
  let bestEnd = -1;
  for (let j = m - 1; j < n; j += 1) {
    if (prev[j] >= bestScore) {
      bestScore = prev[j];
      bestEnd = j;
    }
  }
  if (bestEnd === -1 || bestScore <= NEG_INF / 2) return null;

  const indices = new Array(m);
  let cursor = bestEnd;
  for (let i = m - 1; i >= 0; i -= 1) {
    indices[i] = cursor;
    cursor = back[i * n + cursor];
  }

  if (m >= 3) {
    let consecutiveCount = 0;
    let allBoundary = boundary[indices[0]] > 0;
    for (let i = 1; i < m; i += 1) {
      if (indices[i] === indices[i - 1] + 1) consecutiveCount += 1;
      if (boundary[indices[i]] === 0) allBoundary = false;
    }
    const span = indices[m - 1] - indices[0] + 1;
    if (consecutiveCount === 0) {
      if (!allBoundary && span > m * 3) return null;
      if (allBoundary) {
        let slashCrossings = 0;
        for (let k = indices[0]; k < indices[m - 1]; k += 1) {
          if (target[k] === '/') slashCrossings += 1;
        }
        if (span > m * 7 || (slashCrossings > 0 && span > m * 5)) {
          return null;
        }
      }
    }
  }

  if (m >= 4 && bestScore < m * 14) {
    return null;
  }

  let score = bestScore;
  const base = t.slice(baseStart);
  if (base === q) score += 40;
  else if (base.startsWith(q)) score += 24;
  else if (base.includes(q)) score += 16;
  if (t.includes(q)) score += 8;

  return { score, indices };
}

/**
 * Multi-token fzf-style fuzzy match with optimal alignment and similarity weighting.
 * Returns null when any whitespace-separated token fails to match.
 */
export function fuzzyScore(query, text, options = {}) {
  const trimmed = query.trim();
  if (!trimmed) return { score: 0, indices: [] };

  const stripExtension = Boolean(options.stripExtension);
  const tokens = trimmed.split(/\s+/);
  let totalScore = 0;
  const merged = new Set();

  for (const token of tokens) {
    const hit = matchToken(token, text, stripExtension);
    if (!hit) return null;
    totalScore += hit.score;
    for (const index of hit.indices) merged.add(index);
  }

  totalScore -= text.length * 0.1;
  const indices = [...merged].sort((a, b) => a - b);
  return { score: totalScore, indices };
}

/**
 * Rank scoped files without dropping misses: matches first (fzf order),
 * then unmatched paths in stable path order.
 */
export function rankFiles(query, paths) {
  const trimmed = query.trim();
  if (!trimmed) {
    return paths.map((path) => ({
      path,
      score: 0,
      indices: [],
      matched: true,
    }));
  }

  const matched = [];
  const unmatched = [];
  for (const path of paths) {
    const hit = fuzzyScore(trimmed, path, { stripExtension: true });
    if (hit) matched.push({ path, ...hit, matched: true });
    else unmatched.push({ path, score: 0, indices: [], matched: false });
  }
  matched.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  unmatched.sort((a, b) => a.path.localeCompare(b.path));
  return [...matched, ...unmatched];
}

/**
 * Rank directories in match-only mode. Empty query preserves incoming order.
 */
export function rankDirs(query, dirs) {
  const trimmed = query.trim();
  if (!trimmed) {
    return dirs.map((dir) => ({
      dir,
      label: dir || 'dist',
      score: 0,
      indices: [],
      matched: true,
    }));
  }

  const matched = [];
  for (const dir of dirs) {
    const label = dir || 'dist';
    const hit = fuzzyScore(trimmed, label);
    if (hit) matched.push({ dir, label, ...hit, matched: true });
  }
  matched.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  return matched;
}

/** Split text into contiguous match / non-match runs for safe text rendering. */
export function highlightParts(text, indices) {
  if (!text) return [];
  if (!indices?.length) return [{ text, match: false }];

  const matched = new Set(indices);
  const parts = [];
  let buffer = '';
  let isMatch = matched.has(0);

  for (let i = 0; i < text.length; i += 1) {
    const next = matched.has(i);
    if (i > 0 && next !== isMatch) {
      parts.push({ text: buffer, match: isMatch });
      buffer = text[i];
      isMatch = next;
    } else {
      buffer += text[i];
    }
  }
  parts.push({ text: buffer, match: isMatch });
  return parts;
}

/**
 * Split highlighted runs into muted parent prefix and primary tail name,
 * keeping match marks intact across the slash boundary.
 */
export function splitHighlightParts(text, indices) {
  const splitAt = text.lastIndexOf('/') + 1;
  if (splitAt === 0) {
    return { prefix: [], name: highlightParts(text, indices) };
  }
  const prefixIndices = [];
  const nameIndices = [];
  for (const index of indices ?? []) {
    if (index < splitAt) prefixIndices.push(index);
    else nameIndices.push(index - splitAt);
  }
  return {
    prefix: highlightParts(text.slice(0, splitAt), prefixIndices),
    name: highlightParts(text.slice(splitAt), nameIndices),
  };
}
