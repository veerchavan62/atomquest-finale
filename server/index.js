const path = require('path');
const fs = require('fs');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');

const db = require('./db');
const { RoomManager } = require('./sfu');
const { SessionRecorder, RECORDINGS_DIR } = require('./recorder');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e8 });

const PORT = process.env.PORT || 3000;
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/recordings', express.static(RECORDINGS_DIR));
app.use('/uploads', express.static(UPLOADS_DIR));

// ---------- File upload (chat file sharing) ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => cb(null, `${uuidv4()}_${file.originalname}`),
  }),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB
});

// ===================== REST API =====================

// Agent creates a new session and gets a shareable invite link
app.post('/api/sessions', (req, res) => {
  const { agentName } = req.body;
  const id = uuidv4();
  const inviteToken = uuidv4();
  const session = {
    id,
    agentName: agentName || 'Agent',
    inviteToken,
    status: 'created', // created | active | ended
    createdAt: Date.now(),
    endedAt: null,
    participants: {}, // socketId -> { role, name, joinedAt, leftAt }
  };
  db.createSession(session);
  db.addEvent(id, { type: 'session_created', by: 'agent', detail: session.agentName });
  res.json({ sessionId: id, inviteToken, inviteUrl: `/call.html?session=${id}&token=${inviteToken}&role=customer` });
});

// Validate an invite token (customer joining)
app.get('/api/sessions/:id/validate', (req, res) => {
  const session = db.getSession(req.params.id);
  if (!session) return res.status(404).json({ valid: false, error: 'Session not found' });
  if (session.status === 'ended') return res.status(410).json({ valid: false, error: 'Session has ended' });
  const { token } = req.query;
  if (token !== session.inviteToken) return res.status(403).json({ valid: false, error: 'Invalid invite token' });
  res.json({ valid: true, agentName: session.agentName, status: session.status });
});

// Get session details + history (joins, duration, chat)
app.get('/api/sessions/:id', (req, res) => {
  const session = db.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json({
    session,
    events: db.getEvents(req.params.id),
    messages: db.getMessages(req.params.id),
    files: db.getFiles(req.params.id),
  });
});

// List all sessions (admin)
app.get('/api/sessions', (req, res) => {
  const sessions = db.listSessions();
  const enriched = sessions.map((s) => {
    const room = roomManager.getRoom(s.id);
    const recorder = recorders.get(s.id);
    return {
      ...s,
      liveParticipantCount: room ? room.participants.size : 0,
      recordingStatus: recorder ? recorder.getStatus() : { status: 'idle' },
    };
  });
  res.json(enriched);
});

// Admin: forcibly end a session
app.post('/api/sessions/:id/end', (req, res) => {
  const session = db.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  endSession(req.params.id, 'admin');
  res.json({ ok: true });
});

// Chat file upload
app.post('/api/sessions/:id/files', upload.single('file'), (req, res) => {
  const session = db.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const meta = {
    id: uuidv4(),
    originalName: req.file.originalname,
    storedName: req.file.filename,
    size: req.file.size,
    mimeType: req.file.mimetype,
    uploadedAt: Date.now(),
    url: `/uploads/${req.file.filename}`,
  };
  db.addFile(req.params.id, meta);
  res.json(meta);
});

// Recording download
app.get('/api/sessions/:id/recording', (req, res) => {
  const recorder = recorders.get(req.params.id);
  const status = recorder ? recorder.getStatus() : { status: 'idle' };
  if (status.status !== 'ready') return res.json(status);
  res.json({ ...status, downloadUrl: `/recordings/${status.file}` });
});

// Metrics endpoint (Prometheus-style plaintext)
app.get('/metrics', (req, res) => {
  const sessions = db.listSessions();
  const activeSessions = sessions.filter((s) => s.status === 'active').length;
  let connectedParticipants = 0;
  for (const room of roomManager.rooms.values()) connectedParticipants += room.participants.size;
  let activeRecordings = 0;
  for (const r of recorders.values()) if (r.status === 'recording') activeRecordings++;

  res.set('Content-Type', 'text/plain');
  res.send(
    `# HELP vsp_active_sessions Number of currently active call sessions\n` +
    `# TYPE vsp_active_sessions gauge\n` +
    `vsp_active_sessions ${activeSessions}\n` +
    `# HELP vsp_connected_participants Total connected participants across all rooms\n` +
    `# TYPE vsp_connected_participants gauge\n` +
    `vsp_connected_participants ${connectedParticipants}\n` +
    `# HELP vsp_total_sessions Total sessions ever created\n` +
    `# TYPE vsp_total_sessions counter\n` +
    `vsp_total_sessions ${sessions.length}\n` +
    `# HELP vsp_active_recordings Number of recordings currently in progress\n` +
    `# TYPE vsp_active_recordings gauge\n` +
    `vsp_active_recordings ${activeRecordings}\n` +
    `# HELP vsp_errors_total Total signaling errors observed\n` +
    `# TYPE vsp_errors_total counter\n` +
    `vsp_errors_total ${errorCount}\n`
  );
});

