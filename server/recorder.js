// Recording module
//
// While a recording is active, we tap the incoming RTP packets of each
// participant's video track and write VP8 payloads into an IVF container.
// When recording stops, ffmpeg muxes the captured track(s) into a single
// .webm file (side-by-side if both agent and customer video are present).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const RECORDINGS_DIR = path.join(__dirname, '..', 'recordings');
if (!fs.existsSync(RECORDINGS_DIR)) fs.mkdirSync(RECORDINGS_DIR, { recursive: true });

function ivfHeader(width, height, frameCount) {
  const buf = Buffer.alloc(32);
  buf.write('DKIF', 0, 'ascii');
  buf.writeUInt16LE(0, 4);
  buf.writeUInt16LE(32, 6);
  buf.write('VP80', 8, 'ascii');
  buf.writeUInt16LE(width, 12);
  buf.writeUInt16LE(height, 14);
  buf.writeUInt32LE(30, 16);
  buf.writeUInt32LE(1, 20);
  buf.writeUInt32LE(frameCount, 24);
  buf.writeUInt32LE(0, 28);
  return buf;
}

class TrackRecorder {
  constructor(sessionId, label, kind) {
    this.sessionId = sessionId;
    this.label = label;
    this.kind = kind;
    this.frames = [];
    this.active = true;
  }

  pushRtp(rtp) {
    if (!this.active) return;
    try {
      this.frames.push(rtp.payload);
    } catch (e) {
      // skip malformed packets
    }
  }

  finalize() {
    this.active = false;
    if (this.kind !== 'video') return null;
    const filePath = path.join(RECORDINGS_DIR, `${this.sessionId}_${this.label}_video.ivf`);
    const header = ivfHeader(640, 480, this.frames.length);
    const chunks = [header];
    for (const f of this.frames) {
      const frameHeader = Buffer.alloc(12);
      frameHeader.writeUInt32LE(f.length, 0);
      frameHeader.writeBigUInt64LE(BigInt(0), 4);
      chunks.push(frameHeader, f);
    }
    fs.writeFileSync(filePath, Buffer.concat(chunks));
    return filePath;
  }
}

class SessionRecorder {
  constructor(sessionId) {
    this.sessionId = sessionId;
    this.trackRecorders = new Map();
    this.status = 'idle';
    this.outputFile = null;
    this.startedAt = null;
  }

  start() {
    this.status = 'recording';
    this.startedAt = Date.now();
    this.trackRecorders.clear();
  }

  attachTrack(socketId, label, track) {
    if (this.status !== 'recording') return;
    const key = `${socketId}-${track.kind}`;
    if (this.trackRecorders.has(key)) return;
    const recorder = new TrackRecorder(this.sessionId, label, track.kind);
    this.trackRecorders.set(key, recorder);
    track.onReceiveRtp.subscribe((rtp) => recorder.pushRtp(rtp));
  }

  async stop() {
    if (this.status !== 'recording') return null;
    this.status = 'processing';
    const videoFiles = [];
    for (const [, recorder] of this.trackRecorders) {
      const f = recorder.finalize();
      if (f) videoFiles.push(f);
    }

    const outputFile = path.join(RECORDINGS_DIR, `${this.sessionId}_recording.webm`);
    try {
      await this.mux(videoFiles, outputFile);
      this.outputFile = outputFile;
      this.status = 'ready';
    } catch (e) {
      console.error('Recording mux failed:', e.message);
      this.status = 'failed';
    }
    return this.outputFile;
  }

  mux(videoFiles, outputFile) {
    return new Promise((resolve, reject) => {
      if (videoFiles.length === 0) {
        fs.writeFileSync(outputFile, Buffer.alloc(0));
        return resolve(outputFile);
      }
      let args;
      if (videoFiles.length === 1) {
        args = ['-y', '-f', 'ivf', '-i', videoFiles[0], '-c:v', 'libvpx', outputFile];
      } else {
        args = [
          '-y',
          '-f', 'ivf', '-i', videoFiles[0],
          '-f', 'ivf', '-i', videoFiles[1],
          '-filter_complex', 'hstack=inputs=2',
          '-c:v', 'libvpx',
          outputFile,
        ];
      }
      const proc = spawn('ffmpeg', args);
      let stderr = '';
      proc.stderr.on('data', (d) => (stderr += d.toString()));
      proc.on('close', (code) => {
        if (code === 0) resolve(outputFile);
        else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-500)}`));
      });
    });
  }

  getStatus() {
    return {
      status: this.status,
      file: this.outputFile ? path.basename(this.outputFile) : null,
      startedAt: this.startedAt,
    };
  }
}

module.exports = { SessionRecorder, RECORDINGS_DIR };
