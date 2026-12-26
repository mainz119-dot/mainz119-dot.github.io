/*
 * 3D AI 회화 튜터 (웹) — 마이크 PCM 변환 AudioWorklet
 *
 * 마이크 입력(Float32, AudioContext 샘플레이트 44.1/48kHz 등)을
 * 16kHz 모노 Int16 PCM 으로 바꿔 100ms(1,600 샘플) 조각씩 메인 스레드로 보냅니다.
 * Gemini Live API 의 realtimeInput.audio(audio/pcm;rate=16000) 형식에 맞춥니다.
 *
 *  - 선형 보간(linear interpolation) 다운샘플링: 48k → 16k (÷3), 44.1k → 16k (÷2.756)
 *  - 조각마다 RMS(0~1) 도 함께 보내 UI 음량에 쓸 수 있게 합니다.
 *  - AudioWorklet 을 지원하지 않는 구형 브라우저는 app.js 의 ScriptProcessorNode 폴백을 씁니다.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    var opts = (options && options.processorOptions) || {};
    this.outRate = opts.outRate || 16000;
    this.chunkSamples = opts.chunkSamples || 1600; // 100ms @16kHz
    this.ratio = sampleRate / this.outRate;
    this.out = new Int16Array(this.chunkSamples);
    this.outCount = 0;
    this.sumSq = 0;
    this.n = 0;
    this.started = false;
    this.prev = 0;
    this.t = 0;
    this.stopped = false;
    var self = this;
    this.port.onmessage = function (e) {
      if (e && e.data && e.data.type === 'stop') self.stopped = true;
    };
  }

  push(y) {
    var v = y < -1 ? -1 : (y > 1 ? 1 : y);
    this.out[this.outCount++] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
    this.sumSq += y * y;
    this.n++;
    if (this.outCount >= this.chunkSamples) {
      var rms = this.n > 0 ? Math.sqrt(this.sumSq / this.n) : 0;
      var buf = this.out.buffer;
      this.port.postMessage({ pcm: buf, rms: rms }, [buf]);
      this.out = new Int16Array(this.chunkSamples);
      this.outCount = 0;
      this.sumSq = 0;
      this.n = 0;
    }
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    // worklet 을 오디오 그래프에 살려 두려면 출력에 무음을 써 둡니다(실제로는 zero-gain 으로 연결).
    var out = inputs[0] && inputs[0][0];
    if (!out) return true;
    for (var i = 0; i < out.length; i++) {
      var x = out[i];
      if (!this.started) {
        this.started = true;
        this.prev = x;
        this.t = 0;
        continue;
      }
      while (this.t <= 1) {
        this.push(this.prev + (x - this.prev) * this.t);
        this.t += this.ratio;
      }
      this.t -= 1;
      this.prev = x;
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor);
