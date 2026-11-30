import {
  AGENT_EYES,
  AGENT_PALETTE,
  DEFAULT_MAIN_COLOR,
  MIN_BODY_CONTRAST,
  PANEL_BG,
  contrastRatio,
  defaultColorFor,
  normalizeColor,
  normalizeEyes,
  readableTextColor,
} from '../src/agent-appearance.ts';

let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  }
}

assert(AGENT_PALETTE.length === 8, 'palette has 8 swatches');
assert(AGENT_PALETTE[0] === DEFAULT_MAIN_COLOR, 'first swatch is the main default');
assert(AGENT_EYES.length === 5, 'five eye expressions');
assert(AGENT_EYES.includes('neutral') && AGENT_EYES.includes('happy') && AGENT_EYES.includes('focused') && AGENT_EYES.includes('curious') && AGENT_EYES.includes('sleepy'), 'expected eye presets');

assert(normalizeColor('#4a6696') === '#4A6696', 'hex is uppercased');
assert(normalizeColor('#4a6') === '#44AA66', 'short hex is expanded');
assert(normalizeColor('4A6696') === '#4A6696', 'missing hash is accepted');
assert(normalizeColor('red') === undefined, 'named colors are rejected');
assert(normalizeColor('#gg0000') === undefined, 'invalid hex is rejected');
assert(normalizeEyes('HAPPY') === 'happy', 'eyes are lowercased');
assert(normalizeEyes('calm') === undefined, 'unknown eyes are rejected');

assert(defaultColorFor('main', true) === DEFAULT_MAIN_COLOR, 'main id gets the default color');
assert(defaultColorFor('main') === DEFAULT_MAIN_COLOR, 'main id is recognized without the flag');
const a = defaultColorFor('helper-one');
const b = defaultColorFor('helper-two');
assert(AGENT_PALETTE.includes(a as typeof AGENT_PALETTE[number]), 'hashed color is in the palette');
assert(a !== DEFAULT_MAIN_COLOR, 'non-main default avoids the main color');
assert(defaultColorFor('helper-one') === a, 'hash is stable');
assert(typeof b === 'string' && b.length === 7, 'another id also gets a color');

const samples = [...AGENT_PALETTE, '#FFEE00', '#111111', '#FFFFFF', '#FF00AA', '#00C2FF'];
for (const color of samples) {
  for (const [theme, bg] of Object.entries(PANEL_BG)) {
    const tint = readableTextColor(color, bg);
    assert(!!tint, `${color} should get a tint on ${theme} (${bg})`);
    if (tint) {
      const c = contrastRatio(tint, bg);
      assert(c >= MIN_BODY_CONTRAST, `${color} on ${theme}: ${tint} contrast ${c.toFixed(2)} < ${MIN_BODY_CONTRAST}`);
    }
  }
  const exactLight = contrastRatio(color, PANEL_BG.light);
  if (exactLight >= MIN_BODY_CONTRAST) {
    assert(readableTextColor(color, PANEL_BG.light) === color, `${color} is kept on light when already readable`);
  }
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('agent appearance checks passed');
