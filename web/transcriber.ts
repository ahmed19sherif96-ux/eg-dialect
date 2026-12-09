// Streams the caller's microphone to an OpenAI Realtime *transcription* session over
// WebRTC. The server does voice activity detection and sends back events such as
// input_audio_buffer.speech_started and conversation.item.input_audio_transcription.completed.

export class Transcriber {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;

  constructor(private onEvent: (ev: any) => void) {}

  async connect(clientSecret: string, mic: MediaStream): Promise<void> {
    const pc = new RTCPeerConnection();
    this.pc = pc;
    mic.getAudioTracks().forEach((t) => pc.addTrack(t, mic));

    const dc = pc.createDataChannel('oai-events');
    this.dc = dc;
    dc.onmessage = (e) => {
      try {
        this.onEvent(JSON.parse(e.data));
      } catch (err) {
        console.error('bad realtime event', err);
      }
    };
    const opened = new Promise<void>((resolve, reject) => {
      dc.onopen = () => resolve();
      dc.onerror = () => reject(new Error('data channel failed'));
    });

    await pc.setLocalDescription(await pc.createOffer());
    const res = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      body: pc.localDescription!.sdp,
      headers: { Authorization: `Bearer ${clientSecret}`, 'Content-Type': 'application/sdp' },
    });
    if (!res.ok) throw new Error(`realtime connect failed: ${res.status} ${await res.text()}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    await opened;
  }

  send(event: unknown) {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(event));
  }

  close() {
    this.dc?.close();
    this.pc?.close();
    this.dc = null;
    this.pc = null;
  }
}
