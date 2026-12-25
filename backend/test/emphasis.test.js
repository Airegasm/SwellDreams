const { test } = require('node:test'); const assert = require('node:assert');
const { emphasisToTags: f } = require('../lib/emphasis');
test('stress becomes <b>, actions keep their asterisks', () => {
  const cases = [
    ["*It's adorable. It's *delicious*.*", "*It's adorable. It's <b>delicious</b>.*"],
    ['*She pulls out with a loud, wet* **squelch**. *Clear juice strings.*', '*She pulls out with a loud, wet <b>squelch</b>. Clear juice strings.*'],
    ['"They make your desires just, like, *spill out* all over. You\'ll *want* to."', '"They make your desires just, like, <b>spill out</b> all over. You\'ll <b>want</b> to."'],
    ['"Everything, babe. *Everything.*" *She wiggles her fingers.*', '"Everything, babe. <b>Everything.</b>" *She wiggles her fingers.*'],
    ['*She was *so* full now.*', '*She was <b>so</b> full now.*'],
    ['She felt *really* full.', 'She felt <b>really</b> full.'],
    ['*It ends with a* **pop**.', '*It ends with a <b>pop</b>.*'],
    ['"That is **so** good."', '"That is <b>so</b> good."'],
    ['**She walks over to the bed.**', '*She walks over to the bed.*'],
  ];
  for (const [a, b] of cases) { assert.strictEqual(f(a), b); assert.strictEqual(f(b), b); }
  for (const same of ['"Hi." *waves* "Bye."', '*She sits.* *She stands.*', '"Well *sighs* okay."', '"Um *giggles nervously* sure."', '*She says "wow" and leaves.*', '"Hi, *she said.* "What?"',
    'Miranda: *smiles*', '*smiles*', '"Hey," *she says, leaning in.* "You ok?"', '*She waits', 'No stars.']) assert.strictEqual(f(same), same);
});
