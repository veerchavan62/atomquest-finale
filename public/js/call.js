// ===================== Setup =====================
const params = new URLSearchParams(location.search);
const sessionId = params.get('session');
const token = params.get('token');
const role = params.get('role'); // 'agent' | 'customer'
let name = params.get('name') || (role === 'agent' ? 'Agent' : '');

const el = (id) => document.getElementById(id);

const loadingScreen = el('loadingScreen');
const errorScreen = el('errorScreen');
const endedScreen = el('endedScreen');
const callShell = el('callShell');

function showError(title, message) {
  loadingScreen.style.display = 'none';
  callShell.style.display = 'none';
  errorScreen.style.display = 'flex';
  el('errorTitle').textContent = title;
  el('errorMessage').textContent = message;
}

function showEnded(message) {
  callShell.style.display = 'none';
  endedScreen.style.display = 'flex';
  if (message) el('endedMessage').textContent = message;
}

if (!sessionId || !token || !role) {
  showError('Invalid link', 'This invite link is missing required information. Please ask your support agent for a new link.');
  throw new Error('missing params');
}

if (role === 'customer' && !name) {
  name = prompt("What's your name? (shown to the agent)") || 'Customer';
}

el('sessionLabel').textContent = sessionId.slice(0, 8);
el('localLabel').textContent = role === 'agent' ? `${name} (You · Agent)` : `${name} (You)`;

if (role === 'agent') {
  el('recBtn').style.display = 'flex';
}

// ===================== Socket & WebRTC =====================
const socket = io();
let pc;
let localStream;
let micOn = true;
let camOn = true;
let recording = false;

const connBadge = el('connBadge');
function setConnBadge(state, cls) {
  connBadge.className = `badge ${cls || ''}`;
  connBadge.innerHTML = `<span class="dot"></span> ${state}`;
}

async function init() {
  try {
    const res = await fetch(`/api/sessions/${sessionId}/validate?token=${token}`);
    const data = await res.json();
    if (!data.valid) {
      return showError('Cannot join this session', data.error || 'This invite link is no longer valid.');
    }
  } catch (e) {
    return showError('Connection problem', 'Could not reach the server. Please check your connection and try again.');
  }

  try {
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    el('localVideo').srcObject = localStream;
  } catch (e) {
    el('localPlaceholder').textContent = 'Camera/mic unavailable — joining audio/video off';
    localStream = new MediaStream();
  }

  pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  });

  for (const track of localStream.getTracks()) {
    pc.addTrack(track, localStream);
  }

  const remoteVideo = el('remoteVideo');
  const remoteStream = new MediaStream();
  remoteVideo.srcObject = remoteStream;

  pc.ontrack = (event) => {
    remoteStream.addTrack(event.track);
    el('remotePlaceholder').style.display = 'none';
    el('remoteLabel').style.display = 'block';
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('ice-candidate', { candidate: event.candidate });
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') setConnBadge('connected', 'ok');
    else if (pc.connectionState === 'connecting') setConnBadge('connecting');
    else if (['disconnected', 'failed'].includes(pc.connectionState)) setConnBadge('reconnecting…', 'warn');
  };

  socket.emit('join-session', { sessionId, token, role, name });
}

socket.on('join-error', ({ error }) => {
  showError('Cannot join this session', error);
});

socket.on('joined', async ({ sdp, recordingStatus, chatHistory, participants }) => {
  await pc.setRemoteDescription(sdp);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  socket.emit('answer', { sdp: answer });

  loadingScreen.style.display = 'none';
  callShell.style.display = 'grid';
  setConnBadge('connecting');

  el('remoteLabel').textContent = role === 'agent' ? 'Customer' : 'Agent';

  for (const msg of chatHistory) renderChatMessage(msg);

  updateParticipantsBadge(participants.length);

  if (recordingStatus && recordingStatus.status === 'recording') {
    setRecordingUI(true);
  }
});

socket.on('renegotiate-offer', async ({ sdp }) => {
  await pc.setRemoteDescription(sdp);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  socket.emit('renegotiate-answer', { sdp: answer });
});

socket.on('peer-joined', ({ role: peerRole, name: peerName }) => {
  el('remoteLabel').textContent = peerName || (peerRole === 'agent' ? 'Agent' : 'Customer');
  renderSystemMessage(`${peerName || peerRole} joined the call`);
  updateParticipantsBadge(2);
});

socket.on('peer-left', ({ role: peerRole }) => {
  el('remotePlaceholder').textContent = `${peerRole === 'agent' ? 'Agent' : 'Customer'} has left the call`;
  el('remotePlaceholder').style.display = 'block';
  el('remoteLabel').style.display = 'none';
  renderSystemMessage(`${peerRole === 'agent' ? 'Agent' : 'Customer'} left the call`);
  updateParticipantsBadge(1);
});

