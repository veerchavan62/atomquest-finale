const { io } = require('socket.io-client');
const { RTCPeerConnection, MediaStreamTrack, RTCRtpCodecParameters } = require('werift');

const SERVER = 'http://localhost:3000';

const videoCodec = [new RTCRtpCodecParameters({ mimeType: 'video/VP8', clockRate: 90000, payloadType: 96 })];
const audioCodec = [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2, payloadType: 111 })];

async function createClient(role, sessionId, token, name) {
  const pc = new RTCPeerConnection({ codecs: { audio: audioCodec, video: videoCodec } });

  pc.addTransceiver('video', { direction: 'sendrecv' });
  pc.addTransceiver('audio', { direction: 'sendrecv' });

  let receivedTrackCount = 0;
  pc.onTrack.subscribe((track) => {
    receivedTrackCount++;
    console.log(`[${role}] received remote track: ${track.kind} (total ${receivedTrackCount})`);
  });

  pc.connectionStateChange.subscribe((state) => {
    console.log(`[${role}] connection state: ${state}`);
  });

  const socket = io(SERVER, { transports: ['websocket'] });

  socket.on('connect', () => {
    console.log(`[${role}] socket connected`);
    socket.emit('join-session', { sessionId, token, role, name });
  });

  socket.on('join-error', (err) => console.log(`[${role}] JOIN ERROR:`, err));

  socket.on('joined', async ({ sdp, chatHistory, participants }) => {
    console.log(`[${role}] joined. participants=${participants.length}, chatHistory=${chatHistory.length}`);
    await pc.setRemoteDescription(sdp);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('answer', { sdp: { type: answer.type, sdp: answer.sdp } });
  });

  socket.on('renegotiate-offer', async ({ sdp }) => {
    console.log(`[${role}] got renegotiate-offer`);
    await pc.setRemoteDescription(sdp);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('renegotiate-answer', { sdp: { type: answer.type, sdp: answer.sdp } });
  });

  socket.on('peer-joined', (data) => console.log(`[${role}] peer-joined:`, data.role, data.name));
  socket.on('chat-message', (msg) => console.log(`[${role}] chat-message:`, msg.role, msg.text || msg.type));
  socket.on('recording-status', (s) => console.log(`[${role}] recording-status:`, s));
  socket.on('peer-left', (d) => console.log(`[${role}] peer-left:`, d.role));
  socket.on('session-ended', (d) => console.log(`[${role}] session-ended by`, d.by));

  pc.onIceCandidate.subscribe((c) => {
    if (c) socket.emit('ice-candidate', { candidate: c });
  });

  return { pc, socket, getReceivedTrackCount: () => receivedTrackCount };
}

async function main() {
  // Create session
  const createRes = await fetch(`${SERVER}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentName: 'Test Agent' }),
  });
  const { sessionId, inviteToken } = await createRes.json();
  console.log('Created session:', sessionId);

  const agent = await createClient('agent', sessionId, inviteToken, 'Test Agent');
  await new Promise((r) => setTimeout(r, 1500));
  const customer = await createClient('customer', sessionId, inviteToken, 'Test Customer');

  // Wait for connections + relay
  await new Promise((r) => setTimeout(r, 6000));

  // Test chat
  agent.socket.emit('chat-message', { text: 'Hello from agent' });
  await new Promise((r) => setTimeout(r, 500));
  customer.socket.emit('chat-message', { text: 'Hello from customer' });
  await new Promise((r) => setTimeout(r, 1000));

  // Test recording
  agent.socket.emit('recording-start');
  await new Promise((r) => setTimeout(r, 1000));
  agent.socket.emit('recording-stop');
  await new Promise((r) => setTimeout(r, 2000));

  console.log('\n--- RESULTS ---');
  console.log('Agent received tracks:', agent.getReceivedTrackCount());
  console.log('Customer received tracks:', customer.getReceivedTrackCount());
  console.log('Agent PC state:', agent.pc.connectionState);
  console.log('Customer PC state:', customer.pc.connectionState);

  // Check session via API
  const detail = await (await fetch(`${SERVER}/api/sessions/${sessionId}`)).json();
  console.log('Session events:', detail.events.map((e) => e.type));
  console.log('Chat messages:', detail.messages.map((m) => m.text || m.type));

  // End session
  agent.socket.emit('end-session');
  await new Promise((r) => setTimeout(r, 1000));

  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
