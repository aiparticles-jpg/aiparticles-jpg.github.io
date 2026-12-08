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
