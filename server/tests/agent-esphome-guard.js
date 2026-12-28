/**
 * The esphome device-name guard: naming an ESPHome device in the question
 * must route to esphome 'readings' deterministically — small local models
 * scatter these questions across tuya / orbit / no answer at all, although
 * the device pushes exactly these sensor values to the esphome tool.
 * Pure logic test, no server started:
 *   node tests/agent-esphome-guard.js
 */
const { esphomeDeviceNamed } = require('../src/services/agent');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// fake pluginManager exposing the esphome telemetry store
const devices = {
  'boiler-room-temprature': { readings: { temperatureC: 21.5 }, ts: new Date().toISOString(), aliases: ['котельная', 'boiler room'] },
  'hall-climate': { readings: { humidityPercent: 44 }, ts: new Date().toISOString() },
};
const pm = (opts = {}) => ({
  enabled: { esphome: opts.disabled ? false : true },
  instances: opts.noInstance ? {} : { esphome: { instance: { teleRead: () => ({ devices: opts.empty ? {} : devices }) } } },
});

check('full device name in the question', esphomeDeviceNamed("what's the temperature at boiler-room-temprature?", pm()) === 'boiler-room-temprature');
check('name with spaces instead of hyphens', esphomeDeviceNamed('how is the boiler room temprature doing', pm()) === 'boiler-room-temprature');
check('second device matches too', esphomeDeviceNamed('влажность на hall climate', pm()) === 'hall-climate');
check('case-insensitive', esphomeDeviceNamed('BATTERY OF BOILER-ROOM-TEMPRATURE', pm()) === 'boiler-room-temprature');
check('room phrasing without the full name', esphomeDeviceNamed("what's the temperature in the boiler room", pm()) === 'boiler-room-temprature');
check('room phrasing ru sensor word', esphomeDeviceNamed('температура в boiler room', pm()) === 'boiler-room-temprature');
check('leading segments without a sensor word stay untouched', esphomeDeviceNamed('switch the boiler room light off', pm()) === null);
check('another device leading segments', esphomeDeviceNamed('humidity in the hall climate', pm()) === 'hall-climate');
check('RU alias matches the question about the room', esphomeDeviceNamed('какая температура в котельной?', pm()) === 'boiler-room-temprature');
check('RU alias without any sensor word', esphomeDeviceNamed('что там котельная?', pm()) === 'boiler-room-temprature');
check('RU alias inflected (case ending)', esphomeDeviceNamed('сколько градусов сейчас в котельной', pm()) === 'boiler-room-temprature');
check('alias in latin script', esphomeDeviceNamed('how is the boiler room doing', pm()) === 'boiler-room-temprature');
// NOT a device ask — must stay null (an alias-bearing device matched above)
check('unrelated room without aliases stays null', esphomeDeviceNamed('какая температура в гостиной?', pm()) === null);
check('control phrasing with an alias stays null', esphomeDeviceNamed('выключи свет в котельной', pm()) === null);
check('control phrasing en with an alias stays null', esphomeDeviceNamed('switch the boiler room light off', pm()) === null);
check('alias match needs the stem, not any substring', esphomeDeviceNamed('котлы для отопления', pm()) === null);

check('no device mentioned', esphomeDeviceNamed("what's the temperature outside?", pm()) === null);
check('telemetry empty', esphomeDeviceNamed('temperature at boiler-room-temprature', pm({ empty: true })) === null);
check('plugin disabled', esphomeDeviceNamed('temperature at boiler-room-temprature', pm({ disabled: true })) === null);
check('plugin absent', esphomeDeviceNamed('temperature at boiler-room-temprature', pm({ noInstance: true })) === null);
check('broken plugin tolerated', esphomeDeviceNamed('temperature at boiler-room-temprature', { enabled: {}, instances: { esphome: { instance: {} } } }) === null);
check('empty transcript', esphomeDeviceNamed('', pm()) === null);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall esphome guard checks passed');
process.exit(failures ? 1 : 0);
