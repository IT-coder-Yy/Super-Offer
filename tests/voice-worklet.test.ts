import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import test from "node:test";

test("合成双声道按真实帧数混合，保留不足一批的尾部，结束后不再采样", () => {
  const messages: (Int16Array | string)[] = [];
  class Processor {
    port = { postMessage(value: Int16Array | string) { messages.push(value); }, onmessage: (_event: {data: string}) => {} };
    process(_inputs: Float32Array[][]): boolean { throw Error("需注册实际的处理器"); }
  }
  let make = Processor;
  runInNewContext(readFileSync(new URL("../src/voice-worklet.js", import.meta.url), "utf8"), {
    AudioWorkletProcessor: Processor, Int16Array,
    registerProcessor(name: string, processor: typeof Processor) { assert.equal(name, "super-offer-voice-pcm"); make = processor; },
  });
  const processor = new make();
  const left = new Float32Array(4100).fill(1), right = new Float32Array(4100).fill(-1);
  left[0] = -1; right[1] = 1;
  assert.equal(processor.process([[left, right]]), true);
  processor.port.onmessage({ data: "finish" });
  assert.deepEqual((messages[0] as Int16Array).slice(0, 4), Int16Array.of(-32768, 32767, 32767, 32767));
  assert.equal((messages[0] as Int16Array).length, 4096);
  assert.equal((messages[1] as Int16Array).length, 4);
  assert.equal(messages[2], "finished");
  assert.equal(processor.process([[left, right]]), false);
  assert.equal(messages.length, 3);
  const stereo = new make();
  const wave = Float32Array.of(0, 0.5, -0.5, 0);
  stereo.process([[wave, wave.map(x => -x)]]);
  stereo.process([[new Float32Array(2), new Float32Array(2)]]);
  stereo.port.onmessage({ data: "finish" });
  assert.deepEqual(Array.from(messages[3] as Int16Array), [0, 16384, -16384, 0, 0, 0]);
  assert.equal(messages[4], "finished");
  const mixed = new make();
  const pulse = new Float32Array(128), voice = new Float32Array(128);
  pulse[0] = 12000 / 32768;
  voice[0] = -pulse[0];
  for (let i = 1; i < voice.length; i++) voice[i] = (i % 2 ? 2000 : -2000) / 32768;
  mixed.process([[pulse, voice]]);
  mixed.port.onmessage({ data: "finish" });
  assert.deepEqual(Array.from(messages[5] as Int16Array),
    Array.from(voice, (_, i) => i === 0 ? 12000 : i % 2 ? 1000 : -1000));
  const boundary = new make(), first = messages.length;
  const constant = new Float32Array(128).fill(10000 / 32768);
  const changing = constant.map((_, i) => (Math.floor(i / 16) % 2 ? -12501 : -12499) / 32768);
  for (let i = 0; i < 125; i++) boundary.process([[constant, changing]]);
  boundary.port.onmessage({ data: "finish" });
  const samples = messages.slice(first, -1).flatMap(block => Array.from(block as Int16Array));
  assert.equal(samples.length, 16000);
  assert.ok(samples.every((value, i) => value !== 0 && (!i || Math.abs(value - samples[i - 1]) <= 1)));

  for (const [leftGain, rightGain, atPositivePeak] of [
    [89, -104, 8150], [-89, 104, -8150], [-104, 89, -9650], [104, -89, 9650],
    [100, -101, 9950], [20, -100, -4000], [100, -40, 3000], [100, 99, 9950],
  ]) {
    const capture = new make();
    for (let block = 0; block < 4; block++) {
      const wave = Float32Array.from({ length: 128 }, (_, i) => ((128 * block + i) % 201 - 100) / 32768);
      capture.process([[wave.map(k => leftGain * k), wave.map(k => rightGain * k)]]);
    }
    capture.port.onmessage({ data: "finish" });
    const pcm = messages.at(-2) as Int16Array;
    assert.equal(pcm.length, 512);
    assert.equal(Math.max(...Array.from(pcm, Math.abs)), Math.abs(atPositivePeak), `左右声道增益 ${leftGain}/${rightGain}`);
    assert.deepEqual([pcm[0], pcm[100], pcm[200]], [-atPositivePeak, 0, atPositivePeak]);
  }
});
