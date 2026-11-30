# Deployment Guide

| Part | Where | Why |
|---|---|---|
| **Frontend** (`frontend/`) | **Vercel** | Static SPA, no server code |
| **Backend** (`backend/`) | **AWS** (EC2 + Docker, ECS Fargate alternative in §6) | Holds long-lived WhatsApp sockets, so it needs an always-on server |
| **Database** | **MongoDB Atlas** | Business data plus encrypted WhatsApp sessions |

```
Browser ──HTTPS──► Vercel (static dashboard, app.example.com)
   │
   └──HTTPS + SSE (direct, CORS)──► api.example.com ─► Caddy :443 ─► backend container :3000 ─► MongoDB Atlas
                                                                              │
                                                                              └── WhatsApp (Baileys sockets)
```

Replace `app.example.com` and `api.example.com` throughout with your real domains.

## Rules that shape this deployment

1. **Run exactly one backend instance.** Each tenant's WhatsApp session may be held by only one process. The DB lease prevents corruption, but two instances cause "connection replaced" noise and one of them sits idle. Do not autoscale.
2. **Stop the old container before starting a new one** (no blue/green overlap). Sessions come back from the DB with no QR.
3. **Serverless backends won't work.** Lambda, Vercel Functions and App Runner scale to zero and drop sockets. Use a long-running process.
4. **The API must be on HTTPS**, because the Vercel site is HTTPS. Browsers block mixed content.
5. **`WA_ENC_KEY` is irreplaceable.** If it is lost or changed, every stored WhatsApp session becomes unreadable and every tenant must re-scan the QR. Back it up separately from the database.
6. **The server needs a fixed public IP**, so Atlas can allow-list it.

Deploy in this order: **Atlas → secrets → AWS backend → Vercel frontend → set CORS → verify.**

---

## 1. MongoDB Atlas

1. Create a project and a cluster. Use **M10 or higher for production**, because it gives you backups. The free M0 tier is fine for a throwaway pilot. All Atlas tiers are replica sets, so the transactions used for key writes work.
2. Pick the region closest to your AWS region (for example AWS `ap-south-1` and Atlas Mumbai).
3. **Database Access:** create a user such as `rateorder_app` with the built-in role **readWrite on the `rateorder` database** only.
4. **Network Access:** leave this empty until §3.1, then add the server's Elastic IP as `x.x.x.x/32`. Do not use `0.0.0.0/0` in production.
5. **Connect → Drivers:** copy the `mongodb+srv://…` string. URL-encode special characters in the password. Append the database name if you like; the app also reads `MONGODB_DB`.
6. Turn on **Backup** (M10+ and above). The `wasessions` and `wakeys` collections are already ciphertext. See the restore caveat in §8.

## 2. Secrets

On your laptop:

```bash
cd backend && npm install && npm run genkey
# WA_ENC_KEY=<64 hex>    JWT_SECRET=<96 hex>
```

Store these as **SecureString** parameters in **AWS Systems Manager Parameter Store**, under `/rateorder/prod/`. The path prefix becomes the env var name in §3.4. Parameter names are case-sensitive.

| Parameter (under `/rateorder/prod/`) | Value |
|---|---|
| `MONGODB_URI` | Atlas connection string |
| `MONGODB_DB` | `rateorder` |
| `WA_ENC_KEY` | 64 hex chars from `genkey` |
| `JWT_SECRET` | from `genkey` |
| `ADMIN_EMAIL` | platform admin login |
| `ADMIN_PASSWORD` | strong password (no spaces) |
| `CORS_ORIGINS` | `https://app.example.com` (set in §5, exact origin, no trailing slash) |
| `NODE_ENV` | `production` |
| `PORT` | `3000` |
| `WA_PROVIDER` | `baileys` |
| `WORKER_ID` | `prod-1`. **Fixed**, so a restarted container re-takes its own lease instantly instead of waiting about 30 s for it to expire. Never run two instances with the same value. |
| `ALLOW_SIGNUP` | `true`, or `false` once you onboard tenants yourself |
| `DEFAULT_COUNTRY_CODE` | `91` |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `SMTP_FROM` | optional, for backup email alerts (for example SES SMTP credentials). Leave unset to disable email. |

In production the app refuses to start if `MONGODB_URI`, `JWT_SECRET` or `WA_ENC_KEY` is missing, or if the key is not 32 bytes.

**Back up `WA_ENC_KEY`** to a password manager or a second secret store, separate from Atlas.

