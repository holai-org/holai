module.exports = {
  up(state) { state.schedules = state.schedules || []; return state; },
  down(state) { delete state.schedules; return state; }
};
