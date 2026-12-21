const bearer = [{ bearerAuth: [] }];
const errRef = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
const json = (schema) => ({ 'application/json': { schema } });
const idParam = (name, desc) => ({ name, in: 'path', required: true, schema: { type: 'string' }, description: desc });

export function buildOpenApi() {
  const op = (tag, summary, { roles, body, params = [], ok = 200, resp, headers = [], description } = {}) => ({
    tags: [tag], summary, description: [description, roles ? `Roles: ${roles}` : ''].filter(Boolean).join('\n\n') || undefined,
    security: roles ? bearer : undefined,
    parameters: [...params, ...headers],
    requestBody: body ? { required: true, content: json(body) } : undefined,
    responses: { [ok]: { description: 'Success', content: resp ? json(resp) : undefined }, default: errRef },
  });
  const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
  return {
    openapi: '3.0.3',
    info: {
      title: 'Tomato Live API', version: '1.0.0',
      description: 'Order dispatch and live tracking backend.\n\nAuth: `Authorization: Bearer <JWT>` (get one from /api/auth/login or /api/eval/actors).\n' +
        'Errors always look like `{ "error": { "code", "message", "details?", "request_id" } }`.\n\n' +
        'Live tracking: `GET /api/orders/{id}/track` is Server-Sent Events. Events: `snapshot`, `status`, `assigned`, `location`, `eta`, `payment`, `dispatch`. ' +
        'Browsers cannot set headers on EventSource, so pass `?access_token=<JWT>`.',
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {}, request_id: { type: 'string' } } } } },
        Order: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] }, total: { type: 'number' }, payment_status: { type: 'string', enum: ['PENDING', 'PAID', 'REFUND_PENDING'] }, rider_id: { type: 'string', nullable: true }, customer_id: { type: 'string' }, restaurant_id: { type: 'string' }, items: { type: 'array', items: { type: 'object' } }, delivery: { type: 'object' }, eta: { type: 'object' } } },
        CreateOrder: { type: 'object', required: ['restaurant_id', 'items'], properties: { restaurant_id: { type: 'string' }, items: { type: 'array', items: { type: 'object', required: ['name', 'quantity', 'price'], properties: { name: { type: 'string' }, quantity: { type: 'integer', minimum: 1 }, price: { type: 'number', minimum: 0 } } } }, delivery: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, address: { type: 'string' } } } } },
        Location: { type: 'object', required: ['lat', 'lng'], properties: { lat: { type: 'number' }, lng: { type: 'number' }, speed_kmh: { type: 'number' }, heading: { type: 'number' } } },
      },
    },
    paths: {
      '/api/auth/register': { post: op('Auth', 'Register customer / restaurant / rider', { ok: 201, body: { type: 'object', required: ['email', 'password', 'role'], properties: { email: { type: 'string' }, password: { type: 'string', minLength: 8 }, role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] }, name: { type: 'string' }, lat: { type: 'number' }, lng: { type: 'number' }, capacity: { type: 'integer' } } } }) },
      '/api/auth/login': { post: op('Auth', 'Login, returns JWT', { body: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } } }) },
      '/api/restaurants': { get: op('Orders', 'List restaurants', { roles: 'any authenticated' }) },
      '/api/orders': { post: op('Orders', 'Create order (idempotent)', { roles: 'customer', ok: 201, body: ref('CreateOrder'), resp: ref('Order'), headers: [{ name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' }, description: 'Same key + same body returns the original order (200, Idempotent-Replayed: true). Same key + different body: 422.' }] }) },
      '/api/orders/{id}': { get: op('Orders', 'Get order (with live ETA)', { roles: 'customer owner, restaurant owner, assigned rider, admin', params: [idParam('id')], resp: ref('Order') }) },
      '/api/orders/{id}/status': { post: op('Orders', 'Transition order status', { roles: 'restaurant (ACCEPTED/READY/CANCELLED), rider (PICKED_UP/DELIVERED), customer (CANCELLED before READY), admin', params: [idParam('id')], body: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] }, reason: { type: 'string' } } }, description: 'Illegal transitions return 409 INVALID_TRANSITION. ACCEPTED before payment returns 402 PAYMENT_REQUIRED.' }) },
      '/api/orders/{id}/track': { get: op('Tracking', 'Live tracking (Server-Sent Events)', { roles: 'order participants (Bearer or ?access_token=)', params: [idParam('id'), { name: 'access_token', in: 'query', schema: { type: 'string' } }] }) },
      '/api/riders/{id}/location': { post: op('Riders', 'Ingest rider location ping (every ~5s)', { roles: 'rider (self)', ok: 202, params: [idParam('id')], body: ref('Location') }) },
      '/api/riders/{id}': { get: op('Riders', 'Rider state (online, load, capacity)', { roles: 'rider (self), admin', params: [idParam('id')] }) },
      '/api/riders/{id}/offers': { get: op('Dispatch', 'Open offers for rider', { roles: 'rider (self), admin', params: [idParam('id')], resp: { type: 'object', properties: { offers: { type: 'array', items: { type: 'object', properties: { offer_id: { type: 'string' }, order_id: { type: 'string' } } } } } } }) },
      '/api/riders/{id}/offers/{offerId}/accept': { post: op('Dispatch', 'Accept an offer', { roles: 'rider (self)', params: [idParam('id'), idParam('offerId')], description: '410 OFFER_EXPIRED if the 30s window passed; 409 if the order/capacity is no longer available. Repeating a successful accept is idempotent.' }) },
      '/api/riders/{id}/offers/{offerId}/reject': { post: op('Dispatch', 'Reject an offer', { roles: 'rider (self)', params: [idParam('id'), idParam('offerId')] }) },
      '/api/payments/webhook': { post: op('Payments', 'Payment provider webhook', { body: { type: 'object', properties: { id: { type: 'string' }, type: { type: 'string', enum: ['payment.succeeded'] }, data: { type: 'object', properties: { order_id: { type: 'string' }, amount: { type: 'number' } } } } }, headers: [{ name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' }, description: 't=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>' }], description: 'Forged signature: 401. Timestamp older than 5 min: 400. Replayed event id: 200 with duplicate=true and no side effects.' }) },
      '/api/payments/mock/pay': { post: op('Payments', 'Mock provider: sign + deliver payment.succeeded for an order', { roles: 'customer owner, admin', body: { type: 'object', required: ['order_id'], properties: { order_id: { type: 'string' } } } }) },
      '/api/support/ask': { post: op('Support', 'AI support: ask about an order (tool-grounded)', { roles: 'customer, admin', body: { type: 'object', required: ['question'], properties: { question: { type: 'string' }, order_id: { type: 'string' } } } }) },
      '/api/ops/delays': { get: op('Ops', 'Delay classification summary for ops', { roles: 'admin', params: [{ name: 'minutes', in: 'query', schema: { type: 'integer', default: 120 } }] }) },
      '/api/admin/stats': { get: op('Ops', 'Runtime stats (queue depth, online riders, surge)', { roles: 'admin' }) },
      '/api/admin/invariants': { get: op('Ops', 'Verify no double assignment / over-capacity', { roles: 'admin' }) },
      '/api/eval/actors': { post: op('Test hooks', 'Create test riders/restaurants/customers (needs ENABLE_EVAL=true)', { ok: 201, body: { type: 'object', properties: { riders: { type: 'integer' }, restaurants: { type: 'integer' }, customers: { type: 'integer' }, near: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' } } }, rider_capacity: { type: 'integer' } } } }) },
      '/health': { get: op('Meta', 'Liveness') },
    },
  };
}

export const docsHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Tomato Live API docs</title>
<link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css"></head><body><div id="ui"></div>
<script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#ui',persistAuthorization:true})</script></body></html>`;