---

## 3. Backend on AWS (EC2 + Docker)

### 3.1 Network and instance

Pick a region (for example `ap-south-1`).

1. **IAM role** for the instance (`rateorder-ec2`). Attach an inline policy:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["ssm:GetParametersByPath", "ssm:GetParameters"],
         "Resource": "arn:aws:ssm:REGION:ACCOUNT_ID:parameter/rateorder/prod/*" },
       { "Effect": "Allow", "Action": "kms:Decrypt", "Resource": "*",
         "Condition": { "StringEquals": { "kms:ViaService": "ssm.REGION.amazonaws.com" } } }
     ]
   }
   ```
   Also attach the managed policy `AmazonSSMManagedInstanceCore`, so you can use Session Manager and skip SSH.
2. **Security group** `rateorder-api`:
   - Inbound **80** and **443** from anywhere (80 is used for the certificate challenge and redirect).
   - **No inbound 22** if you use Session Manager. Otherwise allow 22 from your IP only.
   - **Never open 3000.** It is bound to localhost.
3. **Launch EC2:** Amazon Linux 2023, **t4g.small** (ARM) or **t3.small** (x86). Build the image on the instance so the architecture always matches. Use a 20 GB gp3 volume and attach the IAM role and the security group.
4. **Allocate and associate an Elastic IP.** Add `<elastic-ip>/32` to Atlas **Network Access** (§1.4).
5. **DNS:** create an `A` record `api.example.com → Elastic IP` (Route 53 or your DNS provider).
6. Optional but recommended: a CloudWatch alarm on `StatusCheckFailed_System` with the **Recover** action. The server keeps no local state, so a recovered or replaced instance resumes everything from Atlas.

### 3.2 Install Docker and fetch the code

Connect (Session Manager, or `ssh ec2-user@<ip>`):

```bash
sudo dnf install -y docker git jq
sudo systemctl enable --now docker
sudo usermod -aG docker ec2-user && newgrp docker
sudo mkdir -p /opt/rateorder && sudo chown ec2-user /opt/rateorder
git clone <your-repo-url> /opt/rateorder/src      # or copy the backend/ folder with scp/rsync
```

### 3.3 Build the image

```bash
cd /opt/rateorder/src/backend
docker build -t rateorder-backend:$(git rev-parse --short HEAD) -t rateorder-backend:latest .
```

### 3.4 Pull secrets into an env file

Create `/opt/rateorder/refresh-env.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
REGION="${AWS_REGION:-ap-south-1}"
aws ssm get-parameters-by-path --region "$REGION" --path /rateorder/prod/ --with-decryption --output json \
  | jq -r '.Parameters[] | (.Name | split("/") | last) + "=" + .Value' > /opt/rateorder/.env.new
chmod 600 /opt/rateorder/.env.new && mv /opt/rateorder/.env.new /opt/rateorder/.env
```

```bash
chmod +x /opt/rateorder/refresh-env.sh && /opt/rateorder/refresh-env.sh
wc -l /opt/rateorder/.env      # expect one line per parameter; do NOT cat this file
```

### 3.5 Run the backend

Create `/opt/rateorder/run.sh`. It stops the old container first (rule 2) and gives it 30 s to flush credentials:

```bash
#!/usr/bin/env bash
set -euo pipefail
IMAGE="${1:-rateorder-backend:latest}"
docker stop -t 30 rateorder-backend 2>/dev/null || true     # SIGTERM: flush creds, close sockets WITHOUT logout
docker rm rateorder-backend 2>/dev/null || true
docker run -d --name rateorder-backend --restart unless-stopped \
  --env-file /opt/rateorder/.env \
  -p 127.0.0.1:3000:3000 \
  --health-cmd 'wget -qO- http://127.0.0.1:3000/healthz || exit 1' --health-interval 30s --health-retries 3 \
  --log-opt max-size=20m --log-opt max-file=5 \
  "$IMAGE"
```

```bash
chmod +x /opt/rateorder/run.sh && /opt/rateorder/run.sh
docker logs -f rateorder-backend     # expect: "MongoDB connected", "server listening"
curl -s localhost:3000/healthz       # {"ok":true,...}
```

If MongoDB cannot connect, the Atlas IP allow-list (§1.4) is the usual cause.

### 3.6 HTTPS with Caddy

Caddy gets and renews Let's Encrypt certificates automatically. Create `/opt/rateorder/Caddyfile`:

```
api.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1        # do not buffer: the live QR stream is Server-Sent Events
    }
}
```

```bash
docker run -d --name caddy --restart unless-stopped --network host \
  -v /opt/rateorder/Caddyfile:/etc/caddy/Caddyfile:ro -v caddy_data:/data -v caddy_config:/config caddy:2
