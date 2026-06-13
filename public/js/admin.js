const el = (id) => document.getElementById(id);
const socket = io();
socket.emit('admin-subscribe');

let sessions = [];

async function loadSessions() {
  const res = await fetch('/api/sessions');
  sessions = await res.json();
  render();
}

async function loadMetrics() {
  const res = await fetch('/metrics');
  const text = await res.text();
  const get = (name) => {
    const m = text.match(new RegExp(`^${name} (\\d+)`, 'm'));
    return m ? m[1] : '0';
  };
  el('metricGrid').innerHTML = `
    <div class="metric-card"><div class="value">${get('vsp_active_sessions')}</div><div class="label">Active sessions</div></div>
    <div class="metric-card"><div class="value">${get('vsp_connected_participants')}</div><div class="label">Connected participants</div></div>
    <div class="metric-card"><div class="value">${get('vsp_total_sessions')}</div><div class="label">Total sessions</div></div>
    <div class="metric-card"><div class="value">${get('vsp_active_recordings')}</div><div class="label">Active recordings</div></div>
    <div class="metric-card"><div class="value">${get('vsp_errors_total')}</div><div class="label">Signaling errors</div></div>
  `;
}

function fmtDuration(start, end) {
  if (!start) return '—';
  const ms = (end || Date.now()) - start;
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  return `${mins}m ${secs}s`;
}

function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

function statusBadge(status) {
  const cls = status === 'active' ? 'live' : status === 'ended' ? '' : 'warn';
  return `<span class="badge ${cls}"><span class="dot"></span> ${status}</span>`;
}

function recordingBadge(rec) {
  if (!rec || rec.status === 'idle') return '<span class="badge">none</span>';
  if (rec.status === 'recording') return '<span class="badge live"><span class="dot"></span> recording</span>';
  if (rec.status === 'processing') return '<span class="badge warn"><span class="dot"></span> processing</span>';
  if (rec.status === 'ready') return `<span class="badge ok"><a href="/recordings/${rec.file}" style="color:inherit;">ready — download</a></span>`;
  if (rec.status === 'failed') return '<span class="badge live">failed</span>';
  return '';
}

function render() {
  const liveBody = el('liveBody');
  const historyBody = el('historyBody');
  liveBody.innerHTML = '';
  historyBody.innerHTML = '';

  const live = sessions.filter((s) => s.status === 'active');
  el('liveEmpty').style.display = live.length ? 'none' : 'block';

  for (const s of live) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="mono">${s.id.slice(0, 8)}</td>
      <td>${esc(s.agentName)}</td>
      <td>${statusBadge(s.status)}</td>
      <td>${s.liveParticipantCount} / 2</td>
      <td>${recordingBadge(s.recordingStatus)}</td>
      <td class="mono">${fmtTime(s.createdAt)}</td>
      <td><button data-id="${s.id}" class="end-session danger">End</button> <button data-id="${s.id}" class="view-detail">Details</button></td>
    `;
    liveBody.appendChild(tr);
  }

  const sorted = [...sessions].sort((a, b) => b.createdAt - a.createdAt);
  for (const s of sorted) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="mono">${s.id.slice(0, 8)}</td>
      <td>${esc(s.agentName)}</td>
      <td>${statusBadge(s.status)}</td>
      <td class="mono">${fmtTime(s.createdAt)}</td>
      <td class="mono">${fmtTime(s.endedAt)}</td>
      <td class="mono">${fmtDuration(s.createdAt, s.endedAt)}</td>
      <td><button data-id="${s.id}" class="view-detail">Details</button></td>
    `;
    historyBody.appendChild(tr);
  }

  document.querySelectorAll('.end-session').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('End this session for all participants?')) return;
      await fetch(`/api/sessions/${btn.dataset.id}/end`, { method: 'POST' });
      loadSessions();
    });
  });

  document.querySelectorAll('.view-detail').forEach((btn) => {
    btn.addEventListener('click', () => showDetail(btn.dataset.id));
  });
}