socket.on('peer-media-state', ({ role: peerRole, audio, video }) => {
  const tile = el('remoteTile');
  let indicator = tile.querySelector('.media-indicator');
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.className = 'media-indicator label';
    indicator.style.top = '10px';
    indicator.style.right = '12px';
    indicator.style.left = 'auto';
    tile.appendChild(indicator);
  }
  const parts = [];
  if (!audio) parts.push('<span class="mic-off-icon">🔇</span>');
  if (!video) parts.push('<span class="cam-off-icon">📷✕</span>');
  indicator.innerHTML = parts.join(' ');
  indicator.style.display = parts.length ? 'flex' : 'none';
});

socket.on('session-ended', ({ by }) => {
  const who = by === 'agent' ? 'The agent' : by === 'customer' ? 'The customer' : 'An administrator';
  showEnded(`${who} ended this session.`);
  socket.disconnect();
});

socket.on('recording-status', (status) => {
  setRecordingUI(status.status === 'recording');
  if (status.status === 'processing') {
    el('recBadge').style.display = 'flex';
    el('recBadge').className = 'badge warn';
    el('recBadge').innerHTML = '<span class="dot"></span> processing recording…';
  } else if (status.status === 'ready') {
    el('recBadge').className = 'badge ok';
    el('recBadge').innerHTML = '<span class="dot"></span> recording ready';
    setTimeout(() => (el('recBadge').style.display = 'none'), 4000);
  }
});

function updateParticipantsBadge(count) {
  el('participantsBadge').textContent = `${count} connected`;
}

function setRecordingUI(active) {
  recording = active;
  const recBtn = el('recBtn');
  const recBadge = el('recBadge');
  recBtn.classList.toggle('rec-active', active);
  if (active) {
    recBadge.style.display = 'flex';
    recBadge.className = 'badge live';
    recBadge.innerHTML = '<span class="dot"></span> recording';
  } else if (recBadge.textContent.includes('recording') && recBadge.classList.contains('live')) {
    recBadge.style.display = 'none';
  }
}

// ===================== Controls =====================
el('micBtn').addEventListener('click', () => {
  micOn = !micOn;
  localStream.getAudioTracks().forEach((t) => (t.enabled = micOn));
  el('micBtn').classList.toggle('active', !micOn);
  el('micBtn').textContent = micOn ? '🎤' : '🔇';
  socket.emit('media-state', { audio: micOn, video: camOn });
});

el('camBtn').addEventListener('click', () => {
  camOn = !camOn;
  localStream.getVideoTracks().forEach((t) => (t.enabled = camOn));
  el('camBtn').classList.toggle('active', !camOn);
  el('camBtn').textContent = camOn ? '📷' : '🚫';
  el('localPlaceholder').style.display = camOn ? 'none' : 'block';
  el('localVideo').style.display = camOn ? 'block' : 'none';
  socket.emit('media-state', { audio: micOn, video: camOn });
});

el('recBtn').addEventListener('click', () => {
  if (role !== 'agent') return;
  socket.emit(recording ? 'recording-stop' : 'recording-start');
});

el('endBtn').addEventListener('click', () => {
  if (confirm('End this call for both participants?')) {
    socket.emit('end-session');
  }
});

// ===================== Chat =====================
const chatMessages = el('chatMessages');

function renderChatMessage(msg) {
  const div = document.createElement('div');
  if (msg.type === 'system') {
    div.className = 'chat-msg system';
    div.textContent = msg.text;
    chatMessages.appendChild(div);
  } else {
    const isSelf = msg.role === role && msg.name === name;
    div.className = `chat-msg ${isSelf ? 'self' : ''}`;
    const time = new Date(msg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let content;
    if (msg.type === 'file') {
      content = `<div class="file-msg"><span class="icon">📎</span><a href="${msg.file.url}" target="_blank">${escapeHtml(msg.file.originalName)}</a></div>`;
    } else {
      content = escapeHtml(msg.text);
    }
    div.innerHTML = `<div class="meta">${escapeHtml(msg.name)} · ${time}</div><div class="bubble">${content}</div>`;
    chatMessages.appendChild(div);
  }
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function renderSystemMessage(text) {
  renderChatMessage({ type: 'system', text });
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s ?? '';
  return div.innerHTML;
}

socket.on('chat-message', renderChatMessage);

function sendChat() {
  const input = el('chatInput');
  const text = input.value.trim();
  if (!text) return;
  socket.emit('chat-message', { text });
  input.value = '';
}

el('sendBtn').addEventListener('click', sendChat);
el('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat();
});

// ===================== File sharing =====================
el('attachBtn').addEventListener('click', () => el('fileInput').click());

el('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 25 * 1024 * 1024) {
    alert('File too large (max 25MB)');
    return;
  }
  const form = new FormData();
  form.append('file', file);
  try {
    const res = await fetch(`/api/sessions/${sessionId}/files`, { method: 'POST', body: form });
    const fileMeta = await res.json();
    socket.emit('chat-file', { fileMeta });
  } catch (err) {
    alert('Upload failed: ' + err.message);
  }
  e.target.value = '';
});

init();
