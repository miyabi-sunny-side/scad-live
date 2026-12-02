import { describe, expect, it } from 'vitest';
import {
  fuzzyScore,
  highlightParts,
  rankDirs,
  rankFiles,
  splitHighlightParts,
} from './fuzzy.js';

describe('fuzzy', () => {
  it('matches subsequences and rejects misses', () => {
    expect(fuzzyScore('bx', 'box.3mf')?.indices).toEqual([0, 2]);
    expect(fuzzyScore('zzz', 'box.3mf')).toBeNull();
  });

  it('chooses contiguous optimal alignment over greedy scattered letters', () => {
    const rear = fuzzyScore(
      'rear',
      'letter-case/iris-oyama-a4-lcj/baseplate_rear.3mf',
      { stripExtension: true },
    );
    expect(rear?.indices).toEqual([40, 41, 42, 43]);

    const cardCase = fuzzyScore(
      'case',
      'gridfinity-bin/goods/card_case_2x3x4u.3mf',
      { stripExtension: true },
    );
    expect(cardCase?.indices).toEqual([26, 27, 28, 29]);
  });

  it('ranks contiguous matches well above scattered acronym hits and drops long-range noise', () => {
    const ranked = rankFiles('lib', [
      'letter-case/iris-oyama-a4-lcj/baseplate_rear.3mf',
      'letter/iron/box.3mf',
      'parts/caliber.3mf',
      'parts/lib_holder.3mf',
      'parts/lib.3mf',
    ]);
    const matched = ranked.filter((item) => item.matched);
    expect(matched.map((item) => item.path)).toEqual([
      'parts/lib.3mf',
      'parts/lib_holder.3mf',
      'parts/caliber.3mf',
      'letter/iron/box.3mf',
    ]);
    expect(matched[2].score).toBeGreaterThan(matched[3].score + 30);
    expect(
      ranked.find(
        (item) =>
          item.path === 'letter-case/iris-oyama-a4-lcj/baseplate_rear.3mf',
      )?.matched,
    ).toBe(false);
  });

  it('drops overly sparse accidental matches across long paths', () => {
    expect(
      fuzzyScore('loab', 'letter-case/iris-oyama-a4-lcj/baseplate_rear.3mf', {
        stripExtension: true,
      }),
    ).toBeNull();
    expect(fuzzyScore('door', 'gridfinity-bin/goods/cable-holder')).toBeNull();
    // Same-segment word-initial acronym stays allowed.
    expect(
      fuzzyScore('pcph', 'laundry/philips_cleaning_pod_holder.3mf', {
        stripExtension: true,
      }),
    ).not.toBeNull();
  });

  it('ignores .3mf extension noise unless the token includes a dot', () => {
    const noDot = rankFiles('4f', ['gridfinity-bin/4u/1x1.3mf']);
    expect(noDot[0].matched).toBe(false);

    const withDot = rankFiles('1x1.3mf', ['gridfinity-bin/4u/1x1.3mf']);
    expect(withDot[0].matched).toBe(true);
  });

  it('supports space-separated multi-token AND search', () => {
    const ranked = rankFiles('grid 4u 2x4', [
      'gridfinity-bin/4u/2x4.3mf',
      'gridfinity-bin/9u/2x4.3mf',
      'gridfinity-bin/4u/3x5.3mf',
      'clamp/hand_knob.3mf',
    ]);
    expect(
      ranked.filter((item) => item.matched).map((item) => item.path),
    ).toEqual(['gridfinity-bin/4u/2x4.3mf']);
  });

  it('ranks directories with match-only filtering and favors tail segments', () => {
    const ranked = rankDirs('4u', [
      '',
      'clamp',
      'gridfinity-bin',
      'gridfinity-bin/4u',
      'gridfinity-bin/9u',
      'steel-rack/400-units',
    ]);
    expect(ranked.map((item) => item.dir)).toEqual([
      'gridfinity-bin/4u',
      'steel-rack/400-units',
    ]);
    expect(rankDirs('dist', ['', 'clamp']).map((item) => item.dir)).toEqual([
      '',
    ]);
  });

  it('prefers basename hits and shorter paths on ties of quality', () => {
    const ranked = rankFiles('part', [
      'deep/nested/other.3mf',
      'part.3mf',
      'deep/part.3mf',
      'deep/nested/part-holder.3mf',
    ]);
    expect(
      ranked.filter((item) => item.matched).map((item) => item.path),
    ).toEqual(['part.3mf', 'deep/part.3mf', 'deep/nested/part-holder.3mf']);
  });

  it('breaks equal scores by sorting path ascending', () => {
    const ranked = rankFiles('z', ['y/z.3mf', 'x/z.3mf']);
    expect(ranked.map((item) => item.path)).toEqual(['x/z.3mf', 'y/z.3mf']);
    expect(ranked[0].score).toBe(ranked[1].score);
  });

  it('builds highlight parts without using HTML and splits prefix/name', () => {
    expect(highlightParts('box.3mf', [0, 2])).toEqual([
      { text: 'b', match: true },
      { text: 'o', match: false },
      { text: 'x', match: true },
      { text: '.3mf', match: false },
    ]);
    expect(highlightParts('plain.3mf', [])).toEqual([
      { text: 'plain.3mf', match: false },
    ]);
    expect(splitHighlightParts('dir/box.3mf', [0, 4, 6])).toEqual({
      prefix: [
        { text: 'd', match: true },
        { text: 'ir/', match: false },
      ],
      name: [
        { text: 'b', match: true },
        { text: 'o', match: false },
        { text: 'x', match: true },
        { text: '.3mf', match: false },
      ],
    });
    expect(splitHighlightParts('box.3mf', [0])).toEqual({
      prefix: [],
      name: [
        { text: 'b', match: true },
        { text: 'ox.3mf', match: false },
      ],
    });
  });

  it('returns every path unfiltered when the query is empty', () => {
    expect(
      rankFiles('  ', ['a.3mf', 'b.3mf']).map((item) => item.path),
    ).toEqual(['a.3mf', 'b.3mf']);
  });

  it('keeps unmatched scoped files below ranked matches', () => {
    const ranked = rankFiles('needle', [
      'batch-00/part-000.3mf',
      'batch-05/target-needle.3mf',
      'batch-05/other.3mf',
      'batch-11/part-119.3mf',
    ]);
    expect(ranked.map((item) => [item.path, item.matched])).toEqual([
      ['batch-05/target-needle.3mf', true],
      ['batch-00/part-000.3mf', false],
      ['batch-05/other.3mf', false],
      ['batch-11/part-119.3mf', false],
    ]);
    expect(
      rankFiles('', ['b.3mf', 'a.3mf']).every((item) => item.matched),
    ).toBe(true);
  });
});