curl -s https://api.example.com/healthz
```

The DNS record from §3.1 must already point at the instance. The app sets `trust proxy` to 1, which matches this single proxy hop. If you add another proxy in front, such as CloudFront, change it to match.

---

## 4. Frontend on Vercel

The frontend is static, with no framework and no runtime. A tiny build step writes `public/config.js` from an environment variable.

1. Push the repo to GitHub, GitLab or Bitbucket. Vercel → **Add New → Project** → import it.
2. **Configure the project:**

   | Setting | Value |
   |---|---|
   | Root Directory | `frontend` |
   | Framework Preset | **Other** |
   | Build Command | `node scripts/write-config.js` |
   | Output Directory | `public` |
   | Install Command | leave default (there are no dependencies) |

3. **Environment Variables** (Production): `API_BASE` = `https://api.example.com`. This must be the origin only: HTTPS, no path, no trailing slash. The build fails with a clear message if it is wrong.
4. **Deploy.** Then add the custom domain `app.example.com` under **Settings → Domains** and create the DNS record Vercel shows.
5. `frontend/vercel.json` already sets the security headers and `no-store` on `config.js`. No rewrites are needed, because routing uses `#/…` hashes.

**Optional CSP hardening.** Add this header in `vercel.json` once your domain is final. It restricts the browser to talking to your API only:

```json
{ "key": "Content-Security-Policy",
  "value": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.example.com; frame-ancestors 'none'" }
```

**Why the browser calls the API directly and not through Vercel rewrites:** the live QR stream is a long-lived SSE connection. Proxying it through Vercel is unreliable, and direct calls also keep API latency low.

---

## 5. Connect the two (CORS)

The backend only accepts browser calls from origins in `CORS_ORIGINS`.

```bash
# set CORS_ORIGINS=https://app.example.com in SSM, then:
/opt/rateorder/refresh-env.sh && /opt/rateorder/run.sh
```

- List the **exact** origin, including `https://` and with no trailing slash. Separate several origins with commas.
- Vercel **preview** URLs are different origins and will be blocked unless you add them. That is intentional. Test on the production domain, or add a specific preview origin temporarily.

---

## 6. Alternative: ECS Fargate instead of EC2

Use this if you prefer no server to patch. The rules from the top of this guide still apply:

- ECR repository, then push the backend image.
- Task: 0.5 vCPU / 1 GB or more. Port 3000. Inject env vars with the task definition's `secrets` (valueFrom the SSM parameter ARNs). Set `stopTimeout` to 30.
- Service: **desired count 1, minimum healthy 0%, maximum 100%**. The old task stops before the new one starts. **No autoscaling.**
- ALB: HTTPS listener with an ACM certificate, target group health check `GET /healthz`. The default idle timeout is fine, because the stream sends a ping every 20 s.
- **Static egress IP is required** for the Atlas allow-list. Fargate tasks in private subnets need a **NAT Gateway with an Elastic IP** (this adds cost). Alternatively use Atlas **VPC peering or PrivateLink** and skip IP allow-listing.
- Tasks are ephemeral, so rely on the stable `WORKER_ID=prod-1` for fast lease takeover.
- Behind an ALB, `trust proxy` 1 is correct.

---

## 7. Post-deploy checklist

1. `curl https://api.example.com/healthz` returns `{"ok":true,…}`.
2. Open `https://app.example.com/#/admin-login` and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. The **Health** page should show your worker.
3. Create the pilot tenant (Admin → Tenants), or sign up from the main page.
4. As the tenant owner: **Products** → add the catalogue. **Rates** → enter today's rates and save. **Settings** → fill in the shop details and owner numbers.
5. **WhatsApp** page: accept the risk notice → **Connect**. A QR should appear within about 5 seconds (AC-1). Scan it on the shop phone (Linked devices → Link a device). Status should turn **Connected** (AC-2).
6. From another phone, message the number "Hi" and place a test order. The owner phone should get the alert and the dashboard should chime.
7. **Restart test (AC-3):** run `/opt/rateorder/run.sh`. Status should return to Connected within about a minute with **no QR**. Optionally run `docker rm -f rateorder-backend && /opt/rateorder/run.sh` to simulate a replaced container (AC-4).
8. Set an external uptime check on `https://api.example.com/healthz` (Route 53 health check, UptimeRobot or similar), and enable the CloudWatch auto-recover alarm if you did not earlier.