async function showDetail(id) {
  const res = await fetch(`/api/sessions/${id}`);
  const data = await res.json();
  const { session, events, messages, files } = data;

  let html = `<p><strong>Session ID:</strong> <span class="mono">${session.id}</span></p>`;
  html += `<p><strong>Agent:</strong> ${esc(session.agentName)} · <strong>Status:</strong> ${statusBadge(session.status)}</p>`;
  html += `<p><strong>Created:</strong> ${fmtTime(session.createdAt)} · <strong>Ended:</strong> ${fmtTime(session.endedAt)}</p>`;

  html += `<h2 style="margin-top:20px;">Participant log</h2>`;
  const participants = Object.values(session.participants || {});
  if (participants.length === 0) {
    html += `<p class="lede">No participants recorded.</p>`;
  } else {
    html += `<table><thead><tr><th>Role</th><th>Name</th><th>Joined</th><th>Left</th><th>Duration</th></tr></thead><tbody>`;
    for (const p of participants) {
      html += `<tr><td>${p.role}</td><td>${esc(p.name)}</td><td class="mono">${fmtTime(p.joinedAt)}</td><td class="mono">${fmtTime(p.leftAt)}</td><td class="mono">${fmtDuration(p.joinedAt, p.leftAt)}</td></tr>`;
    }
    html += `</tbody></table>`;
  }

  html += `<h2 style="margin-top:20px;">Event log</h2>`;
  if (events.length === 0) {
    html += `<p class="lede">No events recorded.</p>`;
  } else {
    html += `<table><thead><tr><th>Time</th><th>Event</th><th>Detail</th></tr></thead><tbody>`;
    for (const e of events) {
      const detail = [e.role, e.name, e.by, e.detail].filter(Boolean).join(' · ');
      html += `<tr><td class="mono">${fmtTime(e.ts)}</td><td>${e.type}</td><td>${esc(detail)}</td></tr>`;
    }
    html += `</tbody></table>`;
  }

  html += `<h2 style="margin-top:20px;">Chat history (${messages.length} messages)</h2>`;
  if (messages.length === 0) {
    html += `<p class="lede">No chat messages.</p>`;
  } else {
    html += `<div style="max-height:240px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:10px;">`;
    for (const m of messages) {
      const content = m.type === 'file'
        ? `📎 <a href="${m.file.url}" target="_blank">${esc(m.file.originalName)}</a>`
        : esc(m.text);
      html += `<div style="margin-bottom:8px;"><span class="mono" style="color:var(--text-dim);">${fmtTime(m.ts)}</span> <strong>${esc(m.name)}</strong> (${m.role}): ${content}</div>`;
    }
    html += `</div>`;
  }

  if (files.length > 0) {
    html += `<h2 style="margin-top:20px;">Shared files</h2><ul>`;
    for (const f of files) {
      html += `<li><a href="${f.url}" target="_blank">${esc(f.originalName)}</a> (${(f.size / 1024).toFixed(1)} KB)</li>`;
    }
    html += `</ul>`;
  }

  el('detailContent').innerHTML = html;
  el('detailCard').style.display = 'block';
  el('detailCard').scrollIntoView({ behavior: 'smooth' });
}

el('closeDetail').addEventListener('click', () => {
  el('detailCard').style.display = 'none';
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    el('liveTab').style.display = tab.dataset.tab === 'live' ? 'block' : 'none';
    el('historyTab').style.display = tab.dataset.tab === 'history' ? 'block' : 'none';
  });
});

function esc(s) {
  const div = document.createElement('div');
  div.textContent = s ?? '';
  return div.innerHTML;
}

socket.on('session-update', () => loadSessions());

loadSessions();
loadMetrics();
setInterval(loadSessions, 5000);
setInterval(loadMetrics, 5000);
