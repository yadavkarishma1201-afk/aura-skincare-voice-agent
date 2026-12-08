// Mock order database + tool implementations.
// Policy math lives HERE (in code), not in the LLM, so the agent can't miscompute eligibility.

const ORDERS = {
  'ORD-101': {
    customer: 'Priya Sharma',
    product: 'Vitamin C Serum (30ml)',
    value: 699,
    status: 'Out for Delivery',
    carrier: 'BlueDart',
    tracking_id: 'BD-982103',
    notes: 'Expected by 6 PM today',
  },
  'ORD-102': {
    customer: 'Rahul Verma',
    product: 'Hydrating Sunscreen SPF 50',
    value: 499,
    status: 'Delivered',
    carrier: 'Delhivery',
    tracking_id: 'DL-441029',
    notes: 'Delivered 14 days ago',
    days_since_delivery: 14,
  },
  'ORD-103': {
    customer: 'Ananya Patel',
    product: 'Green Tea Face Wash + Toner',
    value: 850,
    status: 'Processing',
    carrier: null,
    tracking_id: null,
    notes: 'Ordered 3 hours ago. Eligible for cancellation',
  },
};

// Speech-to-text mangles IDs ("ORD 101", "order one oh one", "101"). Normalise leniently.
const WORDS = { zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

function normaliseOrderId(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.toLowerCase().replace(/[-_.,]/g, ' ');
  s = s.replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g, (m) => WORDS[m]);
  const digits = (s.match(/\d/g) || []).join('');
  if (digits.length < 3) return null;
  return `ORD-${digits}`;
}

function getOrderDetails(args) {
  const id = normaliseOrderId(args && args.order_id);
  if (!id) {
    return { found: false, error: 'MISSING_OR_INVALID_FORMAT', message: 'No usable order ID. Ask the customer for it (format ORD-101).' };
  }
  const o = ORDERS[id];
  if (!o) {
    return { found: false, order_id: id, error: 'NOT_FOUND', message: `No order exists with ID ${id}. Ask the customer to repeat or verify it. Do not guess.` };
  }
  const out = {
    found: true,
    order_id: id,
    customer_first_name: o.customer.split(' ')[0],
    product: o.product,
    value_inr: o.value,
    status: o.status,
    carrier: o.carrier,
    tracking_id: o.tracking_id,
    notes: o.notes,
    can_cancel: o.status === 'Processing',
  };
  if (o.status === 'Processing') {
    out.cancellation_note = 'Order is Processing, so it can be cancelled if the customer confirms.';
  } else if (o.status === 'Shipped' || o.status === 'Out for Delivery') {
    out.cancellation_note = 'Cannot be cancelled now. Customer may refuse delivery at the doorstep.';
  }
  if (o.status === 'Delivered') {
    const d = o.days_since_delivery;
    out.days_since_delivery = d;
    out.within_return_window = d <= 7;
    out.within_damage_report_window = d <= 2;
    out.return_note = d <= 7
      ? 'Within 7 days. Return allowed ONLY if product is unopened, unused and in original packaging: confirm with customer.'
      : `Delivered ${d} days ago, outside the 7-day return window. Do NOT promise a return or refund. A damaged/defective report also needed to be made within 48 hours of delivery.`;
  }
  return out;
}

function cancelOrder(args, session) {
  const id = normaliseOrderId(args && args.order_id);
  if (!id) return { success: false, error: 'MISSING_OR_INVALID_FORMAT' };
  const o = ORDERS[id];
  if (!o) return { success: false, error: 'NOT_FOUND', order_id: id };
  const status = session.cancelled.has(id) ? 'Cancelled' : o.status;
  if (status === 'Cancelled') return { success: false, order_id: id, error: 'ALREADY_CANCELLED' };
  if (status !== 'Processing') {
    return { success: false, order_id: id, error: 'NOT_ELIGIBLE', message: `Order is ${status}; cancellation is only possible while Processing.` };
  }
  session.cancelled.add(id); // per-call state only; the shared mock DB is never mutated
  return { success: true, order_id: id, message: 'Order cancelled. Refund goes back to the original payment method.' };
}

const TOOLS = [
  {
    name: 'get_order_details',
    description: 'Look up a customer order by ID. Use whenever the customer asks about order status, delivery, tracking, cancellation or return eligibility for a specific order. Returns found:false for unknown IDs.',
    input_schema: {
      type: 'object',
      properties: { order_id: { type: 'string', description: 'Order ID as the customer said it, e.g. ORD-101' } },
      required: ['order_id'],
    },
  },
  {
    name: 'cancel_order',
    description: 'Cancel an order. Call ONLY after the customer has explicitly confirmed they want to cancel. Works only for orders in Processing status.',
    input_schema: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
    },
  },
];

function runTool(name, args, session) {
  if (name === 'get_order_details') {
    const r = getOrderDetails(args);
    if (r.found && session.cancelled.has(r.order_id)) { r.status = 'Cancelled'; r.can_cancel = false; }
    return r;
  }
  if (name === 'cancel_order') return cancelOrder(args, session);
  return { error: 'UNKNOWN_TOOL' };
}

module.exports = { ORDERS, TOOLS, runTool };