---

## 8. Operations

**Release a backend update**

```bash
cd /opt/rateorder/src && git pull
cd backend && docker build -t rateorder-backend:$(git rev-parse --short HEAD) -t rateorder-backend:latest .
/opt/rateorder/run.sh rateorder-backend:$(git rev-parse --short HEAD)
```

To roll back, run `run.sh` with the previous image tag. Expect a short outage while sessions reconnect.

**Release a frontend update.** Push to the connected branch and Vercel redeploys. Use **Instant Rollback** in Vercel if needed.

**Change a secret or env var.** Update the SSM parameter, then run `refresh-env.sh` and `run.sh`. Changing `WA_ENC_KEY` logs out every tenant, so avoid it.

**Logs.** `docker logs --tail 200 -f rateorder-backend` (JSON). Auth data and QR strings are never logged. For central logging, install the CloudWatch agent or use the `awslogs` driver.

**Backups.** Atlas handles the database backups. Restoring an old backup of `wakeys` can desynchronise a live session, and a tenant may need to re-link. Test a restore periodically.

**WhatsApp stops working after a protocol change.** A burst of `logged_out` or `error` sessions on Admin → Health is the sign. Bump the pinned `@whiskeysockets/baileys` version in `backend/package.json`, test it in staging with a test number, then release as above.

**Capacity.** The design target is about 50 tenants per instance. Scale **up** (a bigger instance), not out. Scaling out needs a command channel between API and workers, which is not built (see `backend/README.md`).

**Rotating the admin password.** Change `ADMIN_PASSWORD` in SSM only if no admin exists yet. The admin is seeded once, on first boot, and later changes to the variable are ignored. Change the password in the app afterwards.

---

## 9. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Dashboard shows "Failed to fetch" or a CORS error in the browser console | `CORS_ORIGINS` doesn't exactly match the Vercel origin. Fix it, then run `refresh-env.sh` and `run.sh`. |
| Dashboard loads, but every call goes to the Vercel domain or fails | `API_BASE` wasn't set when the build ran. Set it in Vercel and redeploy. Check `https://app.example.com/config.js`. |
| QR never appears, or the page hangs on "Waiting for QR…" | The proxy is buffering SSE. Confirm `flush_interval -1` in Caddy (or `proxy_buffering off` on nginx). Check `docker logs` for lease or connect errors. |
| Backend exits at startup | Missing production secret, or `WA_ENC_KEY` isn't 32 bytes. `docker logs` names the variable. |
| `MongooseServerSelectionError` | Atlas Network Access doesn't include the Elastic IP, or the password isn't URL-encoded. |
| "Session is active on another worker" on Connect | A previous instance is still alive or died within the last 30 s. Wait for the lease to expire. With a fixed `WORKER_ID` this clears on restart. Make sure only one instance is running. |
| Tenant keeps getting "Logged out" | The device was removed on the phone, or the account was restricted. Re-scan. Review the ban-risk guidance in the SRS (§15). |
| Replies are slow, or messages queue | Per-tenant limits (1 msg/s plus the hourly and daily caps in Settings), or sending was auto-paused after repeated failures. Check the WhatsApp page and use **Resume sending**. |
| Everything disconnected after a deploy | Expected for a short time. If sessions stay down longer than about 60 s, check `docker logs` for restore errors, and confirm `WA_ENC_KEY` didn't change. |

---

## 10. Security checklist

- [ ] Atlas Network Access limited to the server's Elastic IP; the DB user has only `readWrite` on `rateorder`.
- [ ] Secrets only in SSM Parameter Store (SecureString). Nothing in git, no `.env` baked into images.
- [ ] `WA_ENC_KEY` backed up separately from the database.
- [ ] Security group exposes only 80 and 443. Port 3000 is bound to localhost. No SSH, or SSH limited to your IP.
- [ ] `ALLOW_SIGNUP=false` if you onboard tenants yourself.
- [ ] `CORS_ORIGINS` lists only your production frontend origin(s).
- [ ] OS patching schedule, with a periodic `dnf update` and reboot. The sessions survive a reboot.
- [ ] Each tenant has accepted the unofficial-connection risk notice in the app.
