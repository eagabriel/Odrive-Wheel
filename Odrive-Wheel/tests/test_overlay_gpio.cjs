// Run with: node Odrive-Wheel/tests/test_overlay_gpio.cjs
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const html = fs.readFileSync(path.join(__dirname, '../tools/odrive-wheel.html'), 'utf8');
function source(name) {
  const start = html.indexOf('function ' + name + '(');
  assert(start >= 0, name);
  let end = html.indexOf('{', start) + 1, depth = 1;
  while (depth) {
    if (html[end] === '{') depth++;
    if (html[end] === '}') depth--;
    end++;
  }
  return html.slice(start, end);
}
const elements = new Map();
const context = vm.createContext({
  document: {getElementById: id => elements.get(id)},
  window: {devicePixelRatio: 1},
  performance: {now: () => 0}, writer: {}, t: key => key,
  _ovlCaptureErrors() {}, _ovlAccumBrakePower() {}, _ovlAccumMotorPower() {},
  _ovlAccumClipOut() {}, _ovlIqSmooth: value => value,
  _ovlThemeColors: () => ({grid: '#333', fgMuted: '#888'}),
});
vm.runInContext(html.slice(html.indexOf('const _OVL_CHART_DECIM ='), html.indexOf('// Liga/desliga painéis individualmente')), context);
vm.runInContext(html.slice(html.indexOf('const _OVL_GPIO_AXES ='), html.indexOf('function buildOverlayHTML()')), context);
for (const name of ['ovlMaxSamples', 'ovlPush', '_ovlOnHidReport']) vm.runInContext(source(name), context);
const state = vm.runInContext('overlayState', context);
const report = new DataView(new ArrayBuffer(30));
report.setInt16(14, -32767, true);
report.setInt16(16, 0, true);
report.setInt16(18, 32767, true);
report.setInt16(22, -16384, true);
function send(n = 10, data = report, reportId = 1) {
  for (let i = 0; i < n; i++) context._ovlOnHidReport({reportId, data});
}
send(9);
assert.equal(state.gpio.rx.length, 0, 'reuse chart decimation');
send(1);
assert.equal(state.gpio.rx[0], 0);
assert.equal(state.gpio.ry[0], 50);
assert.equal(state.gpio.rz[0], 100);
assert(Math.abs(state.gpio.slider[0] - 25) < 0.01, 'Slider uses offset 22');
state.paused = true;
send();
assert.equal(state.gpio.rx.length, 1, 'pause freezes GPIO acquisition');
state.paused = false;
send(10, new DataView(new ArrayBuffer(23)));
send(10, report, 2);
assert.equal(state.gpio.rx.length, 1, 'short or unrelated reports ignored');
state.windowSec = 1;
send(1100);
assert.equal(state.gpio.rx.length, 100, 'history respects acquisition window');
assert.equal(context._ovlGpioPercent(-32768), 0, 'clamp signed HID minimum');

async function main() {
  const replies = {'gpio.1.mode': '2', 'gpio.1.idx': '3', 'gpio.2.mode': '0',
    'gpio.3.mode': '2', 'gpio.3.idx': '0', 'gpio.4.mode': '1'};
  context.readPropOffb = async key => replies[key];
  for (const key of ['rx', 'ry', 'rz', 'slider']) elements.set('ovl-gpio-' + key, {checked: true});
  await context._ovlRefreshGpioMapping();
  assert.equal(JSON.stringify(state.gpioMapping), '[{"pin":1,"index":3},{"pin":3,"index":0}]');
  assert.equal(context._ovlGpioLabel(3), 'GPIO 1 → Slider');
  assert(elements.get('ovl-gpio-ry').disabled, 'unconfigured channels disabled');
  assert.equal(state.gpio.rx.length, 0, 'mapping refresh clears old history');
  context.readPropOffb = async () => '0';
  await context._ovlRefreshGpioMapping();
  assert.equal(state.gpioMapping.length, 0, 'confirmed empty mapping');
  context.readPropOffb = async () => null;
  await context._ovlRefreshGpioMapping();
  assert.equal(state.gpioMapping, null, 'failed read falls back to HID labels');
  assert(!elements.get('ovl-gpio-ry').disabled);
  context.writer = null;
  context.readPropOffb = async () => { throw Error('must not read without serial'); };
  await context._ovlRefreshGpioMapping();
  assert.equal(state.gpioMapping, null);
  assert(!state.gpioMappingBusy, 'refresh releases its busy flag');

  const labels = [];
  const canvasContext = new Proxy({fillText: text => labels.push(text)}, {
    get: (obj, key) => obj[key] || (() => {}),
  });
  state.cvGpio = {clientWidth: 480, clientHeight: 250, getContext: () => canvasContext};
  context.drawOvlGpioChart();
  assert(labels.includes('100%') && labels.includes('0%'), 'fixed percentage scale');
  assert(labels.some(label => label.startsWith('Slider ')), 'four-channel legend');
  state.gpioMapping = [];
  context.drawOvlGpioChart();
  assert(labels.includes('ovl.gpio_empty'), 'empty state rendered');
  console.log('PASS: GPIO HID offsets, percentage, decimation, pause, history, mapping, fallback and chart');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
