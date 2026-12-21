# Tomato Live: Learning Guide (Hinglish)

Yeh doc project ko samajhne aur 20-minute walkthrough ke liye hai. Har concept ke saath file ka naam diya hai, taaki code khol ke dekh sako.

## 1. Poori tasveer
Order ka safar: customer order banata hai → payment webhook aata hai → order ACCEPTED → restaurant READY karta hai → **queue** mein dispatch job jaata hai → worker sabse paas wale free rider ko **offer** deta hai → rider 30 sec mein accept kare → pickup → delivery. Customer SSE se rider ko live dekhta hai.

| Module | Kaam |
|---|---|
| `src/orders.js` | state machine, idempotent create, role rules |
| `src/queue.js` | DB-backed durable job queue + worker loop |
| `src/dispatch.js` | offer dena, accept, expire, invariants |
| `src/locations.js` | rider pings, geo index, offline detection |
| `src/geo.js` | haversine, grid index |
| `src/tracking.js` | ETA + SSE |
| `src/payments.js` | webhook signature, replay protection |
| `src/support.js` | AI support (tools) + delay classifier |
| `src/db.js` | schema, transaction helper |

## 2. Key concepts

### 2.1 Idempotency (`orders.js create`)
Network retry par same order do baar na bane. Client `Idempotency-Key` bhejta hai; DB mein `(user_id, key)` primary key hai. Same key + same body → purana order (200). Same key + alag body → 422. 20 parallel requests bhi 1 hi order banati hain, kyunki write transaction ke andar hota hai.

### 2.2 State machine
`TRANSITIONS` map mein sirf legal moves hain. Illegal → 409 `INVALID_TRANSITION`. Role check alag: restaurant sirf apne order ko ACCEPTED/READY kar sakta hai, rider sirf assigned order ko PICKED_UP/DELIVERED. Unpaid order accept karo to 402.

### 2.3 Queue (dispatch HTTP request ke andar nahi)
`jobs` table = durable queue. `(type, key)` unique hai (queued jobs ke liye), isliye ek order ke do dispatch job collapse ho jaate hain. Worker har 100ms poll karta hai, job ko `running` claim karta hai, fail ho to retry with backoff. Server restart par bhi jobs bachte hain (DB mein hain).

### 2.4 Double assignment kaise rukta hai (sabse important sawal)
Chaar layer:
1. Sirf worker dispatch karta hai, ek order ek time par ek hi job.
2. `BEGIN IMMEDIATE`: poora read-check-write ek lock ke andar.
3. Compare-and-set: `UPDATE orders SET rider_id=? WHERE rider_id IS NULL AND status='READY'` aur `UPDATE users SET load=load+1 WHERE load<capacity`. `changes === 1` check hota hai.
4. DB constraints: partial unique index (ek order ka ek hi PENDING / ek hi ACCEPTED offer) aur `CHECK(load <= capacity)`. Code mein bug ho tab bhi DB mana kar dega.

`GET /api/admin/invariants` data se dobara verify karta hai.

### 2.5 Timeout ke baad accept
Offer 30s ka hai. `offer_expire` job EXPIRED mark karke agle rider ko bhejta hai. Agar job abhi chali nahi aur rider late accept kare, to `accept()` khud `expires_at` check karta hai → 410 `OFFER_EXPIRED`, order assign nahi hota. Same offer dobara accept (jo pehle successful tha) → idempotent 200.

### 2.6 Location writes ka scale
Ping = memory mein Map + grid index update (O(1)), DB call nahi, 202 turant. Dirty riders har 1 sec mein ek hi transaction mein DB mein flush (write-behind). Nearest query sirf radius ke grid cells scan karti hai. 60 sec silent rider → offline, index se bahar, uske open offers aage badhte hain. Bade scale par `GeoIndex` ko Redis `GEOADD/GEOSEARCH` se badal sakte ho.

### 2.7 Payment webhook (`payments.js`)
- Signature: `HMAC-SHA256(secret, "<t>.<raw body>")`, constant-time compare (`timingSafeEqual`). **Raw body** use hoti hai, parsed JSON nahi, isliye route par `express.raw`.
- Galat signature → 401. Purana timestamp (>5 min) → 400 (replay window).
- Event `id` DB mein save: dobara aaye to 200 `duplicate:true`, koi side effect nahi.
- Amount mismatch → 422. Payment ke baad hi order ACCEPTED.

### 2.8 ETA aur live tracking
ETA = (rider→restaurant + restaurant→customer) distance × 1.3 detour ÷ speed + pickup buffer. Pickup ke baad sirf rider→customer. Har ping par subscribed orders ko `location` event (ETA ke saath) jaata hai. SSE ke liye `?access_token=` isliye ki browser ka EventSource header nahi bhej sakta.

### 2.9 AI support (`support.js`)
LLM ko seedha order data nahi diya jaata; woh **tools** call karta hai (`get_order_status`, `get_live_tracking`, `get_order_timeline`, `analyze_delay`), jo DB se real data padhte hain aur ownership check karte hain. System prompt: tool result ke bina kuch mat batao. Response mein `grounded_on` hota hai (kaunsa tool, kya output). Key na ho to rule-based planner wahi tools chalata hai. Delay reasons ke liye alag deterministic classifier hai (stage-wise time vs threshold).

## 3. Bonus features
- **Batching:** same restaurant ka koi order pehle se le chuka rider ko distance score ×0.5.
- **Surge:** READY orders > online riders to search radius 2× tak badhta hai.
- **Rate limit:** token bucket per user/IP, 429 + `Retry-After`.

## 4. Chalane ke commands
```bash
npm install
npm test                                   # 14 tests
ENABLE_EVAL=true npm start                 # server
BASE_URL=http://localhost:3000 npm run simulate -- --riders 100 --orders 300 --duration 60 --speedup 40
```

## 5. Walkthrough ke liye practice sawal
1. Do riders ek saath same offer accept karein to kya hota hai? (2.4, test: `dispatch.test.js` RACE)
2. SQLite hi kyun? Scale kaise karoge? (single writer = simple correctness; SQL Postgres par portable, `FOR UPDATE SKIP LOCKED`, Redis GEO)
3. Server restart ho to pending offers/jobs ka kya? (jobs aur offers DB mein, `offer_expire` dobara chalta hai)
4. Webhook replay aur forged mein farq? (forged = signature galat 401; replay = valid signature, purana timestamp 400 ya same event id → duplicate)
5. Rider offline ho jaye order ke beech mein? (offers expire; assigned order rider ke saath rehta hai, `RIDER_OFFLINE` delay reason flag hota hai)
6. LLM galat status bataye to? (tools se hi jawab, `grounded_on` audit, error par "couldn't find")

## 6. Known limits (honest rehna)
- Single instance (SQLite). Refund real call nahi, sirf `REFUND_PENDING`.
- LLM path live API par test nahi hua; rule path tested hai.
- Idempotency-Key optional hai (bina key ke dedupe nahi hota).
