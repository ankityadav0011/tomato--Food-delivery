// from -> to -> roles allowed to make that move. Anything not listed is illegal.
const TRANSITIONS = {
  PLACED: { ACCEPTED: ['restaurant', 'admin'], CANCELLED: ['customer', 'restaurant', 'admin'] },
  ACCEPTED: { READY: ['restaurant', 'admin'], CANCELLED: ['restaurant', 'admin'] },
  READY: { PICKED_UP: ['rider', 'admin'], CANCELLED: ['admin'] },
  PICKED_UP: { DELIVERED: ['rider', 'admin'] },
  DELIVERED: {},
  CANCELLED: {},
};

const canTransition = (from, to) => Boolean(TRANSITIONS[from]?.[to]);
const roleCan = (from, to, role) => canTransition(from, to) && TRANSITIONS[from][to].includes(role);

module.exports = { TRANSITIONS, canTransition, roleCan };
