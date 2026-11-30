# RateOrder Bot

WhatsApp rate & order platform for traders (multi-tenant, Baileys QR linking, MongoDB Atlas). Spec: [`SRS_v2_WhatsApp_Rate_Order_Platform_Baileys.md`](SRS_v2_WhatsApp_Rate_Order_Platform_Baileys.md).

```
v1/
├── SRS_v2_...md      requirements
├── backend/          Node.js API + WhatsApp (Baileys) workers + bot engine  -> backend/README.md
└── frontend/         static dashboard SPA (separate deployable)             -> frontend/README.md
```

Deployment (Vercel + AWS + Atlas): see [`deploy.md`](deploy.md).

Backend and frontend are independent projects (own `package.json`, own Dockerfile) that communicate only via the REST/SSE API.

```bash
# terminal 1
cd backend && npm install && cp .env.example .env   # fill MONGODB_URI, WA_ENC_KEY, JWT_SECRET (npm run genkey)
npm start                                            # :3000   (add WA_PROVIDER=mock to try it without WhatsApp)
# terminal 2
cd frontend && npm start                             # :5173 -> open this
```
