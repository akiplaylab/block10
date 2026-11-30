import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuestionSource, equationFor, recordAttempt } from '../src/complement.ts';
import { selectableTotals } from '../src/totals.ts';

test('合計 2 を繰り返しても正の加数と選択肢が壊れない', () => {
  const question = createQuestionSource(2, () => 0);
  for (let index = 0; index < 5; index += 1) {
    const { known, answer, choices } = question(0);
    assert.deepEqual([known, answer, choices], [1, 1, [1]]);
  }
});

test('合計 20 でも加数を重複なく出題し、選択肢を範囲内に保つ', () => {
  const question = createQuestionSource(20, () => 0);
  const seen = new Set();
  for (let index = 0; index < 19; index += 1) {
    const { known, answer, choices } = question(0);
    assert.equal(known + answer, 20);
    assert.ok(known > 0 && answer > 0);
    assert.ok(choices.every(choice => choice >= 1 && choice <= 19));
    assert.equal(new Set(choices).size, 3);
    assert.ok(choices.includes(answer));
    seen.add(known);
  }
  assert.equal(seen.size, 19);
});

test('2〜20 の各組み合わせで足し算と引き算の第2項が一致し、誤答後も正解できる', () => {
  for (const total of selectableTotals) {
    const question = createQuestionSource(total, () => 0);
    for (let index = 1; index < total; index += 1) {
      const round = question(0);
      const addition = equationFor(round, 'addition');
      const subtraction = equationFor(round, 'subtraction');
      assert.deepEqual(addition, { first: round.known, symbol: '+', result: total });
      assert.deepEqual(subtraction, { first: total, symbol: '−', result: round.known });
      assert.equal(addition.first + round.answer, addition.result);
      assert.equal(subtraction.first - round.answer, subtraction.result);
      assert.ok(round.choices.includes(round.answer));
      assert.equal(recordAttempt(round, 0), false);
      assert.equal(recordAttempt(round, round.answer), true);
      assert.deepEqual(round.attempts, [
        { selected: 0, correct: false },
        { selected: round.answer, correct: true },
      ]);
    }
  }
});
