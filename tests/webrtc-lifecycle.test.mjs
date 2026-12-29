import test from "node:test";
import assert from "node:assert/strict";
import { WebRtcAudio } from "../js/webrtc.js";

function makeAudio(options = {}) {
  return new WebRtcAudio({
    sendSignal: async () => {},
    onRemoteStream: () => {},
    ...options
  });
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test("concurrent callers share one in-flight PeerConnection initialization", async () => {
  const original = globalThis.RTCPeerConnection;
  let created = 0;
  const replace = deferred();
  class FakePeerConnection {
    constructor() { created++; this.signalingState = "stable"; }
    addTransceiver(kind) {
      return {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: () => replace.promise }
      };
    }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const audio = makeAudio();
  const track = { kind: "audio", enabled: true, stop() { this.stopped = true; } };
  audio.localStream = { getAudioTracks: () => [track], getTracks: () => [track] };
  try {
    const first = audio.createPeerConnection();
    const second = audio.createPeerConnection();
    assert.equal(created, 1);
    replace.resolve();
    const [pc1, pc2] = await Promise.all([first, second]);
    assert.equal(pc1, pc2);
    assert.equal(created, 1);
    await audio.close({ stopTracks: true });
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("late getUserMedia result is stopped after the WebRTC instance closes", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const media = deferred();
  const track = { stopped: false, stop() { this.stopped = true; } };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => media.promise } }
  });
  const audio = makeAudio();
  try {
    const pending = audio.ensureMedia();
    await audio.close({ stopTracks: true });
    media.resolve({
      getTracks: () => [track],
      getAudioTracks: () => [track]
    });
    assert.equal(await pending, null);
    assert.equal(track.stopped, true);
    assert.equal(audio.localStream, null);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
});

