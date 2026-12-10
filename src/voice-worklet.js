// 每批最多 4096 帧。主线程按序传给宿主，结束时先取出未满一批的尾部。
class VoicePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(4096);
    this.used = 0;
    this.finished = false;
    this.compensate = undefined;
    this.gain = 0;
    this.port.onmessage = event => {
      if (event.data === "finish") {
        this.finished = true;
        this.flush();
        this.port.postMessage("finished");
      }
    };
  }
  mixStereo(left, right) {
    const sum = left + right;
    if (Math.sign(left) * Math.sign(right) !== -1) return sum / 2;
    const peak = Math.max(Math.abs(left), Math.abs(right));
    // 与文件解码使用相同的双门限与 128 帧过渡，跨输入块保留状态。
    const enabled = Math.abs(sum) * (this.compensate === false ? 5 : 3) < peak;
    const target = enabled ? 1 : 0;
    this.gain = this.compensate === undefined ? target
      : this.gain + Math.max(-1 / 128, Math.min(1 / 128, target - this.gain));
    this.compensate = enabled;
    const overlap = Math.sign(left) * Math.min(Math.abs(left), Math.abs(right));
    return sum / 2 + this.gain * overlap;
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
      if (input.length === 2) {
        value = this.mixStereo(input[0][i], input[1][i]);
      } else {
        for (const channel of input) value += channel[i] / input.length;
      }
      const clamped = Math.max(-1, Math.min(1, value));
      this.buffer[this.used++] = Math.round(clamped * (clamped < 0 ? 32768 : 32767));
      if (this.used === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor("super-offer-voice-pcm", VoicePcmProcessor);
