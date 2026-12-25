const { test } = require('node:test'); const assert = require('node:assert');
const { resolveGenderTokens } = require('../lib/gender-tokens'); const { bodyNote, cardBodies } = require('../lib/force-gender');
test('bare [Gender] picks she or her by what surrounds it', () => {
  const cases = { 'Then help secure [Gender] to the chair': 'Then help secure her to the chair', 'nervousness in [Gender] stance, the way [Gender] breathes.': 'nervousness in her stance, the way she breathes.',
    'I move behind [Gender].*': 'I move behind her.*', 'between [Gender] face and what [Gender] is doing': 'between her face and what she is doing', 'She strips [Gender] slowly': null,
    'I squeeze [Gender] hips and [Gender] moans': 'I squeeze her hips and she moans', '[Gender] looks up': 'She looks up', 'I inflate [Gender]': 'I inflate her', "[Gender]'s shaking": "She's shaking",
    'as [Gender] just stands there': 'as she just stands there', 'I tell [Gender] the truth': 'I tell her the truth', 'rubbing [Gender] swollen belly': 'rubbing her swollen belly', 'pin [Gender] and [Gender] can\'t move': "pin her and she can't move" };
  for (const [t, want] of Object.entries(cases)) if (want) assert.strictEqual(resolveGenderTokens(t, 'Gender', 'she/her'), want);
  assert.strictEqual(resolveGenderTokens('secure [Gender] to it', 'Gender', 'he/him'), 'secure him to it');
});
test('everyone gets the body that goes with their gender', () => {
  const n = bodyNote([{ name: 'Miranda', gender: 'she/her' }, { name: 'Tom', gender: 'male', sure: true }, { name: 'Sky', gender: 'they/them' }, { name: '', gender: 'female' }]);
  assert.match(n, /Miranda is a woman .*No penis.*unless Miranda's own/); assert.match(n, /Tom is a man/); assert.ok(!/Tom's own|Sky/.test(n));
  assert.strictEqual(bodyNote([]), '');
  const g = cardBodies({ name: 'A', gender: 'female', multiChar: { enabled: true, characters: [{ name: 'A', gender: 'female' }, { name: 'B', gender: 'male' }] } }, '');
  assert.deepStrictEqual(g.map(x => [x.name, x.gender]), [['A', 'female'], ['B', 'male']]);
  assert.deepStrictEqual(cardBodies({ name: 'Blob', gender: 'nonbinary', description: 'She she she she.' }, '')[0].gender, '');
});
test('women get themselves off, they do not jerk off', () => {
  const { femaleWording: w, wordingScope } = require('../lib/force-gender');
  const all = { '"I—I jerk myself off thinking about it sometimes,"': '"I—I get myself off thinking about it sometimes,"', "too busy jackin' it to mental health": 'too busy masturbating to mental health',
    'She was jerking off again.': 'She was masturbating again.', 'I jerked off.': 'I masturbated.', 'Jerking herself off, she moans': 'Getting herself off, she moans', 'let me jerk you off': 'let me get you off' };
  for (const [a, b] of Object.entries(all)) { assert.strictEqual(w(a, 'all'), b); assert.strictEqual(w(a, ''), a); }
  for (const s of ['She jerks her hand back.', 'She jerks off her shirt.', 'My ex, he jerked himself off.', 'He was jerking off.', 'She jerks it open.', 'He jacks the car up.', 'She jerked it.']) assert.strictEqual(w(s, 'all'), s);
  assert.strictEqual(w('I jerk off while Tom jerks off.', 'speaker'), 'I masturbate while Tom jerks off.');
  assert.strictEqual(w('Let me jerk you off.', 'speaker'), 'Let me jerk you off.');
  const F = { gender: 'she/her' }; const M = { gender: 'male' };
  assert.strictEqual(wordingScope([F, F], 1), 'all'); assert.strictEqual(wordingScope([M, F], 1), 'speaker'); assert.strictEqual(wordingScope([M, F], 0), '');
  assert.strictEqual(wordingScope([F, { gender: 'female', about: 'a futa' }], 1), ''); assert.strictEqual(wordingScope([F, { gender: 'female', about: 'a futa', sure: true }], 1), 'all');
});