test("a pending remote SDP operation cannot create an answer after close", async () => {
  const original = globalThis.RTCPeerConnection;
  const remoteDescription = deferred();
  let answerCalls = 0;
  let closed = false;
  class FakePeerConnection {
    constructor() { this.signalingState = "stable"; }
    addTransceiver(kind) {
      return {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
    }
    setRemoteDescription() { return remoteDescription.promise; }
    createAnswer() { answerCalls++; return Promise.resolve({ type: "answer", sdp: "v=0" }); }
    close() { closed = true; this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const audio = makeAudio();
  try {
    const pending = audio.handleSignal({ description: { type: "offer", sdp: "v=0" } });
    await new Promise(resolve => setImmediate(resolve));
    await audio.close({ stopTracks: true });
    remoteDescription.resolve();
    await pending;
    assert.equal(closed, true);
    assert.equal(answerCalls, 0);
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("late camera capture is stopped instead of being attached after close", async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const media = deferred();
  const track = { stopped: false, stop() { this.stopped = true; } };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => media.promise } }
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { visibilityState: "visible" }
  });
  const audio = makeAudio();
  audio.videoSender = { replaceTrack: async () => {} };
  audio.pc = { close() {} };
  try {
    const pending = audio.setVideoEnabled(true);
    await audio.close({ stopTracks: true });
    media.resolve({
      getTracks: () => [track],
      getVideoTracks: () => [track]
    });
    assert.equal(await pending, false);
    assert.equal(track.stopped, true);
    assert.equal(audio.videoStream, null);
    assert.equal(audio.videoEnabled, false);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else delete globalThis.navigator;
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else delete globalThis.document;
  }
});

test("queued PeerConnection state callbacks are ignored after close", async () => {
  const original = globalThis.RTCPeerConnection;
  let pc;
  class FakePeerConnection {
    constructor() {
      pc = this;
      this.signalingState = "stable";
      this.connectionState = "new";
    }
    addTransceiver(kind) {
      return {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
    }
    createDataChannel() { return { close() {} }; }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const states = [];
  const audio = makeAudio({ onState: value => states.push(value) });
  try {
    await audio.createPeerConnection();
    const queuedCallback = pc.onconnectionstatechange;
    await audio.close({ stopTracks: true });
    pc.connectionState = "connected";
    queuedCallback();
    assert.equal(audio.statsTimer, null);
    assert.equal(states.some(value => String(value).includes("connection-connected")), false);
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("late incoming data channels are closed instead of attached after teardown", async () => {
  const original = globalThis.RTCPeerConnection;
  let pc;
  class FakePeerConnection {
    constructor() { pc = this; this.signalingState = "stable"; }
    addTransceiver(kind) {
      return {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
    }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const audio = makeAudio();
  let channelClosed = false;
  try {
    await audio.createPeerConnection();
    const queuedHandler = pc.ondatachannel;
    await audio.close({ stopTracks: true });
    queuedHandler({ channel: { label: "voice-control", close() { channelClosed = true; } } });
    assert.equal(channelClosed, true);
    assert.equal(audio.controlChannel, null);
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("late data-channel open callbacks cannot revive a closed call", async () => {
  const original = globalThis.RTCPeerConnection;
  let pc, channel;
  class FakePeerConnection {
    constructor() { pc = this; this.signalingState = "stable"; }
    addTransceiver(kind) {
      return {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
    }
    createDataChannel() {
      channel = { readyState: "connecting", close() {}, send() {} };
      return channel;
    }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const states = [];
  const audio = makeAudio({ initiator: true, onState: value => states.push(value) });
  try {
    await audio.createPeerConnection();
    const queuedOpen = channel.onopen;
    await audio.close({ stopTracks: true });
    channel.readyState = "open";
    queuedOpen();
    assert.equal(audio.controlChannel, null);
    assert.equal(states.includes("control-open"), false);
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("remote ICE candidates arriving before SDP are applied after remote description", async () => {
  const original = globalThis.RTCPeerConnection;
  const added = [];
  class FakePeerConnection {
    constructor() { this.signalingState = "stable"; this.transceivers = []; }
    addTransceiver(kind) {
      const transceiver = {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
      this.transceivers.push(transceiver);
      return transceiver;
    }
    getTransceivers() { return this.transceivers; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async addIceCandidate(candidate) { added.push(candidate); }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const audio = makeAudio();
  const candidate = { candidate: "candidate:1 1 UDP 1 192.0.2.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 };
  try {
    await audio.handleSignal({ candidates: [candidate], endOfCandidates: true });
    assert.equal(audio.pendingCandidates.length, 2);
    assert.equal(added.length, 0);
    await audio.handleSignal({ description: { type: "answer", sdp: "v=0" } });
    assert.deepEqual(added, [candidate, null]);
    assert.equal(audio.remoteDescriptionSet, true);
    await audio.close({ stopTracks: true });
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("completed local ICE gathering sends SDP, candidates and end marker together", async () => {
  const original = globalThis.RTCPeerConnection;
  const sent = [];
  class FakePeerConnection {
    constructor() {
      this.signalingState = "stable";
      this.iceGatheringState = "new";
      this.transceivers = [];
    }
    addTransceiver(kind) {
      const transceiver = {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
      this.transceivers.push(transceiver);
      return transceiver;
    }
    getTransceivers() { return this.transceivers; }
    async createOffer() { return { type: "offer", sdp: "v=0\\r\\na=sendrecv\\r\\n" }; }
    async setLocalDescription(description) {
      this.localDescription = description;
      this.iceGatheringState = "gathering";
      this.onicegatheringstatechange?.();
      // Firefox may emit an empty candidate object as an end marker
      // before the final null event. It must not be sent as a concrete ICE candidate.
      this.onicecandidate?.({
        candidate: { candidate: "", sdpMid: null, sdpMLineIndex: null, toJSON: () => ({ candidate: "", sdpMid: null, sdpMLineIndex: null }) }
      });
      this.onicecandidate?.({
        candidate: {
          candidate: "candidate:2 1 UDP 1 192.0.2.2 5001 typ host",
          type: "host", protocol: "udp", address: "192.0.2.2", port: 5001,
          toJSON: () => ({ candidate: "candidate:2 1 UDP 1 192.0.2.2 5001 typ host", sdpMid: "0", sdpMLineIndex: 0 })
        }
      });
      this.iceGatheringState = "complete";
      this.onicegatheringstatechange?.();
    }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const audio = makeAudio({ sendSignal: async payload => { sent.push(payload); } });
  try {
    await audio.createOffer();
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(sent.length >= 1);
    assert.equal(sent[0].description.type, "offer");
    const sentCandidates = sent.flatMap(item => item.candidates || []);
    assert.equal(sentCandidates.length, 1);
    assert.equal(sentCandidates[0].candidate, "candidate:2 1 UDP 1 192.0.2.2 5001 typ host");
    assert.equal(sent.some(item => item.endOfCandidates === true), true);
    await audio.close({ stopTracks: true });
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("a rejected queued remote ICE candidate remains queued and retries before newer candidates", async () => {
  const original = globalThis.RTCPeerConnection;
  const applied = [];
  let failFirst = true;
  class FakePeerConnection {
    constructor() { this.signalingState = "stable"; this.transceivers = []; }
    addTransceiver(kind) {
      const transceiver = {
        mid: null,
        direction: "sendrecv",
        receiver: { track: { kind } },
        sender: { replaceTrack: async () => {} }
      };
      this.transceivers.push(transceiver);
      return transceiver;
    }
    getTransceivers() { return this.transceivers; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async addIceCandidate(candidate) {
      if (failFirst) {
        failFirst = false;
        throw new Error("temporary ICE candidate failure");
      }
      applied.push(candidate);
    }
    close() { this.signalingState = "closed"; }
  }
  globalThis.RTCPeerConnection = FakePeerConnection;
  const audio = makeAudio();
  const early = { candidate: "candidate:early", sdpMid: "0", sdpMLineIndex: 0 };
  const later = { candidate: "candidate:later", sdpMid: "0", sdpMLineIndex: 0 };
  try {
    await audio.handleSignal({ candidates: [early] });
    assert.equal(audio.pendingCandidates.length, 1);
    await assert.rejects(
      audio.handleSignal({ description: { type: "answer", sdp: "v=0" } }),
      /temporary ICE candidate failure/
    );
    assert.equal(audio.remoteDescriptionSet, true);
    assert.deepEqual(audio.pendingCandidates, [early]);
    await audio.handleSignal({ candidates: [later] });
    assert.deepEqual(applied, [early, later]);
    assert.deepEqual(audio.pendingCandidates, []);
    await audio.close({ stopTracks: true });
  } finally {
    globalThis.RTCPeerConnection = original;
  }
});

test("concurrent media acquisition requests share one microphone stream", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const media = deferred();
  let requests = 0;
  const track = {
    kind: "audio", enabled: false, readyState: "live", stopped: false,
    stop() { this.stopped = true; }
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => { requests++; return media.promise; } } }
  });
  const audio = makeAudio();
  try {
    const first = audio.ensureMedia();
    const second = audio.ensureMedia();
    assert.equal(requests, 1);
    media.resolve(stream);
    const [firstStream, secondStream] = await Promise.all([first, second]);
    assert.equal(firstStream, stream);
    assert.equal(secondStream, stream);
    assert.equal(audio.localStream, stream);
    assert.equal(requests, 1);
    await audio.close({ stopTracks: true });
    assert.equal(track.stopped, true);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
});


test("returning to an accepted call retries a microphone request that previously failed", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let requests = 0;
  const attached = [];
  const track = {
    kind: "audio", enabled: false, readyState: "live",
    stop() { this.readyState = "ended"; }
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => {
      requests++;
      if (requests === 1) throw new Error("Permission denied");
      return stream;
    } } }
  });
  const audio = makeAudio();
  audio.audioSender = { replaceTrack: async value => { attached.push(value); } };
  audio.setCallAccepted(true);
  try {
    await assert.rejects(audio.ensureMedia(), /Permission denied/);
    assert.equal(audio.localStream, null);
    const recovered = await audio.retryMicrophone();
    assert.equal(recovered, true);
    assert.equal(requests, 2);
    assert.equal(audio.localStream, stream);
    assert.deepEqual(attached, [track]);
    assert.equal(track.enabled, true);
    await audio.close({ stopTracks: true });
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
});

test("microphone recovery does not request capture before the call is accepted", async () => {
  let requests = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => { requests++; throw new Error("unexpected"); } } }
  });
  const audio = makeAudio();
  try {
    assert.equal(await audio.retryMicrophone(), false);
    assert.equal(requests, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
});


test("media stats include the measured local microphone signal when audio diagnostics are enabled", async () => {
  const states = [];
  const audio = makeAudio({ audioDiagnostics: true, onState: value => states.push(value) });
  const pc = {
    iceConnectionState: "connected",
    connectionState: "connected",
    getStats: async () => new Map(),
    close() {}
  };
  audio.pc = pc;
  audio.signalMonitors.set("local-mic", {});
  audio.sampleSignalMonitor = monitor => monitor ? "local-mic{rms=-18.4dBFS;peak=-8.2dBFS;freq≈220Hz;clip=0/4096}" : "";
  try {
    await audio.logMediaStats(pc);
    const line = states.find(value => value.startsWith("Media stats"));
    assert.match(line, /local-mic\{rms=-18\.4dBFS/);
  } finally {
    await audio.close({ stopTracks: true });
  }
});