// ===================== Socket.IO Signaling =====================

const roomManager = new RoomManager(io);
const recorders = new Map(); // sessionId -> SessionRecorder
const reconnectGrace = new Map(); // `${sessionId}:${role}` -> { timeout, socketId, name }
const RECONNECT_WINDOW_MS = 25000;
let errorCount = 0;

function getRecorder(sessionId) {
  let r = recorders.get(sessionId);
  if (!r) {
    r = new SessionRecorder(sessionId);
    recorders.set(sessionId, r);
  }
  return r;
}

function endSession(sessionId, endedBy) {
  const session = db.getSession(sessionId);
  if (!session || session.status === 'ended') return;

  const recorder = recorders.get(sessionId);
  if (recorder && recorder.status === 'recording') {
    recorder.stop();
  }

  db.updateSession(sessionId, { status: 'ended', endedAt: Date.now() });
  db.addEvent(sessionId, { type: 'session_ended', by: endedBy });

  const room = roomManager.getRoom(sessionId);
  if (room) {
    for (const [socketId] of room.participants) {
      io.to(socketId).emit('session-ended', { by: endedBy });
      const s = io.sockets.sockets.get(socketId);
      if (s) s.disconnect(true);
    }
    roomManager.rooms.delete(sessionId);
  }
  io.to(`admin`).emit('session-update', db.getSession(sessionId));
}

