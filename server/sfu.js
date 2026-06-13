// SFU (Selective Forwarding Unit) Room Manager
//
// Architecture:
//   Each participant opens ONE RTCPeerConnection to the SERVER (not to each other).
//   The server receives their audio/video tracks and re-forwards (relays) them
//   to every other participant's RTCPeerConnection in the same room.
//
// This satisfies the "media must route through a server, no P2P" requirement.
//
// Built on `werift` — a pure-JavaScript/WASM WebRTC implementation, so it runs
// without native build tooling (mediasoup/wrtc require native compilation).

const { RTCPeerConnection, MediaStreamTrack, RTCRtpCodecParameters } = require('werift');

const videoCodec = [
  new RTCRtpCodecParameters({
    mimeType: 'video/VP8',
    clockRate: 90000,
    payloadType: 96,
  }),
];
const audioCodec = [
  new RTCRtpCodecParameters({
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
    payloadType: 111,
  }),
];

class Participant {
  constructor(room, socketId, role) {
    this.room = room;
    this.socketId = socketId;
    this.role = role;
    this.muted = { audio: false, video: false };

    this.pc = new RTCPeerConnection({
      codecs: { audio: audioCodec, video: videoCodec },
    });

    // Senders used to forward OTHER participants' tracks to this peer
    this.outgoingSenders = { audio: new Map(), video: new Map() }; // remoteSocketId -> sender

    // When this participant publishes a track, forward it to everyone else
    this.pc.onTrack.subscribe((track) => {
      this.room.broadcastTrack(this, track);
    });

    this.pc.connectionStateChange.subscribe((state) => {
      this.room.onConnectionStateChange(this, state);
    });

    // Pre-create transceivers to receive the publisher's audio/video
    this.pc.addTransceiver('audio', { direction: 'sendrecv' });
    this.pc.addTransceiver('video', { direction: 'sendrecv' });
  }

  async createOffer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    return this.pc.localDescription;
  }

  async setRemoteAnswer(answer) {
    await this.pc.setRemoteDescription(answer);
  }

  async addIceCandidate(candidate) {
    try {
      await this.pc.addIceCandidate(candidate);
    } catch (e) {
      // ignore late/duplicate candidates
    }
  }

  // Forward a track from another participant into this peer connection
  async forwardTrack(fromSocketId, track) {
    const kind = track.kind;
    if (this.outgoingSenders[kind].has(fromSocketId)) return; // already forwarding
    this.outgoingSenders[kind].set(fromSocketId, null); // reserve slot immediately

    const transceiver = this.pc.addTransceiver(kind, { direction: 'sendonly' });
    const sender = transceiver.sender;
    this.outgoingSenders[kind].set(fromSocketId, sender);

    track.onReceiveRtp.subscribe((rtp) => {
      sender.sendRtp(rtp);
    });

    // Renegotiate to let the client know about the new track
    await this.room.renegotiate(this);
  }

  removeForwardedTracks(fromSocketId) {
    for (const kind of ['audio', 'video']) {
      const sender = this.outgoingSenders[kind].get(fromSocketId);
      if (sender) {
        this.outgoingSenders[kind].delete(fromSocketId);
      }
    }
  }

  close() {
    try { this.pc.close(); } catch (e) {}
  }
}

class Room {
  constructor(sessionId, io, onRenegotiate) {
    this.sessionId = sessionId;
    this.io = io;
    this.participants = new Map(); // socketId -> Participant
    this.onRenegotiate = onRenegotiate; // callback(participant) -> sends offer to client
    this.recording = { active: false, startedAt: null, file: null };
  }

  async addParticipant(socketId, role) {
    const p = new Participant(this, socketId, role);
    this.participants.set(socketId, p);
    return p;
  }

  getParticipant(socketId) {
    return this.participants.get(socketId);
  }

  async broadcastTrack(fromParticipant, track) {
    for (const [socketId, p] of this.participants) {
      if (socketId === fromParticipant.socketId) continue;
      await p.forwardTrack(fromParticipant.socketId, track);
    }
  }

  async renegotiate(participant) {
    // Serialize renegotiations per participant to avoid overlapping
    // offer/answer cycles (which were causing duplicate track events).
    participant._renegoQueue = (participant._renegoQueue || Promise.resolve()).then(async () => {
      if (this.onRenegotiate) await this.onRenegotiate(participant);
    });
    return participant._renegoQueue;
  }

  onConnectionStateChange(participant, state) {
    this.io.to(this.sessionId).emit('peer-connection-state', {
      socketId: participant.socketId,
      state,
    });
  }

  removeParticipant(socketId) {
    const p = this.participants.get(socketId);
    if (!p) return;
    p.close();
    this.participants.delete(socketId);
    // Tell remaining participants to drop forwarded tracks from this peer
    for (const [, other] of this.participants) {
      other.removeForwardedTracks(socketId);
    }
  }

  isEmpty() {
    return this.participants.size === 0;
  }
}

class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map(); // sessionId -> Room
  }

  getOrCreateRoom(sessionId, onRenegotiate) {
    let room = this.rooms.get(sessionId);
    if (!room) {
      room = new Room(sessionId, this.io, onRenegotiate);
      this.rooms.set(sessionId, room);
    }
    return room;
  }

  getRoom(sessionId) {
    return this.rooms.get(sessionId);
  }

  destroyRoomIfEmpty(sessionId) {
    const room = this.rooms.get(sessionId);
    if (room && room.isEmpty()) {
      this.rooms.delete(sessionId);
    }
  }
}

module.exports = { RoomManager };
