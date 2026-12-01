// Example migration: numbered files in migrations/,
// `up` runs before activation, `down` makes rollback safe.
module.exports = {
  up(state) {
    state.rooms = state.rooms || [];
    return state;
  },
  down(state) {
    delete state.rooms;
    return state;
  },
};
