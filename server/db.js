// Lightweight JSON-file persistence layer.
// Provides session records, chat messages, and event logs.
// Swappable for a real DB (Postgres/Mongo) in production — see README.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ sessions: {}, messages: {}, events: {}, files: {} }, null, 2));
  }
}

function read() {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
}

function write(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// --- Sessions ---
function createSession(session) {
  const db = read();
  db.sessions[session.id] = session;
  db.messages[session.id] = [];
  db.events[session.id] = [];
  db.files[session.id] = [];
  write(db);
  return session;
}

function getSession(id) {
  const db = read();
  return db.sessions[id] || null;
}

function updateSession(id, patch) {
  const db = read();
  if (!db.sessions[id]) return null;
  db.sessions[id] = { ...db.sessions[id], ...patch };
  write(db);
  return db.sessions[id];
}

function listSessions() {
  const db = read();
  return Object.values(db.sessions).sort((a, b) => b.createdAt - a.createdAt);
}

// --- Events (join/leave/recording etc) ---
function addEvent(sessionId, event) {
  const db = read();
  if (!db.events[sessionId]) db.events[sessionId] = [];
  db.events[sessionId].push({ ...event, ts: Date.now() });
  write(db);
}

function getEvents(sessionId) {
  const db = read();
  return db.events[sessionId] || [];
}

// --- Chat messages ---
function addMessage(sessionId, message) {
  const db = read();
  if (!db.messages[sessionId]) db.messages[sessionId] = [];
  db.messages[sessionId].push(message);
  write(db);
  return message;
}

function getMessages(sessionId) {
  const db = read();
  return db.messages[sessionId] || [];
}

// --- Files ---
function addFile(sessionId, fileMeta) {
  const db = read();
  if (!db.files[sessionId]) db.files[sessionId] = [];
  db.files[sessionId].push(fileMeta);
  write(db);
  return fileMeta;
}

function getFiles(sessionId) {
  const db = read();
  return db.files[sessionId] || [];
}

module.exports = {
  createSession, getSession, updateSession, listSessions,
  addEvent, getEvents,
  addMessage, getMessages,
  addFile, getFiles,
};
