import { $, $$, esc, api, on, toast, confirmBox, dt, badge, WA_STATUS, store, API_BASE } from '../core.js';

const isOwner = () => store.user.role === 'owner';

// ================= WHATSAPP =================
export async function whatsapp(el) {
  let es = null, countdown = null, qrAt = 0;
  const cleanup = () => { es?.close(); clearInterval(countdown); };

  const draw = async () => {
    const st = await api('/whatsapp/status');
    const ev = await api('/whatsapp/events?limit=15');
    const owner = isOwner();
    const gated = !st.riskAcceptedAt;
    const active = ['waiting_qr', 'connecting'].includes(st.status);
    el.innerHTML = `
      <h1>WhatsApp connection</h1>
      ${gated && owner ? `<div class="card mb"><h2>⚠️ Before you link</h2>
        <div class="notice">This platform connects through <b>WhatsApp Web (an unofficial method)</b>. WhatsApp may restrict or ban a number, especially for bulk or unsolicited messaging. Use a <b>dedicated number</b>, only reply to customers who message first, and avoid sending promotions. A ban affects your business number.</div>
        <label class="check"><input type="checkbox" id="risk"> I understand and accept this risk.</label><button class="btn primary mt" id="accept" disabled>Accept &amp; continue</button></div>` : ''}
      <div class="card mb">
        <div class="row"><div class="grow"><span class="dot ${esc(st.status)}"></span><b id="st-label">${esc(WA_STATUS[st.status] || st.status)}</b>
          ${st.phone ? ` · +${esc(st.phone)}${st.name ? ' (' + esc(st.name) + ')' : ''}` : ''}</div>
          ${st.botPaused ? badge('pending', 'bot paused') : ''}${st.outboundPaused ? badge('error', 'sending paused') : ''}</div>
        <p class="muted small">${st.lastConnectedAt ? `Last connected ${dt(st.lastConnectedAt)}. ` : ''}${st.lastDisconnectNote ? `Last event: ${esc(st.lastDisconnectNote)}${st.lastDisconnectCode ? ' (' + st.lastDisconnectCode + ')' : ''}` : ''}</p>
        ${st.status === 'logged_out' ? '<div class="notice bad">The device was removed from the phone. Stored session data was deleted - scan the QR again.</div>' : ''}
        ${st.status === 'conflict' ? '<div class="notice bad">Another session replaced this connection. Press Connect to take it back.</div>' : ''}
        ${st.provider === 'mock' ? '<div class="notice info">Mock provider is active (development): the QR is auto-"scanned" after ~8 seconds and no real WhatsApp is used.</div>' : ''}
        ${owner ? `<div class="row mt">
          ${st.status !== 'connected' ? `<button class="btn primary" id="connect" ${gated || active ? 'disabled' : ''}>Connect WhatsApp (QR)</button>` : ''}
          ${st.status !== 'connected' ? `<button class="btn" id="pair-open" ${gated || active ? 'disabled' : ''}>Link with phone number</button>` : ''}
          ${st.status === 'connected' ? `<button class="btn" id="test">Send test message</button><button class="btn" id="${st.botPaused ? 'resume' : 'pause'}">${st.botPaused ? 'Resume bot' : 'Pause bot'}</button>` : ''}
          ${['connected', 'reconnecting', 'connecting', 'waiting_qr'].includes(st.status) ? '<button class="btn" id="disc">Disconnect</button>' : ''}
          ${st.outboundPaused ? '<button class="btn" id="outres">Resume sending</button>' : ''}
          ${st.phone || st.status === 'connected' ? '<button class="btn danger" id="logout">Log out &amp; unlink</button>' : ''}
        </div>` : '<p class="muted small mt">Only the owner can link or unlink WhatsApp.</p>'}
      </div>
      <div class="card mb" id="qrcard" style="display:${active ? 'block' : 'none'}"><div class="qrbox" id="qrbox"><span class="muted">Waiting for QR…</span></div></div>
      <div class="card"><h2>Connection history</h2>${ev.items.length ? `<div class="tw"><table><tbody>${ev.items.map((e) => `<tr><td>${badge(['connected'].includes(e.event) ? 'ok' : ['logged_out', 'error', 'conflict'].includes(e.event) ? 'error' : 'info', e.event.replace(/_/g, ' '))}</td><td class="muted small">${esc(e.detail || '')}${e.code ? ' (' + e.code + ')' : ''}</td><td class="muted small nowrap">${dt(e.createdAt)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No events yet.</p>'}</div>`;
    wire(st);
    if (active) openStream();
  };

  function wire(st) {
    const act = (id, fn) => $('#' + id, el)?.addEventListener('click', async (e) => { e.target.disabled = true; try { await fn(); } catch (err) { toast(err.message, 'bad'); } finally { if (document.body.contains(e.target)) e.target.disabled = false; } });
    $('#risk', el)?.addEventListener('change', (e) => { $('#accept', el).disabled = !e.target.checked; });
    act('accept', async () => { await api('/whatsapp/risk-accept', { method: 'POST' }); cleanup(); draw(); });
    act('connect', async () => { await api('/whatsapp/connect', { method: 'POST', body: { fresh: true } }); cleanup(); await draw(); });
    $('#pair-open', el)?.addEventListener('click', () => {
      const num = prompt('Enter the WhatsApp number to link (with country code, e.g. 919876543210). You will get an 8-character code to type in WhatsApp > Linked devices > Link with phone number.');
      if (!num) return;
      api('/whatsapp/connect', { method: 'POST', body: { pairingPhone: num.replace(/\s/g, ''), fresh: true } }).then(() => { cleanup(); draw(); }).catch((err) => toast(err.message, 'bad'));
    });
    act('test', async () => { const r = await api('/whatsapp/test', { method: 'POST' }); toast(`Test message sent to +${r.to}`, 'ok'); });
    act('pause', async () => { await api('/whatsapp/pause', { method: 'POST' }); cleanup(); draw(); });
    act('resume', async () => { await api('/whatsapp/resume', { method: 'POST' }); cleanup(); draw(); });
    act('outres', async () => { await api('/whatsapp/outbound/resume', { method: 'POST' }); cleanup(); draw(); });
    act('disc', async () => { if (await confirmBox('Disconnect WhatsApp? The session is kept; the bot stops until you connect again.', 'Disconnect')) { await api('/whatsapp/disconnect', { method: 'POST' }); cleanup(); draw(); } });
    act('logout', async () => { if (await confirmBox('Log out and unlink? This deletes the stored session. You will need to scan a new QR.', 'Log out & unlink', true)) { await api('/whatsapp/logout', { method: 'POST', body: { confirm: true } }); cleanup(); draw(); } });
  }

  async function openStream() {
    es?.close();
    const { token } = await api('/whatsapp/stream-token', { method: 'POST' });
    es = new EventSource(`${API_BASE}/api/whatsapp/stream?token=${encodeURIComponent(token)}`);
    es.onmessage = (m) => {
      const d = JSON.parse(m.data);
      const box = $('#qrbox', el); if (!box) return;
      if (d.type === 'qr') {
        qrAt = Date.now();
        box.innerHTML = `<img alt="WhatsApp QR code" src="${d.dataUrl}"><div class="bar"><i id="bar" style="width:100%"></i></div><div class="muted small">Open WhatsApp on the shop phone → <b>Linked devices</b> → <b>Link a device</b> and scan. Refreshes automatically.</div>`;
        clearInterval(countdown);
        countdown = setInterval(() => { const left = Math.max(0, 20 - (Date.now() - qrAt) / 1000); const b = $('#bar', el); if (b) b.style.width = `${(left / 20) * 100}%`; }, 1000);
      } else if (d.type === 'pairing') {
        box.innerHTML = d.code ? `<div class="muted">Enter this code in WhatsApp → Linked devices → Link with phone number</div><div class="code">${esc(d.code.match(/.{1,4}/g).join('-'))}</div>` : `<div class="notice bad">Could not get a pairing code: ${esc(d.error || 'unknown')}</div>`;
      } else if (d.type === 'status') {
        if (d.status === 'connected') { toast('WhatsApp connected ✔', 'ok'); cleanup(); draw(); }
        else if (['not_linked', 'logged_out', 'error', 'conflict', 'disconnected'].includes(d.status)) {
          if (d.note === 'qr_expired') toast('QR expired. Press Connect again.', 'bad');
          cleanup(); draw();
        }
      }
    };
  }

  await draw();
  return cleanup;
}

// ================= HANDOFF INBOX =================
export async function handoff(el) {
  let all = false, sel = null, timer = null;
  const list = async () => {
    const { items } = await api(`/chats${all ? '' : '?handoff=1'}`);
    $('#chats', el).innerHTML = items.length ? items.map((c) => `<div class="it ${sel === c._id ? 'sel' : ''}" data-chat="${c._id}"><div><b>${esc(c.name || '+' + c.phone)}</b>${c.handoff ? ' ' + badge('pending', 'needs you') : ''}<div class="muted small" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.lastMessage || '')}</div></div><div class="right small muted">${dt(c.lastActivity)}${c.unread ? `<div><span class="pill">${c.unread}</span></div>` : ''}</div></div>`).join('') : '<p class="muted" style="padding:10px">Nothing waiting. 🎉</p>';
  };
  const open = async (id) => {
    sel = id;
    const r = await api(`/chats/${id}/messages`);
    const c = r.chat;
    $('#panel', el).innerHTML = `<div class="row mb"><div class="grow"><b>${esc(c.name || '')}</b> +${esc(c.phone)} ${c.handoff ? badge('pending', 'bot silent') : badge('ok', 'bot active')}</div>${c.handoff ? '<button class="btn sm" id="resume">Resume bot</button>' : ''}</div>
      <div class="chat" id="log">${r.items.map((m) => `<div class="msg ${m.direction}">${esc(m.body)}<div class="t">${dt(m.createdAt)}${m.direction === 'out' ? ' · ' + esc(m.kind) : ''}${m.status === 'failed' ? ' · failed' : ''}</div></div>`).join('') || '<span class="muted">No messages</span>'}</div>
      <div class="row mt"><input id="reply" class="grow" placeholder="Type a reply…" maxlength="2000"><button class="btn primary" id="send">Send</button></div>`;
    const log = $('#log', el); log.scrollTop = log.scrollHeight;
    const send = async () => { const t = $('#reply', el).value.trim(); if (!t) return; try { await api(`/chats/${id}/reply`, { method: 'POST', body: { text: t } }); await open(id); list(); } catch (e) { toast(e.message, 'bad'); } };
    $('#send', el).addEventListener('click', send);
    $('#reply', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    $('#resume', el)?.addEventListener('click', async () => { await api(`/chats/${id}/resume`, { method: 'POST' }); toast('Bot resumed for this chat', 'ok'); await open(id); list(); });
    list();
  };
  el.innerHTML = `<div class="row mb"><h1 class="grow" style="margin:0">Handoff inbox</h1><label class="check" style="margin:0"><input type="checkbox" id="all"> Show all chats</label></div>
    <div class="split"><div class="card list" id="chats" style="padding:0"></div><div class="card" id="panel"><p class="muted">Select a chat.</p></div></div>`;
  $('#all', el).addEventListener('change', (e) => { all = e.target.checked; list(); });
  on(el, 'click', '[data-chat]', (e, t) => open(t.dataset.chat));
  await list();
  timer = setInterval(() => { list(); }, 10000);
  return () => clearInterval(timer);
}

// ================= DEV SIMULATOR (mock provider only) =================
export async function simulator(el) {
  el.innerHTML = `<h1>Chat simulator <span class="badge b-info">dev</span></h1><div class="notice info">Pretend to be a customer. Requires the WhatsApp page to be "connected" (mock). Messages go through the real bot, database and order flow.</div>
    <div class="card"><div class="row"><input id="ph" class="grow" value="919876500001" placeholder="Customer number"><input id="nm" class="grow" value="Test Customer" placeholder="Name"></div>
    <div class="chat mt" id="log"></div><div class="row mt"><input id="tx" class="grow" placeholder="Type like a customer, e.g. Hi" autofocus><button class="btn primary" id="go">Send</button></div></div>`;
  const log = $('#log', el);
  const refresh = async () => {
    const ph = $('#ph', el).value.replace(/\D/g, '');
    const r = await api('/messages?q=' + ph);
    log.innerHTML = [...r.items].reverse().map((m) => `<div class="msg ${m.direction}">${esc(m.body)}<div class="t">${dt(m.createdAt)}</div></div>`).join('');
    log.scrollTop = log.scrollHeight;
  };
  const send = async () => {
    const t = $('#tx', el).value; if (!t) return; $('#tx', el).value = '';
    try { await api('/dev/simulate', { method: 'POST', body: { phone: $('#ph', el).value.replace(/\D/g, ''), text: t, name: $('#nm', el).value } }); setTimeout(refresh, 600); } catch (e) { toast(e.message, 'bad'); }
  };
  $('#go', el).addEventListener('click', send);
  $('#tx', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  await refresh();
  const t = setInterval(refresh, 2500);
  return () => clearInterval(t);
}
