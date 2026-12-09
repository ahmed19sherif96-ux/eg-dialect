// Plays Web Audio through a local WebRTC loopback, so the phone's echo canceller removes it
// from the mic.
//
// Why: Chrome's echo canceller only reliably cancels audio that arrives over an
// RTCPeerConnection (Chromium bug 687574). The agent's TTS voice is played with Web Audio,
// so on Chrome for Android it is not cancelled by Chrome itself. Whether it is cancelled at
// all depends on that phone's own built-in echo cancellation. On phones where that is weak,
// the agent hears itself through the speaker and cuts itself off. That is why it worked on
// some phones and not others.
//
// The fix: send the Web Audio output into one local RTCPeerConnection, receive it on a
// second one in the same page, and play the received track from an <audio> element. To the
// browser it is now remote call audio, exactly what its echo canceller is built to remove.
// It adds only a few tens of milliseconds of delay (one Opus frame and a jitter buffer).
//
// Only used in Chromium browsers (Chrome, Edge, Samsung Internet, other Android browsers
// built on Chromium). Safari (all iOS browsers) and Firefox already cancel Web Audio output,
// and on iOS the loopback is known to fail to connect on mobile data.

/** How long to wait for the loopback to connect before falling back to direct playback. */
const CONNECT_TIMEOUT_MS = 2500;
/** Opus bitrate for the loopback (it never leaves the device, so quality can be high). */
const OPUS_BITRATE = 128_000;

export function needsEchoSafeOutput(): boolean {
  const ua = navigator.userAgent;
  const iOS = /iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return !iOS && /Chrome\/|Chromium\//.test(ua) && typeof RTCPeerConnection !== 'undefined';
}

export type EchoSafeOutput = {
  /** Connect Web Audio here instead of ctx.destination. */
  node: AudioNode;
  close(): void;
};

/** Higher-quality mono Opus for the loopback (speech, never sent over the network). */
function tuneOpus(sdp: string): string {
  const pt = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`), (_line, params: string) => {
    const kept = params.split(';').filter((p) => !/^\s*(maxaveragebitrate|stereo|useinbandfec)=/.test(p));
    return `a=fmtp:${pt} ${[...kept, `maxaveragebitrate=${OPUS_BITRATE}`, 'stereo=0', 'useinbandfec=1'].join(';')}`;
  });
}

/**
 * Set up the loopback and start `speaker` playing it. `speaker` must already have been
 * play()-ed inside a tap handler (mobile autoplay rules). Returns null if it can't connect.
 */
export async function createEchoSafeOutput(ctx: AudioContext, speaker: HTMLAudioElement): Promise<EchoSafeOutput | null> {
  const dest = ctx.createMediaStreamDestination();
  const sender = new RTCPeerConnection();
  const receiver = new RTCPeerConnection();
  const close = () => {
    sender.close();
    receiver.close();
    dest.disconnect();
    if (speaker.srcObject) speaker.srcObject = null;
  };
  try {
    sender.onicecandidate = (e) => e.candidate && receiver.addIceCandidate(e.candidate).catch(() => {});
    receiver.onicecandidate = (e) => e.candidate && sender.addIceCandidate(e.candidate).catch(() => {});
    const track = new Promise<MediaStream>((resolve) => {
      receiver.ontrack = (e) => resolve(e.streams[0] ?? new MediaStream([e.track]));
    });
    dest.stream.getAudioTracks().forEach((t) => sender.addTrack(t, dest.stream));

    const offer = await sender.createOffer();
    await sender.setLocalDescription(offer);
    await receiver.setRemoteDescription(offer);
    const answer = await receiver.createAnswer();
    await receiver.setLocalDescription(answer);
    // The receiver's wishes (bitrate, mono) are read by the sender from the answer.
    await sender.setRemoteDescription({ type: 'answer', sdp: tuneOpus(answer.sdp ?? '') });

    const connected = new Promise<void>((resolve, reject) => {
      const check = () => {
        if (sender.connectionState === 'connected') resolve();
        else if (sender.connectionState === 'failed' || sender.connectionState === 'closed') reject(new Error('loopback failed'));
      };
      sender.onconnectionstatechange = check;
      check();
    });
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('loopback timed out')), CONNECT_TIMEOUT_MS));
    const stream = await Promise.race([track.then(async (s) => (await connected, s)), timeout]);

    // Must play from an unmuted media element: Chrome's echo canceller only treats it as
    // call audio there (feeding it back into Web Audio does not work).
    speaker.muted = false;
    speaker.srcObject = stream;
    await speaker.play().catch((err) => console.warn('echo-safe speaker play failed', err));
    return { node: dest, close };
  } catch (err) {
    console.warn('[echo-safe output unavailable, playing directly]', err);
    close();
    return null;
  }
}
