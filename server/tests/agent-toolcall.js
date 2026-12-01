/**
 * Agent decide-phase recovery: some models emit the tool call as PLAIN TEXT
 * in the message content instead of the structured tool_calls field — the
 * agent must run the tool instead of speaking the raw JSON to the user.
 * Pure logic test, no server started:
 *   node tests/agent-toolcall.js
 */
const { parseTextToolCall } = require('../src/services/agent');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// qwen-style tool_call tags, built from parts (the raw token breaks some shells)
const TC_OPEN = String.fromCharCode(60) + 'tool_call' + String.fromCharCode(62);
const TC_CLOSE = String.fromCharCode(60) + '/tool_call' + String.fromCharCode(62);

// the exact user-reported shape: bare JSON object as the whole reply
check('bare JSON tool call', (() => {
  const c = parseTextToolCall('{"name": "orbit", "arguments": {"action": "now"}}');
  return c?.name === 'orbit' && c?.args?.action === 'now';
})());

check('tool call in a code fence', (() => {
  const c = parseTextToolCall('```json\n{"name": "manage_light", "arguments": {"action": "off", "device": "kitchen"}}\n```');
  return c?.name === 'manage_light' && c?.args?.device === 'kitchen';
})());

check('string arguments are parsed', (() => {
  const c = parseTextToolCall('{"name": "media_library", "arguments": "{\\"action\\": \\"play\\"}"}');
  return c?.name === 'media_library' && c?.args?.action === 'play';
})());

check('named tool-call tag with surrounding text', (() => {
  const c = parseTextToolCall(`Sure. ${TC_OPEN}{"name": "cameras", "arguments": {"action": "list"}}${TC_CLOSE} done.`);
  return c?.name === 'cameras' && c?.args?.action === 'list';
})());

check('function_call wrapper form', (() => {
  const c = parseTextToolCall('{"function_call": {"name": "backup", "arguments": {"action": "run"}}}');
  return c?.name === 'backup' && c?.args?.action === 'run';
})());

check('function wrapper form (ollama native shape)', (() => {
  const c = parseTextToolCall('{"function": {"name": "orbit", "arguments": {"action": "now"}}}');
  return c?.name === 'orbit' && c?.args?.action === 'now';
})());

check('echoed tool_calls array form', (() => {
  const c = parseTextToolCall('{"tool_calls": [{"function": {"name": "tuya", "arguments": {"action": "list", "device": "kitchen"}}}]}');
  return c?.name === 'tuya' && c?.args?.device === 'kitchen';
})());

check('plain reply stays a reply', parseTextToolCall('It is 10 degrees outside right now.') === null);
check('empty content', parseTextToolCall('') === null);
check('malformed JSON', parseTextToolCall('{"name": "orbit", "arguments": {') === null);
check('JSON without a tool name', parseTextToolCall('{"answer": "yes"}') === null);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall tool-call recovery checks passed');
process.exit(failures ? 1 : 0);
