const { EventEmitter } = require('events');

/** Shared event bus; the WebSocket endpoint broadcasts every `event` to clients. */
const bus = new EventEmitter();

function publish(type, payload = {}) {
  const event = { type, ts: new Date().toISOString(), ...payload };
  bus.emit('event', event);
  return event;
}

module.exports = { bus, publish };
