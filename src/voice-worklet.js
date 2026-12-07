// 每批最多 4096 帧。主线程按序传给宿主，结束时先取出未满一批的尾部。
class VoicePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(4096);
    this.used = 0;
    this.finished = false;
    this.port.onmessage = event => {
      if (event.data === "finish") {
        this.finished = true;
        this.flush();
        this.port.postMessage("finished");
      }
    };
  }
  flush() {
    if (this.used) {
      const samples = this.buffer.slice(0, this.used);
      this.port.postMessage(samples, [samples.buffer]);
      this.used = 0;
    }
  }
  process(inputs) {
    if (this.finished) return false;
    const input = inputs[0];
    if (!input?.length) return true;
    for (let i = 0; i < input[0].length; i++) {
      let value = 0;
      for (const channel of input) value += channel[i] / input.length;
      if (input.length === 2) {
        const peak = Math.max(Math.abs(input[0][i]), Math.abs(input[1][i]));
        if (Math.abs(value) * 10 < peak) {
          const weight = 1 - Math.abs(value) * 10 / peak;
          value += (input[0][i] - value) * weight * weight;
        }
      }
      const clamped = Math.max(-1, Math.min(1, value));
      this.buffer[this.used++] = Math.round(clamped * (clamped < 0 ? 32768 : 32767));
      if (this.used === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor("super-offer-voice-pcm", VoicePcmProcessor);
