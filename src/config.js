// Central configuration. Every timing is overridable so tests can run in milliseconds.
export function loadConfig(overrides = {}) {
  const e = process.env;
  const num = (k, d) => (e[k] !== undefined && e[k] !== '' ? Number(e[k]) : d);
  const prod = e.NODE_ENV === 'production';
  const cfg = {
    port: num('PORT', 3000),
    dbPath: e.DB_PATH || './data/tomato.db',
    jwtSecret: e.JWT_SECRET || (prod ? '' : 'dev-only-jwt-secret'),
    webhookSecret: e.WEBHOOK_SECRET || (prod ? '' : 'whsec_aiopen_r2_test'),
    enableEval: e.ENABLE_EVAL === 'true',
    seedDemo: e.SEED_DEMO === 'true',
    adminEmail: e.ADMIN_EMAIL || '',
    adminPassword: e.ADMIN_PASSWORD || '',
    anthropicApiKey: e.ANTHROPIC_API_KEY || '',
    supportModel: e.SUPPORT_MODEL || 'claude-sonnet-5-5',

    offerTtlMs: num('OFFER_TTL_MS', 30_000),
    offlineAfterMs: num('OFFLINE_AFTER_MS', 60_000),
    dispatchRadiusKm: num('DISPATCH_RADIUS_KM', 5),
    dispatchMaxRadiusKm: num('DISPATCH_MAX_RADIUS_KM', 12),
    dispatchRetryMs: num('DISPATCH_RETRY_MS', 2_000),
    reofferCooldownMs: num('REOFFER_COOLDOWN_MS', 60_000),
    dispatchGiveUpMs: num('DISPATCH_GIVE_UP_MS', 15 * 60_000),
    sweepIntervalMs: num('SWEEP_INTERVAL_MS', 5_000),
    flushIntervalMs: num('LOCATION_FLUSH_MS', 1_000),
    workerPollMs: num('WORKER_POLL_MS', 100),
    webhookToleranceSec: num('WEBHOOK_TOLERANCE_SEC', 300),
    autoAcceptOnPayment: e.AUTO_ACCEPT_ON_PAYMENT !== 'false',
    rateLimitPerMin: num('RATE_LIMIT_PER_MIN', 3000),
    locationRateLimitPerMin: num('LOCATION_RATE_LIMIT_PER_MIN', 300),

    avgSpeedKmh: num('AVG_SPEED_KMH', 22),
    detourFactor: 1.3,
    prepEstimateSec: num('PREP_ESTIMATE_SEC', 900),
    pickupBufferSec: num('PICKUP_BUFFER_SEC', 120),
    // delay classification thresholds (ms)
    delay: {
      paymentMs: num('DELAY_PAYMENT_MS', 5 * 60_000),
      prepMs: num('DELAY_PREP_MS', 20 * 60_000),
      dispatchMs: num('DELAY_DISPATCH_MS', 2 * 60_000),
      pickupMs: num('DELAY_PICKUP_MS', 10 * 60_000),
      transitSlack: 1.5,
    },
    log: e.LOG !== 'false',
    ...overrides,
  };
  if (prod && (!cfg.jwtSecret || !cfg.webhookSecret)) {
    throw new Error('JWT_SECRET and WEBHOOK_SECRET must be set in production');
  }
  return cfg;
}
