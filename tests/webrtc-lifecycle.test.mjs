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