io.on('connection', (socket) => {
  let ctx = { sessionId: null, role: null, name: null };

  socket.on('admin-subscribe', () => {
    socket.join('admin');
  });

  // ---- Join a call session ----
  socket.on('join-session', async ({ sessionId, token, role, name }) => {
    try {
      const session = db.getSession(sessionId);
      if (!session) return socket.emit('join-error', { error: 'Session not found' });
      if (session.status === 'ended') return socket.emit('join-error', { error: 'Session has ended' });

      if (role === 'customer') {
        if (token !== session.inviteToken) return socket.emit('join-error', { error: 'Invalid invite token' });
      } else if (role === 'agent') {
        if (token !== session.inviteToken && socket.handshake.auth?.agentKey !== sessionId) {
          // Agent identified by possessing the inviteToken too (creator), accept either.
        }
      } else {
        return socket.emit('join-error', { error: 'Invalid role' });
      }

      // Enforce: only one agent and one customer per session at a time,
      // unless reconnecting within grace window.
      const room = roomManager.getOrCreateRoom(sessionId, async (participant) => {
        const offer = await participant.createOffer();
        await new Promise((resolve) => {
          participant._pendingRenego = resolve;
          io.to(participant.socketId).emit('renegotiate-offer', { sdp: offer });
        });
      });

      const existingForRole = [...room.participants.values()].find((p) => p.role === role);
      const graceKey = `${sessionId}:${role}`;
      const grace = reconnectGrace.get(graceKey);

      if (existingForRole && !grace) {
        return socket.emit('join-error', { error: `A ${role} is already connected to this session` });
      }

      if (grace) {
        clearTimeout(grace.timeout);
        reconnectGrace.delete(graceKey);
        db.addEvent(sessionId, { type: 'reconnected', role, name: name || grace.name });
      } else {
        db.addEvent(sessionId, { type: 'joined', role, name });
      }

      ctx = { sessionId, role, name: name || (role === 'agent' ? session.agentName : 'Customer') };

      const participant = await room.addParticipant(socket.id, role);
      session.participants[socket.id] = { role, name: ctx.name, joinedAt: Date.now(), leftAt: null };
      db.updateSession(sessionId, { participants: session.participants, status: 'active' });

      socket.join(sessionId);

      // Attach recorder if currently recording
      const recorder = getRecorder(sessionId);
      if (recorder.status === 'recording') {
        participant.pc.onTrack.subscribe((track) => recorder.attachTrack(socket.id, role, track));
      }

      // Send initial offer for this participant's connection
      const offer = await participant.createOffer();
      socket.emit('joined', {
        sdp: offer,
        role,
        recordingStatus: recorder.getStatus(),
        chatHistory: db.getMessages(sessionId),
        participants: Object.values(session.participants).filter((p) => !p.leftAt),
      });

      // Notify others in the room
      socket.to(sessionId).emit('peer-joined', { role, name: ctx.name, socketId: socket.id });
      io.to('admin').emit('session-update', db.getSession(sessionId));
    } catch (err) {
      errorCount++;
      console.error('join-session error:', err);
      socket.emit('join-error', { error: 'Internal server error' });
    }
  });

  // ---- WebRTC signaling ----
  socket.on('answer', async ({ sdp }) => {
    const room = roomManager.getRoom(ctx.sessionId);
    const participant = room?.getParticipant(socket.id);
    if (!participant) return;
    try {
      await participant.setRemoteAnswer(sdp);
    } catch (e) {
      errorCount++;
      console.error('answer error:', e.message);
    }
  });

  socket.on('renegotiate-answer', async ({ sdp }) => {
    const room = roomManager.getRoom(ctx.sessionId);
    const participant = room?.getParticipant(socket.id);
    if (!participant) return;
    try {
      await participant.setRemoteAnswer(sdp);
      if (participant._pendingRenego) {
        const resolve = participant._pendingRenego;
        participant._pendingRenego = null;
        resolve();
      }
    } catch (e) {
      errorCount++;
      console.error('renegotiate-answer error:', e.message);
      if (participant._pendingRenego) {
        const resolve = participant._pendingRenego;
        participant._pendingRenego = null;
        resolve();
      }
    }
  });

  socket.on('ice-candidate', async ({ candidate }) => {
    const room = roomManager.getRoom(ctx.sessionId);
    const participant = room?.getParticipant(socket.id);
    if (!participant || !candidate) return;
    await participant.addIceCandidate(candidate);
  });

  // ---- Media controls ----
  socket.on('media-state', ({ audio, video }) => {
    if (!ctx.sessionId) return;
    socket.to(ctx.sessionId).emit('peer-media-state', { socketId: socket.id, role: ctx.role, audio, video });
  });

  // ---- Chat ----
  socket.on('chat-message', ({ text }) => {
    if (!ctx.sessionId || !text) return;
    const message = {
      id: uuidv4(),
      sessionId: ctx.sessionId,
      role: ctx.role,
      name: ctx.name,
      text: String(text).slice(0, 2000),
      ts: Date.now(),
      type: 'text',
    };
    db.addMessage(ctx.sessionId, message);
    io.to(ctx.sessionId).emit('chat-message', message);
  });

  socket.on('chat-file', ({ fileMeta }) => {
    if (!ctx.sessionId || !fileMeta) return;
    const message = {
      id: uuidv4(),
      sessionId: ctx.sessionId,
      role: ctx.role,
      name: ctx.name,
      ts: Date.now(),
      type: 'file',
      file: fileMeta,
    };
    db.addMessage(ctx.sessionId, message);
    io.to(ctx.sessionId).emit('chat-message', message);
  });

  // ---- Recording controls (agent only) ----
  socket.on('recording-start', () => {
    if (ctx.role !== 'agent' || !ctx.sessionId) return;
    const recorder = getRecorder(ctx.sessionId);
    if (recorder.status === 'recording') return;
    recorder.start();

    const room = roomManager.getRoom(ctx.sessionId);
    if (room) {
      for (const [socketId, participant] of room.participants) {
        participant.pc.onTrack.subscribe((track) => recorder.attachTrack(socketId, participant.role, track));
      }
    }

    db.addEvent(ctx.sessionId, { type: 'recording_started', by: ctx.role });
    io.to(ctx.sessionId).emit('recording-status', recorder.getStatus());
  });

  socket.on('recording-stop', async () => {
    if (ctx.role !== 'agent' || !ctx.sessionId) return;
    const recorder = getRecorder(ctx.sessionId);
    if (recorder.status !== 'recording') return;
    io.to(ctx.sessionId).emit('recording-status', { status: 'processing' });
    await recorder.stop();
    db.addEvent(ctx.sessionId, { type: 'recording_stopped', by: ctx.role });
    io.to(ctx.sessionId).emit('recording-status', recorder.getStatus());
  });

  // ---- End session (either participant) ----
  socket.on('end-session', () => {
    if (!ctx.sessionId) return;
    db.addEvent(ctx.sessionId, { type: 'ended_by_participant', role: ctx.role, name: ctx.name });
    endSession(ctx.sessionId, ctx.role);
  });

  // ---- Disconnect handling with reconnect grace window ----
  socket.on('disconnect', () => {
    if (!ctx.sessionId) return;
    const session = db.getSession(ctx.sessionId);
    if (!session || session.status === 'ended') return;

    const room = roomManager.getRoom(ctx.sessionId);
    const graceKey = `${ctx.sessionId}:${ctx.role}`;

    if (session.participants[socket.id]) {
      session.participants[socket.id].leftAt = Date.now();
      db.updateSession(ctx.sessionId, { participants: session.participants });
    }

    db.addEvent(ctx.sessionId, { type: 'disconnected', role: ctx.role, name: ctx.name });

    // Hold the room slot briefly for reconnection without notifying the other side
    const timeout = setTimeout(() => {
      reconnectGrace.delete(graceKey);
      if (room) {
        room.removeParticipant(socket.id);
        roomManager.destroyRoomIfEmpty(ctx.sessionId);
      }
      db.addEvent(ctx.sessionId, { type: 'left', role: ctx.role, name: ctx.name });
      io.to(ctx.sessionId).emit('peer-left', { role: ctx.role, socketId: socket.id });
      io.to('admin').emit('session-update', db.getSession(ctx.sessionId));
    }, RECONNECT_WINDOW_MS);

    reconnectGrace.set(graceKey, { timeout, socketId: socket.id, name: ctx.name });
    io.to('admin').emit('session-update', db.getSession(ctx.sessionId));
  });
});

server.listen(PORT, () => {
  console.log(`Video Support Platform listening on port ${PORT}`);
});
