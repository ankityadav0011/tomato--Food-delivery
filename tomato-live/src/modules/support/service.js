const config = require('../../config');
const { AppError } = require('../../utils/errors');
const { getOrder, listMyOrders } = require('./tools');
const { askLlm } = require('./llm');

// Words that claim a state. The AI may only use the words that match the real status.
const CLAIMS = {
  PLACED: /\bplaced\b/i,
  ACCEPTED: /\baccepted\b/i,
  READY: /\bready\b/i,
  PICKED_UP: /picked[ _-]?up|on (its|the) way|out for delivery/i,
  DELIVERED: /\bdelivered\b/i,
  CANCELLED: /\bcancel+ed\b/i,
};
const ALLOWED = {
  PLACED: ['PLACED'],
  ACCEPTED: ['PLACED', 'ACCEPTED'],
  READY: ['PLACED', 'ACCEPTED', 'READY'],
  PICKED_UP: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'],
  DELIVERED: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'],
  CANCELLED: ['PLACED', 'CANCELLED'],
};
// "not accepted yet" or "will be delivered" do not claim that it already happened.
const NOT_A_CLAIM = /(\bnot( yet)?( been)?|n't( yet)?( been)?|\bwill be)\s+(accepted|ready|picked[ _-]?up|delivered|cancel+ed|on (its|the) way|out for delivery)/gi;
const isGrounded = (text, status) => {
  const claims = text.replace(NOT_A_CLAIM, '');
  return Object.entries(CLAIMS).every(([claim, pattern]) => ALLOWED[status].includes(claim) || !pattern.test(claims));
};

function templateAnswer(f) {
  const eta = f.eta_minutes > 0 ? ` Estimated arrival in about ${f.eta_minutes} minutes.` : '';
  return `Your order is ${f.status}. ${f.explanation}${eta}`;
}

async function ask(customerId, question, orderId) {
  let id = orderId;
  if (!id) {
    const orders = await listMyOrders(customerId);
    const active = orders.find((o) => !['DELIVERED', 'CANCELLED'].includes(o.status)) || orders[0];
    if (!active) return { answer: 'You do not have any orders yet.', order: null, delay_reason: null, source: 'template', tool_calls: ['list_my_orders'] };
    id = active.order_id;
  }
  const facts = await getOrder(customerId, id);
  if (!facts) throw new AppError(404, 'NOT_FOUND', 'Order not found');

  let answer = templateAnswer(facts);
  let source = 'template';
  let toolCalls = ['get_order'];
  if (config.geminiApiKey) {
    try {
      const reply = await askLlm(customerId, question, facts);
      // Use the AI text only if it called a tool and claims nothing false about the status.
      if (reply.text && reply.toolCalls.length && isGrounded(reply.text, facts.status)) {
        [answer, source, toolCalls] = [reply.text, 'llm', reply.toolCalls];
      } else {
        console.warn('AI reply not used:', reply.toolCalls.length ? reply.text || '(empty)' : 'no tool was called');
      }
    } catch (err) {
      console.warn('AI unavailable, using template:', err.message);
    }
  }
  // Status and reason in the response always come from the database.
  return { answer, order: { id: facts.order_id, status: facts.status, eta_minutes: facts.eta_minutes }, delay_reason: facts.delay_reason, source, tool_calls: toolCalls };
}

module.exports = { ask, isGrounded };
