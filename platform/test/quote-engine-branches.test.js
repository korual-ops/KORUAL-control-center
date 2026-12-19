/* 견적 점수 엔진의 기본값·빈 값 갈래. 누락 필드가 0으로 떨어지고 NaN이 새지 않는지. */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  benchmarkDeviationPct, priceFitScore, providerQualityScore, quoteScore, rankQuotes
} from '../src/lib/quoteEngine.js';

test('benchmarkDeviationPct handles missing or non-positive medians and negative deviations', () => {
  assert.equal(benchmarkDeviationPct(100, undefined), 0);
  assert.equal(benchmarkDeviationPct(100, -5), 0);
  assert.equal(benchmarkDeviationPct(180000, 210000), -14.29);
});

test('priceFitScore returns the neutral 50 without a median, and scores outside the band by deviation', () => {
  assert.equal(priceFitScore(100), 50);
  assert.equal(priceFitScore(100, { medianPrice: 0 }), 50);
  assert.equal(priceFitScore(100, { medianPrice: 'abc' }), 50);

  const inside = priceFitScore(210000, { minPrice: 180000, medianPrice: 210000, maxPrice: 250000 });
  assert.equal(inside, 100);

  const noBand = priceFitScore(210000, { medianPrice: 210000 });
  assert.equal(noBand, 100);

  const above = priceFitScore(330000, { minPrice: 180000, medianPrice: 210000, maxPrice: 250000 });
  assert.ok(above < 100 && above >= 0);
  const below = priceFitScore(100000, { minPrice: 180000, medianPrice: 210000, maxPrice: 250000 });
  assert.ok(below < 100 && below >= 0);
});

test('providerQualityScore treats missing and non-numeric fields as zero', () => {
  const empty = providerQualityScore();
  assert.equal(empty, 30);
  const strings = providerQualityScore({ rating: 'x', reviewCount: null, winRate: undefined, cancellationRate: {}, revisitRate: [], verified: false });
  assert.equal(strings, 30, 'missing cancellation/revisit rates count as no penalty (100 each)');
  const perfect = providerQualityScore({ rating: 5, reviewCount: 9999, winRate: 100, cancellationRate: 0, revisitRate: 0, verified: true });
  assert.ok(perfect > 90 && perfect <= 100);
});

test('quoteScore falls back to provider warranty and tolerates missing numbers', () => {
  const bare = quoteScore();
  assert.equal(bare.finalScore, 39.5);
  assert.equal(bare.benchmarkDeviationPct, 0);

  const fromProvider = quoteScore({ quotedPrice: '210000' }, { warrantyDays: 30, rating: 4 }, { medianPrice: 210000 });
  assert.equal(fromProvider.warrantyScore, 100);

  const nonNumeric = quoteScore({ quotedPrice: 'not-a-number', warrantyDays: 'x', travelFee: 'y' }, {}, { medianPrice: 'bad' });
  assert.equal(nonNumeric.priceFitScore, 50);
  assert.equal(nonNumeric.warrantyScore, 0);
  assert.equal(nonNumeric.travelScore, 100);
});

test('rankQuotes defaults its arguments and tolerates an unknown provider id', () => {
  assert.deepEqual(rankQuotes(), []);
  const ranked = rankQuotes([{ quotedPrice: 200000 }], {}, { medianPrice: 200000 });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].finalScore, quoteScore({ quotedPrice: 200000 }, {}, { medianPrice: 200000 }).finalScore);
});
