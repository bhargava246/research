# RateOrder Bot - Frontend

Mobile-first dashboard (tenant owner/staff + platform admin). Plain ES modules, no build step, no dependencies.
Talks to `../backend` over its REST API and one SSE stream (live WhatsApp QR/status).

```
public/
  index.html
  config.js          runtime config: window.RATEORDER_CONFIG = { apiBase }
  css/styles.css
  js/
    app.js           bootstrap, auth screens, shell/nav, hash router, alert polling
    core.js          api() client, store, toast/modal helpers, formatters
    pages/
      tenant.js      home, rates, orders, customers, products, messages, settings, staff
      whatsapp.js    WhatsApp link page (QR/pairing over SSE), handoff inbox, dev simulator
      admin.js       platform admin: tenants, sessions, health, audit
scripts/
  serve.js           static server + dev proxy for /api   (npm start)
  check.js           syntax + import/asset resolution check (npm run check)
```

## Run

```bash
npm start            # http://localhost:5173, proxies /api -> http://localhost:3000
```

- **Dev:** leave `apiBase` empty; start the backend on :3000 (`BACKEND_URL` overrides the proxy target).
- **Production:** host `public/` on any static host/CDN and set `apiBase` in `config.js` to the API origin
  (e.g. `https://api.example.com`), then add that frontend origin to the backend's `CORS_ORIGINS`.
  Or use the Dockerfile with `API_BASE=https://api.example.com` (generates `/config.js` at runtime).
- If hosted on a different origin, also allow it in your host's CSP `connect-src` (`serve.js` does this from `API_BASE`).
